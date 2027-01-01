//! 엔진: 시작/정지, 스레드 소유, 공개 API (설계 문서 1절).
//!
//! 스레드 구성: 오디오 스레드(cpal 스트림 소유, 콜백은 cpal이 RT 스레드에서 호출),
//! 워커 1개, 네트워크 수신/제어 스레드, (구독 시) 믹스 탭 스레드.
//! `Engine::stop`(또는 drop)은 모든 스레드를 멈추고 join한다.
//!
//! 이 파일은 `Engine` 파사드다: 필드(성격별 묶음 `Threads`·`MeasureCtl`·`PeerRegistry`), 시작·정지 **순서**, 공개 API.
//! 시작 단계의 내용(링·큐 배선, 장치 열기, 네트워크, 워커)은 `startup.rs`, 통계 조립은 `report.rs`에 있다.

pub mod backing;
pub(crate) mod cpuprof;
pub mod device;
pub(crate) mod flac;
pub mod levels;
pub mod measure;
pub(crate) mod media_port;
pub mod metronome;
pub mod record;
pub mod report;
pub(crate) mod rt;
mod startup;
#[cfg(all(windows, feature = "backend-wasapi"))]
pub(crate) mod wasapi;
pub(crate) mod wav;
pub(crate) mod worker;

use crate::error::Code;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use ringbuf::traits::Consumer;
use ringbuf::HeapCons;

use band_dsp::media_link::{media_link, PeerKey};
use crate::net::peer::LocalDescriptor;
use crate::net::{unknown_peer, Net, NetOptions};
use crate::sys::placement::{PolicyRequest, PolicySlot};
use crate::sys::prio;
use band_dsp::config::{EngineConfig, ResampleQuality, INTERNAL_RATE};
use device::{AudioBackend, StreamInfo};
use band_dsp::jitter::JitterSettings;
use measure::{EchoJob, LoopbackJob};
use band_dsp::mixer::{clamp_gain, MixControls};
use media_port::MediaPort;
use band_dsp::peer_media::{MediaCmd, MediaSettings, PeerMedia, PeerMediaShared};
use ringbuf::traits::Producer;
use band_dsp::resample::StreamResampler;
use band_dsp::stats::AudioCounters;
use worker::{WorkerParams, WorkerPorts, WorkerStats};

// 반환 큐가 차지 않는 근거(`band_dsp::peer_media::MEDIA_RET_CAPACITY`): 명령 큐를 채운 제거 + 그 호출의 하나 + 정지 때 표에 남은 피어.
const _: () = assert!(band_dsp::peer_media::MEDIA_RET_CAPACITY >= band_dsp::peer_media::MEDIA_CMD_CAPACITY + crate::net::MAX_PEERS + 2);

// 믹스 탭 스레드가 구독 전에 쌓인 것을 ringbuf `Consumer::clear`로 버린다(`subscribe_mix`의 탭 스레드, 링은 `Engine::tap_ring`).
// ringbuf 0.4.8의 `skip`/`clear`는 원소 `Drop`이 panic하면 double free가 난다(RUSTSEC-2026-0293, 0.5.2+에서 수정) — 원소에 Drop
// 글루가 없어야 그 경로가 닿지 않는다. 링 선언과 이 단언이 같은 별칭(`rt::TapSample`)을 쓴다(docs/overhaul/deps-audit-2026-11-18.md 6번).
const _: () = assert!(!core::mem::needs_drop::<rt::TapSample>());

/// 믹스 청크 콜백: 20ms(960프레임) 48kHz 스테레오 f32 LE 인터리브 바이트.
pub(crate) type MixCallback = Box<dyn FnMut(Vec<u8>) + Send>;

/// 믹스 탭 청크 크기(프레임) = 20ms.
pub(crate) const MIX_CHUNK_FRAMES: usize = 960;

/// 믹스 구독 번호(설계 4절 `engine_subscribe_mix`의 `subscriptionId`). 부르는 쪽이 정한다. 0은 "구독 없음"이라 쓸 수 없다.
pub type MixSubId = u64;

/// 번호 없이 부른 구독(`subscribe_mix` · `subscribe_mix_with_levels` — 시험 · 예제)에 엔진이 매기는 번호. 프로세스에 하나라 엔진을
/// 다시 띄워도 겹치지 않는다. 앱이 정하는 번호(시각에서 시작 — 10^12 언저리)와는 만나지 않는다.
static AUTO_MIX_SUB: AtomicU64 = AtomicU64::new(1);

/// 구독을 끝낼 때 탭 스레드가 끝나기를 기다리는 상한. 보통은 잠 5 ms + 보내던 청크 하나다. 보내기(`Channel::send`)가 붙잡혀
/// 이 안에 끝나지 않으면 기다리지 않고 떼어 둔다(`TapEnding::wait`).
const TAP_STOP_WAIT: Duration = Duration::from_millis(250);

/// 탭 링의 읽는 쪽과 그 주인. 탭 스레드는 링을 만지는 동안만 락을 잡는다(보내는 동안은 잡지 않는다) — 보내기에 붙잡힌 옛
/// 스레드가 있어도 새 구독이 링을 넘겨받는다.
struct TapSlot {
    cons: HeapCons<rt::TapSample>,
    /// 지금 링을 읽는 구독의 세대(`TAP_GEN`), 없으면 0. 이 락을 쥐고서만 바꾼다. 화면이 정한 번호(`MixSubId`)가 아니라 엔진이
    /// 구독마다 새로 매기는 값이다 — 떼인 옛 스레드와 **같은 번호**로 다시 구독해도 옛 스레드가 새 구독을 건드리지 못한다.
    owner: u64,
}

type TapRing = Arc<Mutex<TapSlot>>;

/// 구독마다 하나씩 오르는 세대(프로세스에 하나, 0은 "주인 없음").
static TAP_GEN: AtomicU64 = AtomicU64::new(1);

/// 탭 스레드의 끝 상태: 도는 중 · 끝남 · 떼임(기다리다 포기함).
const TAP_RUNNING: u8 = 0;
const TAP_FINISHED: u8 = 1;
const TAP_DETACHED: u8 = 2;

/// 탭 스레드가 살아 있는 동안 쥔다. 어떻게 끝나든(콜백 panic 포함) 끝났다고 적고, 떼인 뒤였으면 "지금 떼여 있는 수"를 내린다.
struct TapLife {
    state: std::sync::atomic::AtomicU8,
    counters: Arc<AudioCounters>,
}

impl TapLife {
    /// 기다리다 포기했다: 아직 도는 중이면 떼인 것으로 세고 true. 그사이 끝났으면 세지 않고 false.
    fn detach(&self) -> bool {
        let tap = &self.counters.tap;
        // 먼저 올린다: 스레드가 이 사이에 끝나며 내려도 0 아래로 가지 않는다
        tap.detached_now.fetch_add(1, Ordering::Relaxed);
        if self.state.compare_exchange(TAP_RUNNING, TAP_DETACHED, Ordering::SeqCst, Ordering::SeqCst).is_ok() {
            tap.detached.fetch_add(1, Ordering::Relaxed);
            return true;
        }
        tap.detached_now.fetch_sub(1, Ordering::Relaxed);
        false
    }
}

/// 스레드 쪽 끝점: 스레드가 끝날 때 버려진다.
struct TapAlive(Arc<TapLife>);

