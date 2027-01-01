//! 진단 보고서 시험: 실제 내보내기 경로(`export::build`)로 만든 작은 zip, 손으로 쓴 옛 형식 zip, 잘못된 zip.
//! 큰 바이너리 fixture는 두지 않는다 — 시험 안에서 만든다.

use std::io::Write;

use super::*;
// 엔진은 개발 의존으로만(형식 호환 시험이 실제 내보내기로 zip을 만든다, #309 M4) — 시험 표면 `band_engine::testing::…`만 쓴다.
use band_dsp::types::PathKind;
use band_engine::testing::diag::export::{build, AppInfo};
use band_engine::testing::diag::timeline::{set_produced, stats_with_peer};
use band_engine::testing::diag::Diagnostics;
use band_engine::testing::engine::report::EngineSnapshot;
use band_engine::testing::net::connlog::{ConnEvent, ConnOutcome, ConnPhase};

const T0: u64 = 1_794_388_000_000;
const PEER: &str = "8a1f0c2e-1111-2222-3333-444455556666";

fn ev(seq: u64, at_ms: u64, phase: ConnPhase, outcome: ConnOutcome, ms: u32) -> ConnEvent {
    ConnEvent::for_test(seq, at_ms, PEER, phase, outcome, ms)
}

/// 120초 합주(WASAPI 독점, LAN 피어 1명): bufferMs 5·5.25·5.5·5.75·6 반복, 은닉 1/s(F 5ms → 0.5%), 확정 손실 1/2s,
/// 50초에 xrun +2, 0초에 connect→lan 120ms.
fn sample_diag(session: u64, events: Vec<ConnEvent>) -> Diagnostics {
    let d = Diagnostics::new(4000);
    for i in 0..120u64 {
        let mut stats = stats_with_peer();
        stats.backend = "wasapiExclusive".into();
        stats.est_latency_ms = 7.5;
        stats.device_buffer = 128;
        stats.sample_rate = 48_000;
        stats.xruns = if i >= 50 { 2 } else { 0 };
        let p = &mut stats.peers[0];
        p.path = Some(PathKind::Lan);
        p.buffer_ms = 5.0 + (i % 5) as f32 * 0.25;
        // jitter_ms 1.5는 `stats_with_peer` 그대로(크레이트 밖에서 쓸 수 없는 칸이다).
        p.rtt_ms = Some(1.2);
        p.concealed = i;
        set_produced(p, i * 200);
        p.target_ms = 5.5;
        p.loss_shape = band_dsp::jitter::LossShapeStats {
            frame_ms: 5.0,
            loss_runs: [i / 2, 0, 0, 0, 0, 0],
            conceal_plc: i,
            arrival_margin: [0, 0, 0, 0, 0, 0, 0, 200 * i, 0, 0],
            ..Default::default()
        };
        let conn_events = if i == 0 { events.clone() } else { Vec::new() };
        let config = band_dsp::config::EngineConfig { frame_ms: 5.0, jitter_min_ms: Some(0.0), jitter_max_ms: Some(80.0), ..Default::default() };
        d.record(T0 + i * 1000, Some(EngineSnapshot { stats, config, network: true, session, conn_events, nat: None, self_peer: Some(format!("me-{session}")), backing_diag: None }));
    }
    d.record(T0 + 120_000, None);
    d
}

fn export(d: &Diagnostics) -> Vec<u8> {
    let app = AppInfo { name: "Band".into(), version: "9.9.9".into() };
    build(None, Ok(Vec::new()), d, app, None, T0 + 121_000).unwrap()
}

fn zip_of(entries: &[(&str, &str)]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, body) in entries {
        w.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
        w.write_all(body.as_bytes()).unwrap();
    }
    w.finish().unwrap().into_inner()
}

fn goal_of<'a>(rows: &'a [GoalRow], id: &str) -> Vec<&'a GoalRow> {
    rows.iter().filter(|r| r.id == id).collect()
}

/// 진단 형식 계약: 실제 내보내기로 만든 zip을 읽어 핵심 수치가 기대값과 같다. 타임라인 필드 이름이 바뀌면 여기서 깨진다.
#[test]
fn report_reads_real_export() {
    let d = sample_diag(3, vec![ev(1, T0 - 200, ConnPhase::Connect, ConnOutcome::Lan, 120)]);
    let diag = read_zip_bytes("a.zip", export(&d)).unwrap();
    let r = report(&[diag]);
    let f = &r.files[0];
    assert_eq!((f.format, f.app_version.as_deref()), (Some(4), Some("9.9.9")));
    assert_eq!(f.sessions.len(), 1);
    let s = &f.sessions[0];
    assert_eq!((s.session, s.network, s.running_samples), (3, Some(true), 120));
    assert_eq!(s.duration_s, 119.0);
    assert_eq!(s.backend.as_deref(), Some("wasapiExclusive"));
    assert_eq!((s.device_buffer, s.sample_rate), (Some(128), Some(48_000)));
    let c = s.config.as_ref().expect("마지막 세션 설정");
    assert_eq!((c.preset.as_str(), c.frame_ms, c.input_driver.as_str()), ("균형", 5.0, "wasapiShared"));
    assert_eq!(s.est_latency_ms.as_ref().map(|d| d.median), Some(7.5));
    assert_eq!(s.xruns, Some(2));
    assert_eq!(s.xrun_steps, vec![XrunStep { at_s: 50.0, add: 2 }]);

    assert_eq!(s.peers.len(), 1);
    let p = &s.peers[0];
    assert!(p.peer.starts_with("id-"), "가명: {}", p.peer);
    assert_eq!((p.entries, p.connected_samples), (1, 120));
    assert_eq!(p.paths.get("lan"), Some(&120));
    assert_eq!(p.buffer_ms, Some(Dist { median: 5.5, p95: 6.0, max: 6.0 }));
    assert_eq!(p.frame_ms, Some(5.0));
    let b = p.band.as_ref().expect("targetMs 기록(#246)");
    assert_eq!((b.over_limit, b.covered_s, b.gaps), (0, 120.0, 0));
    let cc = p.conceal.as_ref().unwrap();
    // 재생 23800프레임(produced 차분), 은닉 119 → 0.5%, 확정 손실 59 → 0.248%
    assert_eq!((cc.produced, cc.concealed, cc.dup_dropped), (Some(23_800), 119, Some(0)));
    assert!((cc.pct.unwrap() - 0.5).abs() < 1e-9, "{:?}", cc.pct);
    assert!((cc.plc_pct.unwrap() - 0.5).abs() < 1e-9);
    assert_eq!(cc.fec_pct, Some(0.0));
    assert!((cc.loss_pct.unwrap() - 59.0 * 100.0 / 23_800.0).abs() < 1e-9);
    assert_eq!(p.connect_ms, vec![120.0]);
    assert_eq!(p.first_audio_ms, vec![180.5]);
    assert_eq!(p.loss_shape.len(), 1);
    assert_eq!(p.loss_shape[0].loss_runs[0], 59);
    assert_eq!(s.conn, vec![ConnRow { t: T0 - 200, at_s: 0.0, peer: p.peer.clone(), phase: "connect".into(), result: "lan".into(), ms: Some(120.0) }]);

    let v = |id: &str| goal_of(&s.goal, id).iter().map(|r| r.verdict).collect::<Vec<_>>();
    assert_eq!(v("1-1"), vec![Verdict::Met]); // 독점 7.5 ≤ 15
    assert_eq!(v("1-3"), vec![Verdict::Met]); // 5.5 ≤ 5 + 1.5
    assert_eq!(v("1-4"), vec![Verdict::Unknown]); // 피어 기록 2분 < 60분
    assert_eq!(v("2-1"), vec![Verdict::Unknown]); // 은닉 0.5% ≤ 1.5%지만 손실 0.25% — 1% 회선이 아니다
    assert_eq!(v("2-2"), vec![Verdict::NotMet]); // 독점에서 xrun 2

    assert_eq!((r.conn.attempts, r.conn.success, r.conn.direct), (1, 1, 1));
    let g = |id: &str| goal_of(&r.goal, id)[0].verdict;
    assert_eq!(g("3-1"), Verdict::Unknown); // NAT 추정 없음(스냅샷 nat: None)
    assert_eq!(g("3-2"), Verdict::Unknown); // 시도 1회 < 50
    // format 3: 입장 → 추가 812ms + 첫 소리 180.5ms = 992.5ms ≤ 3초, 모든 항목에 입장 값이 있다 → 충족
    assert_eq!(p.entry_first_audio_ms, vec![992.5]);
    assert_eq!(g("3-3"), Verdict::Met);
    // 리버퍼 카운터(2회·431.3ms)가 세션 내내 그대로 → 실측 무음 0
    let cc = p.conceal.as_ref().unwrap();
    assert!(cc.silent_measured && cc.silent_s == Some(0.0) && cc.rebuffers == Some(0), "{cc:?}");
    // 요약: 릴레이 상태·RTT, 송신 코덱
    assert_eq!((s.relay_states.clone(), s.relay_rtt_ms.as_ref().map(|d| d.median)), (vec!["bound".to_string()], Some(20.0)));
    assert_eq!(p.tx_codec.get("opus(자동: lossFeedback)"), Some(&120));

    let md = markdown(&r);
    assert!(md.contains("| 1-1 |") && md.contains("**충족**") && md.contains("균형 · 5ms"), "{md}");
    assert!(md.contains("50 +2") || md.contains("0:50 +2"), "{md}");
    let json = serde_json::to_value(&r).unwrap();
    assert_eq!(json["files"][0]["sessions"][0]["peers"][0]["bufferMs"]["median"], 5.5);
    assert_eq!(json["goal"][2]["verdict"], "met"); // 3-3(입장 값 있음)
}

/// 여러 zip → 연결 성공률 집계(후보 ③): 경로별 시도·중앙 ms, 실패·중단은 분모에 든다, recover·switch는 시도가 아니다.
#[test]
fn aggregates_connection_success_over_zips() {
    let a = sample_diag(1, vec![
        ev(1, T0, ConnPhase::Connect, ConnOutcome::Lan, 100),
        ev(2, T0, ConnPhase::Reconnect, ConnOutcome::Public, 900),
    ]);
    let b = sample_diag(2, vec![
        ev(1, T0, ConnPhase::Connect, ConnOutcome::Failed, 10_000),
        ev(2, T0, ConnPhase::Recover, ConnOutcome::Relay, 1_500),
        ev(3, T0, ConnPhase::Connect, ConnOutcome::Relay, 1_600),
        ev(4, T0, ConnPhase::Connect, ConnOutcome::Aborted, 300),
        ev(5, T0, ConnPhase::Switch, ConnOutcome::Lan, 60_000),
    ]);
    let diags = vec![read_zip_bytes("a.zip", export(&a)).unwrap(), read_zip_bytes("b.zip", export(&b)).unwrap()];
    let r = report(&diags);
    let c = &r.conn;
    assert_eq!(c.sessions, 2);
    assert_eq!((c.attempts, c.success, c.direct, c.relay, c.failed, c.aborted), (5, 3, 2, 1, 1, 1));
    assert_eq!((c.recover, c.switch, c.sessions_with_relay), (1, 1, 1));
    // 두 zip의 세션이 같은 시간이라(같은 합주의 양쪽일 수 있다) 문턱용 하한은 큰 쪽(b의 3회)만
    assert_eq!(c.attempts_lower, 3);
    assert_eq!(c.success_pct, Some(60.0));
    let rowr = |r: &str| c.rows.iter().find(|x| x.result == r).unwrap().clone();
    assert_eq!(rowr("lan"), ConnPathRow { result: "lan".into(), connect: 1, connect_median_ms: Some(100.0), reconnect: 0, reconnect_median_ms: None });
    assert_eq!(rowr("public").reconnect_median_ms, Some(900.0));
    assert_eq!(rowr("relay").connect_median_ms, Some(1600.0));
    assert_eq!(rowr("failed").connect, 1);
    assert_eq!(c.first_audio_ms, vec![180.5, 180.5]);
    assert_eq!(goal_of(&r.goal, "3-2")[0].verdict, Verdict::NotMet); // 60% < 98%
    let md = markdown(&r);
    assert!(md.contains("| relay | 1 | 1600ms |") && md.contains("릴레이로 붙은 세션 1/2"), "{md}");
}

/// 옛 형식(meta 없음, conn·lossShape·corePlacement·connectMs 없음)과 피어 0명 세션, 깨진 줄도 죽지 않고 "없음"으로.
#[test]
fn old_format_and_empty_sessions_do_not_panic() {
    let old = r#"{"t":1000,"running":true,"network":true,"session":1,"backend":"cpalWasapi","estLatencyMs":21.0,"xruns":0,"peers":[{"peer":"id-aaaa","state":"connected","path":"public","bufferMs":20.0,"jitterMs":3.0,"concealed":0}]}
not json
{"t":2000,"running":true,"network":true,"session":1,"backend":"cpalWasapi","estLatencyMs":21.0,"xruns":0,"peers":[{"peer":"id-aaaa","state":"connected","path":"public","bufferMs":22.0,"jitterMs":3.0,"concealed":4}]}
{"t":3000,"running":false,"network":true,"session":1,"peers":[]}
{"t":9000,"running":true,"network":false,"session":2,"backend":"wasapiExclusive","xruns":0,"peers":[]}
"#;
    let diag = read_zip_bytes("old.zip", zip_of(&[("timeline.jsonl", old)])).unwrap();
    let r = report(&[diag]);
    let f = &r.files[0];
    assert_eq!((f.format, f.app_version.as_deref(), f.bad_lines), (None, None, 1));
    assert_eq!(f.sessions.len(), 2);
    let s1 = &f.sessions[0];
    assert!(s1.config.is_none() && s1.core_placement.is_none() && s1.conn.is_empty());
    let p = &s1.peers[0];
    assert_eq!(p.buffer_ms.as_ref().map(|d| d.median), Some(21.0));
    // 재생 프레임 수(produced)가 없다 → 은닉 % 없음(벽시계로 대신하지 않는다)
    let c = p.conceal.as_ref().unwrap();
    assert!(c.pct.is_none() && c.loss_pct.is_none() && c.concealed == 4);
    assert!(p.loss_shape.is_empty() && p.first_audio_ms.is_empty() && p.frame_ms.is_none());
    assert_eq!((p.no_audio_entries, p.no_audio_short), (0, 1)); // 2초만 있었다
    assert!(s1.goal.iter().all(|g| g.verdict == Verdict::Unknown || g.id == "1-1"), "{:?}", s1.goal);
    assert_eq!(goal_of(&s1.goal, "1-1")[0].verdict, Verdict::Met); // 공유 21 ≤ 30
    let s2 = &f.sessions[1];
    assert_eq!((s2.network, s2.peers.len(), s2.duration_s), (Some(false), 0, 0.0));
    assert_eq!(goal_of(&s2.goal, "2-2")[0].verdict, Verdict::Unknown); // xrun 0이지만 세션 0초 < 30분
    assert_eq!(r.conn.attempts, 0);
    assert!(r.goal.iter().all(|g| g.verdict == Verdict::Unknown));
    let md = markdown(&r);
    assert!(md.contains("피어 없음") && md.contains("연결 기록(conn): 없음") && md.contains("없음(engine.json 설정은"), "{md}");

    // 타임라인이 비어 있는 zip
    let empty = report(&[read_zip_bytes("e.zip", zip_of(&[("timeline.jsonl", "")])).unwrap()]);
    assert!(empty.files[0].sessions.is_empty());
    assert!(markdown(&empty).contains("타임라인 샘플 없음"));
}

#[test]
fn invalid_zip_is_a_clear_error() {
    let e = read_zip_bytes("x.zip", b"not a zip".to_vec()).err().unwrap();
    assert!(e.contains("zip 파일이 아닙니다"), "{e}");
    let e = read_zip_bytes("y.zip", zip_of(&[("README.txt", "hi")])).err().unwrap();
    assert!(e.contains("진단 zip이 아닙니다"), "{e}");
    assert!(read_zip("Z:/definitely/not/here.zip").is_err());
}

/// ±3ms 띠(GOAL 1-4): targetMs가 기록된 형식이면 1분 이상 밖 구간을 센다. 1초 이하 복귀는 이어 센다(`tests/sim/long.rs`와 같다).
#[test]
fn band_counts_minute_long_excursions() {
    let mut lines = String::new();
    for i in 0..200u64 {
        // 10~79초 밖(+5ms), 40초 한 표본만 안(이어 셈), 150~170초 밖(20초)
        let out = (10..80).contains(&i) && i != 40 || (150..170).contains(&i);
        let buf = if out { 15.0 } else { 10.0 };
        lines.push_str(&format!(
            "{{\"t\":{},\"running\":true,\"network\":true,\"session\":5,\"peers\":[{{\"peer\":\"id-b\",\"state\":\"connected\",\"path\":\"lan\",\"bufferMs\":{buf},\"targetMs\":10.0,\"jitterMs\":1.0}}]}}\n",
            i * 1000
        ));
    }
    let r = report(&[read_zip_bytes("b.zip", zip_of(&[("timeline.jsonl", &lines)])).unwrap()]);
    let s = &r.files[0].sessions[0];
    let b = s.peers[0].band.as_ref().unwrap();
    assert_eq!(b.over_limit, 1);
    assert_eq!(b.longest_s, 70.0);
    assert_eq!((b.covered_s, b.gaps), (200.0, 0));
    assert!((b.outside_pct - 89.0 * 100.0 / 200.0).abs() < 1e-9);
    assert_eq!(goal_of(&s.goal, "1-4")[0].verdict, Verdict::NotMet);
}

