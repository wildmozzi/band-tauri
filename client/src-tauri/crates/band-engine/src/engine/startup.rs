//! 엔진 시작 배선(#309 H2): `Engine::start_cancellable`이 순서대로 부르는 단계들.
//!
//! | 단계 | 함수 | 하는 일 | 실패하면 |
//! |---|---|---|---|
//! | ① | [`RtPorts::build`] | 링·큐·공유 상태를 모두 미리 할당하고 콜백 쪽 끝을 `InputRt`·`OutputRt`에 붙인다 | (실패 없음) |
//! | ② | [`open_audio`] | `band-audio` 스레드에서 장치를 열고 장치 레이트를 검사한다 | 스레드를 정리하고 에러 |
//! | ③ | [`start_network`] | 소켓·STUN·net 스레드(네트워크가 있을 때만) | `Engine` drop이 오디오를 정리 |
//! | ④ | [`spawn_worker`] | 워커 초기화(리샘플러·인코더) + `band-worker` 스레드 | `Engine` drop이 net·오디오를 정리 |
//!
//! ②와 ③ 사이에 `Engine`을 조립한다(`Engine::start_cancellable` 안의 구조체 리터럴) — 그 뒤 단계가 실패하면 `Engine`의 drop(`stop`)이 이미 시작한 것을
//! 정지 순서대로 정리한다. 그래서 ③·④는 뒷정리를 하지 않는다.
//!
//! **기능을 하나 더할 때**(링·큐로 콜백이나 워커와 이어지는 것): [`RtPorts::build`]에서 만들고 끝을 쥘 쪽의 묶음
//! ([`CallbackPorts`]는 `OutputRt`·`InputRt`에 붙여서, [`WorkerPorts`], [`FeederPorts`], [`ControlPorts`])에 넣는다. 시작 함수의
//! 순서는 건드리지 않는다. 그 밖에 고칠 곳은 끝을 쥐는 쪽에 따라 정해진다:
//! - 워커 쪽 끝: `Worker::new`가 [`WorkerPorts`]를 풀어 단계에 준다.
//! - 제어 쪽 끝([`ControlPorts`]): `Engine`의 필드(또는 `MeasureCtl`·`PeerRegistry` 같은 묶음)와 `start_cancellable`의 `Engine`
//!   리터럴에 한 줄.
//! - 자기 스레드가 있는 기능: 핸들을 `Threads`에 두고 `Engine::stop`의 정지 순서에 자리를 정한다(콜백·워커가 아직 그 스레드의
//!   링을 쓰는지에 따라 앞뒤가 갈린다).

use crate::error::Code;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

use ringbuf::HeapCons;

use band_dsp::config::EngineConfig;
use band_dsp::mixer::MixControls;
use band_dsp::stats::AudioCounters;

use super::backing::rt::BackingProd;
use super::backing::sync::MapCell;
use super::backing::Backing;
use super::device::{AudioBackend, StreamInfo};
use super::measure::{self, EchoPort};
use super::media_port::{media_port, MediaPort};
use super::metronome::{ClickRt, MetronomeCtl};
use super::record::{self, rt_ring::RecordPortCtl};
use super::rt::{self, InputRt, OutputRt};
use super::worker::{Worker, WorkerParams, WorkerPorts};
use crate::net::{Net, NetOptions};
use crate::sys::placement::PolicyRequest;

/// 시작 때 미리 할당한 링·큐·공유 상태 전부를, **끝을 쥐는 쪽**으로 나눈 묶음(①).
pub(super) struct RtPorts {
    pub(super) callback: CallbackPorts,
    pub(super) worker: WorkerPorts,
    pub(super) feeder: FeederPorts,
    pub(super) control: ControlPorts,
}

/// RT 콜백 쪽: 장치를 여는 `band-audio` 스레드로 넘어가 백엔드가 콜백에서 부른다. 측정·클릭·녹음·음원의 콜백 쪽 끝은 이미
/// 붙어 있다.
pub(super) struct CallbackPorts {
    pub(super) input: InputRt,
    pub(super) output: OutputRt,
}

/// `band-backing` 스레드 쪽(P2-38): 음원 링의 쓰는 끝과 워커가 내는 귀 시각 사상을 읽을 칸. 장치를 연 뒤(레이트를 알고)
/// `Backing::attach`에 넘긴다.
pub(super) struct FeederPorts {
    pub(super) prod: BackingProd,
    pub(super) map: Arc<MapCell>,
}

