//! 프론트로 나가는 엔진 통계(보고 DTO, 설계 문서 4절, 계층 5)와 그것을 조립하는 `Engine` 메서드.
//!
//! 원자 카운터는 `engine::stats`, 각 하위 상태 DTO는 만드는 모듈(`sys::prio`, `net::{types, qos, txlat}`, `engine::{metronome, cpuprof, record}`)에 있다.

use std::sync::atomic::Ordering;
use std::time::Instant;

use serde::Serialize;

use band_dsp::prio_slot::ThreadPriority;
use super::Engine;
use band_dsp::{config, jitter, relay_codec};
use band_dsp::types::{PathKind, PeerStateKind};
use crate::sys::prio;

/// 워커 반복 시간 분포(엔진 ③c 측정, `Engine::take_worker_timing`). 단위는 `SendQueueStats`처럼 ms.
#[derive(Debug, Clone, Copy, Default)]
pub struct WorkerTiming {
    /// 반복 본문(수면 제외).
    pub body: crate::net::txlat::SendQueueStats,
    /// 반복 시작 간격.
    pub period: crate::net::txlat::SendQueueStats,
    /// 남은 락(`Peer.clock` — MMCSS끼리)에서 기다린 합.
    pub lock_wait: crate::net::txlat::SendQueueStats,
    /// 본문 − 락 대기(락 밖 비용).
    pub unlocked: crate::net::txlat::SendQueueStats,
    /// 남은 락의 자리별 대기(엔진 ②b 측정). ②b-6b 뒤로 워커가 기다리는 락은 `Peer.clock` 하나다.
    pub sites: WorkerLockWaits,
}

