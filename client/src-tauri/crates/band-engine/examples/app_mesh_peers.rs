//! 앱 경로 레벨 간격 측정(`scripts/app-level-gap.mjs`, MEASURE.md 11절)의 **상대 연주자들**: 가짜 장치 엔진 N개(p1..pN)를 한
//! 프로세스에서 띄워 서로, 그리고 밖의 엔진 하나(실제 앱 — `level-probe` 피처로 가짜 장치를 쓰는 `band.exe`)와 실제 UDP
//! (127.0.0.1)로 풀메시를 이룬다. 앱 쪽은 실제 커맨드(`engine_start`·`engine_add_peer`)로 붙는다.
//!
//! 표준 출력(줄마다 JSON 하나) / 표준 입력(줄):
//! 1. 뜨면 `{"peers":[{"peerId":"p1","descriptor":{…}}, …]}` — 앱이 `engine_add_peer`에 그대로 넘길 값(루프백 후보 하나).
//! 2. 입력 `app <LocalDescriptor JSON>` — 앱 엔진(피어 ID `app`)을 모든 엔진에 더하고, 다 이어지면 `{"connected":true}`.
//! 3. 입력 `measure` — 재기 시작(누적값 기준을 뜨고 1초마다 통계를 읽는다). `{"measuring":true}`.
//! 4. 입력 `finish` — 결과 JSON 한 줄을 내고 끝난다. 입력이 닫혀도 끝난다(결과 없음).
//!
//! 결과: 이 엔진들이 **앱에서 온 소리**를 얼마나 은닉했나(`fromApp`)와 상대끼리의 값(`amongPeers`), xrun, 그리고 엔진과 무관한
//! 감시 스레드가 본 멈춤(`stall` — 시스템 전체의 타이머 깨우기 멈춤을 가른다, `probe-stall-2026-12-30.md`).
//!
//! ```text
//! cd client/src-tauri
//! cargo build --release -p band-engine --example app_mesh_peers
//! ```

use std::io::{BufRead, Write};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use band_dsp::config::{CodecKind, EngineConfig};
use band_dsp::mixer::MixControls;
use band_dsp::types::PeerStateKind;
use band_engine::testing::engine::device::fake::FakeBackend;
use band_engine::testing::engine::report::EngineStats;
use band_engine::testing::engine::Engine;
use band_engine::testing::net::peer::{Candidate, CandidateKind, LocalDescriptor};
use band_engine::testing::net::NetOptions;
use band_engine::testing::sys::stall::{StallWatch, DEFAULT_THRESHOLD};
use serde_json::{json, Value};

const RATE: u32 = 48_000;
const APP_ID: &str = "app";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);

/// 균형 프리셋(`ui_load_probe`·클라이언트 `ENGINE_PRESETS`와 같은 값) — 앱 쪽 스크립트도 같은 값을 `engine_start`에 넘긴다.
fn config() -> EngineConfig {
    EngineConfig { buffer_size: 128, frame_ms: 5.0, codec: CodecKind::Opus, channels: 1, input_channels: vec![0], jitter_min_ms: Some(0.0), jitter_max_ms: Some(80.0), jitter_profile: Some(0.5), ..Default::default() }
}

fn net() -> NetOptions {
    NetOptions { port: 0, stun_servers: vec![], gather_lan: false, extra_candidates: vec![], allow_loopback_candidates: true, cancel: None }
}

fn loopback_descriptor(e: &Engine) -> LocalDescriptor {
    let addr: SocketAddr = format!("127.0.0.1:{}", e.local_port().expect("net")).parse().expect("addr");
    LocalDescriptor { candidates: vec![Candidate { kind: CandidateKind::Lan, addr: addr.to_string() }], ..e.descriptor().expect("descriptor").clone() }
}