impl Drop for TapAlive {
    fn drop(&mut self) {
        if self.0.state.swap(TAP_FINISHED, Ordering::SeqCst) == TAP_DETACHED {
            self.0.counters.tap.detached_now.fetch_sub(1, Ordering::Relaxed);
        }
    }
}

struct TapThread {
    id: MixSubId,
    gen: u64,
    life: Arc<TapLife>,
    handle: JoinHandle<()>,
}

/// 끝낸 구독의 탭 스레드(`Engine::end_mix`). 구독은 이미 끝났다(링을 놓았다) — `wait`는 스레드가 끝나기를 상한까지만 기다릴
/// 뿐이라 **엔진 락 밖에서** 불러도 된다. 부르지 않고 버리면 기다리지 않고 떼는 것이다(스레드는 곧 스스로 끝난다).
pub struct TapEnding(TapThread);

impl TapEnding {
    /// 탭 스레드가 끝나기를 `TAP_STOP_WAIT`까지만 기다린다. 보내기(콜백)에 붙잡혀 그 안에 끝나지 않으면 떼어 둔다: 떼인 스레드는
    /// 링을 더 읽지 않고, 붙잡힌 보내기가 풀리면 더 보내지 않고 끝난다. 제때 끝났으면 true.
    pub fn wait(self) -> bool {
        let t = self.0;
        // 제어 평면 스레드 — 1 ms씩 자며 본다. 끝났으면 join은 바로 돌아온다
        let t0 = Instant::now();
        while !t.handle.is_finished() && t0.elapsed() < TAP_STOP_WAIT {
            std::thread::sleep(Duration::from_millis(1));
        }
        if t.handle.is_finished() || !t.life.detach() {
            if t.handle.join().is_err() {
                log::error!("믹스 탭 스레드 패닉");
            }
            return true;
        }
        log::warn!("믹스 탭 스레드가 {} ms 안에 끝나지 않았습니다(보내기가 붙잡혀 있음) — 기다리지 않고 떼어 둡니다", TAP_STOP_WAIT.as_millis());
        false
    }
}

/// 탭 스레드가 링을 읽는 동안 쥔다. 만들 때 링을 넘겨받고(구독 전 쌓인 것을 비운 **뒤에** `TapCounters`의 구독 표시를 켠다 —
/// 순서가 계수의 뜻이다, `band_dsp::stats::TapCounters`), 스레드가 어떻게 끝나든(콜백 panic 포함) 놓는다.
struct TapReader {
    ring: TapRing,
    counters: Arc<AudioCounters>,
    gen: u64,
}

impl TapReader {
    /// 그사이 이 구독이 끝났으면(해제 · 교체) 링을 건드리지 않고 `None`.
    fn begin(ring: TapRing, counters: Arc<AudioCounters>, gen: u64) -> Option<Self> {
        {
            let mut slot = ring.lock();
            if slot.owner != gen {
                return None;
            }
            slot.cons.clear();
            counters.tap.set_active(true);
        }
        Some(Self { ring, counters, gen })
    }

    /// 링에 쌓인 것을 모두 꺼내 `sink`에 준다. 이 구독이 더는 링의 주인이 아니면(끝났다) 꺼내지 않고 false.
    fn drain(&self, tmp: &mut [f32], mut sink: impl FnMut(&[f32])) -> bool {
        let mut slot = self.ring.lock();
        if slot.owner != self.gen {
            return false;
        }
        loop {
            let n = slot.cons.pop_slice(tmp) & !1;
            if n == 0 {
                return true;
            }
            sink(&tmp[..n]);
        }
    }

    /// 이 구독이 아직 링의 주인인가. 보내기 앞마다 본다 — 끝난 구독으로는 더 보내지 않는다.
    fn owns(&self) -> bool {
        self.ring.lock().owner == self.gen
    }

    /// 그 세대가 아직 링의 주인이면 놓는다(구독 없음 + 넘침 세기 끔). 이미 다른 구독이 넘겨받았으면 아무것도 하지 않는다 —
    /// 늦게 끝난 옛 스레드가 새 구독의 표시를 끄지 않는다.
    fn release(ring: &TapRing, counters: &AudioCounters, gen: u64) {
        let mut slot = ring.lock();
        if slot.owner == gen {
            slot.owner = 0;
            counters.tap.subscription.store(0, Ordering::Relaxed);
            counters.tap.set_active(false);
        }
    }
}

impl Drop for TapReader {
    fn drop(&mut self) {
        Self::release(&self.ring, &self.counters, self.gen);
    }
}

/// 엔진이 소유한 스레드와 정지 신호. 띄우는 곳은 `startup`(오디오·워커)·`Backing::attach`·`subscribe_mix`이고, 멈추는 순서는
/// `Engine::stop`이 정한다.
struct Threads {
    audio_stop: Arc<AtomicBool>,
    audio: Option<JoinHandle<()>>,
    worker_stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
    /// 믹스 탭(구독 중에만 있다).
    tap: Option<TapThread>,
    /// `band-backing`(P2-38). 장치 레이트가 음원 지원 범위 밖이면 없다.
    backing: Option<backing::feeder::Feeder>,
}

impl Threads {
    /// 장치를 연 오디오 스레드만 있는 상태. 워커·음원 스레드는 시작 단계가 채운다.
    fn new(audio: startup::AudioThread) -> Self {
        Self { audio_stop: audio.stop, audio: Some(audio.handle), worker_stop: Arc::new(AtomicBool::new(false)), worker: None, tap: None, backing: None }
    }
}

/// 지연 측정(P1-1)의 제어 쪽 끝점.
struct MeasureCtl {
    /// RT 끝점 제어(원자값).
    shared: Arc<rt::MeasureShared>,
    /// 측정 스레드 쪽 링 끝점(측정 중에는 비어 있음).
    ends: Arc<Mutex<Option<rt::MeasureEnds>>>,
    /// 에코 측정 프로브 큐의 측정 스레드 쪽 끝(엔진 ②b-5). 프로브는 측정 스레드가 만들어 워커에 넘기고 돌려받는다.
    echo: Arc<measure::EchoPort>,
}

/// 피어 미디어 등록부(엔진 ③)와 워커로 가는 명령 큐. 제어 평면 스레드만 잡는다.
struct PeerRegistry {
    /// net 피어 표와 같은 peerId 집합·순서를 유지한다.
    list: Mutex<Vec<Arc<PeerMediaShared>>>,
    /// `PeerKey` 발급 카운터(1부터, 단조 증가).
    next_key: AtomicU64,
    /// 새 피어의 지터 설정과 실행 중 프로필.
    settings: Arc<MediaSettings>,
    /// 워커 미디어 명령 큐(추가·제거)와 반환 큐의 제어 평면 쪽 끝(③-a2).
    port: MediaPort,
}

impl PeerRegistry {
    fn new(cfg: &EngineConfig, port: MediaPort) -> Self {
        let settings = MediaSettings::new(JitterSettings { min_ms: cfg.jitter_min_ms(), max_ms: cfg.jitter_max_ms(), profile: cfg.jitter_profile() });
        Self { list: Mutex::new(Vec::new()), next_key: AtomicU64::new(1), settings: Arc::new(settings), port }
    }
}

