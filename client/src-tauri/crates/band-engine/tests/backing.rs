//! 음원 함께 재생 통합 테스트(P2-38 E2a·E2b, 설계 `docs/overhaul/backing-track-design.md` 2.3절·2.6절·2.7절).
//!
//! - 결정적: 가짜 장치 엔진에 앱 인코더로 만든 스템을 싣고 재생한다. 장치 출력에만 섞이고 믹스 탭(관람 방송)·녹음 트랙에는
//!   없다, 트랙 켜기/끄기·트랙별 음량·전체 음량, 계획(재생·정지·이동·곡 끝) 상태, 저장소가 엔진 재시작 뒤에도 남는다,
//!   올리기 인코더 → 적재 왕복, 지원하지 않는 장치 레이트. 벽시계 품질 임계는 없다(상한 시간은 행 감지용).
//! - 두 엔진: 다른 피어의 시계를 따라 재생하고, 엔진을 다시 시작하면 저절로 합류한다. 정렬 오차는 가상 시간 시뮬레이션
//!   (`tests/backing_sync.rs`)이 잰다.
//! - 실시간(`#[ignore]`): 같은 링크에서 음원 끔/켬, 인코딩 끔/켬 창을 교대로(ABBA) 재서 버퍼 지연·은닉·xrun을 비교한다
//!   (PR 본문 수치). `cargo test --release --test backing -- --ignored --nocapture --test-threads 1`.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use band_dsp::backing::encoder::OggOpusEncoder;
use band_dsp::config::{CodecKind, EngineConfig};
use band_dsp::mixer::MixControls;
use band_dsp::types::PeerStateKind;
use band_engine::testing::engine::backing::types::{BackingAction, BackingConvertState, BackingState, BackingStemInfo, BackingTransport};
use band_engine::testing::engine::device::fake::FakeBackend;
use band_engine::testing::engine::record::RecordOptions;
use band_engine::testing::engine::Engine;
use band_engine::testing::manager::EngineManager;
use band_engine::testing::net::peer::{Candidate, CandidateKind, LocalDescriptor};
use band_engine::testing::net::NetOptions;
use parking_lot::Mutex;

#[path = "support/rss.rs"]
mod rss;
#[path = "support/convert.rs"]
mod convert;
use rss::rss_bytes;

static RT_LOCK: Mutex<()> = Mutex::new(());

/// 행 감지용 상한.
const HANG: Duration = Duration::from_secs(20);

fn test_net() -> NetOptions {
    NetOptions { port: 0, stun_servers: vec![], gather_lan: false, extra_candidates: vec![], allow_loopback_candidates: true, cancel: None }
}

fn config(buffer: u32, frame_ms: f32) -> EngineConfig {
    EngineConfig { buffer_size: buffer, frame_ms, codec: CodecKind::Opus, channels: 1, input_channels: vec![0], ..Default::default() }
}

fn wait_until(mut cond: impl FnMut() -> bool) -> bool {
    let t0 = Instant::now();
    while t0.elapsed() < HANG {
        if cond() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    false
}

/// `frames`프레임의 사인(48 kHz 2채널)을 앱 인코더(올리기 인코더)로 만든 Ogg Opus.
fn tone_ogg(frames: usize, hz: f32, amp: f32) -> Vec<u8> {
    let mut enc = OggOpusEncoder::new(frames as u64, 0x4241_434B).unwrap();
    let pcm: Vec<f32> = (0..frames).flat_map(|i| [(i as f32 * hz * std::f32::consts::TAU / 48_000.0).sin() * amp; 2]).collect();
    for c in pcm.chunks(96_000) {
        enc.push(c).unwrap();
    }
    enc.finish().unwrap()
}

/// 엔진에 곡을 싣는다(begin → 스템마다 load → commit).
fn load(e: &Engine, id: &str, stems: &[(&str, &[u8])], frames: u64) {
    let b = e.backing();
    b.begin(id, stems.iter().map(|(n, d)| BackingStemInfo { name: n.to_string(), bytes: d.len() as u64 }).collect(), frames).unwrap();
    for (n, d) in stems {
        b.load_stem(id, n, d.to_vec()).unwrap();
    }
    let info = b.commit(id).unwrap();
    assert_eq!(info.duration_frames, frames);
}

fn transport(playing: bool, pos_frames: u64) -> BackingTransport {
    BackingTransport { playing, pos_frames, start_us: None, ref_peer_id: None }
}

/// 가짜 장치 출력(2채널 인터리브)의 L 채널에서 마지막 `frames`프레임의 `hz` 성분 진폭.
fn tail_amp(sink: &Mutex<Vec<f32>>, rate: f32, frames: usize, hz: f32) -> f32 {
    let s = sink.lock();
    let n = (s.len() / 2).min(frames);
    let tail = &s[s.len() - n * 2..];
    let (mut re, mut im) = (0.0f64, 0.0f64);
    for (i, f) in tail.as_chunks::<2>().0.iter().enumerate() {
        let w = i as f64 * hz as f64 * std::f64::consts::TAU / rate as f64;
        re += f[0] as f64 * w.cos();
        im += f[0] as f64 * w.sin();
    }
    (2.0 * (re * re + im * im).sqrt() / n.max(1) as f64) as f32
}

fn tmp(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("band-backing-it-{tag}-{}", std::process::id()));
    std::fs::remove_dir_all(&d).ok();
    d
}

fn read_left(path: &Path) -> Vec<f32> {
    let mut r = hound::WavReader::open(path).unwrap();
    let s: Vec<i32> = r.samples::<i32>().map(|v| v.unwrap()).collect();
    s.iter().step_by(2).map(|&v| v as f32 / 8_388_607.0).collect()
}

/// 음원은 장치 출력에만 섞인다: 재생하는 동안 믹스 탭(관람 방송·브라우저 녹음)과 엔진 녹음의 모든 트랙(내 입력·믹스)은
/// 전부 0이고, 장치 출력에는 음원이 있다(설계 2.6절 "항상 제외").
#[test]
fn backing_reaches_device_but_never_mix_tap_or_recording() {
    let _g = RT_LOCK.lock();
    let dev = FakeBackend::silence(48_000);
    let sink = dev.sink.clone();
    let mut e = Engine::start(config(128, 2.5), Arc::new(dev), Arc::new(MixControls::default()), None).unwrap();
    let frames = 48_000usize;
    load(&e, "song", &[("mix", &tone_ogg(frames, 440.0, 0.5))], frames as u64);

    let tap: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
    let t = tap.clone();
    e.subscribe_mix(Box::new(move |chunk| t.lock().extend_from_slice(&chunk))).unwrap();
    let dir = tmp("exclude");
    e.record_start(RecordOptions { include_mix: true, ..Default::default() }, &dir).unwrap();

    let out0 = sink.lock().len();
    let plan = e.set_backing_transport("song", &transport(true, 0)).unwrap();
    assert!(plan.playing && plan.pos_frames == 0 && plan.start_us.is_some() && plan.ref_peer_id.is_none(), "비운 startUs는 엔진이 채운다: {plan:?}");
    assert!(wait_until(|| e.stats().backing.is_some_and(|b| b.state == BackingState::Ended)), "곡 끝: {:?}", e.stats().backing);
    let st = e.stats().backing.unwrap();
    assert_eq!((st.pos_frames, st.play_pos_frames, st.duration_frames, st.playing), (0, frames as u64, frames as u64, false));
    std::thread::sleep(Duration::from_millis(100));

    let sum = e.recorder().lock().stop().unwrap();
    e.unsubscribe_mix();
    assert!(sum.error.is_none(), "{:?}", sum.error);
    assert!(sum.tracks.len() >= 2, "내 입력 + 믹스 트랙: {:?}", sum.tracks);
    for t in &sum.tracks {
        let v = read_left(&PathBuf::from(&sum.folder).join(&t.file));
        assert!(v.len() > frames / 2, "트랙 {} 길이 {}", t.file, v.len());
        let nonzero = v.iter().filter(|x| **x != 0.0).count();
        assert_eq!(nonzero, 0, "녹음 트랙 {}에 음원이 섞였다(0 아닌 샘플 {nonzero}개)", t.file);
    }
    std::fs::remove_dir_all(&dir).ok();
    let tap = tap.lock();
    assert!(tap.len() > frames, "믹스 탭 청크를 받았다({}바이트)", tap.len());
    assert!(tap.iter().all(|b| *b == 0), "믹스 탭(관람 방송)에 음원이 섞였다");

    // 장치 출력에는 음원이 있다: 길이 ≈ 곡 길이, 진폭 ≈ 0.5
    let out = sink.lock();
    let heard: Vec<f32> = out[out0..].as_chunks::<2>().0.iter().map(|f| f[0]).collect();
    let loud = heard.iter().filter(|x| x.abs() > 0.02).count();
    assert!(loud > frames * 8 / 10 && loud <= frames, "장치 출력의 음원 길이 {loud}/{frames}");
    let peak = heard.iter().fold(0f32, |m, x| m.max(x.abs()));
    assert!((0.4..0.6).contains(&peak), "장치 출력 피크 {peak}");
}

