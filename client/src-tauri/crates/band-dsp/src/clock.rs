//! 피어 시계 오프셋 추정(P2-3 공유 메트로놈, 설계 2절 "Pong 평문"·1.4절).
//!
//! 각 엔진의 시계는 `NetShared::now_us()`(Net epoch부터의 µs)다. Ping의 timestamp(내 시계 하위 32비트)와
//! Pong 평문의 응답자 시계(u64)로 NTP식 표본을 만든다.
//!
//! - 표본: `t0` = Ping 송신(내 시계), `t3` = Pong 수신, `r` = 상대가 Pong을 보낸 시각(상대 시계).
//!   `offset = r − (t0 + t3)/2`(상대 − 나), `rtt = t3 − t0`. 오차 ≤ (rtt − 최소 왕복)/2 + 경로 비대칭/2.
//! - 큐잉 지연이 큰 표본을 버리려고 1초 버킷마다 RTT 최소 표본 하나만 남긴다(최근 16버킷 = 16초). 시계를 쓰는 피어에게는
//!   Ping이 약 125 ms 간격이라(P2-38-CS) 버킷마다 표본 8개 가운데 하나다 — 500 ms 간격이면 2개.
//! - 드리프트(PC 시계 차, 수십~수백 ppm)는 버킷 최소 표본들의 가중 최소제곱 직선으로 따라간다.
//!   가중치는 그 창의 최소 RTT보다 RTT가 클수록 작다(큐잉이 섞인 표본의 영향 축소).
//! - RTT가 대칭으로 바뀌면 오프셋은 그대로다. 한 방향만 바뀌는(비대칭) 변화는 원리상 관측할 수 없다.
//! - 지금 추정과 크게 어긋난 표본은 넣지 않고(`GATE_MARGIN_US`), 그런 표본이 이어지면 시계가 뛴 것으로 보고 다시 시작한다
//!   (`JUMP_SAMPLES`). 뜀을 세는 법은 회선에 따라 셋이다(`Mode`): 점이 모자란 처음 몇 초, 고른 회선(작은 뜀도 센다), 거친 회선.
//!   다시 시작한 뒤에는 앞 창의 기울기를 잠깐 이어 쓴다(`CARRY_SPAN_US`).

/// 버킷 길이(µs). P2-38-CS에서 2초 → 1초(창은 그대로 16초): Ping이 약 125 ms 간격이 되어 1초에도 고를 표본이 8개 있고, 점이
/// 두 배라 버킷이 바뀔 때의 계단이 작고 기울기 없이 버티는 처음 몇 초의 뒤처짐이 준다(2피어 시뮬레이션 정렬 오차 p95 0.33 → 0.23 ms).
const BUCKET_US: f64 = 1_000_000.0;
/// 유지하는 지난 버킷 수(현재 버킷 별도). 16 × 1초 = 16초 창.
const BUCKETS: usize = 16;
/// 직선 기울기를 쓰려면 버킷 최소 표본이 이만큼, 시간 폭이 `SLOPE_MIN_SPAN_US` 이상이어야 한다.
const SLOPE_MIN_POINTS: usize = 3;
const SLOPE_MIN_SPAN_US: f64 = 3_000_000.0;
/// 기울기(드리프트) 상한(ppm). PC 시계 차의 현실 범위를 넉넉히 덮는다.
const MAX_DRIFT_PPM: f64 = 1000.0;
/// 가중치 척도: 근처 최소 RTT보다 이만큼 크면 가중치 1/2.
const WEIGHT_SCALE_US: f64 = 500.0;
/// 가중치 기준(근처 최소 RTT)을 찾는 시간 폭(µs, 앞뒤).
const LOCAL_US: f64 = 4_000_000.0;
/// 표본 RTT 상한(µs). 넘으면 버린다. 경로 비대칭으로 오프셋이 끌릴 수 있는 폭(RTT/2)도 이것으로 묶인다(PR #34 L5).
const MAX_RTT_US: f64 = 500_000.0;
/// 시계 없는 Pong(옛 엔진)이 이만큼 오고 시계 표본이 하나도 없으면 상대가 시계를 싣지 않는 엔진으로 본다(PR #34 L4).
/// Ping 500ms 간격이면 약 3초, 막 연결했거나 시계를 쓰는 피어(약 125ms 간격, P2-38-CS)면 약 0.8초. 옛 엔진은 시계를 한 번도
/// 싣지 않으므로 빨리 판단해도 틀리지 않는다.
const PLAIN_PONGS_UNSUPPORTED: u64 = 6;
/// 어긋난 표본 거르기(P2-38-CS): 지금 추정과 이만큼(+ 그 표본 자신의 큐잉 몫) 넘게 다른 표본은 넣지 않는다. 회선 지연이 바뀌는
/// 순간 날아가던 Ping은 가는 길과 오는 길의 지연이 달라, 왕복은 짧은데 오프셋은 지연 차의 절반만큼 틀린 표본이 된다 — 왕복이
/// 짧아 버킷 최소로 뽑히면 다음 표본이 올 때까지 추정을 그만큼 끌고 간다. 값은 2 ms 목표의 두 배: 나쁜 회선(큐잉 평균 4 ms)의
/// 추정 오차(최대 약 2 ms)에는 걸리지 않게 둔다.
const GATE_MARGIN_US: f64 = 4_000.0;
/// 거르기는 점(버킷 최소 표본)이 이만큼 모인 뒤부터 한다(8초치) — 그 전에는 추정 자체가 표본 몇 개라 견줄 기준이 못 된다.
/// 3점부터 거르면 나쁜 회선·500 ms 간격의 처음 10초에 틀린 추정이 맞는 표본을 밀어내 최악 오차가 5.1 → 9.5 ms로 커졌다.
const GATE_MIN_POINTS: usize = 8;
/// 거르기가 추정 몫으로 봐주는 양 = 이 값 × (점들의 왕복이 근처 최소 왕복을 넘는 양의 중앙값)/2. 거친 회선에서는 버킷 최소 표본에도
/// 큐잉이 섞여 추정이 여유(4 ms)보다 크게 틀릴 수 있고, 그때 걸러지는 것은 가장 좋은 표본이다(PR #328 리뷰 M1). 고른 회선(큐잉 평균
/// 1 ms)에서는 어림으로 1 ms 안팎이라 거르기가 거의 그대로이고, 큐잉 평균 8 ms부터는 수 ms가 되어 거르기가 사실상 꺼진다. 중앙값인 까닭: 회선 지연이 한동안
/// 달라졌던 창(점 몇 개만 왕복이 길다)에서는 커지지 않아야 한다. 2이면 큐잉 30 ms · 125 ms 간격의 최악 오차가 거르기를 넣기 전의
/// 1.5배였고(16.8 / 11.3 ms, 200씨앗), 3부터 같다(11.4).
const EST_QUEUE_GAIN: f64 = 3.0;
/// 같은 쪽으로 어긋난 표본이 이만큼 이어지면 틀린 쪽은 추정이다(상대나 내 시계가 뛰었거나 한 방향 지연이 바뀌었다): 창을 비우고
/// 그 표본들 가운데 왕복이 가장 짧은 것에서 다시 시작한다. 약 125 ms 간격이면 1초, 500 ms 간격이면 4초. 그 전에는 옛 표본과 새
/// 표본에 직선을 맞추며 16초에 걸쳐 따라갔다.
const JUMP_SAMPLES: u32 = 8;
/// 회선의 거칠기 = 표본의 왕복이 창의 최소 왕복을 넘는 양의 이동 평균(µs, 방향마다 큐잉 평균 q이면 약 2q). 계수와, 이 값을 믿기
/// 시작하는 표본 수(그 전에는 뜀을 세지 않는다 — 첫 표본 몇 개로는 회선이 고른지 모른다).
const ROUGH_ALPHA: f64 = 1.0 / 16.0;
const ROUGH_MIN_SAMPLES: u32 = 8;
/// 고른 회선: 거칠기가 이 아래(방향마다 큐잉 평균 약 1.5 ms 아래). 여기서는 작은 뜀도 센다(P2-38-CS 서보 후속 2, 설계 2.5절 (10)).
/// 5 ms로 올리면 큐잉 평균 4 ms · 500 ms 간격에서 뛰지 않았는데 다시 시작했다(300씨앗 × 120초에 2회, 7 ms면 9회).
const CLEAN_ROUGH_US: f64 = 3_000.0;
/// 고른 회선에서 뜀으로 세는 문턱(µs, 그 표본과 추정의 큐잉 몫에 더한다)과 다시 시작하는 데 드는 표본 수. 거친 회선의 문턱은
/// `GATE_MARGIN_US`·`JUMP_SAMPLES` 그대로다. 큐잉 평균 1 ms 회선에서 2 ms 뜀을 가리키는 표본은 둘에 하나쯤이라(나머지는 왕복이 길어
/// 옛 값과도 새 값과도 맞는다) 이어진 수가 아니라 모인 수를 세고, 새 값과 **맞지 않는** 표본이 오면 버린다. 표본 6개면 2 ms 뜀을
/// 평균 1.2초에 잡고(8개면 1.6초, 5개면 1.0초), 고르게 이어지는 회선(큐잉 0.1~3 ms, 300씨앗 × 120초)에서는 셋 다 다시 시작이 0회였다.
const JUMP_MARGIN_US: f64 = 500.0;
const CLEAN_SAMPLES: u32 = 6;
/// 고른 회선에서 후보끼리 맞는지 볼 때 표본의 오프셋 구간에 더하는 여유(µs).
const AGREE_MARGIN_US: f64 = 500.0;
/// 후보 하나는 이만큼의 표본 안에 다 모여야 한다(고른 회선 — 약 125 ms 간격이면 4초).
const RUN_MAX_SAMPLES: u32 = 4 * JUMP_SAMPLES;
/// 점이 `GATE_MIN_POINTS`개가 되기 전에는 추정의 큐잉 몫(점들의 중앙값)을 믿을 수 없어 대신 이 값 × 거칠기를 쓴다. 처음 10초의 최악
/// 오차가 큐잉 평균의 0.9배쯤(= 거칠기의 0.45배)이라 그 두 배다.
const EARLY_GAIN: f64 = 1.0;
/// 다시 시작한 뒤 새 창의 폭이 이만큼 될 때까지는 앞 창의 기울기를 쓴다. 뜀은 오프셋만 옮기고 두 시계의 속도 차는 그대로인데,
/// 새 창은 3초 동안 기울기가 없고(±200ppm이면 초당 0.2 ms 뒤처진다) 그 뒤 몇 초의 기울기는 점 서넛짜리라 거칠다.
const CARRY_SPAN_US: f64 = 8_000_000.0;
/// 넘기는 기울기는 창의 점들이 직선에서 벗어난 양(가중 rms, µs)이 이 아래일 때만이다. 고른 회선(큐잉 평균 1 ms)의 점들은 0.1 ms쯤
/// 벗어나고, 창 안에서 한 방향 지연이 2 ms 바뀌었으면(오프셋 1 ms 계단) 0.4 ms쯤 벗어난다.
const KEEP_RESID_US: f64 = 300.0;
/// 고른 회선 규칙의 다시 시작은 추정이 이만큼 넘게 움직일 때만이다. 서보는 1 ms 아래로 움직인 것을 공백으로 치지 않으므로
/// (`servo::GAP_MIN_US`) 그 아래의 다시 시작은 소리에는 아무 일도 없이 창과 기울기만 버린다(PR #359 리뷰 M1).
const MOVE_MIN_US: f64 = 1_000.0;
/// 시계 뜀으로 보는 움직임(µs): 후보가 가리키는 움직임에서 **왕복이 다른 양의 절반**(한 방향 지연의 변화로 설명되는 몫)을 뺀
/// 나머지가 이만큼 넘으면 회선이 아니라 시계가 움직인 것이다 — 왕복은 그대로인데 오프셋만 다르다(P2-38 서보 후속 3). 견주는
/// 왕복은 추정을 이룬 점들의 것(오프셋과 같은 가중 직선을 왕복에 맞춰 그 시각까지 이은 값, `Fit::level_us` · `level_slope`)과
/// 후보의 가장 좋은 표본의 것이다: 맞춤은 표본에 대해 선형이라, 한 방향 지연이 섞인 점들로 맞춘 추정은 그 왕복 수준이 긴 만큼의
/// 절반 치우쳐 있다. 그래서 지연이 D만큼 줄든 늘든 — 창이 옛 점과 새 점을 어떤 비율로 섞고 있든 — 나머지는 0이다(창의 최소
/// 왕복이나 가중 평균과 견주면 창이 섞인 동안 틀린다). 이런 후보는 쉬는 동안(`CLEAN_HOLD_US`·`CLEAN_BACKOFF_US`)에도, `MOVE_MIN_US` 아래여도 다시 시작으로
/// 받는다: 쉬는 까닭은 한 방향 지연의 감소를 뜀과 가를 수 없다는 것이었는데 이 잣대가 가른다.
/// 문턱은 회선이 거칠수록 높다(`JUMP_ROUGH` × 거칠기): 두 왕복(점들의 수준, 가장 좋은 표본)에 섞인 큐잉이 이 차를 흔든다.
/// 0.5배로 두면 큐잉 1 ms · +5 ms가 20초마다 오르내리는 회선의 다시 시작이 300씨앗에 301 → 313회였다.
const JUMP_MOVE_US: f64 = 600.0;
const JUMP_ROUGH: f64 = 0.75;
/// 다시 시작이 이 시간 안에 두 번 이어졌으면(어느 규칙으로든) 두 번째부터 이 시간 동안은 후보를 시계 뜀으로 보지 않고(한 방향
/// 지연의 변화로 보이는 후보처럼 다룬다 — 쉰다), 그런 후보가 이어지는 동안은 계속 그렇게 한다(마지막 것에서 이 시간이 지날
/// 때까지). 다시 시작한 직후의 뜀 하나(쉬는 동안의 뜀)는 잡고, 되풀이되는 것은 1분에 한 번 아래로 묶는다. 왕복으로 가르는 잣대는 **두
/// 방향의 지연이 반대로 바뀌는** 회선(가는 쪽 +A, 오는 쪽 −B: 오프셋은 (A+B)/2 움직이는데 왕복은 A−B만 바뀐다 — 나머지
/// min(A, B))을 시계 뜀과 가를 수 없다. 그런 회선이 오르내리면 바뀔 때마다 다시 시작했다(PR #368 리뷰 M1 — 가는 쪽 +3 · 오는 쪽
/// −3 ms가 10초마다: 130초에 12회, develop 2회). 진짜 시계 뜀은 되풀이되지 않는다(엔진 시계는 단조 시계다).
const JUMP_LIMIT_US: f64 = 60_000_000.0;
/// 움직임이 작아 다시 시작하지 않았으면 이만큼(창 하나)은 고른 회선 규칙을 쓰지 않는다 — 그 표본들이 평소처럼 창에 들어가 추정이
/// 천천히 옮겨 간다(안 그러면 같은 표본들이 후보를 되풀이해 채우고 추정은 제자리다).
const CLEAN_SKIP_US: f64 = 16_000_000.0;
/// 회선의 기준 지연이 올랐다: 최근 `LEVEL_SPAN_US`의 최소 왕복이 창의 최소 왕복보다 `max(LEVEL_US, 거칠기 / 2)` 넘게 길다. 그런
/// 회선은 한 방향 지연이 오르내리는 회선이고, 지연이 줄 때의 표본은 **뜀처럼 보인다**(왕복이 창의 옛 점들만큼 짧고 오프셋이 다르다).
/// 그때마다 다시 시작하면 20~40초에 한 번씩 창을 버리는데 추정이 더 맞아지지는 않는다 — 한 방향 변화는 원리상 볼 수 없다(리뷰 M1).
/// 오른 것을 본 뒤 `CLEAN_HOLD_US` 동안은 쉰다: 한 방향 지연의 변화로 설명되는 후보를 거친 회선의 잣대(P2-38-CS — 거르기 문턱을
/// 넘게 어긋난 표본 `JUMP_SAMPLES`개가 이어짐)로만 받는다. 시계 뜀으로 보이는 후보(`JUMP_MOVE_US`)는 쉬는 중에도 받는다. 문턱이 거칠기를
/// 따르는 까닭: 큐잉 평균 1.5 ms 회선의 6초 최소 왕복은 그것만으로 0.75 ms를 가끔 넘는다(그 판에서 ±2 ms 뜀을 7% 놓쳤다).
const LEVEL_US: f64 = 750.0;
const LEVEL_SPAN_US: f64 = 6_000_000.0;
const CLEAN_HOLD_US: f64 = 30_000_000.0;
/// 시계 뜀이 아닌 것으로 다시 시작한 뒤(어느 규칙으로든) 이만큼은 위처럼 쉰다: 창을 버렸으니 지연이 올랐던 흔적도 없어 위
/// 잣대로는 못 가른다(지연이 창보다 오래 올라 있다 줄 때, +10 ms가 올라 거친 회선의 규칙으로 다시 시작한 뒤 줄 때). 되풀이되더라도
/// 한 방향 지연의 변화로 보이는 고른 회선 규칙의 다시 시작은 1분에 한 번을 넘지 않는다. 시계 뜀으로 다시 시작한 뒤에는 쉬지
/// 않고, 쉬는 중의 시계 뜀도 잡는다(서보 후속 3 — 전에는 뜀 뒤 1분 안의 두 번째 작은 뜀이 15초 걸렸다).
const CLEAN_BACKOFF_US: f64 = 60_000_000.0;
/// 표본 간격(이동 평균)이 이보다 길면 고른 회선 규칙을 쓰지 않는다. 후보는 표본 `RUN_MAX_SAMPLES`개 안에 모이면 되는데 500 ms
/// 간격이면 그것이 16초라, 붙들어 둔 추정이 낡아 뛰지 않았는데 다시 시작했다(리뷰 L1 — 16판 가운데 6판에서 300씨앗에 1~4회, 한
/// 방향이 4초 붐볐다 6초 풀리는 회선에서 191회). 음원의 기준 피어는 120 ms 간격이고 손실 30%에서도 평균 약 190 ms다.
const CLEAN_GAP_US: f64 = 300_000.0;