/// `WorkerTiming.sites`: 워커가 자리별로 기다린 횟수·합·최대(지난 `take_worker_timing` 이후).
#[derive(Debug, Clone, Copy, Default)]
pub struct WorkerLockWaits {
    /// 기준 피어의 `Peer.clock`(상대는 `band-net-recv`뿐 — 둘 다 MMCSS).
    pub peer_clock: crate::net::txlat::LockSiteWait,
    /// 메트로놈 계획 `try_lock`에 실패해 옛 계획으로 돈 반복 수(기다리지 않는다, 설계 7.4절).
    pub plan_retries: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerStats {
    pub peer_id: String,
    pub state: PeerStateKind,
    pub path: Option<PathKind>,
    pub rtt_ms: Option<f32>,
    pub(crate) jitter_ms: f32,
    pub buffer_ms: f32,
    /// 지터 버퍼 목표 깊이(ms): 지터 추정 + 은닉 마감 여유 + 피어 적응 여유(언더런) + 프로필 여유(P1-5).
    pub target_ms: f32,
    /// 최근 5초 은닉 비율(%, 손실 + 늦은 패킷 + 언더런). GOAL 2절 "은닉 프레임 비율".
    pub conceal_pct: f32,
    /// 최근 5초 중 깊이 보정(샘플 버림·삽입) 모드였던 패킷 비율(%, PR #20 H1).
    pub(crate) corr_time_pct: f32,
    /// 깊이 보정의 최대 국소 피치 편차(센트, 재생 시작 이후). 비율 상한 0.25%라 약 4.3센트 이하.
    pub max_corr_cents: f32,
    pub loss_pct: f32,
    pub late: u64,
    pub concealed: u64,
    /// 재생한 패킷 프레임 수(정상 디코드 + 은닉, 누적 — 지터 `JitterStats.produced`). 은닉 비율의 분모(`concealed / produced`)로
    /// 진단 타임라인에만 싣는다(Tauri `PeerStats` JSON에는 없다 — 설계 4절 계약 그대로).
    #[serde(skip)]
    pub(crate) produced: u64,
    /// 무수신 재버퍼 횟수(누적, 지터 `JitterStats.rebuffers`)와 재생하던 스트림이 끊겨 다시 채우느라 소리가 없던 시간(ms, 누적 —
    /// `MediaStats.stall_us`). 진단 타임라인 전용(결과표 2-1의 "소리 없는 시간" 실측) — Tauri JSON에는 없다.
    #[serde(skip)]
    pub(crate) rebuffers: u64,
    #[serde(skip)]
    pub(crate) rebuffer_ms: f32,
    /// 입장 → `engine_add_peer` 호출(ms, 클라이언트가 `entryLeadMs`로 알려 준 값). 진단 타임라인 전용(결과표 3-3) — Tauri JSON에는 없다.
    #[serde(skip)]
    pub(crate) entry_lead_ms: Option<f32>,
    pub level: f32,
    /// 실제 재생 지연(ms): 벽시계로 잰 버퍼 지연 + 출력 링 + 장치 출력 버퍼. 장치 클럭 추정과 독립적이라
    /// `bufferMs`와 차이가 벌어지면 숨은 지연 누적을 뜻한다(PR #5 H-1). 재생 전에는 0.
    pub playout_ms: f32,
    /// 이 피어가 나에게 에코 측정을 요청 중이다(UI가 동의를 묻는다, P1-1).
    pub echo_requested: bool,
    /// 내가 이 피어의 오디오를 되돌려 보내는 중이다(동의함).
    pub echo_active: bool,
    /// 이 피어가 내 오디오를 되돌려 보내는 중이다(내 측정이 진행 중).
    pub peer_echoing: bool,
    /// 이 피어에게 마지막으로 보낸 내 오디오의 코덱(아직 안 보냈으면 null). 릴레이 대역 때문에 PCM16 대신
    /// Opus로 보내면 'opus'이고 `txCodecAuto`가 true다(P1-4c).
    pub tx_codec: Option<band_dsp::config::CodecKind>,
    pub tx_codec_auto: bool,
    /// 자동 전환 이유(`txCodecAuto`일 때): 릴레이 대역 부하 / 상대가 보고한 수신 손실(P1-4e). 아니면 null.
    pub tx_codec_reason: Option<band_dsp::relay_codec::CodecReason>,
    /// 이 피어가 Ping으로 알려 온 **내 소리의** 수신 손실률·은닉률(%, 그쪽 최근 5초). 보고가 3초 넘게 없으면 null
    /// (옛 엔진, 그쪽 재생 전). 손실 피드백 Opus 전환의 입력(P1-4e).
    pub remote_loss_pct: Option<f32>,
    pub(crate) remote_conceal_pct: Option<f32>,
    /// `engine_add_peer` → 이 피어와 처음 Connected(ms, P1-20). 아직이면 null. 이 항목(add_peer 1회)에서 한 번 정하면
    /// 재연결·경로 전환(릴레이 ↔ 직접)에도 그대로다. 같은 peerId를 다시 추가하면 새로 잰다.
    pub connect_ms: Option<f32>,
    /// `engine_add_peer` → 이 피어의 실제(은닉이 아닌) 소리가 처음 재생 링에 들어간 순간(ms, P1-20). 아직이면 null.
    /// 리셋 규칙은 `connectMs`와 같다(지터 재시작·경로 전환으로 다시 재지 않는다).
    pub first_audio_ms: Option<f32>,
    /// 상대 송신 프레임(ms, P2-8b): 이 피어에게서 마지막으로 받은 Audio 헤더 `frame_code`(2.5 | 5 | 10). 아직 못 받았으면 null.
    /// 내가 에코 측정 중이면 그 피어가 되돌리는 내 패킷의 프레임이다.
    pub remote_frame_ms: Option<f32>,
    /// 상대 입력 단계 지연(ms, P2-8b): 이 피어가 Ping 입력 버퍼 블록으로 알려 온 그쪽 실측 입력 콜백 크기 + 입력 리샘플러 필터 지연
    /// (그쪽 입력 장치가 48kHz면 0 — `estLatencyMs`의 입력 몫과 같다. 65.535ms 포화). 옛 엔진이거나 보고가 3초 넘게 없으면 null.
    /// 리샘플러 몫을 싣지 않던 엔진이 보내면 장치 버퍼뿐이다(`remoteInputIncludesResampler` = false). 드라이버가 숨긴 입력 지연은 들어 있지 않다.
    pub remote_input_buffer_ms: Option<f32>,
    /// `remoteInputBufferMs`가 입력 단계 전체(장치 버퍼 + 입력 리샘플러)인가: 상대가 Ping 입력 버퍼 블록 뒤에 표식(0x53)을 실었으면 true.
    /// 표식이 없는 옛 엔진이면 false — 그쪽 입력 장치가 48kHz가 아니면 리샘플러 몫(44.1kHz 고음질 ≈ 1.44ms)이 빠진 하한값이라
    /// 입→귀 표시에 "≈"를 붙인다. `remoteInputBufferMs`가 null이면 false.
    pub remote_input_includes_resampler: bool,
    /// 상대 코덱 지연(ms): 이 피어에게서 마지막으로 받은 Audio가 Opus면 인코더 lookahead(2.5), PCM16이면 0
    /// (`band_dsp::codec::codec_delay_ms`). 아직 못 받았으면 null. 입→귀 추정의 한 항이다 — 내가 에코 측정 중이면 되돌아온 내 패킷의 값이다.
    pub remote_codec_delay_ms: Option<f32>,
    /// net 재전송 창에서 버린 이 피어의 수신 패킷(누적, 이 항목 동안, #193): 이미 받은 seq의 사본·재전송(망 중복, 경로 전환 유예의
    /// 두 경로 수신, 재생 공격 — Audio는 창 1024 안, 제어 패킷은 이전 이하 seq)과, Audio 창보다 1024 이상 옛 패킷(사본이든 아주 늦은
    /// 진짜 패킷이든 재생에 못 씀 — 전에는 지터 `late`로 세던 것). 수신 큐에 들어가지 않으므로 `late`·`lossPct`에는 없다.
    pub(crate) rx_dup_dropped: u64,
    pub(crate) rx_stale_dropped: u64,
    /// 손실 모양·은닉 방식·도착 여유(P2-17h, FEC/중복 전송 결정용 측정 — 설계 1.2절 "손실 모양 통계"). 이 피어 항목 동안 누적
    /// (지터 재시작에도 유지). 연속 길이는 seq가 256패킷 창을 벗어날 때 확정되므로 최근 0.6초쯤은 아직 들어 있지 않다.
    pub loss_shape: band_dsp::jitter::LossShapeStats,
}

/// 장치 레이트 ↔ 48kHz 리샘플러 상태(P2-17e).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResamplerStats {
    /// 실제로 쓰는 품질(`lowLatency` | `highQuality` — `auto`를 푼 값).
    pub quality: config::ResampleQuality,
    /// 입력 단계(장치 → 48k) 필터 지연(ms). 입력 장치가 48kHz면 0.
    pub in_delay_ms: f32,
    /// 출력 단계(48k → 장치) 필터 지연(ms). 출력 장치가 48kHz면 0.
    pub out_delay_ms: f32,
}