/// 트랙 켜기/끄기(스레드, 5 ms 램프)·트랙별 음량(스레드)·전체 음량·뮤트(콜백 원자값, 설계 2.7절).
#[test]
fn stem_toggle_stem_gain_and_overall_gain() {
    let _g = RT_LOCK.lock();
    let dev = FakeBackend::silence(48_000);
    let sink = dev.sink.clone();
    let controls = Arc::new(MixControls::default());
    let e = Engine::start(config(128, 2.5), Arc::new(dev), controls.clone(), None).unwrap();
    let frames = 48_000usize * 8;
    load(&e, "song", &[("drums", &tone_ogg(frames, 300.0, 0.2)), ("bass", &tone_ogg(frames, 2000.0, 0.2))], frames as u64);
    e.set_backing_transport("song", &transport(true, 0)).unwrap();
    assert!(wait_until(|| e.stats().backing.is_some_and(|b| b.play_pos_frames > 0)), "시작 여유 1초");
    let amps = |wait_ms: u64| {
        std::thread::sleep(Duration::from_millis(wait_ms));
        (tail_amp(&sink, 48_000.0, 4800, 300.0), tail_amp(&sink, 48_000.0, 4800, 2000.0))
    };
    let near = |x: f32, want: f32| (x - want).abs() < want * 0.2 + 0.004;
    let (d, b) = amps(700);
    assert!(near(d, 0.2) && near(b, 0.2), "둘 다 켬: {d} {b}");
    // 끄기: 앞서 채운 양(100 ms) 뒤에 들린다
    e.backing().set_stems("song", &HashMap::from([("drums".to_string(), false)])).unwrap();
    let (d, b) = amps(500);
    assert!(d < 0.004 && near(b, 0.2), "drums 끔: {d} {b}");
    // 트랙별 음량
    e.backing().set_stem_gains(&HashMap::from([("bass".to_string(), 0.5f32)])).unwrap();
    let (d, b) = amps(500);
    assert!(d < 0.004 && near(b, 0.1), "bass 음량 0.5: {d} {b}");
    // 다시 켜면 그 자리에서 이어진다(꺼진 동안 디코드를 쉬다가 seek)
    e.backing().set_stems("song", &HashMap::from([("drums".to_string(), true)])).unwrap();
    let (d, b) = amps(500);
    assert!(near(d, 0.2) && near(b, 0.1), "drums 다시 켬: {d} {b}");
    // 전체 음량·뮤트는 콜백 원자값이라 바로 들린다
    controls.backing_gain.store(2.0);
    let (d, b) = amps(200);
    assert!(near(d, 0.4) && near(b, 0.2), "전체 음량 2: {d} {b}");
    controls.backing_muted.store(true, Ordering::Relaxed);
    let (d, b) = amps(200);
    assert!(d < 0.004 && b < 0.004, "뮤트: {d} {b}");
    // 이름 검사
    assert!(e.backing().set_stems("song", &HashMap::from([("kazoo".to_string(), true)])).unwrap_err().starts_with("backing-invalid"));
    assert!(e.backing().set_stems("other", &HashMap::new()).unwrap_err().starts_with("backing-stale-track"));
    assert!(e.backing().set_stem_gains(&HashMap::from([("kazoo".to_string(), 1.0f32)])).unwrap_err().starts_with("backing-invalid"));
    let st = e.stats().backing.unwrap();
    assert_eq!(st.state, BackingState::Playing);
}

/// 계획: 적재 → ready, 재생 → playing(1초 뒤부터 위치가 나아감), 같은 계획은 아무것도 하지 않음, 정지 → paused(그 위치),
/// 이동 → 그 위치부터, 곡 끝 → ended(스스로 멈춤), 내리기 → null.
#[test]
fn transport_states_follow_the_plan() {
    let _g = RT_LOCK.lock();
    let dev = FakeBackend::silence(48_000);
    let sink = dev.sink.clone();
    let e = Engine::start(config(128, 2.5), Arc::new(dev), Arc::new(MixControls::default()), None).unwrap();
    assert!(e.stats().backing.is_none());
    let frames = 48_000u64 * 5;
    load(&e, "song", &[("mix", &tone_ogg(frames as usize, 440.0, 0.4))], frames);
    let st = e.stats().backing.unwrap();
    assert_eq!((st.state, st.playing, st.pos_frames, st.play_pos_frames, st.track_id.as_str()), (BackingState::Ready, false, 0, 0, "song"));
    assert!(st.start_us.is_none() && st.sync_error_ms.is_none() && st.speed_ppm.is_none() && !st.ref_clock_unsupported);
    assert_eq!((st.speed_limited, st.resyncs), (0, 0));
    assert!(wait_until(|| e.stats().backing.is_some_and(|b| b.synced)), "내 시계가 기준이면 장치가 돌자마자 동기다");
    assert!(st.memory_bytes > 46_080, "{}", st.memory_bytes);
    assert!(e.set_backing_transport("nope", &transport(true, 0)).unwrap_err().starts_with("backing-stale-track"));

    e.set_backing_transport("song", &transport(true, 0)).unwrap();
    assert!(wait_until(|| e.stats().backing.is_some_and(|b| b.state == BackingState::Playing && b.play_pos_frames > 9600)));
    let st = e.stats().backing.unwrap();
    assert!(st.synced && st.sync_error_ms.is_some_and(|x| x.abs() < 20.0) && st.speed_ppm.is_some(), "{st:?}");
    // 들리는 위치(`playPosFrames`)는 장치 재생 프레임을 따라 나아가고, 계획의 위치(`posFrames`)는 받은 그대로다
    let p1 = e.stats().backing.unwrap().play_pos_frames;
    std::thread::sleep(Duration::from_millis(300));
    let st = e.stats().backing.unwrap();
    let p2 = st.play_pos_frames;
    assert!(p2 > p1 + 9600 && p2 < p1 + 48_000, "0.3초 동안 {p1} → {p2}");
    assert_eq!((st.pos_frames, st.playing), (0, true), "계획은 그대로");
    // 같은 계획을 다시 적용해도 다시 시작하지 않는다(새 epoch 없음)
    e.set_backing_transport("song", &transport(true, 0)).unwrap();
    std::thread::sleep(Duration::from_millis(100));
    assert!(e.stats().backing.unwrap().play_pos_frames > p2, "같은 계획 재적용이 처음으로 되돌렸다");

    // 정지: 그 위치에 멈추고 장치 출력이 조용해진다
    let at = e.stats().backing.unwrap().play_pos_frames;
    let plan = e.set_backing_transport("song", &transport(false, at)).unwrap();
    assert!(!plan.playing && plan.pos_frames == at);
    std::thread::sleep(Duration::from_millis(200));
    let st = e.stats().backing.unwrap();
    assert_eq!((st.state, st.playing, st.pos_frames, st.play_pos_frames), (BackingState::Paused, false, at, at));
    assert!(tail_amp(&sink, 48_000.0, 2400, 440.0) < 0.004, "정지 뒤에도 소리가 난다");

    // 이동 + 재생: 끝 0.3초 전부터 → 곧 곡 끝. 계획은 받은 그대로 남고(`posFrames`), 들리는 위치는 곡 길이, `playing`은 false
    let near_end = frames - 14_400;
    e.set_backing_transport("song", &transport(true, near_end)).unwrap();
    assert!(wait_until(|| e.stats().backing.is_some_and(|b| b.state == BackingState::Playing && b.play_pos_frames >= near_end)));
    assert!(wait_until(|| e.stats().backing.is_some_and(|b| b.state == BackingState::Ended)));
    let st = e.stats().backing.unwrap();
    assert_eq!((st.playing, st.pos_frames, st.play_pos_frames), (false, near_end, frames));

    // #300 리뷰 M2: 곡이 끝난 뒤 **같은 위치에서** 다시 재생하면 다시 튼다(같은 계획이라고 거르지 않는다)
    e.set_backing_transport("song", &transport(true, near_end)).unwrap();
    assert!(wait_until(|| e.stats().backing.is_some_and(|b| b.state == BackingState::Playing)), "끝난 뒤 같은 위치 재생: {:?}", e.stats().backing);
    assert!(wait_until(|| tail_amp(&sink, 48_000.0, 2400, 440.0) > 0.2), "다시 튼 소리가 장치로 나간다");
    assert!(wait_until(|| e.stats().backing.is_some_and(|b| b.state == BackingState::Ended)));
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(e.stats().backing.unwrap().state, BackingState::Ended, "끝난 뒤 저절로 다시 틀지 않는다");

    // 서버가 돌려준 상태(`startUs` 있음): 그 시각은 이미 한참 지나 지금 위치가 곡 끝 뒤다 → 바로 ended. 같은 상태를 다시 받아도
    // 다시 틀지 않는다.
    let served = BackingTransport { playing: true, pos_frames: near_end, start_us: Some(1_000.0), ref_peer_id: None };
    let plan = e.set_backing_transport("song", &served).unwrap();
    assert_eq!((plan.start_us, plan.ref_peer_id.as_deref()), (Some(1_000.0), None));
    assert!(wait_until(|| e.stats().backing.is_some_and(|b| b.state == BackingState::Ended)));
    e.set_backing_transport("song", &served).unwrap();
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(e.stats().backing.unwrap().state, BackingState::Ended, "같은 서버 상태를 다시 받아도 다시 틀지 않는다");

    // 시계를 모르는 기준 피어: 계획만 받아 두고 소리를 내지 않는다(동기되면 합류)
    let other = BackingTransport { start_us: Some(1_000.0), ref_peer_id: Some("alice".into()), ..transport(true, 0) };
    let plan = e.set_backing_transport("song", &other).unwrap();
    assert_eq!((plan.start_us, plan.ref_peer_id.as_deref()), (Some(1_000.0), Some("alice")));
    std::thread::sleep(Duration::from_millis(400));
    let st = e.stats().backing.unwrap();
    assert_eq!((st.state, st.synced, st.play_pos_frames, st.ref_peer_id.as_deref()), (BackingState::Playing, false, 0, Some("alice")));
    assert!(st.sync_error_ms.is_none() && tail_amp(&sink, 48_000.0, 2400, 440.0) < 0.004, "동기 전에는 무음");
    // 요청 검사: 기준 피어가 있으면 그 시계의 startUs가 있어야 하고, startUs는 유한한 0 이상
    for bad in [BackingTransport { start_us: None, ..other.clone() }, BackingTransport { start_us: Some(-1.0), ..other.clone() }, BackingTransport { start_us: Some(f64::NAN), ..other.clone() }] {
        assert!(e.set_backing_transport("song", &bad).unwrap_err().starts_with("backing-invalid"));
    }

    // 조작 값 계산은 아무것도 바꾸지 않는다. 멈춘 채 이동하면 멈춘 위치만 옮긴다
    let now = e.now_us();
    let c = e.plan_backing_transport("song", BackingAction::Seek, Some(48_000)).unwrap();
    let start = c.start_us.unwrap();
    assert!(c.playing && c.pos_frames == 48_000 && start.fract() == 0.0 && (now + 1e6 - 1.0..now + 1.2e6).contains(&start), "{c:?}");
    assert_eq!(e.stats().backing.unwrap().ref_peer_id.as_deref(), Some("alice"));
    e.set_backing_transport("song", &transport(false, 24_000)).unwrap();
    let c = e.plan_backing_transport("song", BackingAction::Seek, Some(48_000)).unwrap();
    assert_eq!((c.playing, c.pos_frames, c.start_us), (false, 48_000, None));
    let c = e.plan_backing_transport("song", BackingAction::Pause, None).unwrap();
    assert_eq!((c.playing, c.pos_frames, c.start_us), (false, 24_000, None));
    assert_eq!(e.plan_backing_transport("song", BackingAction::Play, None).unwrap().pos_frames, 24_000);
    assert!(e.plan_backing_transport("song", BackingAction::Seek, None).unwrap_err().starts_with("backing-invalid"));
    assert!(e.plan_backing_transport("nope", BackingAction::Play, None).unwrap_err().starts_with("backing-stale-track"));

    // 곡 길이를 넘는 위치는 곡 끝으로 자른다. 곡 끝에서 재생하면 바로 ended.
    assert_eq!(e.set_backing_transport("song", &transport(false, frames + 999)).unwrap().pos_frames, frames);
    e.set_backing_transport("song", &transport(true, frames)).unwrap();
    assert!(wait_until(|| e.stats().backing.is_some_and(|b| b.state == BackingState::Ended)));
    assert_eq!(e.plan_backing_transport("song", BackingAction::Play, None).unwrap().pos_frames, 0, "곡 끝에서 재생은 처음부터");

    e.backing().unload();
    assert!(e.stats().backing.is_none());
    assert!(e.set_backing_transport("song", &transport(true, 0)).unwrap_err().starts_with("backing-stale-track"));
}

