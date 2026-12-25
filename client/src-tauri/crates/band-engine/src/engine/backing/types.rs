//! 음원 함께 재생(P2-38) 계약 DTO와 한도(`native-engine-design.md` 1.6절·4절). 스레드·락·I/O 없음.

use serde::{Deserialize, Serialize};

/// 스템 이름(계약). 이 밖의 이름은 `begin`이 거부한다. 켜기/끄기·트랙별 음량은 이 순서의 칸에 둔다.
pub(crate) const STEM_NAMES: [&str; 7] = ["vocals", "drums", "bass", "piano", "guitar", "other", "mix"];
/// 스템 이름 수.
pub(crate) const STEM_SLOTS: usize = STEM_NAMES.len();

/// 엔진 쪽 한도(설계 2.2절): 스템 ≤ 6개, 스템당 ≤ 24 MB, 합계 ≤ 100 MB. 길이는 `band_dsp::backing::index::MAX_TRACK_FRAMES`.
pub(crate) const MAX_STEMS: usize = 6;
pub const MAX_STEM_BYTES: u64 = 24 * 1024 * 1024;
pub(crate) const MAX_TOTAL_BYTES: u64 = 100 * 1024 * 1024;

/// 서보 |오차| 히스토그램(진단 — `BackingDiag::err_hist`, 진단 zip `backing.errHist`)의 칸 폭(ms)과 칸 수. 칸 i = [i × 폭, (i+1) × 폭),
/// 마지막 칸은 그 위 전부(20 ms 이상). 진단 형식(`diag::export::FORMAT` 4)의 계약이라 바꾸면 형식을 올리고 결과표 도구도 고친다.
pub const SERVO_ERR_BIN_MS: f64 = 0.05;
pub const SERVO_ERR_BINS: usize = 401;

/// |오차|(트랙 프레임 — 트랙은 늘 48 kHz)가 드는 칸.
pub(crate) fn servo_err_bin(err_frames: f64) -> usize {
    let ms = err_frames.abs() / 48.0;
    if ms.is_finite() { ((ms / SERVO_ERR_BIN_MS) as usize).min(SERVO_ERR_BINS - 1) } else { SERVO_ERR_BINS - 1 }
}

/// 스템 이름 → 칸 번호.
pub(crate) fn stem_slot(name: &str) -> Option<usize> {
    STEM_NAMES.iter().position(|n| *n == name)
}

/// `engine_backing_begin`의 스템 하나: 이름과 파일 바이트 수.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingStemInfo {
    pub name: String,
    pub bytes: u64,
}

/// `engine_set_backing_transport`의 입력: "기준 시계 `start_us`에 트랙 프레임 `pos_frames`가 귀에 닿는다"(설계 2.4절).
/// `start_us`를 비운 재생은 내 시계로 지금 + 1초다. `ref_peer_id` = 시계의 주인(없으면 나).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingTransport {
    pub playing: bool,
    /// 트랙 프레임(48 kHz).
    pub pos_frames: u64,
    #[serde(default)]
    pub start_us: Option<f64>,
    #[serde(default)]
    pub ref_peer_id: Option<String>,
}

/// 올릴 파일(원본) 크기 상한: 50 MB(설계 1.5절).
pub(crate) const MAX_SOURCE_BYTES: u64 = 50 * 1024 * 1024;
/// 올리기 변환(`engine_backing_convert_push`)의 원본 조각 하나의 상한(바이트, 4 MiB). 어댑터가 본문을 복사하기 전에 본다.
pub const MAX_CONVERT_CHUNK_BYTES: usize = 4 * 1024 * 1024;

/// `engine_backing_convert_open`의 응답: 연 파일의 모양. `sample_rate`·`channels`는 해독기가 내는 값(HE-AAC는 코어).
/// `duration_frames` = 머리로 어림한 48 kHz 길이(없으면 `None` — 끝은 해독이 정한다). `warning`: `"he-aac"` | `"he-aac-v2"` |
/// `"low-rate"` — 고음이 줄어든 소리로 변환된다(v2는 모노). 앱이 사용자에게 묻고 `start`한다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingConvertProbe {
    pub container: String,
    pub codec: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub duration_frames: Option<u64>,
    pub warning: Option<String>,
}

/// 변환 단계.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BackingConvertState {
    Receiving,
    Ready,
    Running,
    /// 끝났다(성공이든 실패든) — `engine_backing_convert_finish`가 결과나 에러를 준다.
    Finished,
}

