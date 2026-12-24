//! 엔진 워커(비RT 스레드 1개, 설계 문서 1.1절).
//!
//! - 입력 링 → (리샘플) → 프레임 단위 인코드 → 피어별 암호화/송신
//! - 출력(콜백 구동 믹스, P1-0): 믹스는 출력 콜백이 한다(`rt.rs`). 워커는 소스(로컬 1 + 피어별)마다
//!   디코드된 PCM을 소스 링에 공급한다.
//!   - 피어: 받은 데이터는 미리 꺼내 두고, 은닉(PLC)은 출력 콜백 마감 직전에만 한다(`PeerFeed`).
//!     출력 콜백이 돌 때마다 지터 버퍼 깊이를 **재생 위치**(소스 링 머리) 기준으로 잰다.
//!   - 로컬(모니터·탭): 콜백이 소비한 만큼 `OUT_CHUNK` 단위로 로컬 FIFO에서 꺼내 다시 채운다.
//! - 깊이 측정 시각은 워커 기상 시각이 아니라 `DeviceClock`이 추정한 출력 콜백 시각이다.
//!
//! ## 구조(엔진 ②b, `docs/overhaul/engine-stage2b-design.md`)
//! `Worker`는 **조정자**다: 단계 구조체를 정해진 순서로 부르고 단계 사이 값(48k 블록, `FeedTiming`, `deadline_us`,
//! 입력 쪽 대기량)을 인자·반환값으로 넘긴다. 단계는 서로의 필드를 읽지 않고, 읽기 전용 문맥(`WorkerCtx`) 전체가 아니라
//! 쓰는 값만 인자로 받는다.
//!
//! ## 파일
//! - `mod.rs`: `Worker`(조정자) 조립과 루프, 정지
//! - `capture.rs`: 캡처 단계(`Capture`: 입력 링 → 리샘플 → 48k 블록·프레임)
//! - `send.rs`: 송신 단계(`SendPath`: 프레임 → 인코드 → 송신, 에코 클릭 스트림. 네트워크가 있을 때만 존재)
//! - `auto_codec.rs`: `SendPath`의 부속 `AutoCodec`(PCM16 설정의 피어별 Opus 자동 전환 송신 상태)
//! - `clock.rs`: 출력 콜백 시각 추정(`DeviceClock`, `CallbackTracker`, `FeedTiming`) — 시각 단계
//! - `peer_sources.rs`: 피어 소스 단계(`PeerSources`: 미디어 표·슬롯 배정·피어별 공급·녹음 마커)
//! - `peer_feed.rs`: 피어 하나의 소스 공급(`PeerFeed`, 콜백 구동 믹스 규칙)
//! - `local_path.rs`: 로컬 경로 단계(`LocalPath`: 모니터·탭 공급, 여유 적응, 점유 통계)
//! - `local.rs`: 로컬 입력 FIFO(`LocalFifo`)
//! - `metronome_stage.rs`: 메트로놈 단계(`MetronomeStage`: 박 예약 입력·상태 보고)
//! - `backing_stage.rs`: 음원 시간축 단계(`BackingStage`: 장치 프레임 ↔ 기준 시계 귀 시각 사상 발행, P2-38)
//! - `device_watch.rs`: 장치 감시 단계(`DeviceWatch`, 드라이버 리셋 요청 디바운스 `ResetWatch`)
//! - `tests.rs`: 결정적 단위 시뮬레이션

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;

use ringbuf::{HeapCons, HeapProd};

use band_dsp::config::{frame_code_from_samples, EngineConfig, INTERNAL_RATE};
use super::device::StreamInfo;

use super::measure::echo::{EchoPortRt, EchoRt};
use super::backing::sync::BackingSyncRt;
use super::metronome::MetronomeRt;
use band_dsp::mixer::MixControls;
use super::record::MarkSink;
use super::rt::{SourceBank, LOCAL_SOURCE, MAX_SOURCES, SLOT_ACTIVE};
use band_dsp::stats::AudioCounters;
use band_dsp::peer_media::{MediaPortRt, MediaSettings};
use crate::net::txlat::LockWait;
use crate::net::{NetShared, PeerTableCopy};