/// 믹스 탭(관람 방송의 믹스 청크·레벨 묶음을 내는 `band-mix-tap` 스레드와 그 링) 통계(P3-22b). 엔진 시작부터 누적이다 —
/// 다시 구독해도 0으로 돌아가지 않는다.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MixTapStats {
    /// 지금 구독 중이다(탭 스레드가 링을 읽는다). 아래 넘침은 구독 중일 때만 센다.
    pub subscribed: bool,
    /// 지금 구독의 번호(`engine_subscribe_mix`의 `subscriptionId`), 없으면 0. 구독의 답이 가기 전부터 그 번호이고, 해제 · 엔진
    /// 정지 · 탭 스레드가 죽었을 때 0이 된다 — 화면이 "내가 바라는 구독이 엔진에 있는가"를 이 값으로 맞춰 본다.
    pub subscription_id: u64,
    /// 탭 스레드가 늦어 링이 가득 차 **버린** 프레임 수(장치 레이트 — `sampleRate`로 나누면 초). 출력 콜백은 새 샘플을 버리고
    /// 기다리지 않는다: 관람 방송에서 그만큼의 소리가 빠진다(연주자가 듣는 소리와는 무관).
    pub dropped_frames: u64,
    /// 넘침 횟수(버리기 시작한 횟수 — 이어진 콜백은 한 번).
    pub overflows: u64,
    /// 보내기(믹스 청크 · 레벨 묶음 콜백) 하나가 탭 스레드를 붙잡은 가장 긴 시간(ms): 콜백 호출 앞뒤의 벽시계(그동안 스레드가
    /// 선점된 시간 포함), 엔진 시작부터의 최대.
    pub send_max_ms: f32,
    /// 100 ms를 넘긴(초과) 보내기 수.
    pub slow_sends: u64,
    /// 구독을 끝낼 때(해제 · 교체 · 엔진 정지) 250 ms 안에 끝나지 않아 **떼어 둔** 탭 스레드 수(엔진 시작부터).
    pub detached: u64,
    /// 그 가운데 아직 끝나지 않은(보내기에 붙잡혀 있는) 수. 0으로 돌아오지 않으면 스레드가 새고 있다.
    pub detached_now: u64,
}

impl MixTapStats {
    pub(crate) fn of(c: &band_dsp::stats::TapCounters) -> Self {
        Self {
            subscribed: c.counting(),
            subscription_id: c.subscription.load(Ordering::Relaxed),
            dropped_frames: c.dropped_frames.load(Ordering::Relaxed),
            overflows: c.overflows.load(Ordering::Relaxed),
            send_max_ms: (c.send_max_us.load(Ordering::Relaxed) as f64 / 1000.0) as f32,
            slow_sends: c.slow_sends.load(Ordering::Relaxed),
            detached: c.detached.load(Ordering::Relaxed),
            detached_now: c.detached_now.load(Ordering::Relaxed),
        }
    }