/// `engine_backing_convert_status`의 응답. `progress` 0..1(받는 중이면 받은 비율, 변환 중이면 해독한 비율), `frames` = 지금까지
/// 인코딩한 48 kHz 프레임.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingConvertStatus {
    pub state: BackingConvertState,
    pub progress: f64,
    pub frames: u64,
}

/// 적용한 계획(받은 그대로 — `pos_frames`는 곡 길이로 자르고, 비운 `start_us`는 엔진이 정한 값으로 채운다).
/// 화면이 서버 상태와 비교해 이미 적용한 상태인지 가린다.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingPlan {
    pub playing: bool,
    pub pos_frames: u64,
    pub start_us: Option<f64>,
    pub ref_peer_id: Option<String>,
}

/// `engine_plan_backing_transport`의 조작.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BackingAction {
    Play,
    Pause,
    Seek,
}

/// `engine_plan_backing_transport`의 결과: 서버에 보낼 조작 값(계산만 — 엔진은 바뀌지 않는다). `start_us`는 정수 µs다.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingControl {
    pub playing: bool,
    pub pos_frames: u64,
    pub start_us: Option<f64>,
}

/// `engine_backing_commit`의 결과.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingInfo {
    pub track_id: String,
    pub stems: Vec<String>,
    pub duration_frames: u64,
    /// 압축본 + 색인 + 스템별 디코더 버퍼(설계 2.2절).
    pub memory_bytes: u64,
}

/// 재생 상태.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BackingState {
    /// 적재만 됨(아직 조작 없음).
    Ready,
    Playing,
    Paused,
    /// 곡 끝까지 재생함.
    Ended,
}

/// `EngineStats.backing`(곡이 없으면 null).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingStats {
    pub track_id: String,
    pub state: BackingState,
    /// **지금 상태**(`state == Playing`): 재생 계획이 살아 있고 엔진이 돈다 — 시작 전 1초와 동기를 기다리는 동안도 포함한다.
    /// 곡이 끝나거나 엔진이 꺼지면 계획이 재생이어도 false다. 아래 셋(`pos_frames`·`start_us`·`ref_peer_id`)은 **계획 값**이다.
    pub playing: bool,
    /// 적용한 계획 그대로(`BackingPlan`과 같은 값): 재생 중에도 나아가지 않는다. 들리는 위치는 `play_pos_frames`.
    pub pos_frames: u64,
    pub start_us: Option<f64>,
    pub ref_peer_id: Option<String>,
    /// 지금 들리는 트랙 프레임: 재생 중이면 장치에 넘긴 프레임 기준으로 계산한 위치(출력 지연만큼 앞선다), 멈춰 있으면
    /// 멈춘 위치, 곡 끝이면 곡 길이.
    pub play_pos_frames: u64,
    pub duration_frames: u64,
    /// 계획의 기준 시계에 맞출 수 있는가(장치 시간축이 있고, 다른 피어가 기준이면 그 시계 표본도 4개 이상 모였다 — 연결 뒤 약 0.4초). false인 동안에는 재생
    /// 계획이어도 새로 소리를 내지 않는다.
    pub synced: bool,
    /// 기준 피어가 시계를 싣지 않는 옛 엔진이다(이 계획으로는 `synced`가 영원히 false).
    pub ref_clock_unsupported: bool,
    /// 지금 만든 블록의 위치 오차(ms, 양수 = 계획보다 뒤처짐)와 명목 대비 속도(ppm). 소리를 내는 중이 아니면 null.
    pub sync_error_ms: Option<f32>,
    pub speed_ppm: Option<f32>,
    /// 속도 한도(장치·기준 시계 기울기 ±1000ppm, 보정 ±300ppm, 장치 공백 회복 중 ±1000ppm)에 닿은 블록(장치 256프레임) 수.
    pub speed_limited: u64,
    /// 다시 맞춘 횟수(오차 20 ms 초과, 장치 공백·시계 추정의 다시 시작이면 1.5 ms 초과 — 둘은 무음 없이 이어 붙인다. 스레드가 500 ms 넘게 밀림 — 무음). 위아래 누적 값과 함께 이 곡을 적재(커밋)한 뒤 누적.
    pub resyncs: u64,
    /// 링이 비어 무음으로 낸 장치 프레임 수.
    pub underrun_frames: u64,
    /// 늦게 도착해 버린 장치 프레임 수.
    pub late_frames: u64,
    pub memory_bytes: u64,
}

