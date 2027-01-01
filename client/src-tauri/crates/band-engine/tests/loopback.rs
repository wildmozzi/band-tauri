//! 통합 테스트(설계 문서 7절, 엔진 리뷰 "테스트 신뢰도" 반영).
//!
//! 가짜 장치(`FakeBackend`)는 입력/출력을 별도 스레드·별도 클럭으로 돌리고 콜백 기상 지연(버스트)을
//! 흉내 낸다. 출력 검사는 RMS 창이 아니라 **샘플 단위**로 한다:
//! - 불연속 = L 채널 인접 샘플 차 > 0.08 (440Hz, 진폭 0.5 사인의 최대 차는 0.029)
//! - 무음 구간 = 정확히 0인 샘플이 120개 이상 연속
//!
//! 실시간 테스트끼리 CPU를 다투면 느린 CI에서 흔들리므로 `RT_LOCK`으로 직렬화한다.
//!
//! ## 두 단계(P3-0)
//! - **결정적**(기본 `cargo test`): 기능 검사(연결, 뮤트, 팬, 장치 분리, 시작/정지 직렬화, 악성 입력 등).
//!   벽시계 품질 임계(은닉 수·끊김·지연 ms)가 없어 러너 속도와 무관하다. 고정 sleep도 쓰지 않는다(P3-0a):
//!   기다림은 조건(`wait_until`: 상태·출력 진행량·받은 패킷 수)이나 동기화(`OpenGate`, 시작 세대)로 하고,
//!   벽시계는 행 감지 상한(`HANG` 20초)에만 쓴다. 출력 검사는 "조건을 만족하는 창이 나온다"로 보아 xrun 구멍과 무관하다.
//! - **실시간**(`#[ignore = "realtime: ..."]`): 실제 스레드·실제 시계로 은닉·끊김·지연 임계를 재는 테스트.
//!   러너 스케줄링(워커가 은닉 마감 1.5ms 넘게 못 깨어남 등)에 흔들리므로 CI `realtime` 잡이 nextest로 하나씩,
//!   실패 시 총 3회까지 돌린다. 각 테스트의 ignore 사유에 같은 시나리오를 가상 시간으로 검증하는 **결정적 짝**을
//!   적었다(엔진 단위 테스트, 허용치 0). 판별: 짝이 깨지면 엔진 회귀, 짝은 녹색인데 실시간만 3회 연속 깨지면
//!   환경 또는 시뮬레이션이 놓친 경로 → 로그의 수치(은닉/xrun/이벤트 시각)로 조사한다.
//!   로컬 실행: `cargo test --test loopback -- --ignored --test-threads 1` 또는
//!   `cargo nextest run --run-ignored only --retries 2 --test-threads 1`.

use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use band_dsp::config::{CodecKind, EngineConfig, HEADER_BYTES, MAX_PACKET_BYTES};
use band_engine::testing::engine::device::fake::{FakeBackend, OpenGate};
use band_dsp::jitter as jitter_stats;
use band_dsp::mixer::MixControls;
use band_dsp::types::PeerStateKind;
use band_engine::testing::error::Code;
use band_engine::testing::engine::levels::MixLevels;
use band_engine::testing::engine::Engine;
use band_engine::testing::manager::EngineManager;
use band_engine::testing::net::crypto::KeyPair;
use band_dsp::packet::{Header, PacketType};
use band_engine::testing::net::peer::{Candidate, CandidateKind, LocalDescriptor};
use band_engine::testing::net::NetOptions;
use parking_lot::Mutex;
use rand::{Rng, SeedableRng};

static RT_LOCK: Mutex<()> = Mutex::new(());

const SINE_HZ: f64 = 440.0;
const SINE_AMP: f32 = 0.5;

fn sine_source() -> Arc<band_engine::testing::engine::device::fake::SourceFn> {
    Arc::new(|start: u64, ch: usize, buf: &mut [f32]| {
        for (i, frame) in buf.chunks_exact_mut(ch).enumerate() {
            let t = (start + i as u64) as f64 / 48_000.0;
            frame.fill((t * SINE_HZ * 2.0 * std::f64::consts::PI).sin() as f32 * SINE_AMP);
        }
    })
}

fn sine_backend() -> FakeBackend {
    FakeBackend::new(48_000, sine_source())
}

fn test_net() -> NetOptions {
    NetOptions {
        port: 0,
        stun_servers: vec![],
        gather_lan: false,
        extra_candidates: vec![],
        allow_loopback_candidates: true,
        cancel: None,
    }
}

fn config(buffer: u32, frame_ms: f32) -> EngineConfig {
    EngineConfig {
        buffer_size: buffer,
        frame_ms,
        codec: CodecKind::Opus,
        channels: 1,
        input_channels: vec![0],
        ..Default::default()
    }
}

fn with_candidate(d: &LocalDescriptor, addr: SocketAddr) -> LocalDescriptor {
    LocalDescriptor { candidates: vec![Candidate { kind: CandidateKind::Lan, addr: addr.to_string() }], ..d.clone() }
}

fn local_addr(e: &Engine) -> SocketAddr {
    format!("127.0.0.1:{}", e.local_port().unwrap()).parse().unwrap()
}

/// 결정적 테스트의 대기 상한. 판정은 조건 자체로 하고, 벽시계는 행(hang) 감지에만 쓴다(정상 소요의 수십 배).
const HANG: Duration = Duration::from_secs(20);

/// 조건이 참이 될 때까지 기다린다(고정 sleep 대신). 상한 안에 참이 되면 true.
fn wait_until(timeout: Duration, mut cond: impl FnMut() -> bool) -> bool {
    let t0 = Instant::now();
    loop {
        if cond() {
            return true;
        }
        if t0.elapsed() >= timeout {
            return false;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// `f`를 다른 스레드에서 돌려 상한 안에 끝나면 결과를 돌려준다(막힘 = None, 테스트가 영영 멈추지 않게).
fn within<T: Send + 'static>(timeout: Duration, f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(f());
    });
    rx.recv_timeout(timeout).ok()
}

/// 스테레오 인터리브 sink에서 샘플 인덱스 `from` 이후 마지막 `frames` 프레임의 (L, R) RMS. 아직 모자라면 None.
/// 시작 지연·xrun과 무관하게 "출력이 이렇게 나온 구간이 있다"를 보려고 짧은 창을 반복해서 본다.
fn tail_rms_after(sink: &Mutex<Vec<f32>>, from: usize, frames: usize) -> Option<(f32, f32)> {
    let out = sink.lock();
    let start = out.len().checked_sub(frames * 2)?;
    if start < from {
        return None;
    }
    let (mut l, mut r) = (0f32, 0f32);
    for f in out[start..].as_chunks::<2>().0 {
        l += f[0] * f[0];
        r += f[1] * f[1];
    }
    Some(((l / frames as f32).sqrt(), (r / frames as f32).sqrt()))
}

/// 지터 버퍼가 실제 패킷으로 만든 프레임 수(은닉 제외). 벽시계 대신 "그 뒤로 패킷을 이만큼 받았다"는 진행량 기준.
fn real_frames(e: &Engine, peer: &str) -> u64 {
    e.peer_jitter_stats().iter().find(|(id, _)| id == peer).map(|(_, js)| js.produced.saturating_sub(js.concealed)).unwrap_or(0)
}

#[derive(Debug, Default)]
struct Continuity {
    discontinuities: usize,
    silent_runs: usize,
    samples: usize,
    /// 처음 몇 개 이벤트의 시각(ms, sink 기준)
    events_ms: Vec<u64>,
}

/// 스테레오 인터리브 sink의 `skip_frames` 이후를 검사한다.
fn analyze(sink: &[f32], skip_frames: usize) -> Continuity {
    let mut c = Continuity::default();
    let mut prev: Option<f32> = None;
    let mut zero_run = 0;
    for (i, f) in sink.as_chunks::<2>().0.iter().enumerate().skip(skip_frames) {
        let x = f[0];
        let mut event = false;
        if let Some(p) = prev {
            if (x - p).abs() > 0.08 {
                c.discontinuities += 1;
                event = true;
            }
        }
        prev = Some(x);
        if x == 0.0 {
            zero_run += 1;
            if zero_run == 120 {
                c.silent_runs += 1;
                event = true;
            }
        } else {
            zero_run = 0;
        }
        if event && c.events_ms.len() < 8 {
            c.events_ms.push(i as u64 / 48);
        }
        c.samples += 1;
    }
    c
}

/// 끊김(무음 구간·불연속)은 셀 수 있는 사건(출력 장치 xrun, 로컬 FIFO 학습 언더런)으로만 설명되어야
/// 한다. 가짜 장치의 콜백 기상 지연이 장치 버퍼보다 크게 몰리면 xrun이 날 수 있는데(느린 CI 포함),
/// 그 한 번은 최대 3개 이벤트(끊김 시작·무음·복귀)를 만든다. 설명되지 않는 끊김은 엔진 내부 경로의
/// 결함이다(리뷰 H1: xrun 0에서 2초에 무음 200개).
fn assert_gaps_explained_by_xruns(c: &Continuity, xruns: u64, label: &str) {
    let gaps = (c.silent_runs + c.discontinuities) as u64;
    assert!(
        gaps <= 3 * xruns,
        "{label}: 끊김 {gaps}개(무음 {} 불연속 {})가 xrun {xruns}회로 설명되지 않음, 시각 {:?}ms",
        c.silent_runs,
        c.discontinuities,
        c.events_ms
    );
}

/// 손실/지연 주입 UDP 프록시. A ↔ pa ... pb ↔ B.
struct Proxy {
    pa: SocketAddr,
    pb: SocketAddr,
    stop: Arc<AtomicBool>,
    forwarded: Arc<AtomicUsize>,
    dropped: Arc<AtomicUsize>,
    thread: Option<JoinHandle<()>>,
}

impl Proxy {
    fn start(a: SocketAddr, b: SocketAddr, loss: f64, jitter_ms: f64) -> Proxy {
        let sa = UdpSocket::bind("127.0.0.1:0").unwrap();
        let sb = UdpSocket::bind("127.0.0.1:0").unwrap();
        sa.set_nonblocking(true).unwrap();
        sb.set_nonblocking(true).unwrap();
        let pa = sa.local_addr().unwrap();
        let pb = sb.local_addr().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let forwarded = Arc::new(AtomicUsize::new(0));
        let dropped = Arc::new(AtomicUsize::new(0));
        let (st, fw, dr) = (stop.clone(), forwarded.clone(), dropped.clone());
        let thread = std::thread::spawn(move || {
            // 프록시는 "네트워크"를 흉내 낸다. 실제 망은 로컬 CPU 부하에 느려지지 않으므로 높은 우선순위로 돈다.
            let _prio = band_engine::testing::sys::prio::promote_current_thread();
            let mut rng = rand::rngs::StdRng::seed_from_u64(42);
            let mut queue: Vec<(Instant, bool, Vec<u8>)> = Vec::new();
            let mut buf = [0u8; 2048];
            while !st.load(Ordering::Relaxed) {
                for (sock, from_a) in [(&sa, true), (&sb, false)] {
                    while let Ok((n, _src)) = sock.recv_from(&mut buf) {
                        if rng.gen::<f64>() < loss {
                            dr.fetch_add(1, Ordering::Relaxed);
                            continue;
                        }
                        let delay = Duration::from_secs_f64(rng.gen::<f64>() * jitter_ms / 1000.0);
                        queue.push((Instant::now() + delay, from_a, buf[..n].to_vec()));
                    }
                }
                let now = Instant::now();
                let mut i = 0;
                while i < queue.len() {
                    if queue[i].0 <= now {
                        let (_, from_a, data) = queue.swap_remove(i);
                        if from_a {
                            let _ = sb.send_to(&data, b);
                        } else {
                            let _ = sa.send_to(&data, a);
                        }
                        fw.fetch_add(1, Ordering::Relaxed);
                    } else {
                        i += 1;
                    }
                }
                std::thread::sleep(Duration::from_micros(200));
            }
        });
        Proxy { pa, pb, stop, forwarded, dropped, thread: Some(thread) }
    }
}