fn backend(i: usize) -> FakeBackend {
    let hz = 220.0 * (i + 2) as f64;
    let mut b = FakeBackend::new(
        RATE,
        Arc::new(move |start: u64, ch: usize, buf: &mut [f32]| {
            for (k, frame) in buf.chunks_exact_mut(ch.max(1)).enumerate() {
                let t = (start + k as u64) as f64 / RATE as f64;
                frame.fill((t * hz * std::f64::consts::TAU).sin() as f32 * 0.3);
            }
        }),
    );
    b.record_output = false;
    b.wake_jitter_us = 0;
    b.seed = 0x7a20 + i as u64;
    b
}

/// 한 갈래(앱에서 온 소리 / 상대끼리)의 누적: 은닉·늦은 패킷의 처음 값과 1초 표본.
#[derive(Default)]
struct Links {
    links: usize,
    concealed0: u64,
    late0: u64,
    concealed: u64,
    late: u64,
    buffer_ms: Vec<f32>,
    conceal_win_max: f32,
    off_secs: u32,
}

impl Links {
    fn read(&mut self, stats: &[EngineStats], from_app: bool, first: bool) {
        let peers = || stats.iter().flat_map(|s| s.peers.iter()).filter(|p| (p.peer_id == APP_ID) == from_app);
        let (concealed, late) = (peers().map(|p| p.concealed).sum::<u64>(), peers().map(|p| p.late).sum::<u64>());
        if first {
            (self.links, self.concealed0, self.late0) = (peers().count(), concealed, late);
            return;
        }
        (self.concealed, self.late) = (concealed.saturating_sub(self.concealed0), late.saturating_sub(self.late0));
        for p in peers() {
            self.buffer_ms.push(p.buffer_ms);
            self.conceal_win_max = self.conceal_win_max.max(p.conceal_pct);
            self.off_secs += u32::from(p.state != PeerStateKind::Connected);
        }
    }

    fn json(&self, elapsed_s: f64, frame_ms: f32) -> Value {
        let mut b: Vec<f32> = self.buffer_ms.iter().copied().filter(|x| x.is_finite()).collect();
        b.sort_by(|x, y| x.total_cmp(y));
        let q = |p: f64| (!b.is_empty()).then(|| b[((p * b.len() as f64).ceil() as usize).clamp(1, b.len()) - 1]);
        let frames = elapsed_s * 1000.0 / frame_ms as f64 * self.links as f64;
        json!({
            "links": self.links,
            "concealedFrames": self.concealed,
            "latePackets": self.late,
            "concealPct": if frames > 0.0 { self.concealed as f64 / frames * 100.0 } else { 0.0 },
            "concealWinMaxPct": self.conceal_win_max,
            "bufferMs": { "p50": q(0.5), "p99": q(0.99), "max": b.last() },
            "disconnectedPeerSeconds": self.off_secs,
        })
    }
}

fn say(v: Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{v}").and_then(|()| out.flush());
}