pub struct Engine {
    cfg: EngineConfig,
    info: StreamInfo,
    counters: Arc<AudioCounters>,
    controls: Arc<MixControls>,
    worker_stats: Arc<WorkerStats>,
    threads: Threads,
    net: Option<Net>,
    /// 정지한 Net의 마지막 연결 이벤트(P1-18, 정지 때 `aborted`까지 포함). `stop` 뒤 `conn_events`가 이것을 준다.
    ended_conn: Vec<crate::net::connlog::ConnEvent>,
    /// 출력 콜백이 장치 레이트로 채우는 믹스 탭 링의 소비자. 구독 중에는 탭 스레드가 읽는다(`TapReader`).
    tap_ring: TapRing,
    /// 시험 갈고리(`fail_next_mix_tap_spawn`): 다음 탭 스레드 생성 한 번을 실패로 친다.
    #[cfg(any(test, feature = "test-support"))]
    tap_spawn_fault: AtomicBool,
    /// 소스 슬롯 공유 상태. 믹스 탭 스레드가 연주자별 레벨 묶음을 만들 때 읽는다(P2-32, `levels.rs`).
    source_bank: Arc<rt::SourceBank>,
    measure: MeasureCtl,
    /// 엔진 수명 동안 쥐는 1ms 타이머 해상도(P1-2). `stop`에서 놓는다.
    timer: Option<prio::TimerResolution>,
    /// 공유 메트로놈(P2-3): 계획·상태(워커와 공유).
    metronome: Arc<metronome::MetronomeCtl>,
    /// 엔진 시계 기준(Net epoch, 없으면 시작 시각). 메트로놈 `startUs`의 기준이다.
    epoch: Instant,
    /// CPU 통계 창 회전(P1-10). `stats`가 2초마다 RT 콜백 히스토그램을 비우고 워커 CPU 증분을 잰다.
    cpu: Mutex<cpuprof::CpuSampler>,
    /// 합주 녹음(P2-4). 정지(파일 마무리)는 엔진 락 밖에서 할 수 있게 따로 잠근다.
    recorder: Arc<Mutex<record::Recorder>>,
    peers: PeerRegistry,
    /// 음원 함께 재생(P2-38): 저장소·제어(`EngineManager`가 들고 엔진마다 넘긴다). 이 엔진의 `band-backing` 스레드는
    /// `threads.backing`.
    backing: Arc<backing::Backing>,
    /// `band-backing` 스레드 CPU 창(`EngineStats.cpu.backingPct`).
    backing_cpu: Mutex<cpuprof::ThreadCpu>,
}

impl Engine {
    /// 엔진 시작. `network`가 `Some`이면 (peer_id, 옵션)으로 네트워크도 연다.
    pub fn start(
        cfg: EngineConfig,
        backend: Arc<dyn AudioBackend>,
        controls: Arc<MixControls>,
        network: Option<(String, NetOptions)>,
    ) -> Result<Engine, String> {
        Self::start_cancellable(cfg, backend, controls, Arc::new(backing::Backing::default()), network, None, None)
    }

    /// `cancel`이 켜지면 단계 사이(장치 열기 후, STUN 중)에서 일찍 포기한다. 이미 연 장치는 닫고 돌아온다.
    ///
    /// **순서가 계약이다**(단계 함수와 "기능을 더할 때 고칠 곳"은 `startup.rs` 머리말, 문서는 engine-architecture.md 11절
    /// "시작 순서"). `Engine`을 조립한 뒤로는 어느 단계가 실패해도 `Engine`의 drop(`stop`)이 그때까지 시작한 것을 정리한다.
    ///
    /// `clock_epoch`: 엔진 시계(`now_us`, 메트로놈 `startUs`·Pong 시계의 기준) 원점. `None`이면 이 엔진을 시작한 때다.
    /// `EngineManager`는 프로세스에 하나인 원점을 넘긴다 — 다시 시작한 엔진의 시계가 앞 엔진에 이어진다(설계 1.4절 "엔진 재시작").
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn start_cancellable(
        cfg: EngineConfig,
        backend: Arc<dyn AudioBackend>,
        controls: Arc<MixControls>,
        backing: Arc<backing::Backing>,
        network: Option<(String, NetOptions)>,
        cancel: Option<Arc<AtomicBool>>,
        clock_epoch: Option<Instant>,
    ) -> Result<Engine, String> {
        let cancelled = || cancel.as_ref().is_some_and(|c| c.load(Ordering::SeqCst));
        cfg.validate().map_err(|e| Code::EngineConfigInvalid.err(e))?;
        // 워커·수신 스레드 코어 배치 정책(P1-21): 설정(없으면 기본 — HighQoS 켬, P 코어 끔) + 환경변수 `BAND_THREAD_POLICY`.
        // 스레드를 만들기 전에 정한다. 조건부 고정이면 워커·수신 스레드가 함께 보는 공유 상태가 이 안에 하나 있다.
        let thread_policy = PolicyRequest::for_config(cfg.thread_policy);
        // 시작이 중간에 실패하면 drop으로 놓인다(Engine으로 옮긴 뒤에는 stop이 놓는다).
        let timer = prio::TimerResolution::acquire();
        let counters = Arc::new(AudioCounters::default());

        // ① 링·큐를 모두 미리 할당하고, 끝을 쥘 쪽(콜백·워커·음원 스레드·제어)으로 나눈다.
        let startup::RtPorts { callback, worker, feeder, control } = startup::RtPorts::build(&cfg, &counters, &controls, &backing);

        // ② 오디오 스레드에서 장치를 연다(레이트가 지원 범위 밖이면 여기서 거절).
        let audio = startup::open_audio(backend, &cfg, callback, counters.clone())?;
        let info = audio.info;

        let now = Instant::now();
        let mut engine = Engine {
            info,
            worker_stats: Arc::new(WorkerStats { thread_policy: PolicySlot::requested(&thread_policy), ..Default::default() }),
            threads: Threads::new(audio),
            net: None,
            ended_conn: Vec::new(),
            tap_ring: Arc::new(Mutex::new(TapSlot { cons: control.tap, owner: 0 })),
            #[cfg(any(test, feature = "test-support"))]
            tap_spawn_fault: AtomicBool::new(false),
            source_bank: control.bank,
            measure: MeasureCtl { shared: control.measure_sh, ends: Arc::new(Mutex::new(Some(control.measure_ends))), echo: Arc::new(control.echo) },
            timer: Some(timer),
            metronome: control.metronome,
            epoch: clock_epoch.unwrap_or(now),
            cpu: Mutex::new(cpuprof::CpuSampler::new(now, crate::sys::cpu::tsc_now())),
            recorder: Arc::new(Mutex::new(record::Recorder::new(control.record, info.out_rate))),
            peers: PeerRegistry::new(&cfg, control.media),
            backing_cpu: Mutex::new(cpuprof::ThreadCpu::new(now, crate::sys::cpu::tsc_now())),
            backing,
            counters,
            controls,
            cfg,
        };
        // 음원 스레드(P2-38): 곡이 없으면 잔다.
        engine.threads.backing = engine.backing.attach(feeder.prod, engine.counters.clone(), feeder.map, info.out_rate);
        // 48kHz 클릭 파형을 장치 레이트로 읽는 보폭
        engine.metronome.click.step.store(INTERNAL_RATE as f32 / info.out_rate.max(1) as f32);
        if cancelled() {
            return Err(Code::EngineStartCancelled.err("엔진 시작이 취소되었습니다").into());
        }

        // ③ 네트워크(있을 때만): 소켓·STUN·net 스레드.
        if let Some((peer_id, opts)) = network {
            engine.net = Some(startup::start_network(peer_id, opts, &engine.cfg, cancel.as_ref(), &thread_policy, &engine.counters, &info, clock_epoch)?);
        }
        if cancelled() {
            return Err(Code::EngineStartCancelled.err("엔진 시작이 취소되었습니다").into());
        }

        // ④ 워커. 엔진 시계는 net이 있으면 net epoch이다(지터 도착 시각·Ping과 같은 기준).
        if let Some(n) = &engine.net {
            engine.epoch = n.shared().epoch();
        }
        engine.threads.worker = Some(startup::spawn_worker(engine.worker_params(worker))?);
        log::info!("엔진 시작: {:?}", engine.info);
        Ok(engine)
    }