impl Drop for Proxy {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

fn wait_connected(e: &Engine, timeout: Duration) -> bool {
    let t0 = Instant::now();
    while t0.elapsed() < timeout {
        let s = e.stats();
        if !s.peers.is_empty() && s.peers.iter().all(|p| p.state == PeerStateKind::Connected) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    false
}

/// A(사인) → B 연결. B의 sink를 돌려준다.
fn connect_pair(
    cfg: EngineConfig,
    backend_a: FakeBackend,
    backend_b: FakeBackend,
    via_proxy: Option<(f64, f64)>,
) -> (Engine, Engine, Option<Proxy>, Arc<Mutex<Vec<f32>>>) {
    let sink_b = backend_b.sink.clone();
    let a = Engine::start(cfg.clone(), Arc::new(backend_a), Arc::new(MixControls::default()), Some(("alice".into(), test_net()))).unwrap();
    let b = Engine::start(cfg, Arc::new(backend_b), Arc::new(MixControls::default()), Some(("bob".into(), test_net()))).unwrap();
    let (addr_a, addr_b) = (local_addr(&a), local_addr(&b));
    let proxy = via_proxy.map(|(loss, jitter)| Proxy::start(addr_a, addr_b, loss, jitter));
    let (to_b, to_a) = match &proxy {
        Some(p) => (p.pa, p.pb),
        None => (addr_b, addr_a),
    };
    a.add_peer("bob".into(), &with_candidate(b.descriptor().unwrap(), to_b)).unwrap();
    b.add_peer("alice".into(), &with_candidate(a.descriptor().unwrap(), to_a)).unwrap();
    assert!(wait_connected(&a, HANG), "A 연결 실패");
    assert!(wait_connected(&b, HANG), "B 연결 실패");
    (a, b, proxy, sink_b)
}

// ============================================================================
// 손실/지터/드리프트 루프백 (CI 실패 재현 조건 + 장치 버스트)
// ============================================================================

#[test]
#[ignore = "realtime: 결정적 짝 engine::jitter::tests::{jitter_and_loss_opus, drift_plus_200ppm_converges, drift_minus_200ppm_converges}"]
fn loopback_loss5_jitter20_drift() {
    let _g = RT_LOCK.lock();
    // A의 장치 클럭 +200ppm, 양쪽 콜백 기상 지연 0~2ms(느린 러너 흉내)
    let mut backend_a = sine_backend().with_drift(200.0);
    backend_a.wake_jitter_us = 2000;
    let mut backend_b = FakeBackend::silence(48_000);
    backend_b.wake_jitter_us = 2000;
    backend_b.seed = 5;
    let (a, mut b, proxy, sink_b) = connect_pair(config(128, 5.0), backend_a, backend_b, Some((0.05, 20.0)));
    let proxy = proxy.unwrap();
    let t_connected = Instant::now();
    let sink_start = sink_b.lock().len();

    let chunks = Arc::new(AtomicUsize::new(0));
    let bad_chunks = Arc::new(AtomicUsize::new(0));
    let (c2, bc2) = (chunks.clone(), bad_chunks.clone());
    b.subscribe_mix(Box::new(move |bytes| {
        c2.fetch_add(1, Ordering::Relaxed);
        if bytes.len() != 960 * 2 * 4 {
            bc2.fetch_add(1, Ordering::Relaxed);
        }
    }))
    .unwrap();

    let mut trace: Vec<(f64, f32, f32)> = Vec::new();
    let mut corr_at_4s = None;
    while t_connected.elapsed() < Duration::from_secs(12) {
        std::thread::sleep(Duration::from_millis(500));
        let s = b.peer_jitter_stats()[0].1;
        let t = t_connected.elapsed().as_secs_f64();
        if t >= 4.0 && corr_at_4s.is_none() {
            corr_at_4s = Some(s);
        }
        trace.push((t, s.buffer_ms, s.target_ms));
    }
    let stats_b = b.stats();
    let js = b.peer_jitter_stats()[0].1;
    let rtt_a = a.stats().peers[0].rtt_ms;
    b.unsubscribe_mix();
    let mix_chunks = chunks.load(Ordering::Relaxed);

    let out = sink_b.lock().clone();
    let analyzed = &out[sink_start..];
    // 5ms 창 RMS(PLC는 무음이 아니므로 손실이 있어도 소리가 이어져야 함)
    let win = 240 * 2;
    let skip = 48_000 * 2 * 3;
    let (mut windows, mut sound) = (0, 0);
    for w in analyzed.get(skip..).unwrap_or(&[]).chunks_exact(win) {
        let rms = (w.iter().map(|x| x * x).sum::<f32>() / w.len() as f32).sqrt();
        windows += 1;
        if rms > 0.15 {
            sound += 1;
        }
    }
    let cont = analyze(analyzed, 48_000 * 3);
    let continuity = sound as f64 / windows.max(1) as f64;
    let conceal_ratio = js.concealed as f64 / js.produced.max(1) as f64;
    let mean = |from: f64, to: f64| {
        let v: Vec<f32> = trace.iter().filter(|t| t.0 >= from && t.0 < to).map(|t| t.1).collect();
        v.iter().sum::<f32>() / v.len().max(1) as f32
    };
    let mid = mean(4.0, 8.0);
    let end = mean(8.0, 12.5);
    let s4 = corr_at_4s.unwrap_or_default();

    println!("=== loopback 결과 (손실 5%, 지터 0..20ms, 송신 장치 +200ppm, 콜백 기상 지연 0..2ms) ===");
    println!("proxy: forwarded {} dropped {}", proxy.forwarded.load(Ordering::Relaxed), proxy.dropped.load(Ordering::Relaxed));
    println!("B←A 지터버퍼: {js:?}");
    println!("버퍼 지연 평균: 4~8s {mid:.1}ms, 8~12s {end:.1}ms, 목표 {:.1}ms", js.target_ms);
    println!("은닉 프레임 비율: {:.2}% (손실 추정 {:.1}%)", conceal_ratio * 100.0, js.loss_pct);
    println!("출력 연속성(5ms 창 중 소리 있음): {:.2}% ({sound}/{windows}), 무음 구간 {}", continuity * 100.0, cont.silent_runs);
    println!(
        "4초 이후 보정: 샘플 버림 {} 삽입 {} 패킷 버림 {}",
        js.samples_dropped - s4.samples_dropped,
        js.samples_inserted - s4.samples_inserted,
        js.dropped_frames - s4.dropped_frames
    );
    let (fills, skipped) = b.feed_stats();
    let (_, local_underruns) = b.local_path_stats();
    println!(
        "B estLatencyMs(로컬): {:.1}, xruns {} (피어 마감 채움 {fills}, 콜백 언더런으로 건너뜀 {skipped}프레임, 로컬 FIFO 언더런 {local_underruns}), A RTT {:?}ms",
        stats_b.est_latency_ms, stats_b.xruns, rtt_a
    );
    println!("믹스 탭 청크: {mix_chunks}");
    let cpu = &stats_b.cpu;
    println!(
        "B 워커 수면 overshoot p50/p99/최대 {:.0}/{:.0}/{:.0}µs, 은닉 마감 여유 {:.0}µs (P2-17c)",
        cpu.worker_wake_p50_us, cpu.worker_wake_p99_us, cpu.worker_wake_max_us, cpu.deadline_guard_us
    );
    println!("trace: {:?}", trace.iter().map(|t| (t.0 as f32, t.1)).collect::<Vec<_>>());

    assert!(continuity > 0.97, "출력 연속성 부족: {continuity}");
    // 손실은 PLC로 메워지므로 무음 구간은 장치 xrun으로만 생겨야 한다(+재버퍼링 여유 2)
    assert!(
        cont.silent_runs as u64 <= 2 + 3 * stats_b.xruns,
        "무음 구간 {} (xruns {}), 시각 {:?}ms",
        cont.silent_runs,
        stats_b.xruns,
        cont.events_ms
    );
    assert!(conceal_ratio < 0.10, "은닉 비율 과다: {conceal_ratio}");
    assert!(end < 50.0, "버퍼 지연 상한 초과: {end}ms");
    assert!((end - js.target_ms).abs() < 6.0, "버퍼 깊이가 목표 근처로 수렴하지 않음: {end} vs {}", js.target_ms);
    assert!((end - mid).abs() < 6.0, "지연 누적/발산: mid {mid} end {end}");
    // 정상 상태에서 패킷 단위 버림이 반복되면 제어가 발산하는 것(CI 실패: 155회)
    assert!(js.dropped_frames - s4.dropped_frames <= 3, "4초 이후 패킷 버림 과다: {js:?}");
    assert!(mix_chunks >= 400, "믹스 탭은 20ms마다(12초 ≈ 600개): {mix_chunks}");
    assert_eq!(bad_chunks.load(Ordering::Relaxed), 0);
    assert!(rtt_a.is_some(), "RTT 측정");
    // P2-17c 진단: 12초 실행이면 2초 창이 돌았고 워커는 수천 번 잤다 — overshoot 분포와 마감 여유가 채워진다.
    assert!(cpu.window_ms > 0.0 && cpu.worker_wake_max_us >= cpu.worker_wake_p99_us && cpu.deadline_guard_us == 1500.0, "{cpu:?}");

    drop(proxy);
    drop(a);
    b.stop();
}

// ============================================================================
// 리뷰 매트릭스: 모니터(H1) / 링크(M2·M4)
// ============================================================================

#[test]
#[ignore = "realtime: 결정적 짝 engine::worker::tests::local_fifo_handles_bursts_matrix"]
fn monitor_matrix_no_gaps_with_large_device_buffers() {
    let _g = RT_LOCK.lock();
    // 리뷰에서 무음 200개/불연속 321개가 났던 480/2.5ms, 1024/5ms 포함
    for (buf, frame_ms) in [(128, 5.0), (128, 2.5), (480, 2.5), (480, 5.0), (1024, 5.0), (1024, 10.0), (1024, 2.5)] {
        let controls = Arc::new(MixControls::default());
        controls.monitor_enabled.store(true, Ordering::Relaxed);
        let mut backend = sine_backend();
        backend.wake_jitter_us = 1000;
        let sink = backend.sink.clone();
        let mut e = Engine::start(config(buf, frame_ms), Arc::new(backend), controls, None).unwrap();
        std::thread::sleep(Duration::from_millis(2000));
        let (corr, underruns) = e.local_path_stats();
        let st = e.stats();
        // 정지 과정의 꼬리(워커가 먼저 멈춘 뒤의 0)는 제외하고 정지 직전까지만 검사
        let snap = sink.lock().clone();
        e.stop();
        let c = analyze(&snap, 48_000 * 6 / 10);
        println!(
            "MONITOR buf {buf} / {frame_ms}ms: 불연속 {} 무음 {} (샘플 {}), 로컬 보정 {corr} 언더런 {underruns}, xruns {}, est {:.1}ms, 이벤트(ms) {:?}",
            c.discontinuities, c.silent_runs, c.samples, st.xruns, st.est_latency_ms, c.events_ms
        );
        assert!(c.samples > 48_000, "출력이 충분히 기록되어야 함");
        // 로컬 FIFO는 입·출력 콜백이 같은 시각에 몰리는(위상 고정) 장치에서 순서가 뒤집히면 한 번 패이고,
        // 그때 여유를 입력 방출 하나만큼 늘려 이후 안정된다(학습). 실시간 테스트는 이 학습 2회까지 허용.
        assert!(underruns <= 2, "buf {buf} / {frame_ms}ms: 로컬 FIFO 언더런 {underruns}");
        assert_gaps_explained_by_xruns(&c, st.xruns + underruns, &format!("MONITOR buf {buf} / {frame_ms}ms"));
    }
}

#[test]
#[ignore = "realtime: 결정적 짝 engine::jitter::tests::clean_network_zero_concealment_and_zero_corrections, engine::worker::tests::callback_mix_sim_phase_and_buffer_matrix"]
fn link_matrix_clean_network_no_concealment_no_corrections() {
    let _g = RT_LOCK.lock();
    // (장치 버퍼, 프레임, 목표 고정 중 보정 0 판정). 1024 / 5ms는 송신이 21.3ms마다 4~5패킷으로 몰려 최소 transit 후보가
    // 버스트당 하나(프레임 경계가 콜백 끝과 맞는 패킷)뿐이고, 콜백 기상 지연(1ms) 때문에 창의 가장 이른 표본이 들고 날 때마다
    // 기준 min이 0.5초에 ~1ms씩 오르내린다(P3-0d 실측: 6초에 −1.25 ~ +1.17ms). 깊이는 min 기준이라 바로 따라 움직이고 짧은 창
    // 추정은 hold(2초)로 남으므로, 목표(상대)가 그대로인 동안에도 절대 목표(min + 목표)가 움직여 보정이 생긴다. 그래서 이
    // 조합은 "보정은 절대 목표가 움직인 만큼만"으로 본다(아래). 결정적 짝(기상 지연 없는 256/1024 시뮬레이션)은 보정 0이다.
    // 480 / 2.5ms도 같은 기전이다(10ms 콜백마다 4패킷 버스트). P3-0d 로컬 20회 중 8회가 "목표 고정 중 보정 15~57"로 엄격 판정에
    // 걸렸고, 모두 보정 ≤ 80샘플 < 절대 목표 경로 104~242샘플이었다(xrun 0). 480 / 5ms(2패킷 버스트)는 12회 모두 보정 0이라 엄격 판정을 둔다.
    let cases: [(u32, f32, bool); 4] = [(128, 5.0, true), (480, 2.5, false), (480, 5.0, true), (1024, 5.0, false)];
    for (buf, frame_ms, strict) in cases {
        let mut ba = sine_backend();
        ba.wake_jitter_us = 1000;
        let mut bb = FakeBackend::silence(48_000);
        bb.wake_jitter_us = 1000;
        bb.seed = 9;
        let (a, b, _p, sink_b) = connect_pair(config(buf, frame_ms), ba, bb, None);
        let start = sink_b.lock().len() / 2;
        // 워밍업 3초 뒤 0.25초 간격으로 관찰한다. 콜백 기상 지연(1ms)과 송신 버스트 때문에 p95가 프레임 경계를
        // 넘나들면 목표가 한 단계 바뀔 수 있다(목표 재설정 → 정당한 보정). 이 테스트가 확인하는 것은
        // "드리프트 0이면 목표가 고정된 동안 보정이 없다"는 것이므로, 목표가 바뀐 구간과 그 뒤 따라잡기
        // 구간(목표 차이 ÷ 패킷당 최소 보정 속도 + 여유)은 세지 않는다(PR #5 M-1).
        //
        // 관찰 창의 시작과 길이는 고정 시각이 아니라 조건으로 정한다(P3-16). 고정 창(3~9초)은 부하가 높을 때 두 가지로
        // 거짓 실패했다(동시 빌드 + 코어 수만큼 바쁜 루프로 재현, PR 본문):
        // (1) 워밍업 중(창 시작 직전)의 목표 재설정 따라잡기가 창 앞부분으로 넘어온다. 창 안에서 목표가 바뀐 적이 없으니
        //     "목표 고정 중 보정"으로 셌다 — 0.25초마다 30·31·31·8샘플 = 보정 속도 상한(0.25% × 48k = 120샘플/초) 그대로이고
        //     buffer가 목표까지 오르며 멈춘다. #134·#139의 480/5 실패 33·146·237회가 이 크기다.
        // (2) 목표가 여러 번 바뀌면 제외 구간이 길어져 6초 창에 고정 구간 3초가 안 남는다(128/5에서 2.8초).
        // 그래서 (1) 시작 전에 "0.5초 동안 보정·목표 변화 없음"(정착)을 기다리고(상한 10초), (2) 목표 고정 구간이 3초 이상이고
        // 관찰이 6초 이상일 때까지 관찰을 늘린다(상한 15초). 판정(엄격 구성: 목표 고정 중 보정 정확히 0)은 그대로다.
        // 목표가 그대로인데 계속 보정하는 회귀(리뷰 M4류)는 정착하지 못하거나(엄격 구성은 그 자체로 실패) 정착 뒤 창에서 보정이
        // 생겨 실패한다 — 정착을 기다리는 것은 앞선 재설정의 따라잡기가 끝나기를 기다리는 것뿐이다.
        std::thread::sleep(Duration::from_millis(3000));
        let snap_now = || (Instant::now(), b.peer_jitter_stats()[0].1);
        let settle_t0 = Instant::now();
        let mut prev = snap_now();
        let mut quiet = 0;
        let settled = loop {
            std::thread::sleep(Duration::from_millis(250));
            let cur = snap_now();
            let still = cur.1.corrections() == prev.1.corrections() && (cur.1.target_ms - prev.1.target_ms).abs() <= 0.01;
            quiet = if still { quiet + 1 } else { 0 };
            prev = cur;
            if quiet >= 2 {
                break true;
            }
            if settle_t0.elapsed() >= Duration::from_secs(10) {
                break false;
            }
        };
        let settle_secs = settle_t0.elapsed().as_secs_f64();
        let mut snaps: Vec<(Instant, jitter_stats::JitterStats)> = vec![prev];
        let mut stable_corr = 0;
        let mut stable_secs = 0.0;
        let mut retarget_until: Option<Instant> = None;
        // 절대 목표(샘플) = 최소 transit + 목표. 관찰 구간에서 움직인 경로 길이(오르내림 합)를 함께 잰다.
        let abs_of = |s: &jitter_stats::JitterStats| s.min_transit as f64 + s.target_ms as f64 * 48.0;
        let mut abs_path = 0.0;
        while snaps.len() < 25 || (stable_secs < 3.0 && snaps.len() < 61) {
            std::thread::sleep(Duration::from_millis(250));
            snaps.push(snap_now());
            let ((t0, s0), (t1, s1)) = (snaps[snaps.len() - 2], snaps[snaps.len() - 1]);
            abs_path += (abs_of(&s1) - abs_of(&s0)).abs();
            if (s1.target_ms - s0.target_ms).abs() > 0.01 {
                // 목표가 바뀌었다: 깊이를 새 목표까지 옮기는 데 걸리는 시간 + 0.5초는 제외한다.
                // 따라잡는 시간은 엔진 사양(보정 속도 상한 `jitter::MAX_CORR_RATE` = 0.25%, PR #20 H1)에서 그대로 계산하고,
                // 보정이 끝날 때 위상 정리(최대 1패킷)를 위해 1프레임을 더한다. 이전 식(패킷당 1샘플)은 상한 이전의 보정 속도였다.
                // 단언(목표 고정 중 보정 0)과 0.5초 여유는 그대로다. 사양 변경 근거: 국소 피치 편차 14.5 → 4.3센트, 지터 회선 보정
                // 시간 51.6 → 15.7%, 은닉 1.11 → 1.21%(engine-notes "PR #20 리뷰 반영"). 따라잡기가 무한히 느려지는 회귀는
                // `link_target_change_converges`가 상한으로 잡는다.
                let samples = ((s1.target_ms - s0.target_ms).abs() * 48.0) as f64;
                let catch_up = Duration::from_secs_f64(jitter_stats::correction_catch_up_secs(samples) + frame_ms as f64 / 1000.0 + 0.5);
                retarget_until = Some(t1 + catch_up);
                continue;
            }
            if retarget_until.is_some_and(|u| t1 <= u) {
                continue;
            }
            stable_corr += s1.corrections() - s0.corrections();
            stable_secs += (t1 - t0).as_secs_f64();
        }
        let xruns = b.stats().xruns;
        let snap = sink_b.lock().clone();
        drop(a);
        drop(b);
        let c = analyze(&snap, start + 48_000 * 3 / 2);
        let (first, last) = (snaps[0].1, snaps[snaps.len() - 1].1);
        let obs_secs = (snaps[snaps.len() - 1].0 - snaps[0].0).as_secs_f64();
        // 실패 시 원인을 바로 읽도록 구간별 (시각 s, 목표 ms, 보정 증분)을 남긴다.
        let trace: Vec<String> = snaps
            .windows(2)
            .map(|w| format!("{:.2}:{:.2}:+{}", (w[1].0 - snaps[0].0).as_secs_f64(), w[1].1.target_ms, w[1].1.corrections() - w[0].1.corrections()))
            .collect();
        let corr = last.corrections() - first.corrections();
        println!(
            "LINK buf {buf} / {frame_ms}ms: 정착 {settle_secs:.2}s({}), 관찰 {obs_secs:.1}s, 불연속 {} 무음 {}, concealed(관찰) {}, 목표 {:.1}→{:.1}ms, 목표 고정 {stable_secs:.1}s 동안 보정 {stable_corr}, 전체 보정 {corr}(절대 목표 이동 {:.0}샘플, min {:+.2}ms, 최대 {:.1}센트), buffer {:.1}ms, xruns {xruns}",
            if settled { "정착" } else { "상한" },
            c.discontinuities,
            c.silent_runs,
            last.concealed - first.concealed,
            first.target_ms,
            last.target_ms,
            abs_path,
            (last.min_transit - first.min_transit) as f64 / 48.0,
            last.max_corr_cents,
            last.buffer_ms,
        );
        if strict {
            assert!(settled, "buf {buf} / {frame_ms}ms: 드리프트 0인데 10초 동안 보정·목표 변화가 0.5초도 멈추지 않음");
            assert!(stable_secs >= 3.0, "buf {buf} / {frame_ms}ms: 목표가 고정된 구간이 3초 이상 있어야 함({stable_secs:.1}s / 관찰 {obs_secs:.1}s), 구간 {trace:?}");
            assert_eq!(stable_corr, 0, "buf {buf} / {frame_ms}ms: 드리프트 0, 목표 고정 중 보정 {stable_corr}회, 구간 {trace:?}");
        } else {
            // 드리프트 0이면 깊이를 옮길 이유는 기준(절대 목표)의 이동뿐이다: 보정량은 관찰 구간의 절대 목표 경로 길이를 넘지
            // 않는다(+ 관찰 시작 전 이동의 따라잡기 몫 1격자). 리뷰 M4류 회귀(목표·기준이 그대로인데 계속 보정)는 이 상한을 넘는다.
            let bound = abs_path + jitter_stats::TARGET_GRID;
            assert!(corr as f64 <= bound, "buf {buf} / {frame_ms}ms: 보정 {corr}샘플이 절대 목표 이동 {abs_path:.0}샘플(+격자)로 설명되지 않음, 구간 {trace:?}");
        }
        // 보정은 속도 상한 리샘플러로만 한다(국소 피치 ≤ 4.3센트, 지속음 JND 5~10센트 아래).
        assert!(last.max_corr_cents <= 4.4, "buf {buf} / {frame_ms}ms: 보정 피치 {:.1}센트", last.max_corr_cents);
        // 결정적 보장(정확히 0)은 단위 시뮬레이션(jitter::clean_network_zero_concealment_and_zero_corrections)이
        // 맡는다. 실시간 테스트는 스케줄러 지연 1회까지 허용한다(리뷰 M4 회귀는 5초에 6~8회였다).
        assert!(last.concealed - first.concealed <= 1, "buf {buf} / {frame_ms}ms: 지터 없는 링크에서 은닉 {}", last.concealed - first.concealed);
        assert_gaps_explained_by_xruns(&c, xruns, &format!("LINK buf {buf} / {frame_ms}ms"));
    }
}

#[test]
#[ignore = "realtime: 결정적 짝 engine::jitter::tests::target_change_converges_within_rate_bound"]
fn link_target_change_converges() {
    let _g = RT_LOCK.lock();
    // PR #20: 보정 속도에 상한(0.25%)을 둔 대신, 목표가 바뀐 뒤 깊이가 새 목표로 수렴하는 시간에 상한을 단언한다.
    // 상한 = 엔진 상수로 계산한 이론값(`correction_catch_up_secs`) × 1.2 + 1프레임 + 관찰 주기(50ms). 프로필 균형 → 안정으로
    // 바꾸면 목표가 오르고(pad 0.5F + 분위수), 다시 균형으로 바꾸면 hold 뒤 내려간다. 따라잡기가 느려지는 회귀를 잡는다.
    let frame_ms = 5.0f32;
    let mut ba = sine_backend();
    ba.wake_jitter_us = 500;
    let mut bb = FakeBackend::silence(48_000);
    bb.wake_jitter_us = 500;
    bb.seed = 9;
    let (a, b, _p, _sink_b) = connect_pair(config(128, frame_ms), ba, bb, None);
    std::thread::sleep(Duration::from_millis(3000));
    let (exit_drop, exit_ins) = jitter_stats::correction_exit_ms(240);
    let poll = Duration::from_millis(50);
    // `target0`는 프로필을 바꾸기 직전 목표, `t0`는 바꾼 시각.
    let measure = |b: &Engine, label: &str, target0: f32, t0: Instant| -> (f64, f64, f64) {
        // 목표가 정해질 때까지(설정 직후 바로 바뀌거나 다음 통계 갱신에서 바뀜) 잠깐 본다.
        std::thread::sleep(Duration::from_millis(300));
        let mut target;
        let deadline = Instant::now() + Duration::from_secs(15);
        let converged = loop {
            let s = b.peer_jitter_stats()[0].1;
            let err = s.buffer_ms - s.target_ms;
            target = s.target_ms;
            if err <= exit_drop as f32 + 0.05 && err >= -(exit_ins as f32) - 0.05 {
                break t0.elapsed().as_secs_f64();
            }
            assert!(Instant::now() < deadline, "{label}: 15초 안에 수렴하지 않음: {s:?}");
            std::thread::sleep(poll);
        };
        let diff = (target - target0) as f64;
        println!("TARGET-CHANGE {label}: 목표 {target0:.2} → {target:.2}ms, 수렴 {converged:.2}s");
        (diff, converged, target as f64)
    };
    let before = b.peer_jitter_stats()[0].1.target_ms;
    let t_set = Instant::now();
    b.set_jitter_profile(1.0).unwrap();
    let (diff_up, t_up, _) = measure(&b, "균형→안정", before, t_set);
    // 내려가는 쪽: 안정 → 균형. pad(0.5F)는 바로 빠지고 깊이는 chase로 따라 내려간다(짧은 창 분위수 몫은 hold 뒤에 내려가므로
    // 이 측정 창 밖이다).
    let before = b.peer_jitter_stats()[0].1.target_ms;
    let t_set = Instant::now();
    b.set_jitter_profile(0.5).unwrap();
    let (diff_down, t_down, _) = measure(&b, "안정→균형", before, t_set);
    drop(a);
    drop(b);
    let frame_s = frame_ms as f64 / 1000.0;
    let slack = poll.as_secs_f64() + 0.3; // 관찰 주기 + 목표 확정 대기(위 300ms)
    let bound = |diff: f64| jitter_stats::correction_catch_up_secs(diff * 48.0) * 1.2 + frame_s + slack;
    assert!(diff_up > 1.0, "전제: 안정 프로필로 목표가 1ms 넘게 올라야 함({diff_up:.2})");
    assert!(t_up <= bound(diff_up), "상향 수렴 {t_up:.2}s > 상한 {:.2}s", bound(diff_up));
    assert!(diff_down < -1.0, "전제: 균형으로 돌아가면 목표가 1ms 넘게 내려가야 함({diff_down:.2})");
    assert!(t_down <= bound(diff_down), "하향 수렴 {t_down:.2}s > 상한 {:.2}s", bound(diff_down));
}

#[test]
#[ignore = "realtime: 결정적 짝 engine::worker::tests::local_fifo_tracks_device_clock_difference"]
fn monitor_with_separate_device_clocks() {
    let _g = RT_LOCK.lock();
    // 입출력 장치가 다르다: 버퍼 크기·클럭·위상이 모두 다름 (리뷰 M5)
    for (in_ppm, out_ppm) in [(300.0, -300.0), (-300.0, 300.0)] {
        let controls = Arc::new(MixControls::default());
        controls.monitor_enabled.store(true, Ordering::Relaxed);
        let mut backend = sine_backend();
        backend.in_buffer = Some(480);
        backend.out_buffer = Some(128);
        backend.in_drift_ppm = in_ppm;
        backend.out_drift_ppm = out_ppm;
        backend.out_phase_us = 3700;
        backend.wake_jitter_us = 1000;
        let sink = backend.sink.clone();
        let mut e = Engine::start(config(256, 5.0), Arc::new(backend), controls, None).unwrap();
        std::thread::sleep(Duration::from_millis(5000));
        let (corr, underruns) = e.local_path_stats();
        let xruns = e.stats().xruns;
        let snap = sink.lock().clone();
        e.stop();
        let c = analyze(&snap, 48_000);
        println!(
            "MONITOR in 480 {in_ppm}ppm / out 128 {out_ppm}ppm: 불연속 {} 무음 {}, 로컬 보정 {corr}, 언더런 {underruns}, xruns {xruns}, 이벤트(ms) {:?}",
            c.discontinuities, c.silent_runs, c.events_ms
        );
        assert!(underruns <= 2, "로컬 FIFO 언더런 {underruns}");
        assert_gaps_explained_by_xruns(&c, xruns + underruns, &format!("MONITOR in {in_ppm} / out {out_ppm}"));
        assert!(corr > 0, "600ppm 차이면 보정이 있어야 함");
    }
}

#[test]
#[ignore = "realtime: 결정적 짝 engine::resample::tests::*, engine::worker::tests::callback_mix_sim_phase_and_buffer_matrix"]
fn resampled_44k_devices_end_to_end() {
    let _g = RT_LOCK.lock();
    // 44.1kHz 장치: 입력·출력 리샘플 경로(모니터)와 링크(A 44.1k → B 44.1k)
    let mk = |sine: bool| {
        let src = if sine {
            Arc::new(|start: u64, ch: usize, buf: &mut [f32]| {
                for (i, frame) in buf.chunks_exact_mut(ch).enumerate() {
                    let t = (start + i as u64) as f64 / 44_100.0;
                    frame.fill((t * SINE_HZ * 2.0 * std::f64::consts::PI).sin() as f32 * SINE_AMP);
                }
            }) as Arc<band_engine::testing::engine::device::fake::SourceFn>
        } else {
            Arc::new(|_: u64, _: usize, buf: &mut [f32]| buf.fill(0.0)) as Arc<band_engine::testing::engine::device::fake::SourceFn>
        };
        let mut b = FakeBackend::new(44_100, src);
        b.in_buffer = Some(441);
        b.out_buffer = Some(441);
        b
    };
    let (a, b, _p, sink_b) = connect_pair(config(256, 5.0), mk(true), mk(false), None);
    let start = sink_b.lock().len() / 2;
    std::thread::sleep(Duration::from_millis(3000));
    let js = b.peer_jitter_stats()[0].1;
    let fs = b.feed_stats();
    let xruns = b.stats().xruns;
    let snap = sink_b.lock().clone();
    drop(a);
    drop(b);
    let c = analyze(&snap, start + 44_100);
    println!("44.1k 링크: 불연속 {} 무음 {} concealed {} buffer {:.1}ms xruns {xruns}, 마감 채움/건너뜀 {:?}", c.discontinuities, c.silent_runs, js.concealed, js.buffer_ms, fs);
    assert_gaps_explained_by_xruns(&c, xruns, "44.1k 링크");
    assert_eq!(js.concealed, 0, "지터 없는 링크에서 은닉");
}

// ============================================================================
// 지연 측정(M12), 장치 분리(M9)
// ============================================================================

#[test]
#[ignore = "realtime: 결정적 짝 est_latency_budget_table(추정 공식), engine::worker::tests::local_fifo_*"]
fn impulse_latency_matches_estimate() {
    let _g = RT_LOCK.lock();
    // 임펄스(값 0.9)를 12007샘플마다 넣어 모니터 경로의 종단 지연을 잰다.
    const PERIOD: u64 = 12_007;
    let src: Arc<band_engine::testing::engine::device::fake::SourceFn> = Arc::new(|start: u64, ch: usize, buf: &mut [f32]| {
        for (i, frame) in buf.chunks_exact_mut(ch).enumerate() {
            let idx = start + i as u64;
            frame.fill(if idx % PERIOD == 100 { 0.9 } else { 0.0 });
        }
    });
    for (buf, frame_ms) in [(256, 5.0), (480, 2.5), (128, 10.0)] {
        let controls = Arc::new(MixControls::default());
        controls.monitor_enabled.store(true, Ordering::Relaxed);
        let mut backend = FakeBackend::new(48_000, src.clone());
        backend.out_phase_us = 1300;
        let phase = backend.out_phase_us as f64 / 1e6;
        let sink = backend.sink.clone();
        let mut e = Engine::start(config(buf, frame_ms), Arc::new(backend), controls, None).unwrap();
        std::thread::sleep(Duration::from_millis(3000));
        let est = e.stats().monitor_latency_ms as f64;
        e.stop();
        let out = sink.lock().clone();
        // 출력의 임펄스 위치 j → 지연 = phase + j/rate − i/rate, i = k·PERIOD + 100
        let mut lat = Vec::new();
        let mut last_k = None;
        for (j, f) in out.as_chunks::<2>().0.iter().enumerate() {
            if f[0] > 0.5 {
                let t_play = phase + j as f64 / 48_000.0;
                // 가장 가까운 이전 임펄스
                let k = ((t_play * 48_000.0 - 100.0) / PERIOD as f64).floor() as i64;
                if k >= 0 && last_k != Some(k) && t_play > 1.0 {
                    let t_cap = (k as f64 * PERIOD as f64 + 100.0) / 48_000.0;
                    lat.push((t_play - t_cap) * 1000.0);
                    last_k = Some(k);
                }
            }
        }
        assert!(lat.len() >= 5, "임펄스 검출 {}", lat.len());
        let mean = lat.iter().sum::<f64>() / lat.len() as f64;
        // est는 첫 샘플 기준(입력 버퍼 전체 + 출력 버퍼 전체). 평균 지연은 그보다 (Bin+Bout)/2 작다.
        let est_mean = est - buf as f64 / 48.0;
        println!("임펄스 지연 buf {buf} / {frame_ms}ms: 평균 {mean:.2}ms (n={}), est {est:.2}ms → 평균 환산 {est_mean:.2}ms, 범위 {:.2}..{:.2}", lat.len(), lat.iter().cloned().fold(f64::MAX, f64::min), lat.iter().cloned().fold(0.0, f64::max));
        assert!((mean - est_mean).abs() < 2.5, "estLatencyMs가 실측과 다름: 실측 {mean:.2} vs 추정 {est_mean:.2}");
    }
}

type LinkLatency = (Vec<f64>, band_engine::testing::engine::report::EngineStats, band_engine::testing::engine::report::EngineStats, jitter_stats::JitterStats);

/// A(입력 임펄스) → B(출력) 종단 간 지연을 공유 클럭으로 잰다. 반환: (지연 목록 ms, A stats, B stats, B 지터 통계).
fn link_impulse_latency(cfg: EngineConfig, seconds: u64) -> LinkLatency {
    link_impulse_latency_at(cfg, seconds, 48_000, None)
}

/// `link_impulse_latency`를 장치 레이트 `rate`(두 장치 모두)로. `buffer`: 장치 버퍼(프레임, None = 설정값).
/// 리샘플러가 임펄스를 sinc 모양으로 퍼뜨리므로 문턱(0.3)을 넘은 뒤 300프레임 안의 최댓값 위치를 도착으로 본다(군지연).
fn link_impulse_latency_at(cfg: EngineConfig, seconds: u64, rate: u32, buffer: Option<usize>) -> LinkLatency {
    const PERIOD: u64 = 9_601; // 48k에서 0.2초, 장치 버퍼·프레임과 서로소
    let src: Arc<band_engine::testing::engine::device::fake::SourceFn> = Arc::new(|start: u64, ch: usize, buf: &mut [f32]| {
        for (i, frame) in buf.chunks_exact_mut(ch).enumerate() {
            frame.fill(if (start + i as u64) % PERIOD == 100 { 0.9 } else { 0.0 });
        }
    });
    let t0 = Instant::now();
    let mut ba = FakeBackend::new(rate, src);
    ba.t0 = Some(t0);
    ba.wake_jitter_us = 300;
    ba.in_buffer = buffer;
    ba.out_buffer = buffer;
    let mut bb = FakeBackend::silence(rate);
    bb.in_buffer = buffer;
    bb.out_buffer = buffer;
    bb.t0 = Some(t0);
    bb.out_phase_us = 700;
    bb.wake_jitter_us = 300;
    bb.seed = 3;
    let phase = bb.out_phase_us as f64 / 1e6;
    let origin = bb.sink_origin.clone();
    let (a, b, _p, sink_b) = connect_pair(cfg, ba, bb, None);
    std::thread::sleep(Duration::from_secs(seconds));
    let (sa, sb) = (a.stats(), b.stats());
    let js = b.peer_jitter_stats()[0].1;
    let out = sink_b.lock().clone();
    drop(a);
    drop(b);
    let origin = origin.load(Ordering::SeqCst) as f64;
    let r = rate as f64;
    let frames = out.as_chunks::<2>().0;
    let mut lat = Vec::new();
    let mut last_k = None;
    let mut j = 0;
    while j < frames.len() {
        if frames[j][0] > 0.3 {
            // 300프레임 안의 최댓값 = 임펄스 도착
            let end = (j + 300).min(frames.len());
            let jm = (j..end).max_by(|&a, &b| frames[a][0].total_cmp(&frames[b][0])).unwrap_or(j);
            let t_play = phase + (origin + jm as f64) / r;
            let k = ((t_play * r - 100.0) / PERIOD as f64).floor() as i64;
            // 연결·버퍼링 안정화 뒤(3초 이후)만
            if k >= 0 && last_k != Some(k) && t_play > 3.0 {
                let t_cap = (k as f64 * PERIOD as f64 + 100.0) / r;
                lat.push((t_play - t_cap) * 1000.0);
                last_k = Some(k);
            }
            j = end;
        } else {
            j += 1;
        }
    }
    (lat, sa, sb, js)
}

/// P2-17e 측정: 44.1kHz 가짜 장치 A→B 종단 지연, 리샘플러 품질 저지연 ↔ 고음질(같은 실행에서 교차 `RESAMPLE_AB_ROUNDS`회).
/// 고음질은 입력(A)·출력(B) 두 단계 필터 지연(≈ 1.44 + 1.32ms)만큼 늘어야 하고, 그 증가분이 `estLatencyMs`에도 보여야 한다.
/// 실행: `cargo test --release --test loopback resample_quality_44k_latency_ab -- --ignored --nocapture`
#[test]
#[ignore = "realtime: 결정적 짝 band_dsp resample::tests::{frequency_response_table, filter_delay_matches_resampler}"]
fn resample_quality_44k_latency_ab() {
    use band_dsp::config::ResampleQuality;
    let _g = RT_LOCK.lock();
    let rounds: usize = std::env::var("RESAMPLE_AB_ROUNDS").ok().and_then(|v| v.parse().ok()).unwrap_or(1);
    for (buf, frame_ms) in [(128u32, 2.5f32), (441, 5.0)] {
        let mut means = [Vec::new(), Vec::new()];
        for _ in 0..rounds {
            for (i, q) in [ResampleQuality::LowLatency, ResampleQuality::HighQuality].into_iter().enumerate() {
                let cfg = EngineConfig { codec: CodecKind::Pcm16, resample_quality: Some(q), ..config(buf, frame_ms) };
                let (lat, sa, sb, js) = link_impulse_latency_at(cfg, 8, 44_100, Some(buf as usize));
                assert!(lat.len() >= 10, "임펄스 검출 {}", lat.len());
                let mean = lat.iter().sum::<f64>() / lat.len() as f64;
                let rs = sb.resampler.expect("44.1k 장치면 resampler 통계");
                assert_eq!(rs.quality, q);
                println!(
                    "44.1k 버퍼 {buf} · {frame_ms}ms {q:?}: 종단 평균 {mean:.2}ms (범위 {:.2}..{:.2}, n={}), A est {:.2} B est {:.2}, 필터 지연 입 {:.2} 출 {:.2}ms, B bufferMs {:.2} wallBufferMs {:.2}, 은닉 {}, xruns A {} B {}",
                    lat.iter().cloned().fold(f64::MAX, f64::min),
                    lat.iter().cloned().fold(0.0, f64::max),
                    lat.len(),
                    sa.est_latency_ms,
                    sb.est_latency_ms,
                    rs.in_delay_ms,
                    rs.out_delay_ms,
                    js.buffer_ms,
                    js.wall_buffer_ms,
                    js.concealed,
                    sa.xruns,
                    sb.xruns
                );
                means[i].push((mean, sb.est_latency_ms as f64, js.buffer_ms as f64, (sa.xruns + sb.xruns) as f64));
            }
        }
        // 회차 중앙값(짝수 회차면 가운데 둘의 평균): 한 회차의 xrun·재버퍼(깊이 +3ms)가 평균을 끌지 않게
        type Row = (f64, f64, f64, f64);
        let median = |v: &[Row], f: fn(&Row) -> f64| {
            let mut x: Vec<f64> = v.iter().map(f).collect();
            x.sort_by(f64::total_cmp);
            let m = x.len() / 2;
            if x.len().is_multiple_of(2) { (x[m - 1] + x[m]) / 2.0 } else { x[m] }
        };
        let (lo, hi) = (median(&means[0], |m| m.0), median(&means[1], |m| m.0));
        let (elo, ehi) = (median(&means[0], |m| m.1), median(&means[1], |m| m.1));
        let (blo, bhi) = (median(&means[0], |m| m.2), median(&means[1], |m| m.2));
        let (xlo, xhi) = (median(&means[0], |m| m.3), median(&means[1], |m| m.3));
        // 지터 버퍼 깊이 차(xrun·재버퍼로 회차마다 달라짐)를 뺀 차 = 리샘플러가 더한 지연
        let adj = (hi - lo) - (bhi - blo);
        println!(
            "44.1k 버퍼 {buf} · {frame_ms}ms(회차 중앙값): 저지연 {lo:.2}ms → 고음질 {hi:.2}ms (차 {:+.2}ms, bufferMs 차 {:+.2} 뺀 차 {adj:+.2}ms), estLatencyMs 차 {:+.2}ms, xruns(A+B) 저지연 {xlo} 고음질 {xhi}",
            hi - lo,
            bhi - blo,
            ehi - elo
        );
        // #229 realtime 실패(디버그 빌드에서 rubato sinc가 최적화 없이 돌아 스테이지당 1코어 ~10%, xrun 93~313·bufferMs ~20ms)의
        // 회귀 검사: 고음질이 저지연보다 xrun을 눈에 띄게 더 내면 안 된다(디버그 빌드에서는 저지연도 2.5ms에서 몇 번 낸다).
        assert!(xhi <= xlo + 10.0, "고음질 xrun {xhi} > 저지연 {xlo} + 10 — 리샘플러 비용으로 워커가 마감을 놓침(rubato opt-level 확인)");
        // estLatencyMs는 두 단계 필터 지연 차를 그대로 더한다(결정적)
        assert!((ehi - elo - 2.61).abs() < 0.1, "est 차 {:.2}", ehi - elo);
        // 실측 차: 필터 지연 차(≈2.6ms)보다 작을 수 있다 — 출력 장치 버퍼 격자(441 = 10ms)에 맞춰 재생되므로 늘어난 지연 일부가
        // 기존 격자 여유에 흡수된다(측정: 128·2.5ms +2.2~2.6ms, 441·5ms +0.9~1.2ms, 흡수 정도가 회차마다 다르다). 늘기는 해야 하고
        // (하한 0.3ms — #229 리뷰 L2: 441에서 +0.86ms 실행이 있었다) 필터 지연 차 + 2ms를 넘지 않는다(디버그 빌드 xrun 회차 흔들림 —
        // 로컬 디버그 +2.6~3.6ms). 지터 버퍼 깊이 차는 뺀다. 고친 버그는 +5.9~17ms였다.
        assert!(adj > 0.3 && adj < ehi - elo + 2.0, "종단 차(bufferMs 차 뺌) {adj:.2}ms, 그대로 {:.2}ms", hi - lo);
    }
}

#[test]
#[ignore = "realtime: 결정적 짝 est_latency_budget_table(estLatencyMs ≤ 8), engine::worker::tests::callback_mix_sim_mirrors_realtime_*"]
fn link_end_to_end_latency_128_2_5ms() {
    let _g = RT_LOCK.lock();
    // GOAL 1절 ASIO 기준 설정(128샘플 / 2.5ms 프레임)을 가짜 장치로. PCM16이라 임펄스가 코덱에 뭉개지지 않는다.
    let cfg = EngineConfig { codec: CodecKind::Pcm16, ..config(128, 2.5) };
    let (lat, sa, sb, js) = link_impulse_latency(cfg, 8);
    assert!(lat.len() >= 10, "임펄스 검출 {}", lat.len());
    let mean = lat.iter().sum::<f64>() / lat.len() as f64;
    let (lo, hi) = (lat.iter().cloned().fold(f64::MAX, f64::min), lat.iter().cloned().fold(0.0, f64::max));
    println!(
        "종단 지연 128/2.5ms: 평균 {mean:.2}ms (범위 {lo:.2}..{hi:.2}, n={}), A estLatencyMs {:.2}, B estLatencyMs {:.2}, B bufferMs {:.2} (목표 {:.2}), B playoutMs {:.2}, B concealed {}, xruns A {} B {}",
        lat.len(),
        sa.est_latency_ms,
        sb.est_latency_ms,
        js.buffer_ms,
        js.target_ms,
        sb.peers[0].playout_ms,
        js.concealed,
        sa.xruns,
        sb.xruns
    );
    // 송신 큐 지연(P1-3): 워커 경로(프레임 생성 → PCM16 인코딩 → 암호화 → send_to)가 통계로 나온다
    let sq = sa.send_queue.expect("네트워크가 있으면 sendQueue가 있다");
    println!("A sendQueue: p50 {:.3}ms p99 {:.3}ms max {:.3}ms ({}패킷), A qos {:?}", sq.p50_ms, sq.p99_ms, sq.max_ms, sq.packets, sa.qos);
    assert!(sq.packets > 0 && sq.p50_ms < 2.5, "{sq:?}");
    assert!(sa.qos.as_ref().is_some_and(|q| q.ip_tos), "{:?}", sa.qos);
    // GOAL 1절: ASIO 128샘플 / 2.5ms 프레임에서 estLatencyMs ≤ 8ms(입력 2.67 + 프레임 2.5 + 출력 2.67 = 7.83).
    // 콜백 구동 믹스 전에는 출력 링(≈ 장치 버퍼 + 청크) 때문에 11.8ms였다.
    assert!(sb.est_latency_ms <= 8.0, "estLatencyMs {:.2} > 8", sb.est_latency_ms);
    assert!(sb.device_period_ms > 2.6 && sb.device_period_ms < 2.7, "devicePeriodMs {}", sb.device_period_ms);
    assert_eq!(sb.backend, "fake");
    // 지연이 통계 밖으로 숨지 않는다: 실측 종단 지연(공유 클럭) ≤ estLatencyMs(송신 입력+프레임, 수신 출력)
    // + bufferMs(소스 링 포함 수신 버퍼) + 1ms(루프백 망·스케줄링). 소스 링이 bufferMs 밖에 있으면 이 검사가 깨진다.
    assert!(
        mean <= sb.est_latency_ms as f64 + js.buffer_ms as f64 + 1.0,
        "종단 지연 {mean:.2}ms > est {:.2} + bufferMs {:.2} + 1",
        sb.est_latency_ms,
        js.buffer_ms
    );
    // playoutMs(벽시계 버퍼 + 출력 버퍼)는 종단 지연의 수신측 몫이다: 종단 − playout = 송신측(입력 대기 + 프레임) 이하.
    let send_side = mean - sb.peers[0].playout_ms as f64;
    assert!(send_side > 0.0 && send_side <= 2.67 + 2.5 + 1.0, "송신측 몫 {send_side:.2}ms");
    assert!(js.concealed <= 1, "지터 없는 링크에서 은닉 {}", js.concealed);
}

#[test]
fn device_lost_is_reported() {
    let _g = RT_LOCK.lock();
    // 1) 비치명 스트림 에러만으로는 장치 분실이 아니다(콜백은 계속 돈다)
    let mut backend = FakeBackend::silence(48_000);
    backend.error_after = Some(Duration::from_millis(300));
    let mut e = Engine::start(config(128, 5.0), Arc::new(backend), Arc::new(MixControls::default()), None).unwrap();
    assert!(wait_until(HANG, || e.stats().stream_errors >= 1), "스트림 에러가 보고되지 않음");
    let s = e.stats();
    e.stop();
    assert_eq!(s.stream_errors, 1);
    assert!(!s.device_lost && s.running, "{s:?}");

    // 2) 콜백이 멈추면(장치 분리) deviceLost=true, running=false → 프론트의 기존 엔진 정지 감지가 동작(PR #5 M-2)
    let mut backend = FakeBackend::silence(48_000);
    backend.halt_after = Some(Duration::from_millis(400));
    let mut e = Engine::start(config(128, 5.0), Arc::new(backend), Arc::new(MixControls::default()), None).unwrap();
    assert!(e.stats().running);
    assert!(wait_until(HANG, || e.stats().device_lost), "콜백이 멈췄는데 deviceLost가 서지 않음");
    let s = e.stats();
    e.stop();
    assert!(s.device_lost, "{s:?}");
    assert!(!s.running, "장치를 잃으면 running=false");
    let j = serde_json::to_string(&s).unwrap();
    assert!(j.contains("\"deviceLost\":true") && j.contains("\"running\":false"));
}

/// P1-11: 드라이버 리셋 요청(ASIO `kAsioResetRequest` 흉내, 연달아 3번) → 엔진이 한 번으로 합쳐 `deviceReset`·`deviceLost`를
/// 보고(콜백은 계속 돌아도) → 프론트처럼 같은 peer id로 엔진만 다시 열고 상대와 descriptor를 다시 교환 → 다시 연결되고
/// 상대 소리(사인)가 새 엔진 출력에 다시 나온다. 다시 연 엔진은 리셋 요청이 없으면 `deviceReset`이 꺼져 있다.
#[test]
fn device_reset_request_restarts_engine_and_peer_audio_resumes() {
    let _g = RT_LOCK.lock();
    let cfg = config(128, 5.0);
    let mut reset_backend = FakeBackend::silence(48_000);
    reset_backend.reset_after = Some((Duration::from_millis(300), 3));
    let (a, mut b, _p, _sink_b) = connect_pair(cfg.clone(), sine_backend(), reset_backend, None);
    assert!(wait_until(HANG, || b.stats().device_reset), "리셋 요청이 deviceReset으로 서지 않음");
    let s = b.stats();
    assert!(s.device_reset && s.device_lost && !s.running && !s.stream_failed, "{s:?}");
    let j = serde_json::to_string(&s).unwrap();
    assert!(j.contains("\"deviceReset\":true") && j.contains("\"deviceLost\":true"), "{j}");
    // 장치만 다시 열면 된다: 네트워크(피어 연결)는 그대로 살아 있다
    assert!(s.peers.iter().all(|p| p.state == PeerStateKind::Connected), "{:?}", s.peers);
    // 리셋을 보낸 쪽은 A와 무관하다: A는 계속 정상
    assert!(a.stats().running && !a.stats().device_reset);

    // 프론트의 "엔진만 다시 시작"(performSession.recoverFromDeviceLoss)과 같은 순서: 정지 → 같은 설정·같은 id로 시작 → descriptor 재교환
    b.stop();
    let fresh = FakeBackend::silence(48_000);
    let sink_b2 = fresh.sink.clone();
    let b2 = Engine::start(cfg, Arc::new(fresh), Arc::new(MixControls::default()), Some(("bob".into(), test_net()))).unwrap();
    a.remove_peer("bob").unwrap();
    a.add_peer("bob".into(), &with_candidate(b2.descriptor().unwrap(), local_addr(&b2))).unwrap();
    b2.add_peer("alice".into(), &with_candidate(a.descriptor().unwrap(), local_addr(&a))).unwrap();
    assert!(wait_connected(&b2, HANG), "다시 연 엔진이 상대와 연결되지 않음");
    assert!(wait_connected(&a, HANG), "상대가 다시 연 엔진과 연결되지 않음");
    let mut rms = 0.0;
    assert!(
        wait_until(HANG, || {
            rms = tail_rms_after(&sink_b2, 0, 2400).map_or(0.0, |(l, _)| l);
            rms > 0.2
        }),
        "다시 연 엔진에서 상대 소리가 나오지 않음(rms {rms:.3}, 사인 0.354)"
    );
    let s2 = b2.stats();
    assert!(s2.running && !s2.device_reset && !s2.device_lost, "{s2:?}");
}

#[test]
fn worker_init_failure_fails_start() {
    let _g = RT_LOCK.lock();
    // 장치가 지원 범위 밖 레이트를 보고하면 Worker::new가 실패하고 engine_start가 에러를 돌려준다(PR #5 L-6)
    let backend = FakeBackend::new(4_000, Arc::new(|_, _, buf: &mut [f32]| buf.fill(0.0)));
    let r = Engine::start(config(128, 5.0), Arc::new(backend), Arc::new(MixControls::default()), None);
    let err = r.err().unwrap_or_default();
    assert_eq!(Code::of(&err), Some(Code::DeviceRateUnsupported), "{err}");
}

/// 192 kHz 초과 장치는 시작을 거절하고, 장치 설정을 192 kHz 이하로 바꾸라고 알린다(#309 M1 — 링 크기가 상한 레이트에서 나온다).
/// 상한 그대로(192 kHz)는 받는다.
#[test]
fn device_rate_above_max_is_rejected_with_guidance() {
    let _g = RT_LOCK.lock();
    let silent = || Arc::new(|_: u64, _: usize, buf: &mut [f32]| buf.fill(0.0));
    let r = Engine::start(config(128, 5.0), Arc::new(FakeBackend::new(384_000, silent())), Arc::new(MixControls::default()), None);
    let err = r.err().unwrap_or_default();
    assert_eq!(Code::of(&err), Some(Code::DeviceRateUnsupported), "{err}");
    assert!(err.contains("384000Hz") && err.contains("192kHz 이하로"), "{err}");
    let e = Engine::start(config(128, 5.0), Arc::new(FakeBackend::new(192_000, silent())), Arc::new(MixControls::default()), None);
    assert!(e.is_ok_and(|e| e.stats().running), "192 kHz 장치는 받는다");
}

#[test]
#[ignore = "realtime: 결정적 짝 engine::worker::tests::callback_mix_sim_output_stalls_do_not_accumulate_latency"]
fn output_underruns_do_not_accumulate_latency() {
    let _g = RT_LOCK.lock();
    // PR #5 H-1 회귀: 수신측 출력 콜백이 1초마다 8ms 멈췄다 몰아서 따라잡는다(CPU 스파이크) → 매번 출력 언더런.
    // 이전 구현은 소비 카운터 결손이 0.5ms/s로만 회복되어 실제 지연이 30초에 +54ms까지 몰래 늘었다.
    let ba = sine_backend();
    let mut bb = FakeBackend::silence(48_000);
    bb.out_stall = Some((Duration::from_secs(1), Duration::from_millis(8)));
    let (a, b, _p, _sink) = connect_pair(config(128, 5.0), ba, bb, None);
    let mut trace = Vec::new();
    let t0 = Instant::now();
    while t0.elapsed() < Duration::from_secs(20) {
        std::thread::sleep(Duration::from_millis(500));
        let s = b.stats();
        let js = b.peer_jitter_stats()[0].1;
        trace.push((t0.elapsed().as_secs_f64(), js.buffer_ms, js.wall_buffer_ms, s.peers[0].playout_ms, js.target_ms));
    }
    let st = b.stats();
    let js = b.peer_jitter_stats()[0].1;
    drop(a);
    drop(b);
    let mean = |from: f64, to: f64, f: fn(&(f64, f32, f32, f32, f32)) -> f32| {
        let v: Vec<f32> = trace.iter().filter(|t| t.0 >= from && t.0 < to).map(f).collect();
        v.iter().sum::<f32>() / v.len().max(1) as f32
    };
    let (wall_early, wall_late) = (mean(4.0, 8.0, |t| t.2), mean(15.0, 20.5, |t| t.2));
    let (clk_late, play_late) = (mean(15.0, 20.5, |t| t.1), mean(15.0, 20.5, |t| t.3));
    println!(
        "출력 언더런 반복: xruns {}, 벽시계 버퍼 4~8s {wall_early:.1}ms → 15~20s {wall_late:.1}ms, 클럭 기준 bufferMs {clk_late:.1}ms, playoutMs {play_late:.1}ms, 목표 {:.1}ms, 순증 보정 {} 샘플",
        st.xruns,
        js.target_ms,
        js.samples_inserted as i64 - js.samples_dropped as i64
    );
    assert!(st.xruns >= 10, "테스트가 언더런을 실제로 일으켜야 함: {}", st.xruns);
    assert!((wall_late - wall_early).abs() < 3.0, "실제 지연 누적: {wall_early:.1} → {wall_late:.1}ms");
    assert!((wall_late - js.target_ms).abs() < 5.0, "실제 지연이 목표 근처: {wall_late:.1} vs {:.1}", js.target_ms);
    // 클럭 기준 깊이(bufferMs)와 벽시계 실측이 어긋나지 않아야 숨은 누적이 없다
    assert!((clk_late - wall_late).abs() < 3.0, "bufferMs {clk_late:.1} vs 실측 {wall_late:.1}");
    assert!(play_late > wall_late, "playoutMs는 출력 경로를 포함");
}

// ============================================================================
// 커맨드 계층(H3), 수명
// ============================================================================

#[test]
fn manager_stays_responsive_while_starting() {
    let _g = RT_LOCK.lock();
    // 장치 열기를 문으로 붙잡는다(벽시계 open_delay 대신): 문이 닫혀 있는 동안은 확실히 "시작 중"이다.
    let gate = OpenGate::closed();
    let mut backend = FakeBackend::silence(48_000);
    backend.open_gate = Some(gate.clone());
    let m = Arc::new(EngineManager::new(Arc::new(backend), test_net()));
    let m2 = m.clone();
    let starter = std::thread::spawn(move || m2.start(config(128, 5.0), "me".into()));
    assert!(gate.wait_entered(1, HANG), "장치 열기에 들어가지 않음");
    assert!(m.is_starting());
    // 시작 중에도 다른 커맨드는 응답한다(락을 쥔 채 블로킹하지 않음). 막히면 문이 닫혀 있어 끝나지 않으므로 상한으로 판정.
    let m3 = m.clone();
    let (s, err) = within(HANG, move || (m3.stats(), m3.with_engine(|_| Ok(())).unwrap_err())).expect("시작 중 stats/with_engine이 막힘");
    assert!(m.is_starting(), "문이 닫혀 있으므로 아직 시작 중");
    assert!(!s.running);
    assert!(err.contains("시작 중"), "{err}");
    gate.release();
    let desc = starter.join().unwrap().unwrap();
    assert!(desc.ssrc != 0 || !desc.key.is_empty());
    assert!(m.stats().running);

    // 시작 중 stop → 그 시작은 취소된다
    gate.close();
    let m3 = m.clone();
    let starter = std::thread::spawn(move || m3.start(config(128, 5.0), "me".into()));
    assert!(gate.wait_entered(2, HANG), "두 번째 시작이 장치 열기에 들어가지 않음");
    m.stop();
    gate.release();
    let r = starter.join().unwrap();
    assert_eq!(r.err().as_deref().and_then(Code::of), Some(Code::EngineStartCancelled), "취소되어야 함");
    assert!(!m.stats().running, "stop 이후 엔진이 남으면 안 됨");
}

#[test]
fn stop_then_start_during_slow_start_is_serialized() {
    let _g = RT_LOCK.lock();
    // PR #5 M-4: 장치 열기가 느린 시작 중에 stop → 곧바로 start. 장치는 배타라 동시에 열면 실패한다.
    // 새 시작은 이전 시작이 끝나 장치를 놓을 때까지 기다려야 하고, 결국 엔진이 하나 살아 있어야 한다.
    // 느린 장치 열기는 문(OpenGate)으로 만든다: 순서를 벽시계가 아니라 문과 시작 세대로 고정한다.
    let gate = OpenGate::closed();
    let mut backend = FakeBackend::silence(48_000);
    backend.open_gate = Some(gate.clone());
    backend.exclusive = Some(Arc::new(AtomicBool::new(false)));
    let m = Arc::new(EngineManager::new(Arc::new(backend), test_net()));
    let m1 = m.clone();
    let first = std::thread::spawn(move || m1.start(config(128, 5.0), "me".into()));
    assert!(gate.wait_entered(1, HANG), "첫 시작이 장치 열기에 들어가지 않음");
    m.stop();
    let g0 = m.start_generation();
    let m2 = m.clone();
    let second = std::thread::spawn(move || m2.start(config(128, 5.0), "me".into()));
    // 두 번째 start가 들어왔다(세대 증가). 첫 시작은 아직 장치를 쥔 채 문에 붙잡혀 있다 — 직렬화가 깨졌다면
    // 두 번째는 배타 장치 열기에 실패한다.
    assert!(wait_until(HANG, || m.start_generation() > g0), "두 번째 start가 들어오지 않음");
    gate.release();
    let r1 = first.join().unwrap();
    let r2 = second.join().unwrap();
    assert_eq!(r1.err().as_deref().and_then(Code::of), Some(Code::EngineStartCancelled), "첫 시작은 취소");
    assert!(r2.is_ok(), "두 번째 시작은 장치 사용 중 없이 성공해야 함: {r2:?}");
    assert!(m.stats().running);
    // 연속 start 두 번(설정 변경 연타)도 마지막 하나만 남는다
    gate.close();
    let n = gate.entered();
    let m3 = m.clone();
    let a = std::thread::spawn(move || m3.start(config(256, 5.0), "me".into()));
    assert!(gate.wait_entered(n + 1, HANG), "a가 장치 열기에 들어가지 않음");
    let g1 = m.start_generation();
    let m4 = m.clone();
    let b = std::thread::spawn(move || m4.start(config(128, 2.5), "me".into()));
    assert!(wait_until(HANG, || m.start_generation() > g1), "b가 들어오지 않음");
    gate.release();
    let (ra, rb) = (a.join().unwrap(), b.join().unwrap());
    assert!(ra.is_err() && rb.is_ok(), "{ra:?} / {rb:?}");
    assert!(m.stats().running);
    m.stop();
}

#[test]
fn test_mode_restores_monitor_setting() {
    let _g = RT_LOCK.lock();
    let m = EngineManager::new(Arc::new(FakeBackend::silence(48_000)), test_net());
    assert!(!m.controls().monitor_enabled.load(Ordering::Relaxed));
    m.start_monitor_only(config(128, 5.0)).unwrap();
    assert!(m.controls().monitor_enabled.load(Ordering::Relaxed), "테스트 모드는 모니터를 켬");
    m.stop_monitor_only();
    assert!(!m.controls().monitor_enabled.load(Ordering::Relaxed), "끝나면 원래 값(꺼짐)으로 복원(리뷰 L4)");
    // 테스트 모드에서 바로 실제 세션으로 넘어가도 복원
    m.start_monitor_only(config(128, 5.0)).unwrap();
    m.start(config(128, 5.0), "me".into()).unwrap();
    assert!(!m.controls().monitor_enabled.load(Ordering::Relaxed));
    m.stop();
}

#[test]
fn repeated_start_stop_joins_threads() {
    let _g = RT_LOCK.lock();
    let controls = Arc::new(MixControls::default());
    for i in 0..5 {
        let backend = FakeBackend::silence(48_000);
        let sink = backend.sink.clone();
        let mut e = Engine::start(
            config(128, 5.0),
            Arc::new(backend),
            controls.clone(),
            if i % 2 == 0 { Some((format!("p{i}"), test_net())) } else { None },
        )
        .unwrap();
        e.subscribe_mix(Box::new(|_| {})).unwrap();
        // 콜백이 실제로 돈 뒤에 정지한다(고정 sleep 대신 출력 진행량)
        assert!(wait_until(HANG, || sink.lock().len() >= 128 * 2 * 4), "콜백이 돌지 않음");
        // 정지(join)가 끝나야 한다. 상한은 행 감지용.
        within(HANG, move || {
            e.stop();
            e.stop(); // 멱등
        })
        .expect("정지가 끝나지 않음(스레드 join 행)");
    }
}

#[test]
fn test_mode_monitor_passthrough() {
    let _g = RT_LOCK.lock();
    let controls = Arc::new(MixControls::default());
    controls.monitor_enabled.store(true, Ordering::Relaxed);
    let backend = sine_backend();
    let sink = backend.sink.clone();
    let mut e = Engine::start(config(128, 5.0), Arc::new(backend), controls, None).unwrap();
    // 모니터 출력에 입력 사인이 원래 크기로 나온다: 50ms 창 RMS가 진폭/√2 근처인 구간이 나올 때까지
    // (고정 sleep·마지막 0.5초 RMS 대신 — 시작 지연·xrun 구멍과 무관).
    let want = SINE_AMP / 2f32.sqrt();
    let mut rms = 0.0;
    let ok = wait_until(HANG, || {
        rms = tail_rms_after(&sink, 0, 2400).map_or(0.0, |(l, _)| l);
        (rms - want).abs() < 0.05
    });
    let s = e.stats();
    e.stop();
    println!("모니터 모드: rms {rms:.3}, estLatencyMs {:.1}, xruns {}", s.est_latency_ms, s.xruns);
    assert!(ok, "모니터 출력 rms {rms}");
    assert!(s.est_latency_ms < 25.0, "로컬 지연 {}", s.est_latency_ms);
}

#[test]
fn input_mute_silences_monitor_and_tap_but_keeps_meter() {
    let _g = RT_LOCK.lock();
    let controls = Arc::new(MixControls::default());
    controls.monitor_enabled.store(true, Ordering::Relaxed);
    controls.input_muted.store(true, Ordering::Relaxed);
    let backend = sine_backend();
    let sink = backend.sink.clone();
    let mut e = Engine::start(config(128, 5.0), Arc::new(backend), controls.clone(), None).unwrap();
    let tap_energy = Arc::new(Mutex::new((0usize, 0f64)));
    let te = tap_energy.clone();
    e.subscribe_mix(Box::new(move |bytes| {
        assert_eq!(bytes.len() % 4, 0);
        let mut g = te.lock();
        for b in bytes.as_chunks::<4>().0 {
            let v = f32::from_le_bytes(*b) as f64;
            g.1 += v * v;
        }
        g.0 += bytes.len() / 4;
    }))
    .unwrap();
    // 고정 sleep 대신 진행량으로 기다린다(P3-0a): 뮤트 상태로 출력 0.5초분(24000프레임)과 탭 샘플이 쌓이고,
    // 입력 미터가 입력 사인 RMS를 보일 때까지. 처음부터 뮤트였으므로 그동안의 출력·탭 전체가 무음이어야 한다.
    let want = SINE_AMP / 2f32.sqrt();
    assert!(wait_until(HANG, || sink.lock().len() >= 48_000 && tap_energy.lock().0 >= 24_000), "출력/탭이 쌓이지 않음");
    let mut level = 0.0;
    let level_ok = wait_until(HANG, || {
        level = e.stats().input_level;
        (level - want).abs() < 0.03
    });
    let muted_len = sink.lock().len();
    let muted_rms = {
        let out = sink.lock();
        let all = &out[..muted_len];
        (all.iter().map(|x| x * x).sum::<f32>() / all.len().max(1) as f32).sqrt()
    };
    let (n, energy) = *tap_energy.lock();
    controls.input_muted.store(false, Ordering::Relaxed);
    let mut unmuted_rms = 0.0;
    let unmuted = wait_until(HANG, || {
        unmuted_rms = tail_rms_after(&sink, muted_len, 2400).map_or(0.0, |(l, _)| l);
        unmuted_rms > 0.3
    });
    e.stop();
    println!("입력 뮤트: 출력 rms {muted_rms:.4}, 탭 rms {:.4}, inputLevel {level:.3} → 해제 후 rms {unmuted_rms:.3}", (energy / n.max(1) as f64).sqrt());
    assert!(muted_rms < 1e-4, "뮤트 중 모니터 출력은 무음");
    assert!(n > 0 && energy < 1e-6, "뮤트 중 믹스 탭도 무음");
    assert!(level_ok, "뮤트 중에도 입력 미터는 동작: inputLevel {level}");
    assert!(unmuted, "뮤트 해제 후 복귀: rms {unmuted_rms}");
}

#[test]
fn peer_pan_and_levels() {
    let _g = RT_LOCK.lock();
    let (a, b, _p, sink_b) = connect_pair(config(128, 5.0), sine_backend(), FakeBackend::silence(48_000), None);
    b.set_peer_gain("alice", 1.0, false, Some(1.0)).unwrap();
    // 고정 sleep 대신(P3-0a): 팬이 적용된 소리(오른쪽 √2 배, 50ms 창)가 나오고 피어 레벨이 설 때까지 기다린다.
    let from = sink_b.lock().len();
    let (mut r, mut peer_level) = (0f32, 0f32);
    let panned = wait_until(HANG, || {
        r = tail_rms_after(&sink_b, from, 2400).map_or(0.0, |(_, r)| r);
        peer_level = b.stats().peers[0].level;
        r > 0.4 && peer_level > 0.25
    });
    assert!(panned, "오른쪽은 √2 배: R rms {r}, 피어 레벨 {peer_level}");
    // 그 뒤 출력 0.5초분(진행량) 동안 왼쪽은 한 번도 새지 않는다(은닉 프레임도 같은 팬).
    let settled = sink_b.lock().len();
    assert!(wait_until(HANG, || sink_b.lock().len() >= settled + 48_000), "출력이 진행하지 않음");
    let st = b.stats();
    let l = {
        let out = sink_b.lock();
        let seg = &out[settled..];
        let n = (seg.len() / 2).max(1) as f32;
        (seg.as_chunks::<2>().0.iter().map(|f| f[0] * f[0]).sum::<f32>() / n).sqrt()
    };
    println!("pan=+1: L rms {l:.4}, R rms {r:.4}, peer level {peer_level:.3}, outputLevel {:.3}", st.output_level);
    assert!(l < 0.01, "오른쪽 끝 팬이면 왼쪽은 무음: {l}");
    assert!((0.0..=1.0).contains(&peer_level), "피어 레벨은 0..1 RMS: {peer_level}");
    assert!((0.0..=1.0).contains(&st.output_level));
    assert!(b.set_peer_gain("nobody", 1.0, false, None).is_err());
    drop(a);
}

/// 관객 PA(P2-30) 끝에서 끝: 방송 믹스(믹스 탭)는 개인 믹서와 따로 움직인다.
/// A(사인) → B(무음 입력). B에서 ① 개인 믹서로 A를 음소거해도 탭은 그대로 ② PA 게인·전체 음량은 탭만 바꾸고 내 귀는 그대로
/// ③ "관객 소리 듣기"를 켜면 개인 음소거와 무관하게 장치 출력이 PA 믹스 ④ 초기화하면 기본값. 임계는 모두 비율(진행량으로 기다림).
#[test]
fn audience_pa_mix_is_independent_of_personal_mix() {
    let _g = RT_LOCK.lock();
    let controls_b = Arc::new(MixControls::default());
    let backend_b = FakeBackend::silence(48_000);
    let sink_b = backend_b.sink.clone();
    let a = Engine::start(config(128, 5.0), Arc::new(sine_backend()), Arc::new(MixControls::default()), Some(("alice".into(), test_net()))).unwrap();
    let mut b = Engine::start(config(128, 5.0), Arc::new(backend_b), controls_b.clone(), Some(("bob".into(), test_net()))).unwrap();
    let (addr_a, addr_b) = (local_addr(&a), local_addr(&b));
    a.add_peer("bob".into(), &with_candidate(b.descriptor().unwrap(), addr_b)).unwrap();
    b.add_peer("alice".into(), &with_candidate(a.descriptor().unwrap(), addr_a)).unwrap();
    assert!(wait_connected(&a, HANG) && wait_connected(&b, HANG), "연결 실패");
    let tap: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::new()));
    let t = tap.clone();
    b.subscribe_mix(Box::new(move |bytes| {
        t.lock().extend(bytes.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)));
    }))
    .unwrap();
    // 지금부터 쌓인 50ms 창의 (탭 L rms, 장치 L rms)이 조건을 만족할 때까지 기다린다.
    let settle = |what: &str, cond: &dyn Fn(f32, f32) -> bool| -> (f32, f32) {
        let (from_tap, from_dev) = (tap.lock().len(), sink_b.lock().len());
        let mut got = (0f32, 0f32);
        let ok = wait_until(HANG, || {
            let (Some((t, _)), Some((d, _))) = (tail_rms_after(&tap, from_tap, 2400), tail_rms_after(&sink_b, from_dev, 2400)) else {
                return false;
            };
            got = (t, d);
            cond(t, d)
        });
        assert!(ok, "{what}: 탭 rms {:.4}, 장치 rms {:.4}", got.0, got.1);
        println!("관객 PA — {what}: 탭 rms {:.4}, 장치 rms {:.4}", got.0, got.1);
        got
    };
    let near = |x: f32, want: f32| (x / want - 1.0).abs() < 0.15;

    // 기본값: 방송 = 내 귀 = A의 사인(0 dB). 기준값(tap0)은 아래 모든 비율의 분모라 정상 상태에서 잡아야 한다 —
    // 탭은 방금 구독해서 첫 50ms 창이 A 소리가 막 들어오는 순간(은닉→실제 소리 크로스페이드)에 걸릴 수 있다.
    // 예전 조건(> 0.25)은 그 창(0.317, 정상 0.354의 90%)을 기준으로 받아들여 뒤 비교가 ±15%를 넘었다(1/15 실패).
    // 그래서 두 창 모두 사인 RMS(진폭/√2)의 ±3% 안일 때까지 기다린다.
    let sine_rms = SINE_AMP / 2f32.sqrt();
    let steady = |x: f32| (x / sine_rms - 1.0).abs() < 0.03;
    let (tap0, dev0) = settle("기본값", &|t, d| steady(t) && steady(d));
    assert!(!b.stats().pa_monitor);

    // ① 개인 믹서로 A를 음소거: 내 귀는 무음, 방송은 그대로(같은 창에서 함께 확인 — 한 창만 은닉에 걸려도 다시 잰다)
    b.set_peer_gain("alice", 1.0, true, None).unwrap();
    settle("개인 음소거", &|t, d| d < 1e-3 && near(t, tap0));
    // paLevel은 콜백 한 번(128프레임)의 RMS라 한 번 읽으면 은닉 콜백에 걸릴 수 있다 — 맞을 때까지 기다린다.
    let mut pa_level = 0.0;
    assert!(
        wait_until(HANG, || {
            pa_level = b.stats().pa_level;
            near(pa_level, tap0)
        }),
        "paLevel {pa_level} = 방송 믹스 레벨 {tap0}"
    );
    assert!(b.stats().output_level < 1e-3);

    // ② PA 게인 0.5 → 방송 절반, 전체 음량 0.5 → 다시 절반. 내 귀는 계속 무음(개인 음소거 그대로)
    b.set_pa_gain("alice", 0.5, false, None).unwrap();
    settle("PA 게인 0.5", &|t, d| near(t, tap0 * 0.5) && d < 1e-3);
    controls_b.pa_master.store(0.5);
    settle("PA 전체 음량 0.5", &|t, d| near(t, tap0 * 0.25) && d < 1e-3);

    // ③ 관객 소리 듣기: 개인 음소거와 무관하게 장치 출력 = 방송 믹스
    controls_b.pa_monitor.store(true, Ordering::Relaxed);
    settle("듣는 중", &|t, d| near(t, tap0 * 0.25) && near(d, tap0 * 0.25));
    assert!(b.stats().pa_monitor);
    // PA에서 음소거하면 방송도, 듣는 중인 내 귀도 무음
    b.set_pa_gain("alice", 1.0, true, None).unwrap();
    settle("PA 음소거(듣는 중)", &|t, d| t < 1e-3 && d < 1e-3);
    assert!(b.set_pa_gain("nobody", 1.0, false, None).is_err(), "모르는 피어");

    // ④ 초기화: PA 기본값 + 듣는 중 끔 → 방송은 처음과 같고 내 귀는 개인 음소거 그대로 무음
    controls_b.reset_pa();
    b.reset_peer_pa();
    settle("초기화", &|t, d| near(t, tap0) && d < 1e-3);
    assert!(!b.stats().pa_monitor);
    // 개인 음소거를 풀면 내 귀도 돌아온다
    b.set_peer_gain("alice", 1.0, false, None).unwrap();
    settle("개인 음소거 해제", &|t, d| near(t, tap0) && near(d, dev0));
    drop(a);
}