mod auto_codec;
mod backing_stage;
mod capture;
mod clock;
mod device_watch;
mod local;
mod local_path;
mod metronome_stage;
mod peer_feed;
mod peer_sources;
mod send;
#[cfg(test)]
mod tests;

pub(crate) use clock::FeedTiming;
pub use clock::CallbackTracker;
pub(crate) use local::LocalFifo;
pub(crate) use peer_feed::{PeerFeed, DEADLINE_GUARD_US};

use backing_stage::BackingStage;
use capture::Capture;
#[cfg(test)]
use capture::drain_frames;
use device_watch::DeviceWatch;
use local_path::LocalPath;
use metronome_stage::MetronomeStage;
use send::SendPath;

// 하네스(`tests/sim`, ⑩-3)가 워커와 같은 단계(`PeerSources`, ②b-3)와 폴링 주기를 쓴다. `worker`는 `pub(crate)` 모듈이라 이 `pub`은
// 크레이트 밖에서는 `testing::engine::worker`(`test-support`)로만 보인다(⑨b-2 — 그 전에는 피처로 가시성을 갈랐다).
pub use clock::{Nap, FINE_POLL, POLL};
pub use peer_sources::{PeerSources, PeerSourcesParts};
// 메트로놈 단계 시험 입구(`tests/metronome.rs`가 실제 단계를 피어 표 복사본 경로로 돌린다). 제품 빌드에는 없다.
#[cfg(any(test, feature = "test-support"))]
pub use metronome_stage::MetronomeStageProbe;
// 음원 2피어 시뮬레이션(`tests/backing_sync.rs`)의 입구. 제품 빌드에는 없다.
#[cfg(any(test, feature = "test-support"))]
pub use backing_stage::BackingSyncProbe;

/// 출력 생산 단위(48kHz 프레임). 1.33ms.
pub(crate) const OUT_CHUNK: usize = 64;