    /// 워커에 넘길 것: 워커 쪽 끝(`ports`)과, 이 엔진이 워커와 나눠 쓰는 값들.
    fn worker_params(&self, ports: WorkerPorts) -> WorkerParams {
        WorkerParams {
            cfg: self.cfg.clone(),
            info: self.info,
            ports,
            counters: self.counters.clone(),
            controls: self.controls.clone(),
            net: self.net.as_ref().map(|n| n.shared().clone()),
            stop: self.threads.worker_stop.clone(),
            stats: self.worker_stats.clone(),
            epoch: self.epoch,
            rec_marks: self.recorder.lock().marks(),
            media_settings: self.peers.settings.clone(),
        }
    }

    pub fn descriptor(&self) -> Option<&LocalDescriptor> {
        self.net.as_ref().map(|n| &n.descriptor)
    }

    pub fn local_port(&self) -> Option<u16> {
        self.net.as_ref().map(|n| n.local_port())
    }

    pub fn config(&self) -> &EngineConfig {
        &self.cfg
    }

    /// 음원 함께 재생(P2-38)의 저장소·제어. `EngineManager`가 든 것과 같다(`Engine::start`로 바로 만든 엔진은 자기 것을 갖는다).
    pub fn backing(&self) -> &Arc<backing::Backing> {
        &self.backing
    }

    pub(crate) fn has_network(&self) -> bool {
        self.net.is_some()
    }

    /// 피어 추가(같은 peerId면 교체). 미디어 상태(지터 버퍼 할당)는 여기, 커맨드 스레드에서 만든다(설계 1.4절).
    pub fn add_peer(&self, peer_id: String, desc: &LocalDescriptor) -> Result<(), String> {
        self.add_peer_with_pa(peer_id, desc, None, None)
    }

    /// `add_peer` + 입장 → 이 호출까지(ms, 클라이언트가 아는 값 — 설계 4절 `engine_add_peer`의 `entryLeadMs`). 진단 타임라인에만
    /// 남아 결과표가 GOAL 3-3 "입장 후 첫 소리"를 `entryLeadMs + firstAudioMs`로 가른다. 엔진 동작에는 쓰지 않는다.
    ///
    /// `pa`: 이 피어의 관객 PA 처음 값 `(gain, muted, pan)`(P2-30). 방송 담당 앱은 피어를 붙일 때 그 연주자의 PA 값을
    /// 같이 넘긴다 — 피어가 워커에 보이기 전에 적용되므로 PA에서 음소거한 연주자가 기본값(0 dB)으로 관객에게 새는 순간이 없다
    /// (붙인 뒤 `set_pa_gain`으로 넣으면 그 사이가 빈다). 없으면(None) 같은 id의 옛 항목 값을 잇고, 그것도 없으면 기본값.
    pub fn add_peer_with_pa(&self, peer_id: String, desc: &LocalDescriptor, entry_lead_ms: Option<f32>, pa: Option<(f32, bool, f32)>) -> Result<(), String> {
        let net = self.started_net()?;
        self.peers.port.reclaim();
        let key = PeerKey::from_raw(self.peers.next_key.fetch_add(1, Ordering::Relaxed));
        let settings = self.peers.settings.current();
        // 시각은 엔진 epoch(= net epoch) µs: 워커의 첫 재생 시각(`FeedTiming.wall_us`)과 같은 기준이다(P1-20).
        // 같은 `Instant`를 net의 `ConnState.started`로도 넘겨 connectMs·firstAudioMs의 기준을 한 시각으로 맞춘다
        // (`reserve_cmd` 대기가 끼어도 어긋나지 않게, #120 L-3).
        let added = Instant::now();
        let added_us = added.saturating_duration_since(self.epoch).as_micros() as u64;
        // 공급 리샘플러(엔진 ⑧ 후속)는 이 엔진의 장치 출력 레이트로 만든다: `info.out_rate`는 엔진 수명 동안 고정이고 워커도
        // 같은 값을 쓴다(장치·레이트를 바꾸면 엔진을 다시 시작하고 피어도 다시 추가된다). 만들 수 없으면 net에 넣기 전에 에러.
        // 워커 쪽 상태(지터 버퍼 ≈ 1.19MB + 디코더, 수신 큐 ≈ 149KiB, 공급 리샘플러)는 여기, 락 밖에서 할당한다. 워커는 추가·제거·재시작 어디서도 할당·해제하지 않는다(재시작은 제자리 초기화, 디코더는 여기서 미리 만든 Opus 모노·스테레오 풀과 주고받는다 — 코덱이 바뀌어도 새로 만들지 않음, ③c `tests/rt_alloc.rs`; 해제는 반환 큐를 거쳐 제어 평면에서).
        let (tx, rx) = media_link(key);
        // 실패는 공급 리샘플러·디코더 생성(출력 레이트는 시작 때 검증됨) — 내부 오류로 코드를 붙인다.
        let (media, worker_side) = PeerMedia::new(key, peer_id.clone(), desc.ssrc, added_us, settings, rx, self.info.out_rate, self.cfg.resample_quality())
            .map_err(|e| Code::EngineInternal.err(format!("피어 미디어 준비 실패: {e}")))?;
        media.set_entry_lead_ms(entry_lead_ms);
        // 등록부 락 안에서 믹스 설정 복사 → net 교체 → 등록부 교체: 겹친 set_peer_gain은 옛 것에 쓰여 복사로 넘어가거나
        // 새 것에 쓰인다(설계 7.3절). 복사는 net에 넣기 전에 해서 워커가 새 항목을 기본 게인으로 보는 순간이 없다.
        let mut reg = self.peers.list.lock();
        if let Some(old) = reg.iter().find(|m| m.peer_id == peer_id) {
            media.inherit_mix(old);
        }
        // 넘겨받은 PA 처음 값이 이어받은 값보다 앞선다(앱이 지금 아는 값). 이것도 net에 넣기 전이다.
        if let Some((gain, muted, pan)) = pa {
            media.mix.set_pa(gain, muted, pan);
        }
        // 명령 두 칸(추가 + 교체면 옛 것 제거)을 net에 넣기 전에 확보한다: 넣은 뒤 실패해 되돌릴 일이 없게(설계 4절).
        // 확보 못 하면 워커가 멈춘 것이다(용량 16, 워커가 반복마다 비운다). 기다리는 동안(최대 100ms) 명령 락은 놓지만
        // 등록부 락은 쥐고 있어 그동안 `stats`·`peer_jitter_stats`·게인 변경도 기다린다 — 제어 평면만 막히고 워커·RT는 무관하다.
        let mut cmd = self.peers.port.reserve_cmd(2)?;
        // net 검증이 실패하면 `worker_side`는 여기(커맨드 스레드)에서 해제된다 — 워커는 모른다.
        let replaced = net.add_peer_at(peer_id, desc, tx, added)?;
        // 순서: 새 것 추가 → 옛 것 제거(설계 1.4절). 생산자가 이 락 하나로 직렬화되고 큐가 FIFO라 뒤바뀌지 않는다.
        // net에 넣은 뒤 `Add`가 워커에 닿기 전에 온 패킷은 새 수신 큐에서 기다린다(도착 시각 보존).
        let _ = cmd.try_push(MediaCmd::Add(worker_side));
        if let Some(old_key) = replaced {
            let _ = cmd.try_push(MediaCmd::Remove(old_key));
            reg.retain(|m| m.key != old_key);
        }
        reg.push(media);
        Ok(())
    }