/// 관객 PA(P2-30): 피어를 붙일 때 PA 처음 값을 같이 넘기면(`add_peer_with_pa`) 그 피어는 기본값(0 dB)으로 방송에 나간 적이 없다 —
/// 붙이기 전부터 탭을 구독해 두고, PA 음소거로 붙인 피어의 소리가 내 귀에는 들리는 동안 탭은 처음부터 끝까지 무음인지 본다.
/// 같은 id로 다시 붙이면(값 없이) 옛 PA 값을 잇고, 값을 넘기면 그 값이 이긴다.
#[test]
fn peer_attached_with_initial_pa_never_leaks_at_default() {
    let _g = RT_LOCK.lock();
    let backend_b = FakeBackend::silence(48_000);
    let sink_b = backend_b.sink.clone();
    let a = Engine::start(config(128, 5.0), Arc::new(sine_backend()), Arc::new(MixControls::default()), Some(("alice".into(), test_net()))).unwrap();
    let mut b = Engine::start(config(128, 5.0), Arc::new(backend_b), Arc::new(MixControls::default()), Some(("bob".into(), test_net()))).unwrap();
    // (샘플 수, 가장 큰 절댓값): 구독은 피어를 붙이기 전에
    let tap = Arc::new(Mutex::new((0usize, 0f32)));
    let t = tap.clone();
    b.subscribe_mix(Box::new(move |bytes| {
        let mut g = t.lock();
        g.0 += bytes.len() / 4;
        g.1 = bytes.as_chunks::<4>().0.iter().fold(g.1, |m, b| m.max(f32::from_le_bytes(*b).abs()));
    }))
    .unwrap();
    let (addr_a, addr_b) = (local_addr(&a), local_addr(&b));
    let desc_a = with_candidate(a.descriptor().unwrap(), addr_a);
    a.add_peer("bob".into(), &with_candidate(b.descriptor().unwrap(), addr_b)).unwrap();
    b.add_peer_with_pa("alice".into(), &desc_a, None, Some((1.0, true, 0.0))).unwrap();
    assert!(wait_connected(&a, HANG) && wait_connected(&b, HANG), "연결 실패");
    // 내 귀에는 A가 들린다(개인 믹서는 기본값) — 그 뒤로도 0.5초분 더
    let heard = |from: usize| wait_until(HANG, || tail_rms_after(&sink_b, from, 2400).is_some_and(|(l, _)| l > 0.25));
    assert!(heard(0), "A의 소리가 B 장치로 나오지 않음");
    let n0 = tap.lock().0;
    assert!(wait_until(HANG, || tap.lock().0 >= n0 + 48_000), "탭이 진행하지 않음");
    let (n, peak) = *tap.lock();
    assert!(n > 48_000 && peak == 0.0, "PA 음소거로 붙인 피어가 방송에 샜다: 피크 {peak} ({n}샘플)");

    // 같은 id로 다시 붙임(값 없음): 옛 PA 값(음소거)을 잇는다
    b.add_peer("alice".into(), &desc_a).unwrap();
    assert!(wait_connected(&b, HANG));
    let from = sink_b.lock().len();
    assert!(heard(from), "다시 붙인 뒤 A의 소리가 나오지 않음");
    let n1 = tap.lock().0;
    assert!(wait_until(HANG, || tap.lock().0 >= n1 + 24_000));
    assert_eq!(tap.lock().1, 0.0, "다시 붙일 때 PA 값이 기본값으로 돌아갔다");

    // 값을 넘기며 다시 붙임: 넘긴 값이 이긴다 → 방송에 들린다
    b.add_peer_with_pa("alice".into(), &desc_a, None, Some((1.0, false, 0.0))).unwrap();
    assert!(wait_until(HANG, || tap.lock().1 > 0.3), "넘긴 PA 값이 적용되지 않음: 피크 {}", tap.lock().1);
    drop(a);
}