#[derive(Debug, Clone, Copy, PartialEq)]
struct Sample {
    /// (t0 + t3)/2 — 내 시계(µs).
    mid_us: f64,
    /// 상대 − 나(µs).
    offset_us: f64,
    rtt_us: f64,
}

/// 오프셋 추정 결과.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ClockEstimate {
    /// 요청 시각에서 (상대 시계 − 내 시계), µs.
    pub offset_us: f64,
    /// 창 안 최소 RTT(µs).
    pub rtt_us: f64,
    /// 추정 드리프트(상대 시계가 내 시계보다 빠른 비율, ppm). 기울기를 쓰지 못하면 0.
    pub drift_ppm: f64,
    /// 직선 무게중심(가중 평균 표본 시각)에서 요청 시각까지의 외삽 거리(µs, PR #34 L6).
    /// 기울기 오차 × 이 거리만큼 오프셋이 어긋난다(예: 50ppm × 5초 = 0.25ms).
    pub extrapolation_us: f64,
    /// 지금까지 받은 표본 수(창이 다 빌 만큼 오래 끊겼으면 — 약 17초 — 끊긴 동안 0이고 새 표본부터 다시 센다). 몇 개 안 되면 큐잉이 적은 표본을 고를 여지가 없어 오프셋이 표본 하나의 왕복 비대칭만큼 틀릴 수 있다.
    pub samples: u64,
    /// 시계가 뛴 것으로 보고 다시 시작한 횟수(`JUMP_SAMPLES`). 오르면 이 추정은 바로 앞 추정과 이어지지 않는다 — 음원 서보가 그 차를
    /// 잡음이 아니라 진짜 움직임으로 보고 빨리 따라간다(P2-38-CS 서보 후속, 설계 2.5절 (9)). 오래 끊긴 뒤의 새 시작은 세지 않는다.
    pub restarts: u32,
    /// 표본마다 그때 쓸 수 있던 뜀 규칙(`RuleCounts`, 누적 — 이 추정기를 만든 뒤). 진단(음원 정렬 결과표)만 읽는다.
    pub rules: RuleCounts,
}

/// 표본마다 그때 쓸 수 있던 뜀 세기 규칙의 누적 수(진단 — P2-38 서보 후속 2의 열린 항목: "고른 회선 규칙이 얼마나 켜져 있었나").
/// 표본 하나는 넷 가운데 하나에 든다. 오래 끊겨 창을 비워도 이어 센다.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RuleCounts {
    /// 연결 직후(점 `GATE_MIN_POINTS`개 전 — `Mode::Early`).
    pub early: u32,
    /// 고른 회선 규칙을 쓸 수 있었다(`Mode::Clean`의 조건: 거칠기·표본 간격이 문턱 안이고 쉬는 중이 아니다).
    pub clean: u32,
    /// 회선은 고른데 쉬는 중이었다(시계 뜀이 아닌 다시 시작 뒤 60초, 기준 지연이 오른 것을 본 뒤 30초 — 이 둘은 시계 뜀으로 보이는
    /// 후보는 받는다 — , 움직임이 작아 다시 시작하지 않은 뒤 16초).
    pub backoff: u32,
    /// 거친 회선(거칠기 또는 표본 간격이 문턱 밖) — `Mode::Rough`.
    pub rough: u32,
}

/// 뜀을 세는 법. 후보가 시작될 때 정하고 그 후보가 끝날 때까지 쓴다.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Mode {
    /// 점이 `GATE_MIN_POINTS`개가 되기 전(연결 뒤 약 8초): 표본을 거르지 않으므로 후보의 표본도 창에 들어가 추정을 끌고 간다 —
    /// 후보가 시작될 때의 추정을 붙들어 두고 견준다. 문턱은 `GATE_MARGIN_US` + `EARLY_GAIN` × 거칠기, 표본 수는 `JUMP_SAMPLES`.
    /// 회선이 고르면(`CLEAN_ROUGH_US`) 고른 회선처럼 모인 수를 세고, 아니면 이어져야 한다.
    Early,
    /// 고른 회선(`CLEAN_ROUGH_US`): 문턱 `JUMP_MARGIN_US`. 거르기 문턱 아래의 표본은 창에 들어가므로 여기서도 추정을 붙들어 둔다.
    Clean,
    /// 거친 회선: P2-38-CS 그대로 — 거른 표본(`GATE_MARGIN_US`)이 이어져야 하고 지금 추정과 견준다.
    Rough,
}

/// 견줄 추정: `mid_us`에서의 오프셋·기울기(µs/µs)와 추정의 큐잉 몫, 그리고 다시 시작할 때 새 창에 넘길 기울기(`Fit::keep`).
#[derive(Debug, Clone, Copy)]
struct Line {
    mid_us: f64,
    offset_us: f64,
    slope: f64,
    queue_us: f64,
    keep: Option<f64>,
    /// 추정을 이룬 점들의 왕복을 같은 직선 맞춤으로 `mid_us`에 이은 값과 그 기울기(µs, µs/µs — `Fit::level_us`).
    rtt_us: f64,
    rtt_slope: f64,
}

impl Line {
    /// `mid_us`에서의 (오프셋, 추정을 이룬 점들의 왕복).
    fn at(&self, mid_us: f64) -> (f64, f64) {
        let dt = mid_us - self.mid_us;
        (self.offset_us + self.slope * dt, self.rtt_us + self.rtt_slope * dt)
    }
}

/// 뜀 후보: 추정과 어긋나고 서로 맞는 표본들.
#[derive(Debug, Clone, Copy)]
struct Run {
    mode: Mode,
    line: Line,
    /// 뜀을 가리킨 표본들의 오프셋 구간이 겹치는 곳(고른 회선)과 어긋난 쪽(추정보다 위인가).
    lo: f64,
    hi: f64,
    above: bool,
    /// 뜀을 가리킨 표본 수와 후보가 시작된 뒤 본 표본 수.
    hits: u32,
    seen: u32,
    /// 뜀을 가리킨 표본 가운데 왕복이 가장 짧은 것.
    best: Sample,
    /// 후보가 시작될 때의 `local`(근처 4초의 최소 왕복)과 후보의 표본들(뜀을 가리키지 않은 것 포함) 가운데 최소 왕복.
    rtt_min: f64,
    /// 거친 회선의 문턱(`GATE_MARGIN_US`)으로도 같은 쪽으로 어긋난 표본이 지금까지 이어진 수. 고른 회선 규칙이 쉬는 동안
    /// 한 방향 지연의 변화로 설명되는 후보는 이것이 `JUMP_SAMPLES`에 닿아야 받는다(쉬는 동안의 옛 규칙과 같은 잣대).
    streak: u32,
}

/// 직선 맞춤의 결과.
struct Fit {
    est: ClockEstimate,
    /// 맞춘 점들에 섞인 큐잉으로 추정이 틀릴 수 있는 양(µs, `EST_QUEUE_GAIN`).
    queue_us: f64,
    /// 쓴 기울기(µs/µs). 아직 없으면 None.
    slope: Option<f64>,
    /// 다시 시작할 때 새 창에 넘길 만한 기울기: 이 창이 스스로 맞춘 것이고 창이 넉넉하다. 넘겨받은 기울기는 다시 넘기지 않는다 —
    /// 틀린 기울기가 다시 시작을 부르고 그 다시 시작이 같은 기울기를 넘기는 고리를 끊는다.
    keep: Option<f64>,
    /// 창의 폭(가장 옛 점 ~ 가장 새 점, µs).
    span_us: f64,
    /// 맞춘 점들의 왕복을 오프셋과 **같은 직선 맞춤**(같은 가중치, 기울기를 맞췄으면 기울기도)으로 요청 시각에 이은 값(µs)과 그
    /// 기울기(µs/µs). 직선 맞춤은 표본에 선형이라, 한 방향 지연이 섞인 점들로 맞춘 추정은 정확히 (이 값 − 참 최소 왕복)/2만큼
    /// 치우쳐 있다 — 창이 지연이 다른 점들을 어떤 비율로 섞었든, 그 계단을 기울기로 읽어 앞으로 이었든.
    level_us: f64,
    level_slope: f64,
}