    /// 네트워크와 함께 시작한 엔진의 `Net`. 측정 전용(네트워크 없이) 시작한 엔진이면 `engine-no-network`.
    fn started_net(&self) -> Result<&Net, String> {
        self.net.as_ref().ok_or_else(|| Code::EngineNoNetwork.err("네트워크 없이 시작된 엔진입니다").into())
    }

    /// 릴레이 설정/토큰 갱신/해제(설계 4절 `engine_set_relay`, relay-design.md).
    pub fn set_relay(&self, relay: Option<crate::net::RelaySetting<'_>>) -> Result<(), String> {
        self.started_net()?.set_relay(relay)
    }

    /// 지금 릴레이가 `host`(host:port 문자열)로 설정돼 있으면 그때 해석한 주소(DNS를 다시 풀지 않는다, M3).
    pub fn relay_addr_for_host(&self, host: &str) -> Option<std::net::SocketAddr> {
        self.net.as_ref().and_then(|n| n.relay_addr_for_host(host))
    }

    pub fn remove_peer(&self, peer_id: &str) -> Result<(), String> {
        let net = self.started_net()?;
        self.peers.port.reclaim();
        let mut reg = self.peers.list.lock();
        let mut cmd = self.peers.port.reserve_cmd(1)?;
        if let Some(key) = net.remove_peer(peer_id) {
            let _ = cmd.try_push(MediaCmd::Remove(key));
            reg.retain(|m| m.key != key);
        }
        Ok(())
    }

    pub fn set_peer_gain(&self, peer_id: &str, gain: f32, muted: bool, pan: Option<f32>) -> Result<(), String> {
        self.started_net()?;
        let reg = self.peers.list.lock();
        let m = reg.iter().find(|m| m.peer_id == peer_id).ok_or_else(unknown_peer)?;
        m.mix.gain.store(clamp_gain(gain));
        m.mix.muted.store(muted, Ordering::Relaxed);
        m.mix.pan.store(band_dsp::mixer::clamp_pan(pan.unwrap_or(0.0)));
        Ok(())
    }

    /// 관객 PA(관람 방송 전용 믹스, P2-30)에서 피어 하나의 음량·음소거·좌우(설계 4절 `engine_set_pa_gain`). 개인 믹서
    /// (`set_peer_gain`)와 따로 둔 값이라 내 귀(장치 출력)와 녹음 믹스 트랙은 바뀌지 않는다. 내 입력의 PA 값은 엔진과 무관하게
    /// `MixControls`에 있다(`EngineManager::set_pa_gain`).
    pub fn set_pa_gain(&self, peer_id: &str, gain: f32, muted: bool, pan: Option<f32>) -> Result<(), String> {
        self.started_net()?;
        let reg = self.peers.list.lock();
        let m = reg.iter().find(|m| m.peer_id == peer_id).ok_or_else(unknown_peer)?;
        m.mix.set_pa(gain, muted, pan.unwrap_or(0.0));
        Ok(())
    }

    /// 지금 붙어 있는 모든 피어의 관객 PA 값을 기본값(0 dB·가운데·음소거 해제)으로(설계 4절 `engine_reset_pa`의 피어 몫).
    pub fn reset_peer_pa(&self) {
        for m in self.peers.list.lock().iter() {
            m.mix.set_pa(1.0, false, 0.0);
        }
    }

    /// 지터 버퍼 '저지연(0) ↔ 안정(1)' 프로필을 실행 중에 바꾼다(모든 피어 + 이후 추가될 피어, P1-5).
    pub fn set_jitter_profile(&self, profile: f32) -> Result<(), String> {
        if !profile.is_finite() || !(0.0..=1.0).contains(&profile) {
            return Err(Code::EngineJitterInvalid.err(format!("jitterProfile은 0..1 범위여야 합니다: {profile}")).into());
        }
        self.started_net()?;
        // 지금 있는 피어 모두와 이후 추가될 피어(P1-5): 워커가 반복마다 이 값을 피어별 마지막 적용값과 비교해 적용한다
        // (③-a2). 추가와 겹쳐도 다음 반복에 맞춰진다.
        self.peers.settings.set_profile(profile);
        Ok(())
    }

    pub fn controls(&self) -> &Arc<MixControls> {
        &self.controls
    }

    /// 엔진 시계(µs). 메트로놈 `startUs`와 Pong 시계 표본의 기준.
    pub fn now_us(&self) -> f64 {
        self.epoch.elapsed().as_micros() as f64
    }

    /// 공유 메트로놈 계획 적용(설계 4절 `engine_set_metronome`). 적용된 계획을 돌려준다.
    pub fn set_metronome(&self, c: metronome::MetronomeConfig) -> Result<metronome::MetronomePlan, String> {
        if c.ref_peer_id.as_deref().is_some_and(|s| !s.is_empty()) && self.net.is_none() {
            return Err(Code::EngineNoNetwork.err("네트워크 없이 시작된 엔진은 다른 피어를 따를 수 없습니다").into());
        }
        let plan = metronome::MetronomePlan::from_config(c, self.now_us()).map_err(|why| Code::EngineMetronomeInvalid.err(why))?;
        self.metronome.set_plan(plan.clone());
        Ok(plan)
    }

    /// 음원 계획 적용(설계 4절 `engine_set_backing_transport`). `startUs`를 비우면 이 엔진의 시계로 지금 + 1초.
    pub fn set_backing_transport(&self, track_id: &str, t: &backing::types::BackingTransport) -> Result<backing::types::BackingPlan, String> {
        self.backing.set_transport(track_id, t, self.now_us())
    }

    /// 음원 조작 값 계산(설계 4절 `engine_plan_backing_transport`). 아무것도 바꾸지 않는다.
    pub fn plan_backing_transport(&self, track_id: &str, action: backing::types::BackingAction, pos_frames: Option<u64>) -> Result<backing::types::BackingControl, String> {
        self.backing.plan_transport(track_id, action, pos_frames, self.now_us())
    }

    /// 루프백 보정값(`offsetMs`)으로 메트로놈 클릭의 숨은 출력 지연을 보정한다(PR #34 M2(a)). None이면 해제.
    /// 드라이버가 출력 지연을 보고하는 장치에서는 드라이버 값이 우선이다(`MetronomeStats.outputLatencySource`).
    pub fn set_loopback_offset(&self, offset_ms: Option<f64>) -> Result<(), String> {
        self.metronome.set_loopback_offset(offset_ms).map_err(|why| Code::EngineMetronomeInvalid.err(why).into())
    }