/// 보고서가 문자열로 맞추는 값이 진단 형식(엔진 enum 직렬화)과 같다 — 이름이 바뀌면 여기서 깨진다.
#[test]
fn matched_strings_follow_engine_enums() {
    use band_engine::testing::engine::device::BACKEND_KIND_STRINGS;
    use band_dsp::types::PeerStateKind;
    let name = |v: serde_json::Value| v.as_str().unwrap().to_string();
    assert_eq!(name(serde_json::to_value(PeerStateKind::Connected).unwrap()), "connected");
    for (p, s) in [(ConnPhase::Connect, "connect"), (ConnPhase::Reconnect, "reconnect"), (ConnPhase::Recover, "recover"), (ConnPhase::Switch, "switch")] {
        assert_eq!(name(serde_json::to_value(p).unwrap()), s);
    }
    for (o, s) in [(ConnOutcome::Lan, "lan"), (ConnOutcome::Public, "public"), (ConnOutcome::Relay, "relay"), (ConnOutcome::Failed, "failed"), (ConnOutcome::Aborted, "aborted")] {
        assert_eq!(name(serde_json::to_value(o).unwrap()), s);
    }
    // 엔진 `BackendKind`의 변형 이름 → 보고 문자열(`as_str`). 변형이 늘면 길이 대조에서 깨진다 — 분류를 여기에 더할 것.
    let classes = [
        ("CpalAsio", BackendClass::Asio),
        ("WasapiExclusive", BackendClass::Exclusive),
        ("WasapiShared3", BackendClass::Shared),
        ("CpalWasapi", BackendClass::Shared),
        ("Fake", BackendClass::Other),
    ];
    assert_eq!(BACKEND_KIND_STRINGS.len(), classes.len());
    for (variant, c) in classes {
        let s = BACKEND_KIND_STRINGS.iter().find(|(v, _)| *v == variant).map(|(_, s)| *s).unwrap_or_else(|| panic!("{variant} 없음"));
        assert_eq!(backend_class(s), c, "{s}");
    }
}

/// GOAL 2-1: 손실 1% 이상 회선에서 한도 안이면 충족, 1% 이하 회선에서 한도 밖이면 미달, 그 밖은 판정 불가.
#[test]
fn conceal_rule_needs_the_loss_condition() {
    let z = Some(0);
    assert_eq!(conceal_verdict((1.2, 1.2), (1.0, 1.0), z, (0.0, 0.0)).0, Verdict::Met);
    assert_eq!(conceal_verdict((1.4, 1.4), (2.0, 2.0), Some(30), (0.0, 0.0)).0, Verdict::Met); // 복구 후 손실 ≥ 1%면 회선 손실도 ≥ 1%
    assert_eq!(conceal_verdict((1.6, 1.6), (1.0, 1.0), z, (0.0, 0.0)).0, Verdict::NotMet);
    assert_eq!(conceal_verdict((2.0, 2.0), (0.1, 0.1), z, (0.0, 0.0)).0, Verdict::NotMet);
    assert_eq!(conceal_verdict((0.1, 0.1), (0.0, 0.0), z, (0.0, 0.0)).0, Verdict::Unknown);
    assert_eq!(conceal_verdict((3.0, 3.0), (2.5, 2.5), z, (0.0, 0.0)).0, Verdict::Unknown);
    // 사본·재전송이 손실을 메웠거나(버린 사본 > 0) 기록이 없으면 회선 손실이 1%보다 컸을 수 있다 → 미달이라 할 수 없다
    assert_eq!(conceal_verdict((2.0, 2.0), (0.5, 0.5), Some(12), (0.0, 0.0)).0, Verdict::Unknown);
    assert_eq!(conceal_verdict((2.0, 2.0), (0.5, 0.5), None, (0.0, 0.0)).0, Verdict::Unknown);
    // 구간(#246 H1''): 충족은 은닉 상한·손실 하한으로, 미달은 은닉 하한·손실 상한으로도 성립할 때만
    let s = (13.0, 12.5);
    let v = conceal_verdict((1.40, 3.55), (1.10, 3.27), z, s);
    assert_eq!(v.0, Verdict::Unknown);
    assert!(v.1.as_deref().unwrap().contains("은닉 하한 1.40% ≤ 1.5% < 상한 3.55%") && v.1.as_deref().unwrap().contains("소리 없는 시간 13.0s"), "{v:?}");
    assert_eq!(conceal_verdict((1.40, 1.49), (1.10, 1.20), z, s).0, Verdict::Met);
    assert_eq!(conceal_verdict((1.40, 1.40), (0.98, 1.20), z, s).0, Verdict::Unknown); // 손실이 조건에 걸침
    assert_eq!(conceal_verdict((2.0, 2.4), (0.3, 0.65), z, s).0, Verdict::NotMet); // L1'': 무음은 미달을 덮지 않는다
    let v = conceal_verdict((2.0, 17.0), (0.5, 16.0), z, s); // 무음 동안 회선이 끊겼으면 손실 1% 회선이 아니다
    assert_eq!(v.0, Verdict::Unknown);
    assert!(v.1.as_deref().unwrap().contains("조건 1%에 걸침"), "{v:?}");
}

// ---- #246 리뷰: "충족"으로 잘못 떨어지던 입력들 ----

fn shape_json(frame_ms: f32, lost: u64, underrun: u64) -> serde_json::Value {
    serde_json::to_value(band_dsp::jitter::LossShapeStats { frame_ms, loss_runs: [lost, 0, 0, 0, 0, 0], conceal_underrun: underrun, ..Default::default() })
        .unwrap()
}

fn line(t_s: u64, session: u64, backend: &str, peers: Vec<serde_json::Value>) -> String {
    serde_json::json!({"t": T0 + t_s * 1000, "running": true, "network": true, "session": session, "backend": backend, "xruns": 0, "peers": peers})
        .to_string()
        + "\n"
}

fn report_of(name: &str, text: &str) -> Report {
    report(&[read_zip_bytes(name, zip_of(&[("timeline.jsonl", text)])).unwrap()])
}

/// H1 반례(zip A): 600초 중 처음 120초는 연결 중(재생·은닉 0), 뒤 480초 재생 96000프레임 중 은닉 1632(1.70%)·손실 1440(1.50%).
/// 벽시계 분모면 은닉 1.36%·손실 1.20% → 충족으로 떨어졌다. 재생 프레임 분모로 1.70%·1.50% — 손실이 조건보다 나쁜 회선이라 판정 불가.
#[test]
fn conceal_uses_played_frames_not_wall_clock() {
    let mk = |lost_total: u64, dup: u64| {
        let mut text = String::new();
        for i in 0..=600u64 {
            let (state, k) = if i < 120 { ("connecting", 0) } else { ("connected", i - 120) };
            let p = serde_json::json!({
                "peer": "id-a", "state": state, "path": "lan", "bufferMs": 10.0, "jitterMs": 1.0, "targetMs": 10.0,
                "concealed": 1632 * k / 480, "produced": 200 * k, "rxDupDropped": dup * k / 480,
                "lossShape": shape_json(5.0, lost_total * k / 480, 0),
            });
            text += &line(i, 1, "wasapiExclusive", vec![p]);
        }
        report_of("a.zip", &text)
    };
    let r = mk(1440, 0);
    let p = &r.files[0].sessions[0].peers[0];
    let c = p.conceal.as_ref().unwrap();
    assert_eq!((c.produced, c.concealed, c.connected_s), (Some(96_000), 1632, 481.0));
    assert!((c.pct.unwrap() - 1.70).abs() < 1e-9, "{:?}", c.pct);
    assert!((c.loss_pct.unwrap() - 1.50).abs() < 1e-9, "{:?}", c.loss_pct);
    let g = goal_of(&r.files[0].sessions[0].goal, "2-1")[0];
    assert_eq!(g.verdict, Verdict::Unknown, "{g:?}");

    // 같은 은닉에 복구 후 손실 0.9%, 사본 없음 → 1% 이하 회선에서 1.5% 초과 = 미달
    let r = mk(864, 0);
    assert_eq!(goal_of(&r.files[0].sessions[0].goal, "2-1")[0].verdict, Verdict::NotMet);
    // 사본이 손실을 메웠다면(버린 사본 > 0) 회선 손실이 더 컸을 수 있다 → 판정 불가
    let r = mk(864, 50);
    assert_eq!(goal_of(&r.files[0].sessions[0].goal, "2-1")[0].verdict, Verdict::Unknown);
}

/// produced가 없는 옛 형식은 손실 모양이 있고 길어도 은닉 %를 내지 않는다(판정 불가).
#[test]
fn conceal_without_produced_is_unknown() {
    let mut text = String::new();
    for i in 0..=300u64 {
        let p = serde_json::json!({"peer": "id-a", "state": "connected", "path": "lan", "concealed": i, "rxDupDropped": 0, "lossShape": shape_json(5.0, i * 3, 0)});
        text += &line(i, 1, "wasapiExclusive", vec![p]);
    }
    let r = report_of("old.zip", &text);
    let s = &r.files[0].sessions[0];
    assert!(s.peers[0].conceal.as_ref().unwrap().pct.is_none());
    let g = goal_of(&s.goal, "2-1")[0];
    assert_eq!(g.verdict, Verdict::Unknown);
    assert!(g.note.as_deref().unwrap().contains("produced"), "{g:?}");
}

/// H2(zip B): 120초 연결됐는데 첫 소리가 없는 피어 → 미달. 3초 이내만 있으면 판정 불가(충족 아님), 2초만 있다 나간 피어는 가르지 않는다.
#[test]
fn first_audio_never_met_and_missing_audio_is_not_met() {
    let peer = |name: &str, fa: Option<f64>| {
        serde_json::json!({"peer": name, "state": "connected", "path": "lan", "connectMs": 100.0, "firstAudioMs": fa})
    };
    let mut b = String::new();
    for i in 0..120u64 {
        b += &line(i, 1, "wasapiExclusive", vec![peer("id-b", None), peer("id-c", Some(500.0))]);
    }
    let r = report_of("b.zip", &b);
    assert_eq!((r.conn.no_audio_entries, r.conn.first_audio_ms.clone()), (1, vec![500.0]));
    assert_eq!(goal_of(&r.goal, "3-3")[0].verdict, Verdict::NotMet);

    let mut ok = String::new();
    for i in 0..120u64 {
        let mut peers = vec![peer("id-c", Some(500.0))];
        if i < 2 {
            peers.push(peer("id-e", None)); // 2초 머물고 나감
        }
        ok += &line(i, 1, "wasapiExclusive", peers);
    }
    let r = report_of("ok.zip", &ok);
    assert_eq!((r.conn.no_audio_entries, r.conn.no_audio_short), (0, 1));
    let g = goal_of(&r.goal, "3-3")[0];
    assert_eq!(g.verdict, Verdict::Unknown, "{g:?}");
    assert!(g.note.as_deref().unwrap().contains("기록표"), "{g:?}");

    // 3초 초과는 미달
    let mut late = String::new();
    for i in 0..10u64 {
        late += &line(i, 1, "wasapiExclusive", vec![peer("id-c", Some(3200.0))]);
    }
    assert_eq!(goal_of(&report_of("late.zip", &late).goal, "3-3")[0].verdict, Verdict::NotMet);
}

/// M1(zip C): 61:39 세션에서 피어가 마지막 100초만 있었다 → 1-4는 피어 기록 시간으로 본다(판정 불가). 기록에 틈이 있어도 판정 불가,
/// 60분 이어 기록되고 띠 안이면 충족.
#[test]
fn band_judges_peer_presence_not_session_length() {
    let pd = |name: &str| serde_json::json!({"peer": name, "state": "connected", "path": "lan", "bufferMs": 10.0, "targetMs": 10.0, "jitterMs": 1.0});
    let mut c = String::new();
    for i in 0..3699u64 {
        let peers = if i >= 3599 { vec![pd("id-d")] } else { Vec::new() };
        c += &line(i, 1, "wasapiExclusive", peers);
    }
    let r = report_of("c.zip", &c);
    let s = &r.files[0].sessions[0];
    assert!(s.duration_s >= 3600.0);
    assert_eq!(s.peers[0].band.as_ref().unwrap().covered_s, 100.0);
    assert_eq!(goal_of(&s.goal, "1-4")[0].verdict, Verdict::Unknown);

    // 60분 넘게 띠 안이지만 중간에 5초 기록이 빠짐 → 판정 불가
    let mut g = String::new();
    for i in (0..3700u64).filter(|i| !(1000..1005).contains(i)) {
        g += &line(i, 1, "wasapiExclusive", vec![pd("id-d")]);
    }
    let r = report_of("g.zip", &g);
    let s = &r.files[0].sessions[0];
    assert_eq!(s.peers[0].band.as_ref().unwrap().gaps, 1);
    assert_eq!(goal_of(&s.goal, "1-4")[0].verdict, Verdict::Unknown);

    // 이어 60분 기록, 띠 안 → 충족
    let mut m = String::new();
    for i in 0..3600u64 {
        m += &line(i, 1, "wasapiExclusive", vec![pd("id-d")]);
    }
    let r = report_of("m.zip", &m);
    assert_eq!(goal_of(&r.files[0].sessions[0].goal, "1-4")[0].verdict, Verdict::Met);
}

fn conn_text(t0_s: u64, n: usize, result: &str) -> String {
    let conn: Vec<_> =
        (0..n).map(|k| serde_json::json!({"t": T0 + t0_s * 1000 + k as u64, "peer": "id-x", "phase": "connect", "result": result, "ms": 100})).collect();
    let mut v = serde_json::json!({"t": T0 + t0_s * 1000, "running": true, "network": true, "session": t0_s, "backend": "wasapiExclusive", "peers": []});
    v["conn"] = serde_json::Value::Array(conn);
    v.to_string() + "\n"
}

/// M2: 같은 zip 두 번은 빼고, 시간이 겹치는 다른 zip(한 합주의 양쪽)은 98% 문턱에서 큰 쪽만 센다. 겹치지 않으면 다 센다.
/// 결과를 모르는 시도가 있으면 가르지 않는다.
#[test]
fn connection_attempts_are_not_double_counted() {
    let z = |name: &str, text: &str| read_zip_bytes(name, zip_of(&[("timeline.jsonl", text)])).unwrap();
    let a = conn_text(0, 30, "lan");
    // 같은 zip 두 번
    let r = report(&[z("a.zip", &a), z("a-copy.zip", &a)]);
    assert_eq!(r.files[1].duplicate_of.as_deref(), Some("a.zip"));
    assert_eq!((r.conn.attempts, r.conn.duplicate_files.clone()), (30, vec!["a-copy.zip".to_string()]));
    assert!(markdown(&r).contains("같은 zip"));
    // 같은 시간의 두 zip(양쪽 기록) — 기록 60, 하한 30 → 판정 불가
    let b = conn_text(0, 30, "public").replace("\"session\":0", "\"session\":7");
    let r = report(&[z("a.zip", &a), z("b.zip", &b)]);
    assert_eq!((r.conn.attempts, r.conn.attempts_lower), (60, 30));
    assert_eq!(goal_of(&r.goal, "3-2")[0].verdict, Verdict::Unknown);
    // 다른 시간의 두 zip — 하한 60 → 충족
    let r = report(&[z("a.zip", &a), z("c.zip", &conn_text(5000, 30, "relay"))]);
    assert_eq!((r.conn.attempts, r.conn.attempts_lower), (60, 60));
    assert_eq!(goal_of(&r.goal, "3-2")[0].verdict, Verdict::Met);
    // 모르는 결과가 섞이면 판정 불가
    let r = report(&[z("a.zip", &a), z("c.zip", &conn_text(5000, 30, "relay")), z("d.zip", &conn_text(9000, 1, "teleport"))]);
    assert_eq!(r.conn.unknown_results, 1);
    assert_eq!(goal_of(&r.goal, "3-2")[0].verdict, Verdict::Unknown);
}

/// 1-1·1-3·2-2에서 충족으로 잘못 떨어질 입력: 최대가 한도 밖, 경로가 섞임, 세션 중 백엔드가 바뀜.
#[test]
fn session_rows_do_not_meet_on_partial_evidence() {
    // 1-1: 처음 10분 20ms(독점 15ms 한도)·중앙 10ms. 2-2: 31분 xrun 0이지만 처음 1분은 공유. 1-3: LAN이 대부분이지만 public이 섞임.
    let mut text = String::new();
    for i in 0..1900u64 {
        let backend = if i < 60 { "wasapiShared3" } else { "wasapiExclusive" };
        let path = if i % 10 == 0 { "public" } else { "lan" };
        let jitter = if path == "public" { 20.0 } else { 0.5 };
        let p = serde_json::json!({"peer": "id-a", "state": "connected", "path": path, "bufferMs": 6.0, "jitterMs": jitter, "remoteFrameMs": 5.0});
        let mut v: serde_json::Value = serde_json::from_str(&line(i, 1, backend, vec![p])).unwrap();
        v["estLatencyMs"] = serde_json::json!(if i < 600 { 20.0 } else { 10.0 });
        text += &(v.to_string() + "\n");
    }
    let r = report_of("p.zip", &text);
    let s = &r.files[0].sessions[0];
    assert_eq!(s.backends, vec!["wasapiShared3".to_string(), "wasapiExclusive".to_string()]);
    for id in ["1-1", "1-3", "2-2"] {
        let g = goal_of(&s.goal, id)[0];
        assert_eq!(g.verdict, Verdict::Unknown, "{g:?}");
    }

    // 백엔드 한 가지, 중앙은 한도 안인데 최대가 넘음 → 1-1 판정 불가
    let mut t2 = String::new();
    for i in 0..100u64 {
        let mut v: serde_json::Value = serde_json::from_str(&line(i, 1, "wasapiExclusive", Vec::new())).unwrap();
        v["estLatencyMs"] = serde_json::json!(if i < 10 { 20.0 } else { 10.0 });
        t2 += &(v.to_string() + "\n");
    }
    assert_eq!(goal_of(&report_of("q.zip", &t2).files[0].sessions[0].goal, "1-1")[0].verdict, Verdict::Unknown);
}