/// 제어 평면 쪽: `Engine`에 남는다(`Engine::start_cancellable`이 `Engine` 리터럴에 옮겨 담는다).
pub(super) struct ControlPorts {
    /// 믹스 탭 링의 소비자(구독 중에는 탭 스레드가 가진다).
    pub(super) tap: HeapCons<rt::TapSample>,
    /// 소스 슬롯 공유 상태(워커와 같은 것). 믹스 탭 스레드가 슬롯별 누적 레벨·PA 게인·주인을 읽는다(P2-32).
    pub(super) bank: Arc<rt::SourceBank>,
    /// 지연 측정(P1-1): RT 끝점 제어와 측정 스레드 쪽 링 끝점.
    pub(super) measure_sh: Arc<rt::MeasureShared>,
    pub(super) measure_ends: rt::MeasureEnds,
    /// 에코 측정 프로브 큐의 측정 스레드 쪽 끝.
    pub(super) echo: EchoPort,
    /// 공유 메트로놈 계획·상태(워커와 공유).
    pub(super) metronome: Arc<MetronomeCtl>,
    /// 녹음 핸드오프의 제어 쪽 끝(`Recorder`가 쥔다).
    pub(super) record: RecordPortCtl,
    /// 워커 미디어 명령 큐·반환 큐의 제어 쪽 끝.
    pub(super) media: MediaPort,
}

impl RtPorts {
    /// ① 링·큐를 모두 여기서 할당한다(콜백은 링 push/pop과 원자값만 쓴다). 장치를 열기 전이라 장치 레이트를 모른다 — 링 크기는
    /// 상한 레이트(`MAX_DEVICE_RATE`) 기준이다.
    pub(super) fn build(cfg: &EngineConfig, counters: &Arc<AudioCounters>, controls: &Arc<MixControls>, backing: &Backing) -> Self {
        let (in_prod, in_cons) = rt::input_ring();
        let mut input = InputRt::new(in_prod, counters.clone(), &cfg.input_channels, cfg.channels as usize);
        // 콜백 구동 믹스: 출력 콜백이 소스 링들에서 직접 꺼내 섞는다(P1-0).
        let (mut output, feed) = rt::output_path(counters.clone(), controls.clone());
        // 지연 측정 끝점
        let (measure_sh, m_in, m_out, measure_ends) = rt::measure_path();
        input.attach_measure(m_in);
        output.attach_measure(m_out);
        // 메트로놈 클릭
        let (metronome, metronome_rt) = MetronomeCtl::pair();
        output.attach_click(ClickRt::new(metronome.click.clone()));
        // 녹음 핸드오프(녹음 링 자체는 녹음 시작 때 할당해 넘긴다)
        let (rec_rt, rec_ctl) = record::record_port();
        output.attach_record(rec_rt);
        // 음원 링(P2-38): 여기서 미리 할당·들인다.
        let (backing_rt, backing_prod) = super::backing::rt::backing_ring();
        output.attach_backing(backing_rt);
        let (backing_sync, backing_map) = backing.sync_port();
        let (echo, echo_rt) = measure::echo_port();
        let (media, media_rt) = media_port();
        // 슬롯 공유 상태(`feed.bank`)는 제어 쪽에 사본을 먼저 주고 아래에서 워커로 옮긴다.
        let control = ControlPorts { tap: feed.tap, bank: feed.bank.clone(), measure_sh, measure_ends, echo, metronome, record: rec_ctl, media };
        Self {
            callback: CallbackPorts { input, output },
            worker: WorkerPorts {
                in_cons,
                prods: feed.prods,
                bank: feed.bank,
                echo: echo_rt,
                metronome: metronome_rt,
                backing: backing_sync,
                media_port: media_rt,
            },
            feeder: FeederPorts { prod: backing_prod, map: backing_map },
            control,
        }
    }
}

/// 장치를 연 `band-audio` 스레드: 스트림 가드를 정지 신호까지 소유한다(cpal::Stream은 !Send).
pub(super) struct AudioThread {
    pub(super) stop: Arc<AtomicBool>,
    pub(super) handle: JoinHandle<()>,
    pub(super) info: StreamInfo,
}

/// 장치가 이 시간 안에 열리지 않으면 시작을 포기한다.
const OPEN_TIMEOUT: Duration = Duration::from_secs(15);