/// 피어 하나의 시계 오프셋 추정기.
#[derive(Debug, Default, Clone)]
pub struct ClockSync {
    bucket_start_us: Option<f64>,
    cur: Option<Sample>,
    /// 지난 버킷 최소 표본(최근이 앞).
    prev: [Option<Sample>; BUCKETS],
    samples: u64,
    /// 시계가 없는 Pong(옛 엔진) 수.
    plain_pongs: u64,
    /// 지금 세고 있는 뜀 후보.
    run: Option<Run>,
    /// 앞 창에서 넘겨받은 기울기(µs/µs, `CARRY_SPAN_US`).
    carry: Option<f64>,
    /// 회선의 거칠기(µs, `ROUGH_ALPHA`)와 거기 넣은 표본 수.
    rough_us: f64,
    rough_n: u32,
    /// 고른 회선 규칙이 한 방향 지연의 감소로 보이는 후보까지 다시 시작으로 받는 때(이 시각부터 — `CLEAN_HOLD_US`·
    /// `CLEAN_BACKOFF_US`). 그 전(쉬는 동안)에는 시계 뜀으로 보이는 후보(`JUMP_MOVE_US`)와 거르기 문턱을 넘는 움직임만 받는다.
    clean_from_us: f64,
    /// 고른 회선 규칙을 아예 쓰지 않는 때(이 시각까지 — `CLEAN_SKIP_US`).
    skip_until_us: f64,
    /// 마지막 다시 시작의 시각(어느 규칙으로든)과, 후보를 시계 뜀으로 보지 않는 때(이 시각까지 — `JUMP_LIMIT_US`).
    restart_at_us: Option<f64>,
    jump_block_until_us: f64,
    /// 표본 간격의 이동 평균(µs, `CLEAN_GAP_US`)과 바로 앞 표본의 시각.
    gap_us: f64,
    last_mid_us: Option<f64>,
    /// 뜀으로 다시 시작한 횟수(`ClockEstimate::restarts`).
    restarts: u32,
    /// 표본마다 쓸 수 있던 규칙(`ClockEstimate::rules`).
    rules: RuleCounts,
}

impl ClockSync {
    pub fn new() -> Self {
        Self::default()
    }

    /// 지금까지 받은 표본 수.
    #[cfg(test)]
    pub(crate) fn samples(&self) -> u64 {
        self.samples
    }

    /// 시계를 싣지 않은 Pong(옛 엔진, 빈 평문)을 받았다.
    pub fn on_plain_pong(&mut self) {
        self.plain_pongs = self.plain_pongs.saturating_add(1);
    }

    /// 상대가 Pong에 시계를 싣지 않는 엔진(옛 버전)으로 보인다: 시계 없는 Pong이 여러 번 왔고 시계 표본은 하나도 없다.
    /// 이때 따르는 쪽 메트로놈은 영원히 `synced=false`이므로 UI가 "방장 앱이 메트로놈 동기화를 지원하지 않음"을 안내한다.
    pub fn unsupported(&self) -> bool {
        self.samples == 0 && self.plain_pongs >= PLAIN_PONGS_UNSUPPORTED
    }

    /// Ping/Pong 표본 하나. `t0_us`/`t3_us` = 내 시계의 Ping 송신·Pong 수신, `remote_us` = 상대 시계.
    ///
    /// 비용: 거르기·뜀 세기가 표본마다 직선을 한 번 맞춘다(점 17개, 가중치 17 × 17). 릴리스 측정으로 표본 하나 0.62 µs(거르기 전 0.01 µs),
    /// `estimate` 0.48 µs(전 0.23 µs — 점이 두 배). 엔진은 이 둘을 `Peer.clock` 락 안에서 부른다: 수신 스레드가 초당 최대 8번
    /// 0.6 µs씩 쥐고, 워커가 기다릴 수 있는 가장 긴 시간이 그 0.6 µs다(PR #328 리뷰 L3). 할당은 없다.
    pub fn on_sample(&mut self, t0_us: f64, t3_us: f64, remote_us: f64) {
        let rtt = t3_us - t0_us;
        if !(0.0..MAX_RTT_US).contains(&rtt) || !remote_us.is_finite() {
            return;
        }
        let mid = (t0_us + t3_us) * 0.5;
        let s = Sample { mid_us: mid, offset_us: remote_us - mid, rtt_us: rtt };
        let start = *self.bucket_start_us.get_or_insert(mid);
        if mid - start >= BUCKET_US {
            let steps = (((mid - start) / BUCKET_US) as usize).min(BUCKETS + 1);
            for _ in 0..steps {
                self.prev.rotate_right(1);
                self.prev[0] = self.cur.take();
            }
            self.bucket_start_us = Some(start + steps as f64 * BUCKET_US);
            if steps > BUCKETS {
                // 오래 표본이 없었다: 새 기준에서 다시 시작
                self.bucket_start_us = Some(mid);
                self.samples = 0;
                (self.run, self.carry) = (None, None);
                // 끊기기 전 회선의 거칠기·간격으로 방식을 고르지 않는다(리뷰 L5)
                (self.rough_us, self.rough_n, self.clean_from_us, self.skip_until_us, self.gap_us, self.last_mid_us) = (0.0, 0, 0.0, 0.0, 0.0, None);
                (self.restart_at_us, self.jump_block_until_us) = (None, 0.0);
            }
        }
        if self.judge(&s) {
            return;
        }
        if self.cur.is_none_or(|c| s.rtt_us <= c.rtt_us) {
            self.cur = Some(s);
        }
        self.samples += 1;
    }

    /// 새 표본을 추정과 견준다. 돌려주는 값 = 이 표본을 넣지 않는다(걸렀거나, 이 표본으로 다시 시작했다).
    ///
    /// 표본의 오프셋 오차는 (그 왕복 − 최소 왕복)/2 안이다. 그래서 표본이 추정과 다른 양이 큐잉으로 설명되는 양 + 문턱을 넘으면
    /// 틀린 쪽은 추정이다. 큐잉으로 설명되는 양은 둘이다.
    /// - 표본 자신(`own`): 근처(앞 `LOCAL_US`) 점들의 최소 왕복보다 긴 만큼의 절반. 왕복이 근처 최소보다 **짧은데** 오프셋이
    ///   다르면 이 몫은 없다.
    /// - 추정: 직선을 맞춘 점(버킷 최소 표본)들에도 큐잉이 섞여 있다(`Fit::queue_us`). 고른 회선에서는 0에 가깝고 거친 회선에서는
    ///   수 ms라, 추정이 틀린 만큼을 표본 탓으로 돌리지 않는다.
    ///
    /// 거르기(문턱 `GATE_MARGIN_US`, 점 `GATE_MIN_POINTS`개부터)와 뜀 세기(`Mode`)는 따로다.
    fn judge(&mut self, s: &Sample) -> bool {
        let pts = || self.cur.iter().chain(self.prev.iter().flatten());
        let n = pts().count();
        let Some(f) = self.fit(s.mid_us, true) else { return false };
        // 창이 넉넉해졌으면 넘겨받은 기울기는 끝이다. 남겨 두면 Ping이 오래 끊겼다 돌아와 창이 다시 좁아질 때 한참 전의 기울기가
        // 되살아난다(리뷰 L4)
        if f.span_us >= CARRY_SPAN_US {
            self.carry = None;
        }
        // 근처에 점이 없으면(어긋난 표본만 4초 넘게 이어졌다) 창 전체의 최소 왕복과 견준다
        let local = pts().filter(|o| s.mid_us - o.mid_us <= LOCAL_US).map(|o| o.rtt_us).fold(f64::INFINITY, f64::min);
        let local = if local.is_finite() { local } else { f.est.rtt_us };
        let own = ((s.rtt_us - local) * 0.5).max(0.0);
        self.rough_n = self.rough_n.saturating_add(1);
        let alpha = ROUGH_ALPHA.max(1.0 / self.rough_n as f64);
        self.rough_us += alpha * ((s.rtt_us - f.est.rtt_us).max(0.0) - self.rough_us);
        if let Some(last) = self.last_mid_us {
            self.gap_us += alpha * ((s.mid_us - last).abs() - self.gap_us);
        }
        self.last_mid_us = Some(s.mid_us);
        let recent = pts().filter(|o| s.mid_us - o.mid_us <= LEVEL_SPAN_US).map(|o| o.rtt_us).fold(f64::INFINITY, f64::min);
        if recent.is_finite() && recent - f.est.rtt_us > LEVEL_US.max(0.5 * self.rough_us) {
            self.clean_from_us = self.clean_from_us.max(s.mid_us + CLEAN_HOLD_US);
        }
        let steady = self.rough_us <= CLEAN_ROUGH_US && self.gap_us <= CLEAN_GAP_US;
        // 고른 회선 규칙을 쓴다 / 그 규칙이 쉬지 않는다(한 방향 지연의 감소로 보이는 후보도 받는다)
        let usable = steady && s.mid_us >= self.skip_until_us;
        let clean_ok = usable && s.mid_us >= self.clean_from_us;
        let slot = match () {
            _ if n < GATE_MIN_POINTS => &mut self.rules.early,
            _ if clean_ok => &mut self.rules.clean,
            _ if steady => &mut self.rules.backoff,
            _ => &mut self.rules.rough,
        };
        *slot = slot.saturating_add(1);
        let gated = n >= GATE_MIN_POINTS && (s.offset_us - f.est.offset_us).abs() > own + f.queue_us + GATE_MARGIN_US;

        let mode = match &self.run {
            Some(r) => r.mode,
            // 다시 시작한 직후의 창(넘겨받은 기울기가 있다)은 점이 모자라도 고른 회선의 규칙으로 센다: 가장 좋은 표본에서 시작했고
            // 기울기를 알므로 연결 직후와 달리 견줄 만하다. 없으면 다시 시작 뒤 약 8초 동안의 6 ms 아래 뜀을 놓친다
            None if n < GATE_MIN_POINTS && !(usable && self.carry.is_some()) => Mode::Early,
            None if usable => Mode::Clean,
            None => Mode::Rough,
        };
        let now = |slope: f64, queue_us: f64, keep: Option<f64>, rtt_slope: f64| Line { mid_us: s.mid_us, offset_us: f.est.offset_us, slope, queue_us, keep, rtt_us: f.level_us, rtt_slope };
        let line = match (&self.run, mode) {
            (_, Mode::Rough) => now(0.0, f.queue_us, f.keep, 0.0),
            (Some(r), _) => r.line,
            // 점 몇 개의 기울기는 믿을 수 없다: 넘겨받은 것이 있으면 그것, 없으면 0(±200ppm이면 1초에 0.2 ms)
            (None, Mode::Early) => now(self.carry.unwrap_or(0.0), EARLY_GAIN * self.rough_us, None, 0.0),
            (None, Mode::Clean) if n < GATE_MIN_POINTS => now(self.carry.unwrap_or(0.0), EARLY_GAIN * self.rough_us, None, 0.0),
            (None, Mode::Clean) => now(f.slope.unwrap_or(0.0), f.queue_us, f.keep, f.level_slope),
        };
        let clean = mode == Mode::Clean;
        // 한 방향 지연이 준 뒤의 표본은 창에 넣지 않으므로 `local`은 옛(긴) 왕복이고, 새 표본은 모두 그보다 짧아 큐잉 몫이 0으로
        // 재진다. 그러면 새 표본들끼리의 큐잉 차가 "서로 맞지 않는다"로 읽혀 처음부터 다시 센다(리뷰 M2 — 큐잉 1 ms에서 −10 ms를
        // 잡는 데 최대 4.2초). 후보의 표본들 가운데 최소 왕복과도 견준다. `Run::rtt_min`은 `local`에서 시작해 내려가기만 하므로
        // 시계 뜀(왕복이 그대로 — 표본의 왕복이 `local` 아래로 거의 내려가지 않는다)에서는 전과 같다.
        let own_window = own;
        let own = match &self.run {
            Some(r) if r.mode != Mode::Rough => own.max((s.rtt_us - r.rtt_min) * 0.5),
            _ => own,
        };
        let off = s.offset_us - line.at(s.mid_us).0;
        let margin = if clean { JUMP_MARGIN_US } else { GATE_MARGIN_US };
        let hit = self.rough_n >= ROUGH_MIN_SAMPLES && off.abs() > own + line.queue_us + margin;
        // 창의 왕복에 견주면 뜀을 가리키는데 후보의 왕복에 견줘 큐잉 몫이 커서 세지 않은 표본: 후보가 살아 있는 동안은 창에도 넣지 않는다
        let held = self.rough_n >= ROUGH_MIN_SAMPLES && off.abs() > own_window + line.queue_us + margin;
        // 뛴 것이면 어긋난 표본들이 **서로** 맞는다(새 오프셋 하나를 가리킨다).
        // - 고른 회선(처음 몇 초의 고른 회선 포함): 표본마다 참 오프셋이 있을 구간(오프셋 ± 큐잉 몫)이 겹쳐야 한다. 뜀을 가리키지 않는 표본도 그 구간이 후보와
        //   겹치면(왕복이 길어 옛 값과도 새 값과도 맞는다) 후보를 깨지 않고, 겹치지 않으면(옛 값만 맞다) 후보를 버린다.
        // - 그 밖: 거르기와 같은 잣대(여유 + 왕복 차의 절반)로 앞의 가장 좋은 표본과 견주고, 어긋나지 않은 표본이 하나라도 끼면 버린다.
        let half = own + line.queue_us + AGREE_MARGIN_US;
        let (lo, hi) = (s.offset_us - half, s.offset_us + half);
        // 처음 몇 초라도 회선이 고르면 고른 회선처럼 맞춰 본다: 이어져야 한다는 잣대로는 왕복이 긴 표본 하나가 후보를 깨고, 그 사이
        // 창이 섞여 10 ms 뜀을 16초 끄는 회가 남았다(큐잉 1 ms에서 300씨앗에 몇 회)
        let tolerant = clean || (mode == Mode::Early && clean_ok);
        let agrees = |r: &Run| match tolerant {
            true => lo <= r.hi && hi >= r.lo,
            false => hit && (off > 0.0) == r.above && (s.offset_us - r.best.offset_us).abs() <= GATE_MARGIN_US + (s.rtt_us - r.best.rtt_us).abs() * 0.5,
        };
        let far = self.rough_n >= ROUGH_MIN_SAMPLES && off.abs() > own + line.queue_us + GATE_MARGIN_US;
        let fresh = |seen: u32| Run { mode, line, lo, hi, above: off > 0.0, hits: 1, seen, best: *s, rtt_min: s.rtt_us.min(local), streak: far as u32 };
        self.run = match self.run.take() {
            Some(mut r) if agrees(&r) => {
                if s.rtt_us < r.rtt_min {
                    // 앞 표본들의 큐잉 몫을 그만큼 작게 봤다: 모아 둔 구간을 넓힌다. `rtt_min`이 `local`에서 시작하므로 넓히는 양은
                    // 새 최소가 `local`보다 내려간 만큼뿐이다 — 그 위는 표본마다 제 큐잉 몫(`own`)에 이미 들어 있다(재리뷰 L2:
                    // 첫 표본의 왕복에서 시작했을 때는 같은 양을 두 번 봐줬다)
                    let d = (r.rtt_min - s.rtt_us) * 0.5;
                    (r.lo, r.hi, r.rtt_min) = (r.lo - d, r.hi + d, s.rtt_us);
                }
                if hit {
                    (r.lo, r.hi, r.hits, r.line.keep) = (r.lo.max(lo), r.hi.min(hi), r.hits + 1, line.keep);
                    if s.rtt_us < r.best.rtt_us {
                        r.best = *s;
                    }
                }
                r.seen += 1;
                r.streak = if far && (off > 0.0) == r.above { r.streak + 1 } else { 0 };
                Some(r)
            }
            // 어긋났지만 앞 후보와 맞지 않는다(흩어졌거나 쪽이 바뀌었다): 이 표본부터 다시 센다. 붙들어 둔 추정은 그대로 쓴다
            Some(r) if hit => Some(fresh(r.seen + 1)),
            None if hit => Some(fresh(1)),
            _ => None,
        }
        .filter(|r| r.seen <= RUN_MAX_SAMPLES);
        let Some(r) = self.run.filter(|r| r.hits >= if clean { CLEAN_SAMPLES } else { JUMP_SAMPLES }) else {
            // 뜀을 가리킨 표본은 창에 넣지 않는다: 넣으면 후보가 차기 전에 추정이 새 값 쪽으로 끌려가(고른 회선·처음 몇 초는 거르지
            // 않는다) 다시 시작할 때 움직이는 양이 줄고 — 서보가 그만큼을 느린 길로 따라간다 — 후보가 깨지면 다음 후보는 이미 섞인
            // 추정과 견준다
            return gated || hit || (held && self.run.is_some());
        };
        let (was, level) = r.line.at(r.best.mid_us);
        let moved = (r.best.offset_us - was).abs();
        // 왕복은 그대로인데 오프셋이 움직였다: 시계가 뛰었다. 쉬는 중에도, 1 ms 아래여도 받는다
        let mut jumped = clean && moved - 0.5 * (level - r.best.rtt_us).abs() > JUMP_MOVE_US.max(JUMP_ROUGH * self.rough_us);
        // 되풀이되면 시계 뜀이 아니다(`JUMP_LIMIT_US`): 시계 뜀으로 보지 않고 쉰다. 그런 후보가 이어지는 동안은 계속 그렇다
        if jumped && s.mid_us < self.jump_block_until_us {
            jumped = false;
            self.jump_block_until_us = s.mid_us + JUMP_LIMIT_US;
            self.clean_from_us = self.clean_from_us.max(s.mid_us + CLEAN_BACKOFF_US);
        }
        // 한 방향 지연의 변화로 설명되는 움직임: 쉬는 동안에는 거친 회선의 잣대로만 받는다(쉬는 동안 그 규칙을 쓰던 때와 같게) —
        // 거르기 문턱을 넘게 움직였고, 그 문턱으로 어긋난 표본이 `JUMP_SAMPLES`개 이어졌을 때다. 모인 수(`CLEAN_SAMPLES`)만으로
        // 받으면 거르기 문턱을 넘는 지연(+10 ms)이 오르내리는 회선에서 다시 시작이 는다(2피어 시뮬레이션, 큐잉 1 ms: 다시 맞춤
        // 평균 0.5 → 1.5회). 이어지기를 기다리는 동안은 후보를 그대로 둔다(`RUN_MAX_SAMPLES`까지)
        let resting = s.mid_us < self.clean_from_us;
        let big = moved > GATE_MARGIN_US + r.line.queue_us;
        if clean && !jumped && resting && big && r.streak < JUMP_SAMPLES && r.seen < RUN_MAX_SAMPLES {
            return gated || hit || held;
        }
        if clean && !jumped && (moved <= MOVE_MIN_US || (resting && !(big && r.streak >= JUMP_SAMPLES))) {
            // 다시 시작하지 않고 한동안 평소처럼 창에 넣는다(추정이 천천히 옮겨 간다)
            self.run = None;
            self.skip_until_us = self.skip_until_us.max(s.mid_us + CLEAN_SKIP_US);
            return gated;
        }
        // 시계가 뛰었다: 옛 표본을 버리고 어긋난 표본들 가운데 가장 좋은 것에서 다시 시작한다. 기울기는 넘겨준다
        self.prev = [None; BUCKETS];
        self.cur = Some(r.best);
        self.bucket_start_us = Some(r.best.mid_us);
        self.samples = JUMP_SAMPLES as u64;
        self.restarts = self.restarts.wrapping_add(1);
        (self.run, self.carry) = (None, r.line.keep);
        // 시계 뜀 뒤에는 쉬지 않는다: 쉬는 까닭(한 방향 지연이 오르내리는 회선)과 상관없는 사건이다
        if self.restart_at_us.is_some_and(|t| r.best.mid_us - t < JUMP_LIMIT_US) {
            self.jump_block_until_us = self.jump_block_until_us.max(r.best.mid_us + JUMP_LIMIT_US);
        }
        self.restart_at_us = Some(r.best.mid_us);
        if !jumped {
            self.clean_from_us = self.clean_from_us.max(r.best.mid_us + CLEAN_BACKOFF_US);
        }
        true
    }