    /// 숨은 지연 보정값이 유효한 장치 구성 키(설계 1.4절). 숨은 지연(실측 − 콜백 크기)에 영향을 주는 값을 모두 넣는다:
    /// 드라이버·실제 백엔드(자체 WASAPI/cpal 폴백)·실제로 연 장치(기본 장치면 그때 고른 장치)·버퍼 크기·in/out 레이트.
    /// 버퍼를 바꾸면 엔드포인트 버퍼·드라이버 여유가 달라질 수 있어 다시 재야 한다(PR #57 M1).
    /// 버퍼는 백엔드가 알려 준 열린 크기(`StreamInfo.buffer_frames`)다: 대개 요청값과 같지만, ASIO 드라이버가 한 크기만 받으면
    /// (제어판에서 버퍼를 바꾼 Focusrite) 그 크기라 옛 버퍼에서 잰 값이 리셋 재시작 뒤 다시 들어가지 않는다(#261 재리뷰 L1).
    pub(crate) fn device_key(&self) -> String {
        let (c, i) = (&self.cfg, &self.info);
        format!(
            "{:?}|{:?}|{:?}|{:?}|{:016x}|{:016x}|{}|{}|{}",
            c.input_driver,
            c.output_driver,
            i.in_backend,
            i.out_backend,
            i.in_device_tag,
            i.out_device_tag,
            i.buffer_frames,
            i.in_rate,
            i.out_rate
        )
    }

    /// 녹음 시작(P2-4): `dir` 아래 세션 폴더에 트랙별 WAV를 쓴다.
    pub fn record_start(&self, opts: record::RecordOptions, dir: &std::path::Path) -> Result<record::RecordStats, String> {
        let net = self.net.as_ref().map(|n| n.shared().clone());
        let resolve: record::PeerResolver = Box::new(move |ssrc| net.as_ref().and_then(|n| n.peer_id_for_ssrc(ssrc)));
        let mut rec = self.recorder.lock();
        if rec.is_recording() {
            // 진행 중인 녹음의 정렬을 건드리지 않게 먼저 거절한다(`start_aligned`도 같은 에러를 낸다)
            return rec.start(opts, dir, resolve, crate::sys::time::unix_ms());
        }
        // 카운트인 정렬(P2-29 후속, 설계 1.5절): 지금 계획의 그 박이 맞으면 워커가 박의 클릭 프레임을 적게 걸고, 쓰기 스레드가 그때까지
        // (박까지 남은 시간 + 여유, 상한 2초) 기다린다. 계획이 다르면 정렬 없이 시작한다(`alignedBeat` = null).
        let align = opts.align.and_then(|a| {
            let left_us = match self.metronome.arm_record_align(a.start_us, a.beat, self.now_us()) {
                Ok(v) => v,
                Err(why) => {
                    log::warn!("녹음 카운트인 정렬 안 함(박 {}): {why} — 정렬 없이 녹음", a.beat);
                    return None;
                }
            };
            let wait = Duration::from_micros(left_us as u64) + record::ALIGN_SLACK;
            let want = self.metronome.click.align_want.load(Ordering::Acquire);
            Some(record::WriterAlign { click: self.metronome.click.clone(), want, beat: a.beat, deadline: Instant::now() + wait.min(record::ALIGN_MAX_WAIT) })
        });
        rec.start_aligned(opts, dir, resolve, crate::sys::time::unix_ms(), align)
    }

    /// 녹음 중 피어 트랙 이름 추가(늦게 들어온 연주자, 1.5절).
    pub fn record_set_track_names(&self, names: std::collections::HashMap<String, String>) -> Result<(), String> {
        self.recorder.lock().set_track_names(names)
    }

    /// 녹음 제어 핸들. 정지(콜백 반환 대기 + 파일 마무리, 최대 수 초)는 엔진 락 밖에서 이것으로 한다.
    pub fn recorder(&self) -> Arc<Mutex<record::Recorder>> {
        self.recorder.clone()
    }

    /// 하드웨어 루프백 측정 작업(설계 4절 `engine_measure_loopback`). 엔진 락 밖에서 `run`한다.
    pub fn loopback_job(&self) -> LoopbackJob {
        let s = self.stats();
        LoopbackJob {
            sh: self.measure.shared.clone(),
            ends: self.measure.ends.clone(),
            counters: self.counters.clone(),
            info: self.info,
            est_latency_ms: s.est_latency_ms,
            backend: s.backend,
        }
    }

    /// 에코 피어 측정 작업(측정하는 쪽, 설계 4절 `engine_measure_echo_peer`). 엔진 락 밖에서 `run`한다.
    pub fn echo_job(&self, peer_id: &str) -> Result<EchoJob, String> {
        let net = self.started_net()?.shared().clone();
        let media = self.peers.list.lock().iter().find(|m| m.peer_id == peer_id).cloned().ok_or_else(unknown_peer)?;
        let (in_ms, out_ms) = self.buffer_ms();
        Ok(EchoJob {
            port: self.measure.echo.clone(),
            stream: measure::EchoStream { codec: self.cfg.codec, channels: self.cfg.channels as usize, opus_bitrate: self.cfg.opus_bitrate(), frame_samples: self.cfg.frame_samples() },
            net,
            peer_id: peer_id.to_string(),
            peer_ssrc: media.ssrc,
            media,
            frame_ms: self.cfg.frame_samples() as f32 * 1000.0 / INTERNAL_RATE as f32,
            local_latency_ms: self.stats().est_latency_ms,
            input_buffer_ms: in_ms,
            output_buffer_ms: out_ms,
        })
    }

    /// 에코하는 쪽: 피어의 에코 요청에 동의/해제(설계 4절 `engine_set_echo_mode`).
    pub fn set_echo_mode(&self, peer_id: &str, enabled: bool) -> Result<(), String> {
        self.started_net()?.shared().set_echo_mode(peer_id, enabled)
    }

    /// 열린 스트림 정보(백엔드, 레이트, 장치 주기).
    pub fn stream_info(&self) -> StreamInfo {
        self.info
    }

    /// 피어와의 키 확인용 안전 번호(SAS). 양쪽이 같은 값을 보면 시그널링 서버가 키를 바꿔치기하지 않은 것이다.
    pub fn safety_code(&self, peer_id: &str) -> Result<String, String> {
        let net = self.started_net()?;
        net.safety_code(peer_id)
    }

    /// 믹스 구독. 20ms마다 콜백 호출. 기존 구독은 교체된다.
    /// 출력 콜백은 장치 레이트로 탭 링을 채운다. 탭 스레드가 48kHz로 리샘플(장치가 48k면 그대로)해
    /// 20ms 청크로 보낸다. 번호는 엔진이 매겨 돌려준다(`AUTO_MIX_SUB`).
    pub fn subscribe_mix(&mut self, cb: MixCallback) -> Result<MixSubId, String> {
        self.subscribe_mix_with_levels(cb, None)
    }

    /// `subscribe_mix` + 연주자별 레벨 묶음(`subscribe_mix_as` 참고). 번호는 엔진이 매겨 돌려준다.
    pub fn subscribe_mix_with_levels(&mut self, cb: MixCallback, levels: Option<levels::LevelsCallback>) -> Result<MixSubId, String> {
        let id = AUTO_MIX_SUB.fetch_add(1, Ordering::Relaxed);
        self.subscribe_mix_as(id, cb, levels).map(|()| id)
    }