/// 워커 → 엔진 통계 공유값.
#[derive(Debug, Default)]
pub struct WorkerStats {
    /// 모니터 경로 점유량 시간평균(µs): 입력 리샘플러 + 로컬 FIFO + 로컬 리샘플러 + 로컬 소스 링.
    pub(crate) monitor_occupancy_us: AtomicU64,
    pub(crate) local_corrections: AtomicU64,
    pub(crate) local_underruns: AtomicU64,
    /// 피어 소스를 출력 콜백 마감 직전에 은닉으로 채운 횟수(패킷이 마감까지 안 옴).
    pub(crate) deadline_fills: AtomicU64,
    /// 피어 소스 링이 모자라 콜백이 0을 채우고, 그만큼 스트림을 건너뛴 장치 프레임 누적(워커 마감 놓침).
    pub(crate) skipped_frames: AtomicU64,
    /// 입력 또는 출력 콜백이 1초 넘게 멈췄다(장치 분리 등). 다시 돌면 false.
    pub(crate) device_stalled: AtomicBool,
    /// 드라이버 리셋 요청(ASIO `kAsioResetRequest`)을 디바운스한 결과 — 장치를 다시 열어야 한다(`device_watch::ResetWatch`).
    /// 한 번 켜지면 이 엔진이 끝날 때까지 켜져 있다(다시 열어야만 새 드라이버 설정이 적용된다).
    pub(crate) device_reset: AtomicBool,
    /// 워커 스레드 우선순위 설정 결과(P1-2).
    pub(crate) thread_prio: band_dsp::prio_slot::PrioSlot,
    /// 워커의 피어 미디어 표 길이(명령을 비운 직후, 엔진 ③). 진단·테스트: 표에 죽은 항목이 남는지 직접 본다.
    pub(crate) media_peers: AtomicU64,
    /// 워커 스레드의 코어 배치 표본(P1-21): 반복마다(수면 제외 본문 시작) 지금 코어 종류를 센다.
    pub(crate) placement: crate::sys::placement::PlacementCounts,
    /// 워커 스레드에 적용한 정책(P1-21 — 시작 때 한 번 적고, 조건부 고정이면 풀고 묶을 때마다 워커가 고쳐 적는다).
    pub(crate) thread_policy: crate::sys::placement::PolicySlot,
    /// 워커 반복 본문 시간(수면 제외)과 반복 시작 간격 분포(엔진 ③c 측정, 진단 전용 — 측정 시험이 비운다).
    pub(crate) iter_body: crate::net::txlat::SendLatency,
    pub(crate) iter_period: crate::net::txlat::SendLatency,
    /// 워커 수면 overshoot(요청한 `POLL`·`FINE_POLL`보다 늦게 깬 양) 분포(P2-17c, 제품 빌드에서도 켬 — 원자 덧셈 두 번).
    /// 은닉 마감 여유(`DEADLINE_GUARD_US`)가 이 기계의 기상 지연을 덮는지 보는 진단이다(`EngineStats.cpu.workerWake*`).
    pub(crate) sleep_over: crate::net::txlat::SendLatency,
    /// 워커 기다림 누계 [`POLL`, `FINE_POLL`, 돌기](P2-17g `Nap::pick`, 원자 덧셈 하나). `EngineStats.cpu.workerFineNapPct`·
    /// `workerSpinPct`(창 비율)로 나간다.
    pub(crate) naps: [AtomicU64; 3],
    /// 반복마다 남은 락(`Peer.clock`)에서 기다린 합과, 본문에서 그것을 뺀 값(락 밖 비용, #122 리뷰 M3).
    pub(crate) iter_lock_wait: crate::net::txlat::SendLatency,
    pub(crate) iter_unlocked: crate::net::txlat::SendLatency,
    /// 남은 락을 자리별로(엔진 ②b 측정, 설계 4.3절): 기다린 횟수·합·최대.
    pub(crate) lock_sites: WorkerLockSites,
    /// 워커 반복(수면 제외) 안에서 이 워커 스레드가 한 할당·재할당·해제 누계와 반복 수(시험 구성만, 엔진 ⑧ 후속). 계수
    /// 할당자(`sys::alloc::Counting`)가 걸린 바이너리 — 이 크레이트의 단위 시험 바이너리 — 에서만 0이 아닐 수 있다.
    #[cfg(any(test, feature = "test-support"))]
    pub(crate) iter_allocs: AtomicU64,
    #[cfg(any(test, feature = "test-support"))]
    pub(crate) iters: AtomicU64,
}

/// 워커가 기다릴 수 있는 남은 락의 자리별 대기 기록(진단 전용, `Engine::take_worker_timing`). 엔진 ②b-6b 뒤로
/// **기본 우선순위 스레드와 나누는 락은 없다**(에코 프로브 ②b-5, 메트로놈 계획·루프백 보정·상태 보고·피어 표 읽기 락 ②b-6b).
#[derive(Debug, Default)]
pub(crate) struct WorkerLockSites {
    /// 기준 피어의 `Peer.clock` — 기준 피어를 따르는 동안 반복마다. 나누는 상대는 `band-net-recv`뿐이다(둘 다 MMCSS).
    pub(crate) peer_clock: crate::net::txlat::LockSite,
}

/// 워커 반복 시간 분포 기록(엔진 ③c 측정, #122 리뷰 Low): 측정 빌드(`test-support`)에서만. 출시 빌드는 시계를 더 읽지 않는다.
const DIAG_TIMING: bool = cfg!(feature = "test-support");


// ============================================================================
// 워커
// ============================================================================