/// 압축 폭탄 상한: 압축을 푼 timeline.jsonl이 상한을 넘으면 오류.
#[test]
fn oversized_entry_is_an_error() {
    let body = "x".repeat(1025);
    let e = read_zip_bytes_max("bomb.zip", zip_of(&[("timeline.jsonl", &body)]), 1024).err().unwrap();
    assert!(e.contains("넘습니다"), "{e}");
    assert!(read_zip_bytes_max("ok.zip", zip_of(&[("timeline.jsonl", &body[..1024])]), 1024).is_ok());
    assert_eq!(MAX_ENTRY_BYTES, 64 << 20);
    assert!(e.contains("넘습니다"), "{e}");
}

// ---- #246 재리뷰: H1'·L1'·L2' ----

/// 타임라인 줄(ms 시각). `running`·세션 1·독점.
fn line_ms(t_ms: u64, peers: Vec<serde_json::Value>) -> String {
    serde_json::json!({"t": T0 + t_ms, "running": true, "network": true, "session": 1, "backend": "wasapiExclusive", "xruns": 0, "peers": peers})
        .to_string()
        + "\n"
}

/// H1' 반례(zip E1): 600초 내내 `connected`·LAN·F 5ms(기대 재생 120000프레임)인데, 10초짜리 무수신 리셋 10번으로 produced는
/// 100000(100초 무음). 은닉 1400·복구 후 손실 1100 → 1.40%·1.10%라 예전엔 충족. 소리 없는 시간 100초를 은닉으로 본 상한이
/// 17.76%라 판정 불가(#246 H1''), 그 시간을 따로 보여 준다.
#[test]
fn silent_resets_make_conceal_unknown() {
    let mut text = String::new();
    let mut played = 0u64;
    for i in 0..=600u64 {
        let silent = i > 0 && (i - 1) % 50 >= 20 && (i - 1) % 50 < 30 && i <= 500;
        if i > 0 && !silent {
            played += 1;
        }
        let p = serde_json::json!({
            "peer": "id-e", "state": "connected", "path": "lan", "bufferMs": 10.0, "jitterMs": 1.0, "targetMs": 10.0,
            "concealed": 1400 * played / 500, "produced": 200 * played, "rxDupDropped": 0,
            "lossShape": shape_json(5.0, 1100 * played / 500, 0),
        });
        text += &line(i, 1, "wasapiExclusive", vec![p]);
    }
    assert_eq!(played, 500);
    let r = report_of("e1.zip", &text);
    let s = &r.files[0].sessions[0];
    let c = s.peers[0].conceal.as_ref().unwrap();
    assert_eq!((c.produced, c.concealed), (Some(100_000), 1400));
    assert!((c.pct.unwrap() - 1.40).abs() < 1e-9 && (c.loss_pct.unwrap() - 1.10).abs() < 1e-9, "{c:?}");
    assert_eq!(c.playing_span_s, 600.0);
    assert!((c.silent_s.unwrap() - 100.0).abs() < 1e-9, "{c:?}");
    // 한 구간이라 끝 오차 0.5s만 빼고 99.5s(19900프레임)를 상한에 넣는다
    assert!((c.silent_hi_s.unwrap() - 99.5).abs() < 1e-9, "{c:?}");
    assert!((c.pct_hi.unwrap() - 21_300.0 * 100.0 / 119_900.0).abs() < 1e-9, "{c:?}");
    let g = goal_of(&s.goal, "2-1")[0];
    assert_eq!(g.verdict, Verdict::Unknown, "{g:?}");
    assert!(g.note.as_deref().unwrap().contains("은닉 하한 1.40% ≤ 1.5% < 상한 17.76%"), "{g:?}");
    assert!(g.measured.contains("은닉 1.40–17.76%"), "{g:?}");
    assert!(g.measured.contains("소리 없는 시간 100.0s(16.7%)"), "{g:?}");
    // 표에도 따로 보인다
    let md = markdown(&r);
    assert!(md.contains("소리 없는 시간") && md.contains("100.0s(16.7%)"), "{md}");

    // 상대 프레임 길이를 모르면(lossShape·remoteFrameMs 없음) 무음 시간을 확인할 수 없다 → 판정 불가
    let mut nf = String::new();
    for i in 0..=120u64 {
        let p = serde_json::json!({"peer": "id-e", "state": "connected", "path": "lan", "concealed": i, "produced": 200 * i, "rxDupDropped": 0});
        nf += &line(i, 1, "wasapiExclusive", vec![p]);
    }
    let r = report_of("nf.zip", &nf);
    assert!(r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap().silent_s.is_none());
    assert_eq!(goal_of(&r.files[0].sessions[0].goal, "2-1")[0].verdict, Verdict::Unknown);
}

/// 끊김 없는 정상 세션은 허용 오차 때문에 판정 불가로 떨어지지 않는다: 표본 시각이 0–80ms 흔들리고, 첫 연결 표본 뒤 300ms 동안
/// 지터 버퍼를 채우고, 장치 클록이 시스템 시계보다 0.05% 느리고, 장치 주기 10ms 단위로 재생해도(F 2.5ms) 충족.
#[test]
fn steady_session_is_not_flagged_silent() {
    let mut text = String::new();
    for i in 0..=600u64 {
        let t = i * 1000 + i * 37 % 81; // 표본 시각 0–80ms 흔들림
        let play_ms = (t.saturating_sub(300) as f64 * 0.9995) as u64 / 10 * 10;
        let produced = play_ms * 2 / 5; // ÷ 2.5ms
        let p = serde_json::json!({
            "peer": "id-s", "state": "connected", "path": "lan", "bufferMs": 6.0, "jitterMs": 1.0, "targetMs": 6.0,
            "concealed": produced * 12 / 1000, "produced": produced, "rxDupDropped": 0,
            "lossShape": shape_json(2.5, produced * 11 / 1000, 0),
        });
        text += &line_ms(t, vec![p]);
    }
    let r = report_of("steady.zip", &text);
    let s = &r.files[0].sessions[0];
    let c = s.peers[0].conceal.as_ref().unwrap();
    let silent = c.silent_s.unwrap();
    assert!(silent > 0.2 && silent < 1.0, "{c:?}");
    // 끝 오차(0.5s) 안팎이라 상한이 하한과 거의 같다
    assert!(c.pct_hi.unwrap() - c.pct.unwrap() < 0.05, "{c:?}");
    let g = goal_of(&s.goal, "2-1")[0];
    assert_eq!(g.verdict, Verdict::Met, "{g:?}");
}

/// L1'(zip E2): 61분 `connected`인데 재생하지 않음(bufferMs 0, targetMs 0) → 1-4 충족이 아니다.
#[test]
fn band_does_not_count_idle_buffer_as_inside() {
    let mut text = String::new();
    for i in 0..3660u64 {
        let p = serde_json::json!({"peer": "id-i", "state": "connected", "path": "lan", "bufferMs": 0.0, "targetMs": 0.0, "jitterMs": 0.0});
        text += &line(i, 1, "wasapiExclusive", vec![p]);
    }
    let r = report_of("e2.zip", &text);
    let s = &r.files[0].sessions[0];
    assert_eq!(s.peers[0].band.as_ref().unwrap().outside_pct, 100.0);
    assert_eq!(goal_of(&s.goal, "1-4")[0].verdict, Verdict::NotMet);
}

/// L2': 내보낼 때 아직 연결 중인 시도는 분모에 "미완"으로 든다. 미완이 모두 성공해도 98% 아래일 때만 미달, 결과에 따라 갈리면 판정
/// 불가. 세션이 끝난 기록(마지막 줄이 실행 아님)에는 미완이 없다.
#[test]
fn pending_attempts_stay_in_the_denominator() {
    let mk = |ok: usize, failed: usize, pending: usize, stopped: bool| {
        let mut conn: Vec<_> = (0..ok).map(|k| serde_json::json!({"t": T0 + k as u64, "peer": "id-x", "phase": "connect", "result": "lan", "ms": 100})).collect();
        conn.extend((0..failed).map(|k| serde_json::json!({"t": T0 + 500 + k as u64, "peer": "id-y", "phase": "connect", "result": "failed", "ms": 9000})));
        let mut text = serde_json::json!({"t": T0, "running": true, "network": true, "session": 1, "backend": "wasapiExclusive", "conn": conn}).to_string() + "\n";
        let peers: Vec<_> = (0..pending).map(|k| serde_json::json!({"peer": format!("id-p{k}"), "state": if k % 2 == 0 { "connecting" } else { "reconnecting" }})).collect();
        text += &line(1, 1, "wasapiExclusive", peers);
        if stopped {
            text += &(serde_json::json!({"t": T0 + 2000, "running": false, "session": 1}).to_string() + "\n");
        }
        report_of("p.zip", &text)
    };
    // 성공 97 + 미완 3: 미완이 모두 성공이면 100%, 모두 실패면 97% → 판정 불가(예전엔 97/97 = 100% 충족)
    let r = mk(97, 0, 3, false);
    assert_eq!((r.conn.pending, r.conn.attempts, r.conn.attempts_lower), (3, 100, 100));
    assert!((r.conn.success_pct.unwrap() - 97.0).abs() < 1e-9);
    let g = goal_of(&r.goal, "3-2")[0];
    assert_eq!(g.verdict, Verdict::Unknown, "{g:?}");
    assert!(g.measured.contains("미완 3") && g.note.as_deref().unwrap().contains("미완"), "{g:?}");
    assert!(markdown(&r).contains("미완 3회"));
    // 실패 5 + 미완 1: 미완이 성공이어도 95% → 미달
    assert_eq!(goal_of(&mk(94, 5, 1, false).goal, "3-2")[0].verdict, Verdict::NotMet);
    // 성공 99 + 미완 1(최악 99%) → 충족
    assert_eq!(goal_of(&mk(99, 0, 1, false).goal, "3-2")[0].verdict, Verdict::Met);
    // 세션이 끝난 기록: 연결 중으로 남은 피어는 엔진 정지가 aborted로 남긴다 — 미완으로 세지 않는다
    assert_eq!(mk(97, 0, 3, true).conn.pending, 0);
}

// ---- #246 3차 리뷰: H1''·L1''·L2'' ----

/// `total`초 내내 `connected`·LAN·F 5ms. 100초 뒤 `silent`초 동안 무수신(produced·은닉 그대로). 은닉·복구 후 손실은 재생
/// 프레임의 `conceal`/`loss` × 0.001%.
fn silent_session(total: u64, silent: u64, conceal: u64, loss: u64) -> Report {
    let mut text = String::new();
    let mut played = 0u64;
    for i in 0..=total {
        if i > 0 && !(i > 100 && i <= 100 + silent) {
            played += 1;
        }
        let produced = 200 * played;
        let p = serde_json::json!({
            "peer": "id-h", "state": "connected", "path": "lan", "bufferMs": 10.0, "jitterMs": 1.0, "targetMs": 10.0,
            "concealed": conceal * produced / 100_000, "produced": produced, "rxDupDropped": 0,
            "lossShape": shape_json(5.0, loss * produced / 100_000, 0),
        });
        text += &line(i, 1, "wasapiExclusive", vec![p]);
    }
    report_of("h.zip", &text)
}

fn verdict_21(r: &Report) -> &GoalRow {
    goal_of(&r.files[0].sessions[0].goal, "2-1")[0]
}

/// H1'' 재현(3차 리뷰 표): 허용치(2% + 1s) 아래의 무음이 통째로 빠져 충족이 나던 입력. 무음을 은닉으로 본 상한이 1.5%를 넘으면
/// 판정 불가다. 무음이 없으면 상한 = 하한이라 충족이 그대로다.
#[test]
fn silence_below_old_tolerance_is_not_met() {
    for (total, silent, conceal) in [(600, 13, 1400), (600, 13, 1480), (600, 13, 0), (3600, 73, 1400)] {
        let r = silent_session(total, silent, conceal, 1100);
        let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
        assert!((c.silent_s.unwrap() - silent as f64).abs() < 1e-9, "{c:?}");
        assert!(c.pct_hi.unwrap() > goal::CONCEAL_MAX_PCT, "{c:?}");
        let g = verdict_21(&r);
        assert_eq!(g.verdict, Verdict::Unknown, "{total}s 중 {silent}s, 은닉 {conceal}: {g:?}");
        if conceal > 0 {
            assert!(g.note.as_deref().unwrap().contains("< 상한") && g.note.as_deref().unwrap().contains(&format!("소리 없는 시간 {silent}.0s")), "{g:?}");
        }
    }
    // 600s 중 13s 무음, 은닉 1.40%: 상한 = (1643 + 2500) / (117400 + 2500)
    let r = silent_session(600, 13, 1400, 1100);
    let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
    assert!((c.pct_hi.unwrap() - 4143.0 * 100.0 / 119_900.0).abs() < 1e-9, "{c:?}");
    assert!(markdown(&r).contains("1.40–3.46%"), "{}", markdown(&r));

    // 무음 0 → 상한 = 하한, 충족 유지
    let r = silent_session(600, 0, 1400, 1100);
    let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
    assert_eq!((c.silent_s, c.silent_hi_s, c.pct_hi), (Some(0.0), Some(0.0), c.pct));
    assert_eq!(verdict_21(&r).verdict, Verdict::Met, "{:?}", verdict_21(&r));
}

/// L1'': 은닉 하한만으로 미달이고 무음을 손실로 넣어도 손실 1% 이하 회선이면 미달(무음이 확정 미달을 판정 불가로 덮지 않는다).
/// 무음이 길어 손실 상한이 1%를 넘으면(무음 동안 회선이 끊겼을 수 있음) 손실 1% 회선인지 몰라 판정 불가.
#[test]
fn silence_does_not_hide_a_clear_miss() {
    let r = silent_session(600, 2, 2000, 300);
    let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
    assert!(c.loss_pct_hi.unwrap() < 1.0, "{c:?}");
    assert_eq!(verdict_21(&r).verdict, Verdict::NotMet, "{:?}", verdict_21(&r));

    let r = silent_session(600, 100, 2000, 500);
    let g = verdict_21(&r);
    assert_eq!(g.verdict, Verdict::Unknown, "{g:?}");
    assert!(g.note.as_deref().unwrap().contains("조건 1%에 걸침"), "{g:?}");
}

/// L2'': 장치 클록이 빠른 구간의 음수(재생 > 기대)가 다른 구간의 진짜 무음을 상쇄하지 않는다 — 구간마다 0 아래를 자른다.
#[test]
fn fast_clock_run_does_not_cancel_silence_elsewhere() {
    let mut text = String::new();
    let mut produced = 0u64;
    for i in 0..=500u64 {
        let state = if i == 201 { "reconnecting" } else { "connected" };
        if i > 0 && i <= 200 {
            produced += 201; // 구간 A: 장치가 0.5% 빠름(기대 200s, 재생 201s)
        } else if i > 202 && !(300..310).contains(&i) {
            produced += 200; // 구간 B: 10s 무음
        }
        let p = serde_json::json!({
            "peer": "id-l", "state": state, "path": "lan", "bufferMs": 10.0, "jitterMs": 1.0, "targetMs": 10.0,
            "concealed": 0, "produced": produced, "rxDupDropped": 0, "lossShape": shape_json(5.0, 0, 0),
        });
        text += &line(i, 1, "wasapiExclusive", vec![p]);
    }
    let r = report_of("l2.zip", &text);
    let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
    assert!((c.silent_s.unwrap() - 10.0).abs() < 1e-9, "{c:?}");
    // 끝 오차는 첫 구간(A)에서만 뺀다 — 재연결 뒤 구간 B의 무음은 전부 상한에 든다(#246 H1''')
    assert!((c.silent_hi_s.unwrap() - 10.0).abs() < 1e-9, "{c:?}");
    assert_eq!(c.runs, 2);
}

// ---- #246 4차 리뷰: H1''' ----

/// `total`초, `period`초마다 `reconnecting` 표본 하나(`i % period == 0`), 구간마다 첫 쌍에서 `silent_ms` 무음(1초 쌍에 재생
/// 1000 − silent_ms ms). F 5ms, 은닉 1.40%·복구 후 손실 1.10%(재생 프레임 기준), LAN, 사본 0.
fn reconnecting_session(total: u64, period: u64, silent_ms: u64) -> Report {
    let mut text = String::new();
    let mut produced = 0u64;
    for i in 0..=total {
        let connected = i % period != 0;
        if connected && i % period == 2 {
            produced += (1000 - silent_ms) / 5;
        } else if connected && i % period > 2 {
            produced += 200;
        }
        let p = serde_json::json!({
            "peer": "id-r", "state": if connected { "connected" } else { "reconnecting" }, "path": "lan",
            "bufferMs": 10.0, "jitterMs": 1.0, "targetMs": 10.0,
            "concealed": 1400 * produced / 100_000, "produced": produced, "rxDupDropped": 0,
            "lossShape": shape_json(5.0, 1100 * produced / 100_000, 0),
        });
        text += &line(i, 1, "wasapiExclusive", vec![p]);
    }
    report_of("r.zip", &text)
}