/// 연주자별 레벨 묶음(P2-32) 끝에서 끝: A(1 kHz 사인, 진폭 0.5) → B(무음 입력). B가 레벨을 구독하면 100 ms 묶음에 A가 기대 dB
/// (±1 dB)로, 내 입력은 `peerId: null`로 실린다. 값은 **관객 PA 뒤**다 — PA 게인·전체 음량을 바꾸면 따라 바뀌고 PA 음소거면 0,
/// 개인 믹서로 A를 음소거해도 그대로다. 묶음마다 첫 둘은 건너뛰고 뒤 10묶음의 중앙값으로 본다(설정이 창 중간에 바뀐 묶음·은닉 제외).
#[test]
fn performer_levels_follow_audience_pa_not_personal_mix() {
    let _g = RT_LOCK.lock();
    const AMP: f32 = 0.5;
    let sine_1k: Arc<band_engine::testing::engine::device::fake::SourceFn> = Arc::new(|start: u64, ch: usize, buf: &mut [f32]| {
        for (i, frame) in buf.chunks_exact_mut(ch).enumerate() {
            let t = (start + i as u64) as f64 / 48_000.0;
            frame.fill((t * 1000.0 * std::f64::consts::TAU).sin() as f32 * AMP);
        }
    });
    let controls_b = Arc::new(MixControls::default());
    let a = Engine::start(config(128, 5.0), Arc::new(FakeBackend::new(48_000, sine_1k)), Arc::new(MixControls::default()), Some(("alice".into(), test_net()))).unwrap();
    let mut b = Engine::start(config(128, 5.0), Arc::new(FakeBackend::silence(48_000)), controls_b.clone(), Some(("bob".into(), test_net()))).unwrap();
    let (addr_a, addr_b) = (local_addr(&a), local_addr(&b));
    a.add_peer("bob".into(), &with_candidate(b.descriptor().unwrap(), addr_b)).unwrap();
    b.add_peer("alice".into(), &with_candidate(a.descriptor().unwrap(), addr_a)).unwrap();
    assert!(wait_connected(&a, HANG) && wait_connected(&b, HANG), "연결 실패");

    let got: Arc<Mutex<Vec<MixLevels>>> = Arc::new(Mutex::new(Vec::new()));
    let chunks = Arc::new(AtomicUsize::new(0));
    let subscribe = |b: &mut Engine| {
        let (g, c) = (got.clone(), chunks.clone());
        b.subscribe_mix_with_levels(Box::new(move |_| {
            c.fetch_add(1, Ordering::Relaxed);
        }), Some(Box::new(move |l| g.lock().push(l)))).unwrap();
    };
    subscribe(&mut b);
    let level_of = |l: &MixLevels, peer: Option<&str>| l.levels.iter().find(|x| x.peer_id.as_deref() == peer).map(|x| x.level);
    // 지금부터 12묶음을 기다려 첫 둘을 건너뛴 10묶음의 A 레벨 중앙값(A가 없는 묶음은 0으로 센다).
    let median = |what: &str| -> f32 {
        let from = got.lock().len();
        assert!(wait_until(HANG, || got.lock().len() >= from + 12), "{what}: 레벨 묶음이 오지 않는다");
        let mut v: Vec<f32> = got.lock()[from + 2..from + 12].iter().map(|l| level_of(l, Some("alice")).unwrap_or(0.0)).collect();
        v.sort_by(f32::total_cmp);
        let m = (v[4] + v[5]) / 2.0;
        println!("연주자 레벨 — {what}: 중앙값 {m:.4} ({:+.2} dB re 사인 RMS), 10묶음 {v:.3?}", 20.0 * (m / (AMP / 2f32.sqrt())).max(1e-9).log10());
        m
    };
    let within_1db = |x: f32, want: f32| (20.0 * (x / want).log10()).abs() < 1.0;
    let sine_rms = AMP / 2f32.sqrt();

    // A의 소리가 묶음에 실리기 시작할 때까지(슬롯 배정·지터 버퍼가 차는 구간) 기다린 뒤 잰다
    assert!(wait_until(HANG, || got.lock().last().and_then(|l| level_of(l, Some("alice"))).is_some_and(|x| x > sine_rms * 0.8)), "A가 레벨 묶음에 실리지 않는다");
    let base = median("기본값");
    assert!(within_1db(base, sine_rms), "기본값: {base} ≠ 사인 RMS {sine_rms}");
    // 내 입력은 peerId null로 맨 앞에, 무음이라 0
    let last = got.lock().last().cloned().unwrap();
    assert_eq!(last.levels.first().map(|x| (x.peer_id.clone(), x.level)), Some((None, 0.0)), "{last:?}");
    assert_eq!(last.levels.len(), 2, "{last:?}");

    // 개인 믹서로 A를 음소거·팬: 관객 PA 뒤 값은 그대로
    b.set_peer_gain("alice", 0.3, true, Some(-1.0)).unwrap();
    let personal = median("개인 믹서 음소거");
    assert!(within_1db(personal, sine_rms), "개인 믹서가 레벨을 바꿨다: {personal}");
    // PA 게인 0.5(−6 dB) → 절반, PA 전체 음량 0.5 → 다시 절반
    b.set_pa_gain("alice", 0.5, false, None).unwrap();
    let pa_half = median("PA 게인 0.5");
    assert!(within_1db(pa_half, sine_rms * 0.5), "PA 게인 0.5: {pa_half}");
    controls_b.pa_master.store(0.5);
    let master_half = median("PA 전체 음량 0.5");
    assert!(within_1db(master_half, sine_rms * 0.25), "PA 전체 음량 0.5: {master_half}");
    // PA 음소거 → 0(묶음에는 계속 실린다)
    b.set_pa_gain("alice", 1.0, true, None).unwrap();
    assert_eq!(median("PA 음소거"), 0.0);
    assert!(got.lock().last().is_some_and(|l| level_of(l, Some("alice")) == Some(0.0)), "PA 음소거한 연주자도 0으로 실린다");

    // seq는 0부터 1씩, 묶음은 믹스 청크 5개마다 하나(밀리면 덜 올 수는 있어도 더 오지는 않는다)
    b.unsubscribe_mix();
    let (bundles, n_chunks) = (got.lock().clone(), chunks.load(Ordering::Relaxed));
    assert!(bundles.iter().enumerate().all(|(i, l)| l.seq == i as u32), "seq가 0부터 1씩 늘지 않는다");
    assert!(bundles.len() <= n_chunks / 5 && bundles.len() * 5 * 2 >= n_chunks, "묶음 {}개 / 믹스 청크 {n_chunks}개", bundles.len());
    // 구독을 끊으면 묶음도 멎고, 다시 구독하면 seq 0부터
    got.lock().clear();
    subscribe(&mut b);
    assert!(wait_until(HANG, || got.lock().len() >= 2), "다시 구독한 뒤 묶음이 오지 않는다");
    assert_eq!(got.lock()[..2].iter().map(|l| l.seq).collect::<Vec<_>>(), [0, 1]);
    // 레벨 없이 구독하면(지금까지의 동작) 믹스 청크만 온다: 청크 15개(묶음 3개 몫)가 지나도 묶음은 없다
    let plain = Arc::new(AtomicUsize::new(0));
    let p = plain.clone();
    b.subscribe_mix(Box::new(move |_| {
        p.fetch_add(1, Ordering::Relaxed);
    })).unwrap();
    got.lock().clear();
    assert!(wait_until(HANG, || plain.load(Ordering::Relaxed) >= 15), "믹스 청크가 오지 않는다");
    assert!(got.lock().is_empty(), "레벨을 구독하지 않았는데 묶음이 왔다");
    drop(a);
}

// ============================================================================
// 입장 → 연결·첫 소리(P1-20, GOAL 3-6)
// ============================================================================

/// add_peer 뒤 `connectMs`·`firstAudioMs`가 서고, 연결이 소리보다 먼저다. 한 번 정해진 값은 그대로다(결정적: 임계 ms 없음).
#[test]
fn first_audio_and_connect_ms_reported() {
    let _g = RT_LOCK.lock();
    let (a, b, _p, _sink_b) = connect_pair(config(128, 5.0), sine_backend(), FakeBackend::silence(48_000), None);
    let mut got = (None, None);
    assert!(
        wait_until(HANG, || {
            let s = b.stats();
            let p = &s.peers[0];
            got = (p.connect_ms, p.first_audio_ms);
            got.1.is_some()
        }),
        "firstAudioMs가 서지 않음: {got:?}"
    );
    let (connect, first) = (got.0.expect("connectMs"), got.1.unwrap());
    assert!(connect >= 0.0 && connect <= first, "연결({connect}ms)이 첫 소리({first}ms)보다 먼저");
    // A는 무음 장치가 아니라 B의 무음을 받는다: 무음도 실제 오디오다(은닉이 아님)
    assert!(wait_until(HANG, || a.stats().peers[0].first_audio_ms.is_some()), "A쪽 firstAudioMs가 서지 않음");
    let again = b.stats().peers[0].clone();
    assert_eq!((again.connect_ms, again.first_audio_ms), (Some(connect), Some(first)), "한 번 정한 값은 그대로");
}