    /// `at_us`(내 시계)에서의 오프셋 추정. 표본이 없으면 None.
    pub fn estimate(&self, at_us: f64) -> Option<ClockEstimate> {
        self.fit(at_us, false).map(|f| f.est)
    }

    /// 직선 맞춤.
    /// `judging` = 표본을 견주는 데 쓴다: 추정의 큐잉 몫과 넘길 기울기도 구한다(`estimate`는 워커가 반복마다 부르므로 뺀다).
    fn fit(&self, at_us: f64, judging: bool) -> Option<Fit> {
        let pts = || self.cur.iter().chain(self.prev.iter().flatten());
        // 다음 표본이 오면 창을 비울 만큼 끊겨 있다(`on_sample`의 `steps > BUCKETS`와 같은 때): 남은 것은 옛 표본뿐이다
        let stale = self.bucket_start_us.is_some_and(|b| at_us - b >= (BUCKETS + 1) as f64 * BUCKET_US);
        let rtt_min = pts().map(|s| s.rtt_us).fold(f64::INFINITY, f64::min);
        if !rtt_min.is_finite() {
            return None;
        }
        // 가중치 기준은 그 표본 근처(±LOCAL_US)의 최소 RTT다. 경로가 바뀌어 RTT 수준이 달라져도
        // 새 구간 표본이 옛 최소값에 눌려 무시되지 않는다(대칭 변화는 오프셋을 바꾸지 않으므로).
        // 점마다 한 번만 구해 둔다(점 17개 — 워커가 반복마다 부른다).
        let mut weights = [0.0; BUCKETS + 1];
        let mut excess = [0.0; BUCKETS + 1];
        for ((w, e), s) in weights.iter_mut().zip(&mut excess).zip(pts()) {
            let local = pts()
                .filter(|o| (o.mid_us - s.mid_us).abs() <= LOCAL_US)
                .map(|o| o.rtt_us)
                .fold(f64::INFINITY, f64::min);
            let x = (s.rtt_us - local) / WEIGHT_SCALE_US;
            *w = 1.0 / (1.0 + x * x);
            *e = s.rtt_us - local;
        }
        let (mut sw, mut st, mut so, mut sr) = (0.0, 0.0, 0.0, 0.0);
        let mut n = 0usize;
        let (mut tmin, mut tmax) = (f64::INFINITY, f64::NEG_INFINITY);
        for (s, &w) in pts().zip(&weights) {
            sw += w;
            st += w * s.mid_us;
            so += w * s.offset_us;
            sr += w * s.rtt_us;
            tmin = tmin.min(s.mid_us);
            tmax = tmax.max(s.mid_us);
            n += 1;
        }
        let t_mean = st / sw;
        let o_mean = so / sw;
        let r_mean = sr / sw;
        let mut level_slope = 0.0;
        // 다시 시작한 직후의 창은 앞 창의 기울기를 쓴다
        let carried = self.carry.filter(|_| tmax - tmin < CARRY_SPAN_US);
        let mut slope = carried;
        if slope.is_none() && n >= SLOPE_MIN_POINTS && tmax - tmin >= SLOPE_MIN_SPAN_US {
            let (mut num, mut den, mut num_r) = (0.0, 0.0, 0.0);
            for (s, &w) in pts().zip(&weights) {
                let dt = s.mid_us - t_mean;
                num += w * dt * (s.offset_us - o_mean);
                num_r += w * dt * (s.rtt_us - r_mean);
                den += w * dt * dt;
            }
            if den > 0.0 {
                let raw = num / den;
                let cut = raw.clamp(-MAX_DRIFT_PPM * 1e-6, MAX_DRIFT_PPM * 1e-6);
                slope = Some(cut);
                // 오프셋의 기울기를 잘랐으면 왕복 수준의 기울기도 같은 비율로 줄인다: 둘이 같은 (선형) 맞춤이어야 추정의 치우침이
                // `(왕복 수준 − 참 최소 왕복) / 2`다(`JUMP_MOVE_US` — PR #368 리뷰 L4)
                level_slope = num_r / den * if raw == cut { 1.0 } else { cut / raw };
            }
        }
        let k = slope.unwrap_or(0.0);
        let est = ClockEstimate {
            offset_us: o_mean + k * (at_us - t_mean),
            rtt_us: rtt_min,
            drift_ppm: k * 1e6,
            extrapolation_us: at_us - t_mean,
            samples: if stale { 0 } else { self.samples },
            restarts: self.restarts,
            rules: self.rules,
        };
        if judging {
            excess[..n].sort_unstable_by(f64::total_cmp);
        }
        // 넘길 만한 기울기인가: 점들이 직선에 붙어 있어야 한다. 한 방향 지연이 바뀐 창은 앞뒤 점이 계단을 이뤄 기울기가 가짜다
        // (15초 사이 5 ms면 약 300ppm)
        let resid = || {
            let sq = pts().zip(&weights).map(|(s, &w)| w * (s.offset_us - o_mean - k * (s.mid_us - t_mean)).powi(2)).sum::<f64>();
            (sq / sw).sqrt()
        };
        let keep = slope.filter(|_| judging && carried.is_none() && n >= GATE_MIN_POINTS && tmax - tmin >= CARRY_SPAN_US && resid() <= KEEP_RESID_US);
        Some(Fit { est, queue_us: EST_QUEUE_GAIN * excess[n / 2] * 0.5, slope, keep, span_us: tmax - tmin, level_us: r_mean + level_slope * (at_us - t_mean), level_slope })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 결정적 의사 난수(xorshift).
    struct Rng(u64);
    impl Rng {
        fn next_f64(&mut self) -> f64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            (self.0 >> 11) as f64 / (1u64 << 53) as f64
        }
        /// 평균 `mean`의 지수 분포(큐잉 지연).
        fn exp(&mut self, mean: f64) -> f64 {
            -mean * (1.0 - self.next_f64()).max(1e-12).ln()
        }
    }

    /// 상대 시계 = 내 시계 × (1 + ppm) + offset. 편도 = base + 지수 큐잉. Ping은 500 ms마다.
    fn run(ppm: f64, offset: f64, base_one_way: impl Fn(f64) -> f64, queue_mean: f64, secs: f64) -> (ClockSync, f64) {
        run_every(500_000.0, ppm, offset, base_one_way, queue_mean, secs)
    }

    fn run_every(every_us: f64, ppm: f64, offset: f64, base_one_way: impl Fn(f64) -> f64, queue_mean: f64, secs: f64) -> (ClockSync, f64) {
        let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
        let mut c = ClockSync::new();
        let remote = |t: f64| t * (1.0 + ppm * 1e-6) + offset;
        let mut t = 1_000_000.0;
        let mut worst: f64 = 0.0;
        while t < secs * 1e6 {
            let d1 = base_one_way(t) + rng.exp(queue_mean);
            let r = remote(t + d1);
            let d2 = base_one_way(t) + rng.exp(queue_mean);
            c.on_sample(t, t + d1 + d2, r);
            t += every_us;
            if t > 8e6 {
                let e = c.estimate(t).unwrap();
                worst = worst.max((e.offset_us - (remote(t) - t)).abs());
            }
        }
        (c, worst)
    }

    #[test]
    fn no_samples_none() {
        assert!(ClockSync::new().estimate(0.0).is_none());
    }

    #[test]
    fn exact_offset_without_jitter() {
        let (c, worst) = run(0.0, 123_456.0, |_| 5000.0, 0.0, 20.0);
        let e = c.estimate(20e6).unwrap();
        assert!((e.offset_us - 123_456.0).abs() < 1.0, "{e:?}");
        assert!(worst < 1.0);
        assert!((e.rtt_us - 10_000.0).abs() < 1.0);
    }