/// 저장소는 `EngineManager`에 있다: 엔진이 꺼져 있어도 적재·통계가 되고, 엔진을 다시 시작해도(장치 변경·드라이버 리셋) 곡과
/// 트랙별 음량이 남는다. 재생은 실행 중인 엔진에서만. 올리기 변환(원본 WAV → begin … finish) 결과를 그대로 싣는다.
#[test]
fn store_survives_engine_restart_and_encoder_roundtrip() {
    let _g = RT_LOCK.lock();
    let m = EngineManager::new(Arc::new(FakeBackend::silence(48_000)), test_net());
    // 올리기 변환: 원본 WAV → Ogg Opus(엔진 스트리밍 변환)
    let frames = 48_000usize * 4;
    let src = convert::wav(48_000, 2, 16, frames, 0, None, |i, _| (i as f32 * 0.03).sin() * 0.3);
    assert!(m.backing_convert_push(1, &src[..80]).unwrap_err().contains("없습니다"), "begin 전 push");
    let id = m.backing_convert_begin(src.len() as u64).unwrap();
    for c in src.chunks(1 << 20) {
        m.backing_convert_push(id, c).unwrap();
    }
    assert_eq!(m.backing_convert_open(id).unwrap().duration_frames, Some(frames as u64));
    m.backing_convert_start(id).unwrap();
    while m.backing_convert_status(id).unwrap().state != BackingConvertState::Finished {
        std::thread::sleep(Duration::from_millis(2));
    }
    let ogg = m.backing_convert_finish(id).unwrap();
    assert!(m.backing_convert_finish(id).is_err(), "끝난 변환");
    // 취소: 진행 중이던 변환을 버린다
    let old = m.backing_convert_begin(100).unwrap();
    let new = m.backing_convert_begin(100).unwrap();
    // 옛 번호는 새 변환을 건드리지 못한다(리뷰 L1): 조각·취소가 무시되거나 거부된다
    assert!(m.backing_convert_push(old, &[0u8; 8]).unwrap_err().starts_with("backing-stale-convert"));
    m.backing_convert_cancel(old);
    m.backing_convert_push(new, &[0u8; 8]).unwrap();
    m.backing_convert_cancel(new);
    assert!(m.backing_convert_push(new, &[0u8; 8]).is_err());

    // 엔진이 꺼진 채 적재
    let stems = vec![BackingStemInfo { name: "mix".into(), bytes: ogg.len() as u64 }];
    m.backing_begin("up-1", stems, frames as u64).unwrap();
    m.backing_load_stem("up-1", "mix", ogg.clone()).unwrap();
    let info = m.backing_commit("up-1").unwrap();
    assert_eq!((info.track_id.as_str(), info.duration_frames, info.stems.as_slice()), ("up-1", frames as u64, &["mix".to_string()][..]));
    assert!(info.memory_bytes >= ogg.len() as u64 + 46_080);
    let st = m.stats().backing.expect("엔진이 꺼져 있어도 곡이 보인다");
    assert_eq!((st.state, st.memory_bytes, st.synced), (BackingState::Ready, info.memory_bytes, false));
    assert!(m.set_backing_transport("up-1", &transport(true, 0)).unwrap_err().contains("실행 중이 아닙니다"));
    m.set_backing_gain(0.5, false, Some(&HashMap::from([("mix".to_string(), 2.0f32)]))).unwrap();
    assert!(m.set_backing_gain(1.0, false, Some(&HashMap::from([("kazoo".to_string(), 2.0f32)]))).is_err());
    assert_eq!(m.controls().backing_gain.load(), 0.5, "이름이 틀린 호출은 전체 음량도 바꾸지 않는다");

    m.start_monitor_only(config(128, 2.5)).unwrap();
    m.set_backing_transport("up-1", &transport(true, 0)).unwrap();
    assert!(wait_until(|| m.stats().backing.is_some_and(|b| b.state == BackingState::Playing && b.play_pos_frames > 4800)));
    // 엔진 다시 시작: 곡은 남고, 내 시계가 기준이던 재생은 그 위치에서 일시정지로 남는다(`startUs`의 시계가 사라졌다)
    m.start_monitor_only(config(256, 5.0)).unwrap();
    let st = m.stats().backing.expect("재시작 뒤에도 곡이 남는다");
    assert_eq!((st.state, st.track_id.as_str()), (BackingState::Paused, "up-1"));
    assert!(st.pos_frames > 4800 && st.pos_frames < frames as u64 && st.play_pos_frames == st.pos_frames, "{st:?}");
    m.set_backing_transport("up-1", &transport(true, st.pos_frames)).unwrap();
    assert!(wait_until(|| m.stats().backing.is_some_and(|b| b.state == BackingState::Playing && b.play_pos_frames > st.pos_frames)));
    // 곡 끝까지 나간 계획은 엔진을 다시 시작해도 `ended`로 남고 저절로 다시 틀지 않는다. 다시 재생은 된다.
    let near_end = frames as u64 - 9_600;
    m.set_backing_transport("up-1", &transport(true, near_end)).unwrap();
    assert!(wait_until(|| m.stats().backing.is_some_and(|b| b.state == BackingState::Ended)));
    m.start_monitor_only(config(128, 2.5)).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    let st = m.stats().backing.unwrap();
    assert_eq!((st.state, st.pos_frames, st.play_pos_frames), (BackingState::Ended, near_end, frames as u64), "재시작 뒤");
    m.set_backing_transport("up-1", &transport(true, near_end)).unwrap();
    assert!(wait_until(|| m.stats().backing.is_some_and(|b| b.state == BackingState::Playing)), "끝난 뒤 다시 재생");
    m.set_backing_transport("up-1", &transport(false, 1000)).unwrap();
    m.stop();
    let st = m.stats().backing.expect("정지 뒤에도 곡이 남는다");
    assert_eq!(st.state, BackingState::Paused);
    m.backing_unload();
    assert!(m.stats().backing.is_none());
}

