//! 웹 관람 끝에서 끝 시험(`client/e2e/real-viewer.e2e.ts`)의 "실제 보내는 쪽": 엔진 둘을 한 프로세스에서 실제 UDP(127.0.0.1)로 잇고,
//! 방송 담당 엔진이 `subscribe_mix_with_levels`로 내는 관객 PA 청크와 연주자별 레벨 묶음을 표준 출력으로 낸다.
//!
//! - 연주자 엔진 A: 가짜 입력 장치가 440 Hz 사인(음량이 2초 주기로 30 dB 오르내린다 — `tone on`일 때만, 아니면 무음)을 낸다.
//!   실제 워커·Opus 인코드·암호화·UDP 송신을 거친다.
//! - 방송 담당 엔진 B: 무음 입력. A를 피어로 받아 지터 버퍼·디코드·믹스를 거친 PA 믹스(48 kHz 스테레오 f32 LE 20 ms)와 100 ms
//!   레벨 묶음을 구독한다 — 앱의 `engine_subscribe_mix`가 받는 바로 그 바이트·구조다.
//!
//! 장치는 가짜(`FakeBackend`)이고 손실·지터 없는 루프백이다. Tauri IPC는 거치지 않는다(시험 프로세스가 이 출력을 페이지에 옮긴다).
//!
//! 표준 출력(틀): 1바이트 종류 + u32 LE 길이 + 본문. `S` = 상태 JSON `{"descriptor": B의 LocalDescriptor}`(맨 처음 한 번),
//! `C` = 믹스 청크(원시 바이트), `L` = 레벨 묶음 JSON(`MixLevels`, camelCase).
//! 표준 입력(줄): `tone on|off`, `peer <id>`(연주자가 그 id로 다시 들어온 것처럼 A를 새로 띄워 B에 그 id로 등록한다 — 레벨 묶음의 `peerId`가 된다), `quit`. 입력이 닫히면 끝난다.
//!
//! ```text
//! cd client/src-tauri
//! cargo build -p band-engine --example viewer_feed
//! VIEWER_FEED_BIN=<target>/debug/examples/viewer_feed npx playwright test e2e/real-viewer.e2e.ts --project=chromium   # client/ 에서
//! ```

use std::io::{BufRead, Write};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use band_dsp::config::{CodecKind, EngineConfig};
use band_dsp::mixer::MixControls;
use band_dsp::types::PeerStateKind;
use band_engine::testing::engine::device::fake::{FakeBackend, SourceFn};
use band_engine::testing::engine::Engine;
use band_engine::testing::net::peer::{Candidate, CandidateKind, LocalDescriptor};
use band_engine::testing::net::NetOptions;
use parking_lot::Mutex;

const SAMPLE_RATE: f64 = 48_000.0;
const TONE_HZ: f64 = 440.0;
/// 음량이 오르내리는 주기(초)·깊이(dB)·꼭대기 진폭 — `client/e2e/real/feed.ts`의 `toneAmplitude`와 같은 식
const SWING_SECONDS: f64 = 2.0;
const SWING_DB: f64 = 30.0;
const PEAK: f64 = 0.5;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

fn tone_amplitude(frame: u64) -> f64 {
    let down = (SWING_DB / 2.0) * (1.0 - (std::f64::consts::TAU * frame as f64 / (SAMPLE_RATE * SWING_SECONDS)).cos());
    PEAK * 10f64.powf(-down / 20.0)
}

fn net() -> NetOptions {
    NetOptions { port: 0, stun_servers: vec![], gather_lan: false, extra_candidates: vec![], allow_loopback_candidates: true, cancel: None }
}

fn config() -> EngineConfig {
    EngineConfig { buffer_size: 128, frame_ms: 5.0, codec: CodecKind::Opus, channels: 1, input_channels: vec![0], ..Default::default() }
}

/// 그 엔진의 실제 포트를 가리키는 루프백 후보 하나로 바꾼 descriptor(키·ssrc는 엔진의 것 그대로)
fn loopback_descriptor(e: &Engine) -> LocalDescriptor {
    let addr: SocketAddr = format!("127.0.0.1:{}", e.local_port().expect("net")).parse().expect("addr");
    LocalDescriptor { candidates: vec![Candidate { kind: CandidateKind::Lan, addr: addr.to_string() }], ..e.descriptor().expect("descriptor").clone() }
}