/// 엔진 시작 때 미리 할당한 링·큐의 **워커 쪽 끝**(소유권이 워커로 넘어온다). `engine::startup::RtPorts::build`가 콜백 쪽·제어
/// 쪽 끝과 함께 만든다 — 링·큐로 워커와 이어지는 기능을 더하면 여기에 끝 하나를 더한다(#309 H2).
pub(crate) struct WorkerPorts {
    /// 입력 링(입력 콜백 → 워커)의 소비자.
    pub(crate) in_cons: HeapCons<f32>,
    /// 소스 링 생산자(슬롯별)와 공유 상태. 믹스 탭 소비자는 엔진이 가진다.
    pub(crate) prods: Vec<HeapProd<f32>>,
    pub(crate) bank: Arc<SourceBank>,
    /// 에코 측정(P1-1) 프로브 큐의 워커 쪽 끝(엔진 ②b-5): 프로브를 받으면 그 피어에게 내 입력 대신 무음 + 클릭을 보내고,
    /// 그 피어 소리의 재생 시각을 모은다.
    pub(crate) echo: EchoPortRt,
    /// 공유 메트로놈 계획·상태(P2-3)의 워커 쪽 끝(엔진 ②b-6b: 기다리지 않는다).
    pub(crate) metronome: MetronomeRt,
    /// 음원 시간축(P2-38)의 워커 쪽 끝: 기준 피어를 받고 사상을 낸다(기다리지 않는다).
    pub(crate) backing: BackingSyncRt,
    /// 피어 미디어 명령 큐의 워커 쪽 끝(추가·제거, 엔진 ③-a2).
    pub(crate) media_port: MediaPortRt,
}

/// `Worker::new`의 입력: 소유권이 넘어가는 끝(`ports`)과, 엔진과 나눠 쓰는 값(`Arc`·`Copy`). 단계에 그대로 주지 않는다 —
/// `Worker::new`가 `WorkerCtx`(조정자 묶음)와 단계들에 나눠 준다.
pub(crate) struct WorkerParams {
    pub(crate) cfg: EngineConfig,
    pub(crate) info: StreamInfo,
    pub(crate) ports: WorkerPorts,
    pub(crate) counters: Arc<AudioCounters>,
    pub(crate) controls: Arc<MixControls>,
    pub(crate) net: Option<Arc<NetShared>>,
    pub(crate) stop: Arc<AtomicBool>,
    pub(crate) stats: Arc<WorkerStats>,
    /// 지터 버퍼 수신 시각과 같은 기준(µs)의 시계.
    pub(crate) epoch: Instant,
    /// 녹음 마커 큐(P2-4a): 녹음 중이면 피어별 은닉·버림을 출력 타임라인 위치로 넣는다.
    pub(crate) rec_marks: Arc<MarkSink>,
    /// 지터 프로필(원자값, 워커가 반복마다 비교해 적용).
    pub(crate) media_settings: Arc<MediaSettings>,
}

/// 조정자(`Worker::run`)의 읽기 전용 묶음: 설정·장치 정보·카운터·컨트롤·소스 뱅크·통계·epoch·stop(모두 `Arc`·`Copy`·불변).
/// **단계 메서드는 이것을 받지 않는다** — 조정자가 필드를 꺼내 쓰는 값만 인자로 넘긴다(설계 2.2절). `net`은 여기에 없다.
struct WorkerCtx {
    cfg: EngineConfig,
    info: StreamInfo,
    counters: Arc<AudioCounters>,
    controls: Arc<MixControls>,
    bank: Arc<SourceBank>,
    stats: Arc<WorkerStats>,
    /// 지터 버퍼 수신 시각과 같은 기준(µs)의 시계.
    epoch: Instant,
    stop: Arc<AtomicBool>,
}

impl WorkerCtx {
    fn wall_us(&self) -> u64 {
        self.epoch.elapsed().as_micros() as u64
    }
}

// 버스트 계산: 단계가 문맥 없이 부를 수 있게 자유 함수다. **부를 때마다 원자값을 읽는다** — 반복당 한 번 읽어 넘기는
// 것으로 바꾸지 않는다(콜백 크기가 바뀌는 순간의 동작이 달라진다, 설계 2.2절).

fn to48(frames: u32, rate: u32) -> usize {
    (frames as u64 * INTERNAL_RATE as u64).div_ceil(rate.max(1) as u64) as usize
}

/// 입력 콜백 크기(48k 환산). 아직 콜백이 안 돌았으면 장치 버퍼 크기.
fn in_burst48(info: &StreamInfo, counters: &AudioCounters) -> usize {
    let n = match counters.in_cb_frames.load(Ordering::Relaxed) {
        0 => info.buffer_frames,
        n => n,
    };
    to48(n, info.in_rate)
}