/// 44.1 kHz 장치: 음원 전용 리샘플러가 48 kHz 트랙을 장치 레이트로 낸다(높이 그대로, 곡 길이만큼).
/// 지원 범위(44.1~192 kHz) 밖 장치는 재생을 거부하고 엔진은 그대로 돈다.
#[test]
fn device_rate_resampling_and_unsupported_rate() {
    let _g = RT_LOCK.lock();
    let dev = FakeBackend::silence(44_100);
    let sink = dev.sink.clone();
    let e = Engine::start(config(128, 2.5), Arc::new(dev), Arc::new(MixControls::default()), None).unwrap();
    let frames = 48_000usize * 3;
    load(&e, "song", &[("mix", &tone_ogg(frames, 1000.0, 0.4))], frames as u64);
    e.set_backing_transport("song", &transport(true, 0)).unwrap();
    assert!(wait_until(|| e.stats().backing.is_some_and(|b| b.play_pos_frames > 48_000)));
    let a = tail_amp(&sink, 44_100.0, 4410, 1000.0);
    assert!((a - 0.4).abs() < 0.06, "44.1k 장치에서 1 kHz 진폭 {a}");
    assert!(tail_amp(&sink, 44_100.0, 4410, 1000.0 * 48_000.0 / 44_100.0) < 0.05, "리샘플 없이 낸 높이가 보인다");
    assert!(wait_until(|| e.stats().backing.is_some_and(|b| b.state == BackingState::Ended)));
    drop(e);

    let e = Engine::start(config(128, 2.5), Arc::new(FakeBackend::silence(32_000)), Arc::new(MixControls::default()), None).unwrap();
    load(&e, "song", &[("mix", &tone_ogg(4800, 1000.0, 0.4))], 4800);
    let err = e.set_backing_transport("song", &transport(true, 0)).unwrap_err();
    assert!(err.starts_with("backing-unsupported-device"), "{err}");
    let st = e.stats();
    assert!(st.running && st.backing.is_some_and(|b| !b.synced && b.state == BackingState::Ready));
}

// ───────────────────────── 실시간 측정(PR 본문 수치) ─────────────────────────

fn sine_backend() -> FakeBackend {
    FakeBackend::new(
        48_000,
        Arc::new(|start: u64, ch: usize, buf: &mut [f32]| {
            for (i, frame) in buf.chunks_exact_mut(ch).enumerate() {
                let t = (start + i as u64) as f64 / 48_000.0;
                frame.fill((t * 440.0 * 2.0 * std::f64::consts::PI).sin() as f32 * 0.5);
            }
        }),
    )
}

fn local_addr(e: &Engine) -> SocketAddr {
    format!("127.0.0.1:{}", e.local_port().unwrap()).parse().unwrap()
}

fn with_candidate(d: &LocalDescriptor, addr: SocketAddr) -> LocalDescriptor {
    LocalDescriptor { candidates: vec![Candidate { kind: CandidateKind::Lan, addr: addr.to_string() }], ..d.clone() }
}

fn wait_connected(e: &Engine) -> bool {
    wait_until(|| {
        let s = e.stats();
        !s.peers.is_empty() && s.peers.iter().all(|p| p.state == PeerStateKind::Connected)
    })
}

fn pair(cfg: EngineConfig, ba: FakeBackend, bb: FakeBackend) -> (Engine, Engine) {
    let a = Engine::start(cfg.clone(), Arc::new(ba), Arc::new(MixControls::default()), Some(("alice".into(), test_net()))).unwrap();
    let b = Engine::start(cfg, Arc::new(bb), Arc::new(MixControls::default()), Some(("bob".into(), test_net()))).unwrap();
    a.add_peer("bob".into(), &with_candidate(b.descriptor().unwrap(), local_addr(&b))).unwrap();
    b.add_peer("alice".into(), &with_candidate(a.descriptor().unwrap(), local_addr(&a))).unwrap();
    assert!(wait_connected(&a) && wait_connected(&b), "연결 실패");
    (a, b)
}

/// 두 엔진: b가 alice의 시계로 준 시작 시각을 따라 튼다 — 들리는 위치가 alice의 시계가 말하는 위치다(여유는 폴링 시차). alice가
/// 나가면 `synced`만 거짓이 되고 하던 속도로 잇는다(멈추는 것은 서버 몫 — 설계 3.3절).
#[test]
fn follower_plays_on_the_reference_clock_and_holds_when_it_leaves() {
    let _g = RT_LOCK.lock();
    let (a, b) = pair(config(256, 5.0), FakeBackend::silence(48_000), FakeBackend::silence(48_000));
    let frames = 48_000usize * 30;
    let ogg = tone_ogg(frames, 440.0, 0.2);
    load(&b, "song", &[("mix", ogg.as_slice())], frames as u64);
    let start = (a.now_us() + 1e6).round();
    let plan = BackingTransport { start_us: Some(start), ref_peer_id: Some("alice".into()), ..transport(true, 48_000) };
    b.set_backing_transport("song", &plan).unwrap();
    assert!(wait_until(|| b.stats().backing.is_some_and(|s| s.synced && s.sync_error_ms.is_some() && s.play_pos_frames > 48_000)), "합류 실패");
    std::thread::sleep(Duration::from_millis(500));
    let s = b.stats().backing.unwrap();
    let want = 48_000.0 + (a.now_us() - start) * 0.048;
    assert!((s.play_pos_frames as f64 - want).abs() < 0.1 * 48_000.0, "위치 {} ↔ {want:.0}", s.play_pos_frames);
    assert!(s.sync_error_ms.unwrap().abs() < 20.0 && !s.ref_clock_unsupported, "{s:?}");
    b.remove_peer("alice").unwrap();
    assert!(wait_until(|| b.stats().backing.is_some_and(|s| !s.synced)), "기준을 잃었는데 synced");
    let p = b.stats().backing.unwrap().play_pos_frames;
    assert!(wait_until(|| b.stats().backing.is_some_and(|s| s.state == BackingState::Playing && s.play_pos_frames > p + 9_600)), "기준을 잃으면 하던 속도로 잇는다");
}

/// 두 엔진 사이에 끼어 b → a Ping과 a → b Ping을 센다(헤더 평문 바이트 3 = 패킷 종류).
struct PingTap {
    /// a가 bob의 주소로 아는 쪽, b가 alice의 주소로 아는 쪽.
    for_a: SocketAddr,
    for_b: SocketAddr,
    from_a: Arc<AtomicU64>,
    from_b: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
    threads: Vec<std::thread::JoinHandle<()>>,
}

impl PingTap {
    fn start(a: SocketAddr, b: SocketAddr) -> Self {
        let bind = || {
            let s = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
            s.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
            Arc::new(s)
        };
        let (sa, sb) = (bind(), bind());
        let (from_a, from_b, stop) = (Arc::new(AtomicU64::new(0)), Arc::new(AtomicU64::new(0)), Arc::new(AtomicBool::new(false)));
        let ping = band_dsp::packet::PacketType::Ping as u8;
        let forward = |rx: Arc<std::net::UdpSocket>, tx: Arc<std::net::UdpSocket>, to: SocketAddr, count: Arc<AtomicU64>| {
            let stop = stop.clone();
            std::thread::spawn(move || {
                let mut buf = [0u8; 2048];
                while !stop.load(Ordering::Relaxed) {
                    if let Ok((n, _)) = rx.recv_from(&mut buf) {
                        if n > 3 && buf[3] == ping {
                            count.fetch_add(1, Ordering::Relaxed);
                        }
                        let _ = tx.send_to(&buf[..n], to);
                    }
                }
            })
        };
        let threads = vec![forward(sa.clone(), sb.clone(), b, from_a.clone()), forward(sb.clone(), sa.clone(), a, from_b.clone())];
        Self { for_a: sa.local_addr().unwrap(), for_b: sb.local_addr().unwrap(), from_a, from_b, stop, threads }
    }

    /// `ms` 동안 지나간 Ping 수: (a → b, b → a).
    fn count(&self, ms: u64) -> (u64, u64) {
        let at = |c: &AtomicU64| c.load(Ordering::Relaxed);
        let (a0, b0) = (at(&self.from_a), at(&self.from_b));
        std::thread::sleep(Duration::from_millis(ms));
        (at(&self.from_a) - a0, at(&self.from_b) - b0)
    }
}

impl Drop for PingTap {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        for t in self.threads.drain(..) {
            let _ = t.join();
        }
    }
}