/// P2-8b: 상대 송신 프레임(Audio 헤더 frame_code)과 상대 입력 장치 버퍼(Ping 입력 버퍼 블록)가 `PeerStats`에 선다.
/// 양쪽 설정을 다르게 해 각자 **상대** 값을 보는지 확인한다(결정적: 임계 ms 없음, 값은 설정에서 정확히 나온다).
#[test]
fn remote_frame_and_input_buffer_reported() {
    let _g = RT_LOCK.lock();
    let a = Engine::start(config(256, 10.0), Arc::new(sine_backend()), Arc::new(MixControls::default()), Some(("alice".into(), test_net()))).unwrap();
    let b = Engine::start(config(128, 2.5), Arc::new(sine_backend()), Arc::new(MixControls::default()), Some(("bob".into(), test_net()))).unwrap();
    let (addr_a, addr_b) = (local_addr(&a), local_addr(&b));
    a.add_peer("bob".into(), &with_candidate(b.descriptor().unwrap(), addr_b)).unwrap();
    b.add_peer("alice".into(), &with_candidate(a.descriptor().unwrap(), addr_a)).unwrap();
    assert!(wait_connected(&a, HANG) && wait_connected(&b, HANG), "연결 실패");
    let mut got = [(None, None); 2];
    let mut codec = [None; 2];
    let ok = wait_until(HANG, || {
        for (i, e) in [&a, &b].into_iter().enumerate() {
            let s = e.stats();
            got[i] = s.peers.first().map_or((None, None), |p| (p.remote_frame_ms, p.remote_input_buffer_ms));
            codec[i] = s.peers.first().and_then(|p| p.remote_codec_delay_ms);
        }
        got.iter().all(|g| g.0.is_some() && g.1.is_some())
    });
    assert!(ok, "상대 프레임·입력 버퍼가 서지 않음: {got:?}");
    // 가짜 장치 콜백 = 요청 버퍼 크기(48k). µs로 내려 보내므로(정수) 1µs 안.
    let close = |x: Option<f32>, y: f32| x.is_some_and(|x| (x - y).abs() < 0.002);
    assert_eq!(got[1].0, Some(10.0), "B가 보는 A 프레임: {got:?}");
    assert!(close(got[1].1, 256.0 / 48.0), "B가 보는 A 입력 버퍼: {got:?}");
    assert_eq!(got[0].0, Some(2.5), "A가 보는 B 프레임: {got:?}");
    assert!(close(got[0].1, 128.0 / 48.0), "A가 보는 B 입력 버퍼: {got:?}");
    // 둘 다 Opus로 보낸다(`config`): 받은 Audio의 코덱 지연 = 인코더 lookahead. 프레임과 함께 선다
    assert_eq!(codec, [Some(band_dsp::codec::OPUS_DELAY_MS); 2], "상대 코덱 지연");
    // 새 엔진은 입력 단계 전체(장치 버퍼 + 입력 리샘플러)라는 표식을 싣는다
    assert!(a.stats().peers[0].remote_input_includes_resampler && b.stats().peers[0].remote_input_includes_resampler, "입력 단계 표식");
}

/// 상대 코덱 지연은 **받은 Audio의 코덱**을 따른다(리뷰 #384 M1): PCM16으로 보내는 상대는 0, Opus로 보내는 상대는 lookahead(2.5).
/// 한쪽만 PCM16(GOAL 1-1 초저지연 구성의 코덱)으로 두어 값이 늘 2.5로 붙는 버그를 잡는다. 결정적(값은 설정에서 나온다).
#[test]
fn remote_codec_delay_follows_sender_codec() {
    let _g = RT_LOCK.lock();
    let pcm = EngineConfig { codec: CodecKind::Pcm16, ..config(128, 2.5) };
    let a = Engine::start(pcm, Arc::new(sine_backend()), Arc::new(MixControls::default()), Some(("alice".into(), test_net()))).unwrap();
    let b = Engine::start(config(128, 5.0), Arc::new(sine_backend()), Arc::new(MixControls::default()), Some(("bob".into(), test_net()))).unwrap();
    let (addr_a, addr_b) = (local_addr(&a), local_addr(&b));
    a.add_peer("bob".into(), &with_candidate(b.descriptor().unwrap(), addr_b)).unwrap();
    b.add_peer("alice".into(), &with_candidate(a.descriptor().unwrap(), addr_a)).unwrap();
    assert!(wait_connected(&a, HANG) && wait_connected(&b, HANG), "연결 실패");
    // [A가 보는 B(Opus), B가 보는 A(PCM16)]
    let mut codec = [None; 2];
    let ok = wait_until(HANG, || {
        codec = [&a, &b].map(|e| e.stats().peers.first().and_then(|p| p.remote_codec_delay_ms));
        codec.iter().all(|c| c.is_some())
    });
    assert!(ok, "상대 코덱 지연이 서지 않음: {codec:?}");
    assert_eq!(codec, [Some(band_dsp::codec::OPUS_DELAY_MS), Some(0.0)], "[A가 보는 B(Opus), B가 보는 A(PCM16)]");
    // A가 실제로 PCM16으로 보내고 있었는지(자동 Opus 전환이 끼지 않았는지)
    assert_eq!(a.stats().peers[0].tx_codec, Some(CodecKind::Pcm16), "A의 송신 코덱");
    // 값은 머문다: 오디오가 더 흐른 뒤에도 같다
    std::thread::sleep(Duration::from_millis(300));
    let again = [&a, &b].map(|e| e.stats().peers.first().and_then(|p| p.remote_codec_delay_ms));
    assert_eq!(again, codec, "오디오가 더 흐른 뒤");
}

/// 입력 장치가 48kHz가 아니면 Ping으로 알리는 입력 단계 지연에 입력 리샘플러 필터 지연이 들어 있다(입→귀 표시의 상대 몫 —
/// `ear_latency_budget_table`의 "모델 밖" 리샘플러 항). 받는 쪽은 그쪽 통계의 `resampler.inDelayMs`를 더한 값을 본다.
#[test]
fn remote_input_report_includes_input_resampler_delay() {
    let _g = RT_LOCK.lock();
    // A는 44.1kHz 장치(리샘플러 있음), B는 48kHz(없음)
    let (a, b, _p, _sink) = connect_pair(config(128, 5.0), FakeBackend::new(44_100, sine_source()), sine_backend(), None);
    let rs_a = a.stats().resampler.expect("44.1kHz 장치인데 리샘플러 통계가 없다");
    assert!(rs_a.in_delay_ms > 0.5, "입력 리샘플러 지연: {rs_a:?}");
    assert!(b.stats().resampler.is_none(), "48kHz 장치에는 리샘플러가 없다");
    let mut got = [None; 2];
    let ok = wait_until(HANG, || {
        got = [b.stats().peers.first().and_then(|p| p.remote_input_buffer_ms), a.stats().peers.first().and_then(|p| p.remote_input_buffer_ms)];
        got.iter().all(|g| g.is_some())
    });
    assert!(ok, "상대 입력 보고가 서지 않음: {got:?}");
    // µs 정수로 내려 보내고 리샘플러 지연은 µs로 반올림한다 → 2µs 안
    let close = |x: Option<f32>, y: f32| x.is_some_and(|x| (x - y).abs() < 0.003);
    assert!(close(got[0], 128.0 * 1000.0 / 44_100.0 + rs_a.in_delay_ms), "B가 보는 A 입력 단계(버퍼 + 리샘플러 {}): {got:?}", rs_a.in_delay_ms);
    assert!(close(got[1], 128.0 / 48.0), "A가 보는 B 입력 단계(리샘플러 없음): {got:?}");
}

/// GOAL 3-6의 로컬 몫: 루프백 직접 연결에서 add_peer → 첫 소리 ≤ 1초.
#[test]
#[ignore = "realtime: 결정적 짝 first_audio_and_connect_ms_reported, net::peer::tests::connected_at_is_first_connect_only, engine::peer_media::tests::first_audio_recorded_once_relative_to_add"]
fn first_audio_local_direct_within_1s() {
    let _g = RT_LOCK.lock();
    let t_add = Instant::now();
    let (_a, b, _p, sink_b) = connect_pair(config(128, 2.5), sine_backend(), FakeBackend::silence(48_000), None);
    let mut got = (None, None);
    assert!(
        wait_until(HANG, || {
            let s = b.stats();
            let p = &s.peers[0];
            got = (p.connect_ms, p.first_audio_ms);
            got.1.is_some()
        }),
        "firstAudioMs가 서지 않음: {got:?}"
    );
    // 출력에서 처음 사인(|x| > 0.05)이 나온 시점까지(장치 출력 버퍼만큼 엔진 값보다 늦다)
    assert!(wait_until(HANG, || sink_b.lock().iter().any(|x| x.abs() > 0.05)), "B 출력에 소리 없음");
    let heard_wall = t_add.elapsed();
    let (connect, first) = (got.0.unwrap_or(f32::NAN), got.1.unwrap());
    println!("P1-20 로컬 직접: connectMs {connect:.1}, firstAudioMs {first:.1}, 테스트 벽시계(시작 포함 → 출력에서 소리 확인) {heard_wall:?}");
    assert!(first <= 1000.0, "로컬 직접 첫 소리 {first}ms > 1초");
    assert!(connect <= first);
}

// ============================================================================
// 보안(M7 사칭·ssrc 충돌, M8 후보 폭주, M6 경로 고정)
// ============================================================================

#[test]
fn ssrc_squatting_and_forged_packets_do_not_hijack_peer() {
    let _g = RT_LOCK.lock();
    let (a, b, _p, sink_b) = connect_pair(config(128, 5.0), sine_backend(), FakeBackend::silence(48_000), None);
    let desc_a = a.descriptor().unwrap().clone();
    let desc_b = b.descriptor().unwrap().clone();

    // 1) 악의적 C가 A의 ssrc로 descriptor를 보낸다 → B는 받아들이되 A 항목을 지우지 않는다.
    let c_keys = KeyPair::generate();
    let squat = LocalDescriptor {
        ssrc: desc_a.ssrc,
        key: LocalDescriptor::encode_key(&c_keys.public_bytes()),
        candidates: vec![Candidate { kind: CandidateKind::Public, addr: "127.0.0.1:9".into() }],
    };
    b.add_peer("carol".into(), &squat).unwrap();
    assert_eq!(b.stats().peers.len(), 2, "A 항목이 남아 있어야 함");

    // 2) C가 A를 사칭한 Hello/Bye를 B에게 보낸다(자기 키로 유도한 A→B 키로 암호화).
    let attacker = UdpSocket::bind("127.0.0.1:0").unwrap();
    let b_pub = desc_b.decode_key().unwrap();
    let (forge_tx, _) = c_keys.pair_ciphers(desc_a.ssrc, &b_pub, desc_b.ssrc).unwrap();
    let mut buf = [0u8; MAX_PACKET_BYTES];
    for (i, t) in [PacketType::Hello, PacketType::Bye, PacketType::Hello, PacketType::Hello, PacketType::Hello, PacketType::Hello, PacketType::Hello]
        .into_iter()
        .enumerate()
    {
        let h = Header { ptype: t, ssrc: desc_a.ssrc, seq: 1_000_000 + i as u32, timestamp: 0, flags: 0, frame_code: 0 };
        let payload: &[u8] = if t == PacketType::Hello { b"alice" } else { b"" };
        let n = forge_tx.seal(&h, payload, &mut buf).unwrap();
        assert!(n >= HEADER_BYTES);
        attacker.send_to(&buf[..n], local_addr(&b)).unwrap();
    }
    // 고정 sleep 대신 진행량(P3-0a): 위조 패킷 뒤에 도착한 A의 패킷으로 프레임 200개(1초분)를 더 만들 때까지.
    // 같은 수신 소켓에서 순서대로 처리하므로 그때는 위조 패킷도 처리가 끝났다. 사칭 Bye가 먹혔다면 A의 프레임이 멈춰 실패한다.
    let real0 = real_frames(&b, "alice");
    assert!(wait_until(HANG, || real_frames(&b, "alice") >= real0 + 200), "위조 뒤 A의 패킷이 계속 처리되지 않음");
    let st = b.stats();
    let alice = st.peers.iter().find(|p| p.peer_id == "alice").unwrap();
    assert_eq!(alice.state, PeerStateKind::Connected, "사칭 Bye로 끊기면 안 됨");
    // B는 여전히 A의 소리를 듣는다(50ms 창이 소리로 찬 구간이 나온다)
    let from = sink_b.lock().len();
    let mut rms = 0.0;
    assert!(
        wait_until(HANG, || {
            rms = tail_rms_after(&sink_b, from, 2400).map_or(0.0, |(l, _)| l);
            rms > 0.3
        }),
        "A 오디오가 계속 들려야 함: {rms}"
    );
    drop(a);
}

#[test]
fn malicious_descriptors_rejected() {
    let _g = RT_LOCK.lock();
    let mut strict = test_net();
    strict.allow_loopback_candidates = false;
    let e = Engine::start(config(128, 5.0), Arc::new(FakeBackend::silence(48_000)), Arc::new(MixControls::default()), Some(("me".into(), strict))).unwrap();
    let other = KeyPair::generate();
    let mk = |cands: Vec<String>| LocalDescriptor {
        ssrc: 77,
        key: LocalDescriptor::encode_key(&other.public_bytes()),
        candidates: cands.into_iter().map(|addr| Candidate { kind: CandidateKind::Public, addr }).collect(),
    };
    // 후보 폭주(반사 공격)
    let flood: Vec<String> = (0..1000).map(|i| format!("198.51.{}.{}:4000", i / 250, i % 250)).collect();
    assert!(e.add_peer("x".into(), &mk(flood)).is_err());
    // 특수 주소
    for bad in ["0.0.0.0:4000", "224.0.0.251:5353", "255.255.255.255:4000", "198.51.100.1:0", "127.0.0.1:4000"] {
        assert!(e.add_peer("x".into(), &mk(vec![bad.into()])).is_err(), "{bad}");
    }
    // 자기 자신
    let own = e.descriptor().unwrap().clone();
    assert!(e.add_peer("x".into(), &with_candidate(&own, "198.51.100.1:4000".parse().unwrap())).is_err());
    // 정상
    assert!(e.add_peer("x".into(), &mk(vec!["198.51.100.1:4000".into()])).is_ok());
    // 잘못된 config
    let bad = EngineConfig { codec: CodecKind::Pcm16, channels: 2, input_channels: vec![0, 1], frame_ms: 10.0, ..config(128, 5.0) };
    assert!(Engine::start(bad, Arc::new(FakeBackend::silence(48_000)), Arc::new(MixControls::default()), None).is_err());
}

// ============================================================================
// 콜백 구동 믹스(P1-0) 회귀
// ============================================================================

#[test]
#[ignore = "realtime: 결정적 짝 engine::worker::tests::callback_mix_sim_mirrors_realtime_phase_sweep"]
fn callback_mix_phase_sweep_no_premature_concealment() {
    let _g = RT_LOCK.lock();
    // 송신 입력과 수신 출력의 위상을 바꿔 가며 지터 없는 링크에서 은닉·마감 채움·보정이 0인지 본다.
    // 회귀 대상 두 가지(engine-notes "콜백 구동 믹스"):
    // 1) 청크(64) 단위로만 꺼내 FIFO에 남은 패킷 꼬리를 못 써서 마감에 은닉
    // 2) 워커가 콜백 직전 타이밍과 콜백 직후 링 점유량을 짝지어 한 주기 이르게 은닉
    // 수정 전에는 위상에 따라 3초에 1~13회 은닉 + 수백~천여 회 보정이 났다.
    for (buf, frame_ms) in [(480u32, 2.5f32), (441, 5.0), (128, 2.5)] {
        for phase_us in [0u64, 3000, 7500] {
            let mut ba = sine_backend();
            ba.wake_jitter_us = 1000;
            let mut bb = FakeBackend::silence(48_000);
            bb.wake_jitter_us = 1000;
            bb.seed = 9;
            bb.out_phase_us = phase_us;
            let (a, b, _p, sink_b) = connect_pair(config(buf, frame_ms), ba, bb, None);
            std::thread::sleep(Duration::from_millis(1500));
            let j0 = b.peer_jitter_stats()[0].1;
            let f0 = b.feed_stats();
            let start = sink_b.lock().len() / 2;
            std::thread::sleep(Duration::from_millis(2500));
            let js = b.peer_jitter_stats()[0].1;
            let f1 = b.feed_stats();
            let xruns = b.stats().xruns;
            let snap = sink_b.lock().clone();
            drop(a);
            drop(b);
            let c = analyze(&snap, start);
            let (conc, fills, corr) = (js.concealed - j0.concealed, f1.0 - f0.0, js.corrections() - j0.corrections());
            println!(
                "CB-MIX buf {buf} / {frame_ms}ms, 출력 위상 {phase_us}µs: 은닉 {conc}, 마감 채움 {fills}, 건너뜀 {}, 보정 {corr}, buffer {:.2}/{:.2}ms, 불연속 {} 무음 {}, xruns {xruns}",
                f1.1 - f0.1,
                js.buffer_ms,
                js.target_ms,
                c.discontinuities,
                c.silent_runs
            );
            // 실시간 테스트는 스케줄러 지연 1회까지 허용(link_matrix와 같은 기준)
            assert!(conc <= 1, "buf {buf} / {frame_ms}ms 위상 {phase_us}: 은닉 {conc}");
            assert!(fills <= 1, "buf {buf} / {frame_ms}ms 위상 {phase_us}: 마감 채움 {fills}");
            assert_gaps_explained_by_xruns(&c, xruns, &format!("CB-MIX buf {buf} / {frame_ms}ms 위상 {phase_us}"));
        }
    }
}

#[test]
#[ignore = "realtime: 결정적 짝 engine::worker::tests::{callback_mix_sim_mirrors_realtime_early_callbacks, callback_mix_sim_margin_after_underrun_no_steady_concealment, callback_mix_sim_margin_sweep_no_concealment_after_underrun}"]
fn callback_mix_early_callbacks_real_time() {
    let _g = RT_LOCK.lock();
    // 실장비 WASAPI 독점 프로브에서 출력 콜백은 격자보다 최대 ≈1.7ms 이르게 왔다(PR #11 M3: 간격 p1 2.3ms,
    // 최소 1.25~1.5ms, 공칭 3ms). 가짜 장치 출력에 이른 콜백(0..1.7ms) + 늦은 기상(0..0.5ms)을 주고,
    // 피어 경로(마감 직전 은닉)가 0 채움·조기 은닉 없이 도는지 본다.
    for (out_buf, phase_us) in [(144usize, 0u64), (144, 1800), (128, 900)] {
        let mut ba = sine_backend();
        ba.wake_jitter_us = 500;
        ba.in_buffer = Some(96);
        let mut bb = FakeBackend::silence(48_000);
        bb.wake_jitter_us = 500;
        bb.out_early_us = 1700;
        bb.out_buffer = Some(out_buf);
        bb.seed = 21;
        bb.out_phase_us = phase_us;
        let (a, b, _p, sink_b) = connect_pair(config(128, 2.5), ba, bb, None);
        std::thread::sleep(Duration::from_millis(1500));
        let j0 = b.peer_jitter_stats()[0].1;
        let f0 = b.feed_stats();
        let start = sink_b.lock().len() / 2;
        std::thread::sleep(Duration::from_millis(3000));
        let js = b.peer_jitter_stats()[0].1;
        let f1 = b.feed_stats();
        let st = b.stats();
        let snap = sink_b.lock().clone();
        drop(a);
        drop(b);
        let c = analyze(&snap, start);
        let (conc, fills, skipped) = (js.concealed - j0.concealed, f1.0 - f0.0, f1.1 - f0.1);
        println!(
            "EARLY-CB out {out_buf} 위상 {phase_us}µs: 은닉 {conc}, 마감 채움 {fills}, 건너뜀 {skipped}, buffer {:.2}/{:.2}ms, est {:.2}ms, 불연속 {} 무음 {}, xruns {}",
            js.buffer_ms,
            js.target_ms,
            st.est_latency_ms,
            c.discontinuities,
            c.silent_runs,
            st.xruns
        );
        // 실시간 테스트는 스케줄러 지연 1회까지 허용(link_matrix와 같은 기준)
        assert!(conc <= 1, "out {out_buf} 위상 {phase_us}: 은닉 {conc}");
        assert!(fills <= 1, "out {out_buf} 위상 {phase_us}: 마감 채움 {fills}");
        assert_gaps_explained_by_xruns(&c, st.xruns, &format!("EARLY-CB out {out_buf} 위상 {phase_us}"));
    }
}

#[test]
fn est_latency_budget_table() {
    let _g = RT_LOCK.lock();
    // GOAL 1절 estLatencyMs = 입력 장치 버퍼 + 프레임 + 출력 링 + 출력 장치 버퍼. 콜백 구동 믹스에는 출력 링이 없다.
    // 장치 주기는 가짜 장치로 흉내 낸다: ASIO 128, WASAPI 독점 최소 주기(이 PC 실측: 입력 96 = 2.0ms, 출력 144 = 3.0ms;
    // 일반적인 3ms = 144), IAudioClient3 저지연 공유(최소 주기 128 = 2.67ms 가정), 독점 기본 주기 10ms(참고).
    // cpal WASAPI 공유 폴백(`cpalWasapi`, 자체 백엔드를 못 열었을 때): 공유 엔진 기본 주기 10ms 콜백(48k 480, 44.1k 441) — GOAL 1-1
    // "공유 ≤ 30ms"를 폴백 경로로도 가른다(GOAL-COVERAGE 후보 ⑧). 장치가 48kHz가 아니면 리샘플러 필터 지연(P2-17e, 프레임 2.5ms가 아니면
    // 고음질)이 est에 더해진다 — 계산값에 `resampler` 지연을 넣어 비교한다.
    struct Row {
        label: &'static str,
        rate: u32,
        in_buf: usize,
        out_buf: usize,
        frame_ms: f32,
        goal_ms: Option<f32>,
        /// 목표를 넘는 것으로 알려진 값(래칫 — 이 값을 넘으면 깨진다). 목표 칸에 "초과 — 래칫 N"으로 적는다
        known_over_ms: Option<f32>,
    }
    let rows = [
        Row { label: "ASIO 128 / 2.5ms", rate: 48_000, in_buf: 128, out_buf: 128, frame_ms: 2.5, goal_ms: Some(8.0), known_over_ms: None },
        Row { label: "ASIO 128 / 5ms", rate: 48_000, in_buf: 128, out_buf: 128, frame_ms: 5.0, goal_ms: None, known_over_ms: None },
        Row { label: "WASAPI 독점 최소 3ms(144) / 2.5ms", rate: 48_000, in_buf: 144, out_buf: 144, frame_ms: 2.5, goal_ms: Some(15.0), known_over_ms: None },
        Row { label: "WASAPI 독점 최소 3ms(144) / 5ms", rate: 48_000, in_buf: 144, out_buf: 144, frame_ms: 5.0, goal_ms: Some(15.0), known_over_ms: None },
        Row { label: "WASAPI 독점 이 PC(in 96 / out 144) / 2.5ms", rate: 48_000, in_buf: 96, out_buf: 144, frame_ms: 2.5, goal_ms: Some(15.0), known_over_ms: None },
        Row { label: "WASAPI 독점 이 PC(in 96 / out 144) / 5ms", rate: 48_000, in_buf: 96, out_buf: 144, frame_ms: 5.0, goal_ms: Some(15.0), known_over_ms: None },
        Row { label: "IAudioClient3 공유 2.67ms(128) / 5ms", rate: 48_000, in_buf: 128, out_buf: 128, frame_ms: 5.0, goal_ms: Some(30.0), known_over_ms: None },
        Row { label: "(참고) 독점 기본 주기 10ms(480) / 5ms", rate: 48_000, in_buf: 480, out_buf: 480, frame_ms: 5.0, goal_ms: None, known_over_ms: None },
        Row { label: "cpal WASAPI 공유 폴백 10ms(480) / 2.5ms", rate: 48_000, in_buf: 480, out_buf: 480, frame_ms: 2.5, goal_ms: Some(30.0), known_over_ms: None },
        Row { label: "cpal WASAPI 공유 폴백 10ms(480) / 5ms", rate: 48_000, in_buf: 480, out_buf: 480, frame_ms: 5.0, goal_ms: Some(30.0), known_over_ms: None },
        Row { label: "cpal WASAPI 공유 폴백 10ms(480) / 10ms", rate: 48_000, in_buf: 480, out_buf: 480, frame_ms: 10.0, goal_ms: Some(30.0), known_over_ms: None },
        Row { label: "cpal WASAPI 공유 폴백 44.1k 10ms(441) / 2.5ms", rate: 44_100, in_buf: 441, out_buf: 441, frame_ms: 2.5, goal_ms: Some(30.0), known_over_ms: None },
        Row { label: "cpal WASAPI 공유 폴백 44.1k 10ms(441) / 5ms", rate: 44_100, in_buf: 441, out_buf: 441, frame_ms: 5.0, goal_ms: Some(30.0), known_over_ms: None },
        // 알려진 초과(#250 L4): 공유 ≤ 30ms를 넘는다(10 + 10 + 10 + 리샘플러 2.75). 임계값을 완화하지 않고 [결정] 전까지 지금 값을
        // 넘지 않는다는 래칫만 건다 — 더 나빠지면 깨지고, 결정 뒤 이 행을 목표 행으로 옮기거나 지운다.
        Row { label: "(참고·알려진 초과) cpal WASAPI 공유 폴백 44.1k 10ms(441) / 10ms", rate: 44_100, in_buf: 441, out_buf: 441, frame_ms: 10.0, goal_ms: None, known_over_ms: Some(32.75) },
    ];
    println!("| 설정 | 입력 | 프레임 | 출력 링 | 출력 | estLatencyMs | 목표 |");
    println!("|---|---|---|---|---|---|---|");
    for r in rows {
        let mut backend = FakeBackend::silence(r.rate);
        backend.in_buffer = Some(r.in_buf);
        backend.out_buffer = Some(r.out_buf);
        let mut e = Engine::start(config(r.in_buf as u32, r.frame_ms), Arc::new(backend), Arc::new(MixControls::default()), None).unwrap();
        let per_ms = r.rate as f32 / 1000.0;
        let (i, o) = (r.in_buf as f32 / per_ms, r.out_buf as f32 / per_ms);
        // 리샘플러 필터 지연(48k 장치면 없음)
        let rs = e.stats().resampler.map_or(0.0, |x| x.in_delay_ms + x.out_delay_ms);
        let calc = i + r.frame_ms + o + rs;
        // 실측 콜백 크기가 잡힐 때까지(고정 sleep 대신). 끝내 안 맞으면 아래 단언이 값을 보여 준다.
        wait_until(HANG, || (e.stats().est_latency_ms - calc).abs() < 0.05);
        let s = e.stats();
        e.stop();
        println!(
            "| {} | {i:.2} | {:.2} | 0 | {o:.2} | **{:.2}** (계산 {calc:.2}{}) | {} |",
            r.label,
            r.frame_ms,
            s.est_latency_ms,
            if rs > 0.0 { format!(", 리샘플러 {rs:.2}") } else { String::new() },
            match (r.goal_ms, r.known_over_ms) {
                (Some(g), _) => format!("≤ {g}"),
                (None, Some(k)) => format!("공유 ≤ 30 초과(알려짐) — 래칫 ≤ {k}"),
                (None, None) => "—".into(),
            }
        );
        assert!((s.est_latency_ms - calc).abs() < 0.05, "{}: 실측 콜백 크기 기반 est {:.2} ≠ 계산 {calc:.2}", r.label, s.est_latency_ms);
        assert!((s.device_period_ms - o).abs() < 0.05, "{}: devicePeriodMs {}", r.label, s.device_period_ms);
        if let Some(g) = r.goal_ms {
            assert!(s.est_latency_ms <= g, "{}: estLatencyMs {:.2} > {g}", r.label, s.est_latency_ms);
        }
        if let Some(k) = r.known_over_ms {
            assert!(s.est_latency_ms <= k + 0.05, "{}: 알려진 초과 행이 더 나빠짐 — estLatencyMs {:.2} > 래칫 {k}", r.label, s.est_latency_ms);
        }
    }
}