    #[test]
    fn tracks_drift_and_jitter_within_1ms() {
        for ppm in [-200.0, 0.0, 200.0] {
            let (c, worst) = run(ppm, -5e9, |_| 6000.0, 1500.0, 120.0);
            // 편도 큐잉 평균 1.5ms(p95 ≈ 4.5ms)의 거친 회선: 표본 오차 = (q1 − q2)/2
            assert!(worst < 1000.0, "ppm {ppm}: 최악 오차 {worst}µs");
            let e = c.estimate(120e6).unwrap();
            assert!((e.drift_ppm - ppm).abs() < 30.0, "ppm {ppm}: 추정 {}", e.drift_ppm);
        }
    }

    /// P2-38-CS: Ping이 125 ms 간격이면 버킷마다 고를 표본이 4배라 나쁜 회선(편도 큐잉 평균 4 ms)의 최악 오차가 크게 준다.
    #[test]
    fn faster_pings_shrink_the_error_on_a_rough_line() {
        for ppm in [-200.0, 200.0] {
            let (_, slow) = run_every(500_000.0, ppm, 1e9, |_| 8000.0, 4000.0, 300.0);
            let (_, fast) = run_every(125_000.0, ppm, 1e9, |_| 8000.0, 4000.0, 300.0);
            assert!(fast < 2000.0 && fast < 0.6 * slow, "ppm {ppm}: 500 ms {slow:.0}µs → 125 ms {fast:.0}µs");
        }
    }

    /// P2-38-CS: 회선 지연이 바뀌는 순간 날아가던 Ping(가는 길 23 ms, 오는 길 8 ms)은 왕복이 근처 표본보다 짧은데 오프셋은
    /// 지연 차의 절반(7.5 ms) 틀린다. 넣으면 다음 표본이 올 때까지 추정을 끌고 갔다(시뮬레이션: 따르는 쪽 서보 오차 5.9 ms).
    #[test]
    fn a_sample_straddling_a_route_change_is_ignored() {
        let mut c = ClockSync::new();
        let mut t = 1e6;
        while t < 20e6 {
            c.on_sample(t, t + 46_000.0, t + 23_000.0 + 5e6);
            t += 125_000.0;
        }
        let n = c.samples();
        c.on_sample(t, t + 31_000.0, t + 23_000.0 + 5e6);
        assert_eq!(c.samples(), n, "어긋난 표본은 세지 않는다");
        assert!((c.estimate(t + 31_000.0).unwrap().offset_us - 5e6).abs() < 1.0);
        // 새 회선(편도 8 ms)의 표본은 추정과 맞으므로 받는다
        t += 125_000.0;
        c.on_sample(t, t + 16_000.0, t + 8_000.0 + 5e6);
        let e = c.estimate(t + 16_000.0).unwrap();
        assert_eq!(c.samples(), n + 1);
        assert!((e.offset_us - 5e6).abs() < 1.0 && (e.rtt_us - 16_000.0).abs() < 1.0, "{e:?}");
        // 큐잉으로 늦은 표본(오는 길만 +20 ms → 오프셋 10 ms 어긋남)은 왕복이 그만큼 길어 걸러지지 않는다 — 가중치가 줄인다
        t += 125_000.0;
        c.on_sample(t, t + 36_000.0, t + 8_000.0 + 5e6);
        assert_eq!(c.samples(), n + 2);
        assert!((c.estimate(t + 36_000.0).unwrap().offset_us - 5e6).abs() < 50.0);
    }

    /// P2-38-CS: 시계가 10 ms 뛰면 어긋난 표본 `CLEAN_SAMPLES`개(고른 회선 — 약 125 ms 간격이면 0.75초. 거친 회선은 `JUMP_SAMPLES`개)
    /// 뒤 새 값으로 다시 시작한다. 전에는 16초 창의 옛 표본과 새 표본에 직선을 맞추며 창이 빌 때까지 따라갔다.
    #[test]
    fn a_clock_jump_restarts_after_a_run_of_inconsistent_samples() {
        for jump in [10_000.0, -10_000.0] {
            let mut c = ClockSync::new();
            let mut t = 1e6;
            while t < 20e6 {
                c.on_sample(t, t + 16_000.0, t + 8_000.0 + 5e6);
                t += 125_000.0;
            }
            // 어긋난 표본이 이어지다 맞는 표본이 하나 끼면 처음부터 다시 센다
            let mut feed = |c: &mut ClockSync, off: f64| {
                c.on_sample(t, t + 16_000.0, t + 8_000.0 + 5e6 + off);
                t += 125_000.0;
                c.estimate(t).unwrap()
            };
            // 위아래로 번갈아 어긋나면(뛴 것이 아니다) 몇 개가 이어져도 다시 시작하지 않는다
            for k in 0..3 * JUMP_SAMPLES {
                let e = feed(&mut c, if k % 2 == 0 { 9_000.0 } else { -9_000.0 });
                assert!((e.offset_us - 5e6).abs() < 1.0 && e.samples > 100, "{k}: {e:?}");
            }
            feed(&mut c, 0.0);
            let before = c.samples();
            for round in 0..2 {
                for k in 1..CLEAN_SAMPLES {
                    let e = feed(&mut c, jump);
                    assert!((e.offset_us - 5e6).abs() < 1.0 && e.samples > 100 && e.restarts == 0, "{round}·{k}번째: 아직 옛 추정 {e:?}");
                }
                if round == 0 {
                    feed(&mut c, 0.0);
                }
            }
            assert_eq!(c.samples(), before + 1, "어긋난 표본은 세지 않는다");
            // 다시 시작: 어긋난 표본들 가운데 가장 좋은 것이 새 추정이고, 표본 8개를 받은 것으로 센다(소리가 끊기지 않는다)
            let e = feed(&mut c, jump);
            assert!((e.offset_us - 5e6 - jump).abs() < 1.0 && e.samples == JUMP_SAMPLES as u64, "{e:?}");
            // 다시 시작한 횟수를 알린다(음원 서보가 이 움직임을 빨리 따라간다) — 그 뒤의 표본에는 오르지 않는다
            assert_eq!(e.restarts, 1);
            let e = feed(&mut c, jump);
            assert!((e.offset_us - 5e6 - jump).abs() < 1.0 && e.samples == JUMP_SAMPLES as u64 + 1 && e.restarts == 1, "{e:?}");
        }
    }

    /// 도착 순서대로 넣는 표본열(왕복이 Ping 간격보다 길면 뒤바뀐다). 편도 8 ms + 지수 큐잉, 시계 ±200ppm, Ping 간격에 0~20 ms
    /// 흔들림(제어 스레드 주기), `jump` = (시각 µs, 상대 시계가 뛴 양 µs). 돌려주는 것: (t0, t3, 상대 시계) 목록과 참값 함수.
    fn arrivals(seed: u64, queue_mean: f64, every_us: f64, loss: f64, jump: Option<(f64, f64)>, secs: f64) -> (Vec<(f64, f64, f64)>, impl Fn(f64) -> f64) {
        arrivals_on(seed, queue_mean, every_us, loss, jump, secs, |_| 0.0)
    }

    /// `arrivals`에 한 방향(가는 쪽)에만 더해지는 지연 `extra(보낸 시각 µs) → µs`를 얹는다. 참값은 시계만이다(한 방향 지연은 추정을
    /// 그 절반만큼 치우치게 하지만 시계가 바뀐 것은 아니다).
    fn arrivals_on(seed: u64, queue_mean: f64, every_us: f64, loss: f64, jump: Option<(f64, f64)>, secs: f64, extra: impl Fn(f64) -> f64) -> (Vec<(f64, f64, f64)>, impl Fn(f64) -> f64) {
        arrivals_with(seed, queue_mean, every_us, loss, jump.as_slice(), secs, extra)
    }

    /// `arrivals_on`에 시계 뜀을 여러 번(`jumps` = (시각 µs, 뛴 양 µs)들 — 양은 쌓인다).
    fn arrivals_with(seed: u64, queue_mean: f64, every_us: f64, loss: f64, jumps: &[(f64, f64)], secs: f64, extra: impl Fn(f64) -> f64) -> (Vec<(f64, f64, f64)>, impl Fn(f64) -> f64) {
        arrivals_both(seed, queue_mean, every_us, loss, jumps, secs, extra, |_| 0.0)
    }

    /// `arrivals_with`에 오는 쪽에만 더해지는 지연 `back(보낸 시각 µs) → µs`(음수도 된다)를 얹는다. 두 방향이 반대로 바뀌는
    /// 경로 변화(가는 쪽 +A, 오는 쪽 −B)를 만든다 — 왕복은 A−B만 바뀌고 오프셋 표본은 (A+B)/2 움직인다.
    #[allow(clippy::too_many_arguments)]
    fn arrivals_both(seed: u64, queue_mean: f64, every_us: f64, loss: f64, jumps: &[(f64, f64)], secs: f64, extra: impl Fn(f64) -> f64, back: impl Fn(f64) -> f64) -> (Vec<(f64, f64, f64)>, impl Fn(f64) -> f64) {
        let jumps = jumps.to_vec();
        let mut rng = Rng(0x9E37_79B9_7F4A_7C15 ^ seed.wrapping_mul(0x2545_F491_4F6C_DD1D));
        let ppm = if seed.is_multiple_of(2) { 200.0 } else { -200.0 };
        let truth = move |t: f64| t * ppm * 1e-6 + 5e6 + jumps.iter().filter(|(at, _)| t >= *at).map(|j| j.1).sum::<f64>();
        let mut v = Vec::new();
        let mut t = 1e6;
        while t < secs * 1e6 {
            let d1 = 8000.0 + rng.exp(queue_mean) + extra(t);
            let d2 = 8000.0 + rng.exp(queue_mean) + back(t);
            if rng.next_f64() >= loss {
                v.push((t, t + d1 + d2, t + d1 + truth(t + d1)));
            }
            t += every_us + rng.next_f64() * 20_000.0;
        }
        v.sort_by(|a, b| a.1.total_cmp(&b.1));
        (v, truth)
    }

    /// PR #328 리뷰 M1: 매우 거친 회선(큐잉 평균 15·30 ms)이 고르게 이어질 때 — 시계도 경로도 그대로다 — 다시 시작하지 않고,
    /// 최악 오차가 거르기·뜀 감지를 넣기 전(develop 18aed454의 `ClockSync`, 같은 표본열 40씨앗 × 120초)보다 나쁘지 않다.
    /// 고치기 전에는 큐잉 30 ms · 125 ms 간격에서 200씨앗 가운데 101씨앗이 다시 시작했고 최악 오차가 11.3 → 29.9 ms였다.
    #[test]
    fn a_rough_steady_line_never_restarts_and_is_no_worse_than_before() {
        // (큐잉 평균 µs, Ping 간격 µs, 손실, develop의 최악 오차 µs)
        let cases = [
            (15_000.0, 125_000.0, 0.0, 5_686.0),
            (30_000.0, 125_000.0, 0.0, 11_321.0),
            (15_000.0, 125_000.0, 0.3, 6_630.0),
            (8_000.0, 500_000.0, 0.0, 6_063.0),
            (15_000.0, 500_000.0, 0.0, 11_343.0),
            (30_000.0, 500_000.0, 0.0, 19_312.0),
        ];
        for (queue, every, loss, before) in cases {
            let (mut worst, mut restarts): (f64, u32) = (0.0, 0);
            for seed in 1..=40 {
                let (v, truth) = arrivals(seed, queue, every, loss, None, 120.0);
                let mut c = ClockSync::new();
                let mut n = 0;
                for (t0, t3, r) in v {
                    c.on_sample(t0, t3, r);
                    restarts += (c.samples() < n) as u32;
                    n = c.samples();
                    if t3 >= 10e6 {
                        worst = worst.max((c.estimate(t3).unwrap().offset_us - truth(t3)).abs());
                    }
                }
            }
            assert_eq!(restarts, 0, "큐잉 {queue} 간격 {every} 손실 {loss}: 뛰지 않았는데 다시 시작");
            assert!(worst <= before, "큐잉 {queue} 간격 {every} 손실 {loss}: 최악 {worst:.0}µs > 전 {before:.0}µs");
        }
    }

    /// 거친 회선 위에서도 진짜 뜀(+50 ms)은 잡는다: 큐잉 평균 4 ms면 125 ms 간격에서 3초, 500 ms 간격에서 8초 안에 한 번 다시
    /// 시작하고 그때 추정이 새 값의 5 ms 안이다(전에는 16초 창이 빌 때까지 옛 값과 새 값 사이였다).
    #[test]
    fn a_real_jump_is_still_caught_on_a_rough_line() {
        for (every, within) in [(125_000.0, 3e6), (500_000.0, 8e6)] {
            for seed in 1..=40 {
                let (v, truth) = arrivals(seed, 4_000.0, every, 0.0, Some((60e6, 50_000.0)), 90.0);
                let mut c = ClockSync::new();
                let (mut n, mut restarts, mut at) = (0, 0, 0.0);
                for (t0, t3, r) in v {
                    c.on_sample(t0, t3, r);
                    if c.samples() < n {
                        restarts += 1;
                        at = t3;
                        let err = (c.estimate(t3).unwrap().offset_us - truth(t3)).abs();
                        assert!(err < 5_000.0, "간격 {every} 씨앗 {seed}: 다시 시작한 때 오차 {err:.0}µs");
                    }
                    n = c.samples();
                }
                assert!(restarts == 1 && (60e6..60e6 + within).contains(&at), "간격 {every} 씨앗 {seed}: 다시 시작 {restarts}회, {:.1}초", at / 1e6);
            }
        }
    }