/// 출력 콜백 크기(장치 프레임). 아직 콜백이 안 돌았으면 장치 주기, 그것도 모르면 장치 버퍼 크기.
fn out_burst_dev(info: &StreamInfo, counters: &AudioCounters) -> u64 {
    match counters.out_cb_frames.load(Ordering::Relaxed) {
        0 => match info.out_period_frames {
            0 => info.buffer_frames as u64,
            n => n as u64,
        },
        n => n as u64,
    }
}

/// 출력 생산 단위 `OUT_CHUNK`(48k)의 장치 프레임 수.
fn chunk_dev(info: &StreamInfo) -> u64 {
    (OUT_CHUNK as u64 * info.out_rate as u64).div_ceil(INTERNAL_RATE as u64)
}


/// 네트워크가 있을 때만 있는 것 둘: 송신 단계와 피어 표 복사본. **둘은 같은 `net`에서 나와 늘 함께 있거나 함께 없다** —
/// 따로 `Option` 둘로 두면 한쪽만 `None`이 되는 변경에서 프레임이 조용히 버려진다(#137 리뷰 L2). 그래서 한 묶음이다.
struct NetSide {
    /// 송신 단계(프레임 → 인코드 → 송신).
    send: SendPath,
    /// 피어 표 복사본. 송신(`&mut`)과 메트로놈(`&`, 기준 피어 찾기)에 빌려 준다.
    table: PeerTable,
}

/// 조정자가 갖는 피어 표 복사본(엔진 ③c)과 그것을 맞추는 net.
/// 단계에는 이 묶음이 아니라 안의 복사본만 빌려 준다(`SendPath`: 송신·자동 코덱, `MetronomeStage`: 기준 피어 — 락 없이 본다).
struct PeerTable {
    net: Arc<NetShared>,
    copy: PeerTableCopy,
}

impl PeerTable {
    fn new(net: Arc<NetShared>) -> Self {
        Self { net, copy: PeerTableCopy::for_worker() }
    }

    /// 반복마다. 세대가 같으면 원자 load 하나, 바뀐 반복에서만 `try_read`로 다시 복사한다(기다리지 않는다).
    fn refresh(&mut self) {
        self.net.refresh_copy(&mut self.copy);
    }
}

/// 조정자. 필드 = 문맥 + 단계들 + 조정자가 갖고 단계에 빌려 주는 것(`echo`·`net` 안의 피어 표 복사본·`lock_wait`).
pub(crate) struct Worker {
    ctx: WorkerCtx,
    capture: Capture,
    /// 송신 단계 + 피어 표 복사본. 네트워크가 있을 때만(없으면 캡처 프레임은 버려진다).
    net: Option<NetSide>,
    /// 시각 단계(출력 콜백 시각 추정).
    clock: CallbackTracker,
    metro: MetronomeStage,
    backing: BackingStage,
    peers: PeerSources,
    local: LocalPath,
    watch: DeviceWatch,
    /// 에코 프로브의 워커 쪽 끝과 지금 쥔 프로브. 송신(클릭 프레임)과 피어 공급(재생 시각 탭)에 빌려 준다.
    echo: EchoRt,
    /// 이번 반복에 남은 락(`Peer.clock`, MMCSS끼리)에서 기다린 시간(엔진 ③c 측정 — 본문에서 빼서 락 밖 비용을 본다).
    /// 그 락을 잡는 단계 메서드(`MetronomeStage::service`)에 빌려 준다.
    lock_wait: LockWait,
}