// ============================================================================
// 스레드 우선순위(P1-2): MMCSS 등록 노출, 타이머 짝, 적용 전/후 측정
// ============================================================================

#[test]
fn thread_priority_reported_and_timer_released_on_stop() {
    use band_dsp::prio_slot::ThreadPriority;
    let _g = RT_LOCK.lock();
    for _ in 0..3 {
        let (mut a, b, _p, _sink) = connect_pair(config(480, 5.0), sine_backend(), FakeBackend::silence(48_000), None);
        // 워커·수신 스레드는 시작 직후 우선순위를 적는다
        let t0 = Instant::now();
        let mut tp = a.stats().thread_priority;
        while (tp.worker == ThreadPriority::Unmanaged || tp.net_recv == ThreadPriority::Unmanaged) && t0.elapsed() < Duration::from_secs(2) {
            std::thread::sleep(Duration::from_millis(10));
            tp = a.stats().thread_priority;
        }
        println!("threadPriority: {tp:?}");
        if cfg!(windows) {
            for p in [tp.worker, tp.net_recv] {
                assert!(matches!(p, ThreadPriority::Mmcss | ThreadPriority::Elevated | ThreadPriority::Failed), "{tp:?}");
            }
            assert!(tp.timer_1ms, "Windows 엔진 실행 중에는 1ms 타이머를 쥔다");
        } else {
            assert_eq!(tp.worker, ThreadPriority::Unsupported);
            assert!(!tp.timer_1ms);
        }
        // 가짜 장치는 우리가 관리하지 않는 장치 스레드로 보고된다
        assert_eq!(tp.audio, ThreadPriority::Unmanaged);
        let json = serde_json::to_value(a.stats()).unwrap();
        assert!(json["threadPriority"]["timer1ms"].is_boolean());
        // stop을 두 번 불러도 안전(타이머 짝은 prio 단위 테스트가 검증)
        a.stop();
        a.stop();
        drop(b);
    }
}

/// 적용 전/후 비교: 엔진 스레드 승격(MMCSS, 1ms 타이머)을 끔/MMCSS만/타이머만/둘 다로 바꿔 같은 링크를 돌린다.
/// 지표: 워커와 같은 방식으로 승격된 프로브 스레드의 FINE_POLL(150µs) 수면 초과량, B의 은닉·마감 채움·건너뜀,
/// 지터버퍼 지연/지터. 부하 단계는 논리 코어 수만큼 바쁜 스레드(보통 우선순위)를 돌린다.
/// 실행: `cargo test --release --test loopback rt_priority_before_after -- --ignored --nocapture`
#[test]
#[ignore = "realtime: 측정용(임계 없음). 결정적 짝 sys::prio::tests"]
fn rt_priority_before_after() {
    use band_engine::testing::sys::prio;
    let _g = RT_LOCK.lock();
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    println!("| 부하 | 승격 | 프로브 수면 초과 p50/p99/max (µs) | 은닉/s | 마감 채움 | 건너뜀(프레임) | bufferMs 평균 | jitterMs | xruns B |");
    println!("|---|---|---|---|---|---|---|---|---|");
    for load in [false, true] {
        for _round in 0..2 {
            for (mmcss, timer) in [(false, false), (true, false), (false, true), (true, true)] {
                prio::set_engine_promotion_parts(mmcss, timer);
                let stop_load = Arc::new(AtomicBool::new(false));
                let hogs: Vec<_> = (0..if load { cores } else { 0 })
                    .map(|_| {
                        let s = stop_load.clone();
                        std::thread::spawn(move || {
                            let mut x = 0u64;
                            while !s.load(Ordering::Relaxed) {
                                x = std::hint::black_box(x.wrapping_mul(6364136223846793005).wrapping_add(1));
                            }
                        })
                    })
                    .collect();
                let mut ba = sine_backend();
                ba.wake_jitter_us = 0;
                let bb = FakeBackend::silence(48_000);
                let (a, b, _p, _sink) = connect_pair(config(128, 2.5), ba, bb, None);
                // 프로브: 워커와 같은 승격 경로 + 같은 수면 길이
                let stop_probe = Arc::new(AtomicBool::new(false));
                let sp = stop_probe.clone();
                let probe = std::thread::spawn(move || {
                    let slot = band_dsp::prio_slot::PrioSlot::default();
                    let _g = prio::promote_engine_thread(&slot);
                    let mut over = Vec::with_capacity(100_000);
                    while !sp.load(Ordering::Relaxed) {
                        let t = Instant::now();
                        std::thread::sleep(Duration::from_micros(150));
                        over.push(t.elapsed().as_micros().saturating_sub(150) as u64);
                    }
                    over
                });
                std::thread::sleep(Duration::from_secs(2));
                let s0 = b.peer_jitter_stats()[0].1;
                let f0 = b.feed_stats();
                let x0 = b.stats().xruns;
                let mut buf_sum = 0.0;
                let n = 40;
                for _ in 0..n {
                    std::thread::sleep(Duration::from_millis(250));
                    buf_sum += b.peer_jitter_stats()[0].1.buffer_ms as f64;
                }
                let s1 = b.peer_jitter_stats()[0].1;
                let f1 = b.feed_stats();
                let x1 = b.stats().xruns;
                stop_probe.store(true, Ordering::Relaxed);
                let mut over = probe.join().unwrap();
                drop(a);
                drop(b);
                stop_load.store(true, Ordering::Relaxed);
                for h in hogs {
                    let _ = h.join();
                }
                over.sort_unstable();
                let pct = |q: f64| over[((over.len() - 1) as f64 * q) as usize];
                println!(
                    "| {} | {} | {}/{}/{} | {:.2} | {} | {} | {:.2} | {:.2} | {} |",
                    if load { format!("{cores}코어 점유") } else { "없음".into() },
                    match (mmcss, timer) {
                        (false, false) => "끔",
                        (true, false) => "MMCSS만",
                        (false, true) => "타이머만",
                        (true, true) => "둘 다",
                    },
                    pct(0.5),
                    pct(0.99),
                    over[over.len() - 1],
                    (s1.concealed - s0.concealed) as f64 / (n as f64 * 0.25),
                    f1.0 - f0.0,
                    f1.1 - f0.1,
                    buf_sum / n as f64,
                    s1.jitter_ms,
                    x1 - x0,
                );
            }
        }
    }
    prio::set_engine_promotion(true);
}

// ============================================================================
// 통계 폭주 시험(엔진 ③, engine-stage3-design.md 7.1절 2): 우선순위 역전이 측정에 드러나는가
// ============================================================================

/// 루프백 2엔진(b가 a의 사인을 받는다)을 돌리면서 기본 우선순위 스레드 4개가 `stats()`·`peer_jitter_stats()`를 쉬지 않고
/// 부르고, 하나는 `set_jitter_profile`을 10ms마다 같은 값 둘(0.5 ↔ 0.5001, 튜닝 불변)로 바꾸고, 코어 수만큼의 계산
/// 스레드가 CPU를 채운다(락을 쥔 채 선점되게). 10초 동안 b의 `deadline_fills`·`skipped_frames`·`concealed` 증가를
/// 폭주 없는 같은 길이 창과 비교한다. ③-a3 전에는 지터 락을 통계·프로필 스레드가 잡았고, 뒤에는 잡지 않는다.
/// 판정 없이 표만 낸다(전·후 바이너리로 각각 실행해 PR 본문에 적는다).
#[test]
#[ignore = "측정(realtime): 통계 폭주 전/후 비교 — cargo test --test loopback stats_storm -- --ignored --nocapture"]
fn stats_storm_does_not_disturb_playout() {
    let _g = RT_LOCK.lock();
    let (a, b, _p, _sink) = connect_pair(config(128, 2.5), sine_backend(), FakeBackend::silence(48_000), None);
    let (a, b) = (Arc::new(a), Arc::new(b));
    std::thread::sleep(Duration::from_secs(3));
    let snap = |b: &Engine| {
        let (fills, skipped) = b.feed_stats();
        let js = b.peer_jitter_stats().into_iter().find(|(id, _)| id == "alice").map(|(_, s)| s).unwrap_or_default();
        (fills, skipped, js.concealed, js.produced)
    };
    let window = |storm: bool| {
        let stop = Arc::new(AtomicBool::new(false));
        let mut th = Vec::new();
        if storm {
            for _ in 0..4 {
                let (a, b, stop) = (a.clone(), b.clone(), stop.clone());
                th.push(std::thread::spawn(move || {
                    while !stop.load(Ordering::Relaxed) {
                        let _ = b.stats();
                        let _ = b.peer_jitter_stats();
                        let _ = a.stats();
                    }
                }));
            }
            {
                let (b, stop) = (b.clone(), stop.clone());
                th.push(std::thread::spawn(move || {
                    let mut p = 0.5f32;
                    while !stop.load(Ordering::Relaxed) {
                        b.set_jitter_profile(p).unwrap();
                        p = if p == 0.5 { 0.5001 } else { 0.5 };
                        std::thread::sleep(Duration::from_millis(10));
                    }
                }));
            }
            let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
            for _ in 0..cores {
                let stop = stop.clone();
                th.push(std::thread::spawn(move || {
                    let mut x = 1u64;
                    while !stop.load(Ordering::Relaxed) {
                        for _ in 0..10_000 {
                            x = x.wrapping_mul(6364136223846793005).wrapping_add(1);
                        }
                        std::hint::black_box(x);
                    }
                }));
            }
        }
        let s0 = snap(&b);
        std::thread::sleep(Duration::from_secs(10));
        let s1 = snap(&b);
        stop.store(true, Ordering::Relaxed);
        for t in th {
            t.join().unwrap();
        }
        (s1.0 - s0.0, s1.1 - s0.1, s1.2 - s0.2, s1.3 - s0.3)
    };
    let quiet = window(false);
    let storm = window(true);
    let quiet2 = window(false);
    println!("| 창(10s, 128 / 2.5ms) | deadline_fills | skipped_frames | concealed / produced |");
    println!("|---|---|---|---|");
    for (name, w) in [("조용함", quiet), ("통계·프로필 폭주 + CPU 포화", storm), ("조용함(다시)", quiet2)] {
        println!("| {name} | {} | {} | {} / {} |", w.0, w.1, w.2, w.3);
    }
}


// ============================================================================
// 송신 경로 폭주 시험(엔진 ③c, ADR D1·engine-stage3-design.md 10절): 워커가 기본 우선순위 스레드와 나누는 락 때문에
// 멈추는가. ③c 재배치 뒤 워커 송신 경로(피어 표·경로·반사 여부)는 락을 기다리지 않는다.
// ============================================================================

/// 루프백 2엔진(a가 b에게 사인을 보낸다)에서 a의 워커를 잰다. 창(10초)마다 조건 하나, 조건마다 `SEND_STORM_ROUNDS`창
/// (기본 3, 같은 조건 A/A 분산), 조건 순서는 돌아가며:
/// - 조용함 / CPU 포화(코어 수만큼 계산 스레드 — 락 없이 선점만, 대조군).
/// - 폭주(기본 우선순위 스레드, 쉬지 않고): 피어 추가·제거 2개(피어 표 쓰기 락), echo 토글 1개(`Peer.echo`, 0.5ms 간격 —
///   Ping이 소켓을 채우지 않게), `stats()` 1개(`Peer.conn`·`echo`, 메트로놈 계획 락 — 워커는 ②b-6b부터 `try_lock`만). + CPU 포화(락을 쥔 채 선점되게).
/// - 실제 빈도(#122 리뷰 M2): UI·`band-diag`처럼 `stats()` 1초마다, 입·퇴장처럼 추가·제거 1초마다 + CPU 포화.
///
/// 유령 피어는 셋째 엔진 c의 descriptor다(c는 a를 피어로 두지 않으므로 연결되지 않고, 경로가 없어 송신 대상이 아니다).
/// ②b 조건(engine-stage2b-design.md 4.3절 — ②b-5·②b-6b가 없앤 락의 "전"·"후". 지금 코드는 "후"다):
/// - 메트로놈 + CPU: a가 b를 기준 피어로 따라 메트로놈을 돌리는 동안 `set_metronome`(두 계획을 번갈아, 쉬지 않고) 1개,
///   `stats()` 1개, `set_loopback_offset` 0.5ms 간격 1개 + CPU 포화. 두 계획의 기준 피어가 같은 창과 다른 창(계획이
///   바뀐 반복마다 워커가 `ref_peer_id`를 바꾼다 — #143 L-4부터 `Arc<str>` 참조 수만 바뀌어 할당은 없다)을 따로 잰다.
/// - 에코 측정 + CPU: a가 b를 에코 측정(20회)하기를 되풀이하는 동안 `stats()` 1개 + CPU 포화. 측정 스레드는 평소대로다.
///
/// `SEND_STORM_ONLY`(쉼표로 나눈 조건 이름 일부)를 주면 그 조건만 돈다.
///
/// 지표: 워커 반복의 남은 락(`Peer.clock` — MMCSS끼리) 대기 횟수·최대와 계획 `try_lock` 실패 반복 수, 본문, 본문 − 락 대기(락 밖 비용, #122 M3), 반복 간격,
/// `sendQueue`(2초 창 p99 5개의 중앙값·최대와 창 최대), 송신 경로 진단(복사본 갱신·옛 복사본 프레임·건너뛴 송신, #122 M1),
/// b가 받는 a 소리의 마감 채움·은닉, 폭주 연산 수(추가·제거 / echo / stats). 판정 없이 표만 낸다.
/// 워커 반복 시간은 `test-support` 빌드에서만 기록된다(테스트 빌드는 늘 켜짐, ⑨a).
#[test]
#[ignore = "측정(realtime): 송신 경로 락 폭주 — cargo test --release --test loopback send_path_storm -- --ignored --nocapture"]
fn send_path_storm_measure() {
    let _g = RT_LOCK.lock();
    let (a, b, _p, _sink) = connect_pair(config(128, 2.5), sine_backend(), FakeBackend::silence(48_000), None);
    let c = Engine::start(config(128, 2.5), Arc::new(FakeBackend::silence(48_000)), Arc::new(MixControls::default()), Some(("carol".into(), test_net()))).unwrap();
    let ghost = with_candidate(c.descriptor().unwrap(), local_addr(&c));
    a.add_peer("ghost-check".into(), &ghost).expect("유령 피어 descriptor가 유효해야 한다");
    a.remove_peer("ghost-check").unwrap();
    let (a, b) = (Arc::new(a), Arc::new(b));
    std::thread::sleep(Duration::from_secs(3));

    // 창 조건: 폭주 스레드 간격(None = 끔, Some(0) = 쉬지 않고, Some(ms) = 그 간격), CPU 포화.
    #[derive(Clone, Copy)]
    struct Cond {
        name: &'static str,
        peers: Option<u64>,
        echo: Option<u64>,
        stats: Option<u64>,
        cpu: bool,
        /// 메트로놈 폭주: Some(두 계획의 기준 피어가 같은가).
        metro: Option<bool>,
        /// 에코 측정을 되풀이한다.
        measure: bool,
    }
    struct Row {
        cond: &'static str,
        lock_p99_us: f32,
        lock_max_us: f32,
        body_p99_us: f32,
        body_max_us: f32,
        unlocked_max_us: f32,
        period_p99_us: f32,
        period_max_us: f32,
        sq_p99_med_us: f32,
        sq_p99_max_us: f32,
        sq_max_us: f32,
        diag: band_engine::testing::net::SendPathDiag,
        b_fills: u64,
        b_conc: u64,
        b_prod: u64,
        ops: (u64, u64, u64),
        sites: band_engine::testing::engine::report::WorkerLockWaits,
        /// 메트로놈 계획 변경 / 루프백 보정 변경 / 끝난 에코 측정 수.
        ops2: (u64, u64, u64),
        late_clicks: u64,
    }
    fn pause(ms: u64) {
        if ms > 0 {
            std::thread::sleep(Duration::from_millis(ms));
        }
    }
    let snap_b = |b: &Engine| {
        let (fills, _) = b.feed_stats();
        let js = b.peer_jitter_stats().into_iter().find(|(id, _)| id == "alice").map(|(_, s)| s).unwrap_or_default();
        (fills, js.concealed, js.produced)
    };
    let window = |cond: Cond| -> Row {
        let stop = Arc::new(AtomicBool::new(false));
        let ops: Arc<[AtomicUsize; 6]> = Arc::new(Default::default());
        let mut th = Vec::new();
        if let Some(same_ref) = cond.metro {
            use band_engine::testing::engine::metronome::MetronomeConfig;
            let plan = |bpm: f64, follow: bool| MetronomeConfig {
                running: true,
                bpm,
                beats_per_bar: 4,
                start_us: follow.then(|| b.now_us() + 300_000.0),
                bars: None,
                beat_unit: None,
                ref_peer_id: follow.then(|| "bob".to_string()),
            };
            a.set_metronome(plan(120.0, true)).unwrap();
            {
                let (a, stop, ops) = (a.clone(), stop.clone(), ops.clone());
                let plans = [plan(120.0, true), plan(121.0, same_ref)];
                th.push(std::thread::spawn(move || {
                    let mut i = 0;
                    while !stop.load(Ordering::Relaxed) {
                        let _ = a.set_metronome(plans[i % 2].clone());
                        i += 1;
                        ops[3].fetch_add(1, Ordering::Relaxed);
                    }
                }));
            }
            let (a, stop, ops) = (a.clone(), stop.clone(), ops.clone());
            th.push(std::thread::spawn(move || {
                let mut on = false;
                while !stop.load(Ordering::Relaxed) {
                    let _ = a.set_loopback_offset(Some(if on { 1.0 } else { 1.5 }));
                    on = !on;
                    ops[4].fetch_add(1, Ordering::Relaxed);
                    std::thread::sleep(Duration::from_micros(500));
                }
                let _ = a.set_loopback_offset(None);
            }));
        }
        if cond.measure {
            // b: 사람이 "허용"을 누르는 것(요청이 없으면 에러 — 무시).
            let (b2, stop2) = (b.clone(), stop.clone());
            th.push(std::thread::spawn(move || {
                while !stop2.load(Ordering::Relaxed) {
                    let _ = b2.set_echo_mode("alice", true);
                    std::thread::sleep(Duration::from_millis(20));
                }
            }));
            let (a, stop, ops) = (a.clone(), stop.clone(), ops.clone());
            th.push(std::thread::spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    if let Ok(job) = a.echo_job("bob") {
                        let _ = job.run(20, Duration::from_secs(3), &stop);
                        ops[5].fetch_add(1, Ordering::Relaxed);
                    }
                }
            }));
        }
        if let Some(ms) = cond.peers {
            for k in 0..if ms == 0 { 2 } else { 1 } {
                let (a, stop, ops, ghost) = (a.clone(), stop.clone(), ops.clone(), ghost.clone());
                th.push(std::thread::spawn(move || {
                    let id = format!("ghost{k}");
                    while !stop.load(Ordering::Relaxed) {
                        if a.add_peer(id.clone(), &ghost).is_ok() {
                            let _ = a.remove_peer(&id);
                            ops[0].fetch_add(1, Ordering::Relaxed);
                        }
                        pause(ms);
                    }
                }));
            }
        }
        if let Some(ms) = cond.echo {
            let (a, stop, ops) = (a.clone(), stop.clone(), ops.clone());
            th.push(std::thread::spawn(move || {
                // 켜기는 bob이 요청하지 않아 에러로 끝나지만 echo 락은 잡는다. 끄기는 락 + Ping 송신까지 간다.
                let mut on = true;
                while !stop.load(Ordering::Relaxed) {
                    let _ = a.set_echo_mode("bob", on);
                    on = !on;
                    ops[1].fetch_add(1, Ordering::Relaxed);
                    if ms == 0 {
                        std::thread::sleep(Duration::from_micros(500));
                    } else {
                        pause(ms);
                    }
                }
                let _ = a.set_echo_mode("bob", false);
            }));
        }
        if let Some(ms) = cond.stats {
            let (a, stop, ops) = (a.clone(), stop.clone(), ops.clone());
            th.push(std::thread::spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    let _ = a.stats();
                    ops[2].fetch_add(1, Ordering::Relaxed);
                    pause(ms);
                }
            }));
        }
        if cond.cpu {
            let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
            for _ in 0..cores {
                let stop = stop.clone();
                th.push(std::thread::spawn(move || {
                    let mut x = 1u64;
                    while !stop.load(Ordering::Relaxed) {
                        for _ in 0..10_000 {
                            x = x.wrapping_mul(6364136223846793005).wrapping_add(1);
                        }
                        std::hint::black_box(x);
                    }
                }));
            }
        }
        // sendQueue는 net 제어 스레드가 2초마다 창을 돌린다: 앞 창(다른 조건)이 섞이지 않게 두 번 돌 때까지 기다린다.
        std::thread::sleep(Duration::from_millis(4500));
        let _ = a.take_worker_timing();
        let _ = a.take_send_path_diag();
        let ops0: Vec<usize> = ops.iter().map(|o| o.load(Ordering::Relaxed)).collect();
        let s0 = snap_b(&b);
        let late0 = a.stats().metronome.late_clicks;
        let mut sq = Vec::new();
        let mut sq_max = 0f32;
        for _ in 0..5 {
            std::thread::sleep(Duration::from_secs(2));
            if let Some(q) = a.stats().send_queue {
                sq.push(q.p99_ms * 1000.0);
                sq_max = sq_max.max(q.max_ms * 1000.0);
            }
        }
        let wt = a.take_worker_timing();
        let diag = a.take_send_path_diag().unwrap();
        let s1 = snap_b(&b);
        let op = |i: usize| (ops[i].load(Ordering::Relaxed) - ops0[i]) as u64;
        let ops_n = (op(0), op(1), op(2));
        let ops2 = (op(3), op(4), op(5));
        let late_clicks = a.stats().metronome.late_clicks - late0;
        stop.store(true, Ordering::Relaxed);
        for t in th {
            t.join().unwrap();
        }
        if cond.metro.is_some() {
            use band_engine::testing::engine::metronome::MetronomeConfig;
            let _ = a.set_metronome(MetronomeConfig { running: false, bpm: 120.0, beats_per_bar: 4, start_us: None, bars: None, beat_unit: None, ref_peer_id: None });
        }
        sq.sort_by(|x, y| x.total_cmp(y));
        let us = |q: band_engine::testing::net::txlat::SendQueueStats| (q.p99_ms * 1000.0, q.max_ms * 1000.0);
        Row {
            cond: cond.name,
            lock_p99_us: us(wt.lock_wait).0,
            lock_max_us: us(wt.lock_wait).1,
            body_p99_us: us(wt.body).0,
            body_max_us: us(wt.body).1,
            unlocked_max_us: us(wt.unlocked).1,
            period_p99_us: us(wt.period).0,
            period_max_us: us(wt.period).1,
            sq_p99_med_us: sq.get(sq.len() / 2).copied().unwrap_or(0.0),
            sq_p99_max_us: sq.last().copied().unwrap_or(0.0),
            sq_max_us: sq_max,
            diag,
            b_fills: s1.0 - s0.0,
            b_conc: s1.1 - s0.1,
            b_prod: s1.2 - s0.2,
            ops: ops_n,
            sites: wt.sites,
            ops2,
            late_clicks,
        }
    };
    let c = |name, peers, echo, stats, cpu| Cond { name, peers, echo, stats, cpu, metro: None, measure: false };
    let all = [
        c("조용함", None, None, None, false),
        c("CPU 포화", None, None, None, true),
        c("락 폭주 전부 + CPU", Some(0), Some(0), Some(0), true),
        c("피어 추가·제거 + CPU", Some(0), None, None, true),
        c("echo 토글 + CPU", None, Some(0), None, true),
        c("stats + CPU", None, None, Some(0), true),
        c("락 폭주 전부(CPU 없음)", Some(0), Some(0), Some(0), false),
        c("실제 빈도: stats 1s + CPU", None, None, Some(1000), true),
        c("실제 빈도: stats 1s + 추가·제거 1s + CPU", Some(1000), None, Some(1000), true),
        Cond { metro: Some(true), ..c("메트로놈(같은 기준 피어) + CPU", None, None, Some(0), true) },
        Cond { metro: Some(false), ..c("메트로놈(기준 피어 바뀜) + CPU", None, None, Some(0), true) },
        Cond { measure: true, ..c("에코 측정 + CPU", None, None, Some(0), true) },
    ];
    let only = std::env::var("SEND_STORM_ONLY").unwrap_or_default();
    let conds: Vec<Cond> = all.into_iter().filter(|c| only.is_empty() || only.split(',').any(|o| c.name.contains(o.trim()))).collect();
    // 조건마다 몇 창(A/A 분산). 기본 3.
    let rounds: usize = std::env::var("SEND_STORM_ROUNDS").ok().and_then(|v| v.parse().ok()).unwrap_or(3);
    let mut rows = Vec::new();
    for _ in 0..rounds {
        for cond in &conds {
            rows.push(window(*cond));
        }
    }
    rows.sort_by_key(|r| conds.iter().position(|c| c.name == r.cond));
    println!("| 창(10s, 128 / 2.5ms) | 남은 락 대기/반복 p99·최대 (µs) | 본문 p99·최대 (µs) | 본문−락 최대 (µs) | 간격 p99·최대 (µs) | sendQueue p99 중앙값·최대, 최대 (µs) | 복사본 갱신 / 옛 복사본 프레임 / 건너뜀 | b 마감 채움 | b 은닉 / 생산 | 연산(추가·제거 / echo / stats) | Peer.clock 대기 횟수·최대µs(MMCSS끼리) / 계획 try_lock 실패 반복(기다리지 않음) — 계획·보정·상태·피어 표 락은 ②b-6b에서 없어짐 | 늦은 클릭 | 연산(계획 / 보정 / 에코 측정) |");
    println!("|---|---|---|---|---|---|---|---|---|---|---|---|---|");
    for r in &rows {
        println!(
            "| {} | {:.1} · {:.0} | {:.0} · {:.0} | {:.0} | {:.0} · {:.0} | {:.0} · {:.0}, {:.0} | {} / {} / {} | {} | {} / {} | {} / {} / {} | {} | {} | {} / {} / {} |",
            r.cond, r.lock_p99_us, r.lock_max_us, r.body_p99_us, r.body_max_us, r.unlocked_max_us, r.period_p99_us, r.period_max_us,
            r.sq_p99_med_us, r.sq_p99_max_us, r.sq_max_us, r.diag.copy_refreshes, r.diag.stale_copy_frames, r.diag.route_skips,
            r.b_fills, r.b_conc, r.b_prod, r.ops.0, r.ops.1, r.ops.2,
            {
                let s = &r.sites;
                format!("{}·{} / {}", s.peer_clock.contended, s.peer_clock.max_us, s.plan_retries)
            },
            r.late_clicks, r.ops2.0, r.ops2.1, r.ops2.2
        );
    }
}