/// H1''' 재현(4차 리뷰 표): 끝 오차 0.5s를 구간마다 빼면 재연결이 잦을 때 무음이 "구간 수 × 0.5s"까지 상한에서 빠져 충족이 났다.
/// 빼는 총량은 구간 수와 상관없이 `SILENT_EDGE_S` 이하여야 한다.
#[test]
fn frequent_reconnects_do_not_erase_silence() {
    // 600s, 3s마다 재연결(구간 200개), 구간마다 0.5s 무음 → 기대 재생 200s 중 100s 무음
    let r = reconnecting_session(600, 3, 500);
    let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
    assert_eq!(c.runs, 200, "{c:?}");
    assert!((c.playing_span_s - 200.0).abs() < 1e-9 && (c.silent_s.unwrap() - 100.0).abs() < 1e-9, "{c:?}");
    assert!((c.silent_s.unwrap() - c.silent_hi_s.unwrap() - goal::SILENT_EDGE_S).abs() < 1e-9, "{c:?}");
    let g = verdict_21(&r);
    assert_eq!(g.verdict, Verdict::Unknown, "{g:?}");
    let note = g.note.as_deref().unwrap();
    assert!(note.contains("< 상한") && note.contains("연결 구간 200개(재연결·재입장 199회)"), "{g:?}");

    // 600s, 12s마다 재연결(구간 50개), 구간마다 0.5s 무음 → 25s(5%) 무음
    let r = reconnecting_session(600, 12, 500);
    let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
    assert_eq!(c.runs, 50, "{c:?}");
    assert!((c.silent_s.unwrap() - 25.0).abs() < 1e-9 && (c.silent_hi_s.unwrap() - 24.5).abs() < 1e-9, "{c:?}");
    assert_ne!(verdict_21(&r).verdict, Verdict::Met, "{:?}", verdict_21(&r));

    // 빼는 총량 ≤ 고정 상수: 구간 수를 늘려도 (무음 − 상한에 넣은 무음)은 SILENT_EDGE_S를 넘지 않는다
    for period in [3, 5, 12, 60] {
        let r = reconnecting_session(600, period, 500);
        let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
        assert!(c.silent_s.unwrap() - c.silent_hi_s.unwrap() <= goal::SILENT_EDGE_S + 1e-9, "{period}: {c:?}");
    }
}

/// 정상 세션: 3600s에 재연결 1회(재연결 뒤 리버퍼 0.5s 무음, 또는 무음 없음)면 은닉 1.40%가 충족을 유지한다.
#[test]
fn one_reconnect_session_stays_met() {
    for silent_ms in [0, 500] {
        let r = reconnecting_session(3600, 1800, silent_ms);
        let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
        assert_eq!(c.runs, 2, "{c:?}");
        assert!(c.pct_hi.unwrap() <= goal::CONCEAL_MAX_PCT, "{c:?}");
        let g = verdict_21(&r);
        assert_eq!(g.verdict, Verdict::Met, "{silent_ms}: {g:?}");
        assert!(g.note.as_deref().unwrap().contains("연결 구간 2개(재연결·재입장 1회)"), "{g:?}");
    }
    // 재연결 없는 세션은 구간 수를 비고에 적지 않는다
    let g = verdict_21(&silent_session(600, 0, 1400, 1100)).clone();
    assert_eq!(g.note.as_deref(), Some("수치만 — 청감은 [사람]"), "{g:?}");
}

/// L2: 은닉이 문턱에 걸치고 손실도 조건 아래면 비고에 손실 쪽도 적는다.
#[test]
fn straddling_note_mentions_low_loss() {
    let r = silent_session(600, 13, 1400, 500);
    let g = verdict_21(&r);
    assert_eq!(g.verdict, Verdict::Unknown, "{g:?}");
    let note = g.note.as_deref().unwrap();
    assert!(note.contains("< 상한") && note.contains("도 조건 1%"), "{g:?}");
}

/// #245: threadPolicy는 값이 바뀐 줄에만 있다 — 세션 첫 줄에만 있어도 요약에 나오고, 없는 세션은 "없음".
#[test]
fn thread_policy_from_changed_row_only() {
    let pol = serde_json::json!({"worker": {"highQos": "ok", "pCores": "off"}, "netRecv": null});
    let mut text = String::new();
    for i in 0..=5u64 {
        let mut v: serde_json::Value = serde_json::from_str(&line(i, 1, "wasapiExclusive", vec![])).unwrap();
        if i == 0 {
            v["threadPolicy"] = pol.clone();
        }
        text += &(v.to_string() + "\n");
    }
    for i in 10..=12u64 {
        text += &line(i, 2, "wasapiExclusive", vec![]);
    }
    let r = report_of("tp.zip", &text);
    let ss = &r.files[0].sessions;
    assert_eq!(ss[0].thread_policy.as_ref(), Some(&pol));
    assert!(ss[1].thread_policy.is_none());
    let md = markdown(&r);
    assert!(md.contains("| threadPolicy | {"), "{md}");
    assert!(md.contains("| threadPolicy | 없음 |"), "{md}");
}

// ---- 진단 값 노출(format 3): 리버퍼 실측·입장 후 첫 소리·NAT 콘형 쌍 ----