fn main() -> Result<(), String> {
    let n: usize = std::env::args().skip_while(|a| a != "--peers").nth(1).and_then(|v| v.parse().ok()).filter(|n| (1..=5).contains(n)).ok_or("app_mesh_peers --peers 1..5")?;
    let cfg = config();
    let t0 = Instant::now();
    let watch = StallWatch::start(t0, DEFAULT_THRESHOLD, false);
    let mut engines = Vec::with_capacity(n);
    for i in 0..n {
        engines.push(Engine::start(cfg.clone(), Arc::new(backend(i)), Arc::new(MixControls::default()), Some((format!("p{}", i + 1), net())))?);
    }
    let descriptors: Vec<LocalDescriptor> = engines.iter().map(loopback_descriptor).collect();
    for (i, e) in engines.iter().enumerate() {
        for (j, d) in descriptors.iter().enumerate() {
            if i != j {
                e.add_peer(format!("p{}", j + 1), d)?;
            }
        }
    }
    say(json!({ "peers": descriptors.iter().enumerate().map(|(i, d)| json!({ "peerId": format!("p{}", i + 1), "descriptor": d })).collect::<Vec<_>>() }));

    let stop = Arc::new(AtomicBool::new(false));
    let engines = Arc::new(engines);
    let mut sampler: Option<std::thread::JoinHandle<(Links, Links, u64, f64)>> = None;
    let mut watch = Some(watch);
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let line = line.trim();
        if let Some(desc) = line.strip_prefix("app ") {
            let desc: LocalDescriptor = serde_json::from_str(desc).map_err(|e| format!("앱 descriptor: {e}"))?;
            for e in engines.iter() {
                e.add_peer(APP_ID.into(), &desc)?;
            }
            let t = Instant::now();
            while !engines.iter().all(|e| {
                let s = e.stats();
                s.peers.len() == n && s.peers.iter().all(|p| p.state == PeerStateKind::Connected)
            }) {
                if t.elapsed() > CONNECT_TIMEOUT {
                    return Err("앱 엔진과 이어지지 않았다(30초)".into());
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            say(json!({ "connected": true }));
        } else if line == "measure" && sampler.is_none() {
            if let Some(w) = &watch {
                w.arm();
            }
            let (engines, stop) = (engines.clone(), stop.clone());
            sampler = Some(std::thread::spawn(move || {
                let read = || engines.iter().map(|e| e.stats()).collect::<Vec<_>>();
                let (mut app, mut among) = (Links::default(), Links::default());
                let first = read();
                app.read(&first, true, true);
                among.read(&first, false, true);
                let x0: u64 = first.iter().map(|s| s.xruns).sum();
                let m0 = Instant::now();
                let mut next = m0 + Duration::from_secs(1);
                loop {
                    // 끝내라는 말을 0.1초 안에 듣는다(표본은 1초마다)
                    while Instant::now() < next && !stop.load(Ordering::Relaxed) {
                        std::thread::sleep(Duration::from_millis(100));
                    }
                    let s = read();
                    app.read(&s, true, false);
                    among.read(&s, false, false);
                    let xruns = s.iter().map(|x| x.xruns).sum::<u64>().saturating_sub(x0);
                    if stop.load(Ordering::Relaxed) {
                        return (app, among, xruns, m0.elapsed().as_secs_f64());
                    }
                    next += Duration::from_secs(1);
                }
            }));
            say(json!({ "measuring": true }));
        } else if line == "finish" {
            stop.store(true, Ordering::SeqCst);
            let Some((app, among, xruns, elapsed_s)) = sampler.take().and_then(|h| h.join().ok()) else { break };
            let watched = watch.take().map(StallWatch::finish);
            let stalls: Vec<Value> = watched.iter().flat_map(|w| w.stalls.iter()).map(|s| json!({ "who": s.who, "startS": s.start_ns as f64 / 1e9, "lenMs": s.len_ns as f64 / 1e6 })).collect();
            say(json!({
                "tool": "app_mesh_peers",
                "peers": n,
                "measuredS": elapsed_s,
                "frameMs": cfg.frame_ms,
                "xruns": xruns,
                "fromApp": app.json(elapsed_s, cfg.frame_ms),
                "amongPeers": among.json(elapsed_s, cfg.frame_ms),
                "stall": {
                    "thresholdMs": DEFAULT_THRESHOLD.as_secs_f64() * 1000.0,
                    "count": stalls.len(),
                    "watchSleepMaxUs": watched.as_ref().map(|w| w.max_us.0),
                    "watchParkMaxUs": watched.as_ref().map(|w| w.max_us.1),
                    "stalls": stalls,
                },
            }));
            break;
        }
    }
    stop.store(true, Ordering::SeqCst);
    if let Some(h) = sampler {
        let _ = h.join();
    }
    if let Ok(mut engines) = Arc::try_unwrap(engines) {
        for e in engines.iter_mut() {
            e.stop();
        }
    }
    Ok(())
}