/// 믹스 탭의 받는 쪽이 멈추면(P3-22b — 앱에서는 Tauri 채널 보내기가 1초쯤 멎는다, PR #392·#394) 엔진이 하는 일과 그 계수.
///
/// 탭 스레드가 보내기 하나에 붙잡혀 있는 동안 출력 콜백은 탭 링(상한 레이트 0.5초 = 48 kHz에서 2초)을 채우다가, 가득 차면 **새
/// 샘플을 버린다**(덮어쓰지 않고 기다리지 않는다 — 장치 출력이 비트 단위로 같다는 것은 결정적 짝
/// `engine::rt::tests::full_tap_ring_drops_new_samples_and_never_changes_device_output`). 여기서는 실제 스레드로 본다:
/// - 멎기 전: 구독 중, 버린 것 0.
/// - 멎은 동안: 링이 찬 뒤로 버린 프레임이 계속 는다(= 출력 콜백이 계속 돈다), 넘침은 한 번.
/// - 풀린 뒤: 버리기가 멈추고, 가장 긴 보내기가 멎은 시간만큼이고, 100 ms를 넘긴 보내기가 그 하나다. 링에 남아 있던 옛 소리(2초)는
///   한꺼번에 나간다 — 관람 방송은 그만큼 늦은 소리를 몰아서 받고, 그 뒤 버린 만큼을 건너뛴다.
/// - 구독을 끝내면 세지 않는다(그동안 링이 다시 가득 차도), 다시 구독해도 누적 값은 이어진다.
///
/// 벽시계 임계는 없다(조건으로 기다린다). xrun·콜백 실행시간은 적기만 한다.
#[test]
fn stalled_mix_consumer_loses_new_tap_audio_and_the_loss_is_counted() {
    let _g = RT_LOCK.lock();
    let mut e = Engine::start(config(128, 5.0), Arc::new(sine_backend()), Arc::new(MixControls::default()), None).unwrap();
    let tap = |e: &Engine| e.stats().mix_tap.expect("도는 엔진은 믹스 탭 통계를 낸다");
    assert_eq!(tap(&e), Default::default(), "구독 전: 링이 가득 차 있어도 센 것이 없다");

    let chunks = Arc::new(AtomicUsize::new(0));
    let hold = Arc::new(AtomicBool::new(false));
    let held_ms = Arc::new(AtomicUsize::new(0));
    let (n, h, hm) = (chunks.clone(), hold.clone(), held_ms.clone());
    e.subscribe_mix(Box::new(move |bytes| {
        assert_eq!(bytes.len(), 960 * 2 * 4);
        n.fetch_add(1, Ordering::Relaxed);
        // 받는 쪽이 멎는다: 풀릴 때까지 이 보내기가 돌아오지 않는다(탭 스레드가 붙잡힌다)
        if h.load(Ordering::Relaxed) {
            let t0 = Instant::now();
            while h.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(1));
            }
            hm.store(t0.elapsed().as_millis() as usize, Ordering::Relaxed);
        }
    }))
    .unwrap();
    assert!(wait_until(HANG, || chunks.load(Ordering::Relaxed) >= 25), "믹스 청크가 오지 않는다");
    let before = tap(&e);
    assert!(before.subscribed && before.dropped_frames == 0 && before.overflows == 0 && before.slow_sends == 0, "멎기 전: {before:?}");
    let (xruns0, cpu0) = (e.stats().xruns, e.stats().cpu);

    // 멎는다 → 링(48 kHz에서 2초)이 차고 0.25초어치를 더 버릴 때까지
    let t_hold = Instant::now();
    hold.store(true, Ordering::Relaxed);
    assert!(wait_until(HANG, || tap(&e).dropped_frames >= 12_000), "받는 쪽이 멎었는데 버린 프레임이 늘지 않는다: {:?}", tap(&e));
    let fill_ms = t_hold.elapsed().as_millis();
    let during = tap(&e);
    assert!(during.subscribed && during.overflows == 1, "멎은 동안: {during:?}");
    let (xruns1, cpu1) = (e.stats().xruns, e.stats().cpu);
    let at_release = chunks.load(Ordering::Relaxed);
    hold.store(false, Ordering::Relaxed);

    // 풀린다: 링에 남은 옛 소리(2초 = 100청크)가 몰려 나오고, 그 뒤로는 제 속도다
    assert!(wait_until(HANG, || chunks.load(Ordering::Relaxed) >= at_release + 100), "풀린 뒤 링에 남은 소리가 나오지 않는다");
    let burst_ms = t_hold.elapsed().as_millis() - fill_ms;
    let after = tap(&e);
    let mark = chunks.load(Ordering::Relaxed);
    assert!(wait_until(HANG, || chunks.load(Ordering::Relaxed) >= mark + 25), "풀린 뒤 믹스 청크가 이어지지 않는다");
    let settled = tap(&e);
    let held = held_ms.load(Ordering::Relaxed) as f32;
    assert_eq!((settled.dropped_frames, settled.overflows), (after.dropped_frames, 1), "풀린 뒤에도 버린다: {after:?} → {settled:?}");
    assert!(settled.dropped_frames >= during.dropped_frames, "{during:?} → {settled:?}");
    assert_eq!(settled.slow_sends, 1, "100 ms를 넘긴 보내기는 멎은 그 하나다: {settled:?}");
    assert!(held >= 2000.0 && (settled.send_max_ms - held).abs() <= 50.0, "가장 긴 보내기 {} ms ≠ 멎은 시간 {held} ms", settled.send_max_ms);

    // 구독을 끝내면 세지 않는다(링은 다시 가득 찬다). 다시 구독하면 누적 값에서 이어진다.
    e.unsubscribe_mix();
    let played = |e: &Engine| e.stats().mix_tap.map(|m| m.subscribed);
    assert_eq!(played(&e), Some(false));
    let n2 = chunks.clone();
    let seen = chunks.load(Ordering::Relaxed);
    e.subscribe_mix(Box::new(move |_| {
        n2.fetch_add(1, Ordering::Relaxed);
    }))
    .unwrap();
    assert!(wait_until(HANG, || chunks.load(Ordering::Relaxed) >= seen + 25), "다시 구독한 뒤 믹스 청크가 오지 않는다");
    let again = tap(&e);
    assert!(again.subscribed, "{again:?}");
    assert_eq!((again.dropped_frames, again.overflows, again.slow_sends), (settled.dropped_frames, 1, 1), "구독 사이에 찬 링을 넘침으로 셌다");
    println!(
        "TAP-STALL 48 kHz · 128프레임: 링이 차고 0.25초어치를 더 버리기까지 {fill_ms} ms, 멎은 시간 {held:.0} ms → 버린 소리 {:.3}초({}프레임)·넘침 {}회·가장 긴 보내기 {:.1} ms·느린 보내기 {}회; \
         풀린 뒤 링에 남은 100청크(2초)가 나오기까지 {burst_ms} ms; xrun 멎기 전 {xruns0} → 멎은 동안 {xruns1} → 끝 {}; 출력 콜백 p99/최대 멎기 전 {:.0}/{:.0} µs → 멎은 동안 {:.0}/{:.0} µs",
        settled.dropped_frames as f64 / 48_000.0,
        settled.dropped_frames,
        settled.overflows,
        settled.send_max_ms,
        settled.slow_sends,
        e.stats().xruns,
        cpu0.callback_p99_us,
        cpu0.callback_max_us,
        cpu1.callback_p99_us,
        cpu1.callback_max_us,
    );
    e.stop();
}

/// 믹스 구독 번호(설계 4절 `engine_subscribe_mix` · `engine_unsubscribe_mix`): 해제는 **그 번호가 지금 구독일 때만** 끝낸다.
/// 늦게 닿은 옛 번호의 해제는 새 구독을 끊지 않고, `mixTap.subscriptionId`는 구독이 돌아온 순간부터 그 번호다.
#[test]
fn stale_mix_unsubscribe_does_not_end_a_newer_subscription() {
    let _g = RT_LOCK.lock();
    let mut e = Engine::start(config(128, 5.0), Arc::new(sine_backend()), Arc::new(MixControls::default()), None).unwrap();
    let current = |e: &Engine| e.stats().mix_tap.expect("도는 엔진은 믹스 탭 통계를 낸다").subscription_id;
    let counter = || {
        let n = Arc::new(AtomicUsize::new(0));
        let c = n.clone();
        let cb: Box<dyn FnMut(Vec<u8>) + Send> = Box::new(move |_| {
            c.fetch_add(1, Ordering::Relaxed);
        });
        (n, cb)
    };
    assert_eq!(current(&e), 0, "구독 전");
    assert!(e.subscribe_mix_as(0, counter().1, None).is_err(), "0은 구독 없음이라 번호로 쓸 수 없다");
    assert!(!e.unsubscribe_mix_if(7), "구독이 없을 때의 해제는 아무것도 하지 않는다");

    let (old, cb) = counter();
    e.subscribe_mix_as(7, cb, None).unwrap();
    assert_eq!(current(&e), 7, "구독이 돌아온 순간부터 그 번호다(탭 스레드가 뜨기를 기다리지 않는다)");
    assert!(wait_until(HANG, || old.load(Ordering::Relaxed) >= 5), "7번 구독의 청크가 오지 않는다");

    // 새 구독(8)이 7을 바꾼다. 그 뒤에 닿은 7번 해제 · 모르는 번호의 해제는 8을 끊지 않는다
    let (new, cb) = counter();
    e.subscribe_mix_as(8, cb, None).unwrap();
    let old_total = old.load(Ordering::Relaxed);
    assert_eq!(current(&e), 8);
    for stale in [7, 99, 0] {
        assert!(!e.unsubscribe_mix_if(stale), "{stale}번 해제가 8번 구독을 끝냈다");
        assert_eq!(current(&e), 8, "{stale}번 해제 뒤");
    }
    let seen = new.load(Ordering::Relaxed);
    assert!(wait_until(HANG, || new.load(Ordering::Relaxed) >= seen + 25), "옛 번호의 해제 뒤 8번 구독의 청크가 끊겼다");
    assert!(e.stats().mix_tap.unwrap().subscribed);
    assert_eq!(old.load(Ordering::Relaxed), old_total, "바뀐 구독(7)으로는 더 보내지 않는다");

    // 제 번호의 해제는 끝낸다. 두 번째는 아무것도 하지 않는다
    assert!(e.unsubscribe_mix_if(8));
    let tap = e.stats().mix_tap.unwrap();
    assert_eq!((tap.subscription_id, tap.subscribed), (0, false));
    assert!(!e.unsubscribe_mix_if(8));
    // 번호 없이 구독하면 엔진이 매긴 번호를 돌려준다(0이 아니고 서로 다르다)
    let a = e.subscribe_mix(counter().1).unwrap();
    assert_eq!(current(&e), a);
    let b = e.subscribe_mix(counter().1).unwrap();
    assert!(a != 0 && b != 0 && a != b, "{a} {b}");
    assert_eq!(current(&e), b);
    e.stop();
    assert_eq!(e.stats().mix_tap.map(|m| m.subscription_id).unwrap_or(0), 0, "정지 뒤에는 구독이 없다");
}

/// 실패한 구독은 앞의 구독을 건드리지 않는다(P3-22b ⑯, 설계 4절 "믹스 구독 번호"): 새 구독이 **선 뒤에야** 앞의 구독이 끝난다
/// (`Engine::swap_mix_as`). 탭 스레드를 띄우지 못했거나 번호가 0이면 앞의 구독이 그 번호 그대로 청크 · 레벨 묶음을 이어 보내고,
/// 실패한 쪽 콜백은 한 번도 불리지 않는다. 그 뒤의 성공한 구독은 평소처럼 바꾼다.
#[test]
fn failed_mix_subscribe_leaves_the_previous_subscription_delivering() {
    let _g = RT_LOCK.lock();
    let mut e = Engine::start(config(128, 5.0), Arc::new(sine_backend()), Arc::new(MixControls::default()), None).unwrap();
    let counter = || {
        let n = Arc::new(AtomicUsize::new(0));
        let c = n.clone();
        let cb: Box<dyn FnMut(Vec<u8>) + Send> = Box::new(move |_| {
            c.fetch_add(1, Ordering::Relaxed);
        });
        (n, cb)
    };
    let (old, cb) = counter();
    let bundles = Arc::new(AtomicUsize::new(0));
    let b = bundles.clone();
    e.subscribe_mix_as(7, cb, Some(Box::new(move |_| {
        b.fetch_add(1, Ordering::Relaxed);
    }))).unwrap();
    assert!(wait_until(HANG, || old.load(Ordering::Relaxed) >= 5), "7번 구독의 청크가 오지 않는다");

    // 탭 스레드 생성 실패 · 번호 0: 둘 다 오류이고 7번 구독은 그대로다
    let mut failed = Vec::new();
    for (id, fail_spawn, code) in [(8, true, Code::EngineThreadFailed), (0, false, Code::EngineMixUnavailable)] {
        if fail_spawn {
            e.fail_next_mix_tap_spawn();
        }
        let (n, cb) = counter();
        let err = e.swap_mix_as(id, cb, None).map(|_| ()).expect_err("실패해야 하는 구독이 됐다");
        assert_eq!(Code::of(&err), Some(code), "{err}");
        failed.push(n);
        let tap = mix_tap(&e);
        assert_eq!((tap.subscription_id, tap.detached, tap.detached_now), (7, 0, 0), "{id}번 구독 실패 뒤");
        let (seen, seen_bundles) = (old.load(Ordering::Relaxed), bundles.load(Ordering::Relaxed));
        assert!(wait_until(HANG, || old.load(Ordering::Relaxed) >= seen + 25), "{id}번 구독 실패 뒤 7번 구독의 청크가 끊겼다");
        assert!(wait_until(HANG, || bundles.load(Ordering::Relaxed) >= seen_bundles + 3), "{id}번 구독 실패 뒤 7번 구독의 레벨 묶음이 끊겼다");
        assert!(mix_tap(&e).subscribed, "{id}번 구독 실패 뒤 넘침 세기가 꺼졌다");
    }
    assert!(failed.iter().all(|n| n.load(Ordering::Relaxed) == 0), "실패한 구독의 콜백이 불렸다");
    assert_eq!(mix_tap(&e).dropped_frames, 0, "실패한 구독 때문에 7번 구독이 믹스를 잃었다");

    // 실패는 한 번뿐이다: 다음 구독은 7을 바꾸고, 돌려받은 7번 탭 스레드는 제때 끝난다
    let (new, cb) = counter();
    let ended = e.swap_mix_as(9, cb, None).unwrap().expect("앞의 구독(7)의 탭 스레드를 돌려받아야 한다");
    assert_eq!(mix_tap(&e).subscription_id, 9, "바꾼 순간부터 새 번호다(앞의 스레드를 기다리기 전)");
    assert!(ended.wait(), "바뀐 구독(7)의 탭 스레드가 250 ms 안에 끝나지 않았다");
    let old_total = old.load(Ordering::Relaxed);
    assert!(wait_until(HANG, || new.load(Ordering::Relaxed) >= 25), "9번 구독의 청크가 오지 않는다");
    assert_eq!(old.load(Ordering::Relaxed), old_total, "바뀐 구독(7)으로는 더 보내지 않는다");
    let tap = mix_tap(&e);
    assert!(tap.subscribed && tap.detached == 0, "{tap:?}");
    e.stop();
}

/// 붙잡을 수 있는 믹스 보내기(시험용): `slow_then_hold`를 부르면 다음 보내기 하나가 `SLOW_MS` 동안 늦고(그동안 링에 소리가 쌓여
/// 탭 스레드에 **밀린 청크**가 생긴다) 그다음 보내기가 `release`까지 돌아오지 않는다. `hold`는 바로 다음 보내기를 붙잡는다.
struct Gate {
    /// 보내기가 불린 횟수
    sent: Arc<AtomicUsize>,
    /// 0 = 흐름, 1 = 다음 하나는 늦게 하고 그다음을 붙잡기, 2 = 붙잡기, 3 = 다음 하나만 늦게
    mode: Arc<AtomicUsize>,
    /// 늦는 보내기가 시작됐다
    slowing: Arc<AtomicBool>,
    stuck: Arc<AtomicBool>,
    /// 콜백이 버려진 횟수(= 그 탭 스레드가 끝났다)
    ended: Arc<AtomicUsize>,
}

const SLOW_MS: u64 = 300;

impl Gate {
    fn new() -> Self {
        Self { sent: Default::default(), mode: Default::default(), slowing: Default::default(), stuck: Default::default(), ended: Default::default() }
    }
    fn count(&self) -> usize {
        self.sent.load(Ordering::Relaxed)
    }
    fn hold(&self) {
        self.mode.store(2, Ordering::Relaxed);
        assert!(wait_until(HANG, || self.stuck.load(Ordering::Relaxed)), "보내기가 붙잡히지 않았다");
    }
    fn slow_then_hold(&self) {
        self.mode.store(1, Ordering::Relaxed);
        assert!(wait_until(HANG, || self.stuck.load(Ordering::Relaxed)), "보내기가 붙잡히지 않았다");
    }
    /// 다음 보내기 하나가 `SLOW_MS` 동안 늦는다(그동안 링에 소리가 쌓인다). 그 보내기가 시작되면 돌아온다.
    fn slow_once(&self) {
        self.slowing.store(false, Ordering::Relaxed);
        self.mode.store(3, Ordering::Relaxed);
        assert!(wait_until(HANG, || self.slowing.load(Ordering::Relaxed)), "늦는 보내기가 시작되지 않았다");
    }
    fn is_stuck(&self) -> bool {
        self.stuck.load(Ordering::Relaxed) && self.mode.load(Ordering::Relaxed) == 2
    }
    fn release(&self) {
        self.mode.store(0, Ordering::Relaxed);
    }
    fn has_ended(&self) -> bool {
        self.ended.load(Ordering::Relaxed) == 1
    }
    /// 이 문의 보내기 하나(믹스 청크든 레벨 묶음이든 같은 모양으로 쓴다).
    fn pass(&self) -> impl FnMut() + Send + 'static {
        struct Ended(Arc<AtomicUsize>);
        impl Drop for Ended {
            fn drop(&mut self) {
                self.0.fetch_add(1, Ordering::Relaxed);
            }
        }
        let (sent, mode, slowing, stuck, gone) = (self.sent.clone(), self.mode.clone(), self.slowing.clone(), self.stuck.clone(), Ended(self.ended.clone()));
        move || {
            let _alive = &gone;
            sent.fetch_add(1, Ordering::Relaxed);
            match mode.load(Ordering::Relaxed) {
                m @ (1 | 3) => {
                    slowing.store(true, Ordering::Relaxed);
                    std::thread::sleep(Duration::from_millis(SLOW_MS));
                    mode.store(if m == 1 { 2 } else { 0 }, Ordering::Relaxed);
                }
                2 => {
                    stuck.store(true, Ordering::Relaxed);
                    while mode.load(Ordering::Relaxed) == 2 {
                        std::thread::sleep(Duration::from_millis(1));
                    }
                }
                _ => {}
            }
        }
    }
    fn chunks(&self) -> Box<dyn FnMut(Vec<u8>) + Send> {
        let mut pass = self.pass();
        Box::new(move |_| pass())
    }
}

/// 엔진을 다른 스레드로 넘겨 부른다: 서면 시험이 매달리지 않고 실패한다. 돌려준 것 = (엔진, 결과, 걸린 시간).
fn bounded<T: Send + 'static>(what: &str, mut e: Engine, f: impl FnOnce(&mut Engine) -> T + Send + 'static) -> (Engine, T, Duration) {
    let (tx, rx) = std::sync::mpsc::channel();
    let t0 = Instant::now();
    std::thread::spawn(move || {
        let r = f(&mut e);
        let _ = tx.send((e, r));
    });
    let (e, r) = rx.recv_timeout(Duration::from_secs(5)).unwrap_or_else(|_| panic!("{what}: 붙잡힌 탭 스레드를 기다리며 5초 넘게 돌아오지 않는다"));
    (e, r, t0.elapsed())
}

fn mix_tap(e: &Engine) -> band_engine::testing::engine::report::MixTapStats {
    e.stats().mix_tap.expect("도는 엔진은 믹스 탭 통계를 낸다")
}