    /// `at` 뒤 처음 다시 시작한 때(초, `at`부터)와 다시 시작한 횟수, `at + settle` 뒤의 최악 오차(µs).
    fn after_jump(v: Vec<(f64, f64, f64)>, truth: impl Fn(f64) -> f64, at: f64, settle: f64) -> (Option<f64>, u32, f64) {
        let mut c = ClockSync::new();
        let (mut first, mut before, mut worst) = (None, 0, 0.0f64);
        for (t0, t3, r) in v {
            c.on_sample(t0, t3, r);
            let e = c.estimate(t3).unwrap();
            if t3 < at {
                before = e.restarts;
            } else if e.restarts > before && first.is_none() {
                first = Some((t3 - at) / 1e6);
            }
            if t3 >= at + settle {
                worst = worst.max((e.offset_us - truth(t3)).abs());
            }
        }
        (first, c.restarts - before, worst)
    }

    /// P2-38-CS 서보 후속 2: 고른 회선(큐잉 평균 0.3·1 ms)에서는 ±2 ms 뜀도 뜀으로 센다 — 한 번 다시 시작하고 5초 뒤에는 0.7 ms 안이다.
    /// 전에는 거르기 문턱(4 ms) 아래라 세지 않았고 16초 창이 빌 때까지 옛 값과 새 값 사이였다(0.5 ms 안까지 13~15초).
    #[test]
    fn a_small_jump_is_caught_on_a_clean_line() {
        // (큐잉 평균 µs, 다시 시작까지 최대 초, 평균 초)
        for (queue, within, mean) in [(300.0, 1.5, 1.0), (1_000.0, 6.0, 1.6)] {
            for jump in [2_000.0, -2_000.0] {
                let mut sum = 0.0;
                for seed in 1..=40 {
                    let (v, truth) = arrivals(seed, queue, 125_000.0, 0.0, Some((60e6, jump)), 80.0);
                    let (first, n, worst) = after_jump(v, truth, 60e6, 5e6);
                    let first = first.unwrap_or(f64::INFINITY);
                    assert!(n == 1 && first <= within && worst < 700.0, "큐잉 {queue} 뜀 {jump} 씨앗 {seed}: 다시 시작 {n}회, {first:.2}초, 최악 {worst:.0}µs");
                    sum += first;
                }
                assert!(sum / 40.0 < mean, "큐잉 {queue} 뜀 {jump}: 평균 {:.2}초", sum / 40.0);
            }
        }
    }

    /// 작은 뜀을 세는 것은 고른 회선뿐이고, 고르게 이어지는 회선에서는(큐잉 평균 0.1~3 ms, 손실·500 ms 간격 포함) 다시 시작하지 않는다.
    #[test]
    fn a_steady_clean_line_never_restarts() {
        for (queue, every, loss) in [(100.0, 125_000.0, 0.0), (300.0, 125_000.0, 0.0), (1_000.0, 125_000.0, 0.0), (1_000.0, 125_000.0, 0.3), (1_500.0, 125_000.0, 0.0), (3_000.0, 125_000.0, 0.0), (300.0, 500_000.0, 0.0), (1_000.0, 500_000.0, 0.0)] {
            for seed in 1..=40 {
                let (v, _) = arrivals(seed, queue, every, loss, None, 120.0);
                let mut c = ClockSync::new();
                for (t0, t3, r) in v {
                    c.on_sample(t0, t3, r);
                }
                assert_eq!(c.restarts, 0, "큐잉 {queue} 간격 {every} 손실 {loss} 씨앗 {seed}");
            }
        }
    }

    /// 진단(`ClockEstimate::rules`): 표본마다 그때의 규칙 하나에 든다 — 고른 회선은 처음 8점 뒤 고른 회선 규칙, 다시 시작한 뒤 60초는
    /// 쉼, 거친 회선(큐잉 평균 30 ms)은 거친 회선 규칙.
    #[test]
    fn rule_counts_say_which_jump_rule_was_in_force() {
        let total = |r: RuleCounts| r.early + r.clean + r.backoff + r.rough;
        let (v, _) = arrivals(3, 300.0, 125_000.0, 0.0, None, 60.0);
        let mut c = ClockSync::new();
        for (t0, t3, r) in &v {
            c.on_sample(*t0, *t3, *r);
        }
        let r = c.estimate(v.last().unwrap().1).unwrap().rules;
        assert!(r.early > 0 && r.early < 80 && r.backoff == 0 && r.rough == 0 && r.clean > 350, "{r:?}");
        assert_eq!(total(r), v.len() as u32 - 1, "첫 표본(맞출 점이 없다)만 빠진다");
        // 30초째 한 방향 지연이 10 ms 준다: 다시 시작한 창은 점이 다시 8개가 될 때까지(약 6초) 연결 직후로 세고, 그 뒤 60초가 될
        // 때까지 쉰다(시계 뜀으로 다시 시작한 뒤에는 쉬지 않는다 — 아래)
        let (v, _) = arrivals_on(3, 300.0, 125_000.0, 0.0, None, 60.0, |t| if t < 30e6 { 10_000.0 } else { 0.0 });
        let mut c = ClockSync::new();
        for (t0, t3, r) in &v {
            c.on_sample(*t0, *t3, *r);
        }
        let r = c.estimate(v.last().unwrap().1).unwrap().rules;
        assert_eq!(c.restarts, 1);
        assert!(r.early > 80 && r.backoff > 120 && r.backoff < 200 && r.clean > 150 && r.rough == 0, "{r:?}");
        let (v, _) = arrivals(3, 300.0, 125_000.0, 0.0, Some((30e6, 10_000.0)), 60.0);
        let mut c = ClockSync::new();
        for (t0, t3, r) in &v {
            c.on_sample(*t0, *t3, *r);
        }
        let r = c.estimate(v.last().unwrap().1).unwrap().rules;
        assert_eq!(c.restarts, 1);
        assert!(r.early > 80 && r.backoff == 0 && r.clean > 300 && r.rough == 0, "{r:?}");
        let (v, _) = arrivals(3, 30_000.0, 125_000.0, 0.0, None, 60.0);
        let mut c = ClockSync::new();
        for (t0, t3, r) in &v {
            c.on_sample(*t0, *t3, *r);
        }
        let r = c.estimate(v.last().unwrap().1).unwrap().rules;
        assert!(r.rough > 350 && r.clean < 20, "{r:?}");
    }

    /// 두 방향의 지연이 반대로 오르내리는 회선: (가는 쪽 µs, 오는 쪽 µs, 바뀌어 있는 초, 주기 초). 큐잉 평균 0.3 ms, 125 ms 간격.
    const OPPOSITE: [(f64, f64, f64, f64); 5] = [
        (3_000.0, -3_000.0, 10.0, 20.0),
        (3_000.0, -3_000.0, 20.0, 40.0),
        (2_000.0, -1_000.0, 10.0, 20.0),
        (5_000.0, -1_000.0, 20.0, 40.0),
        (1_000.0, -1_000.0, 10.0, 20.0),
    ];

    /// `OPPOSITE`의 한 판을 130초 돌린다. `worst` = 10초 뒤 최악 오차(µs).
    fn opposite(seed: u64, out: f64, back: f64, on: f64, period: f64, worst: &mut f64) -> ClockSync {
        let up = move |t: f64| (t / 1e6) % period < on;
        let (v, truth) = arrivals_both(seed, 300.0, 125_000.0, 0.0, &[], 130.0, move |t| if up(t) { out } else { 0.0 }, move |t| if up(t) { back } else { 0.0 });
        let mut c = ClockSync::new();
        for (t0, t3, r) in v {
            c.on_sample(t0, t3, r);
            if t3 >= 10e6 {
                *worst = worst.max((c.estimate(t3).unwrap().offset_us - truth(t3)).abs());
            }
        }
        c
    }

    /// PR #368 리뷰 M1: 두 방향의 지연이 **반대로** 바뀌는 회선(경로가 통째로 바뀐다 — 가는 쪽 +A, 오는 쪽 −B)은 왕복이 A−B만
    /// 바뀌고 오프셋 표본이 (A+B)/2 움직여 시계 뜀과 가를 수 없다. 그것이 오르내리면 바뀔 때마다 시계 뜀으로 보고 다시 시작했다
    /// (가는 쪽 +3 · 오는 쪽 −3 ms가 10초마다: 130초에 씨앗마다 12회, develop 2회). 다시 시작이 60초 안에 두 번 이어지면 그 뒤의
    /// 후보는 시계 뜀으로 보지 않고(`JUMP_LIMIT_US`) 그런 후보가 이어지는 동안은 계속 그렇다 — 씨앗마다 많아야 4회다(둘은 처음 두 번,
    /// 나머지는 쉬는 동안 거르기 문턱 4 ms를 넘게 움직인 것 — 거친 회선의 잣대).
    #[test]
    fn a_line_whose_two_directions_change_oppositely_does_not_keep_restarting() {
        for (out, back, on, period) in OPPOSITE {
            for seed in 1..=40 {
                let c = opposite(seed, out, back, on, period, &mut 0.0);
                assert!(c.restarts <= 4, "가는 쪽 {out:+} · 오는 쪽 {back:+} µs {on}/{period}초 씨앗 {seed}: 다시 시작 {}회", c.restarts);
            }
        }
    }

    /// 시계 뜀이 60초 안에 세 번 이어지면 세 번째(2 ms — 거르기 문턱 아래)는 시계 뜀으로 받지 않는다(`JUMP_LIMIT_US` — 되풀이되는 것은 회선이다). 두 번째까지는
    /// 약 1초에 잡고, 마지막 뜀에서 60초가 지난 뒤의 뜀은 다시 잡는다.
    #[test]
    fn clock_jump_restarts_are_limited_to_two_a_minute() {
        for seed in 1..=20 {
            let jumps = [(30e6, 2_000.0), (45e6, 2_000.0), (60e6, 2_000.0), (170e6, 2_000.0)];
            let (v, _) = arrivals_with(seed, 300.0, 125_000.0, 0.0, &jumps, 180.0, |_| 0.0);
            let mut c = ClockSync::new();
            let mut at = [0u32; 4];
            for (t0, t3, r) in v {
                c.on_sample(t0, t3, r);
                for (k, t) in [33e6, 48e6, 63e6, 173e6].into_iter().enumerate() {
                    if t3 <= t {
                        at[k] = c.restarts;
                    }
                }
            }
            assert_eq!(at, [1, 2, 2, 3], "씨앗 {seed}: 뜀 3초 뒤까지의 다시 시작 수");
        }
    }

    /// PR #359 리뷰 M1: 한 방향 지연이 오르내리는 회선(다른 트래픽이 한쪽 큐를 채웠다 비운다)에서 지연이 줄 때마다 다시 시작하지
    /// 않는다. 줄어든 뒤의 표본은 뜀처럼 보이는데(왕복이 창의 옛 점들만큼 짧고 오프셋이 다르다) 다시 시작해도 추정이 더 맞아지지
    /// 않고 창과 기울기만 버린다. e049f92c는 +5 ms가 10초마다 오르내리는 회선에서 130초에 씨앗마다 6회까지 다시 시작했다
    /// (develop 0회) — 지금은 많아야 1회(창에 오른 흔적이 없는 첫 번째)이고, 최악 오차는 develop보다 나쁘지 않다.
    #[test]
    fn a_line_whose_one_way_delay_wavers_does_not_keep_restarting() {
        // (더해지는 양 µs, 올라 있는 초, 주기 초, 올라서 시작하나, 큐잉 평균 µs, 씨앗당 다시 시작 한도, develop의 10초 뒤 최악 오차 µs — 300씨앗)
        let cases = [
            (1_000.0, 10.0, 20.0, true, 300.0, 0, 730.0),
            (2_000.0, 10.0, 20.0, true, 300.0, 1, 1_360.0),
            (3_000.0, 20.0, 40.0, true, 300.0, 1, 2_130.0),
            (5_000.0, 20.0, 40.0, true, 300.0, 1, 3_510.0),
            (5_000.0, 20.0, 40.0, true, 1_000.0, 1, 3_830.0),
            (5_000.0, 10.0, 20.0, true, 300.0, 1, 3_300.0),
            (5_000.0, 10.0, 20.0, false, 300.0, 0, 3_260.0),
            (5_000.0, 20.0, 40.0, false, 300.0, 0, 3_430.0),
            (3_000.0, 20.0, 40.0, false, 300.0, 1, 2_080.0),
            (5_000.0, 6.0, 30.0, true, 300.0, 1, 2_310.0),
            // 거르기 문턱(4 ms)을 넘는 +10 ms는 오를 때마다 전부터 다시 시작했다(develop 씨앗당 6~7회): 그보다 늘지 않는다
            (10_000.0, 10.0, 20.0, true, 300.0, 7, 6_860.0),
            (10_000.0, 10.0, 20.0, false, 300.0, 6, 6_870.0),
        ];
        for (amp, on, period, on_first, queue, limit, before) in cases {
            let mut worst = 0.0f64;
            for seed in 1..=40 {
                let extra = move |t: f64| {
                    let phase = (t / 1e6) % period;
                    if (on_first && phase < on) || (!on_first && phase >= period - on) { amp } else { 0.0 }
                };
                let (v, truth) = arrivals_on(seed, queue, 125_000.0, 0.0, None, 130.0, extra);
                let mut c = ClockSync::new();
                for (t0, t3, r) in v {
                    c.on_sample(t0, t3, r);
                    if t3 >= 10e6 {
                        worst = worst.max((c.estimate(t3).unwrap().offset_us - truth(t3)).abs());
                    }
                }
                assert!(c.restarts <= limit, "+{amp} µs {on}/{period}초 올라서 시작 {on_first} 큐잉 {queue} 씨앗 {seed}: 다시 시작 {}회", c.restarts);
            }
            assert!(worst <= before + 150.0, "+{amp} µs {on}/{period}초 올라서 시작 {on_first} 큐잉 {queue}: 최악 {worst:.0} µs (develop {before})");
        }
        // 톱니(30초에 걸쳐 0 → 4 ms로 오르다 뚝 떨어진다)
        for seed in 1..=40 {
            let (v, _) = arrivals_on(seed, 300.0, 125_000.0, 0.0, None, 130.0, |t| ((t / 1e6) % 30.0) / 30.0 * 4_000.0);
            let mut c = ClockSync::new();
            for (t0, t3, r) in v {
                c.on_sample(t0, t3, r);
            }
            assert_eq!(c.restarts, 0, "톱니 씨앗 {seed}");
        }
    }