/// 진단 기록용 누적 값(`Backing::diag`, `EngineSnapshot::backing_diag`). 화면(`EngineStats.backing`)에는 내지 않는다 — 진단 기록기가
/// 1초마다 앞 값과의 차로 줄마다의 구간 값을 만든다(`diag::timeline::BackingSample`).
#[derive(Debug, Clone, PartialEq)]
pub struct BackingDiag {
    pub track_id: String,
    /// 서보 |오차| 히스토그램(블록마다 하나, `SERVO_ERR_BIN_MS` 칸 `SERVO_ERR_BINS`개). 곡을 적재할 때 0부터 센다.
    pub err_hist: Vec<u32>,
    /// 다시 맞춤 가운데 옮기기 전 어긋난 양이 `err_hist`에 들어간 것(서보가 다시 맞추라고 한 것)의 누적. 나머지(스레드가 500 ms 넘게
    /// 밀려 지금 위치로 건너뛴 것, 이어 붙일 수 없어 다시 놓은 것 가운데 서보를 거치지 않은 것)는 크기를 모른다.
    pub sized_resyncs: u64,
    /// 기준 피어 시계 추정의 진단 누적. 내 시계가 기준이거나 엔진이 없으면 None.
    pub clock: Option<RefClockDiag>,
    /// 음원 스레드 밀림의 누적(늦게 깸·도는 시간·CPU 밖·페이지 폴트 — `stall` 모듈). 곡을 적재할 때 0부터 센다.
    pub feeder: FeederDiag,
}

/// 기준 피어 시계 추정의 진단 누적(`BackingDiag::clock`) — 그 피어 객체를 만든 뒤.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct RefClockDiag {
    /// 표본마다 쓸 수 있던 뜀 규칙(`ClockEstimate::rules`).
    pub rules: band_dsp::clock::RuleCounts,
    /// 뜀으로 다시 시작한 횟수(`ClockEstimate::restarts`).
    pub restarts: u32,
    /// 다시 시작마다 추정이 움직인 양의 |합|(µs) — 그 전까지 추정이 그만큼 틀려 있었다(1.5 ms 아래면 다시 맞추지 않고 서보가 따라간다).
    pub jump_abs_us: f64,
}

// ── 음원 스레드 밀림 계측(P1-14d, `stall` 모듈이 적는다) ──────────────────────────────────────────────

/// 밀림 히스토그램 칸의 아래 끝(ms). 칸 i = [끝[i−1], 끝[i]), 첫 칸 = 1 ms 미만, 마지막 칸 = 500 ms 이상.
pub const STALL_BIN_EDGES_MS: [u32; 9] = [1, 2, 5, 10, 20, 50, 100, 200, 500];
pub(crate) const STALL_BINS: usize = STALL_BIN_EDGES_MS.len() + 1;

/// 값 하나의 누적 복사(진단).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct StallHist {
    pub bins: [u32; STALL_BINS],
    pub max_us: u64,
}

impl StallHist {
    /// 앞 누적과의 차에서 가장 높은 칸의 아래 끝(ms). 그 구간에 센 것이 없으면 None, 첫 칸(1 ms 미만)이면 0.
    pub fn top_ms_since(&self, prev: &StallHist) -> Option<u32> {
        (0..STALL_BINS).rev().find(|&i| self.bins[i] > prev.bins[i]).map(|i| if i == 0 { 0 } else { STALL_BIN_EDGES_MS[i - 1] })
    }
}

/// 음원 스레드 밀림의 누적(`BackingDiag::feeder`) — 곡을 적재한 뒤.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FeederDiag {
    /// 잰 횟수(재생 계획이 살아 있는 동안 스레드가 돈 횟수).
    pub ticks: u64,
    pub wake_late: StallHist,
    pub tick: StallHist,
    pub off_cpu: StallHist,
    /// 한 번 도는 동안 난 프로세스 페이지 폴트의 최대.
    pub faults_max: u32,
    /// 가장 오래 돈 때(`tick.max_us`)의 CPU 밖 시간(µs)과 페이지 폴트 수.
    pub worst_off_cpu_us: u64,
    pub worst_faults: u32,
}