/// 보내기(콜백)가 돌아오지 않는 탭 스레드(Tauri 채널이 붙잡힐 때 — P3-22b)가 있어도 **해제 · 다음 구독 · 엔진 정지는 서지 않는다**.
/// 전에는 셋 모두 그 스레드의 join을 한없이 기다렸다(해제는 엔진 슬롯 락을 쥔 채라 다른 엔진 커맨드도 같이 섰다).
/// 붙잡힌 스레드는 떼어 두고, 풀리면 **밀린 청크가 있어도** 더 보내지 않고 끝난다 — 그사이 새 구독이 링을 넘겨받아 제 속도로 받는다.
#[test]
fn stuck_mix_tap_does_not_block_unsubscribe_resubscribe_or_stop() {
    let _g = RT_LOCK.lock();
    let mut e = Engine::start(config(128, 5.0), Arc::new(sine_backend()), Arc::new(MixControls::default()), None).unwrap();
    let old = Gate::new();
    e.subscribe_mix_as(21, old.chunks(), None).unwrap();
    assert!(wait_until(HANG, || old.count() >= 5), "믹스 청크가 오지 않는다");
    // 보내기 하나가 늦어 링에 0.3초어치(15청크)가 쌓인 뒤, 그것을 보내던 첫 보내기가 붙잡힌다: 탭 스레드에 밀린 청크가 남아 있다
    old.slow_then_hold();
    let sent_stuck = old.count();
    assert_eq!((mix_tap(&e).detached, mix_tap(&e).detached_now), (0, 0));

    // 해제: 제 번호라 끝낸다. 붙잡힌 스레드를 상한까지만 기다리고 돌아온다
    let (e, ended_it, unsub) = bounded("해제", e, |e| e.unsubscribe_mix_if(21));
    assert!(ended_it);
    assert!(old.is_stuck(), "시험이 붙잡힌 상태를 만들지 못했다");
    let tap = mix_tap(&e);
    assert_eq!((tap.subscription_id, tap.subscribed), (0, false), "해제가 돌아오면 구독이 없다(붙잡힌 스레드가 아직 돌아도)");
    assert_eq!((tap.detached, tap.detached_now), (1, 1), "떼어 둔 스레드를 센다");
    assert!(!old.has_ended(), "붙잡힌 스레드는 아직 끝나지 않았다");

    // 다음 구독: 붙잡힌 스레드가 남아 있어도 바로 되고, 제 속도로 받는다
    let fresh = Gate::new();
    let cb = fresh.chunks();
    let (mut e, res, resub) = bounded("다음 구독", e, move |e| e.subscribe_mix_as(22, cb, None));
    res.unwrap();
    assert_eq!(mix_tap(&e).subscription_id, 22);
    let t0 = Instant::now();
    assert!(wait_until(HANG, || fresh.count() >= 50), "붙잡힌 옛 스레드가 있는 동안 새 구독의 청크가 오지 않는다");
    let first_50 = t0.elapsed();
    let dropped_before = mix_tap(&e).dropped_frames;

    // 옛 스레드가 풀린다: 밀린 청크를 더 보내지 않고 끝나며(콜백이 버려진다), 새 구독의 표시를 끄지 않는다
    old.release();
    assert!(wait_until(HANG, || old.has_ended()), "풀린 옛 탭 스레드가 끝나지 않는다");
    assert_eq!(old.count(), sent_stuck, "끝난 구독으로 밀린 청크를 더 보냈다");
    let seen = fresh.count();
    assert!(wait_until(HANG, || fresh.count() >= seen + 25), "옛 스레드가 끝난 뒤 새 구독이 끊겼다");
    let tap = mix_tap(&e);
    assert_eq!((tap.subscription_id, tap.subscribed), (22, true), "늦게 끝난 옛 스레드가 새 구독의 표시를 껐다");
    assert_eq!(tap.dropped_frames, dropped_before, "옛 스레드가 풀리는 동안 새 구독이 소리를 잃었다");
    assert_eq!((tap.detached, tap.detached_now), (1, 0), "떼인 스레드가 끝나면 지금 수가 내려간다");
    assert!(e.unsubscribe_mix_if(22));
    assert_eq!(mix_tap(&e).detached, 1, "제때 끝난 스레드는 떼인 것으로 세지 않는다");

    // 엔진 정지: 붙잡힌 탭 스레드가 있어도 끝난다
    let last = Gate::new();
    e.subscribe_mix_as(23, last.chunks(), None).unwrap();
    last.hold();
    let (e, (), stop) = bounded("엔진 정지", e, |e| e.stop());
    assert_eq!(e.stats().mix_tap.map(|m| (m.subscription_id, m.subscribed)).unwrap_or_default(), (0, false), "정지 뒤에는 구독이 없다");
    assert!(last.is_stuck(), "정지하는 동안 탭 스레드는 붙잡혀 있었다");
    last.release();
    println!(
        "TAP-STUCK 48 kHz · 128프레임: 붙잡힌 탭 스레드가 있을 때 해제 {} ms · 다음 구독 {} ms · 새 구독 첫 50청크(1초어치) {} ms · 엔진 정지 {} ms",
        unsub.as_millis(),
        resub.as_millis(),
        first_50.as_millis(),
        stop.as_millis()
    );
}

/// **레벨 묶음** 보내기에서 붙잡힌 탭 스레드(앱은 늘 레벨과 함께 구독한다): 풀린 뒤 링을 읽지 않고 끝난다. 이 길에서는 풀린
/// 스레드가 곧바로 링 읽기로 돌아가므로, 링의 주인 확인(`TapReader::drain`)만이 새 구독의 소리를 빼 가는 것을 막는다.
#[test]
fn mix_tap_stuck_in_levels_send_never_reads_the_ring_again() {
    let _g = RT_LOCK.lock();
    let mut e = Engine::start(config(128, 5.0), Arc::new(sine_backend()), Arc::new(MixControls::default()), None).unwrap();
    let (old_chunks, old_levels) = (Gate::new(), Gate::new());
    let mut levels = old_levels.pass();
    e.subscribe_mix_as(31, old_chunks.chunks(), Some(Box::new(move |_| levels()))).unwrap();
    assert!(wait_until(HANG, || old_levels.count() >= 3), "레벨 묶음이 오지 않는다");
    old_levels.hold();
    let chunks_stuck = old_chunks.count();
    let (mut e, ended_it, _) = bounded("해제", e, |e| e.unsubscribe_mix_if(31));
    assert!(ended_it && old_levels.is_stuck());

    // 새 구독은 받은 소리(440 Hz 사인)를 모은다
    let xruns_before = e.stats().xruns;
    let fresh = Gate::new();
    let heard: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::new()));
    let (h, mut pass) = (heard.clone(), fresh.pass());
    e.subscribe_mix_as(
        32,
        Box::new(move |bytes| {
            h.lock().extend(bytes.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)));
            pass();
        }),
        None,
    )
    .unwrap();
    assert!(wait_until(HANG, || fresh.count() >= 25), "새 구독의 청크가 오지 않는다");
    // 새 구독의 보내기 하나가 늦는 동안(링에 0.3초어치가 쌓인다) 옛 스레드가 풀린다: 옛 스레드는 그 쌓인 소리를 꺼내지 않는다
    // (꺼내면 새 구독이 받을 소리가 그만큼 빠진다 — 사인이 끊긴다)
    fresh.slow_once();
    old_levels.release();
    assert!(wait_until(HANG, || old_chunks.has_ended() && old_levels.has_ended()), "풀린 옛 탭 스레드가 끝나지 않는다");
    assert_eq!(old_chunks.count(), chunks_stuck, "끝난 구독이 링을 읽어 청크를 보냈다");
    let seen = fresh.count();
    assert!(wait_until(HANG, || fresh.count() >= seen + 50), "옛 스레드가 끝난 뒤 새 구독이 끊겼다");
    let tap = mix_tap(&e);
    assert_eq!((tap.subscription_id, tap.subscribed, tap.detached_now), (32, true, 0));
    // 새 구독을 건 뒤에 난 xrun만 끊김을 설명할 수 있다
    let (xruns, dropped) = (e.stats().xruns - xruns_before, tap.dropped_frames);
    e.stop();
    let heard = heard.lock();
    let peak = heard.iter().fold(0f32, |m, x| m.max(x.abs()));
    assert!(peak > 0.1, "양성 대조: 믹스 탭에 사인이 실려야 한다(정점 {peak})");
    let c = analyze(&heard, 4800);
    assert!(c.samples >= 48_000, "{c:?}");
    assert_eq!(dropped, 0, "시험 조건: 링이 넘치지 않아야 한다");
    assert_gaps_explained_by_xruns(&c, xruns, "옛 탭 스레드가 풀린 뒤 새 구독이 받은 소리");
}

/// 떼인 스레드와 **같은 번호**로 다시 구독해도(화면이 번호를 다시 쓰거나 엔진 API를 직접 부를 때) 늦게 끝난 옛 스레드가 새
/// 구독을 끄지 않는다: 링의 주인은 화면의 번호가 아니라 엔진이 구독마다 매기는 세대로 가린다.
#[test]
fn detached_mix_tap_cannot_end_a_newer_subscription_with_the_same_id() {
    let _g = RT_LOCK.lock();
    let mut e = Engine::start(config(128, 5.0), Arc::new(sine_backend()), Arc::new(MixControls::default()), None).unwrap();
    let old = Gate::new();
    e.subscribe_mix_as(41, old.chunks(), None).unwrap();
    assert!(wait_until(HANG, || old.count() >= 5), "믹스 청크가 오지 않는다");
    old.hold();
    let (mut e, ended_it, _) = bounded("해제", e, |e| e.unsubscribe_mix_if(41));
    assert!(ended_it && old.is_stuck());

    let fresh = Gate::new();
    e.subscribe_mix_as(41, fresh.chunks(), None).unwrap();
    assert!(wait_until(HANG, || fresh.count() >= 10), "같은 번호의 새 구독에 청크가 오지 않는다");
    old.release();
    assert!(wait_until(HANG, || old.has_ended()), "풀린 옛 탭 스레드가 끝나지 않는다");
    let seen = fresh.count();
    assert!(wait_until(HANG, || fresh.count() >= seen + 25), "같은 번호의 옛 스레드가 끝나며 새 구독을 껐다");
    let tap = mix_tap(&e);
    assert_eq!((tap.subscription_id, tap.subscribed), (41, true), "같은 번호의 옛 스레드가 끝나며 새 구독의 표시를 껐다");
    assert!(e.unsubscribe_mix_if(41));
    e.stop();
}

/// 떼인 탭 스레드는 네트워크 상태(UDP 소켓 · 세션 키)를 붙들지 않는다: 보내기에 붙잡힌 탭 스레드가 남아 있어도 엔진이 정지하면
/// 소켓이 닫혀, **같은 UDP 포트**(사용자가 고정한 `udpPort`)로 바로 다시 시작할 수 있다. 앱처럼 레벨과 함께 구독한다 — 레벨의
/// ssrc → 피어 ID 찾기가 네트워크 상태를 본다.
#[test]
fn engine_stop_with_a_stuck_mix_tap_releases_the_udp_port() {
    let _g = RT_LOCK.lock();
    // 빈 포트 하나를 골라 고정한다
    let port = UdpSocket::bind(("0.0.0.0", 0)).unwrap().local_addr().unwrap().port();
    let net = || NetOptions { port, ..test_net() };
    let start = || Engine::start(config(128, 5.0), Arc::new(sine_backend()), Arc::new(MixControls::default()), Some(("alice".into(), net())));
    let mut e = start().unwrap();
    assert_eq!(local_addr(&e).port(), port);
    assert!(UdpSocket::bind(("0.0.0.0", port)).is_err(), "양성 대조: 엔진이 도는 동안에는 그 포트를 열 수 없다");
    let gate = Gate::new();
    e.subscribe_mix_as(51, gate.chunks(), Some(Box::new(|_| {}))).unwrap();
    assert!(wait_until(HANG, || gate.count() >= 5), "믹스 청크가 오지 않는다");
    gate.hold();
    let (e, (), _) = bounded("엔진 정지", e, |e| e.stop());
    assert!(gate.is_stuck() && !gate.has_ended(), "정지 뒤에도 탭 스레드는 붙잡혀 있다");
    // 붙잡힌 스레드가 남아 있는 채로 같은 포트에 다시 시작한다
    let mut again = start().unwrap_or_else(|err| panic!("붙잡힌 탭 스레드가 UDP 포트를 붙들고 있다: {err}"));
    assert_eq!(local_addr(&again).port(), port);
    assert!(!gate.has_ended());
    again.stop();
    gate.release();
    assert!(wait_until(HANG, || gate.has_ended()), "풀린 옛 탭 스레드가 끝나지 않는다");
    drop(e);
}

/// 측정(P3-22b, 단언 없음 — PR 수치): 믹스 탭의 받는 쪽이 멎은 실행과 멎지 않은 실행을 번갈아 돌려 xrun·출력 콜백 실행시간을 견준다.
/// 한 실행 = 엔진 하나(가짜 장치 48 kHz · 128프레임, 사인 입력)에 구독 → 2.6초(멎는 쪽은 그동안 보내기 하나가 돌아오지 않는다 — 링 2초가
/// 차고 넘친다) → 풀고 1초(링에 남은 2초어치를 탭 스레드가 한꺼번에 리샘플·보내는 구간). 두 쪽 모두 같은 간격으로 통계를 읽는다.
/// 횟수는 `BAND_TAP_STALL_ROUNDS`(기본 10쌍).
#[test]
#[ignore = "realtime: 측정 전용(단언 없음). 결정적 짝 engine::rt::tests::full_tap_ring_drops_new_samples_and_never_changes_device_output, stalled_mix_consumer_loses_new_tap_audio_and_the_loss_is_counted"]
fn stalled_mix_consumer_vs_flowing_playback_measure() {
    let _g = RT_LOCK.lock();
    let rounds: usize = std::env::var("BAND_TAP_STALL_ROUNDS").ok().and_then(|v| v.parse().ok()).unwrap_or(10);
    // (멎은 동안 xrun, 풀린 뒤 1초 xrun, 콜백 최대 µs — 멎은 동안, 풀린 뒤, 버린 프레임, 멎은 뒤 첫 xrun까지 ms)
    let run = |stall: bool| -> (u64, u64, f32, f32, u64, Option<u128>) {
        let mut e = Engine::start(config(128, 5.0), Arc::new(sine_backend()), Arc::new(MixControls::default()), None).unwrap();
        let chunks = Arc::new(AtomicUsize::new(0));
        let hold = Arc::new(AtomicBool::new(false));
        let (n, h) = (chunks.clone(), hold.clone());
        // 멎는 동안 탭 스레드는 자면서 기다린다(앱의 채널 보내기처럼 — 깨어나 돌며 기다리면 그 자체가 부하다)
        let (release, released) = std::sync::mpsc::channel::<()>();
        e.subscribe_mix(Box::new(move |_| {
            n.fetch_add(1, Ordering::Relaxed);
            if h.swap(false, Ordering::Relaxed) {
                let _ = released.recv();
            }
        }))
        .unwrap();
        assert!(wait_until(HANG, || chunks.load(Ordering::Relaxed) >= 50), "믹스 청크가 오지 않는다");
        // 통계 창(2초)을 한 번 넘겨 시작 구간을 턴다
        std::thread::sleep(Duration::from_millis(2100));
        let _ = e.stats();
        let phase = |e: &Engine, d: Duration| -> (u64, f32, Option<u128>) {
            let (x0, t0) = (e.stats().xruns, Instant::now());
            let (mut worst, mut first) = (0f32, None);
            while t0.elapsed() < d {
                std::thread::sleep(Duration::from_millis(10));
                let s = e.stats();
                worst = worst.max(s.cpu.callback_max_us);
                if s.xruns > x0 && first.is_none() {
                    first = Some(t0.elapsed().as_millis());
                }
            }
            (e.stats().xruns - x0, worst, first)
        };
        hold.store(stall, Ordering::Relaxed);
        let (x_hold, cb_hold, first) = phase(&e, Duration::from_millis(2600));
        hold.store(false, Ordering::Relaxed);
        let _ = release.send(());
        let (x_after, cb_after, _) = phase(&e, Duration::from_millis(1000));
        let dropped = e.stats().mix_tap.map_or(0, |m| m.dropped_frames);
        e.stop();
        (x_hold, x_after, cb_hold, cb_after, dropped, first)
    };
    let mut sum = [[0u64; 2]; 2];
    let mut worst = [[0f32; 2]; 2];
    for i in 0..rounds {
        // 순서를 번갈아(앞뒤 치우침)
        for stall in if i % 2 == 0 { [false, true] } else { [true, false] } {
            let (xh, xa, ch, ca, dropped, first) = run(stall);
            let k = stall as usize;
            sum[k][0] += xh;
            sum[k][1] += xa;
            worst[k][0] = worst[k][0].max(ch);
            worst[k][1] = worst[k][1].max(ca);
            println!("TAP-STALL-AB {i} {}: xrun 2.6초 {xh} · 풀린 뒤 1초 {xa}, 콜백 최대 {ch:.0} · {ca:.0} µs, 버린 프레임 {dropped}, 첫 xrun {first:?} ms", if stall { "멎음" } else { "흐름" });
        }
    }
    println!(
        "TAP-STALL-AB 합({rounds}쌍): 흐름 xrun {} · {} (콜백 최대 {:.0} · {:.0} µs) / 멎음 xrun {} · {} (콜백 최대 {:.0} · {:.0} µs)",
        sum[0][0], sum[0][1], worst[0][0], worst[0][1], sum[1][0], sum[1][1], worst[1][0], worst[1][1]
    );
}

/// 믹스 탭 스레드(`band-mix-tap` — 관람 방송의 믹스 청크와 연주자별 레벨 묶음을 낸다)는 다른 프로그램이 코어를 다 써도 제때 깬다.
///
/// 보통 우선순위(8)로 두면 같은 코어에서 도는 다른 프로그램의 스레드가 물러날 때까지 5 ms 잠에서 돌아오지 못해 레벨 묶음(기대
/// 100 ms)이 빈다(제품 모양 측정에서 올리기 전 최대 910 ms — `docs/overhaul/ui-audio-contention-2026-12-30.md` 결과 8). 그 모양을
/// 세게 만든다: 탭 스레드를 코어 하나에 묶고 그 코어에 헛도는 스레드 6개를 묶는다(엔진의 RT 스레드는 묶지 않는다 — 소리는 평소대로
/// 흐른다). 헛도는 스레드는 "보통보다 한 단계 위"(9)다 — 앞 창인 프로그램의 스레드는 깰 때마다 Windows가 8에서 9~10으로 잠깐 올려
/// 주므로, 계속 그리는 화면은 보통 우선순위 스레드에게 그렇게 보인다(8짜리 헛도는 스레드로는 50 ms쯤만 밀린다). 이 합성 조건은
/// 제품 측정보다 세다: 올리지 않은 탭은 137~2523 ms까지 밀렸다(PR #389에서 돌린 23번 가운데 22번이 200 ms 초과).
///
/// 단언하는 것: 제품 설정(`Auto`)에서 탭 스레드가 보통보다 위로 올라가고, 그 높이가 10이면 묶음 간격이 200 ms 아래다.
/// 단언하지 않는 것(적기만 한다):
/// - 올리지 않은 쪽(`Off`)이 얼마나 밀리는지 — Windows가 굶는 스레드를 가끔 돌려 주어 실행마다 크게 흔들린다.
/// - 9로만 올린 쪽(`AboveNormal` — MMCSS 등록이 안 되는 PC의 높이). 헛도는 스레드와 같은 높이인데도 이 시험대에서는 6번 가운데 5번이
///   116~128 ms로 10과 거의 같았고 한 번만 652 ms였다(잠에서 깬 스레드를 Windows가 잠깐 올려 주어 같은 높이의 헛도는 스레드를
///   밀어낸다). 그래서 **이 시험은 9와 10을 간격으로 믿을 만하게 가르지 못한다** — 높이가 10인지는 OS 우선순위 값으로만 본다(결정적 짝 단위 테스트도 같은 값을 본다). 9가
///   모자란 경우(9보다 높은 스레드가 코어를 쓰는 PC — `sys::prio::tune_feeder_thread`의 CI 기록)는 여기서 만들지 않는다. 제품 모양
///   측정(2코어 · 화면 8장 · 다른 프로그램 부하)에서는 9가 15실행 가운데 4실행에서 200 ms를 넘었고(최대 265 ms) 10은 넘지 않았다.
#[cfg(windows)]
#[test]
#[ignore = "realtime: 결정적 짝 sys::prio::tests::tap_thread_is_raised_above_apps_unless_switched_off"]
fn level_bundles_keep_their_pace_when_normal_threads_hog_the_tap_threads_core() {
    use band_engine::testing::sys::prio::{set_tap_promotion, TapPromotion};
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, GetCurrentThread, GetProcessAffinityMask, GetThreadPriority, SetThreadAffinityMask, SetThreadPriority, THREAD_PRIORITY_ABOVE_NORMAL, THREAD_PRIORITY_HIGHEST,
    };
    let _g = RT_LOCK.lock();
    // 이 프로세스가 쓸 수 있는 코어 가운데 마지막 하나
    let (mut allowed, mut system) = (0usize, 0usize);
    // SAFETY: 현재 프로세스의 가짜 핸들과 유효한 출력 포인터 둘.
    assert!(unsafe { GetProcessAffinityMask(GetCurrentProcess(), &mut allowed, &mut system) } != 0 && allowed != 0);
    let core = 1usize << (usize::BITS - 1 - allowed.leading_zeros());
    // SAFETY: 현재 스레드의 가짜 핸들. 허용된 코어 하나로만 좁힌다.
    let pin = move || unsafe { SetThreadAffinityMask(GetCurrentThread(), core) != 0 };

    /// 시험이 어떻게 끝나든(단언 실패 포함) 헛도는 스레드를 세우고 스위치를 제품 값으로 되돌린다.
    struct Cleanup {
        stop: Arc<AtomicBool>,
        hogs: Vec<JoinHandle<()>>,
    }
    impl Drop for Cleanup {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            for h in self.hogs.drain(..) {
                let _ = h.join();
            }
            set_tap_promotion(TapPromotion::Auto);
        }
    }
    let stop = Arc::new(AtomicBool::new(false));
    let hog_ready = Arc::new(AtomicUsize::new(0));
    let cleanup = Cleanup {
        stop: stop.clone(),
        hogs: (0..6)
            .map(|_| {
                let (stop, ready) = (stop.clone(), hog_ready.clone());
                std::thread::spawn(move || {
                    // SAFETY: 현재 스레드의 가짜 핸들.
                    if pin() && unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_ABOVE_NORMAL) } != 0 {
                        ready.fetch_add(1, Ordering::Relaxed);
                    }
                    while !stop.load(Ordering::Relaxed) {
                        std::hint::spin_loop();
                    }
                })
            })
            .collect(),
    };
    assert!(wait_until(HANG, || hog_ready.load(Ordering::Relaxed) == 6), "헛도는 스레드를 코어에 묶거나 올리지 못했다");

    // 탭 스레드를 한 번 돌려 본다: (묶음 간격 최대 ms, 묶음 수, 그 스레드의 OS 우선순위 값)
    let run = |mode: TapPromotion| -> (f32, usize, i32) {
        set_tap_promotion(mode);
        let mut e = Engine::start(config(128, 5.0), Arc::new(FakeBackend::silence(48_000)), Arc::new(MixControls::default()), None).unwrap();
        let pinned = Arc::new(AtomicUsize::new(0));
        let prio = Arc::new(std::sync::atomic::AtomicI32::new(i32::MIN));
        let stamps: Arc<Mutex<Vec<Instant>>> = Arc::new(Mutex::new(Vec::new()));
        let (pd, pr, st) = (pinned.clone(), prio.clone(), stamps.clone());
        e.subscribe_mix_with_levels(
            Box::new(move |_| {
                // 탭 스레드에서 불린다: 처음 한 번 그 스레드를 헛도는 스레드들과 같은 코어에 묶는다(1 = 묶음, 2 = 묶지 못함)
                if pd.load(Ordering::Relaxed) == 0 {
                    // SAFETY: 현재 스레드의 가짜 핸들로 값을 읽기만 한다.
                    pr.store(unsafe { GetThreadPriority(GetCurrentThread()) }, Ordering::Relaxed);
                    pd.store(if pin() { 1 } else { 2 }, Ordering::Relaxed);
                }
            }),
            Some(Box::new(move |_| st.lock().push(Instant::now()))),
        )
        .unwrap();
        assert!(wait_until(HANG, || pinned.load(Ordering::Relaxed) != 0), "믹스 청크가 오지 않는다");
        assert_eq!(pinned.load(Ordering::Relaxed), 1, "탭 스레드를 코어에 묶지 못했다");
        // 묶인 뒤의 묶음만 센다(앞의 하나는 버린다)
        std::thread::sleep(Duration::from_millis(300));
        let (from, t0) = (stamps.lock().len(), Instant::now());
        std::thread::sleep(Duration::from_secs(4));
        let t1 = Instant::now();
        e.unsubscribe_mix();
        let got: Vec<Instant> = stamps.lock()[from..].iter().copied().filter(|t| *t <= t1).collect();
        // 재는 4초의 처음·끝도 경계로 넣는다: 묶음이 아예 오지 않은 구간(끝까지 굶은 스레드)도 간격으로 센다
        let edges: Vec<Instant> = std::iter::once(t0).chain(got.iter().copied()).chain(std::iter::once(t1)).collect();
        let worst = edges.windows(2).map(|w| (w[1] - w[0]).as_secs_f32() * 1000.0).fold(0.0, f32::max);
        (worst, got.len(), prio.load(Ordering::Relaxed))
    };
    let (normal_gap, normal_n, normal_prio) = run(TapPromotion::Off);
    let (nine_gap, nine_n, nine_prio) = run(TapPromotion::AboveNormal);
    let (raised_gap, raised_n, raised_prio) = run(TapPromotion::Auto);
    drop(cleanup);
    println!(
        "TAP-STARVE 같은 코어에 헛도는 스레드 6개(우선순위 값 1): 올리지 않음(값 {normal_prio}) 묶음 {normal_n}개·간격 최대 {normal_gap:.0} ms → 9로만(값 {nine_prio}) {nine_n}개·{nine_gap:.0} ms → 제품(값 {raised_prio}) {raised_n}개·{raised_gap:.0} ms"
    );
    assert_eq!(normal_prio, 0, "스위치를 껐는데 탭 스레드가 보통 우선순위가 아니다");
    assert_eq!(nine_prio, THREAD_PRIORITY_ABOVE_NORMAL, "9로만 올리라는 스위치가 듣지 않았다");
    assert!(raised_prio > 0, "탭 스레드가 보통 앱보다 위로 올라가지 않았다: {raised_prio}");
    // MMCSS 등록이 안 되는 PC에서는 제품도 9다 — 그때는 올라갔는지만 본다(위 문서 주석)
    if raised_prio == THREAD_PRIORITY_HIGHEST {
        assert!(raised_n >= 30 && raised_gap < 200.0, "코어를 뺏기자 레벨 묶음이 밀렸다: 4초에 {raised_n}개, 간격 최대 {raised_gap:.0} ms(기대 약 100 ms)");
    }
    if normal_gap <= 200.0 {
        println!("TAP-STARVE 참고: 이번 실행에서는 올리지 않은 탭 스레드도 굶지 않았다({normal_gap:.0} ms) — 올린 쪽 간격 단언은 이번에 아무것도 가르지 못했다");
    }
}