/// P2-38-CS: 음원을 alice의 시계로 따르는 동안 bob은 alice에게 Ping을 약 125 ms마다(초당 8번) 보낸다. 따르지 않을 때와 alice → bob은
/// 500 ms마다(초당 2번)다. 실제 엔진 둘(워커가 `Peer::clock_estimate`로 남긴 표시를 제어 스레드가 읽는 경로)을 선 위에서 센다.
#[test]
#[ignore = "realtime: 결정적 짝 net::peer::tests::ping_is_faster_for_new_and_clock_peers, net::tests::asking_for_a_peer_clock_marks_it_wanted_for_a_while, tests/backing_sync.rs"]
fn follower_pings_the_reference_faster_only_while_it_uses_its_clock() {
    let _g = RT_LOCK.lock();
    let cfg = config(256, 5.0);
    let start = |id: &str| Engine::start(cfg.clone(), Arc::new(FakeBackend::silence(48_000)), Arc::new(MixControls::default()), Some((id.into(), test_net()))).unwrap();
    let (a, b) = (start("alice"), start("bob"));
    let tap = PingTap::start(local_addr(&a), local_addr(&b));
    a.add_peer("bob".into(), &with_candidate(b.descriptor().unwrap(), tap.for_a)).unwrap();
    b.add_peer("alice".into(), &with_candidate(a.descriptor().unwrap(), tap.for_b)).unwrap();
    assert!(wait_connected(&a) && wait_connected(&b), "연결 실패");
    // 연결 직후 2초는 양쪽 다 빠른 간격(표본을 미리 모은다): 1.5초에 약 12개
    let (burst_a, burst_b) = tap.count(1500);
    assert!(burst_a >= 8 && burst_b >= 8, "연결 직후 Ping a → b {burst_a}, b → a {burst_b}");
    // 그 뒤 평소 간격: 3초에 약 6개
    std::thread::sleep(Duration::from_millis(1500));
    let (idle_a, idle_b) = tap.count(3000);
    assert!((3..=10).contains(&idle_a) && (3..=10).contains(&idle_b), "평소 Ping a → b {idle_a}, b → a {idle_b}");

    let frames = 48_000usize * 30;
    let ogg = tone_ogg(frames, 440.0, 0.2);
    load(&b, "song", &[("mix", ogg.as_slice())], frames as u64);
    let plan = BackingTransport { start_us: Some((a.now_us() + 1e6).round()), ref_peer_id: Some("alice".into()), ..transport(true, 0) };
    b.set_backing_transport("song", &plan).unwrap();
    assert!(wait_until(|| b.stats().backing.is_some_and(|s| s.synced && s.sync_error_ms.is_some())), "합류 실패");
    // 따르는 동안: b → a만 빠르다. 3초에 약 24개
    let (ref_a, ref_b) = tap.count(3000);
    assert!(ref_b >= 16 && ref_a <= 10, "따르는 동안 Ping a → b {ref_a}, b → a {ref_b}");

    // 멈추면(기준 없음) 2초 뒤 평소 간격으로 돌아온다
    let pos = b.stats().backing.unwrap().play_pos_frames;
    b.set_backing_transport("song", &transport(false, pos)).unwrap();
    std::thread::sleep(Duration::from_millis(2600));
    let (after_a, after_b) = tap.count(3000);
    assert!((3..=10).contains(&after_a) && (3..=10).contains(&after_b), "멈춘 뒤 Ping a → b {after_a}, b → a {after_b}");
    println!("PING 3초당: 평소 {idle_a}/{idle_b}, 따르는 동안 {ref_a}/{ref_b}, 멈춘 뒤 {after_a}/{after_b} (a → b / b → a), 연결 직후 1.5초 {burst_a}/{burst_b}");
}

/// 한 측정 창의 관찰값(`tests/record.rs`의 녹음 켬/끔 비교와 같은 방식).
#[derive(Clone, Copy, Debug)]
struct Window {
    buf_ms: f32,
    concealed: u64,
    xruns: u64,
    produced: u64,
}

fn window(b: &Engine, ms: u64) -> Window {
    let s0 = b.stats();
    let j0 = b.peer_jitter_stats()[0].1;
    let mut buf = 0.0;
    let n = (ms / 250).max(1);
    for _ in 0..n {
        std::thread::sleep(Duration::from_millis(250));
        buf += b.stats().peers[0].buffer_ms;
    }
    let s1 = b.stats();
    let j1 = b.peer_jitter_stats()[0].1;
    Window { buf_ms: buf / n as f32, concealed: j1.concealed - j0.concealed, xruns: s1.xruns - s0.xruns, produced: j1.produced - j0.produced }
}

fn median(mut v: Vec<f32>) -> f32 {
    v.sort_by(f32::total_cmp);
    let n = v.len();
    if n % 2 == 1 { v[n / 2] } else { (v[n / 2 - 1] + v[n / 2]) / 2.0 }
}

/// xrun·은닉이 생긴 창 수: 첫 판에서 켬 쪽이 끔 쪽보다 이만큼까지 많으면 그대로 통과, 넘으면 더 재 본다([`Verdict::More`]).
/// 예전(#303까지)에는 2를 넘으면 실패였다. 오판율은 합친 판이 맡으므로 1로 낮춰 약한 회귀를 더 많이 다시 재게 했다(#305 리뷰 M1).
const BAD_WINDOW_SLACK: usize = 1;
/// 첫 판에서 바로 실패로 볼 부호 검정 유의수준(쌍이 7개 이상일 때만 닿는다). 합친 판에서 첫 판에 걸리지 않았던 지표에도 쓴다.
const ALPHA_FIRST: f64 = 0.01;
/// 합친 판에서 첫 판에 걸렸던 지표의 유의수준.
const ALPHA_EXTENDED: f64 = 0.05;

type Count = fn(&Window) -> u64;
const COUNTS: [(&str, Count); 2] = [("xrun", |w| w.xruns), ("은닉", |w| w.concealed)];