fn report_v3(name: &str, text: &str) -> Report {
    report(&[read_zip_bytes(name, zip_of(&[("meta.json", r#"{"format":3}"#), ("timeline.jsonl", text)])).unwrap()])
}

/// 600초 `connected`·F 5ms, 100초 뒤 `gap`초 동안 produced가 멈춘다(무수신). 엔진 리버퍼 실측은 `rebuf_s`초(format 3 — 0이면 키 없음).
/// 은닉 1.40%·복구 후 손실 1.10%.
fn rebuffer_session(gap: u64, rebuf_s: f64) -> String {
    let mut text = String::new();
    let mut played = 0u64;
    for i in 0..=600u64 {
        if i > 0 && !(i > 100 && i <= 100 + gap) {
            played += 1;
        }
        let produced = 200 * played;
        let mut p = serde_json::json!({
            "peer": "id-r", "state": "connected", "path": "lan", "bufferMs": 10.0, "jitterMs": 1.0, "targetMs": 10.0,
            "concealed": 1400 * produced / 100_000, "produced": produced, "rxDupDropped": 0,
            "lossShape": shape_json(5.0, 1100 * produced / 100_000, 0),
        });
        if i > 100 && rebuf_s > 0.0 {
            p["rebuffers"] = serde_json::json!(1);
            p["rebufferMs"] = serde_json::json!((((i - 100) as f64).min(rebuf_s)) * 1000.0);
        }
        text += &line(i, 1, "wasapiExclusive", vec![p]);
    }
    text
}

/// 리버퍼 카운터가 있는 zip(format 3)도 소리 없는 시간은 구간마다 실측과 기대치 추정 중 **큰 쪽**이다(#250 H2): 카운터가 0인데
/// produced가 13초 멈췄다면(워커·출력 스트림 정지 — 카운터가 못 보는 실제 무음) 추정 13초(− 첫 구간 끝 오차 0.5초)가 상한에 들어가
/// 판정 불가. 카운터가 13초를 세면 끝 오차 없이 전부. 같은 입력이라도 format 3 이전이면(카운터 없음) 추정만 쓴다.
#[test]
fn rebuffer_counter_replaces_silence_estimate() {
    // 리뷰 재현 ②: 추정으로는 13초 무음, 엔진 리버퍼는 0(키 없음) → 예전에는 충족이었다
    let r = report_v3("c0.zip", &rebuffer_session(13, 0.0));
    let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
    assert!(c.silent_measured && c.silent_counter_s == Some(0.0) && c.rebuffers == Some(0), "{c:?}");
    assert!((c.silent_s.unwrap() - 13.0).abs() < 1e-9 && (c.silent_hi_s.unwrap() - 12.5).abs() < 1e-9, "큰 쪽(추정): {c:?}");
    assert!((c.silent_est_s.unwrap() - 13.0).abs() < 1e-9, "{c:?}");
    assert!(c.pct_hi.unwrap() > goal::CONCEAL_MAX_PCT, "{c:?}");
    assert_eq!(verdict_21(&r).verdict, Verdict::Unknown, "{:?}", verdict_21(&r));
    assert!(markdown(&r).contains("13.0s(2.2%)(리버퍼 실측 0.0s · 재버퍼 0회 · 기대치 추정 13.0s — 구간마다 큰 쪽)"), "{}", markdown(&r));

    // 엔진이 13초를 셌다 → 상한 = (1643 + 2600) / (117400 + 2600) — 끝 오차(0.5s)를 빼지 않는다
    let r = report_v3("c13.zip", &rebuffer_session(13, 13.0));
    let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
    assert!(c.silent_measured && (c.silent_s.unwrap() - 13.0).abs() < 1e-9 && c.silent_hi_s == c.silent_s, "{c:?}");
    assert_eq!(c.rebuffers, Some(1));
    assert!((c.pct_hi.unwrap() - 4243.0 * 100.0 / 120_000.0).abs() < 1e-9, "{c:?}");
    assert_eq!(verdict_21(&r).verdict, Verdict::Unknown);

    // 1.5% 경계: 무음 실측 1.0s → 상한 (1643 + 200) / (117400 + 200) = 1.567% > 1.5% → 충족이 아니다
    let r = report_v3("c1.zip", &rebuffer_session(1, 1.0));
    let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
    assert!(c.pct_hi.unwrap() > goal::CONCEAL_MAX_PCT, "{c:?}");
    assert_eq!(verdict_21(&r).verdict, Verdict::Unknown);

    // 같은 타임라인을 format 표시 없이(옛 zip) 주면 카운터가 없다고 보고 추정(13s − 끝 오차 0.5s)을 쓴다
    let r = report_of("old.zip", &rebuffer_session(13, 0.0));
    let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
    assert!(!c.silent_measured && c.rebuffers.is_none() && (c.silent_s.unwrap() - 13.0).abs() < 1e-9, "{c:?}");
    assert_eq!(verdict_21(&r).verdict, Verdict::Unknown);

    // 무음이 없는 정상 세션은 실측이 있어도 충족 그대로(상한 = 하한)
    let r = report_v3("ok.zip", &rebuffer_session(0, 0.0));
    let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
    assert_eq!((c.silent_s, c.silent_hi_s, c.pct_hi), (Some(0.0), Some(0.0), c.pct), "{c:?}");
    assert_eq!(verdict_21(&r).verdict, Verdict::Met, "{:?}", verdict_21(&r));
}

/// #250 H2 재현 ①(처음 채우기): format 3, 600초 `connected`, 처음 `fill`초 produced 0(연결됐지만 소리 미도착 — 리버퍼 카운터는
/// 처음 채우기를 세지 않는다) 뒤 재생, 은닉 1.40%·손실 1.10%, 리버퍼 키 없음. 예전에는 실측 0만 써서 충족이었다 — 추정(20s − 끝 오차)이
/// 상한에 들어가 판정 불가여야 한다. 카운터가 추정보다 크면(장치 클록이 빨라 추정이 무음을 가림) 카운터를 쓴다.
#[test]
fn first_fill_silence_is_not_hidden_by_counter() {
    let session = |fill: u64, rebuf_ms: Option<f64>| {
        let mut text = String::new();
        let mut played = 0u64;
        for i in 0..=600u64 {
            if i > fill {
                played += 1;
            }
            let produced = 200 * played;
            let mut p = serde_json::json!({
                "peer": "id-f", "state": "connected", "path": "lan", "bufferMs": 10.0, "jitterMs": 1.0, "targetMs": 10.0,
                "concealed": 1400 * produced / 100_000, "produced": produced, "rxDupDropped": 0,
                "lossShape": shape_json(5.0, 1100 * produced / 100_000, 0),
            });
            if let Some(ms) = rebuf_ms.filter(|_| i >= 300) {
                p["rebuffers"] = serde_json::json!(1);
                p["rebufferMs"] = serde_json::json!(ms);
            }
            text += &line(i, 1, "wasapiExclusive", vec![p]);
        }
        report_v3("fill.zip", &text)
    };
    let r = session(20, None);
    let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
    assert!(c.silent_measured && c.silent_counter_s == Some(0.0), "{c:?}");
    assert!((c.silent_s.unwrap() - 20.0).abs() < 1e-9 && (c.silent_hi_s.unwrap() - 19.5).abs() < 1e-9, "{c:?}");
    assert!(c.pct_hi.unwrap() > goal::CONCEAL_MAX_PCT, "{c:?}");
    assert_eq!(verdict_21(&r).verdict, Verdict::Unknown, "{:?}", verdict_21(&r));

    // 처음 채우기 없음 + 카운터가 3초를 셌는데 produced는 멈추지 않음(장치 클록이 빨라 추정이 0) → 카운터 3초가 상한에 든다
    let r = session(0, Some(3000.0));
    let c = r.files[0].sessions[0].peers[0].conceal.as_ref().unwrap();
    assert!(c.silent_est_s == Some(0.0) && (c.silent_hi_s.unwrap() - 3.0).abs() < 1e-9, "{c:?}");
    assert!(c.pct_hi.unwrap() > goal::CONCEAL_MAX_PCT, "{c:?}");
    assert_eq!(verdict_21(&r).verdict, Verdict::Unknown, "{:?}", verdict_21(&r));
}

/// 입장 후 첫 소리(3-3): `entryLeadMs + firstAudioMs`. 모든 항목에 있고 3초 이내면 충족, 하나라도 넘으면 미달, 입장 값이 없는 항목이
/// 섞이면 판정 불가. 소리 없이 머문 시간에도 입장 값을 더한다.
#[test]
fn first_audio_from_entry() {
    let peer = |name: &str, lead: Option<f64>, fa: Option<f64>| {
        let mut p = serde_json::json!({"peer": name, "state": "connected", "path": "lan", "connectMs": 100.0, "firstAudioMs": fa});
        if let Some(l) = lead {
            p["entryLeadMs"] = serde_json::json!(l);
        }
        p
    };
    let run = |peers: &dyn Fn(u64) -> Vec<serde_json::Value>, n: u64| {
        let mut t = String::new();
        for i in 0..n {
            t += &line(i, 1, "wasapiExclusive", peers(i));
        }
        report_v3("e.zip", &t)
    };
    let r = run(&|_| vec![peer("id-a", Some(900.0), Some(600.0)), peer("id-b", Some(0.0), Some(400.0))], 30);
    assert_eq!(r.conn.entry_first_audio_ms, vec![400.0, 1500.0], "정렬해 둔다");
    let g = goal_of(&r.goal, "3-3")[0];
    assert_eq!(g.verdict, Verdict::Met, "{g:?}");
    assert!(g.measured.contains("입장 후 2개 · 중앙 950ms · 최대 1500ms"), "{g:?}");
    assert!(markdown(&r).contains("| 100ms / 600ms / 1500ms |"), "{}", markdown(&r));

    // 입장부터 3초 넘음(피어 추가 후로는 0.6초)
    let r = run(&|_| vec![peer("id-a", Some(2500.0), Some(600.0))], 30);
    assert_eq!(goal_of(&r.goal, "3-3")[0].verdict, Verdict::NotMet);
    // format 3에서 입장 값 없는 항목 = 뒤에 들어온 연주자(기준이 피어 추가) → 참고값으로 빼고, 입장 값 있는 항목으로 충족(#250 M1)
    let r = run(&|_| vec![peer("id-a", Some(900.0), Some(600.0)), peer("id-b", None, Some(400.0))], 30);
    let g = goal_of(&r.goal, "3-3")[0];
    assert_eq!((g.verdict, r.conn.late_entries, r.conn.no_lead_entries), (Verdict::Met, 1, 0), "{g:?}");
    assert!(g.note.as_deref().unwrap().contains("뒤에 온 연주자 항목 1개는 피어 추가 기준이라 참고값"), "{g:?}");
    // 뒤에 온 연주자 항목만(내가 혼자 시작해 상대가 모두 뒤에 옴): 입장 구간을 담은 항목이 없다 → 판정 불가(예전: entryLeadMs 0이라 충족)
    let r = run(&|_| vec![peer("id-b", None, Some(400.0)), peer("id-c", None, Some(300.0))], 30);
    let g = goal_of(&r.goal, "3-3")[0];
    assert_eq!((g.verdict, r.conn.late_entries), (Verdict::Unknown, 2), "{g:?}");
    assert!(g.note.as_deref().unwrap().contains("입장 값이 있는 항목 없음"), "{g:?}");
    // 뒤에 온 연주자라도 피어 추가 후만으로 3초를 넘으면 미달
    let r = run(&|_| vec![peer("id-a", Some(900.0), Some(600.0)), peer("id-b", None, Some(3200.0))], 30);
    assert_eq!(goal_of(&r.goal, "3-3")[0].verdict, Verdict::NotMet);
    // 옛 형식(format 표시 없음)에서 입장 값이 없는 항목이 섞이면 판정 불가
    let mut t = String::new();
    for i in 0..30 {
        t += &line(i, 1, "wasapiExclusive", vec![peer("id-a", Some(900.0), Some(600.0)), peer("id-b", None, Some(400.0))]);
    }
    let r = report_of("old.zip", &t);
    let g = goal_of(&r.goal, "3-3")[0];
    assert_eq!((g.verdict, r.conn.no_lead_entries, r.conn.late_entries), (Verdict::Unknown, 1, 0), "{g:?}");
    // 2초 머물고 소리 없음: 입장 값 1.5초를 더하면 3초 넘게 소리가 없었다 → 미달
    let r = run(&|i| if i < 2 { vec![peer("id-c", Some(1500.0), None)] } else { vec![] }, 10);
    assert_eq!((r.conn.no_audio_entries, goal_of(&r.goal, "3-3")[0].verdict), (1, Verdict::NotMet));
    // 입장 값이 없으면 같은 2초는 가를 수 없다(짧게 머묾)
    let r = run(&|i| if i < 2 { vec![peer("id-c", None, None)] } else { vec![] }, 10);
    assert_eq!((r.conn.no_audio_entries, r.conn.no_audio_short), (0, 1));
}

/// 한 사람 zip(format 3): 내 가명 `me`(None이면 `selfPeer` 없음 — 이 PR 이전 엔진), `nat` 매핑, 본 피어 `peers`, 연결 기록
/// `conns`(피어, 결과 — 1초 간격 시각), 줄 수 `lines`(같은 세션을 다른 때 내보낸 zip은 줄 수만 다르다). 시각은 모두 T0부터 = 한 합주.
fn pzip(name: &str, me: Option<&str>, nat: Option<&str>, peers: &[&str], conns: &[(&str, &str)], lines: u64) -> Diag {
    let mut text = String::new();
    for i in 0..lines {
        let ps: Vec<_> = peers.iter().map(|p| serde_json::json!({"peer": p, "state": "connected", "path": "public"})).collect();
        let mut v = serde_json::json!({"t": T0 + i * 1000, "running": true, "network": true, "session": 1, "backend": "wasapiExclusive", "peers": ps});
        if i == 0 {
            if let Some(m) = nat {
                v["nat"] = serde_json::json!({"mapping": m, "responses": 2});
            }
            if let Some(me) = me {
                v["selfPeer"] = serde_json::json!(me);
            }
        }
        let cs: Vec<_> = conns
            .iter()
            .enumerate()
            .filter(|(k, _)| *k as u64 == i)
            .map(|(k, (p, r))| serde_json::json!({"t": T0 + k as u64 * 1000, "peer": p, "phase": if k == 0 { "connect" } else { "reconnect" }, "result": r, "ms": 120}))
            .collect();
        if !cs.is_empty() {
            v["conn"] = serde_json::Value::Array(cs);
        }
        text += &(v.to_string() + "\n");
    }
    read_zip_bytes(name, zip_of(&[("meta.json", r#"{"format":3}"#), ("timeline.jsonl", &text)])).unwrap()
}

/// A·B 두 사람이 서로에게 `n`번 연결한 기록(결과 `ra`·`rb`).
fn pair(nat_a: &str, nat_b: &str, ra: &str, rb: &str, n: usize) -> Vec<Diag> {
    vec![
        pzip("a.zip", Some("id-aaaa"), Some(nat_a), &["id-bbbb"], &vec![("id-bbbb", ra); n], 20),
        pzip("b.zip", Some("id-bbbb"), Some(nat_b), &["id-aaaa"], &vec![("id-aaaa", rb); n], 20),
    ]
}

fn g31(zips: Vec<Diag>) -> (GoalRow, Report) {
    let r = report(&zips);
    (goal_of(&r.goal, "3-1")[0].clone(), r)
}

/// 3-1: 서로를 피어로 본 두 사람(`selfPeer`)의 zip이 모두 있고 둘 다 콘형(매핑 독립)·NAT 없음이면 그 쌍의 시도는 콘형 쌍 시도다 —
/// 실제 시도 하한(양쪽 중 많은 쪽)이 3회 이상이고 모두 직접이면 충족, 릴레이·실패가 있으면 미달. 한쪽만 있거나, 한쪽이 대칭형·모름
/// 이거나, NAT 추정이 없는 옛 zip이거나, 시도가 적으면 판정 불가.
#[test]
fn direct_rate_judged_on_cone_pairs() {
    let (g, r) = g31(pair("independent", "open", "public", "public", 3));
    assert_eq!(g.verdict, Verdict::Met, "{g:?}");
    assert_eq!((r.conn.endpoints, r.conn.pairs, r.conn.cone_pairs, r.conn.cone_attempts, r.conn.cone_direct), (2, 1, 1, 3, 6));
    assert!(g.note.as_deref().unwrap().contains("콘형 쌍 1개 · 쌍들 합 실제 시도 하한 3회 기준"), "{g:?}");
    assert!(markdown(&r).contains("independent — 매핑 독립(콘형), STUN 응답 2"), "{}", markdown(&r));

    // #250 M2: 연결 한 번(양쪽에 1건씩 = 기록 2)은 "100%"의 근거가 아니다
    let (g, r) = g31(pair("independent", "independent", "lan", "lan", 1));
    assert_eq!((g.verdict, r.conn.cone_attempts), (Verdict::Unknown, 1), "{g:?}");
    assert!(g.note.as_deref().unwrap().contains("쌍들 합 시도 3회 이상"), "{g:?}");

    let (g, _) = g31(pair("independent", "independent", "relay", "relay", 1));
    assert_eq!(g.verdict, Verdict::NotMet, "{g:?}");
    // 한쪽이 대칭형 → 짝은 맞지만 콘형 쌍이 아니다
    let (g, r) = g31(pair("independent", "dependent", "relay", "relay", 3));
    assert_eq!((g.verdict, r.conn.pairs, r.conn.cone_pairs), (Verdict::Unknown, 1, 0), "{g:?}");
    // 한쪽 zip만 → 상대 NAT을 모른다
    let (g, _) = g31(vec![pzip("a.zip", Some("id-aaaa"), Some("independent"), &["id-bbbb"], &[("id-bbbb", "lan"); 3], 20)]);
    assert_eq!(g.verdict, Verdict::Unknown, "{g:?}");
    assert!(g.note.as_deref().unwrap().contains("한 사람의 zip만"), "{g:?}");
    // 중단(결과 모름)이 섞이면 판정 불가
    let mut zips = pair("independent", "independent", "lan", "lan", 3);
    zips[1] = pzip("b.zip", Some("id-bbbb"), Some("independent"), &["id-aaaa"], &[("id-aaaa", "lan"), ("id-aaaa", "lan"), ("id-aaaa", "aborted")], 20);
    assert_eq!(g31(zips).0.verdict, Verdict::Unknown);
    // 옛 zip(nat 없음)
    let (g, _) = g31(vec![
        pzip("a.zip", None, None, &["id-bbbb"], &[("id-bbbb", "lan"); 3], 20),
        pzip("b.zip", None, None, &["id-aaaa"], &[("id-aaaa", "lan"); 3], 20),
    ]);
    assert_eq!(g.verdict, Verdict::Unknown, "{g:?}");
    assert!(g.note.as_deref().unwrap().contains("format 3 이전"), "{g:?}");
    // NAT은 있는데 selfPeer가 없는 zip(이 PR 이전 엔진) → 짝을 맞출 수 없다
    let (g, _) = g31(vec![
        pzip("a.zip", None, Some("independent"), &["id-bbbb"], &[("id-bbbb", "lan"); 3], 20),
        pzip("b.zip", None, Some("independent"), &["id-aaaa"], &[("id-aaaa", "lan"); 3], 20),
    ]);
    assert_eq!(g.verdict, Verdict::Unknown, "{g:?}");
    assert!(g.note.as_deref().unwrap().contains("selfPeer"), "{g:?}");
    // 같은 시간 다른 방(서로를 피어로 보지 않음) → 짝이 아니다
    let (g, r) = g31(vec![
        pzip("a.zip", Some("id-aaaa"), Some("independent"), &["id-cccc"], &[("id-cccc", "lan"); 3], 20),
        pzip("b.zip", Some("id-bbbb"), Some("independent"), &["id-dddd"], &[("id-dddd", "lan"); 3], 20),
    ]);
    assert_eq!((g.verdict, r.conn.endpoints, r.conn.pairs), (Verdict::Unknown, 2, 0), "{g:?}");
}

/// #250 H1 재현: 같은 PC가 같은 세션을 두 번(20줄·25줄) 내보낸 zip 둘 — 예전에는 "zip 수 = 피어 수 + 1"로 콘형 무리가 되어 한 번의
/// 연결이 두 번 세어져 충족이었다. 같은 `selfPeer`라 한 사람이고, 연결 기록은 한 번만 센다.
#[test]
fn same_pc_exported_twice_is_one_person() {
    let a20 = pzip("a1.zip", Some("id-aaaa"), Some("independent"), &["id-bbbb"], &[("id-bbbb", "public")], 20);
    let a25 = pzip("a2.zip", Some("id-aaaa"), Some("independent"), &["id-bbbb"], &[("id-bbbb", "public")], 25);
    let (g, r) = g31(vec![a20, a25]);
    assert_eq!(r.files[1].duplicate_of, None, "글자 그대로 같은 zip은 아니다");
    assert_eq!((g.verdict, r.conn.endpoints, r.conn.pairs, r.conn.cone_pairs), (Verdict::Unknown, 1, 0, 0), "{g:?}");
    assert_eq!((r.conn.attempts, r.conn.attempts_lower, r.conn.sessions), (1, 1, 1), "한 연결은 한 번");

    // 3회 연결 기록을 두 번 내보내도 "6회"가 되지 않는다(3-1 문턱 3회를 중복으로 넘기지 않는다)
    let three = [("id-bbbb", "public"); 3];
    let (g, r) = g31(vec![
        pzip("a1.zip", Some("id-aaaa"), Some("independent"), &["id-bbbb"], &three, 20),
        pzip("a2.zip", Some("id-aaaa"), Some("independent"), &["id-bbbb"], &three, 25),
    ]);
    assert_eq!((g.verdict, r.conn.attempts), (Verdict::Unknown, 3), "{g:?}");

    // A가 두 번 + B가 한 번 → 쌍 하나, 시도 하한은 부풀지 않는다(1회 → 판정 불가)
    let (g, r) = g31(vec![
        pzip("a1.zip", Some("id-aaaa"), Some("independent"), &["id-bbbb"], &[("id-bbbb", "public")], 20),
        pzip("a2.zip", Some("id-aaaa"), Some("independent"), &["id-bbbb"], &[("id-bbbb", "public")], 25),
        pzip("b.zip", Some("id-bbbb"), Some("independent"), &["id-aaaa"], &[("id-aaaa", "public")], 20),
    ]);
    assert_eq!((g.verdict, r.conn.pairs, r.conn.cone_attempts, r.conn.cone_direct), (Verdict::Unknown, 1, 1, 2), "{g:?}");
}

/// 같은 세션을 연결 중일 때 한 번, 연결된 뒤 한 번 내보내면: 앞 zip의 미완(결과 없음)은 뒤 zip(더 늦게 끝남)의 결과로 바뀐다 —
/// 미완이 남아 분모를 부풀리거나 3-1을 막지 않는다.
#[test]
fn later_export_supersedes_pending() {
    let mut early = String::new();
    let mut late = String::new();
    for i in 0..30u64 {
        let state = if i < 10 { "connecting" } else { "connected" };
        let mut v = serde_json::json!({"t": T0 + i * 1000, "running": true, "network": true, "session": 1, "backend": "wasapiExclusive",
            "peers": [{"peer": "id-bbbb", "state": state}]});
        if i == 0 {
            v["selfPeer"] = serde_json::json!("id-aaaa");
            v["nat"] = serde_json::json!({"mapping": "independent", "responses": 2});
        }
        if i == 10 {
            v["conn"] = serde_json::json!([{"t": T0 + 10_000, "peer": "id-bbbb", "phase": "connect", "result": "public", "ms": 9000}]);
        }
        if i < 5 {
            early += &(v.to_string() + "\n");
        }
        late += &(v.to_string() + "\n");
    }
    let zip = |name: &str, text: &str| read_zip_bytes(name, zip_of(&[("meta.json", r#"{"format":3}"#), ("timeline.jsonl", text)])).unwrap();
    let r = report(&[zip("early.zip", &early), zip("late.zip", &late)]);
    assert_eq!((r.conn.pending, r.conn.attempts, r.conn.success), (0, 1, 1), "{:?}", r.conn);
    // 앞 zip만 주면 미완 1
    let r = report(&[zip("early.zip", &early)]);
    assert_eq!((r.conn.pending, r.conn.attempts), (1, 1));
}

/// 쌍마다 따로 본다: A가 zip이 없는 C에게 릴레이로 붙은 시도는 A–B 콘형 쌍에 들지 않는다(C의 NAT을 모른다). A–B가 모두 직접이면 충족.
#[test]
fn cone_pair_ignores_peers_without_zip() {
    let a = pzip(
        "a.zip",
        Some("id-aaaa"),
        Some("independent"),
        &["id-bbbb", "id-cccc"],
        &[("id-bbbb", "public"), ("id-bbbb", "public"), ("id-bbbb", "public"), ("id-cccc", "relay")],
        20,
    );
    let b = pzip("b.zip", Some("id-bbbb"), Some("independent"), &["id-aaaa", "id-cccc"], &[("id-aaaa", "public"); 3], 20);
    let (g, r) = g31(vec![a, b]);
    assert_eq!((g.verdict, r.conn.cone_pairs, r.conn.cone_attempts, r.conn.cone_nondirect), (Verdict::Met, 1, 3, 0), "{g:?}");
    assert_eq!(r.conn.relay, 1, "전체 집계에는 남는다");
}

/// 믹스 탭(`mixTap`)은 값이 바뀐 줄에만 있다 — 누적 값이라 세션의 마지막 값을 쓰고, 버린 프레임은 장치 레이트로 초로 바꾼다.
/// 구독한 적 없는 세션(키 없음)은 "없음"이다.
#[test]
fn mix_tap_uses_last_changed_row_and_reports_lost_seconds() {
    let mut text = String::new();
    for i in 0..10u64 {
        let session = if i < 6 { 1 } else { 2 };
        let mut v: serde_json::Value = serde_json::from_str(&line(i, session, "wasapiExclusive", vec![])).unwrap();
        v["sampleRate"] = serde_json::json!(48_000);
        if i == 1 {
            v["mixTap"] = serde_json::json!({"subscribed": true, "droppedFrames": 0, "overflows": 0, "sendMaxMs": 0.4, "slowSends": 0});
        }
        if i == 4 {
            v["mixTap"] = serde_json::json!({"subscribed": true, "droppedFrames": 24_000, "overflows": 1, "sendMaxMs": 2512.5, "slowSends": 1});
        }
        text += &(v.to_string() + "\n");
    }
    let r = report_v3("tap.zip", &text);
    let ss = &r.files[0].sessions;
    assert_eq!(ss[0].mix_tap, Some(MixTapReport { dropped_frames: 24_000, dropped_s: Some(0.5), overflows: 1, send_max_ms: 2512.5, slow_sends: 1 }));
    assert_eq!(ss[1].mix_tap, None);
    let md = markdown(&r);
    assert!(md.contains("| 믹스 탭(관람 방송) 버린 소리 · 넘침 · 가장 긴 보내기 · 100 ms 넘긴 보내기 | 0.50초(24000프레임) · 1회 · 2512.5 ms · 1회 |"), "{md}");
    assert!(md.contains("| 믹스 탭(관람 방송) 버린 소리 · 넘침 · 가장 긴 보내기 · 100 ms 넘긴 보내기 | 없음(관람 방송을 구독하지 않았거나 옛 엔진) |"), "{md}");
}

/// 송신 큐 p99는 바뀐 줄에만 있다 — 실행 샘플마다 앞 값을 이어 써 분포를 낸다. 요약 표에 릴레이·NAT·송신 큐가 나온다.
#[test]
fn send_queue_carries_forward_and_summary_shows_values() {
    let mut text = String::new();
    for i in 0..10u64 {
        let mut v: serde_json::Value = serde_json::from_str(&line(i, 1, "wasapiExclusive", vec![])).unwrap();
        if i == 0 {
            v["sendQueueP99Ms"] = serde_json::json!(0.1);
        }
        if i == 8 {
            v["sendQueueP99Ms"] = serde_json::json!(0.9);
        }
        let rtt = if i < 3 { None } else { Some(30.0) };
        v["relay"] = serde_json::json!({"state": if i < 3 { "binding" } else { "bound" }, "addr": "203.0.x.x:5000", "rttMs": rtt, "txKbps": 0.0, "overBudget": false, "autoOpus": false});
        text += &(v.to_string() + "\n");
    }
    let r = report_v3("sq.zip", &text);
    let s = &r.files[0].sessions[0];
    assert_eq!(s.send_queue_p99_ms, Some(Dist { median: 0.1, p95: 0.9, max: 0.9 }));
    assert_eq!(s.relay_states, vec!["binding".to_string(), "bound".to_string()]);
    let md = markdown(&r);
    assert!(md.contains("| 송신 큐 p99 중앙 / p95 / 최대 (ms) | 0.10 / 0.90 / 0.90 |"), "{md}");
    assert!(md.contains("상태 binding → bound · RTT 중앙 / p95 / 최대 30.00 / 30.00 / 30.00"), "{md}");
    assert!(md.contains("| NAT 추정(STUN) | 없음(format 3 이전) |"), "{md}");
}

/// 한 사람 기록(format 3 타임라인 글): 세션 `session`, 초 `from..to`(T0 기준), 본 피어 `peers`(`connecting_until`초 전까지 연결 중),
/// 첫 줄에 `selfPeer`·`nat`, 연결 기록 `conns`(초, 피어, 단계, 결과).
#[allow(clippy::too_many_arguments)]
fn tl(me: Option<&str>, nat: Option<&str>, session: u64, from: u64, to: u64, peers: &[&str], connecting_until: u64, conns: &[(u64, &str, &str, &str)]) -> String {
    let mut text = String::new();
    for i in from..to {
        let state = if i < connecting_until { "connecting" } else { "connected" };
        let ps: Vec<_> = peers.iter().map(|p| serde_json::json!({"peer": p, "state": state, "path": "public"})).collect();
        let mut v = serde_json::json!({"t": T0 + i * 1000, "running": true, "network": true, "session": session, "backend": "wasapiExclusive", "peers": ps});
        if i == from {
            if let Some(m) = nat {
                v["nat"] = serde_json::json!({"mapping": m, "responses": 2});
            }
            if let Some(me) = me {
                v["selfPeer"] = serde_json::json!(me);
            }
        }
        let cs: Vec<_> = conns
            .iter()
            .filter(|c| c.0 == i)
            .map(|(s, p, ph, r)| serde_json::json!({"t": T0 + s * 1000, "peer": p, "phase": ph, "result": r, "ms": 120}))
            .collect();
        if !cs.is_empty() {
            v["conn"] = serde_json::Value::Array(cs);
        }
        text += &(v.to_string() + "\n");
    }
    text
}

fn zip_v3(name: &str, text: &str) -> Diag {
    read_zip_bytes(name, zip_of(&[("meta.json", r#"{"format":3}"#), ("timeline.jsonl", text)])).unwrap()
}

/// 모든 순열(힙 알고리즘)
fn permutations(n: usize) -> Vec<Vec<usize>> {
    fn go(k: usize, a: &mut Vec<usize>, out: &mut Vec<Vec<usize>>) {
        if k <= 1 {
            out.push(a.clone());
            return;
        }
        for i in 0..k {
            go(k - 1, a, out);
            let j = if k.is_multiple_of(2) { i } else { 0 };
            a.swap(j, k - 1);
        }
    }
    let mut out = Vec::new();
    go(n, &mut (0..n).collect(), &mut out);
    out
}

/// 순서와 무관해야 하는 값: 연결 집계 전체(같은 zip 두 번은 어느 쪽이 "중복"인지만 다르므로 뺌), 3절 판정, zip별 세션 요약·판정
/// (zip 이름 순으로).
fn order_free_view(r: &Report) -> String {
    let mut conn = r.conn.clone();
    conn.duplicate_files.clear();
    let mut files: Vec<String> = r.files.iter().map(|f| format!("{} {:?}", f.source, f.sessions.iter().map(|s| (s.session, s.span_ms, &s.goal)).collect::<Vec<_>>())).collect();
    files.sort();
    format!("{conn:?}\n{:?}\n{files:?}", r.goal)
}

/// 넣는 순서를 모두 바꿔 봐도 같은 보고서인지 — 첫 순서의 결과를 돌려준다.
fn assert_order_free(zips: &[(&str, String)]) -> Report {
    let first = report(&zips.iter().map(|(n, t)| zip_v3(n, t)).collect::<Vec<_>>());
    let want = order_free_view(&first);
    for p in permutations(zips.len()) {
        let r = report(&p.iter().map(|&i| zip_v3(zips[i].0, &zips[i].1)).collect::<Vec<_>>());
        assert_eq!(order_free_view(&r), want, "순서 {:?}", p.iter().map(|&i| zips[i].0).collect::<Vec<_>>());
    }
    first
}

/// #250 H1' 재현: A가 한 세션을 세 번 내보냄 — a1 [0, 20)초(연결 기록 없음), a2 [0, 50), a3 [40, 60)(링이 넘쳐 앞이 잘린 늦은 내보내기).
/// a2·a3 모두 45·46초에 B와의 연결 기록이 있다. 예전에는 [a1, a3, a2, b] 차례로 주면 a3이 따로 단위가 되어 그 두 기록이 두 번
/// 세어져 실제 2회가 4회로 부풀고 3-1이 충족이었다. 이제 어떤 순서로 줘도 A는 한 단위([0, 60)), 실제 시도 하한 2회 → 판정 불가.
#[test]
fn merging_same_person_exports_ignores_input_order() {
    let (a, b) = ("id-aaaa", "id-bbbb");
    let ind = Some("independent");
    let a_conn = [(45, b, "connect", "public"), (46, b, "reconnect", "public")];
    let zips = [
        ("a1.zip", tl(Some(a), ind, 1, 0, 20, &[b], 0, &[])),
        ("a2.zip", tl(Some(a), ind, 1, 0, 50, &[b], 0, &a_conn)),
        ("a3.zip", tl(Some(a), ind, 1, 40, 60, &[b], 0, &a_conn)),
        ("b.zip", tl(Some(b), ind, 1, 0, 60, &[a], 0, &[(45, a, "connect", "public"), (46, a, "reconnect", "public")])),
    ];
    // 리뷰의 차례 그대로
    let r = report(&[0, 2, 1, 3].map(|i| zip_v3(zips[i].0, &zips[i].1)));
    let g = goal_of(&r.goal, "3-1")[0];
    assert_eq!(g.verdict, Verdict::Unknown, "{g:?}");
    assert_eq!((r.conn.sessions, r.conn.attempts, r.conn.attempts_lower, r.conn.cone_pairs, r.conn.cone_attempts, r.conn.cone_direct), (2, 4, 2, 1, 2, 4));
    // 24가지 순서 모두 같은 결과
    let r = assert_order_free(&zips);
    assert_eq!((r.conn.sessions, r.conn.attempts_lower, r.conn.cone_attempts), (2, 2, 2));
}

/// 순열 불변성(3-1·3-2·3-3·세션 요약·2-1): 같은 사람의 겹치는 내보내기 사슬(앞 것은 연결 중 = 미완, 뒤 것이 결과로 대체), 상대 한 명,
/// `selfPeer` 없는 옛 기록, 같은 zip을 이름만 바꿔 두 번 — 이 5개를 어떤 순서로 줘도 집계·판정이 같다. 한 zip 안에 같은 시각의 같은
/// 기록이 둘이면(같은 ms에 두 번) 둘로 센다(여러 zip에 걸친 같은 줄만 한 번).
#[test]
fn aggregates_are_permutation_invariant() {
    let (c, d) = ("id-cccc", "id-dddd");
    let ind = Some("independent");
    let late_conn = [(110, d, "connect", "public"), (120, d, "reconnect", "public"), (120, d, "reconnect", "public")];
    let legacy = tl(None, None, 2, 200, 230, &["id-eeee"], 0, &[(201, "id-eeee", "connect", "lan")]);
    let zips = [
        ("c-early.zip", tl(Some(c), ind, 1, 100, 105, &[d], 110, &[])),
        ("c-mid.zip", tl(Some(c), ind, 1, 103, 115, &[d], 110, &late_conn[..1])),
        ("c-late.zip", tl(Some(c), ind, 1, 112, 130, &[d], 0, &late_conn)),
        ("d.zip", tl(Some(d), ind, 1, 100, 130, &[c], 110, &[(110, c, "connect", "relay"), (120, c, "reconnect", "public")])),
        ("old.zip", legacy.clone()),
        ("old-copy.zip", legacy),
    ];
    let r = assert_order_free(&zips);
    // C는 사슬 early–mid–late가 한 단위: 미완은 대체되고(0), 110초 기록은 mid·late에 걸쳐 한 번, 120초 두 줄은 late 안에서 둘
    assert_eq!((r.conn.sessions, r.conn.pending, r.conn.endpoints, r.conn.pairs, r.conn.cone_pairs), (3, 0, 2, 1, 1), "{:?}", r.conn);
    assert_eq!((r.conn.attempts, r.conn.success, r.conn.relay, r.conn.attempts_lower), (3 + 2 + 1, 6, 1, 3 + 1), "{:?}", r.conn);
    assert_eq!(goal_of(&r.goal, "3-1")[0].verdict, Verdict::NotMet, "콘형 쌍인데 릴레이 기록");
    assert_eq!(r.conn.duplicate_files.len(), 1);
}

/// 시각 문자열(`iso_utc`, 엔진 `diag::export`의 pub(crate) 함수를 옮겨 둔 것)이 엔진과 같다 — 엔진의 공개 `default_file_name`
/// (같은 함수로 만든다)의 숫자와 대조한다(#309 M4).
#[test]
fn iso_utc_matches_engine_file_name() {
    use band_engine::testing::diag::export::default_file_name;
    for ms in [0, T0, T0 + 86_399_999, 951_782_400_000 /* 2000-02-29 */, 4_102_444_800_000 /* 2100-01-01 */] {
        let iso = iso_utc(ms);
        let digits: String = iso[..19].chars().filter(|c| c.is_ascii_digit()).collect();
        assert_eq!(default_file_name(ms), format!("band-diag-{}-{}.zip", &digits[..8], &digits[8..14]), "{iso}");
    }
    assert_eq!(iso_utc(T0 + 5), "2026-11-11T09:06:40.005Z");
}

// ── 음원 정렬(진단 형식 4) ──

use band_engine::testing::engine::backing::types::{BackingDiag, BackingState, BackingStats, FeederDiag, RefClockDiag, SERVO_ERR_BINS, SERVO_ERR_BIN_MS};

/// 결과표의 히스토그램 칸은 엔진의 칸과 같다(형식 4 계약).
#[test]
fn backing_bins_match_engine() {
    assert_eq!((BACKING_BIN_MS, BACKING_BINS), (SERVO_ERR_BIN_MS, SERVO_ERR_BINS));
}

/// `secs`초 동안 재생(기준 피어 "alice"). 초마다 서보 블록 190개 — `err_bin` 칸에, `bad_at` 초에는 하나를 `bad_bin` 칸에.
/// `resync_at` 초마다 다시 맞춤 +1, `xrun_at` 초에 xrun +1. 뜀 규칙은 초마다 고른 회선 6 · 쉼 2.
fn backing_diag(secs: u64, err_bin: usize, bad: Option<(u64, usize)>, resync_at: &[u64], xrun_at: &[u64]) -> Diagnostics {
    backing_case(&BackingCase { secs, err_bin, bad, resync_at: resync_at.to_vec(), xrun_at: xrun_at.to_vec(), ..BackingCase::default() })
}

/// `backing_diag`의 변형들(#364 리뷰): 다시 맞춤의 크기를 셌는지, 내 시계가 기준인지, 언더런, 서보가 돌지 않은 앞 줄, 시계 다시 시작.
#[derive(Default)]
struct BackingCase {
    secs: u64,
    err_bin: usize,
    bad: Option<(u64, usize)>,
    resync_at: Vec<u64>,
    /// 다시 맞춤을 크기를 센 것(서보가 부른 것)으로
    sized: bool,
    xrun_at: Vec<u64>,
    /// 내 시계가 기준(기준 연주자 자신의 zip)
    own: bool,
    underrun_at: Vec<u64>,
    /// 1초부터 이 초 전까지는 재생 중인데 `synced` 아님·블록 없음
    unsynced_until: u64,
    /// 이 초마다 기준 시계 추정이 0.8 ms 움직여 다시 시작
    restart_at: Vec<u64>,
    /// `--pair` 시험: 내 peerId(`selfPeer`), 피어 목록에 둘 상대 peerId들, 기준 피어 id(없으면 `PEER`), 곡 id(없으면 `track-1`), 시각 밀기(ms)
    me: Option<&'static str>,
    sees: Vec<&'static str>,
    ref_id: Option<&'static str>,
    track: Option<&'static str>,
    t0: u64,
    /// 엔진 세션 번호(0이면 1)
    session: u64,
    /// 이 초부터 PC 시계가 이만큼(ms) 앞으로 뛴다
    jump: Option<(u64, u64)>,
    /// 이 초에 이 피어와 연결(connect → lan) 이벤트
    conn: Option<(u64, &'static str)>,
    /// 초마다 음원 스레드가 50 ms 넘게 밀린다 — 재생 중인 모든 줄에 `backing.feeder`가 붙는다(P1-14d)
    stall: bool,
}

fn backing_case(c: &BackingCase) -> Diagnostics {
    let d = Diagnostics::new(4000);
    record_case(&d, c);
    d
}

/// `c`를 이미 있는 기록기 `d`에 더한다(한 zip에 세션 둘).
fn record_case(d: &Diagnostics, c: &BackingCase) {
    let mut hist = vec![0u32; SERVO_ERR_BINS];
    let mut clock = RefClockDiag::default();
    let (mut resyncs, mut xruns, mut underruns) = (0, 0, 0);
    let (secs, err_bin, bad) = (c.secs, c.err_bin, c.bad);
    for i in 0..secs {
        let mut stats = stats_with_peer();
        let peer = stats.peers.remove(0);
        stats.peers = c
            .sees
            .iter()
            .map(|id| {
                let mut p = peer.clone();
                p.peer_id = (*id).into();
                p
            })
            .collect();
        stats.sample_rate = 48_000;
        let served = i > 0 && i >= c.unsynced_until;
        if served {
            hist[err_bin] += 190;
            clock.rules.clean += 6;
            clock.rules.backoff += 2;
        }
        if c.restart_at.contains(&i) {
            clock.restarts += 1;
            clock.jump_abs_us += 800.0;
        }
        if let Some((_, bin)) = bad.filter(|b| b.0 == i) {
            hist[bin] += 1;
        }
        resyncs += c.resync_at.iter().filter(|&&t| t == i).count() as u64;
        xruns += c.xrun_at.iter().filter(|&&t| t == i).count() as u64;
        underruns += 480 * c.underrun_at.iter().filter(|&&t| t == i).count() as u64;
        stats.xruns = xruns;
        stats.backing = Some(BackingStats {
            track_id: c.track.unwrap_or("track-1").into(),
            state: if i == 0 { BackingState::Ready } else { BackingState::Playing },
            playing: i > 0,
            pos_frames: 0,
            start_us: Some(1e6),
            ref_peer_id: (!c.own).then(|| c.ref_id.unwrap_or(PEER).into()),
            play_pos_frames: i * 48_000,
            duration_frames: 48_000 * 700,
            synced: i == 0 || served,
            ref_clock_unsupported: false,
            sync_error_ms: Some(0.1),
            speed_ppm: Some(3.0),
            speed_limited: 0,
            resyncs,
            underrun_frames: underruns,
            late_frames: 0,
            memory_bytes: 1,
        });
        let sized_resyncs = if c.sized { resyncs } else { 0 };
        let mut feeder = FeederDiag { ticks: (i + 1) * 100, ..Default::default() };
        if c.stall {
            // 누적: 초마다 50~100 ms 칸(6)에 늦게 깸·CPU 밖 하나씩, 20~50 ms 칸(5)에 도는 시간 하나씩
            feeder.wake_late.bins[6] = i as u32 + 1;
            feeder.off_cpu.bins[6] = i as u32 + 1;
            feeder.tick.bins[5] = i as u32 + 1;
        }
        let backing_diag = Some(BackingDiag { track_id: c.track.unwrap_or("track-1").into(), err_hist: hist.clone(), sized_resyncs, clock: (!c.own).then_some(clock), feeder });
        let self_peer = c.me.map(str::to_string);
        let t = c.t0 + T0 + i * 1000 + c.jump.filter(|j| i >= j.0).map_or(0, |j| j.1);
        let conn_events = c.conn.filter(|e| e.0 == i).map(|e| vec![ConnEvent::for_test(1, t, e.1, ConnPhase::Connect, ConnOutcome::Lan, 120)]).unwrap_or_default();
        let session = c.session.max(1);
        d.record(t, Some(EngineSnapshot { stats, config: Default::default(), network: true, session, conn_events, nat: None, self_peer, backing_diag }));
    }
}

fn backing_row(d: &Diagnostics) -> (BackingReport, GoalRow) {
    let r = report(&[read_zip_bytes("b.zip", export(d)).unwrap()]);
    let s = &r.files[0].sessions[0];
    (s.backing.clone().expect("음원 칸"), goal_of(&s.goal, "음원")[0].clone())
}

/// 실제 내보내기 → 결과표: 줄마다의 구간 히스토그램을 더해 세션 분포를 내고, 다시 맞춤·xrun·기준·뜀 규칙을 센다.
/// `backing.feeder`(음원 스레드 밀림, P1-14d — 형식 번호는 4 그대로)가 붙은 zip도 결과가 같다: 이 도구는 아는 키만 읽는다.
#[test]
fn backing_feeder_key_does_not_change_the_report() {
    let case = |stall| BackingCase { secs: 701, err_bin: 3, bad: Some((420, 40)), resync_at: vec![300, 500], sized: true, xrun_at: vec![300], underrun_at: vec![200], stall, ..Default::default() };
    let (plain, stalled) = (export(&backing_case(&case(false))), export(&backing_case(&case(true))));
    let text = |zip: &[u8], name: &str| {
        let mut z = zip::ZipArchive::new(std::io::Cursor::new(zip.to_vec())).unwrap();
        let mut s = String::new();
        std::io::Read::read_to_string(&mut z.by_name(name).unwrap(), &mut s).unwrap();
        s
    };
    // 키가 실제로 나갔다: 재생 중인 줄마다, 그리고 lastStats에도. 밀리지 않은 zip에는 없다
    let lines = text(&stalled, "timeline.jsonl");
    assert_eq!(lines.matches("\"feeder\":{\"wakeLateMs\":50,\"tickMs\":20,\"offCpuMs\":50}").count(), 701, "줄마다 붙는다");
    let last = |zip: &[u8]| serde_json::from_str::<serde_json::Value>(&text(zip, "engine.json")).unwrap()["lastStats"]["backing"]["feeder"].clone();
    assert_eq!(last(&stalled), serde_json::json!({ "wakeLateMs": 50, "tickMs": 20, "offCpuMs": 50 }));
    assert!(!text(&plain, "timeline.jsonl").contains("feeder") && !text(&plain, "engine.json").contains("feeder"));
    let md = |zip: Vec<u8>| markdown(&report(&[read_zip_bytes("b.zip", zip).unwrap()]));
    assert_eq!(md(stalled), md(plain));
}

#[test]
fn backing_section_reads_real_export() {
    // 0.15~0.20 ms 칸, 700초(첫 줄은 준비 상태), 300·301초에 다시 맞춤, 300초에 xrun, 500초에 다시 맞춤만
    let (b, row) = backing_row(&backing_diag(701, 3, None, &[300, 301, 500], &[300]));
    assert_eq!((b.tracks, b.lines, b.playing_s), (1, 701, 700.0));
    assert_eq!(b.blocks, 700 * 190);
    assert_eq!((b.err_p50_ms, b.err_p95_ms, b.err_max_ms, b.over2_blocks), (Some(0.2), Some(0.2), Some(0.2), 0));
    assert_eq!((b.resyncs, b.resyncs_near_xrun), (3, 2), "300초는 같은 줄, 301초는 바로 앞 줄에 xrun");
    assert_eq!(b.resync_at_s, vec![300.0, 301.0, 500.0]);
    assert_eq!(b.refs.len(), 1);
    assert!(b.refs[0].0.starts_with("id-") && b.refs[0].1 == 700.0, "{:?}", b.refs);
    assert_eq!(b.clock, Some(ClockRules { early: 0, clean: 700 * 6, backoff: 700 * 2, rough: 0, restarts: 0, jump_ms: 0.0 }));
    assert_eq!((b.follow_s, b.own_s, b.unserved_s, b.sized_resyncs), (700.0, 0.0, 0.0, 0));
    // 크기를 모르는 다시 맞춤(서보를 거치지 않았다)은 그 순간의 어긋남이 서보 오차에 없다 — 2 ms 아래여도 충족이 아니다
    assert_eq!(row.verdict, Verdict::Unknown, "{row:?}");
    assert!(row.note.as_deref().unwrap().contains("크기를 모르는 다시 맞춤 3회"), "{row:?}");
    // 서보가 옮기기 전 오차를 잰 다시 맞춤은 판정에 든다(2 ms 아래면 충족, 비고에 적는다)
    let (b, row) = backing_row(&backing_case(&BackingCase { secs: 701, err_bin: 3, resync_at: vec![300, 500], sized: true, ..Default::default() }));
    assert_eq!((b.resyncs, b.sized_resyncs, row.verdict), (2, 2, Verdict::Met), "{row:?}");
    assert!(row.note.as_deref().unwrap().contains("다시 맞춤 2회는 모두 옮기기 전 오차를 쟀다"), "{row:?}");
    let (_, row) = backing_row(&backing_diag(701, 3, None, &[], &[]));
    assert_eq!(row.verdict, Verdict::Met, "{row:?}");
    assert!(row.note.as_deref().unwrap().contains("시계 추정 자체의 오차"), "충족에도 범위를 적는다: {row:?}");
    let md = markdown(&report(&[read_zip_bytes("b.zip", export(&backing_diag(701, 3, None, &[300], &[]))).unwrap()]));
    assert!(md.contains("#### 음원 정렬") && md.contains("고른 회선 75.0% · 쉼 25.0%"), "{md}");
    assert!(md.contains("| 서보 \\|오차\\| 중앙 / p95 / 최대 | 0.20ms / 0.20ms / 0.20ms (블록 133000) |"), "{md}");
}

/// 충족으로 잘못 떨어지는 입력: 2 ms 이상 블록 하나(미달), 10분이 안 된 재생(판정 불가), 형식 4 전 zip(판정 불가).
#[test]
fn backing_verdict_traps() {
    // 2.00~2.05 ms 칸에 블록 하나 — 13만 개 가운데 하나라도 미달(10분 내내 ≤ 2 ms)
    let (b, row) = backing_row(&backing_diag(701, 3, Some((420, 40)), &[], &[]));
    assert_eq!((b.over2_blocks, b.err_max_ms), (1, Some(2.05)));
    assert_eq!(b.err_p95_ms, Some(0.2));
    assert_eq!(row.verdict, Verdict::NotMet, "{row:?}");
    // 1.95~2.00 ms 칸은 2 ms 아래다
    let (b, row) = backing_row(&backing_diag(701, 3, Some((420, 39)), &[], &[]));
    assert_eq!((b.over2_blocks, row.verdict), (0, Verdict::Met));
    // 9분 59초
    let (_, row) = backing_row(&backing_diag(600, 3, None, &[], &[]));
    assert_eq!(row.verdict, Verdict::Unknown, "{row:?}");
    // 미달 비고에 "다시 맞춤 0회" 같은 충족 문구가 없다(#364 리뷰 L2). 크기를 센 다시 맞춤의 오차는 미달로 남는다(M1)
    let (_, row) = backing_row(&backing_case(&BackingCase { secs: 701, err_bin: 3, bad: Some((300, 200)), resync_at: vec![300], sized: true, ..Default::default() }));
    let note = row.note.clone().unwrap();
    assert_eq!(row.verdict, Verdict::NotMet, "{row:?}");
    assert!(note.contains("다시 맞춤 1회(시각 s: [300.0])") && !note.contains("0회") && !note.contains("시계 추정 자체"), "{note}");
    let (_, row) = backing_row(&backing_diag(701, 3, Some((420, 40)), &[], &[]));
    assert!(!row.note.unwrap().contains("다시 맞춤"));
    // 기준 연주자 자신의 zip(내 시계가 기준): 10분 넘게 0.2 ms여도 기기 사이 정렬은 잰 것이 아니다(M3)
    let (b, row) = backing_row(&backing_case(&BackingCase { secs: 701, err_bin: 3, own: true, ..Default::default() }));
    assert_eq!((b.follow_s, b.own_s, row.verdict), (0.0, 700.0, Verdict::Unknown), "{row:?}");
    assert!(row.note.as_deref().unwrap().contains("기준 연주자의 zip — 잰 것 아님"), "{row:?}");
    // 재생 700초 가운데 서보가 돈 것은 뒤 60초뿐(동기를 기다렸다) — 10분 충족이 아니다(M2)
    let (b, row) = backing_row(&backing_case(&BackingCase { secs: 701, err_bin: 3, unsynced_until: 641, ..Default::default() }));
    assert_eq!((b.playing_s, b.follow_s, b.unserved_s), (700.0, 60.0, 640.0));
    assert_eq!(row.verdict, Verdict::Unknown, "{row:?}");
    assert!(row.note.as_deref().unwrap().contains("서보가 돌지 않은 재생"), "{row:?}");
    // 시작할 때 몇 초 기다린 것은 여유 안(5초 + 1%)
    let (b, row) = backing_row(&backing_case(&BackingCase { secs: 711, err_bin: 3, unsynced_until: 11, ..Default::default() }));
    assert_eq!((b.unserved_s, b.follow_s, row.verdict), (10.0, 700.0, Verdict::Met), "{row:?}");
    // 언더런은 그만큼 무음이다 — 충족이 아니다(L1)
    let (b, row) = backing_row(&backing_case(&BackingCase { secs: 701, err_bin: 3, underrun_at: vec![200], ..Default::default() }));
    assert_eq!((b.underrun_frames, b.underrun_ms, row.verdict), (480, 10.0, Verdict::Unknown), "{row:?}");
    assert!(row.note.as_deref().unwrap().contains("언더런 480프레임(무음 약 10ms)"), "{row:?}");
    // 기준 시계 추정의 다시 시작(L4): 횟수·움직인 양이 표와 충족 비고에
    let d = backing_case(&BackingCase { secs: 701, err_bin: 3, restart_at: vec![100, 400], ..Default::default() });
    let (b, row) = backing_row(&d);
    let c = b.clock.unwrap();
    assert_eq!((c.restarts, (c.jump_ms * 100.0).round()), (2, 160.0));
    assert!(row.verdict == Verdict::Met && row.note.as_deref().unwrap().contains("다시 시작 2회 · 움직인 양 합 1.60ms"), "{row:?}");
    let md = markdown(&report(&[read_zip_bytes("b.zip", export(&d)).unwrap()]));
    assert!(md.contains("| 기준 시계 추정 다시 시작 | 2회 · 움직인 양 \\|합\\| 1.60ms |"), "{md}");
    // 곡이 없는 형식 4 세션은 음원 줄이 없다
    let r = report(&[read_zip_bytes("a.zip", export(&sample_diag(3, Vec::new()))).unwrap()]);
    assert!(goal_of(&r.files[0].sessions[0].goal, "음원").is_empty() && r.files[0].sessions[0].backing.is_none());
    // 형식 3 zip: 음원 기록이 없어 판정 불가 한 줄(옛 zip은 "기록 없음"이지 "재생 안 함"이 아니다)
    let line = r#"{"t":1794388000000,"running":true,"network":true,"session":1,"backend":"wasapiExclusive","sampleRate":48000,"deviceBuffer":128,"devicePeriodMs":2.67,"estLatencyMs":7.5,"monitorLatencyMs":3.0,"inputLevel":0.0,"outputLevel":0.0,"xruns":0,"streamErrors":0,"streamRestarts":0,"inputDiscontinuities":0,"inputSilentPackets":0,"deviceLost":false,"deviceReset":false,"streamFailed":false,"peers":[],"relay":null}"#;
    let old = zip_of(&[("meta.json", r#"{"format":3}"#), ("timeline.jsonl", line)]);
    let r = report(&[read_zip_bytes("old.zip", old).unwrap()]);
    let rows = goal_of(&r.files[0].sessions[0].goal, "음원");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].verdict, Verdict::Unknown);
    assert!(rows[0].note.as_deref().unwrap().contains("형식 4 이전"), "{:?}", rows[0]);
}

/// 줄의 구간 값: 곡을 바꾸면(누적이 0부터) 새 곡의 값부터, 기준 피어가 바뀌면 뜀 규칙도 그 피어의 누적부터 센다.
#[test]
fn backing_windows_restart_on_new_track() {
    let d = Diagnostics::new(100);
    let mk = |track: &str, hist_n: u32, resyncs: u64| {
        let mut stats = stats_with_peer();
        stats.peers.clear();
        let mut hist = vec![0u32; SERVO_ERR_BINS];
        hist[2] = hist_n;
        stats.backing = Some(BackingStats {
            track_id: track.into(),
            state: BackingState::Playing,
            playing: true,
            pos_frames: 0,
            start_us: Some(1e6),
            ref_peer_id: None,
            play_pos_frames: 0,
            duration_frames: 48_000,
            synced: true,
            ref_clock_unsupported: false,
            sync_error_ms: Some(0.1),
            speed_ppm: Some(0.0),
            speed_limited: 0,
            resyncs,
            underrun_frames: 0,
            late_frames: 0,
            memory_bytes: 1,
        });
        EngineSnapshot { stats, config: Default::default(), network: true, session: 1, conn_events: Vec::new(), nat: None, self_peer: None, backing_diag: Some(BackingDiag { track_id: track.into(), err_hist: hist, sized_resyncs: 0, clock: None, feeder: Default::default() }) }
    };
    for (i, (track, n, rs)) in [("a", 100, 0), ("a", 300, 1), ("b", 50, 0), ("b", 120, 2)].into_iter().enumerate() {
        d.record(T0 + i as u64 * 1000, Some(mk(track, n, rs)));
    }
    let r = report(&[read_zip_bytes("c.zip", export(&d)).unwrap()]);
    let b = r.files[0].sessions[0].backing.clone().unwrap();
    // 곡 a: 100 + 200, 곡 b: 50 + 70 / 다시 맞춤 a 1회 + b 2회
    assert_eq!((b.tracks, b.blocks, b.resyncs), (2, 420, 3));
    assert_eq!(b.refs, vec![("나".to_string(), 4.0)]);
    assert!(b.clock.is_none());
}

// ---- `--pair`: 같은 합주의 zip을 합친 음원 판정 ----

const REF: &str = "aaaaaaaa-0000-0000-0000-000000000001";
const FOL: &str = "bbbbbbbb-0000-0000-0000-000000000002";
const FOL2: &str = "cccccccc-0000-0000-0000-000000000003";

/// 기준 연주자(내 시계): 701초, 0.15~0.20 ms 칸, 따르는 쪽들을 피어로 본다.
fn ref_case() -> BackingCase {
    BackingCase { secs: 701, err_bin: 3, own: true, me: Some(REF), sees: vec![FOL], ..Default::default() }
}

/// 따르는 쪽: `REF`를 따른다.
fn fol_case(me: &'static str) -> BackingCase {
    BackingCase { secs: 701, err_bin: 3, me: Some(me), sees: vec![REF], ref_id: Some(REF), ..Default::default() }
}

fn paired(cases: &[(&str, BackingCase)]) -> Result<pair::PairedReport, String> {
    let diags: Vec<Diag> = cases.iter().map(|(n, c)| read_zip_bytes(n, export(&backing_case(c))).unwrap()).collect();
    pair::paired_report(&diags)
}

/// 기준 + 따르는 쪽: 따르는 쪽 zip 단독은 충족, 기준 쪽은 판정 불가(내 시계) — 합치면 기준 피어·타임라인을 확인하고 충족.
/// 양쪽 합(0.20 + 0.20)도 낸다. 기준 쪽이 짝지어져 "누구도 따르지 않은 기준"에 남지 않는다.
#[test]
fn pair_reference_and_follower_meet() {
    let r = paired(&[("ref.zip", ref_case()), ("fol.zip", fol_case(FOL))]).unwrap();
    let p = &r.paired;
    assert_eq!(p.rows.len(), 1, "{:?}", p.rows);
    let x = &p.rows[0];
    assert_eq!((x.follower.as_str(), x.reference.as_deref()), ("fol.zip", Some("ref.zip")));
    assert_eq!((x.follow_s, x.checked_s, x.ref_following_s, x.mismatch_s), (700.0, 700.0, 0.0, 0.0));
    assert_eq!((x.ref_sees_follower, x.bound_max_ms, x.bound_over2_s, x.ref_err_max_ms), (Some(true), Some(0.4), 0.0, Some(0.2)));
    assert_eq!((x.single, x.goal.verdict, p.overall.verdict), (Some(Verdict::Met), Verdict::Met, Verdict::Met), "{:?}", x.goal);
    assert!(p.unused.is_empty(), "{:?}", p.unused);
    // 기준 쪽 zip 단독은 여전히 판정 불가(보통 보고서는 그대로)
    let own = &r.report.files[0].sessions[0].goal;
    assert_eq!(goal_of(own, "음원")[0].verdict, Verdict::Unknown);
    let md = render::paired_markdown(&r);
    assert!(md.starts_with("# 음원 정렬 — zip 2개 합친 판정"), "{md}");
    assert!(md.contains("| 음원(합침) | 음원 정렬 — 전체 |") && md.contains("# 진단 보고서 — zip 2개"), "{md}");
    // zip 순서를 바꿔도 같다
    let r = paired(&[("fol.zip", fol_case(FOL)), ("ref.zip", ref_case())]).unwrap();
    assert_eq!((r.paired.rows.len(), r.paired.overall.verdict), (1, Verdict::Met));
}

/// 따르는 쪽 둘: 하나라도 미달이면 전체 미달. 기준 zip이 없으면 따르는 쪽 단독 충족도 판정 불가(기준 피어를 확인하지 못했다).
#[test]
fn pair_overall_is_the_worst_follower() {
    let bad = BackingCase { bad: Some((300, 45)), ..fol_case(FOL2) };
    let r = paired(&[("ref.zip", BackingCase { sees: vec![FOL, FOL2], ..ref_case() }), ("a.zip", fol_case(FOL)), ("b.zip", bad)]).unwrap();
    let v: Vec<Verdict> = r.paired.rows.iter().map(|x| x.goal.verdict).collect();
    assert_eq!(v, vec![Verdict::Met, Verdict::NotMet]);
    assert_eq!(r.paired.overall.verdict, Verdict::NotMet);
    // 기준 zip 없이 따르는 쪽 둘(서로를 피어로 본다)
    let a = BackingCase { sees: vec![REF, FOL2], ..fol_case(FOL) };
    let b = BackingCase { sees: vec![REF, FOL], ..fol_case(FOL2) };
    let r = paired(&[("a.zip", a), ("b.zip", b)]).unwrap();
    assert!(r.paired.rows.iter().all(|x| x.single == Some(Verdict::Met) && x.goal.verdict == Verdict::Unknown && x.reference.is_none()));
    assert!(r.paired.rows[0].goal.note.as_deref().unwrap().contains("zip이 없다"), "{:?}", r.paired.rows[0].goal);
    assert_eq!(r.paired.overall.verdict, Verdict::Unknown);
}

/// 다른 합주의 zip은 거절한다: 다른 시각, 다른 곡, 서로를 본 적 없음. 같은 사람의 zip 둘, 한 개, 음원 기록 없는 zip도 오류.
#[test]
fn pair_rejects_zips_from_different_sessions() {
    let later = BackingCase { t0: 2 * 3600 * 1000, ..fol_case(FOL) };
    let e = paired(&[("ref.zip", ref_case()), ("fol.zip", later)]).unwrap_err();
    assert!(e.contains("같은 합주의 zip이 아니다") && e.contains("[ref.zip] / [fol.zip]"), "{e}");
    let other_song = BackingCase { track: Some("track-2"), ..fol_case(FOL) };
    assert!(paired(&[("ref.zip", ref_case()), ("fol.zip", other_song)]).unwrap_err().contains("같은 합주의 zip이 아니다"));
    let stranger = BackingCase { sees: vec![], ref_id: Some(FOL2), ..fol_case(FOL) };
    let strange_ref = BackingCase { sees: vec![], ..ref_case() };
    assert!(paired(&[("ref.zip", strange_ref), ("fol.zip", stranger)]).unwrap_err().contains("같은 합주의 zip이 아니다"));
    // 셋 가운데 하나만 다른 합주
    let e = paired(&[("ref.zip", ref_case()), ("a.zip", fol_case(FOL)), ("x.zip", BackingCase { t0: 3600 * 1000, ..fol_case(FOL2) })]).unwrap_err();
    assert!(e.contains("[ref.zip, a.zip] / [x.zip]"), "{e}");
    let e = paired(&[("ref.zip", ref_case()), ("a.zip", fol_case(FOL)), ("a2.zip", BackingCase { secs: 702, ..fol_case(FOL) })]).unwrap_err();
    assert!(e.contains("같은 사람"), "{e}");
    assert!(paired(&[("ref.zip", ref_case())]).unwrap_err().contains("둘 이상"));
    let old = read_zip_bytes("old.zip", export(&sample_diag(3, Vec::new()))).unwrap();
    let r = read_zip_bytes("ref.zip", export(&backing_case(&ref_case()))).unwrap();
    assert!(pair::paired_report(&[r, old]).unwrap_err().contains("old.zip: 음원 기록이 없다"));
}

/// 기준 zip이 따르는 쪽 판정을 뒤집는 경우(따르는 쪽 단독은 모두 충족):
/// 기준 쪽이 5분만 틀었다(타임라인 어긋남) · 기준 쪽도 다른 사람을 따랐다 · 기준 쪽에 2 ms 이상 블록 · 양쪽 합이 2 ms 이상 ·
/// 기준 쪽이 따르는 쪽을 피어로 본 적 없다 · 기준 쪽 언더런.
#[test]
fn pair_reference_overrules_a_met_follower() {
    let check = |reference: BackingCase, follower: BackingCase, want: Verdict, note: &str| {
        let r = paired(&[("ref.zip", reference), ("fol.zip", follower)]).unwrap();
        let x = r.paired.rows.iter().find(|x| x.follower == "fol.zip").unwrap();
        assert_eq!(x.single, Some(Verdict::Met), "{:?}", x.goal);
        assert_eq!(x.goal.verdict, want, "{note}: {:?}", x.goal);
        assert!(x.goal.note.as_deref().unwrap().contains(note), "{note}: {:?}", x.goal);
        x.clone()
    };
    let x = check(BackingCase { secs: 301, ..ref_case() }, fol_case(FOL), Verdict::Unknown, "기준 쪽과 맞대지 못한 초가 많다");
    assert_eq!((x.checked_s, x.mismatch_s), (303.0, 397.0), "기준 쪽 마지막 줄(300초)에서 ±3초 안인 303초까지 확인으로 센다");
    let x = check(BackingCase { own: false, ref_id: Some(FOL2), ..ref_case() }, fol_case(FOL), Verdict::Unknown, "다른 연주자를 따른");
    assert_eq!(x.ref_following_s, 700.0);
    check(BackingCase { bad: Some((400, 45)), ..ref_case() }, fol_case(FOL), Verdict::NotMet, "기준 쪽 출력이 자기 시계에서 2ms 이상");
    let x = check(BackingCase { err_bin: 15, ..ref_case() }, BackingCase { err_bin: 25, ..fol_case(FOL) }, Verdict::Unknown, "합이 2ms 이상인 초");
    assert_eq!((x.bound_max_ms, x.bound_over2_s), (Some(2.1), 700.0));
    check(BackingCase { sees: vec![], ..ref_case() }, BackingCase { sees: vec![REF], ..fol_case(FOL) }, Verdict::Unknown, "피어 목록에 따르는 쪽이 없어");
    check(BackingCase { underrun_at: vec![200], ..ref_case() }, fol_case(FOL), Verdict::Unknown, "언더런 480프레임");
    // 1.30 + 0.60 = 1.90 ms는 2 ms 아래 — 충족
    check(BackingCase { err_bin: 11, ..ref_case() }, BackingCase { err_bin: 25, ..fol_case(FOL) }, Verdict::Met, "초마다 합도 2ms 아래다");
}

/// 따르는 쪽 다시 맞춤의 원인 찾기: 같은 시각 기준 쪽에 xrun이 있었으면 그것을 적고, 없으면 "따르는 쪽만".
#[test]
fn pair_resync_names_the_reference_side_event() {
    let fol = BackingCase { resync_at: vec![300, 500], sized: true, ..fol_case(FOL) };
    let r = paired(&[("ref.zip", BackingCase { xrun_at: vec![301], ..ref_case() }), ("fol.zip", fol)]).unwrap();
    let x = &r.paired.rows[0];
    let got: Vec<(f64, bool, Vec<String>)> = x.resyncs.iter().map(|m| (m.at_s, m.sized, m.reference.clone())).collect();
    assert_eq!(got, vec![(300.0, true, vec!["xrun".to_string()]), (500.0, true, vec![])]);
    assert_eq!(x.goal.verdict, Verdict::Met, "{:?}", x.goal);
    assert!(x.goal.note.as_deref().unwrap().contains("다시 맞춤: 300s 기준 쪽 xrun, 500s 따르는 쪽만"), "{:?}", x.goal);
}

/// #367 리뷰 H1: 기준 쪽이 재생 중이어도 서보 기록이 없는 초는 "확인"이 아니다 — 길면 판정 불가(충족 아님).
#[test]
fn pair_reference_without_servo_is_not_checked() {
    for (until, note) in [(650, "서보 기록이 없던 10:46"), (10_000, "서보 기록이 없던 11:40")] {
        let r = paired(&[("ref.zip", BackingCase { unsynced_until: until, ..ref_case() }), ("fol.zip", fol_case(FOL))]).unwrap();
        let x = &r.paired.rows[0];
        assert_eq!(x.single, Some(Verdict::Met));
        assert_eq!(x.goal.verdict, Verdict::Unknown, "{:?}", x.goal);
        assert!(x.goal.note.as_deref().unwrap().contains(note), "{:?}", x.goal);
        assert_eq!(x.checked_s + x.ref_unserved_s, 700.0);
        assert!(x.checked_s <= 54.0, "기준 쪽 서보가 돈 50초 ± 3초 창: {}", x.checked_s);
    }
    // 시작할 때 몇 초(여유 안)는 괜찮지만 확인한 시간이 10분이어야 한다
    // (기준 쪽 1~9초 서보 없음 → 따르는 쪽 1~6초는 ±3초 창에 서보 줄이 없다: 6초, 여유 12초 안)
    let r = paired(&[("ref.zip", BackingCase { unsynced_until: 10, ..ref_case() }), ("fol.zip", fol_case(FOL))]).unwrap();
    let x = &r.paired.rows[0];
    assert_eq!((x.ref_unserved_s, x.checked_s, x.goal.verdict), (6.0, 694.0, Verdict::Met), "{:?}", x.goal);
}

/// #367 리뷰 M1: 두 PC 시계가 d초 어긋나도, 같은 곡의 재생 시작으로 시계 차를 추정해 같은 순간끼리 더한다. 같은 실제 순간(400초)에
/// 기준 쪽 1.30 ms · 따르는 쪽 0.80 ms 블록 → 어느 d에서도 합 2.10 ms(판정 불가), 추정한 차 = d.
#[test]
fn pair_aligns_shifted_pc_clocks() {
    for d in [0u64, 4, 10, 14, 30] {
        let f = BackingCase { t0: d * 1000, bad: Some((400, 15)), ..fol_case(FOL) };
        let r = paired(&[("ref.zip", BackingCase { bad: Some((400, 25)), ..ref_case() }), ("fol.zip", f)]).unwrap();
        let x = &r.paired.rows[0];
        assert_eq!((x.clock_offset_s, x.aligned, x.clock_jumps), (Some(d as f64), true, 0), "{d}: {:?}", x.goal);
        assert_eq!((x.bound_max_ms, x.bound_over2_s, x.checked_s), (Some(2.1), 1.0, 700.0), "{d}");
        assert_eq!(x.goal.verdict, Verdict::Unknown, "{d}: {:?}", x.goal);
        assert!(x.goal.note.as_deref().unwrap().contains("합이 2ms 이상인 초"), "{d}: {:?}", x.goal);
    }
}

/// 시계 차를 확인하지 못하면(늦게 들어와 같은 전이가 없다 · PC 시계가 뛰었다) 초마다 합을 믿지 않고 시각 무관 상한으로만 충족을 낸다.
/// 연결 결과가 양쪽에 있으면 그것으로 추정한다.
#[test]
fn pair_without_a_confirmed_clock_offset_needs_the_global_bound() {
    // 따르는 쪽이 100초 늦게 들어왔다(재생 시작 짝 없음). 같은 실제 순간(기준 400초 = 따르는 쪽 300초)에 큰 블록 둘
    let late = |bad| BackingCase { t0: 100_000, bad, ..fol_case(FOL) };
    let reference = |bad| BackingCase { secs: 801, bad, ..ref_case() };
    let r = paired(&[("ref.zip", reference(Some((400, 25)))), ("fol.zip", late(Some((300, 15))))]).unwrap();
    let x = &r.paired.rows[0];
    assert_eq!((x.clock_offset_s, x.offset_events, x.aligned, x.global_bound_ms), (None, 0, false, Some(2.1)), "{:?}", x.goal);
    assert_eq!(x.goal.verdict, Verdict::Unknown, "{:?}", x.goal);
    assert!(x.goal.note.as_deref().unwrap().contains("PC 시계 차를 확인하지 못했다"), "{:?}", x.goal);
    // 블록이 작으면 시각과 무관하게 0.40 ms — 충족
    let r = paired(&[("ref.zip", reference(None)), ("fol.zip", late(None))]).unwrap();
    let x = &r.paired.rows[0];
    assert_eq!((x.global_bound_ms, x.goal.verdict, x.checked_s), (Some(0.4), Verdict::Met, 700.0), "{:?}", x.goal);
    assert!(x.goal.note.as_deref().unwrap().contains("시각과 무관한 상한 0.40ms"), "{:?}", x.goal);
    // 연결 결과(따르는 쪽 1초 = 기준 쪽 101초)로 시계 차 +7초를 추정해 맞춘다
    let f = BackingCase { t0: 107_000, bad: Some((300, 15)), conn: Some((1, REF)), ..fol_case(FOL) };
    let r = paired(&[("ref.zip", BackingCase { conn: Some((101, FOL)), ..reference(Some((400, 25))) }), ("fol.zip", f)]).unwrap();
    let x = &r.paired.rows[0];
    assert_eq!((x.clock_offset_s, x.offset_events, x.aligned, x.bound_over2_s), (Some(7.0), 1, true, 1.0), "{:?}", x.goal);
    assert!(x.goal.note.as_deref().unwrap().contains("합이 2ms 이상인 초"), "{:?}", x.goal);
    // 따르는 쪽 PC 시계가 350초에 10초 뛰었다 — 정렬을 믿지 않는다
    let f = BackingCase { jump: Some((350, 10_000)), bad: Some((400, 15)), ..fol_case(FOL) };
    let r = paired(&[("ref.zip", BackingCase { bad: Some((400, 25)), ..ref_case() }), ("fol.zip", f)]).unwrap();
    let x = &r.paired.rows[0];
    assert_eq!((x.clock_jumps, x.aligned, x.goal.verdict), (1, false, Verdict::Unknown), "{:?}", x.goal);
    assert!(x.goal.note.as_deref().unwrap().contains("PC 시계가 재생 중에 1회 뛰었다"), "{:?}", x.goal);
}

/// #367 리뷰 M2: 기준 쪽 피어 목록에 있는 연주자의 zip이 없으면 전체는 판정 불가(따르는 쪽 줄은 충족이어도).
#[test]
fn pair_overall_needs_every_performer() {
    let r = paired(&[("ref.zip", BackingCase { sees: vec![FOL, FOL2], ..ref_case() }), ("fol.zip", fol_case(FOL))]).unwrap();
    assert_eq!(r.paired.rows[0].goal.verdict, Verdict::Met);
    assert_eq!(r.paired.missing.len(), 1, "{:?}", r.paired.missing);
    assert_eq!(r.paired.overall.verdict, Verdict::Unknown, "{:?}", r.paired.overall);
    assert!(r.paired.overall.note.as_deref().unwrap().contains("zip이 없는 연주자 1명: id-"), "{:?}", r.paired.overall);
    assert!(render::paired_markdown(&r).contains("**zip이 없는 연주자**"));
}

/// 리뷰 L1·L2·L5: 확인한 시간 10분 미만 → 판정 불가, 충족 비고에 단독 단서(시계 다시 시작), 기준 쪽 크기 모르는 다시 맞춤 → 판정 불가.
#[test]
fn pair_low_findings() {
    // 따름 606초, 기준 쪽은 593초만 — 어긋남은 여유 안이지만 확인 596초
    let r = paired(&[("ref.zip", BackingCase { secs: 594, ..ref_case() }), ("fol.zip", BackingCase { secs: 607, ..fol_case(FOL) })]).unwrap();
    let x = &r.paired.rows[0];
    assert_eq!((x.follow_s, x.checked_s, x.single), (606.0, 596.0, Some(Verdict::Met)));
    assert_eq!(x.goal.verdict, Verdict::Unknown, "{:?}", x.goal);
    assert!(x.goal.note.as_deref().unwrap().contains("확인한 재생 9:56 < 10분"), "{:?}", x.goal);
    let r = paired(&[("ref.zip", ref_case()), ("fol.zip", BackingCase { restart_at: vec![100, 200], ..fol_case(FOL) })]).unwrap();
    let x = &r.paired.rows[0];
    assert_eq!(x.goal.verdict, Verdict::Met);
    assert!(x.goal.note.as_deref().unwrap().contains("기준 시계 추정 다시 시작 2회"), "{:?}", x.goal);
    let r = paired(&[("ref.zip", BackingCase { resync_at: vec![300], ..ref_case() }), ("fol.zip", fol_case(FOL))]).unwrap();
    let x = &r.paired.rows[0];
    assert_eq!((x.ref_unsized_resyncs, x.goal.verdict), (1, Verdict::Unknown), "{:?}", x.goal);
    assert!(x.goal.note.as_deref().unwrap().contains("크기를 모르는 다시 맞춤 1회"), "{:?}", x.goal);
}

/// 한 zip에 세션 둘, 따르는 쪽이 세션마다 다른 기준을 따랐다 — 세션마다 그 기준의 zip과 짝짓는다. `--json` 모양도 본다.
#[test]
fn pair_two_sessions_two_references_and_json() {
    let d = Diagnostics::new(4000);
    record_case(&d, &fol_case(FOL));
    record_case(&d, &BackingCase { session: 2, t0: 800_000, sees: vec![FOL2], ref_id: Some(FOL2), ..fol_case(FOL) });
    let second_ref = BackingCase { t0: 800_000, me: Some(FOL2), ..ref_case() };
    let diags = vec![
        read_zip_bytes("ref.zip", export(&backing_case(&ref_case()))).unwrap(),
        read_zip_bytes("fol.zip", export(&d)).unwrap(),
        read_zip_bytes("ref2.zip", export(&backing_case(&second_ref))).unwrap(),
    ];
    let r = pair::paired_report(&diags).unwrap();
    let got: Vec<(u64, Option<&str>, Verdict)> = r.paired.rows.iter().map(|x| (x.session, x.reference.as_deref(), x.goal.verdict)).collect();
    assert_eq!(got, vec![(1, Some("ref.zip"), Verdict::Met), (2, Some("ref2.zip"), Verdict::Met)], "{:?}", r.paired.rows.iter().map(|x| &x.goal).collect::<Vec<_>>());
    assert!(r.paired.missing.is_empty() && r.paired.overall.verdict == Verdict::Met, "{:?}", r.paired.overall);
    let j = serde_json::to_value(&r).unwrap();
    let x = &j["paired"]["rows"][0];
    for k in ["follower", "refPeer", "reference", "followS", "checkedS", "refUnservedS", "refFollowingS", "mismatchS", "clockOffsetS", "offsetEvents", "clockJumps", "aligned", "refSeesFollower", "boundMaxMs", "globalBoundMs", "resyncs", "single", "goal"] {
        assert!(x.get(k).is_some(), "{k}: {x}");
    }
    assert_eq!((x["clockOffsetS"].as_f64(), j["paired"]["overall"]["verdict"].as_str()), (Some(0.0), Some("met")));
    assert!(j["paired"]["missing"].as_array().unwrap().is_empty() && j["report"]["files"].as_array().unwrap().len() == 3);
}