impl Worker {
    /// 리샘플러/인코더 생성. 실패하면 엔진 시작을 실패시킨다(리뷰 M10). 장치 레이트 범위는 여기서 보지 않는다 — 엔진 시작이
    /// 장치를 연 직후 `StreamInfo::check_rates`로 걸렀다(#309 M1).
    pub(crate) fn new(p: WorkerParams) -> Result<Self, String> {
        let WorkerParams { cfg, info, ports, counters, controls, net, stop, stats, epoch, rec_marks, media_settings } = p;
        let WorkerPorts { in_cons, mut prods, bank, echo, metronome, backing, media_port } = ports;
        let frame = cfg.frame_samples();
        let ich = cfg.channels as usize;
        if prods.len() != MAX_SOURCES {
            return Err(crate::error::Code::EngineInternal.err("소스 링 수가 맞지 않습니다").into());
        }
        // 소스 링 생산자: 로컬 것(슬롯 0)은 `LocalPath`, 나머지(슬롯 1..)는 `PeerSources`.
        const _: () = assert!(LOCAL_SOURCE == 0);
        let peer_prods = prods.split_off(LOCAL_SOURCE + 1);
        let local_prod = prods.pop().ok_or_else(|| String::from(crate::error::Code::EngineInternal.err("소스 링 수가 맞지 않습니다")))?;
        // 실패 순서는 전과 같다: 입력 리샘플러 → 로컬 리샘플러 → 설정 코덱 인코더 → 프레임 크기 → 자동 전환 인코더 풀.
        let quality = cfg.resample_quality();
        let capture = Capture::new(in_cons, info.in_rate, ich, frame, quality)?;
        let local = LocalPath::new(ich, info.out_rate, local_prod, quality)?;
        // 프레임 크기 검증은 네트워크가 없어도 한다(전과 같다). 인코더가 먼저 실패하면 그 에러가 먼저 나가게 `SendPath::new` 안에서
        // 인코더를 만든 뒤 코드를 쓴다 — 그래서 코드 계산은 여기서 하되 에러는 인코더 뒤에 낸다.
        let frame_code = frame_code_from_samples(frame);
        let net_side = match &net {
            Some(net) => Some(NetSide { send: SendPath::new(net.clone(), &cfg, epoch, frame_code)?, table: PeerTable::new(net.clone()) }),
            None => {
                frame_code.ok_or_else(|| String::from(crate::error::Code::EngineConfigInvalid.err("잘못된 프레임 크기")))?;
                None
            }
        };
        // 로컬 소스는 항상 켜져 있다(모니터 꺼짐 = 버스 게인 0, 탭에는 계속 나감).
        let local_slot = &bank.slots[LOCAL_SOURCE];
        local_slot.set_gains((0.0, 0.0), (1.0, 1.0), controls.pa_local_lr_gains());
        local_slot.state.store(SLOT_ACTIVE, Ordering::Release);
        Ok(Self {
            capture,
            net: net_side,
            clock: CallbackTracker::new(info.out_rate),
            metro: MetronomeStage::new(metronome),
            backing: BackingStage::new(backing, info.out_rate),
            peers: PeerSources::new(PeerSourcesParts { prods: peer_prods, port: media_port, settings: media_settings, rec_marks }),
            local,
            watch: DeviceWatch::new(),
            echo: EchoRt::new(echo),
            lock_wait: Default::default(),
            ctx: WorkerCtx { cfg, info, counters, controls, bank, stats, epoch, stop },
        })
    }