#[derive(Debug, PartialEq)]
enum Verdict {
    Pass,
    Fail(String),
    /// 생긴 창 수 여유를 넘었지만 배경 xrun으로도 설명되는 정도 — 같은 수의 쌍을 더 재서 합친 판으로 다시 판정한다.
    /// 걸린 지표 이름과 까닭
    More(Vec<&'static str>, String),
}

/// X ~ Bin(n, 1/2)일 때 P(X ≥ k).
fn binom_tail_half(k: usize, n: usize) -> f64 {
    let mut c = 1.0f64; // C(n, 0)
    let mut sum = 0.0;
    for i in 0..=n {
        if i >= k {
            sum += c;
        }
        c = c * (n - i) as f64 / (i + 1) as f64;
    }
    sum / 2f64.powi(n as i32)
}

/// 켬/끔 판정(#303 리뷰 L4, #305 리뷰 M1·L1). `off[i]`·`on[i]`는 붙어 있는 쌍이다. `flagged`가 None이면 첫 판, Some이면 합친 판
/// (첫 판에서 [`Verdict::More`]가 된 지표 목록).
/// - 버퍼 지연: 쌍 차이 중앙값이 반 프레임(최소 1 ms) 안(`tests/record.rs` `judge`와 같은 규칙). 두 판 모두 넘으면 바로 실패.
/// - xrun·은닉, 첫 판: 생긴 창 수가 끔 쪽보다 [`BAD_WINDOW_SLACK`]개 넘게 많지 않으면 통과. 넘으면 짝이 어긋난 쌍(켬만 생김 /
///   끔만 생김)의 정확 부호 검정(McNemar)이 [`ALPHA_FIRST`]보다 작을 때만 바로 실패하고, 아니면 [`Verdict::More`]. 고정 여유만으로
///   실패시키던 예전 규칙(+2)은 배경 xrun 비율을 몰라, 배경이 창의 30%쯤인 판에서 음원과 무관하게 6쌍 5.5%·8쌍 8%·배경 50%면
///   10%가 실패했다(PR #303 BAAB 씨앗 12: 끔 1/8 → 켬 4/8, 합계는 끔 8 · 켬 6).
/// - 합친 판(같은 수의 쌍을 더 잰 뒤): 첫 판에 걸린 지표는 부호 검정이 [`ALPHA_EXTENDED`]보다 작으면 실패. 걸리지 않았던 지표는
///   첫 판과 같은 [`ALPHA_FIRST`]로만 본다(다른 지표 때문에 다시 잰 것을 그 지표의 문턱을 낮추는 데 쓰지 않는다).
///
/// 오판율·검출력(몬테카를로 4만 회 — 창마다 배경 xrun 확률 pb가 켬·끔에 같고, 회귀는 켬 창에 확률 q로 xrun을 더함. 숫자는
/// "예전 → 이 규칙"): 무관(q 0)에서 6쌍 pb 0.3 0.055 → 0.013, 8쌍 pb 0.3 0.084 → 0.016, 8쌍 pb 0.5 0.104 → 0.019 — **약 1~2%**다.
/// 첫 판이 이미 켬 쪽으로 기운 표본을 골라 오고 합친 판이 그 자료를 다시 쓰므로 `P(재측정) × 0.05`보다 크다. 다시 재는 비율은
/// 6쌍 pb 0.3에서 17%. 회귀 검출: 강한 회귀(8쌍 pb 0 q 0.5)는 0.854 → 0.939로 오히려 늘고, 배경이 많은 약한 회귀는 준다
/// (8쌍 pb 0.3 q 0.3 0.344 → 0.177, 6쌍 0.231 → 0.121, q 0.5는 8쌍 0.573 → 0.449). 여유를 2로 두면 오판율은 0.8~1.6%로 조금 낮지만
/// 약한 회귀가 더 준다(8쌍 pb 0.3 q 0.3 0.144). 약한 회귀는 짧은 판으로는 잘 못 잡으니 긴 판(`BAND_BACKING_PAIRS`·`_WINDOW_MS`)으로 본다.
fn judge(frame_ms: f32, off: &[Window], on: &[Window], flagged: Option<&[&str]>) -> Verdict {
    assert_eq!(off.len(), on.len(), "ABBA 쌍");
    let tol = (frame_ms / 2.0).max(1.0);
    let d = median(off.iter().zip(on).map(|(f, n)| n.buf_ms - f.buf_ms).collect());
    if d.abs() > tol {
        return Verdict::Fail(format!("버퍼 지연 변화(쌍 차이 중앙값) {d:+.2}ms > 허용 {tol:.2}ms"));
    }
    let (mut more, mut why) = (Vec::new(), Vec::new());
    for (what, f) in COUNTS {
        let bad = |ws: &[Window]| ws.iter().filter(|w| f(w) > 0).count();
        let (b_off, b_on) = (bad(off), bad(on));
        let up = off.iter().zip(on).filter(|(o, n)| f(n) > 0 && f(o) == 0).count();
        let down = off.iter().zip(on).filter(|(o, n)| f(o) > 0 && f(n) == 0).count();
        let p = binom_tail_half(up, up + down);
        let msg = format!("{what} 생긴 창: 끔 {b_off}/{} → 켬 {b_on}/{} (켬만 {up}쌍 · 끔만 {down}쌍, 부호 검정 p={p:.3})", off.len(), on.len());
        match flagged {
            Some(fl) => {
                let alpha = if fl.contains(&what) { ALPHA_EXTENDED } else { ALPHA_FIRST };
                if p < alpha {
                    return Verdict::Fail(format!("{msg} < {alpha}(더 잰 판)"));
                }
            }
            None if b_on > b_off + BAD_WINDOW_SLACK => {
                if p < ALPHA_FIRST {
                    return Verdict::Fail(format!("{msg} < {ALPHA_FIRST}"));
                }
                more.push(what);
                why.push(msg);
            }
            None => {}
        }
    }
    if more.is_empty() { Verdict::Pass } else { Verdict::More(more, why.join("; ")) }
}

/// 첫 판 → (필요하면) 같은 수의 쌍을 더 재서 합친 판. `measure(시작 쌍 번호, 쌍 수, off, on)`가 창을 덧붙인다 — 두 번째 판은
/// 쌍 번호 n부터라 ABBA/BAAB 차례가 이어진다.
fn judge_with_retry(what: &str, frame_ms: f32, n: usize, off: &mut Vec<Window>, on: &mut Vec<Window>, mut measure: impl FnMut(usize, usize, &mut Vec<Window>, &mut Vec<Window>)) -> Result<(), String> {
    measure(0, n, off, on);
    match judge(frame_ms, off, on, None) {
        Verdict::Pass => Ok(()),
        Verdict::Fail(e) => Err(e),
        Verdict::More(flagged, why) => {
            println!("{what}: 첫 판 여유 초과({why}) — {n}쌍을 더 재서 합친 판으로 다시 판정");
            measure(n, n, off, on);
            match judge(frame_ms, off, on, Some(&flagged)) {
                Verdict::Pass => Ok(()),
                Verdict::Fail(e) => Err(e),
                Verdict::More(..) => unreachable!("합친 판은 More를 내지 않는다"),
            }
        }
    }
}

fn win(buf_ms: f32, concealed: u64, xruns: u64) -> Window {
    Window { buf_ms, concealed, xruns, produced: 800 }
}

fn xr(xruns: &[u64]) -> Vec<Window> {
    xruns.iter().map(|&x| win(6.0, 0, x)).collect()
}

/// 판정 규칙의 결정적 검사(#303 리뷰 L4, #305 리뷰 M1·L1): 배경 xrun으로 첫 판 여유를 넘긴 회는 더 잰 판에서 통과하고, 음원이 정말 xrun·은닉·
/// 지연을 늘리는 경우는 첫 판이든 합친 판이든 실패한다.
#[test]
fn judge_retries_background_noise_but_keeps_catching_regressions() {
    assert!((binom_tail_half(0, 0) - 1.0).abs() < 1e-12);
    assert!((binom_tail_half(4, 4) - 1.0 / 16.0).abs() < 1e-12);
    assert!((binom_tail_half(4, 5) - 6.0 / 32.0).abs() < 1e-12);

    // PR #303 BAAB 씨앗 12(128): 끔 1/8(한 창에 8회 몰림) → 켬 4/8(합 6). 첫 판은 여유 초과지만 실패가 아니다
    let off1 = xr(&[0, 0, 0, 0, 8, 0, 0, 0]);
    let on1 = xr(&[1, 0, 2, 0, 0, 1, 0, 2]);
    assert!(matches!(judge(2.5, &off1, &on1, None), Verdict::More(f, m) if f == ["xrun"] && m.contains("xrun")));
    // 더 잰 8쌍은 같은 배경(양쪽에 비슷하게 흩어짐) — 합친 판은 통과
    let (mut off, mut on) = (off1.clone(), on1.clone());
    off.extend(xr(&[0, 1, 0, 0, 0, 2, 0, 1]));
    on.extend(xr(&[0, 0, 1, 0, 0, 0, 1, 0]));
    assert_eq!(judge(2.5, &off, &on, Some(&["xrun"])), Verdict::Pass);
    // 다른 세 회의 창 수(끔 4·2·3 / 켬 2·2·3)처럼 여유 안이면 첫 판에서 끝난다
    assert_eq!(judge(2.5, &xr(&[1, 0, 1, 0, 1, 0, 1, 0]), &xr(&[0, 1, 0, 0, 0, 1, 0, 0]), None), Verdict::Pass);
    // 한 창 몰림(러너 한 번 끊김)은 첫 판에서 통과
    let quiet = xr(&[0; 6]);
    assert_eq!(judge(2.5, &quiet, &xr(&[3, 0, 0, 0, 0, 0]), None), Verdict::Pass);
    // 여유 1: 끔 0 → 켬 2창이면 더 재 본다(예전 여유 2에서는 통과)
    assert!(matches!(judge(2.5, &quiet, &xr(&[1, 0, 1, 0, 0, 0]), None), Verdict::More(..)));

    // 회귀: 켬 창 대부분(4/6)에서 xrun. 6쌍으로는 부호 검정이 0.01에 닿지 않아 More, 더 잰 6쌍에서도 이어지면 실패
    let reg = xr(&[1, 2, 1, 0, 1, 0]);
    assert!(matches!(judge(2.5, &quiet, &reg, None), Verdict::More(..)));
    let (mut off, mut on) = (quiet.clone(), reg.clone());
    off.extend(xr(&[0, 0, 0, 1, 0, 0]));
    on.extend(xr(&[1, 0, 1, 1, 2, 0]));
    assert!(matches!(judge(2.5, &off, &on, Some(&["xrun"])), Verdict::Fail(m) if m.contains("xrun")));
    // 쌍이 많으면(긴 판 10쌍) 첫 판에서 바로 실패
    assert!(matches!(judge(2.5, &xr(&[0; 10]), &xr(&[1, 1, 2, 1, 1, 0, 1, 1, 1, 0]), None), Verdict::Fail(_)));
    // 은닉도 같은 규칙
    let cc: Vec<_> = [1, 2, 0, 1, 3, 0, 1, 1, 0, 2, 1, 0].iter().map(|&c| win(6.0, c, 0)).collect();
    assert!(matches!(judge(2.5, &xr(&[0; 12]), &cc, Some(&["은닉"])), Verdict::Fail(m) if m.contains("은닉")));
    // L1: 합친 판에서 첫 판에 걸리지 않았던 지표는 0.01로만 본다 — 켬만 5쌍(p = 1/32)인 은닉은 xrun 때문에 다시 잰 판이면 통과,
    // 은닉 때문에 다시 잰 판이면 실패
    let mild: Vec<_> = [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 0, 0].iter().map(|&c| win(6.0, c, 0)).collect();
    assert_eq!(judge(2.5, &xr(&[0; 12]), &mild, Some(&["xrun"])), Verdict::Pass);
    assert!(matches!(judge(2.5, &xr(&[0; 12]), &mild, Some(&["은닉"])), Verdict::Fail(m) if m.contains("은닉")));
    // 걸리지 않았던 지표도 0.01보다 작으면 실패(cc: 켬만 8쌍, p = 1/256)
    assert!(matches!(judge(2.5, &xr(&[0; 12]), &cc, Some(&["xrun"])), Verdict::Fail(m) if m.contains("은닉")));
    // 버퍼 지연이 한 프레임 늘면 첫 판에서 바로 실패
    for frame_ms in [2.5f32, 5.0] {
        let worse: Vec<_> = quiet.iter().map(|w| win(w.buf_ms + frame_ms, 0, 0)).collect();
        assert!(matches!(judge(frame_ms, &quiet, &worse, None), Verdict::Fail(m) if m.contains("버퍼 지연")), "{frame_ms}");
    }
}

/// `judge_with_retry`의 이음(#305 리뷰 L2): 미리 정한 판을 덧붙이는 가짜 `measure`로 네 경로를 고정한다 — 첫 판 통과·첫 판 실패는
/// 다시 재지 않고, More면 두 번째 판을 쌍 번호 n부터 같은 n쌍 재며, 합친 판의 결과(통과·실패)를 그대로 낸다.
#[test]
fn judge_with_retry_measures_again_only_after_more() {
    fn run(batches: &[(Vec<Window>, Vec<Window>)]) -> (Result<(), String>, Vec<(usize, usize)>, usize) {
        let (mut off, mut on, mut calls) = (Vec::new(), Vec::new(), Vec::new());
        let n = batches[0].0.len();
        let r = judge_with_retry("시험", 2.5, n, &mut off, &mut on, |from, k, off, on| {
            let (o, x) = &batches[calls.len()];
            calls.push((from, k));
            off.extend_from_slice(o);
            on.extend_from_slice(x);
        });
        (r, calls, off.len())
    }
    let quiet = xr(&[0; 6]);
    // 첫 판 통과: 한 번만 잰다
    let (r, calls, len) = run(&[(quiet.clone(), xr(&[1, 0, 0, 0, 0, 0]))]);
    assert_eq!((r, calls, len), (Ok(()), vec![(0, 6)], 6));
    // 첫 판 실패(버퍼 지연): 다시 재지 않는다
    let worse: Vec<_> = quiet.iter().map(|w| win(w.buf_ms + 2.5, 0, 0)).collect();
    let (r, calls, _) = run(&[(quiet.clone(), worse)]);
    assert!(r.unwrap_err().contains("버퍼 지연"));
    assert_eq!(calls, vec![(0, 6)]);
    // More → 합친 판 통과: 두 번째 판은 쌍 6부터 6쌍
    let (r, calls, len) = run(&[(quiet.clone(), xr(&[1, 0, 1, 0, 1, 0])), (xr(&[1, 0, 1, 0, 0, 0]), xr(&[0, 0, 0, 1, 0, 0]))]);
    assert_eq!((r, calls, len), (Ok(()), vec![(0, 6), (6, 6)], 12));
    // More → 합친 판 실패
    let (r, calls, _) = run(&[(quiet.clone(), xr(&[1, 2, 1, 0, 1, 0])), (xr(&[0, 0, 0, 1, 0, 0]), xr(&[1, 0, 1, 1, 2, 0]))]);
    assert!(r.unwrap_err().contains("더 잰 판"));
    assert_eq!(calls, vec![(0, 6), (6, 6)]);
}

fn line(ws: &[Window]) -> String {
    let (c, p) = (ws.iter().map(|w| w.concealed).sum::<u64>(), ws.iter().map(|w| w.produced).sum::<u64>());
    format!(
        "buffer 중앙값 {:.2}ms [{}] 은닉 {c} ({:.3}%) xrun {} (창별 [{}], 생긴 창 {}/{})",
        median(ws.iter().map(|w| w.buf_ms).collect()),
        ws.iter().map(|w| format!("{:.1}", w.buf_ms)).collect::<Vec<_>>().join(" "),
        c as f64 / p.max(1) as f64 * 100.0,
        ws.iter().map(|w| w.xruns).sum::<u64>(),
        ws.iter().map(|w| w.xruns.to_string()).collect::<Vec<_>>().join(" "),
        ws.iter().filter(|w| w.xruns > 0).count(),
        ws.len(),
    )
}

fn run_seed() -> u64 {
    std::env::var("BAND_FAKE_SEED").ok().and_then(|s| s.parse().ok()).unwrap_or_else(|| std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(9, |d| d.as_nanos() as u64))
}

fn env_num(name: &str, default: u64) -> u64 {
    std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

/// 끔/켬 쌍 수와 창 길이. 긴 판(#300 리뷰 — xrun 비교): `BAND_BACKING_PAIRS=10 BAND_BACKING_WINDOW_MS=60000 BAND_BACKING_BUFS=128`.
fn pairs() -> usize {
    env_num("BAND_BACKING_PAIRS", 6) as usize
}

fn window_ms() -> u64 {
    env_num("BAND_BACKING_WINDOW_MS", 2_000)
}

/// (버퍼, 프레임 ms) 조합. `BAND_BACKING_BUFS=128`이면 그 버퍼만.
fn links() -> Vec<(u32, f32)> {
    let only = std::env::var("BAND_BACKING_BUFS").ok();
    [(128u32, 2.5f32), (256, 5.0)].into_iter().filter(|(b, _)| only.as_ref().is_none_or(|o| o.split(',').any(|x| x.trim() == b.to_string()))).collect()
}

const STEMS: [&str; 6] = ["vocals", "drums", "bass", "piano", "guitar", "other"];

fn link(buf: u32, frame_ms: f32) -> (Engine, Engine, u64) {
    let mut ba = sine_backend();
    ba.wake_jitter_us = 1000;
    let mut bb = FakeBackend::silence(48_000);
    bb.wake_jitter_us = 1000;
    let seed = run_seed();
    bb.seed = seed;
    let (a, b) = pair(config(buf, frame_ms), ba, bb);
    std::thread::sleep(Duration::from_secs(3));
    (a, b, seed)
}

/// 음원 재생(6스템, 다른 피어의 시계를 따르는 동기 방식) 끔/켬 비교: 같은 링크에서 ABBA로 버퍼 지연·은닉·xrun을 잰다. 음원 쪽 수치(언더런·늦음·스레드 CPU)도 낸다.
#[test]
#[ignore = "realtime: 음원 켬/끔 비교(PR 수치). 결정적 짝 backing_reaches_device_but_never_mix_tap_or_recording, engine::backing::rt::tests::*, tests/rt_alloc.rs"]
fn backing_playback_does_not_change_buffer_concealment_or_xruns() {
    let _g = RT_LOCK.lock();
    let (pairs, window_ms) = (pairs(), window_ms());
    // `BAND_BACKING_FLIP=1`이면 BAAB: 같은 시각에 되풀이되는 사건이 음원 탓인지 창의 자리 탓인지 가른다(설계 2.5절 (7))
    let flip = env_num("BAND_BACKING_FLIP", 0) as usize;
    // 창 하나 + 시작 위치(최대 8초) + 여유보다 긴 곡(창 안에서 곡이 끝나지 않게)
    let frames = 48_000usize * (window_ms as usize / 1000 + 30);
    let stem = tone_ogg(frames, 330.0, 0.1);
    for (buf, frame_ms) in links() {
        let (a, b, seed) = link(buf, frame_ms);
        let stems: Vec<(&str, &[u8])> = STEMS.iter().map(|n| (*n, stem.as_slice())).collect();
        load(&b, "song", &stems, frames as u64);
        let (mut off, mut on) = (Vec::new(), Vec::new());
        let (mut cpu, mut sync_err) = (Vec::new(), Vec::new());
        let measure = |from: usize, n: usize, off: &mut Vec<Window>, on: &mut Vec<Window>| for i in from..from + n {
            for playing in if (i + flip).is_multiple_of(2) { [false, true] } else { [true, false] } {
                // 끔·켬 창 모두 앞 창이 끝난 뒤 같은 시간(1.5초 — 시작 여유 1초 + 앞서 채우기)을 두고 잰다(#301 리뷰 L4)
                let settled = Instant::now() + Duration::from_millis(1500);
                let settle = || std::thread::sleep(settled.saturating_duration_since(Instant::now()));
                if !playing {
                    settle();
                    off.push(window(&b, window_ms));
                    continue;
                }
                // 동기 방식: b가 alice의 시계에서 시작 시각을 받아 따라간다(서보·리샘플러가 돈다). 소리가 난 뒤부터 잰다
                let plan = BackingTransport { start_us: Some((a.now_us() + 1e6).round()), ref_peer_id: Some("alice".into()), ..transport(true, (i as u64 % 5) * 96_000) };
                b.set_backing_transport("song", &plan).unwrap();
                assert!(wait_until(|| b.stats().backing.is_some_and(|s| s.sync_error_ms.is_some())), "동기 재생 시작 실패");
                settle();
                on.push(window(&b, window_ms));
                let st = b.stats();
                assert!(st.backing.as_ref().is_some_and(|s| s.state == BackingState::Playing && s.synced));
                sync_err.extend(st.backing.as_ref().and_then(|s| s.sync_error_ms));
                cpu.extend(st.cpu.backing_pct);
                let pos = st.backing.unwrap().play_pos_frames;
                b.set_backing_transport("song", &transport(false, pos)).unwrap();
            }
        };
        let verdict = judge_with_retry(&format!("BACKING buf {buf}"), frame_ms, pairs, &mut off, &mut on, measure);
        let pairs = off.len();
        let st = b.stats();
        let bs = st.backing.clone().unwrap();
        println!(
            "BACKING 6스템 buf {buf} / {frame_ms}ms (estLatency {:.2}ms, seed {seed}, {pairs}쌍 × {window_ms}ms ABBA): 끔 {} | 켬 {} | 음원 언더런 {}프레임 늦음 {}프레임 다시 맞춤 {} 앞서 채우기 {}ms 스레드 CPU {:?}% 서보 오차 {:?}ms 메모리 {}B",
            st.est_latency_ms,
            line(&off),
            line(&on),
            bs.underrun_frames,
            bs.late_frames,
            bs.resyncs,
            b.backing().lead_ms(),
            cpu.iter().map(|c| format!("{c:.2}")).collect::<Vec<_>>(),
            sync_err.iter().map(|e| format!("{e:+.2}")).collect::<Vec<_>>(),
            bs.memory_bytes,
        );
        drop(b);
        drop(a);
        if let Err(e) = verdict {
            panic!("buf {buf} / {frame_ms}ms (seed {seed}): 음원 재생 중 {e}");
        }
    }
}

/// 올릴 파일 변환(낮은 우선순위 스레드 — 해독·리샘플·인코드) 끔/켬 비교: 켬 창 동안 10분 mp3를 쉬지 않고 변환한다(설계 1.5절 비용 ②).
#[test]
#[ignore = "realtime: 변환 켬/끔 비교(PR 수치). 결정적 짝 store_survives_engine_restart_and_encoder_roundtrip, tests/backing_convert.rs"]
fn converting_does_not_change_buffer_concealment_or_xruns() {
    let _g = RT_LOCK.lock();
    let src: Arc<Vec<u8>> = Arc::new(convert::long_mp3(600.0));
    let (pairs, window_ms) = (pairs(), window_ms());
    for (buf, frame_ms) in links() {
        let (a, b, seed) = link(buf, frame_ms);
        let b = Arc::new(b);
        let (mut off, mut on) = (Vec::new(), Vec::new());
        let (mut encoded_s, mut wall_s) = (0.0f64, 0.0f64);
        let measure = |from: usize, n: usize, off: &mut Vec<Window>, on: &mut Vec<Window>| for i in from..from + n {
            for encoding in if i % 2 == 0 { [false, true] } else { [true, false] } {
                if !encoding {
                    off.push(window(&b, window_ms));
                    continue;
                }
                let stop = Arc::new(AtomicBool::new(false));
                let (st, eb, sc) = (stop.clone(), b.clone(), src.clone());
                let t = std::thread::spawn(move || {
                    let t0 = Instant::now();
                    let mut frames = 0u64;
                    while !st.load(Ordering::Relaxed) {
                        // 10분 곡을 올리는 것처럼: 끝까지 가기 전에 창이 끝나면 취소
                        let bk = eb.backing();
                        let (id, _) = convert::receive_and_open(bk, &sc).unwrap();
                        bk.convert_start(id).unwrap();
                        while !st.load(Ordering::Relaxed) && bk.convert_status(id).unwrap().state != BackingConvertState::Finished {
                            std::thread::sleep(Duration::from_millis(5));
                        }
                        frames += bk.convert_status(id).unwrap().frames;
                        bk.convert_cancel(id);
                    }
                    (frames as f64 / 48_000.0, t0.elapsed().as_secs_f64())
                });
                on.push(window(&b, window_ms));
                stop.store(true, Ordering::Relaxed);
                let (s, w) = t.join().unwrap();
                encoded_s += s;
                wall_s += w;
            }
        };
        let verdict = judge_with_retry(&format!("ENCODE buf {buf}"), frame_ms, pairs, &mut off, &mut on, measure);
        let pairs = off.len();
        let est = b.stats().est_latency_ms;
        println!(
            "CONVERT buf {buf} / {frame_ms}ms (estLatency {est:.2}ms, seed {seed}, {pairs}쌍 × {window_ms}ms ABBA): 끔 {} | 켬 {} | 변환 {encoded_s:.0}초 분량 / {wall_s:.1}초 (실시간의 {:.0}배)",
            line(&off),
            line(&on),
            encoded_s / wall_s.max(1e-9),
        );
        drop(b);
        drop(a);
        if let Err(e) = verdict {
            panic!("buf {buf} / {frame_ms}ms (seed {seed}): 변환 중 {e}");
        }
    }
}

/// 10분 6스템(설계 2.2절 최악): `memoryBytes`, 프로세스 작업 집합(싣기 전 → 재생 중 최대 → 내린 뒤), 장치 레이트별 음원 스레드 CPU.
/// 곡 전체를 재생하는 판(E3): `BAND_BACKING_HOLD_MS=595000 BAND_BACKING_RATES=48000`.
#[test]
#[ignore = "측정(realtime): 10분 6스템 메모리·스레드 CPU — cargo test --release --test backing ten_minute -- --ignored --nocapture"]
fn ten_minute_six_stem_memory_and_thread_cpu() {
    let _g = RT_LOCK.lock();
    let frames = 600usize * 48_000;
    let t0 = Instant::now();
    let stem = tone_ogg(frames, 220.0, 0.1);
    println!("10분 스템 인코딩 {:.1}초, {}바이트", t0.elapsed().as_secs_f64(), stem.len());
    let hold = std::env::var("BAND_BACKING_HOLD_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(9_000u64);
    let only = std::env::var("BAND_BACKING_RATES").ok();
    let mb = |b: Option<u64>| b.map_or(f64::NAN, |b| b as f64 / 1048576.0);
    for rate in [48_000u32, 44_100, 96_000].into_iter().filter(|r| only.as_ref().is_none_or(|o| o.split(',').any(|x| x.trim() == r.to_string()))) {
        let mut dev = FakeBackend::silence(rate);
        // 가짜 장치가 출력을 모두 쌓으면(10분에 230 MB) 메모리 수치를 덮는다
        dev.record_output = false;
        let e = Engine::start(config(128, 2.5), Arc::new(dev), Arc::new(MixControls::default()), None).unwrap();
        std::thread::sleep(Duration::from_millis(500));
        let rss0 = mb(rss_bytes());
        let stems: Vec<(&str, &[u8])> = STEMS.iter().map(|n| (*n, stem.as_slice())).collect();
        let t0 = Instant::now();
        load(&e, "song", &stems, frames as u64);
        let commit_s = t0.elapsed().as_secs_f64();
        let rss_loaded = mb(rss_bytes());
        // 곡 중간부터(색인으로 seek) 재생. 길게 재면 그만큼 앞에서
        let from_s = (598u64.saturating_sub(hold / 1000)).min(300);
        e.set_backing_transport("song", &transport(true, from_s * 48_000)).unwrap();
        let (mut cpu, mut rss_max) = (Vec::new(), rss_loaded);
        let t0 = Instant::now();
        while t0.elapsed() < Duration::from_millis(hold) {
            std::thread::sleep(Duration::from_millis(2100));
            cpu.extend(e.stats().cpu.backing_pct);
            rss_max = rss_max.max(mb(rss_bytes()));
        }
        let st = e.stats();
        let bs = st.backing.unwrap();
        e.backing().unload();
        std::thread::sleep(Duration::from_millis(500));
        let rss_end = mb(rss_bytes());
        let shown = cpu.iter().take(5).map(|c| format!("{c:.2}")).collect::<Vec<_>>();
        cpu.sort_by(f32::total_cmp);
        println!(
            "MEM/CPU 장치 {rate}Hz 6스템 × 10분: memoryBytes {} ({:.1} MB), 적재(검증·색인) {commit_s:.2}초, 재생 {}초, 프로세스 작업 집합 싣기 전 {rss0:.1} → 실은 뒤 {rss_loaded:.1} → 재생 중 최대 {rss_max:.1} → 내린 뒤 {rss_end:.1} MB, 음원 스레드 CPU 평균 {:.2} p95 {:.2} 최대 {:.2}% (표본 {}개, 처음 {shown:?}), 언더런 {} 늦음 {} 다시 맞춤 {}, 콜백 p99 {:.1}µs",
            bs.memory_bytes,
            bs.memory_bytes as f64 / 1048576.0,
            hold / 1000,
            cpu.iter().sum::<f32>() / cpu.len().max(1) as f32,
            cpu[cpu.len() * 95 / 100],
            cpu[cpu.len() - 1],
            cpu.len(),
            bs.underrun_frames,
            bs.late_frames,
            bs.resyncs,
            st.cpu.callback_p99_us,
        );
        assert_eq!(bs.state, BackingState::Playing);
        assert!(bs.memory_bytes <= 76 * 1024 * 1024, "설계 2.2절 상한 76 MB: {}", bs.memory_bytes);
    }
}