fn wait_connected(e: &Engine) -> bool {
    let t0 = Instant::now();
    while t0.elapsed() < CONNECT_TIMEOUT {
        let s = e.stats();
        if !s.peers.is_empty() && s.peers.iter().all(|p| p.state == PeerStateKind::Connected) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    false
}

fn write_frame(out: &Mutex<std::io::Stdout>, kind: u8, body: &[u8]) {
    let mut out = out.lock();
    let mut head = [kind, 0, 0, 0, 0];
    head[1..].copy_from_slice(&(body.len() as u32).to_le_bytes());
    // 받는 쪽(시험 프로세스)이 먼저 끝났으면 쓰기가 실패한다 — 그때는 조용히 버린다(곧 표준 입력도 닫혀 끝난다)
    let _ = out.write_all(&head).and_then(|()| out.write_all(body)).and_then(|()| out.flush());
}

fn main() -> Result<(), String> {
    let tone = Arc::new(AtomicBool::new(false));
    let source: Arc<SourceFn> = {
        let tone = tone.clone();
        Arc::new(move |start: u64, ch: usize, buf: &mut [f32]| {
            let on = tone.load(Ordering::Relaxed);
            for (i, frame) in buf.chunks_exact_mut(ch).enumerate() {
                let n = start + i as u64;
                let v = if on { (n as f64 / SAMPLE_RATE * TONE_HZ * std::f64::consts::TAU).sin() * tone_amplitude(n) } else { 0.0 };
                frame.fill(v as f32);
            }
        })
    };
    // 피어 id는 상대 엔진이 제 것으로 아는 id와 같아야 연결된다(앱에서는 둘 다 서버가 준 clientId다)
    let start_performer = |id: &str| Engine::start(config(), Arc::new(FakeBackend::new(48_000, source.clone())), Arc::new(MixControls::default()), Some((id.to_string(), net())));
    let mut peer_id = String::from("performer");
    let mut a = start_performer(&peer_id)?;
    let mut b = Engine::start(config(), Arc::new(FakeBackend::silence(48_000)), Arc::new(MixControls::default()), Some(("broadcaster".into(), net())))?;
    let desc_b = loopback_descriptor(&b);

    a.add_peer("broadcaster".into(), &desc_b)?;
    b.add_peer(peer_id.clone(), &loopback_descriptor(&a))?;
    if !(wait_connected(&a) && wait_connected(&b)) {
        return Err("엔진 둘이 연결되지 않았다".into());
    }

    let out = Arc::new(Mutex::new(std::io::stdout()));
    let status = serde_json::json!({ "descriptor": desc_b }).to_string();
    write_frame(&out, b'S', status.as_bytes());
    let (chunks, levels) = (out.clone(), out.clone());
    b.subscribe_mix_with_levels(
        Box::new(move |bytes| write_frame(&chunks, b'C', &bytes)),
        Some(Box::new(move |l| write_frame(&levels, b'L', serde_json::to_string(&l).expect("levels json").as_bytes()))),
    )?;

    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let mut words = line.split_whitespace();
        match (words.next(), words.next()) {
            (Some("tone"), Some(v)) => tone.store(v == "on", Ordering::Relaxed),
            (Some("peer"), Some(id)) if id != peer_id => {
                // 서버가 원격 연주자에게 새 clientId를 줬다 = 그 사람이 다시 들어왔다: 실제로 그렇듯 연주자 엔진이 새로 뜨고(새 키·ssrc)
                // 방송 담당 엔진은 옛 피어를 빼고 새 id·새 descriptor로 다시 넣는다
                b.remove_peer(&peer_id)?;
                a.stop();
                peer_id = id.to_string();
                a = start_performer(&peer_id)?;
                a.add_peer("broadcaster".into(), &desc_b)?;
                b.add_peer(peer_id.clone(), &loopback_descriptor(&a))?;
                if !(wait_connected(&a) && wait_connected(&b)) {
                    return Err(format!("피어 {peer_id} 다시 연결 실패"));
                }
            }
            (Some("quit"), _) => break,
            _ => {}
        }
    }
    b.unsubscribe_mix();
    b.stop();
    a.stop();
    Ok(())
}