    /// 워커 루프. **호출 순서와 원자값·시계를 읽는 시점이 계약이다**(설계 5절) — 읽기 좋게 재배열하지 말 것:
    /// - `pass_at`(송신 큐 지연의 시작점)은 입력 링을 비우기 **직전**에 한 번. 한 패스의 프레임은 모두 이 값을 쓴다(C7).
    /// - 48k 블록을 **모두** 로컬 경로에 넣은 뒤에 프레임을 보낸다(블록마다 `local.push`).
    /// - `clock.observe`(`FeedTiming`)는 캡처·인코드·송신 **뒤**, 메트로놈·피어 공급 **앞**에서 한 번(J5). 앞으로 옮기면 실시간
    ///   은닉 마감 판단이 송신 시간만큼 이르게 된다.
    /// - 로컬 FIFO는 `configure` → `push`(블록마다) → `service` 순.
    pub(crate) fn run(mut self) {
        let _prio = crate::sys::prio::promote_engine_thread(&self.ctx.stats.thread_prio);
        // 코어 표는 루프 앞에서(할당 있음) — 반복 안의 표본은 할당하지 않는다(엔진 ⑧ 후속).
        crate::sys::placement::init();
        crate::sys::placement::apply_thread_policy(&self.ctx.stats.thread_policy);
        log::info!("워커 시작: frame {} ch {}", self.ctx.cfg.frame_samples(), self.ctx.cfg.channels);
        let mut last_start = Instant::now();
        // 조건부 고정(P 코어 정책 3안)의 판단기: 그 정책이고 이 스레드가 실제로 묶였을 때만 있다(다른 정책은 None — 아래 갈래가
        // 모두 건너뛴다). 버퍼는 여기서 잡는다(반복 안 할당 없음). 판단은 이 워커가 반복 끝에서 하고(RT 콜백 밖), 읽는 신호는
        // RT 콜백이 올리는 xrun 카운터(원자값)와 이 스레드가 잰 기상 지연·본문 시간, 창마다 한 번의 P 코어 바쁨 추정이다.
        let mut adaptive = self.ctx.stats.thread_policy.adaptive_driver(last_start, self.ctx.counters.xruns.load(Ordering::Relaxed));
        while !self.ctx.stop.load(Ordering::Relaxed) {
            let body_at = adaptive.as_ref().map(|_| Instant::now());
            let deadline = self.iterate_counted(&mut last_start);
            if let (Some(a), Some(at)) = (adaptive.as_mut(), body_at) {
                let now = Instant::now();
                a.tick(now - at, now, self.ctx.counters.xruns.load(Ordering::Relaxed));
            }
            // 판단이 바뀌었으면 이 스레드에 풀기/묶기를 한 번 부른다(다른 정책이면 분기 하나).
            self.ctx.stats.thread_policy.sync_adaptive();
            // 은닉 마감이 가까우면 짧게 자고, 아주 가까우면 자지 않고 마감까지 돈다(P2-17g, `Nap::pick`): 수면 overshoot 꼬리가
            // 다음 콜백을 넘지 않게. 돌기는 최대 `FINE_POLL`이다.
            let pick = Nap::pick(self.ctx.wall_us(), deadline);
            self.ctx.stats.naps[pick.index()].fetch_add(1, Ordering::Relaxed);
            let nap = match pick {
                Nap::Spin { until_us } => {
                    while self.ctx.wall_us() < until_us {
                        std::hint::spin_loop();
                    }
                    continue;
                }
                Nap::Fine => FINE_POLL,
                Nap::Poll => POLL,
            };
            let slept_at = Instant::now();
            std::thread::sleep(nap);
            let over = slept_at.elapsed().saturating_sub(nap);
            self.ctx.stats.sleep_over.record(over);
            if let Some(a) = adaptive.as_mut() {
                a.note_wake(over);
            }
        }
        let c = &self.ctx;
        self.peers.close(&c.bank);
        // 쥐고 있는 프로브를 측정 스레드로 돌려준다(엔진 정지 중 측정).
        self.echo.close();
        log::info!("워커 종료");
    }

    /// 워커 반복 하나(수면 제외). 순서 규칙은 `run`의 주석이 계약이다. 돌려주는 값은 가장 이른 은닉 마감(`deadline_us`, 다음
    /// 기다림을 고른다). 정상 구간에서 이 호출 전체는 할당·재할당·해제 0이다(엔진 ⑧ 후속, `engine::alloc_tests`).
    /// 반복 하나(`iterate`). 할당 계수(시험 구성만, 엔진 ⑧ 후속): 반복 하나 전체(수면 제외)를 이 스레드의 계수 구간으로
    /// 감싼다. 계수는 스레드별이라 다른 스레드(제어 평면·net·RT)의 할당은 섞이지 않는다. 제품 구성은 `iterate` 그대로다 —
    /// 시험 구성과 제품 구성의 갈래(`cfg`)는 이 함수 한 곳에만 둔다(#309 L1).
    #[inline]
    fn iterate_counted(&mut self, last_start: &mut Instant) -> Option<u64> {
        #[cfg(any(test, feature = "test-support"))]
        {
            let (deadline, n) = crate::sys::alloc::counted(|| self.iterate(last_start));
            let stats = &self.ctx.stats;
            stats.iter_allocs.fetch_add(n, Ordering::Relaxed);
            stats.iters.fetch_add(1, Ordering::Relaxed);
            deadline
        }
        #[cfg(not(any(test, feature = "test-support")))]
        {
            self.iterate(last_start)
        }
    }