/// ② 오디오 스레드를 만들어 장치를 열고, 열린 스트림 정보를 받는다. 장치 레이트가 지원 범위 밖이면 여기서 거절한다
/// (#309 M1 — 전에는 STUN까지 마친 뒤 워커를 만들 때였다). 에러로 돌아갈 때 스레드는 끝났거나(열기 실패·레이트 거절) 정지 신호를
/// 받은 채 분리돼 있다(시간 초과 — 응답 없는 장치에서 join이 막히지 않게).
pub(super) fn open_audio(backend: Arc<dyn AudioBackend>, cfg: &EngineConfig, ports: CallbackPorts, counters: Arc<AudioCounters>) -> Result<AudioThread, String> {
    let stop = Arc::new(AtomicBool::new(false));
    let (tx, rx) = mpsc::channel::<Result<StreamInfo, String>>();
    let a_stop = stop.clone();
    let a_cfg = cfg.clone();
    let CallbackPorts { input, output } = ports;
    let handle = std::thread::Builder::new()
        .name("band-audio".into())
        .spawn(move || {
            let guard = match backend.open(&a_cfg, input, output, counters) {
                Ok((info, guard)) => {
                    let _ = tx.send(Ok(info));
                    guard
                }
                Err(e) => {
                    let _ = tx.send(Err(e));
                    return;
                }
            };
            while !a_stop.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(10));
            }
            drop(guard);
        })
        .map_err(|e| Code::EngineThreadFailed.err(format!("오디오 스레드 생성 실패: {e}")))?;

    let info = match rx.recv_timeout(OPEN_TIMEOUT) {
        Ok(Ok(info)) => info,
        Ok(Err(e)) => {
            let _ = handle.join();
            return Err(Code::DeviceOpenFailed.err(e).into());
        }
        Err(_) => {
            stop.store(true, Ordering::SeqCst);
            // 장치가 응답하지 않으면 join이 막힐 수 있으므로 분리한다.
            return Err(Code::DeviceOpenFailed.err("오디오 장치 열기 시간 초과").into());
        }
    };
    if let Err(e) = info.check_rates() {
        // 장치는 이미 열렸다: 닫고(스트림 가드 drop) 돌아간다.
        stop.store(true, Ordering::SeqCst);
        let _ = handle.join();
        return Err(e);
    }
    Ok(AudioThread { stop, handle, info })
}

/// ③ 네트워크 시작(소켓·STUN·net 스레드). `cancel`은 STUN 도중 포기에 쓴다(옵션에 이미 있으면 그것을 둔다).
/// `epoch`는 엔진 시계 원점(`Engine::start_cancellable`의 `clock_epoch`).
#[allow(clippy::too_many_arguments)]
pub(super) fn start_network(
    peer_id: String,
    mut opts: NetOptions,
    cfg: &EngineConfig,
    cancel: Option<&Arc<AtomicBool>>,
    thread_policy: &PolicyRequest,
    counters: &Arc<AudioCounters>,
    info: &StreamInfo,
    epoch: Option<std::time::Instant>,
) -> Result<Net, String> {
    if let Some(p) = cfg.udp_port {
        opts.port = p;
    }
    if opts.cancel.is_none() {
        opts.cancel = cancel.cloned();
    }
    let net = Net::start_with_policy(peer_id, &opts, thread_policy, epoch)?;
    // 내 입력 단계 지연을 Ping에 싣는다(P2-8b): 상대의 입→귀 추정용. 실측 콜백 크기(아직 없으면 요청값) + 입력 리샘플러 필터 지연
    // (입력 장치가 48kHz면 0) — `EngineStats.estLatencyMs`의 입력 몫(`in_ms + rs_in_ms`)과 같은 값이다. 제어 스레드가 원자값만 읽는다.
    let (c, rate, req) = (counters.clone(), info.in_rate.max(1), info.buffer_frames);
    let resample_us = (band_dsp::resample::filter_delay_ms(info.in_rate, band_dsp::config::INTERNAL_RATE, cfg.resample_quality()) * 1000.0).round() as u64;
    net.shared().set_input_buffer_source(Box::new(move || {
        let frames = match c.in_cb_frames.load(Ordering::Relaxed) {
            0 => req,
            n => n,
        };
        (frames as u64 * 1_000_000 / rate as u64 + resample_us).min(u32::MAX as u64) as u32
    }));
    Ok(net)
}

/// ④ 워커 초기화(리샘플러·인코더 — 실패를 호출자에게 돌려준다, 리뷰 M10) 뒤 `band-worker` 스레드를 띄운다.
pub(super) fn spawn_worker(params: WorkerParams) -> Result<JoinHandle<()>, String> {
    // 리샘플러·인코더 생성 등 갈래가 많다 — 코드 없는 오류는 내부 오류로(설정 범위는 `cfg.validate`가 먼저 본다)
    let worker = Worker::new(params).map_err(|e| Code::EngineInternal.or(e))?;
    std::thread::Builder::new()
        .name("band-worker".into())
        .spawn(move || worker.run())
        .map_err(|e| Code::EngineThreadFailed.err(format!("워커 스레드 생성 실패: {e}")).into())
}