    /// P2-38 서보 후속 3: 고른 회선의 규칙이 쉬는 동안(다시 시작 뒤 60초 · 기준 지연이 오른 것을 본 뒤 30초)에도 **시계 뜀**은
    /// 잡는다. 쉬는 까닭은 한 방향 지연이 줄 때의 표본이 뜀처럼 보인다는 것인데, 그 표본은 왕복도 같이 줄어 있다 — 왕복이
    /// 그대로인 움직임(`JUMP_MOVE_US`)은 쉬는 중에도 받는다. +2 ms 뜀으로 다시 시작한 15초 뒤와 4초 뒤(점 8개 전)의 두 번째 뜀을
    /// 한 번에 잡고 8초 뒤 오차가 1.5 ms 안이다. 전에는 쉬는 동안 6 ms 아래의 뜀을 못 잡아 15초가 걸렸다(300씨앗, 큐잉 0.3 ms:
    /// +3 ms 0/300 → 300/300 평균 0.76초, 4초 뒤 +2 ms 0/300 → 300/300 평균 0.78초).
    #[test]
    fn a_jump_is_caught_while_the_clean_rule_rests() {
        // (큐잉 평균 µs, 두 번째 뜀까지 초, 두 번째 뜀 µs, 그 뒤 다시 시작까지 한도 초)
        let cases = [
            (300.0, 15.0, 10_000.0, 1.2),
            (300.0, 15.0, -10_000.0, 1.2),
            (300.0, 15.0, 2_000.0, 1.5),
            (300.0, 15.0, -2_000.0, 1.5),
            (300.0, 15.0, 3_000.0, 1.2),
            (1_000.0, 15.0, 10_000.0, 1.2),
            (1_000.0, 15.0, 3_000.0, 2.0),
            (300.0, 4.0, 10_000.0, 1.2),
            (300.0, 4.0, 2_000.0, 1.5),
            (300.0, 4.0, -2_000.0, 1.5),
            (1_000.0, 4.0, -10_000.0, 1.5),
        ];
        for (queue, gap, second, within) in cases {
            for seed in 1..=40 {
                let (first_at, at) = (30e6, 30e6 + gap * 1e6);
                let (v, truth) = arrivals_with(seed, queue, 125_000.0, 0.0, &[(first_at, 2_000.0), (at, second)], 30.0 + gap + 20.0, |_| 0.0);
                let mut c = ClockSync::new();
                let (mut before, mut first, mut worst) = (0, None, 0.0f64);
                for (t0, t3, r) in v {
                    c.on_sample(t0, t3, r);
                    if t3 < at {
                        before = c.restarts;
                    } else if c.restarts > before && first.is_none() {
                        first = Some((t3 - at) / 1e6);
                    }
                    if t3 >= at + 8e6 {
                        worst = worst.max((c.estimate(t3).unwrap().offset_us - truth(t3)).abs());
                    }
                }
                assert_eq!(before, 1, "큐잉 {queue} 씨앗 {seed}: 첫 뜀(+2 ms)은 한 번 잡는다");
                assert!(c.restarts == 2 && first.is_some_and(|f| f <= within), "큐잉 {queue} {gap}초 뒤 {second} 씨앗 {seed}: {first:?}초, 모두 {}회", c.restarts);
                assert!(worst < 1_500.0, "큐잉 {queue} {gap}초 뒤 {second} 씨앗 {seed}: 8초 뒤 최악 {worst:.0} µs");
            }
        }
    }

    /// 쉼은 한 방향 지연의 변화에는 그대로 걸려 있다(PR #359 리뷰 M1의 뜻): 30초째 +5 ms 오른 지연이 15초 뒤 내려도 다시
    /// 시작하지 않는다 — 왕복이 5 ms 줄면서 오프셋이 그 절반 안에서 움직인 것은 회선이 한 일이다. 시계 뜀으로 다시 시작한 뒤에는
    /// 쉬지 않는다(오르내리는 회선과 상관없는 사건이다): 그 15초 뒤의 한 방향 지연 감소(−5 ms)는 처음 것처럼 한 번 잡는다.
    #[test]
    fn a_delay_drop_after_a_rise_still_waits_but_not_after_a_clock_jump() {
        for seed in 1..=40 {
            let (v, _) = arrivals_on(seed, 300.0, 125_000.0, 0.0, None, 70.0, |t| if (30e6..45e6).contains(&t) { 5_000.0 } else { 0.0 });
            let mut c = ClockSync::new();
            for (t0, t3, r) in v {
                c.on_sample(t0, t3, r);
            }
            assert_eq!(c.restarts, 0, "올랐다 내림 씨앗 {seed}");
            let (v, truth) = arrivals_with(seed, 300.0, 125_000.0, 0.0, &[(30e6, 2_000.0)], 70.0, |t| if t < 45e6 { 5_000.0 } else { 0.0 });
            let (first, n, worst) = after_jump(v, truth, 45e6, 3e6);
            assert!(n == 1 && first.is_some_and(|f| f <= 1.2) && worst < 700.0, "뜀 뒤 지연 감소 씨앗 {seed}: {first:?}초, {n}회, 최악 {worst:.0} µs");
        }
    }

    /// ±1 ms 뜀도 고른 회선(큐잉 평균 0.3 ms)에서는 잡는다: 왕복이 그대로인 움직임이면 `MOVE_MIN_US` 아래여도 받는다. 전에는
    /// 300씨앗 가운데 117~119회만 잡았다(움직임이 1 ms를 넘게 재진 회) — 지금 296~298회, 평균 1.1초.
    #[test]
    fn a_one_ms_jump_is_caught_on_a_clean_line() {
        for jump in [1_000.0, -1_000.0] {
            let mut caught = 0;
            for seed in 1..=40 {
                let (v, truth) = arrivals(seed, 300.0, 125_000.0, 0.0, Some((60e6, jump)), 80.0);
                let (first, n, worst) = after_jump(v, truth, 60e6, 5e6);
                assert!(n <= 1 && worst < 700.0, "뜀 {jump} 씨앗 {seed}: {n}회, 최악 {worst:.0} µs");
                caught += first.is_some_and(|f| f <= 3.0) as u32;
            }
            assert!(caught >= 37, "뜀 {jump}: 3초 안에 잡은 회 {caught}/40");
        }
    }
    /// PR #359 리뷰 M2: 한 방향 지연이 줄어든 것을 꼬리 없이 잡는다. 줄어든 뒤의 표본은 창에 넣지 않으므로 그 표본들의 큐잉 몫을
    /// 옛(긴) 왕복에 견줘 0으로 쟀고, 서로 맞지 않는다며 처음부터 다시 세어 큐잉 1 ms에서 최대 4.2초가 걸렸다(develop 1.13초,
    /// 다만 −10 ms는 300씨앗 가운데 237을 놓쳤다). 후보의 표본들 가운데 최소 왕복에 견준다 — 300씨앗에서 평균 0.77초, 최대 1.13초.
    #[test]
    fn a_one_way_delay_drop_is_caught_without_a_tail() {
        for drop in [10_000.0, 20_000.0, 40_000.0] {
            for seed in 1..=60 {
                let (v, truth) = arrivals_on(seed, 1_000.0, 125_000.0, 0.0, None, 75.0, move |t| if t < 60e6 { drop } else { 0.0 });
                let (first, n, _) = after_jump(v, truth, 60e6, 5e6);
                assert!(n == 1 && first.is_some_and(|f| f <= 1.5), "−{drop} µs 씨앗 {seed}: {first:?}초, {n}회");
            }
        }
    }

    /// PR #359 리뷰 L1: Ping 간격이 길면(500 ms) 고른 회선 규칙을 쓰지 않는다 — 후보를 모으는 표본 32개가 16초라 붙들어 둔 추정이
    /// 낡는다. e049f92c는 아래 판들에서 300씨앗에 1~4회, 한 방향이 4초 붐볐다 6초 풀리는 회선에서 191회 다시 시작했다(develop 0).
    #[test]
    fn a_slow_ping_line_never_restarts() {
        for (queue, loss) in [(1_000.0, 0.3), (1_500.0, 0.3), (2_000.0, 0.0), (2_000.0, 0.3), (3_000.0, 0.0), (4_000.0, 0.0)] {
            for seed in 1..=60 {
                let (v, _) = arrivals(seed, queue, 500_000.0, loss, None, 120.0);
                let mut c = ClockSync::new();
                for (t0, t3, r) in v {
                    c.on_sample(t0, t3, r);
                }
                assert_eq!(c.restarts, 0, "큐잉 {queue} 손실 {loss} 씨앗 {seed}");
            }
        }
        for seed in 1..=60 {
            let (v, _) = arrivals_on(seed, 300.0, 500_000.0, 0.0, None, 120.0, |t| if (t / 1e6) % 10.0 < 4.0 { 5_000.0 } else { 0.0 });
            let mut c = ClockSync::new();
            for (t0, t3, r) in v {
                c.on_sample(t0, t3, r);
            }
            assert_eq!(c.restarts, 0, "4초 붐빔 / 6초 풀림 씨앗 {seed}");
        }
    }

    /// P2-38-CS 서보 후속 2: 연결 직후(점 8개가 모이기 전 — 거르기 전)의 ±10 ms 뜀도 다시 시작으로 잡는다. 전에는 세지 않아 옛 표본과
    /// 새 표본에 직선을 맞추며 16초를 끌었다. 연결 뒤 첫 1초(거칠기를 모르는 동안)는 세지 않는다.
    #[test]
    fn a_jump_soon_after_connecting_is_caught() {
        for at in [2.2e6, 4.2e6, 6.2e6] {
            for jump in [10_000.0, -10_000.0] {
                // 큐잉 0.3 ms: 모두 1.5초 안. 큐잉 1 ms: 모두 2.5초 안
                for (queue, within, need) in [(300.0, 1.5, 40), (1_000.0, 2.5, 40)] {
                    let hit = (1..=40).filter(|&seed| {
                        let (v, truth) = arrivals(seed, queue, 125_000.0, 0.0, Some((at, jump)), 30.0);
                        after_jump(v, truth, at, 0.0).0.is_some_and(|first| first <= within)
                    });
                    let hit = hit.count();
                    assert!(hit >= need, "{:.1}초 뜀 {jump} 큐잉 {queue}: {within}초 안에 잡은 회 {hit}/40", at / 1e6);
                }
            }
        }
    }

    /// 다시 시작한 창은 앞 창의 기울기를 이어 쓴다: 뜀은 오프셋만 옮긴다. 없으면 새 창이 기울기를 얻는 3초 동안 ±200ppm 시계는 초당
    /// 0.2 ms씩 뒤처진다. 넘겨받은 기울기는 다시 넘기지 않는다(틀린 기울기가 다시 시작을 되풀이해 부르지 않게).
    #[test]
    fn the_slope_carries_over_a_restart_once() {
        let mut c = ClockSync::new();
        let truth = |t: f64, jumped: f64| t * 200e-6 + 5e6 + jumped;
        let mut t = 1e6;
        let mut feed = |c: &mut ClockSync, jumped: f64| {
            c.on_sample(t, t + 16_000.0, t + 8_000.0 + truth(t + 8_000.0, jumped));
            t += 125_000.0;
            let e = c.estimate(t).unwrap();
            (e, (e.offset_us - truth(t, jumped)).abs())
        };
        for _ in 0..240 {
            feed(&mut c, 0.0);
        }
        for k in 0..CLEAN_SAMPLES + 48 {
            let (e, err) = feed(&mut c, 10_000.0);
            if k + 1 >= CLEAN_SAMPLES {
                assert!(e.restarts == 1 && (e.drift_ppm - 200.0).abs() < 1.0 && err < 5.0, "{k}: {e:?}, 오차 {err:.1}µs");
            }
        }
        // 6초 뒤 또 뛴다: 이 창의 기울기는 넘겨받은 것이라 새 창은 기울기 없이 시작한다
        for _ in 0..JUMP_SAMPLES {
            feed(&mut c, 20_000.0);
        }
        let (e, _) = feed(&mut c, 20_000.0);
        assert!(e.restarts == 2 && e.drift_ppm == 0.0, "{e:?}");
        // 창이 넉넉해지면 스스로 맞춘 기울기로 돌아온다
        for _ in 0..100 {
            feed(&mut c, 20_000.0);
        }
        let (e, err) = feed(&mut c, 20_000.0);
        assert!(e.restarts == 2 && (e.drift_ppm - 200.0).abs() < 1.0 && err < 5.0, "{e:?}, 오차 {err:.1}µs");
    }