    /// 한 번도 구독하지 않았다(모든 값이 처음 그대로) — 진단 타임라인은 이런 줄에 키를 넣지 않는다.
    pub(crate) fn is_untouched(&self) -> bool {
        *self == Self::default()
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStats {
    pub running: bool,
    pub sample_rate: u32,
    pub device_buffer: u32,
    pub input_level: f32,
    pub output_level: f32,
    /// 관객 PA 믹스(관람 방송으로 나가는 소리 — soft clip 뒤 PA 버스) 레벨(0..1 RMS, P2-30). 정지 상태면 0.
    pub pa_level: f32,
    /// "관객 소리 듣기"가 켜져 있다(`engine_set_pa_monitor` — 장치 출력이 관객 PA 믹스). 설정 값이라 정지 상태에서도 나온다.
    pub pa_monitor: bool,
    /// 믹스 탭 넘침·보내기 시간(P3-22b). 정지 상태면 null.
    pub mix_tap: Option<MixTapStats>,
    pub xruns: u64,
    pub est_latency_ms: f32,
    /// 내 소리의 송신 프레임(ms, 설정 `frameMs` — 2.5 | 5 | 10). 모든 피어에게 같은 프레임으로 보낸다(코덱은 피어별 `txCodec`).
    /// 정지 상태면 0.
    pub(crate) tx_frame_ms: f32,
    /// 모니터 경로(내 입력 → 내 출력) 지연(ms), 첫 샘플 기준.
    pub monitor_latency_ms: f32,
    /// 오디오 스트림 에러 누적 횟수(장치 분리 등, 리뷰 M9).
    pub stream_errors: u32,
    /// 장치를 잃었다(콜백 1초 정지, 또는 백엔드의 분리·기본 장치 변경 통지). 이때 `running`은 false.
    pub device_lost: bool,
    /// 드라이버가 리셋을 요청했다(ASIO `kAsioResetRequest`: 제어판에서 버퍼 크기·샘플레이트 변경 등, P1-11). 디바운스한 뒤
    /// 켜지고 이 엔진이 끝날 때까지 켜져 있다. 켜지면 `device_lost`도 켜진다(프론트의 "엔진만 다시 시작" 경로 재사용) —
    /// 이 값은 원인 구분(안내 문구, 디바운스 생략)용이다.
    pub device_reset: bool,
    /// 스트림이 복구되지 않는 오류로 멈췄다(재시작 반복 실패, 치명 오류). 이때 `running`은 false.
    pub stream_failed: bool,
    /// 일시 오류 반복으로 스트림을 재시작한 횟수(자체 WASAPI).
    pub stream_restarts: u32,
    /// 캡처 DATA_DISCONTINUITY 횟수(입력 오버런, `xruns`에도 포함). 자체 WASAPI만 센다.
    pub input_discontinuities: u64,
    /// 장치가 SILENT로 표시한 캡처 패킷 수(자체 WASAPI).
    pub input_silent_packets: u64,
    /// 실제 출력 장치 주기(ms). 자체 WASAPI는 장치에 설정된 주기, cpal·가짜 장치는 실측 콜백 크기.
    pub device_period_ms: f32,
    /// 리샘플러(P2-17e). 입·출력 장치가 모두 48kHz면(리샘플 없음 — 품질 설정 영향 없음) 또는 정지 상태면 null.
    /// 필터 지연은 `estLatencyMs`·`monitorLatencyMs`에 들어 있다.
    pub resampler: Option<ResamplerStats>,
    /// 실제로 열린 오디오 백엔드: `wasapiExclusive` | `wasapiShared3`(IAudioClient3 저지연 공유) |
    /// `cpalWasapi` | `cpalAsio` | `fake`. 입·출력이 다르면 `입력/출력`. 정지 상태면 빈 문자열.
    pub backend: String,
    /// 엔진 스레드의 MMCSS 등록 결과와 1ms 타이머 해상도 여부(P1-2).
    pub thread_priority: crate::sys::prio::ThreadPriorityStats,
    pub peers: Vec<PeerStats>,
    /// 릴레이 등록 상태(릴레이를 설정하지 않았으면 null).
    pub relay: Option<band_dsp::types::RelayStats>,
    /// 오디오 UDP DSCP 마킹 상태(P1-3, 네트워크 미시작이면 null).
    pub qos: Option<crate::net::qos::QosStats>,
    /// 송신 큐 지연: 프레임 생성(인코딩 전) → 피어별 send_to 완료, 직전 2초 창(P1-3, 네트워크 미시작이면 null).
    pub send_queue: Option<crate::net::txlat::SendQueueStats>,
    /// 공유 메트로놈 상태(P2-3).
    pub metronome: super::metronome::plan::MetronomeStats,
    /// 워커 CPU%, RT 콜백 사용률·실행시간 분위수(직전 2초 창, P1-10).
    pub cpu: super::cpuprof::CpuStats,
    /// 합주 녹음 상태(P2-4). 녹음 중이 아니면 null.
    pub recording: Option<super::record::RecordStats>,
    /// 음원 함께 재생 상태(P2-38). 곡이 없으면 null. 엔진이 꺼져 있어도 적재된 곡이 있으면 나온다.
    pub backing: Option<super::backing::types::BackingStats>,
    /// 하이브리드 CPU 코어 배치(P1-21): 워커·수신 스레드가 P/E/LP-E 코어에서 돈 표본 비율(시작부터 누적). 비Windows는 null.
    pub(crate) core_placement: Option<crate::sys::placement::CorePlacementStats>,
    /// 워커·수신 스레드에 적용한 코어 배치 정책과 결과(P1-21 2단계: HighQoS, P 코어 CPU set). 비Windows·정지 상태는 null.
    pub(crate) thread_policy: Option<crate::sys::placement::ThreadPolicyStats>,
}

impl EngineStats {
    pub(crate) fn stopped() -> Self {
        Self {
            running: false,
            sample_rate: 0,
            device_buffer: 0,
            input_level: 0.0,
            output_level: 0.0,
            pa_level: 0.0,
            pa_monitor: false,
            mix_tap: None,
            xruns: 0,
            est_latency_ms: 0.0,
            tx_frame_ms: 0.0,
            monitor_latency_ms: 0.0,
            stream_errors: 0,
            device_lost: false,
            device_reset: false,
            stream_failed: false,
            stream_restarts: 0,
            input_discontinuities: 0,
            input_silent_packets: 0,
            device_period_ms: 0.0,
            resampler: None,
            backend: String::new(),
            thread_priority: crate::sys::prio::ThreadPriorityStats::stopped(),
            peers: Vec::new(),
            relay: None,
            qos: None,
            send_queue: None,
            metronome: Default::default(),
            cpu: Default::default(),
            recording: None,
            backing: None,
            core_placement: None,
            thread_policy: None,
        }
    }
}

/// 엔진 한 순간의 상태(진단 기록 입력). `EngineManager::snapshot()`이 만들고 `diag`가 받는다(엔진 ⑤:
/// 둘 다 이 타입만 알고 서로는 모른다).
pub struct EngineSnapshot {
    pub stats: EngineStats,
    pub config: config::EngineConfig,
    /// 합주(네트워크) 세션인지
    pub network: bool,
    /// 엔진 세션 번호(`EngineManager` generation, 시작·정지마다 증가)
    pub session: u64,
    /// 최근 연결 이벤트(P1-18, `Engine::conn_events`). 진단이 `seq`로 이미 기록한 것을 거른다.
    pub conn_events: Vec<crate::net::connlog::ConnEvent>,
    /// 시작 때 STUN으로 정한 NAT 매핑 추정(결과표 3-1). 네트워크 없는 엔진이면 None.
    pub nat: Option<crate::net::NatProbe>,
    /// 내 peerId(엔진 시작 때 받은 값). 진단은 가명(`diag::mask::pseudonymize` — 상대 zip의 피어 가명과 같은 값)으로만 남겨
    /// 결과표가 "누가 내보낸 zip인지"로 zip을 묶고 짝을 맞춘다(3-1, #250 H1). 네트워크 없는 엔진이면 None.
    pub self_peer: Option<String>,
    /// 음원 정렬 진단(서보 오차 히스토그램·기준 시계의 뜀 규칙 — 누적, `Backing::diag`). 곡이 없으면 None. 진단 기록기가 1초 구간 값으로
    /// 바꿔 타임라인 `backing`에 넣는다(진단 형식 4).
    pub backing_diag: Option<super::backing::types::BackingDiag>,
}

/// 정지한 엔진의 마지막 연결 이벤트(P1-18, #145 M-1). 정지 때 생긴 `aborted`는 엔진이 사라진 뒤라 스냅샷으로는
/// 볼 수 없으므로 `EngineManager`가 정지하며 남기고 진단 기록이 한 번 가져간다.
pub struct EndedConn {
    /// 그 엔진의 세션 번호(스냅샷의 `session`과 같은 값).
    pub(crate) session: u64,
    pub(crate) events: Vec<crate::net::connlog::ConnEvent>,
}

impl Engine {
    /// 리샘플러 상태(P2-17e): 입·출력 레이트가 모두 48k면 None.
    pub(crate) fn resampler_stats(&self) -> Option<ResamplerStats> {
        let (i, o) = (self.info.in_rate, self.info.out_rate);
        if i == config::INTERNAL_RATE && o == config::INTERNAL_RATE {
            return None;
        }
        let quality = self.cfg.resample_quality();
        Some(ResamplerStats {
            quality,
            in_delay_ms: band_dsp::resample::filter_delay_ms(i, config::INTERNAL_RATE, quality),
            out_delay_ms: band_dsp::resample::filter_delay_ms(config::INTERNAL_RATE, o, quality),
        })
    }

    /// 피어별 연결 시도 → 결과(P1-18, net 제어 스레드가 기록). 정지 뒤에는 정지한 Net의 마지막 이벤트,
    /// 네트워크 없는 엔진이면 빈 목록.
    pub fn conn_events(&self) -> Vec<crate::net::connlog::ConnEvent> {
        self.net.as_ref().map_or_else(|| self.ended_conn.clone(), |n| n.conn_events())
    }

    /// 시작 때 STUN으로 정한 NAT 매핑 추정(진단 3-1). 네트워크 없는 엔진·정지 뒤면 None.
    pub fn nat_probe(&self) -> Option<crate::net::NatProbe> {
        self.net.as_ref().map(|n| n.nat_probe())
    }

    /// 엔진 시작 때 받은 내 peerId(진단이 가명으로만 기록 — 결과표 3-1의 zip 짝 맞추기). 네트워크 없는 엔진이면 None.
    pub fn self_peer_id(&self) -> Option<String> {
        self.net.as_ref().map(|n| n.local_peer_id().to_string())
    }

    pub fn stats(&self) -> EngineStats {
        let c = &self.counters;
        let in_buf = match c.in_cb_frames.load(Ordering::Relaxed) {
            0 => self.info.buffer_frames,
            n => n,
        };
        let out_buf = match c.out_cb_frames.load(Ordering::Relaxed) {
            0 => self.info.buffer_frames,
            n => n,
        };
        let in_ms = in_buf as f32 / self.info.in_rate as f32 * 1000.0;
        let out_ms = out_buf as f32 / self.info.out_rate as f32 * 1000.0;
        let frame_ms = self.cfg.frame_samples() as f32 / config::INTERNAL_RATE as f32 * 1000.0;
        let ws = &self.worker_stats;
        // GOAL 1절 정의: 입력 장치 버퍼 + 프레임 + 출력 링 + 장치 출력 버퍼(네트워크 경로의 로컬 몫, 첫 샘플 기준).
        // 콜백 구동 믹스(P1-0)에는 믹스된 출력 링이 없다. 출력 콜백이 피어 소스 링에서 바로 꺼내고,
        // 소스 링에 머무는 시간은 지터 버퍼 깊이(`PeerStats.bufferMs`)에 포함되어 목표로 제어된다.
        // 리샘플러 필터 지연(P2-17e, 장치가 48k면 0): 입력 단계는 송신·모니터 경로, 출력 단계는 수신·모니터 경로에 든다.
        let resampler = self.resampler_stats();
        let (rs_in_ms, rs_out_ms) = resampler.map_or((0.0, 0.0), |r| (r.in_delay_ms, r.out_delay_ms));
        let est = in_ms + rs_in_ms + frame_ms + rs_out_ms + out_ms;
        // 모니터 경로(내 소리 → 내 귀): 입력 버퍼 + 로컬 FIFO·로컬 소스 링 점유량 시간평균 + 출력 버퍼(임펄스 실측으로 검증).
        let monitor = in_ms + rs_in_ms + ws.monitor_occupancy_us.load(Ordering::Relaxed) as f32 / 1000.0 + rs_out_ms + out_ms;
        let stream_errors = c.stream_errors.load(Ordering::Relaxed);
        let device_reset = ws.device_reset.load(Ordering::Relaxed);
        let device_lost = ws.device_stalled.load(Ordering::Relaxed) || c.device_lost.load(Ordering::Relaxed) || device_reset;
        let stream_failed = c.stream_failed.load(Ordering::Relaxed);
        let period_frames = match self.info.out_period_frames {
            0 => out_buf,
            n => n,
        };
        let device_period_ms = period_frames as f32 / self.info.out_rate.max(1) as f32 * 1000.0;
        let worker_cycles = self.threads.worker.as_ref().and_then(crate::sys::cpu::thread_cycles);
        let mut cpu = self.cpu.lock().sample(
            Instant::now(),
            &c.rt_timing,
            crate::sys::cpu::tsc_now(),
            worker_cycles,
            device_period_ms * 1000.0,
            &ws.sleep_over,
            super::worker::DEADLINE_GUARD_US,
            std::array::from_fn(|i| ws.naps[i].load(Ordering::Relaxed)),
        );
        // 음원 스레드 CPU(P2-38): 워커 CPU와 같은 방식(스레드 사이클 / TSC), 자기 창으로 돈다.
        cpu.backing_pct = self.threads.backing.as_ref().and_then(|f| {
            let cycles = f.handle().and_then(crate::sys::cpu::thread_cycles);
            self.backing_cpu.lock().sample(Instant::now(), crate::sys::cpu::tsc_now(), cycles)
        });
        let peers = self
            .net
            .as_ref()
            .map(|n| {
                // 등록부 락을 먼저 잡고 net 피어 표를 읽는다: 추가·제거도 같은 순서로 잡으므로 두 표가 맞는 순간을 본다.
                // 워커가 돌려보낸 제거 항목은 여기서도 해제한다(추가·제거가 한동안 없을 때, 설계 7.3절).
                self.peers.port.reclaim();
                let reg = self.peers.list.lock();
                n.peers()
                    .iter()
                    .filter_map(|p| {
                        let media = reg.iter().find(|m| m.key == p.key())?;
                        let now = Instant::now();
                        let ns = p.net_stats(now);
                        let ms = media.stats();
                        let first_audio_ms = ms.first_audio_ms(media.added_us);
                        let js = ms.js;
                        let (tx_codec, tx_codec_reason) = {
                            use band_dsp::relay_codec::CodecReason;
                            use crate::net::peer::{TX_CODEC_AUTO, TX_CODEC_AUTO_LOSS, TX_CODEC_OPUS, TX_CODEC_SENT};
                            let c = ns.tx_codec;
                            let kind = if c & TX_CODEC_OPUS != 0 { config::CodecKind::Opus } else { config::CodecKind::Pcm16 };
                            let reason = if c & TX_CODEC_AUTO != 0 {
                                Some(CodecReason::RelayLoad)
                            } else if c & TX_CODEC_AUTO_LOSS != 0 {
                                Some(CodecReason::LossFeedback)
                            } else {
                                None
                            };
                            ((c & TX_CODEC_SENT != 0).then_some(kind), reason)
                        };
                        let remote_input_buffer_ms = ns
                            .remote_in_buf
                            .filter(|(_, at)| now.saturating_duration_since(*at) <= relay_codec::REPORT_STALE)
                            .map(|(us, _)| us as f32 / 1000.0);
                        let remote_input_includes_resampler = remote_input_buffer_ms.is_some() && ns.remote_in_full;
                        let remote_frame_ms =
                            config::frame_samples_from_code(ns.rx_frame_code).map(|n| n as f32 / config::INTERNAL_RATE as f32 * 1000.0);
                        let remote_codec_delay_ms = remote_frame_ms.map(|_| band_dsp::codec::codec_delay_ms(ns.rx_opus));
                        let remote = ns
                            .remote_loss
                            .filter(|(_, at)| now.saturating_duration_since(*at) <= relay_codec::REPORT_STALE)
                            .map(|(r, _)| r);
                        Some(PeerStats {
                            peer_id: p.id().to_string(),
                            state: ns.state,
                            path: ns.path,
                            rtt_ms: ns.rtt_ms,
                            jitter_ms: js.jitter_ms,
                            buffer_ms: js.buffer_ms,
                            target_ms: js.target_ms,
                            conceal_pct: js.conceal_pct,
                            corr_time_pct: js.corr_time_pct,
                            max_corr_cents: js.max_corr_cents,
                            loss_pct: js.loss_pct,
                            late: js.late,
                            concealed: js.concealed,
                            produced: js.produced,
                            rebuffers: js.rebuffers,
                            rebuffer_ms: (ms.stall_us as f64 / 1000.0) as f32,
                            entry_lead_ms: media.entry_lead_ms(),
                            level: media.mix.level.load(),
                            // 벽시계로 잰 버퍼 지연(소스 링 포함) + 장치 출력 버퍼: 클럭 추정과 독립적인 실제 재생 지연
                            playout_ms: if js.wall_buffer_ms > 0.0 { js.wall_buffer_ms + out_ms } else { 0.0 },
                            echo_requested: ns.echo_requested,
                            echo_active: ns.echo_active,
                            peer_echoing: ns.peer_echoing,
                            tx_codec,
                            tx_codec_auto: tx_codec_reason.is_some(),
                            tx_codec_reason,
                            remote_loss_pct: remote.map(|r| r.loss_pct),
                            remote_conceal_pct: remote.map(|r| r.conceal_pct),
                            connect_ms: ns.connect_ms,
                            first_audio_ms,
                            remote_frame_ms,
                            remote_input_buffer_ms,
                            remote_input_includes_resampler,
                            remote_codec_delay_ms,
                            rx_dup_dropped: ns.rx_dup_dropped,
                            rx_stale_dropped: ns.rx_stale_dropped,
                            loss_shape: js.shape,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        EngineStats {
            // 장치를 잃으면 false: 프론트의 기존 "엔진 정지" 감지(running=false 연속)가 그대로 동작한다(PR #5 M-2).
            running: !device_lost && !stream_failed,
            sample_rate: self.info.out_rate,
            device_buffer: out_buf,
            input_level: c.input_level.load(),
            output_level: c.output_level.load(),
            pa_level: c.pa_level.load(),
            pa_monitor: self.controls.pa_monitor.load(Ordering::Relaxed),
            mix_tap: Some(MixTapStats::of(&c.tap)),
            xruns: c.xruns.load(Ordering::Relaxed),
            est_latency_ms: est,
            tx_frame_ms: frame_ms,
            monitor_latency_ms: monitor,
            stream_errors,
            device_lost,
            device_reset,
            stream_failed,
            stream_restarts: c.stream_restarts.load(Ordering::Relaxed),
            input_discontinuities: c.input_discontinuities.load(Ordering::Relaxed),
            input_silent_packets: c.input_silent_packets.load(Ordering::Relaxed),
            device_period_ms,
            resampler,
            backend: self.info.backend_label(),
            thread_priority: prio::ThreadPriorityStats {
                worker: ws.thread_prio.load(),
                net_recv: self.net.as_ref().map(|n| n.shared().recv_prio.load()).unwrap_or(ThreadPriority::Unmanaged),
                audio: c.audio_thread.load(),
                timer_1ms: self.timer.as_ref().is_some_and(|t| t.active()),
            },
            peers,
            relay: self.net.as_ref().and_then(|n| n.relay_stats()),
            qos: self.net.as_ref().map(|n| n.qos_stats()),
            send_queue: self.net.as_ref().map(|n| n.send_queue_stats()),
            metronome: self.metronome.stats(),
            cpu,
            // 녹음 락은 짧게만 잡힌다(정지의 기다리는 단계는 락 밖). 정지를 시작하면 null.
            recording: self.recorder.lock().stats(),
            backing: self.backing.stats(),
            core_placement: ws.placement.stats().map(|worker| crate::sys::placement::CorePlacementStats {
                worker,
                net_recv: self.net.as_ref().and_then(|n| n.shared().recv_placement.stats()),
            }),
            thread_policy: ws.thread_policy.stats().map(|worker| crate::sys::placement::ThreadPolicyStats {
                worker,
                net_recv: self.net.as_ref().and_then(|n| n.shared().recv_policy.stats()),
                p_core_mode: ws.thread_policy.p_core_mode(),
                adaptive: ws.thread_policy.adaptive_stats(),
            }),
        }
    }

    /// (입력 버퍼, 출력 버퍼) ms — 실측 콜백 크기(아직 없으면 요청값).
    pub(super) fn buffer_ms(&self) -> (f32, f32) {
        let c = &self.counters;
        let in_buf = match c.in_cb_frames.load(Ordering::Relaxed) {
            0 => self.info.buffer_frames,
            n => n,
        };
        let out_buf = match c.out_cb_frames.load(Ordering::Relaxed) {
            0 => self.info.buffer_frames,
            n => n,
        };
        (in_buf as f32 / self.info.in_rate.max(1) as f32 * 1000.0, out_buf as f32 / self.info.out_rate.max(1) as f32 * 1000.0)
    }

    /// 콜백 구동 믹스 진단: (마감 직전 은닉 횟수, 콜백 언더런으로 건너뛴 장치 프레임).
    pub fn feed_stats(&self) -> (u64, u64) {
        (
            self.worker_stats.deadline_fills.load(Ordering::Relaxed),
            self.worker_stats.skipped_frames.load(Ordering::Relaxed),
        )
    }

    /// 로컬 입력 FIFO 보정/언더런 횟수(테스트/진단용).
    pub fn local_path_stats(&self) -> (u64, u64) {
        (
            self.worker_stats.local_corrections.load(Ordering::Relaxed),
            self.worker_stats.local_underruns.load(Ordering::Relaxed),
        )
    }

    /// 상세 지터 통계(테스트/진단용).
    pub fn peer_jitter_stats(&self) -> Vec<(String, jitter::JitterStats)> {
        self.net
            .as_ref()
            .map(|_| self.peers.list.lock().iter().map(|m| (m.peer_id.clone(), m.stats().js)).collect())
            .unwrap_or_default()
    }
}

// 시험 갈고리(`test-support`·단위 시험 전용, 제품 빌드에는 없다)를 한 곳에 모은다(#309 L1).
#[cfg(any(test, feature = "test-support"))]
impl Engine {
    /// 워커가 가진 피어 미디어 항목 수(진단·테스트, 엔진 ③). 정착하면 net 피어 수와 같다.
    pub fn worker_media_peers(&self) -> u64 {
        self.worker_stats.media_peers.load(Ordering::Relaxed)
    }

    /// 워커 반복 시간 분포를 지난 호출 이후로 돌려주고 비운다(엔진 ③c 측정, 진단·테스트 전용 — `test-support` 빌드에서만 채워진다).
    pub fn take_worker_timing(&self) -> WorkerTiming {
        let s = &self.worker_stats;
        let l = &s.lock_sites;
        let sites = WorkerLockWaits { peer_clock: l.peer_clock.take(), plan_retries: self.metronome.take_plan_retries() };
        WorkerTiming { body: s.iter_body.rotate(), period: s.iter_period.rotate(), lock_wait: s.iter_lock_wait.rotate(), unlocked: s.iter_unlocked.rotate(), sites }
    }

    /// 송신 경로 진단(피어 표 복사본 갱신·옛 복사본 프레임·건너뛴 송신)을 지난 호출 이후로 돌려주고 비운다(엔진 ③c).
    pub fn take_send_path_diag(&self) -> Option<crate::net::SendPathDiag> {
        self.net.as_ref().map(|n| n.take_send_path_diag())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_camel_case() {
        let s = EngineStats {
            peers: vec![PeerStats {
                peer_id: "a".into(),
                state: PeerStateKind::Connected,
                path: Some(PathKind::Lan),
                rtt_ms: None,
                jitter_ms: 1.0,
                buffer_ms: 2.0,
                target_ms: 2.5,
                conceal_pct: 0.0,
                corr_time_pct: 1.5,
                max_corr_cents: 4.3,
                loss_pct: 0.0,
                late: 0,
                concealed: 0,
                produced: 0,
                rebuffers: 2,
                rebuffer_ms: 450.0,
                entry_lead_ms: Some(812.0),
                level: 0.0,
                playout_ms: 0.0,
                echo_requested: true,
                echo_active: false,
                peer_echoing: false,
                tx_codec: Some(band_dsp::config::CodecKind::Opus),
                tx_codec_auto: true,
                tx_codec_reason: Some(band_dsp::relay_codec::CodecReason::LossFeedback),
                remote_loss_pct: Some(2.5),
                remote_conceal_pct: Some(2.6),
                connect_ms: Some(95.5),
                first_audio_ms: None,
                remote_frame_ms: Some(2.5),
                remote_input_buffer_ms: None,
                remote_input_includes_resampler: false,
                remote_codec_delay_ms: Some(2.5),
                rx_dup_dropped: 3,
                rx_stale_dropped: 0,
                loss_shape: Default::default(),
            }],
            ..EngineStats::stopped()
        };
        let j = serde_json::to_string(&s).unwrap();
        assert!(j.contains("\"echoRequested\":true") && j.contains("\"peerEchoing\":false"));
        assert!(j.contains("\"txCodec\":\"opus\"") && j.contains("\"txCodecAuto\":true"), "{j}");
        assert!(j.contains("\"rxDupDropped\":3") && j.contains("\"rxStaleDropped\":0"), "{j}");
        assert!(j.contains("\"targetMs\":2.5") && j.contains("\"concealPct\":0.0"));
        assert!(j.contains("\"corrTimePct\":1.5") && j.contains("\"maxCorrCents\":4.3"));
        assert!(j.contains("\"estLatencyMs\""));
        assert!(j.contains("\"peerId\":\"a\""));
        assert!(j.contains("\"state\":\"connected\""));
        assert!(j.contains("\"path\":\"lan\""));
        assert!(j.contains("\"rttMs\":null"));
        assert!(j.contains("\"connectMs\":95.5") && j.contains("\"firstAudioMs\":null"), "{j}");
        assert!(j.contains("\"remoteFrameMs\":2.5") && j.contains("\"remoteInputBufferMs\":null") && j.contains("\"remoteInputIncludesResampler\":false") && j.contains("\"remoteCodecDelayMs\":2.5"), "{j}");
        assert!(j.contains("\"relay\":null") && j.contains("\"qos\":null") && j.contains("\"sendQueue\":null"), "{j}");
        assert_eq!(serde_json::to_string(&PathKind::Relay).unwrap(), "\"relay\"");
        assert!(j.contains("\"cpu\":{\"workerPct\":null"), "{j}");
        // 진단 전용 값은 Tauri JSON에 없다(계약 그대로)
        assert!(!j.contains("rebuffer") && !j.contains("entryLead") && !j.contains("produced"), "{j}");
        assert!(j.contains("\"txFrameMs\":0.0"), "{j}");
        assert!(j.contains("\"devicePeriodMs\":0.0") && j.contains("\"backend\":\"\"") && j.contains("\"inputDiscontinuities\":0") && j.contains("\"streamFailed\":false"), "{j}");
    }
}