    fn iterate(&mut self, last_start: &mut Instant) -> Option<u64> {
        let c = &self.ctx;
        let start = Instant::now();
        if DIAG_TIMING {
            c.stats.iter_period.record(start - *last_start);
        }
        *last_start = start;
        // 코어 배치 표본(P1-21, 사용자 모드 읽기 하나 + 원자값). RT 콜백이 아니라 워커 반복이다.
        c.stats.placement.sample();
        // 에코 프로브: 측정 스레드가 넘긴 프로브를 받고, 측정 번호에 묶인 신호(클릭 시작·탭 끝·반환)를 적용한다(락 없음).
        self.echo.poll();
        // 피어 표 복사본은 송신과 무관하게 반복마다 맞춘다: 캡처가 멈춰도(장치 분리) 빠진 피어가 쌓이지 않게(#126 리뷰 M-1).
        if let Some(n) = self.net.as_mut() {
            n.table.refresh();
        }
        self.local.configure(&c.info, &c.counters, self.capture.granularity());
        // 송신 큐 지연의 시작점(P1-3, 리뷰 M1): 이 패스에서 링을 비우기 직전 시각. 이번 패스에서 완성되는 프레임은
        // 모두 이 시각을 쓴다 — 같은 패스의 뒤 프레임은 앞 프레임의 인코딩·송신을 기다린 시간까지 포함된다.
        // (캡처에 남는 것은 프레임 미만이므로, 여기서 나가는 프레임의 마지막 샘플은 모두 이번 패스에 들어왔다.)
        let pass_at = Instant::now();
        self.capture.fill();
        let muted = c.controls.input_muted.load(Ordering::Relaxed);
        while let Some(block) = self.capture.next_block(muted) {
            self.local.push(block);
        }
        while let Some(frame) = self.capture.next_frame() {
            // 네트워크가 없으면 프레임은 버려진다(전에는 `ts`만 올렸다 — 송신에서만 쓰는 값이라 관찰되지 않는다).
            if let Some(n) = self.net.as_mut() {
                n.send.send_frame(frame, pass_at, &mut n.table.copy, self.echo.probe_mut());
            }
        }
        // 인자 평가 순서 = 읽는 순서: 벽시계 → 출력 버스트 → (observe 안) 콜백 카운터.
        let timing = self.clock.observe(&c.counters, c.wall_us(), out_burst_dev(&c.info, &c.counters) as usize, c.info.out_rate);
        self.metro.service(&c.info, &c.counters, &c.stats, &timing, self.net.as_ref().map(|n| &n.table.copy), &mut self.lock_wait);
        // 음원 시간축: 콜백 카운터를 여기서 다시 읽고 **그 뒤에** 벽시계를 읽는다(`timing`의 벽시계는 카운터보다 먼저 읽은 값이다).
        let hidden_us = self.metro.hidden_out(&c.info, &c.counters, &timing).map_or(0.0, |h| h.0);
        let table = self.net.as_ref().map(|n| &n.table.copy);
        self.backing.service(&c.counters, &c.stats, &timing, hidden_us, table, &mut self.lock_wait, || c.epoch.elapsed().as_nanos() as f64 / 1e3);
        let round = self.peers.service(&c.bank, &c.counters, &c.stats, c.info.out_rate, &timing, self.echo.tap_mut());
        self.local.service(&c.info, &c.counters, &c.controls, &c.bank.slots[LOCAL_SOURCE], &c.stats, c.epoch);
        self.local.track_occupancy(c.info.out_rate, &c.stats, self.capture.pending48());
        self.watch.check(&c.counters, &c.stats, c.epoch);
        let waited = std::time::Duration::from_nanos(std::mem::take(&mut self.lock_wait).ns);
        if DIAG_TIMING {
            let body = start.elapsed();
            let s = &c.stats;
            s.iter_body.record(body);
            s.iter_lock_wait.record(waited);
            s.iter_unlocked.record(body.saturating_sub(waited));
        }
        round.deadline_us
    }
}