    #[test]
    fn symmetric_rtt_change_keeps_offset() {
        // 20초에 편도 5ms → 20ms(대칭), 60초에 다시 3ms
        let one_way = |t: f64| if t < 20e6 { 5000.0 } else if t < 60e6 { 20_000.0 } else { 3000.0 };
        let (_, worst) = run(150.0, 777.0, one_way, 1000.0, 100.0);
        assert!(worst < 500.0, "최악 오차 {worst}µs");
    }

    #[test]
    fn old_engine_pongs_mark_unsupported() {
        // PR #34 L4: 시계 없는 Pong만 오면 몇 초 뒤 "지원 안 함", 시계 표본이 하나라도 있으면 아님
        let mut c = ClockSync::new();
        for _ in 0..PLAIN_PONGS_UNSUPPORTED - 1 {
            c.on_plain_pong();
        }
        assert!(!c.unsupported(), "너무 이르게 판단하지 않는다");
        c.on_plain_pong();
        assert!(c.unsupported());
        c.on_sample(0.0, 2000.0, 5000.0);
        assert!(!c.unsupported(), "시계 표본이 오면 지원");
        // 아무 Pong도 없으면(연결 전) 지원 안 함으로 보지 않는다
        assert!(!ClockSync::new().unsupported());
    }

    #[test]
    fn reports_extrapolation_distance() {
        // PR #34 L6: 직선 무게중심(16초 창, 가중 균등이면 약 8초 전)에서 요청 시각까지의 거리를 알린다.
        // (최근 가중을 키우는 안은 시뮬레이션에서 최악 오차만 늘고 평균 치우침은 그대로라 택하지 않음, 설계 1.4절)
        let (c, _) = run(0.0, 0.0, |_| 5000.0, 0.0, 60.0);
        let e = c.estimate(60e6).unwrap();
        assert!(e.extrapolation_us > 6e6 && e.extrapolation_us < 10e6, "외삽 거리 {}µs", e.extrapolation_us);
        // 요청 시각이 미래로 갈수록 그만큼 늘어난다
        let later = c.estimate(61e6).unwrap();
        assert!((later.extrapolation_us - e.extrapolation_us - 1e6).abs() < 1.0);
    }

    /// 창이 다 빌 만큼 끊긴 뒤에는 표본 수도 0부터다(#301 재리뷰 L7): 남은 것은 새 표본 하나뿐이라 그 큐잉만큼 틀릴 수 있다.
    /// 짧은 끊김은 옛 표본이 창에 남으므로 이어 센다.
    #[test]
    fn sample_count_restarts_after_a_long_outage() {
        for (outage_s, want) in [(10.0, 5), (20.0, 1)] {
            let mut c = ClockSync::new();
            for k in 0..4 {
                let t = 1e6 + k as f64 * 500e3;
                c.on_sample(t, t + 10e3, t + 5e3);
            }
            let t = 2.5e6 + outage_s * 1e6;
            assert_eq!(c.estimate(t).unwrap().samples, want - 1, "{outage_s}초: 새 표본이 오기 전");
            c.on_sample(t, t + 10e3, t + 5e3);
            assert_eq!(c.estimate(t + 10e3).unwrap().samples, want, "{outage_s}초");
            assert!(!c.unsupported());
        }
    }

    /// 사건(`at`) 뒤의 요약: (3초 안에 다시 시작한 씨앗 수, 첫 다시 시작까지 평균·최대 초, 0.5 ms 안에 머물기까지 평균·최대 초,
    /// 사건 뒤 다시 시작 합계, 사건 뒤 최악 오차 µs).
    fn scan_event(seeds: u64, at: f64, make: impl Fn(u64) -> (Vec<(f64, f64, f64)>, Box<dyn Fn(f64) -> f64>)) -> String {
        let (mut caught, mut sum, mut max, mut settle_sum, mut settle_max, mut restarts, mut worst) = (0, 0.0, 0.0f64, 0.0, 0.0f64, 0, 0.0f64);
        for seed in 1..=seeds {
            let (v, truth) = make(seed);
            let mut c = ClockSync::new();
            let (mut before, mut first, mut settled) = (0, None, 0.0f64);
            for (t0, t3, r) in v {
                c.on_sample(t0, t3, r);
                if t3 < at {
                    before = c.restarts;
                    continue;
                }
                if c.restarts > before && first.is_none() {
                    first = Some((t3 - at) / 1e6);
                }
                let err = (c.estimate(t3).unwrap().offset_us - truth(t3)).abs();
                worst = worst.max(err);
                if err > 500.0 {
                    settled = (t3 - at) / 1e6;
                }
            }
            restarts += c.restarts - before;
            if let Some(f) = first.filter(|f| *f <= 3.0) {
                caught += 1;
                sum += f;
                max = max.max(f);
            }
            settle_sum += settled;
            settle_max = settle_max.max(settled);
        }
        format!(
            "3초 안 {caught}/{seeds} (평균 {:.2} 최대 {:.2}초) | 0.5 ms 안까지 평균 {:.1} 최대 {:.1}초 | 다시 시작 {restarts} | 최악 {:.2} ms",
            if caught > 0 { sum / caught as f64 } else { 0.0 },
            max,
            settle_sum / seeds as f64,
            settle_max,
            worst / 1e3
        )
    }

    /// 측정(P2-38 서보 후속 3): 시계 뜀·한 방향 지연 감소를 크기별로 — 사건 하나, 다시 시작 뒤 쉬는 동안의 두 번째 사건, 올랐다
    /// 내리는 지연, 오르내리는 회선, 뜀 없는 회선의 거짓 다시 시작. 125 ms 간격, 편도 8 ms, ±200ppm.
    #[test]
    #[ignore = "측정: cargo test --release -p band-dsp --lib clock::tests::followup_scan -- --ignored --nocapture (BAND_CLOCK_SEEDS)"]
    fn followup_scan() {
        let seeds: u64 = std::env::var("BAND_CLOCK_SEEDS").ok().and_then(|s| s.parse().ok()).unwrap_or(300);
        type Samples = Vec<(f64, f64, f64)>;
        fn boxed<F: Fn(f64) -> f64 + 'static>((v, truth): (Samples, F)) -> (Samples, Box<dyn Fn(f64) -> f64>) {
            (v, Box::new(truth))
        }
        println!("── 사건 하나(60초째) ──");
        for queue in [300.0, 1_000.0] {
            for jump in [1_000.0, -1_000.0, 1_500.0, 2_000.0, -2_000.0, 3_000.0, 6_000.0, 10_000.0] {
                let r = scan_event(seeds, 60e6, |s| boxed(arrivals(s, queue, 125_000.0, 0.0, Some((60e6, jump)), 85.0)));
                println!("큐잉 {queue} 시계 뜀 {jump:+} µs | {r}");
            }
            for drop in [2_000.0, 5_000.0, 10_000.0, 20_000.0] {
                let r = scan_event(seeds, 60e6, |s| boxed(arrivals_on(s, queue, 125_000.0, 0.0, None, 85.0, move |t| if t < 60e6 { drop } else { 0.0 })));
                println!("큐잉 {queue} 한 방향 −{drop} µs | {r}");
            }
        }
        println!("── +2 ms 뜀(30초째)으로 다시 시작한 뒤의 두 번째 사건 ──");
        for gap in [15.0, 4.0, 40.0] {
            let at = 30e6 + gap * 1e6;
            for queue in [300.0, 1_000.0] {
                for jump in [1_000.0, 2_000.0, -2_000.0, 3_000.0, 4_500.0, 5_000.0, 6_000.0, 10_000.0, -10_000.0] {
                    let r = scan_event(seeds, at, |s| boxed(arrivals_with(s, queue, 125_000.0, 0.0, &[(30e6, 2_000.0), (at, jump)], 30.0 + gap + 25.0, |_| 0.0)));
                    println!("{gap}초 뒤 큐잉 {queue} 시계 뜀 {jump:+} µs | {r}");
                }
                for drop in [5_000.0, 10_000.0, 20_000.0] {
                    let r = scan_event(seeds, at, |s| boxed(arrivals_with(s, queue, 125_000.0, 0.0, &[(30e6, 2_000.0)], 30.0 + gap + 25.0, move |t| if t < at { drop } else { 0.0 })));
                    println!("{gap}초 뒤 큐잉 {queue} 한 방향 −{drop} µs | {r}");
                }
            }
        }
        println!("── 30초째 오른 한 방향 지연이 내릴 때 ──");
        for amp in [5_000.0, 10_000.0, 20_000.0] {
            for queue in [300.0, 1_000.0] {
                for after in [15.0, 40.0, 70.0] {
                    let at = 30e6 + after * 1e6;
                    let r = scan_event(seeds, at, |s| boxed(arrivals_on(s, queue, 125_000.0, 0.0, None, 30.0 + after + 25.0, move |t| if (30e6..at).contains(&t) { amp } else { 0.0 })));
                    println!("+{amp} µs 큐잉 {queue} {after}초 뒤 내림 | {r}");
                }
            }
        }
        println!("── 한 방향 지연이 오르내리는 회선(130초): 다시 시작 합계 (씨앗 최대) · 10초 뒤 최악 오차 ──");
        let wave = |name: &str, queue: f64, every: f64, extra: &dyn Fn(f64) -> f64| {
            let (mut total, mut most, mut worst) = (0, 0, 0.0f64);
            for seed in 1..=seeds {
                let (v, truth) = arrivals_on(seed, queue, every, 0.0, None, 130.0, extra);
                let mut c = ClockSync::new();
                for (t0, t3, r) in v {
                    c.on_sample(t0, t3, r);
                    if t3 >= 10e6 {
                        worst = worst.max((c.estimate(t3).unwrap().offset_us - truth(t3)).abs());
                    }
                }
                total += c.restarts;
                most = most.max(c.restarts);
            }
            println!("{name} 큐잉 {queue} | {total} ({most}) · {:.2} ms", worst / 1e3);
        };
        for (amp, on, period, on_first, queue) in [
            (1_000.0, 10.0, 20.0, true, 300.0),
            (2_000.0, 10.0, 20.0, true, 300.0),
            (2_000.0, 10.0, 20.0, false, 300.0),
            (3_000.0, 20.0, 40.0, true, 300.0),
            (3_000.0, 20.0, 40.0, false, 300.0),
            (5_000.0, 20.0, 40.0, true, 300.0),
            (5_000.0, 20.0, 40.0, true, 1_000.0),
            (5_000.0, 20.0, 40.0, false, 300.0),
            (5_000.0, 10.0, 20.0, true, 300.0),
            (5_000.0, 10.0, 20.0, false, 300.0),
            (5_000.0, 6.0, 30.0, true, 300.0),
            (5_000.0, 60.0, 120.0, false, 300.0),
            (10_000.0, 10.0, 20.0, true, 300.0),
            (10_000.0, 10.0, 20.0, false, 300.0),
            (10_000.0, 20.0, 40.0, false, 300.0),
        ] {
            let extra = move |t: f64| {
                let phase = (t / 1e6) % period;
                if (on_first && phase < on) || (!on_first && phase >= period - on) { amp } else { 0.0 }
            };
            wave(&format!("+{amp} µs {on}/{period}초 {}", if on_first { "올라서 시작" } else { "내려서 시작" }), queue, 125_000.0, &extra);
        }
        wave("톱니 0→4 ms 30초", 300.0, 125_000.0, &|t| ((t / 1e6) % 30.0) / 30.0 * 4_000.0);
        wave("+5 ms 4초 붐빔/6초 풀림, 500 ms 간격", 300.0, 500_000.0, &|t| if (t / 1e6) % 10.0 < 4.0 { 5_000.0 } else { 0.0 });
        println!("── 두 방향이 반대로 바뀌는 회선(130초, 시계 뜀 없음): 다시 시작 합계 (씨앗 최대) · 10초 뒤 최악 오차 ──");
        for (out, back, on, period) in OPPOSITE {
            let (mut total, mut most, mut worst) = (0, 0, 0.0f64);
            for seed in 1..=seeds {
                let c = opposite(seed, out, back, on, period, &mut worst);
                total += c.restarts;
                most = most.max(c.restarts);
            }
            println!("가는 쪽 {out:+} · 오는 쪽 {back:+} µs {on}/{period}초 | {total} ({most}) · {:.2} ms", worst / 1e3);
        }
        println!("── 뜀 없는 회선의 거짓 다시 시작(120초) ──");
        let (mut total, mut cases) = (0, 0);
        for queue in [100.0, 300.0, 600.0, 1_000.0, 1_500.0, 2_000.0, 3_000.0, 4_000.0, 8_000.0, 30_000.0] {
            for loss in [0.0, 0.3] {
                for every in [125_000.0, 250_000.0, 500_000.0] {
                    let n: u32 = (1..=seeds)
                        .map(|seed| {
                            let (v, _) = arrivals(seed, queue, every, loss, None, 120.0);
                            let mut c = ClockSync::new();
                            for (t0, t3, r) in v {
                                c.on_sample(t0, t3, r);
                            }
                            c.restarts
                        })
                        .sum();
                    cases += 1;
                    total += n;
                    if n > 0 {
                        println!("큐잉 {queue} 손실 {loss} 간격 {every}: {n}회");
                    }
                }
            }
        }
        println!("{cases}판 합계 {total}회");
    }

    #[test]
    fn rejects_bad_samples() {
        let mut c = ClockSync::new();
        c.on_sample(10.0, 5.0, 0.0);
        c.on_sample(0.0, 3e6, 0.0);
        c.on_sample(0.0, 10.0, f64::NAN);
        assert_eq!(c.samples(), 0);
    }
}