    /// 부르는 쪽이 정한 번호 `id`(0이 아닌 값)로 믹스를 구독한다(설계 4절 `engine_subscribe_mix`). 기존 구독은 교체된다.
    /// `levels`(P2-32, `onLevels`)가 있으면 믹스 청크 5개(100 ms)마다 슬롯별 관객 PA 뒤 레벨을 한 묶음으로 낸다(`levels.rs`).
    /// 수명은 믹스 구독과 같다 — `unsubscribe_mix` · 엔진 정지에서 같이 끝나고, 다시 구독하면 `seq`가 0부터다. 없으면 레벨은
    /// 계산하지 않는다. 그 번호는 `unsubscribe_mix_if`와 `EngineStats.mixTap.subscriptionId`에 쓰인다.
    /// 앞의 구독의 탭 스레드가 끝나기를 상한까지 기다린다(`swap_mix_as` + `TapEnding::wait`). 실패하면 앞의 구독이 그대로 남는다.
    pub fn subscribe_mix_as(&mut self, id: MixSubId, cb: MixCallback, levels: Option<levels::LevelsCallback>) -> Result<(), String> {
        if let Some(old) = self.swap_mix_as(id, cb, levels)? {
            old.wait();
        }
        Ok(())
    }

    /// `subscribe_mix_as`에서 기다리기를 뺀 것: 새 구독이 **선 뒤에야** 앞의 구독을 끝내고 그 탭 스레드를 돌려준다(없었으면
    /// `None`). 기다리기(`TapEnding::wait`)는 부르는 쪽이 엔진 락 밖에서 한다. **실패하면(번호 0 · 리샘플러 · 스레드 생성) 앞의
    /// 구독은 건드리지 않은 그대로다** — 링의 주인도 번호도 바뀌지 않고 청크가 이어진다.
    pub fn swap_mix_as(&mut self, id: MixSubId, mut cb: MixCallback, levels: Option<levels::LevelsCallback>) -> Result<Option<TapEnding>, String> {
        if id == 0 {
            return Err(Code::EngineMixUnavailable.err("믹스 구독 번호는 0일 수 없습니다").into());
        }
        // 믹스 탭(관람 송출·녹음 쪽)은 지연보다 음질이라 설정과 상관없이 sinc(P2-17e). 장치가 48k면 통과.
        let mut rs = StreamResampler::new(self.info.out_rate, INTERNAL_RATE, 2, ResampleQuality::HighQuality)?;
        // 레벨 묶음에 필요한 것(탭 스레드로 넘긴다): 슬롯 공유 상태, PA 전체 음량, 콜백 시작·끝 횟수, ssrc → 피어 ID(녹음 트랙 이름과 같은 표).
        let level_parts = levels.map(|mut cb| {
            // 약한 참조로 넘긴다: 떼인 탭 스레드가 네트워크 상태(UDP 소켓 · 세션 키 · 피어 표)를 붙들지 않는다 — 엔진이 정지하면
            // 보내기에 붙잡힌 스레드가 남아 있어도 소켓이 닫힌다(고정 UDP 포트로 바로 다시 시작할 수 있다).
            let net = self.net.as_ref().map(|n| Arc::downgrade(n.shared()));
            let resolve: levels::PeerLookup = Box::new(move |ssrc| net.as_ref().and_then(|n| n.upgrade()).and_then(|n| n.peer_id_for_ssrc(ssrc)));
            // 레벨 묶음 보내기도 믹스 청크처럼 걸린 시간을 잰다(`TapCounters::note_send`).
            let counters = self.counters.clone();
            let timed: levels::LevelsCallback = Box::new(move |l| {
                let t0 = Instant::now();
                cb(l);
                counters.tap.note_send(t0.elapsed().as_micros() as u64);
            });
            (self.source_bank.clone(), self.controls.clone(), self.counters.clone(), resolve, timed)
        });
        let counters = self.counters.clone();
        let ring = self.tap_ring.clone();
        let gen = TAP_GEN.fetch_add(1, Ordering::Relaxed);
        let life = Arc::new(TapLife { state: std::sync::atomic::AtomicU8::new(TAP_RUNNING), counters: self.counters.clone() });
        let alive = TapAlive(life.clone());
        // 스레드를 **링 락을 쥔 채** 띄운다: 새 스레드는 첫걸음(`TapReader::begin`)에서 이 락을 기다리므로 주인이 정해진 뒤에야
        // 링을 본다. 띄우지 못하면 주인을 바꾸지 않고 돌아간다(앞의 구독은 그동안 링 읽기가 스레드 생성 한 번만큼 늦을 뿐이다).
        // 제어 평면 락이다 — RT 콜백은 이 락을 모른다.
        let mut slot = self.tap_ring.lock();
        #[cfg(any(test, feature = "test-support"))]
        let fault = self.tap_spawn_fault.swap(false, Ordering::Relaxed).then(|| std::io::Error::other("시험: 스레드 생성 실패"));
        #[cfg(not(any(test, feature = "test-support")))]
        let fault: Option<std::io::Error> = None;
        let body = move || {
            let _alive = alive;
            // 링을 넘겨받는다: 구독 전 쌓인(가득 찬) 오래된 믹스는 버리고, 이제부터 링이 가득 차 버린 것은 잃은 것이다(출력 콜백이
            // 세기 시작한다). 스레드가 어떻게 끝나든(콜백 panic 포함) 놓는다.
            let Some(reader) = TapReader::begin(ring, counters.clone(), gen) else { return };
            // 레벨 창의 기준도 같은 자리에서 잡는다: 구독 전 구간은 첫 창에 들지 않는다.
            let mut level_tap = level_parts.map(|(bank, controls, counters, resolve, cb)| levels::LevelTap::new(bank, controls, counters, resolve, cb));
            let mut tmp = vec![0f32; 8192];
            let mut chunk = vec![0f32; MIX_CHUNK_FRAMES * 2];
            let mut prio = crate::sys::prio::AboveAppsPrio::default();
            loop {
                // 보통 앱보다 위로(높이가 바뀔 때만 OS를 부른다): 보통 우선순위로는 다른 프로그램이 코어를 쓰는 동안 이 잠 5 ms가
                // 0.1~0.2초 뒤에 돌아와(실측 105~182 ms) 레벨 묶음·믹스 청크가 그만큼 몰려 나간다(`sys::prio::tune_tap_thread`)
                if crate::sys::prio::tune_tap_thread(&mut prio) == Some(false) {
                    log::warn!("믹스 탭 스레드: 우선순위를 바꾸지 못했습니다(그 전 높이로 돕니다)");
                }
                // 구독이 끝났으면(해제 · 교체 · 엔진 정지가 링을 놓았다) 링을 읽지 않고 끝난다
                if !reader.drain(&mut tmp, |samples| rs.push(samples)) {
                    return;
                }
                let mut sent = 0;
                while rs.available() >= MIX_CHUNK_FRAMES {
                    // 끝난 구독으로는 더 보내지 않는다: 보내기에 붙잡혀 있다가 풀린 스레드는 그 하나로 끝난다(밀린 청크가 있어도).
                    if !reader.owns() {
                        return;
                    }
                    let n = rs.pop(&mut chunk) * 2;
                    let mut bytes = Vec::with_capacity(n * 4);
                    for s in &chunk[..n] {
                        bytes.extend_from_slice(&s.to_le_bytes());
                    }
                    // 보내기 하나가 스레드를 붙잡은 시간(P3-22b): 받는 쪽(Tauri 채널)이 밀리면 그동안 링을 읽지 못한다.
                    let t0 = Instant::now();
                    cb(bytes);
                    counters.tap.note_send(t0.elapsed().as_micros() as u64);
                    sent += 1;
                }
                if !reader.owns() {
                    return;
                }
                if let Some(l) = level_tap.as_mut() {
                    l.chunks(sent);
                }
                std::thread::sleep(Duration::from_millis(5));
            }
        };
        let spawned = match fault {
            Some(fault) => Err(fault),
            None => std::thread::Builder::new().name("band-mix-tap".into()).spawn(body),
        };
        let handle = spawned.map_err(|e| Code::EngineThreadFailed.err(format!("믹스 탭 스레드 생성 실패: {e}")))?;
        // 이제 이 구독이 링의 주인이다(스레드가 링을 넘겨받기 전부터 — 구독의 답이 간 뒤의 통계는 늘 이 번호를 보인다). 앞의
        // 구독은 이 순간 끝났다: 그 스레드는 링을 더 읽지도 더 보내지도 않는다. 넘침 세기는 새 스레드가 링을 비운 뒤에 다시 켠다.
        slot.owner = gen;
        self.counters.tap.subscription.store(id, Ordering::Relaxed);
        self.counters.tap.set_active(false);
        drop(slot);
        Ok(self.threads.tap.replace(TapThread { id, gen, life, handle }).map(TapEnding))
    }

    /// 지금 구독을 끝내고(어느 구독이든) 그 탭 스레드를 돌려준다. 돌아온 순간 구독은 끝난 것이다: 링을 놓았고(`subscribed` false ·
    /// `subscriptionId` 0) 넘침을 세지 않으며, 그 스레드는 링을 더 읽지도 더 보내지도 않는다. 스레드가 끝나기를 기다리는 일은
    /// `TapEnding::wait`가 하고, 엔진 락 밖에서 불러도 된다. 구독이 없으면 `None`.
    pub(crate) fn end_mix(&mut self) -> Option<TapEnding> {
        let t = self.threads.tap.take()?;
        TapReader::release(&self.tap_ring, &self.counters, t.gen);
        Some(TapEnding(t))
    }

    /// 지금 구독의 번호가 `id`일 때만 끝낸다(설계 4절 `engine_unsubscribe_mix`). 아니면(이미 끝났거나 다른 구독으로 바뀌었다)
    /// 아무것도 하지 않고 `None` — 늦게 닿은 해제가 새 구독을 끊지 않는다.
    pub fn end_mix_if(&mut self, id: MixSubId) -> Option<TapEnding> {
        if self.threads.tap.as_ref().is_none_or(|t| t.id != id) {
            return None;
        }
        self.end_mix()
    }

    /// 지금 구독을 끝내고(엔진 정지 · 해제 · 시험) 탭 스레드가 끝나기를 상한까지 기다린다(`end_mix` + `TapEnding::wait`).
    pub fn unsubscribe_mix(&mut self) {
        if let Some(t) = self.end_mix() {
            t.wait();
        }
    }

    /// `end_mix_if` + 기다리기. 끝냈으면 true.
    pub fn unsubscribe_mix_if(&mut self, id: MixSubId) -> bool {
        self.end_mix_if(id).map(TapEnding::wait).is_some()
    }

    /// 모든 스레드를 멈추고 join한다. 여러 번 불러도 안전하다.
    pub fn stop(&mut self) {
        // 녹음은 출력 콜백이 도는 동안 닫는다(콜백이 녹음 끝점을 돌려줘야 남은 것을 다 쓴다)
        // 마무리(콜백 반환 대기 최대 1초 + 파일 sync)는 recorder 락 밖에서 한다 — 그동안 `stats()`가 막히지 않게(PR #47 L2).
        let (job, wait) = {
            let mut r = self.recorder.lock();
            (r.is_recording().then(|| r.begin_stop()), r.waiter())
        };
        if let Some(job) = job {
            if let Err(e) = job.and_then(|j| j.finish()) {
                log::warn!("엔진 정지 중 녹음 정지 실패: {e}");
            }
            self.recorder.lock().reclaim();
        }
        // `engine_record_stop`이 다른 스레드에서 마무리 중이면 끝날 때까지 기다린다(앱 종료 경합, PR #47 L4).
        if !wait(Duration::from_secs(10)) {
            log::warn!("엔진 정지: 녹음 마무리를 기다리다 시간 초과");
        }
        self.unsubscribe_mix();
        // 음원 스레드(P2-38): 멈추고, 재생 중이었으면 그 위치에서 일시정지로 남긴다(곡은 `Backing`에 남는다).
        if let Some(mut f) = self.threads.backing.take() {
            f.stop();
            self.backing.detach();
        }
        self.threads.worker_stop.store(true, Ordering::SeqCst);
        if let Some(w) = self.threads.worker.take() {
            if w.join().is_err() {
                log::error!("워커 스레드 패닉");
            }
        }
        if let Some(mut n) = self.net.take() {
            n.stop();
            // 제어 스레드가 끝나며 남긴 `aborted`까지 들고 있는다(관리자가 진단에 넘긴다, P1-18).
            self.ended_conn = n.conn_events();
        }
        // 워커가 끝났으므로 반환 큐에 남은 것과 등록부를 여기(제어 평면)에서 해제한다. 워커는 끝나면서 표에 남은 피어를
        // 모두 반환 큐로 보냈다(`PeerSources::close`) — 지터 버퍼·공급 리샘플러 해제는 여기서 한다(엔진 ⑧ 후속).
        self.peers.port.reclaim();
        self.peers.list.lock().clear();
        self.threads.audio_stop.store(true, Ordering::SeqCst);
        if let Some(a) = self.threads.audio.take() {
            if a.join().is_err() {
                log::error!("오디오 스레드 패닉");
            }
        }
        // 모든 스레드가 끝난 뒤 타이머 해상도를 놓는다. take로 여러 번 불러도 timeEndPeriod는 한 번이다.
        drop(self.timer.take());
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.stop();
    }
}

// 시험 갈고리(`test-support`·단위 시험 전용, 제품 빌드에는 없다)를 한 곳에 모은다(#309 L1).
#[cfg(any(test, feature = "test-support"))]
impl Engine {
    /// 측정 도구 전용(P1-4f M1, `tests/cpu_profile.rs`): PCM16 설정에서 모든 피어를 손실 피드백 전환 상태로 강제해
    /// 피어마다 전용 Opus 인코더가 돌게 한다(최악 조건 CPU). 앱은 쓰지 않는다.
    pub fn force_auto_opus(&self, on: bool) -> Result<(), String> {
        self.started_net()?.shared().set_force_auto_opus(on);
        Ok(())
    }

    /// 다음 믹스 구독 한 번의 탭 스레드 생성을 실패로 만든다(`engine-thread-failed`). "실패한 구독은 앞의 구독을 건드리지
    /// 않는다"를 보는 시험용이다(엔진 `tests/loopback.rs`, 앱 `commands::tests`). 실제 `Builder::spawn`을 부르지 않고 그 자리에서
    /// 오류를 낸다 — 시험이 보는 것은 "그 자리에서 실패하면"이지 OS의 스레드 생성 실패 자체가 아니다. 그 자리에 닿아야 쓰인다:
    /// 그 앞에서 실패한 구독(번호 0 · 리샘플러) 뒤에는 켜진 채 남는다.
    pub fn fail_next_mix_tap_spawn(&self) {
        self.tap_spawn_fault.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests;
