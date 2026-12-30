//! 6엔진 실시간 soak(P1-14, GOAL 2-3 "6인 풀메시 60분 CPU ≤ 15%·재연결 없이 유지", 2-4).
//!
//! 가상 시간 하네스(`tests/sim/long.rs`)와 달리 **실제 시계·실제 스레드·실제 UDP(127.0.0.1)**로 가짜 장치 엔진 6개를
//! 풀메시로 연결해 `SOAK_MINUTES`(기본 60) 동안 연주시키고, 1초마다 `Engine::stats()` 스냅샷을 모아 리포트를 낸다.
//! 야간 회귀 판정(P1-14b, 기준값은 아래 `LIMIT_*` 상수 한 곳): 이탈 0 · 패닉/엔진 정지 0 · CPU 1명 몫 ≤ 15% ·
//! 전체 은닉 ≤ 0.1% · 은닉 5초 창 최대 ≤ 2% · RSS 증가 ≤ 20MB. 하나라도 넘으면 실패한다. xrun은 판정하지 않는다
//! (공유 VM에서 가짜 장치 기상 지연이 만드는 값이라 엔진 회귀 신호가 아니다). 리포트 맨 위에 판정 표가 붙는다.
//!
//! 프리셋(클라이언트 `ENGINE_PRESETS`와 같은 값):
//! - `soak_balanced` — 기본(균형): 버퍼 128 · 5ms · Opus · 모노 · 지터 0..80ms · 프로필 0.5
//! - `soak_ultra_low` — 초저지연: 버퍼 64 · 2.5ms · PCM16 · 모노 · 지터 0..40ms · 프로필 0
//! - `soak_full` — 전체 기능(P1-14c): 기본(균형) 프리셋 위에 합주실 기능을 모두 켠다. 부하와 추가 판정은 아래 "전체 기능" 절.
//!
//! 가짜 장치는 엔진마다 다른 사인파 입력, 장치 클럭 오차 −50..+50ppm(깊이 보정이 60분 내내 일하게), 콜백 기상 지연
//! 0..300µs를 준다. 출력 기록(sink)은 끈다(60분 메모리).
//!
//! ## 전체 기능(`soak_full`)
//! 부하(실제 방 하나의 최대 구성으로 잡았다):
//! - **6엔진 모두** 6스템 음원(Ogg Opus, 스템마다 스테레오)을 함께 재생한다 — 기준은 방장(p0) 시계. 곡 길이는 `SOAK_SONG_SECS`
//!   (기본 600초, 엔진 상한 630초)이고 끝나면 방장이 2초 뒤 시작으로 다시 건다(60분이면 6곡 — 곡 시작 정렬도 되풀이해 본다).
//! - **6엔진 모두** 공유 메트로놈(120BPM 4/4, 기준 p0)을 울린다.
//! - **방장(p0) 하나만** 방송 탭을 **앱과 같은 경로**(`subscribe_mix_with_levels` — 믹스 20ms 청크 + 연주자별 레벨 묶음 100ms, P2-32)로
//!   받고(레벨 판정: 묶음 수 ≥ 받은 믹스 청크 ÷ 5의 99% · 묶음 사이 간격 < 500ms · seq 건너뜀 0 · 값이 유한·0..1 · 6명이 다 실림 ≥ 99% · 연주자별 평균 ≥ 0.05 —
//!   `LIMIT_LEVEL_*`. CPU는 따로 재지 않는다: 탭 스레드·콜백의 레벨 누적 몫이 아래 CPU 판정(≤ 15%)에 그대로 들어간다)(관객 PA 값도 개인 믹스와 다르게 둔다 — 탭이 내보내는 것이 PA 버스다),
//!   멀티트랙 + 믹스 녹음
//!   (WAV 24비트 기본 형식, 내 입력 1 + 피어 5 + 믹스 1 = 7트랙)을 측정 구간 내내 한다. 방송·녹음은 방에서 한 사람이 하는 일이고,
//!   녹음을 6엔진 모두 하면 60분에 44GB라 러너 디스크에 들어가지 않는다(한 엔진 60분 ≈ 7.3GB, `SOAK_REC_DIR`에 쓰고 검사 뒤 지운다 —
//!   `SOAK_KEEP_REC=1`이면 남긴다).
//! - PA 버스 자체는 설정과 상관없이 모든 엔진의 콜백이 늘 계산한다(`rt.rs` `mix_source`). 방장만의 추가 부하는 탭 스레드
//!   (`band-mix-tap`)·믹스 트랙·녹음 쓰기 스레드다.
//! - CPU 값은 soak_balanced와 같은 정의(프로세스 CPU / 6 / 4코어)라 방장만 하는 일(탭·녹음)은 6명에게 나뉘어 들어간다(판정은 평균에
//!   건다 — GOAL 2-3 정의 그대로). 방장 몫은 이 리포트로 볼 수 없다: 리포트의 엔진별 워커·음원 스레드 CPU에는 방장만 하는 일이
//!   들어 있지 않다(콜백·탭·녹음 쓰기 스레드에서 돈다).
//! - 음원 소리는 장치 출력에만 섞인다(녹음·방송 탭에는 들어가지 않는다). 그래서 "음원이 실제로 소리를 냈다"는 녹음·탭 검사가 아니라
//!   계수(`playPosFrames`·상태·언더런·음원 스레드 CPU)로만 본다.
//!
//! 추가 판정(`LIMIT_BACKING_*`·`LIMIT_CLOCK_*`·`LIMIT_TAP_*`·`LIMIT_REC_*`·`LIMIT_METRO_*`):
//! - **음원 정렬**: 시험은 엔진 시계들의 참 차이를 안다(한 프로세스 — `Engine::now_us()`를 맞대어 잰 값, 엔진은 이 값을 모르고 Pong
//!   표본으로 추정한다). 1초마다 엔진별로 `playPosFrames`(장치가 실제로 소비한 프레임에서 되짚은 들리는 위치)를 읽어 참 기준 시계로
//!   계산한 계획 위치와의 차(ms)를 낸다. 그 값은 음원 스레드가 깰 때만 갱신돼 묵은 만큼 톱니로 흔들리므로 초마다 12번 읽어 가장
//!   덜 묵은 값을 쓰고, 분 단위 평균으로 판정한다(값에는 엔진마다 같은 고정 치우침이 남는다 — 절댓값이 아니라 차이와 변화를 본다): 같은 분의 엔진 간 벌어짐(최대 − 최소)과 엔진별 끝 1분 − 첫 1분(누적 없음).
//! - **기준 시계 추정**: `metronome.clockOffsetMs`(엔진의 추정) − 참 차이의 분 평균과 그 끝 − 처음.
//! - **메모리**: 전체 기능은 RSS 대신 커밋(전용 메모리) 증가(끝 − 최소)로 판정한다. CI 러너에서 OS가 작업 집합을 덜어 내
//!   (537 → 약 205MB) 2분 주기로 ±15MB 출렁이는데(실행 51692542565·51701469042, 개발 PC에서는 545MB로 평평) 그 출렁임이
//!   기준 20MB를 넘는다 — 작업 집합의 대부분이 적재한 음원 데이터(엔진 6 × 스템 6)라 누수 지표가 못 된다. 커밋은 덜어 내도 줄지 않는다.
//! - 음원 언더런(0이어야 한다 — 까닭을 가르는 "음원 스레드 밀림" 표가 리포트에 붙는다: 늦게 깸·도는 시간·CPU 밖·페이지 폴트, P1-14d), 메트로놈 클릭 수·synced, 방송 탭 프레임 수(무음 아님),
//!   녹음 파일 무결성(에러 없음 · 버린 프레임 · 7트랙 · 표준 파서로 열림 · 형식 · 트랙 길이 서로 같음 · 길이가 요약·벽시계와 맞음 ·
//!   처음·끝 5초에 소리 · `session.json`·마커 파일 JSON).
//!
//! 부하 도우미(전체 기능 전용, 측정용 — `Stress`): `SOAK_CPU_HOG=n`(다른 프로세스의 CPU 부하 스레드 n개), `SOAK_TRIM_SECS=s`(s초마다 작업
//! 집합 비우기), `SOAK_FEEDER_PRIO=0`(음원 스레드 우선순위 올리기 끔 — 고치기 전과 견줄 때). 켜면 리포트 머리에 적힌다.
//!
//! 실행(수치는 release 기준이 의미 있다, 한 번에 하나씩):
//! `SOAK_MINUTES=3 cargo test --release --test soak soak_balanced -- --ignored --nocapture`
//! 리포트: `SOAK_OUT`(없으면 `<target>/soak-report/`)에 `soak-<프리셋>-<분>min.{md,json}`.
//!
//! CI realtime 잡은 ignore된 통합 테스트를 모두 돌리므로 60분짜리가 거기 끼지 않게 그 잡의 nextest 필터에서
//! `!binary(soak)`로 뺀다(ci.yml). 예전에는 `#![cfg(feature = "test-support")]`로 막았지만 ⑨a부터 테스트 빌드는
//! 늘 `test-support`가 켜진다(Cargo.toml 자기 자신 개발 의존).

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use band_dsp::backing::encoder::OggOpusEncoder;
use band_dsp::config::{CodecKind, EngineConfig};
use band_engine::testing::engine::backing::types::{BackingState, BackingStemInfo, BackingTransport, FeederDiag, StallHist, STALL_BIN_EDGES_MS};
use band_engine::testing::engine::metronome::MetronomeConfig;
use band_engine::testing::engine::record::{RecordOptions, TrackKind};
use band_engine::testing::engine::device::fake::FakeBackend;
use band_engine::testing::engine::levels::MixLevels;
use band_dsp::mixer::MixControls;
use band_engine::testing::engine::report::EngineStats;
use band_engine::testing::engine::Engine;
use band_engine::testing::net::peer::{Candidate, CandidateKind, LocalDescriptor};
use band_dsp::types::PeerStateKind;
use band_engine::testing::net::NetOptions;
use band_engine::testing::sys::cpu::{cycle_pct, process_cycles, tsc_now};
use band_engine::testing::sys::prio::set_feeder_promotion;
use band_engine::testing::sys::stall::{describe, incidents, Cause, DeviceStallLog, Incident, OsGap, Side, Stall, StallKind, StallWatch, DEFAULT_THRESHOLD};
use parking_lot::Mutex;
use serde_json::json;

#[path = "support/rss.rs"]
mod rss;
use rss::{hard_faults, mem_counters, rss_bytes, trim_working_set};

const PEERS: usize = 6;
const WARMUP: Duration = Duration::from_secs(5);
const TICK: Duration = Duration::from_secs(1);

// ── 야간 회귀 판정 기준(P1-14b) ─────────────────────────────────────────────────────────────────────────
// 근거: GOAL 2-3 "6인 풀메시 60분 CPU ≤ 15%·재연결 없이 유지". 첫 60분 실측(CI run 43186650655, 2026-11-12,
// GitHub windows 러너): 기본 프리셋 은닉 0.001%·5초 창 최대 0.4%·CPU 3.06%·RSS 끝−최소 0.27MB·xrun 40,
// 초저지연 은닉 0.000%·5초 창 최대 0.2%·CPU 2.38%·RSS 끝−최소 0.21MB·xrun 73. 이탈·패닉은 0개(무관용).
/// 연주자 1명 몫 프로세스 CPU(4코어 기준 %), 측정 구간 전체 평균. GOAL 2-3 값 그대로(실측의 ~5배 여유).
const LIMIT_NODE_CPU_PCT: f32 = 15.0;
/// 전체 은닉률(누적 은닉 프레임 / 재생 프레임, %). 실측 0.001%의 100배 — 손실 없는 루프백에서 넘으면 회귀다.
const LIMIT_CONCEAL_ALL_PCT: f64 = 0.1;
/// 은닉 5초 창 최대(전 쌍, %). 전체 평균이 가리는 짧은 끊김 감시. 실측 최대 0.4%(0.2%)의 5배,
/// 5ms 프레임이면 5초 창 1000프레임 중 20프레임(100ms) — 귀에 들리는 끊김이 한 번 생기는 수준.
const LIMIT_CONCEAL_WIN_PCT: f32 = 2.0;
/// RSS 증가(끝 − 측정 중 최소, MB). 누수 감시. 비교 대상을 "처음"이 아니라 "최소"로 잡는 이유: Windows 작업 집합이
/// 첫 3분에 ~13MB 줄어(실측 68.7 → 56.1MB, 68.5 → 54.7MB) 처음 대비로는 그만큼의 누수가 가려진다. "최대"가 아니라
/// "끝"을 쓰는 이유: 3분 이후에도 일시적 출렁임이 +1.6MB까지 있다. 실측 끝 − 최소 0.2~0.3MB라 20MB는 출렁임과 겹치지 않고,
/// 60분이면 초당 ~5.6KB 누수를 잡는다(짧은 실행에서는 둔하다 — 야간 60분용 기준).
const LIMIT_RSS_GROWTH_MB: f64 = 20.0;

// ── 전체 기능(soak_full) 추가 판정 기준(P1-14c) ─────────────────────────────────────────────────────────
// 근거 실측은 docs/GOAL-COVERAGE.md "6인 풀메시" 줄과 이 시험을 넣은 PR 본문. 정의는 파일 머리 "전체 기능" 절.
/// 같은 분 안에서 엔진 6개의 음원 위치 오차 평균이 벌어진 폭(최대 − 최소, ms). GOAL·설계 5절의 기기 사이 정렬 기준 값.
const LIMIT_BACKING_SPREAD_MS: f64 = 2.0;
/// 엔진별 음원 위치 오차의 끝 1분 평균 − 첫 1분 평균(절댓값, ms). 60분 동안 쌓이는 어긋남 감시 — 정렬 기준의 절반.
const LIMIT_BACKING_DRIFT_MS: f64 = 1.0;
/// 음원 언더런(링이 비어 소리가 끊긴 프레임): 엔진별 최대, 재생 시간 대비 %. **0이어야 한다**(한 프레임이라도 나면 실패 — 반주가 끊겨 들린다).
/// 한때 0.1%였다(#362): 음원 스레드(`band-backing`)만 앞서 채운 0.1초보다 오래 못 돌아 CI 60분에 여러 엔진이 같은 초에 35~115ms씩
/// 끊겼다. 원인을 쟀다(P1-14d, 리포트의 "음원 스레드 밀림" 표): 계측만 넣은 CI 60분(51733811462)에서 언더런이 난 초(두 엔진, 36·8.6ms)에
/// 그 스레드는 50ms 넘게 늦게 깨고 도는 도중에도 50ms 넘게 CPU 밖이었는데, 그 초에 디스크에서 읽은 페이지는 0이다(60분 전체 19개,
/// 모두 첫 3분). 덜어 낸 페이지를 다시 읽는 지연이 아니라 **보통 우선순위라 CPU를 못 받은 것**이다 — 작업 집합을 5초마다 비워
/// 가벼운 폴트를 분당 27만 번 내도(CI의 10배) 한 번 도는 시간은 6ms를 넘지 않았다. 그래서 스레드를 보통보다 높은 우선순위(`HIGHEST`)로
/// 올렸고(`sys::prio::tune_feeder_thread`) 같은 CI 60분 세 번(51735622070·51744615572·51767576746)에서 언더런 0·늦게 깸 최대
/// 19.4~33.3ms·도는 시간 최대 7.4~12.8ms가 됐다. 개발 PC에서 다른 프로세스가 전 코어를 쓰게 해도(`SOAK_CPU_HOG=14`) 0이다(올리기 전: 늦게 깸
/// 최대 78ms·언더런). 한 단계 낮은 `ABOVE_NORMAL`로는 모자랐다(#370 리뷰 M1을 따라 바꿔 돌린 CI 60분 51758125836: 세 순간에
/// 6엔진 모두 언더런, 늦게 깸 최대 208ms) — 그래서 MMCSS 등록이 실패한 PC에서만 한 단계 내린다(까닭은 `tune_feeder_thread` 주석).
/// **여유**: 올린 뒤에도 러너에서 늦게 깸 최대가 20~33ms다 — 앞서 채운 100ms의 1/5~1/3, 기준 0은 여유 3~5배다. 야간이 이 항목으로
/// 빨개지면 "음원 스레드 밀림" 표의 늦게 깸·CPU 밖 최대가 100ms에 얼마나 가까웠는지부터 본다.
const LIMIT_BACKING_UNDERRUN_PCT: f64 = 0.0;
// 녹음이 버린 프레임(쓰기 스레드가 밀려 링이 넘침)은 0이어야 한다(무관용).
/// 기준 시계 추정 오차(따르는 엔진 5개, 분 평균의 절댓값 최대, ms)와 그 끝 − 처음(ms).
const LIMIT_CLOCK_ERR_MS: f64 = 1.0;
const LIMIT_CLOCK_DRIFT_MS: f64 = 0.5;
/// 메트로놈 클릭 수가 기대(측정 시간 × BPM)에서 벗어난 비율(엔진별 최대, %).
const LIMIT_METRO_CLICK_DEV_PCT: f64 = 2.0;
/// 방송 탭이 받은 프레임 / 기대(측정 시간 × 48k)의 최소(%). 장치 시계 −50ppm과 xrun 공백을 뺀 값.
const LIMIT_TAP_MIN_PCT: f64 = 99.0;
/// 연주자별 레벨 묶음(P2-32 — 방송 탭을 앱과 같은 `subscribe_mix_with_levels`로 건다, GOAL-COVERAGE "새 빈틈" ②)이 기대(믹스 청크
/// 5개마다 하나)에 못 미쳐도 되는 한도(%). 탭 스레드가 밀려 한 번에 10청크 이상 내면 묶음은 하나로 합쳐진다(`LevelTap::chunks`) —
/// 그만큼이 "빠진 묶음"이다. 1%는 60분에 360개(36초 몫)라 개수만으로는 긴 멈춤을 놓친다 — 멈춤은 아래 `LIMIT_LEVEL_GAP_MAX_MS`가 본다.
const LIMIT_LEVEL_MIN_PCT: f64 = 99.0;
/// 레벨 묶음 사이 간격의 상한(ms, 미만이어야 한다): 관람자 막대는 다음 틀 없이 500 ms가 지나면 빠진다(클라이언트
/// `viewerLevels.ts` `LEVELS_STALL_MS`) — 그만큼 벌어진 간격 하나가 곧 관람자가 보는 끊김이다(#381 L3). 정상은 100 ms 안팎.
const LIMIT_LEVEL_GAP_MAX_MS: f64 = 500.0;
/// 연주자 6명(내 입력 + 피어 5)이 모두 실린 묶음의 최소 비율(%). 이탈이 없는 soak에서는 슬롯 주인이 바뀌지 않아 100이어야 하고,
/// 1%는 측정 시작 언저리의 여유다.
const LIMIT_LEVEL_FULL_MIN_PCT: f64 = 99.0;
/// 연주자별 평균 레벨의 최소. 가짜 장치 입력은 진폭 0.3 사인(RMS 0.212)이고 PA 게인은 0.6~1.0(내 입력 0.8)이라 0.13~0.21이
/// 나와야 한다 — 0.05 아래면 그 연주자의 레벨이 0에 갇혔거나 다른 값을 읽고 있다.
const LIMIT_LEVEL_MEAN_MIN: f64 = 0.05;
/// 녹음 길이가 녹음한 벽시계 시간에서 벗어난 비율(%). 장치 시계 ±50ppm + 시작·끝 여유.
const LIMIT_REC_LEN_DEV_PCT: f64 = 1.0;

/// 빈 통과 막기: 음원 정렬을 잰 분(6엔진 모두 표본이 찬 분)이 온전한 측정 분 가운데 차지하는 최소 비율(%)과, 곡을 건 횟수의
/// 최소(`⌊측정 시간 ÷ (곡 길이 + SONG_CYCLE_SLACK_S)⌋`, 적어도 1). 곡이 다시 걸리지 않으면(어느 엔진이 끝에 닿지 못해 방장이
/// 기다리기만 하면) 그 뒤로는 표본도 없고 무음으로도 세지 않아 다른 판정이 모두 통과한다 — 이 둘이 그것을 잡는다.
const LIMIT_BACKING_MEASURED_MIN_PCT: f64 = 90.0;
/// 곡 한 번에 더해지는 시간의 여유(초): 다시 걸 때의 앞섬 2초 + 끝을 알아채는 1초 표본 + 여유.
const SONG_CYCLE_SLACK_S: f64 = 5.0;

/// 레벨 묶음 하나에 드는 믹스 청크 수(엔진 `levels::LEVEL_CHUNKS` — 계약: 100 ms마다, 청크는 20 ms).
const LEVEL_CHUNKS: f64 = 5.0;
const METRO_BPM: f64 = 120.0;
const STEMS: [&str; 6] = ["vocals", "drums", "bass", "piano", "guitar", "other"];
/// 곡 시작 뒤 이만큼은 정렬 표본으로 쓰지 않는다(자리 잡기·서보 수렴). 다른 작업이 같이 도는 PC의 짧은 실행에서는 모자랄 수 있다:
/// 리뷰 실측(3분, 속도 한도 블록 709~1622개)에서 0분 평균이 엔진 사이 1.67ms 벌어졌다가 2분에 0.36ms로 모여 벌어짐 1.665(기준 2)·
/// 끝 − 처음 0.899ms(기준 1)로 기준에 바짝 붙었다 — 바쁜 PC의 몇 분짜리 실행은 거짓 실패가 날 수 있다(CI 60분은 0분 벌어짐
/// 0.16ms). 곡 시작 뒤 2분 가까이 1ms 넘게 어긋나 있던 것 자체는 엔진 쪽 관찰이다(위 후속 항목에 같이 적었다).
const SONG_SETTLE_US: f64 = 3e6;
/// 1초 표본마다 음원 위치를 읽는 횟수(가장 덜 묵은 값을 쓴다 — `FullRun::tick`). 12번 × 1.5~2ms ≈ 20ms > 음원 스레드 주기.
const ALIGN_ROUNDS: usize = 12;
/// 분 평균을 판정에 쓰려면 필요한 표본 수(곡을 다시 거는 분은 표본이 적다).
const MIN_BUCKET: usize = 20;

/// 두 프리셋 테스트가 같은 프로세스에서 겹쳐 돌지 않게 한다(엔진 12개면 CPU 수치가 의미 없다).
static SOAK_LOCK: Mutex<()> = Mutex::new(());
/// 어느 스레드든 패닉하면 선다(엔진 워커·수신 스레드 패닉은 테스트 스레드로 전파되지 않는다).
static PANICKED: AtomicBool = AtomicBool::new(false);

struct Preset {
    id: &'static str,
    label: &'static str,
    cfg: EngineConfig,
    /// 전체 기능(음원·메트로놈·PA·방송 탭·녹음)을 켠다.
    full: bool,
}

fn preset_balanced() -> Preset {
    Preset {
        id: "balanced",
        label: "기본(균형): 버퍼 128 · 5ms · Opus · 모노 · 프로필 0.5",
        cfg: EngineConfig {
            buffer_size: 128,
            frame_ms: 5.0,
            codec: CodecKind::Opus,
            channels: 1,
            input_channels: vec![0],
            jitter_min_ms: Some(0.0),
            jitter_max_ms: Some(80.0),
            jitter_profile: Some(0.5),
            ..Default::default()
        },
        full: false,
    }
}

fn preset_full() -> Preset {
    Preset { id: "full", label: "전체 기능: 기본(균형) + 6스템 음원 · 공유 메트로놈(6엔진) · 관객 PA + 방송 탭 + 멀티트랙·믹스 녹음(p0)", full: true, ..preset_balanced() }
}

fn preset_ultra_low() -> Preset {
    Preset {
        id: "ultra-low",
        label: "초저지연: 버퍼 64 · 2.5ms · PCM16 · 모노 · 프로필 0",
        cfg: EngineConfig {
            buffer_size: 64,
            frame_ms: 2.5,
            codec: CodecKind::Pcm16,
            channels: 1,
            input_channels: vec![0],
            jitter_min_ms: Some(0.0),
            jitter_max_ms: Some(40.0),
            jitter_profile: Some(0.0),
            ..Default::default()
        },
        full: false,
    }
}

fn soak_minutes() -> f64 {
    std::env::var("SOAK_MINUTES").ok().and_then(|v| v.trim().parse::<f64>().ok()).filter(|m| *m > 0.0).unwrap_or(60.0)
}

fn out_dir() -> PathBuf {
    match std::env::var_os("SOAK_OUT") {
        Some(p) if !p.is_empty() => PathBuf::from(p),
        // <target>/tmp의 부모 = 공유 target 디렉터리(워크트리 안에 target/을 만들지 않는다)
        _ => PathBuf::from(env!("CARGO_TARGET_TMPDIR")).parent().map(|p| p.join("soak-report")).unwrap_or_else(|| "soak-report".into()),
    }
}

fn test_net() -> NetOptions {
    NetOptions { port: 0, stun_servers: vec![], gather_lan: false, extra_candidates: vec![], allow_loopback_candidates: true, cancel: None }
}

fn backend(i: usize, stall_log: Arc<DeviceStallLog>) -> FakeBackend {
    let hz = 220.0 * (i + 1) as f64;
    let mut b = FakeBackend::new(
        48_000,
        Arc::new(move |start: u64, ch: usize, buf: &mut [f32]| {
            for (k, frame) in buf.chunks_exact_mut(ch).enumerate() {
                let t = (start + k as u64) as f64 / 48_000.0;
                frame.fill((t * hz * 2.0 * std::f64::consts::PI).sin() as f32 * 0.3);
            }
        }),
    );
    b.record_output = false;
    // 엔진마다 다른 장치 클럭(−50, −30, −10, +10, +30, +50ppm). 입력·출력은 같은 장치라 같은 오차.
    let ppm = (i as f64 - 2.5) * 20.0;
    b.in_drift_ppm = ppm;
    b.out_drift_ppm = ppm;
    b.wake_jitter_us = 300;
    b.seed = 0x50a0 + i as u64;
    b.stall_log = Some(stall_log);
    b
}

fn addr(e: &Engine) -> SocketAddr {
    format!("127.0.0.1:{}", e.local_port().unwrap()).parse().unwrap()
}

fn with_candidate(d: &LocalDescriptor, a: SocketAddr) -> LocalDescriptor {
    LocalDescriptor { candidates: vec![Candidate { kind: CandidateKind::Lan, addr: a.to_string() }], ..d.clone() }
}

/// 정렬된 표본의 분위수(최근접 순위). 비었으면 NaN.
fn q(sorted: &[f32], p: f64) -> f32 {
    if sorted.is_empty() {
        return f32::NAN;
    }
    let rank = ((p * sorted.len() as f64).ceil() as usize).clamp(1, sorted.len());
    sorted[rank - 1]
}

fn sorted(mut v: Vec<f32>) -> Vec<f32> {
    v.retain(|x| x.is_finite());
    v.sort_by(|a, b| a.total_cmp(b));
    v
}

/// 엔진 i → 피어 j 한 쌍의 측정 누적.
#[derive(Default, Clone)]
struct Link {
    peer_id: String,
    /// Connected가 아닌 상태로 관찰된 초(1초 표본 수).
    off_secs: u32,
    /// Connected → 다른 상태로 바뀐 횟수(1초 표본 기준이라 1초보다 짧은 이탈은 놓칠 수 있다).
    off_events: u32,
    /// 마지막으로 본 상태가 Connected였나.
    was_connected: bool,
    /// 측정 시작 시 누적 은닉 프레임·늦은 패킷.
    concealed0: u64,
    late0: u64,
    concealed1: u64,
    late1: u64,
    /// 5초 창 은닉률 최대(%).
    conceal_win_max: f32,
    loss_max: f32,
    buffer: Vec<f32>,
    target: Vec<f32>,
    playout: Vec<f32>,
    max_corr_cents: f32,
}

#[derive(Default)]
struct Minute {
    conceal_win: Vec<f32>,
    buffer: Vec<f32>,
    node_cpu: Vec<f32>,
    xruns: u64,
    rss: Option<u64>,
}

struct Report {
    preset: &'static str,
    label: &'static str,
    minutes: f64,
    elapsed_s: f64,
    connect_s: f64,
    ticks: u32,
    late_ticks: u32,
    links: Vec<Vec<Link>>,
    xruns_warmup: u64,
    xruns: Vec<u64>,
    stream_errors: u64,
    send_q_p99: Vec<f32>,
    send_q_max: f32,
    worker_pct: Vec<f32>,
    cb_p99_us: Vec<f32>,
    cb_max_us: f32,
    node_cpu_tick: Vec<f32>,
    node_cpu_total: f32,
    rss_start: Option<u64>,
    rss_end: Option<u64>,
    rss_max: Option<u64>,
    rss_min: Option<u64>,
    timeline: Vec<Minute>,
    panicked: bool,
    not_running: Vec<String>,
    full: Option<FullReport>,
    /// 멈춤 사건(가짜 장치 스레드·감시 스레드·워커가 `DEFAULT_THRESHOLD` 넘게 멈춘 것, 측정 구간)과 그 시간축의 측정 시작(ns).
    stalls: Vec<Incident>,
    stall_t0_ns: u64,
    /// 감시 스레드가 멈춤 앞뒤로 읽은 OS 값(프로세스 CPU, 코어별 유휴 등) — 사건이 엔진 밖의 일인지는 이것으로만 적는다.
    stall_os: Vec<OsGap>,
    /// 문턱과 상관없이 본 가장 긴 것(µs): 장치 스레드가 늦게 깬 양·콜백 한 번(둘은 예열·엔진 시작 구간 포함), 감시 스레드(타이머 잠)
    /// 간격(측정 구간).
    stall_max_us: (u64, u64, u64),
}

/// 이만큼 떨어진 멈춤까지 한 사건으로 묶는다.
const STALL_SLACK: Duration = Duration::from_millis(50);
/// 워커가 늦게 깬 최대(`worker_wake_max_us`)가 가리킬 수 있는 가장 이른 때: 2초 창이 닫히고 다음 1초 표본에서 읽힌다.
const WORKER_WINDOW_NS: u64 = 4_000_000_000;

// ── 전체 기능(soak_full) ────────────────────────────────────────────────────────────────────────────────

/// 6스템에 같이 쓰는 스테레오 Ogg Opus 한 개(화음 + 약한 잡음 — 해독 비용은 스템마다 같다).
fn make_stem(frames: u64) -> Vec<u8> {
    let mut enc = OggOpusEncoder::new(frames, 0x534f_414b).unwrap();
    let mut seed = 0x1234_5678u32;
    let mut i = 0u64;
    let mut buf = vec![0f32; 96_000];
    while i < frames {
        let n = ((frames - i) as usize).min(buf.len() / 2);
        for (k, f) in buf[..n * 2].as_chunks_mut::<2>().0.iter_mut().enumerate() {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            let t = (i + k as u64) as f32 / 48_000.0;
            let tone: f32 = [196.0f32, 247.0, 294.0].iter().map(|hz| (t * hz * std::f32::consts::TAU).sin()).sum();
            f.fill(tone * 0.02 + (seed as f32 / u32::MAX as f32 - 0.5) * 0.01);
        }
        enc.push(&buf[..n * 2]).unwrap();
        i += n as u64;
    }
    enc.finish().unwrap()
}

fn song_secs() -> u64 {
    std::env::var("SOAK_SONG_SECS").ok().and_then(|v| v.trim().parse::<u64>().ok()).filter(|s| (20..=630).contains(s)).unwrap_or(600)
}

fn rec_dir() -> PathBuf {
    match std::env::var_os("SOAK_REC_DIR") {
        Some(p) if !p.is_empty() => PathBuf::from(p),
        _ => out_dir().join("rec"),
    }
    .join(format!("soak-full-{}", std::process::id()))
}

/// 녹음 폴더를 떨어질 때 지운다(패닉으로 `FullRun::finish`에 닿지 못해도 60분 7.3GB가 남지 않게). `run`에서 엔진보다 먼저 만들어
/// 엔진이 먼저 떨어지고(녹음 파일이 닫히고) 그 뒤에 지워지게 한다. `SOAK_KEEP_REC=1`이면 남긴다.
struct RecDirGuard(PathBuf);

impl Drop for RecDirGuard {
    fn drop(&mut self) {
        if !keep_rec() && self.0.exists() {
            std::fs::remove_dir_all(&self.0).ok();
        }
    }
}

fn keep_rec() -> bool {
    std::env::var("SOAK_KEEP_REC").is_ok_and(|v| v.trim() == "1")
}

/// 방장(p0)이 곡을 처음부터 건다: 시작은 p0 시계로 지금 + 2초, 따르는 엔진은 p0을 기준 피어로 같은 계획을 받는다.
fn start_song(engines: &[Engine]) -> f64 {
    let start_us = (engines[0].now_us() + 2e6).round();
    for (i, e) in engines.iter().enumerate() {
        let ref_peer_id = (i > 0).then(|| "p0".to_string());
        e.set_backing_transport("song", &BackingTransport { playing: true, pos_frames: 0, start_us: Some(start_us), ref_peer_id }).unwrap();
    }
    start_us
}

/// 엔진 i의 시계에 더하면 p0 시계가 되는 값(µs)의 참값. 같은 프로세스의 `Instant`라 변하지 않는다. 가장 좁게 낀 표본을 쓴다.
fn true_offset_us(e0: &Engine, ei: &Engine) -> f64 {
    (0..9)
        .map(|_| {
            let (a, b, c) = (e0.now_us(), ei.now_us(), e0.now_us());
            (c - a, (a + c) / 2.0 - b)
        })
        .min_by(|x, y| x.0.total_cmp(&y.0))
        .unwrap()
        .1
}

fn mean(v: &[f32]) -> f64 {
    v.iter().map(|x| *x as f64).sum::<f64>() / v.len().max(1) as f64
}

/// 엔진 하나의 음원·시계 측정 누적.
#[derive(Default, Clone)]
struct Follow {
    /// 분마다의 음원 위치 오차 표본(ms, 들리는 위치 − 참 기준 시계로 계산한 계획 위치).
    align: Vec<Vec<f32>>,
    /// 분마다의 기준 시계 추정 오차 표본(ms, 엔진 추정 − 참값). p0은 비어 있다.
    clock: Vec<Vec<f32>>,
    /// 서보 오차 절댓값(ms)·속도(ppm) 표본.
    servo_abs: Vec<f32>,
    speed: Vec<f32>,
    backing_cpu: Vec<f32>,
    worker_cpu: Vec<f32>,
    resyncs: u64,
    underrun: u64,
    late: u64,
    speed_limited: u64,
    clicks: u64,
    late_clicks: u64,
    metro_synced_end: bool,
    metro_unsynced_secs: u32,
    not_sounding_secs: u32,
    /// 음원 스레드 밀림 누적: 측정 시작 때와 마지막 표본(`Backing::diag().feeder`).
    feeder0: FeederDiag,
    feeder: FeederDiag,
    /// 앞서 채우는 목표의 최대(ms).
    lead_max_ms: u32,
}

impl Follow {
    fn at(v: &mut Vec<Vec<f32>>, minute: usize) -> &mut Vec<f32> {
        while v.len() <= minute {
            v.push(Vec::new());
        }
        &mut v[minute]
    }
    /// 판정에 쓰는 분 평균(표본이 `MIN_BUCKET`개 이상인 분만).
    fn minute_means(v: &[Vec<f32>]) -> Vec<Option<f64>> {
        v.iter().map(|b| (b.len() >= MIN_BUCKET).then(|| mean(b))).collect()
    }
}

/// 녹음 파일 검사 결과.
#[derive(Default)]
struct RecCheck {
    wall_s: f64,
    duration_s: f64,
    bytes: u64,
    dropped_frames: u64,
    tracks: usize,
    frames: Vec<u64>,
    markers: Option<u64>,
    /// 문제 목록(비었으면 무결).
    problems: Vec<String>,
}

/// 분마다의 언더런(6엔진 합, 프레임)과 그 분의 RSS 최소·최대.
#[derive(Default, Clone)]
struct FullMinute {
    underrun: u64,
    rss_min: Option<u64>,
    rss_max: Option<u64>,
    commit_min: Option<u64>,
    commit_max: Option<u64>,
    /// 그 분의 페이지 폴트 수(소프트 + 하드).
    faults: u32,
    /// 그 가운데 디스크에서 읽어 온 것(하드).
    hard_faults: u32,
}

/// 언더런이 늘어난 1초 표본 하나.
#[derive(Clone)]
struct UnderrunEvent {
    sec: u32,
    engine: usize,
    frames: u64,
    /// 그때의 곡 위치(초, 음수 = 시작 전).
    song_pos_s: f32,
    /// 그 1초 동안 그 엔진의 음원 스레드가 밀린 크기(칸의 아래 끝 ms): 늦게 깸 · 도는 시간 · CPU 밖.
    stall_ms: [Option<u32>; 3],
    /// 그 1초의 프로세스 페이지 폴트(전체, 하드).
    faults: u32,
    hard_faults: u32,
}

/// 부하 도우미(측정용 — 음원 스레드가 밀리는 조건을 만든다). 켜면 리포트 머리에 적힌다.
/// - `SOAK_CPU_HOG=n`: 보통 우선순위로 쉬지 않고 도는 스레드 n개를 **다른 프로세스**로 띄운다(다른 앱이 CPU를 다 쓰는 PC).
/// - `SOAK_TRIM_SECS=s`: s초마다 이 프로세스의 작업 집합을 비운다(OS가 덜어 내는 것을 흉내 — 다시 만지면 가벼운 폴트).
/// - `SOAK_FEEDER_PRIO=0`: 음원 스레드 우선순위 올리기를 끈다(고치기 전과 견줄 때 — `feeder_prio_off`, 엔진을 띄우기 전에 적용).
struct Stress {
    hog: Option<std::process::Child>,
    hog_threads: u32,
    trim_secs: u32,
}

impl Stress {
    fn start(run_secs: f64) -> Stress {
        let num = |k: &str| std::env::var(k).ok().and_then(|v| v.trim().parse::<u32>().ok()).unwrap_or(0);
        let (hog_threads, trim_secs) = (num("SOAK_CPU_HOG"), num("SOAK_TRIM_SECS"));
        let hog = (hog_threads > 0).then(|| {
            std::process::Command::new(std::env::current_exe().unwrap())
                .args(["soak_hog", "--exact", "--ignored"])
                .env("SOAK_HOG_THREADS", hog_threads.to_string())
                .env("SOAK_HOG_SECS", format!("{:.0}", run_secs + 300.0))
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .expect("부하 도우미 프로세스")
        });
        Stress { hog, hog_threads, trim_secs }
    }

    fn label(&self) -> String {
        let mut v = Vec::new();
        if self.hog_threads > 0 {
            v.push(format!("다른 프로세스의 CPU 부하 스레드 {}개(보통 우선순위)", self.hog_threads));
        }
        if self.trim_secs > 0 {
            v.push(format!("작업 집합 비우기 {}초마다", self.trim_secs));
        }
        if feeder_prio_off() {
            v.push("음원 스레드 우선순위 올리기 끔".to_string());
        }
        v.join(" · ")
    }
}

fn feeder_prio_off() -> bool {
    std::env::var("SOAK_FEEDER_PRIO").is_ok_and(|v| v.trim() == "0")
}

impl Drop for Stress {
    fn drop(&mut self) {
        if let Some(mut c) = self.hog.take() {
            c.kill().ok();
            c.wait().ok();
        }
    }
}

/// 방송 탭의 연주자별 레벨 묶음 집계(탭 스레드 `band-mix-tap`이 쓴다 — RT 경로가 아니다).
#[derive(Default, Clone)]
struct LevelTally {
    /// 받은 묶음 수.
    bundles: u64,
    last_seq: Option<u32>,
    /// seq가 직전 + 1이 아닌 횟수(엔진 안에서 묶음을 잃거나 두 번 냈다).
    seq_breaks: u64,
    /// 유한하지 않거나 0..=1 밖인 값의 수.
    bad_values: u64,
    /// 연주자 6명이 다 실리지 않은 묶음 수.
    short: u64,
    /// 이 방에 없는 피어 ID가 실린 횟수.
    unknown: u64,
    /// 연주자별(0 = 내 입력 `peerId: null`, j = `p{j}`) 실린 횟수·레벨 합·최대.
    seen: [u64; PEERS],
    sum: [f64; PEERS],
    max: [f32; PEERS],
    last_at: Option<Instant>,
    /// 묶음 사이 간격의 최대(ms, 기대 100).
    gap_max_ms: f64,
}

impl LevelTally {
    fn add(&mut self, l: &MixLevels) {
        let now = Instant::now();
        if let Some(at) = self.last_at.replace(now) {
            self.gap_max_ms = self.gap_max_ms.max(now.duration_since(at).as_secs_f64() * 1000.0);
        }
        if self.last_seq.replace(l.seq).is_some_and(|prev| l.seq != prev.wrapping_add(1)) {
            self.seq_breaks += 1;
        }
        self.bundles += 1;
        let mut here = [false; PEERS];
        for x in &l.levels {
            let who = match x.peer_id.as_deref() {
                None => Some(0),
                Some(id) => id.strip_prefix('p').and_then(|n| n.parse::<usize>().ok()).filter(|j| (1..PEERS).contains(j)),
            };
            if !(x.level.is_finite() && (0.0..=1.0).contains(&x.level)) {
                self.bad_values += 1;
            }
            match who {
                // 같은 연주자가 한 묶음에 두 번 실리면 "모르는 항목"으로 센다
                Some(j) if !here[j] => {
                    here[j] = true;
                    self.seen[j] += 1;
                    if x.level.is_finite() {
                        self.sum[j] += x.level as f64;
                        self.max[j] = self.max[j].max(x.level);
                    }
                }
                _ => self.unknown += 1,
            }
        }
        if here.iter().any(|h| !h) {
            self.short += 1;
        }
    }

    /// 측정 구간 시작: 세던 값을 비운다. seq·시각은 잇는다(예열에서 측정으로 넘어가는 자리의 건너뜀·간격도 본다).
    fn restart(&mut self) {
        *self = LevelTally { last_seq: self.last_seq, last_at: self.last_at, ..Default::default() };
    }

    /// 연주자별 평균 레벨(실린 묶음 기준). 한 번도 안 실렸으면 0.
    fn means(&self) -> [f64; PEERS] {
        std::array::from_fn(|j| if self.seen[j] == 0 { 0.0 } else { self.sum[j] / self.seen[j] as f64 })
    }
}

struct FullReport {
    levels: LevelTally,
    song_secs: u64,
    songs: u32,
    engines: Vec<Follow>,
    minutes: Vec<FullMinute>,
    /// 마지막 표본의 커밋(바이트).
    commit_end: Option<u64>,
    underrun_events: Vec<UnderrunEvent>,
    tap_frames: u64,
    tap_nonzero: bool,
    rec: RecCheck,
    /// 켠 부하 도우미(없으면 빈 문자열).
    stress: String,
    /// p0의 엔진 스레드 우선순위 상태(워커 · 수신) — MMCSS 등록이 됐는지.
    thread_prio: String,
}

/// 측정 구간 동안의 전체 기능 상태(표본 수집).
struct FullRun {
    off_us: Vec<f64>,
    song_frames: u64,
    song_start_us: f64,
    songs: u32,
    engines: Vec<Follow>,
    /// 측정 시작 시 누적 값: (resyncs, underrun, late, speed_limited, clicks, late_clicks).
    base: Vec<[u64; 6]>,
    tap_frames: Arc<AtomicU64>,
    tap_nonzero: Arc<AtomicBool>,
    tap_frames0: u64,
    levels: Arc<Mutex<LevelTally>>,
    rec_dir: PathBuf,
    rec_started: Instant,
    dither: u64,
    sec: u32,
    minutes: Vec<FullMinute>,
    commit_end: Option<u64>,
    prev_faults: Option<u32>,
    prev_hard: Option<u32>,
    /// 직전 표본의 음원 스레드 밀림 누적(엔진별).
    feeder_prev: Vec<FeederDiag>,
    underrun_events: Vec<UnderrunEvent>,
    stress: Stress,
}

impl FullRun {
    /// 음원 적재·재생, 메트로놈, 방장 PA·방송 탭을 켠다(예열 전). 녹음은 `begin_measure`에서.
    fn setup(engines: &mut [Engine]) -> FullRun {
        let secs = song_secs();
        let frames = secs * 48_000;
        let stress = Stress::start(soak_minutes() * 60.0);
        let t = Instant::now();
        let stem = make_stem(frames);
        println!("  음원: {secs}초 × 6스템, 스템당 {:.1}MB(인코딩 {:.1}초)", stem.len() as f64 / 1e6, t.elapsed().as_secs_f64());
        for e in engines.iter() {
            let b = e.backing();
            b.begin("song", STEMS.map(|n| BackingStemInfo { name: n.into(), bytes: stem.len() as u64 }).to_vec(), frames).unwrap();
            for n in STEMS {
                b.load_stem("song", n, stem.clone()).unwrap();
            }
            b.commit("song").unwrap();
        }
        drop(stem);
        let off_us: Vec<f64> = engines.iter().map(|e| true_offset_us(&engines[0], e)).collect();
        let song_start_us = start_song(engines);

        // 공유 메트로놈: 방장이 계획을 세우고 나머지가 같은 계획을 p0 기준으로 받는다.
        let plan = engines[0]
            .set_metronome(MetronomeConfig { running: true, bpm: METRO_BPM, beats_per_bar: 4, start_us: None, bars: None, beat_unit: None, ref_peer_id: None })
            .unwrap();
        for e in &engines[1..] {
            e.set_metronome(MetronomeConfig {
                running: true,
                bpm: plan.bpm,
                beats_per_bar: plan.beats_per_bar,
                start_us: Some(plan.start_us),
                bars: None,
                beat_unit: None,
                ref_peer_id: Some("p0".into()),
            })
            .unwrap();
        }

        // 방장: 관객 PA 값을 개인 믹스와 다르게(탭이 내보내는 PA 버스가 개인 믹스와 다른 소리가 되게 — 버스 계산 자체는 늘 돈다) + 방송 탭.
        engines[0].controls().set_pa_local(0.8, false, -0.2);
        for j in 1..PEERS {
            engines[0].set_pa_gain(&format!("p{j}"), 0.5 + 0.1 * j as f32, false, Some(j as f32 / 3.0 - 1.0)).unwrap();
        }
        let (tap_frames, tap_nonzero) = (Arc::new(AtomicU64::new(0)), Arc::new(AtomicBool::new(false)));
        let (tf, tn) = (tap_frames.clone(), tap_nonzero.clone());
        // 앱과 같은 경로(`commands.rs` `engine_subscribe_mix` + `onLevels`): 믹스 청크와 연주자별 레벨 묶음을 같이 받는다. 레벨 없는
        // 옛 경로(`subscribe_mix`)는 PR마다 도는 `tests/loopback.rs`(`input_mute_silences_monitor_and_tap_but_keeps_meter`·
        // `audience_pa_mix_is_independent_of_personal_mix`·`performer_levels_follow_audience_pa_not_personal_mix`의 끝)와
        // `tests/record.rs`·`tests/backing.rs`가 덮는다.
        let levels = Arc::new(Mutex::new(LevelTally::default()));
        let lv = levels.clone();
        engines[0]
            .subscribe_mix_with_levels(
                Box::new(move |bytes| {
                    tf.fetch_add((bytes.len() / 8) as u64, Ordering::Relaxed);
                    if bytes.as_chunks::<4>().0.iter().any(|b| f32::from_le_bytes(*b).abs() > 1e-4) {
                        tn.store(true, Ordering::Relaxed);
                    }
                }),
                Some(Box::new(move |l: MixLevels| lv.lock().add(&l))),
            )
            .unwrap();

        FullRun {
            off_us,
            song_frames: frames,
            song_start_us,
            songs: 1,
            engines: vec![Follow::default(); engines.len()],
            base: Vec::new(),
            tap_frames,
            tap_nonzero,
            tap_frames0: 0,
            levels,
            rec_dir: rec_dir(),
            rec_started: Instant::now(),
            dither: 0x9e37_79b9_7f4a_7c15,
            sec: 0,
            minutes: Vec::new(),
            commit_end: None,
            prev_faults: None,
            prev_hard: None,
            feeder_prev: Vec::new(),
            underrun_events: Vec::new(),
            stress,
        }
    }

    /// 예열 뒤 측정 시작: 누적 값 기준을 잡고 방장이 녹음을 시작한다.
    fn begin_measure(&mut self, engines: &[Engine], s0: &[EngineStats]) {
        for (i, s) in s0.iter().enumerate() {
            let b = s.backing.as_ref().expect("음원 통계");
            assert!(b.synced && b.state == BackingState::Playing, "p{i} 음원이 재생 중이 아니다: {b:?}");
            assert!(s.metronome.synced, "p{i} 메트로놈 시간축이 없다");
            self.base.push([b.resyncs, b.underrun_frames, b.late_frames, b.speed_limited, s.metronome.clicks, s.metronome.late_clicks]);
        }
        for (f, e) in self.engines.iter_mut().zip(engines) {
            f.feeder0 = e.backing().diag().map(|d| d.feeder).unwrap_or_default();
            f.feeder = f.feeder0;
        }
        self.feeder_prev = self.engines.iter().map(|f| f.feeder0).collect();
        (self.prev_faults, self.prev_hard) = (mem_counters().map(|c| c.faults), hard_faults());
        // 믹스 프레임 기준과 레벨 집계를 같은 락 안에서 잡는다(탭 스레드는 청크 5개를 내고 나서 묶음을 낸다 — 그 사이에 끼어도
        // 어긋남은 묶음 하나 몫이다).
        {
            let mut lv = self.levels.lock();
            self.tap_frames0 = self.tap_frames.load(Ordering::Relaxed);
            lv.restart();
        }
        std::fs::create_dir_all(&self.rec_dir).unwrap();
        engines[0].record_start(RecordOptions { include_mix: true, name: Some("soak-full".into()), ..Default::default() }, &self.rec_dir).unwrap();
        self.rec_started = Instant::now();
    }

    /// 1초 표본. `stats`는 방금 읽은 엔진 통계(누적 값·CPU), 정렬은 시각을 맞대어 따로 읽는다.
    fn tick(&mut self, engines: &[Engine], stats: &[EngineStats], minute: usize) {
        // 음원 위치 오차. `playPosFrames`는 음원 스레드가 깰 때(10ms 남짓)마다, 그때까지 끝난 장치 콜백 기준으로 갱신된다 — 읽은
        // 값은 그만큼 묵은 값이라 오차가 톱니(0..−10여 ms)로 흔들린다. 그래서 1초 표본마다 `ALIGN_ROUNDS`번(≈ 1.5~2ms 간격, 음원
        // 스레드 주기보다 길게)을 읽어 **가장 덜 묵은 값(최대)**을 그 초의 값으로 쓴다. 남는 흔들림은 콜백 한 번(2.7ms) + 읽기 간격.
        let mut best: Vec<Option<(f32, f32, Option<f32>)>> = vec![None; engines.len()];
        let mut silent = vec![false; engines.len()];
        for round in 0..ALIGN_ROUNDS {
            for (i, e) in engines.iter().enumerate() {
                // 읽기 앞뒤 시각의 가운데를 읽은 때로 본다. 그 사이가 길면(스레드가 밀림) 버린다.
                let t_a = e.now_us();
                let b = e.backing().stats();
                let t_b = e.now_us();
                if t_b - t_a > 200.0 {
                    continue;
                }
                let now_ref = (t_a + t_b) / 2.0 + self.off_us[i];
                let settled = now_ref >= self.song_start_us + SONG_SETTLE_US;
                match b.as_ref().filter(|b| b.state == BackingState::Playing).and_then(|b| b.sync_error_ms.map(|err| (b, err))) {
                    Some((b, servo)) => {
                        let want = (now_ref - self.song_start_us) * 0.048;
                        if settled && b.start_us == Some(self.song_start_us) && want < (self.song_frames - 48_000) as f64 {
                            let err = ((b.play_pos_frames as f64 - want) / 48.0) as f32;
                            if best[i].is_none_or(|x| err > x.0) {
                                best[i] = Some((err, servo, b.speed_ppm));
                            }
                        }
                    }
                    // 곡이 끝난 것(다시 걸기 전)은 무음으로 세지 않는다.
                    None if round == 0 && settled && b.as_ref().is_none_or(|b| b.state != BackingState::Ended) => silent[i] = true,
                    None => {}
                }
            }
            self.dither ^= self.dither << 13;
            self.dither ^= self.dither >> 7;
            self.dither ^= self.dither << 17;
            std::thread::sleep(Duration::from_micros(1500 + self.dither % 500));
        }
        // 이 1초의 프로세스 페이지 폴트(전체·하드)
        let mem = mem_counters();
        let hard = hard_faults();
        let sec_faults = mem.zip(self.prev_faults).map_or(0, |(c, p)| c.faults.wrapping_sub(p));
        let sec_hard = hard.zip(self.prev_hard).map_or(0, |(h, p)| h.wrapping_sub(p));
        self.prev_hard = hard.or(self.prev_hard);
        for (i, s) in stats.iter().enumerate() {
            let f = &mut self.engines[i];
            let feeder = engines[i].backing().diag().map(|d| d.feeder).unwrap_or_default();
            let prev = std::mem::replace(&mut self.feeder_prev[i], feeder);
            f.feeder = feeder;
            f.lead_max_ms = f.lead_max_ms.max(engines[i].backing().lead_ms());
            if let Some((err, servo, speed)) = best[i] {
                Follow::at(&mut f.align, minute).push(err);
                f.servo_abs.push(servo.abs());
                f.speed.extend(speed);
            }
            f.not_sounding_secs += u32::from(silent[i]);
            let base = self.base[i];
            if let Some(b) = &s.backing {
                let before = f.underrun;
                (f.resyncs, f.underrun, f.late, f.speed_limited) =
                    (b.resyncs.saturating_sub(base[0]), b.underrun_frames.saturating_sub(base[1]), b.late_frames.saturating_sub(base[2]), b.speed_limited.saturating_sub(base[3]));
                let grew = f.underrun.saturating_sub(before);
                if grew > 0 {
                    while self.minutes.len() <= minute {
                        self.minutes.push(FullMinute::default());
                    }
                    self.minutes[minute].underrun += grew;
                    let song_pos_s = ((engines[i].now_us() + self.off_us[i] - self.song_start_us) / 1e6) as f32;
                    let stall_ms = [feeder.wake_late.top_ms_since(&prev.wake_late), feeder.tick.top_ms_since(&prev.tick), feeder.off_cpu.top_ms_since(&prev.off_cpu)];
                    self.underrun_events.push(UnderrunEvent { sec: self.sec, engine: i, frames: grew, song_pos_s, stall_ms, faults: sec_faults, hard_faults: sec_hard });
                }
            }
            if let Some(v) = s.cpu.backing_pct {
                f.backing_cpu.push(v);
            }
            if let Some(v) = s.cpu.worker_pct {
                f.worker_cpu.push(v);
            }
            let m = &s.metronome;
            (f.clicks, f.late_clicks) = (m.clicks.saturating_sub(base[4]), m.late_clicks.saturating_sub(base[5]));
            f.metro_synced_end = m.synced;
            if !m.synced {
                f.metro_unsynced_secs += 1;
            }
            if i > 0 {
                if let Some(est) = m.clock_offset_ms {
                    Follow::at(&mut f.clock, minute).push((est - self.off_us[i] / 1000.0) as f32);
                }
            }
        }
        while self.minutes.len() <= minute {
            self.minutes.push(FullMinute::default());
        }
        self.minutes[minute].hard_faults += sec_hard;
        if let Some(c) = mem {
            let m = &mut self.minutes[minute];
            m.rss_min = Some(m.rss_min.map_or(c.rss, |x| x.min(c.rss)));
            m.rss_max = Some(m.rss_max.map_or(c.rss, |x| x.max(c.rss)));
            m.commit_min = Some(m.commit_min.map_or(c.commit, |x| x.min(c.commit)));
            m.commit_max = Some(m.commit_max.map_or(c.commit, |x| x.max(c.commit)));
            m.faults += sec_faults;
            self.prev_faults = Some(c.faults);
            self.commit_end = Some(c.commit);
        }
        self.sec += 1;
        if self.stress.trim_secs > 0 && self.sec.is_multiple_of(self.stress.trim_secs) {
            trim_working_set();
        }
        // 곡이 끝나면 방장이 다시 건다(모든 엔진이 끝까지 낸 뒤).
        if engines.iter().all(|e| e.backing().stats().is_some_and(|b| b.state == BackingState::Ended)) {
            self.song_start_us = start_song(engines);
            self.songs += 1;
        }
    }

    /// 측정 끝: 녹음을 닫고 파일을 검사한다(엔진은 아직 돈다).
    fn finish(self, engines: &mut [Engine]) -> FullReport {
        let wall_s = self.rec_started.elapsed().as_secs_f64();
        let tp = engines[0].stats().thread_priority;
        let thread_prio = format!("워커 {:?} · 수신 {:?}", tp.worker, tp.net_recv);
        let sum = engines[0].recorder().lock().stop();
        let (tap_frames, levels) = {
            let lv = self.levels.lock();
            (self.tap_frames.load(Ordering::Relaxed) - self.tap_frames0, lv.clone())
        };
        engines[0].unsubscribe_mix();
        let rec = match sum {
            Ok(s) => check_recording(
                &RecSum {
                    folder: PathBuf::from(&s.folder),
                    duration_sec: s.duration_sec,
                    bytes: s.bytes,
                    dropped_frames: s.dropped_frames,
                    sample_rate: s.sample_rate,
                    error: s.error.clone(),
                    tracks: s.tracks.iter().map(|t| (t.kind, t.file.clone())).collect(),
                    markers_file: s.markers_file.clone(),
                },
                wall_s,
            ),
            Err(e) => RecCheck { wall_s, problems: vec![format!("녹음을 닫지 못했다: {e}")], ..Default::default() },
        };
        if keep_rec() {
            println!("  녹음 폴더를 남긴다: {}", self.rec_dir.display());
        } else {
            std::fs::remove_dir_all(&self.rec_dir).ok();
        }
        FullReport { levels, song_secs: self.song_frames / 48_000, songs: self.songs, engines: self.engines, minutes: self.minutes, commit_end: self.commit_end, underrun_events: self.underrun_events, tap_frames, tap_nonzero: self.tap_nonzero.load(Ordering::Relaxed), rec, stress: self.stress.label(), thread_prio }
    }
}

/// `engine_record_stop` 요약에서 검사에 쓰는 값(요약 형식은 시험 표면에 이름이 없다).
struct RecSum {
    folder: PathBuf,
    duration_sec: f64,
    bytes: u64,
    dropped_frames: u64,
    sample_rate: u32,
    error: Option<String>,
    /// (종류, 파일 이름)
    tracks: Vec<(TrackKind, String)>,
    markers_file: Option<String>,
}

/// 녹음 세션 폴더를 표준 파서(hound)로 다시 읽어 검사한다.
fn check_recording(sum: &RecSum, wall_s: f64) -> RecCheck {
    let mut c = RecCheck { wall_s, duration_s: sum.duration_sec, bytes: sum.bytes, dropped_frames: sum.dropped_frames, tracks: sum.tracks.len(), ..Default::default() };
    let p = &mut c.problems;
    if let Some(e) = &sum.error {
        p.push(format!("녹음 에러: {e}"));
    }
    let count = |k: TrackKind| sum.tracks.iter().filter(|t| t.0 == k).count();
    let kinds = (count(TrackKind::Local), count(TrackKind::Peer), count(TrackKind::Mix));
    if kinds != (1, PEERS - 1, 1) {
        p.push(format!("트랙 구성(내 입력, 피어, 믹스) {kinds:?} — 기대 (1, {}, 1)", PEERS - 1));
    }
    if sum.sample_rate != 48_000 {
        p.push(format!("샘플레이트 {}", sum.sample_rate));
    }
    let folder = &sum.folder;
    let want_frames = (sum.duration_sec * 48_000.0).round() as u64;
    for (_, file) in &sum.tracks {
        let path = folder.join(file);
        let mut r = match hound::WavReader::open(&path) {
            Ok(r) => r,
            Err(e) => {
                p.push(format!("{}: 열 수 없다 — {e}", file));
                continue;
            }
        };
        let spec = r.spec();
        if (spec.channels, spec.bits_per_sample, spec.sample_rate) != (2, 24, 48_000) {
            p.push(format!("{}: 형식 {spec:?}", file));
            continue;
        }
        let frames = r.duration() as u64;
        c.frames.push(frames);
        if frames != want_frames {
            p.push(format!("{}: {frames}프레임 — 요약 길이 {want_frames}프레임과 다르다", file));
        }
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        if size < frames * 6 || size > frames * 6 + 4096 {
            p.push(format!("{}: 파일 {size}바이트가 {frames}프레임(× 6바이트 + 헤더)과 맞지 않는다", file));
        }
        // 처음(1초 뒤부터)과 끝 5초에 소리가 있다 — 끝까지 실제 오디오가 쓰였다.
        let win = 5 * 48_000u64;
        for (name, at) in [("처음", 48_000u64), ("끝", frames.saturating_sub(win))] {
            if frames < win + 48_000 || r.seek(at as u32).is_err() {
                p.push(format!("{}: {name} 구간을 읽을 수 없다({frames}프레임)", file));
                continue;
            }
            let (mut sq, mut n, mut bad) = (0f64, 0u64, false);
            for v in r.samples::<i32>().take(win as usize * 2) {
                match v {
                    Ok(v) => {
                        let x = v as f64 / 8_388_607.0;
                        sq += x * x;
                        n += 1;
                    }
                    Err(_) => bad = true,
                }
            }
            let rms = (sq / n.max(1) as f64).sqrt();
            if bad || n != win * 2 || rms < 0.01 {
                p.push(format!("{}: {name} 5초 — 읽은 샘플 {n}, rms {rms:.4}{}", file, if bad { ", 읽기 오류" } else { "" }));
            }
        }
    }
    if c.frames.iter().any(|f| *f != c.frames[0]) {
        p.push(format!("트랙 길이가 서로 다르다: {:?}", c.frames));
    }
    let json_file = |name: &str| std::fs::read(folder.join(name)).ok().and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok());
    match json_file("session.json") {
        Some(v) => c.markers = v.get("markers").and_then(|m| m.as_u64()),
        None => p.push("session.json이 없거나 JSON이 아니다".into()),
    }
    match &sum.markers_file {
        Some(f) if json_file(f).is_none() => p.push(format!("{f}이 없거나 JSON이 아니다")),
        Some(_) => {}
        None => p.push("마커 파일이 없다".into()),
    }
    c
}

/// 전체 기능 판정에 쓰는 요약 값.
struct FullSummary {
    /// 분마다의 엔진 간 벌어짐(ms). 6엔진 모두 표본이 찬 분만.
    spread: Vec<Option<f64>>,
    spread_max: Option<f64>,
    /// 엔진별 끝 1분 − 첫 1분(ms).
    drift: Vec<Option<f64>>,
    clock_err_max: Option<f64>,
    clock_drift_max: Option<f64>,
    click_dev_pct: f64,
    tap_pct: f64,
    /// 레벨 묶음 수 / 기대(받은 믹스 청크 ÷ 5), %.
    level_pct: f64,
    /// 연주자 6명이 다 실린 묶음의 비율(%).
    level_full_pct: f64,
    /// 연주자별 평균 레벨의 최소.
    level_mean_min: f64,
    rec_len_dev_pct: f64,
    /// 온전한 측정 분 수와 그 가운데 정렬을 잰 분 수.
    full_minutes: usize,
    measured_minutes: usize,
    /// 곡을 건 횟수의 최소 기대.
    songs_min: u32,
}

/// 값이 있는 첫 분과 마지막 분.
fn first_last(v: &[Option<f64>]) -> Option<(f64, f64)> {
    let mut it = v.iter().flatten();
    let first = *it.next()?;
    Some((first, it.next_back().copied().unwrap_or(first)))
}

fn max_abs(v: impl Iterator<Item = f64>) -> Option<f64> {
    v.map(f64::abs).reduce(f64::max)
}

fn full_summary(f: &FullReport, elapsed_s: f64) -> FullSummary {
    let means: Vec<Vec<Option<f64>>> = f.engines.iter().map(|e| Follow::minute_means(&e.align)).collect();
    let minutes = means.iter().map(|m| m.len()).max().unwrap_or(0);
    let spread: Vec<Option<f64>> = (0..minutes)
        .map(|k| {
            let row: Option<Vec<f64>> = means.iter().map(|m| m.get(k).copied().flatten()).collect();
            row.map(|r| r.iter().cloned().fold(f64::MIN, f64::max) - r.iter().cloned().fold(f64::MAX, f64::min))
        })
        .collect();
    let clock: Vec<Vec<Option<f64>>> = f.engines[1..].iter().map(|e| Follow::minute_means(&e.clock)).collect();
    let want_clicks = elapsed_s * METRO_BPM / 60.0;
    let full_minutes = (elapsed_s / 60.0).floor() as usize;
    FullSummary {
        full_minutes,
        measured_minutes: spread.iter().take(full_minutes).flatten().count(),
        songs_min: ((elapsed_s / (f.song_secs as f64 + SONG_CYCLE_SLACK_S)).floor() as u32).max(1),
        spread_max: spread.iter().flatten().cloned().reduce(f64::max),
        spread,
        drift: means.iter().map(|m| first_last(m).map(|(a, b)| b - a)).collect(),
        clock_err_max: max_abs(clock.iter().flatten().flatten().copied()),
        clock_drift_max: max_abs(clock.iter().filter_map(|m| first_last(m).map(|(a, b)| b - a))),
        click_dev_pct: f.engines.iter().map(|e| (e.clicks as f64 / want_clicks - 1.0).abs() * 100.0).fold(0.0, f64::max),
        tap_pct: f.tap_frames as f64 / (elapsed_s * 48_000.0) * 100.0,
        // 믹스 청크(960프레임) 5개마다 묶음 하나. 받은 믹스를 분모로 둔다 — 탭 자체가 덜 온 것은 위 `tap_pct`가 따로 잡는다.
        level_pct: f.levels.bundles as f64 / (f.tap_frames as f64 / (960.0 * LEVEL_CHUNKS)).max(1.0) * 100.0,
        level_full_pct: (f.levels.bundles - f.levels.short) as f64 / f.levels.bundles.max(1) as f64 * 100.0,
        level_mean_min: f.levels.means().into_iter().fold(f64::MAX, f64::min),
        rec_len_dev_pct: (f.rec.duration_s / f.rec.wall_s.max(1e-9) - 1.0).abs() * 100.0,
    }
}

fn opt(v: Option<f64>, digits: usize) -> String {
    v.map(|x| format!("{x:.digits$}")).unwrap_or_else(|| "n/a".into())
}

/// 커밋(전용 메모리) 증가: 끝 − 측정 중 최소(MB). RSS 판정과 같은 꼴이다.
fn commit_growth_mb(f: &FullReport) -> Option<f64> {
    let min = f.minutes.iter().filter_map(|m| m.commit_min).min()?;
    Some(f.commit_end?.saturating_sub(min) as f64 / 1e6)
}

fn judge_full(f: &FullReport, elapsed_s: f64) -> Vec<Check> {
    let s = full_summary(f, elapsed_s);
    let drift_max = max_abs(s.drift.iter().flatten().copied());
    let all_drift = s.drift.iter().all(|d| d.is_some());
    let underrun: u64 = f.engines.iter().map(|e| e.underrun).sum();
    let underrun_pct = f.engines.iter().map(|e| e.underrun).max().unwrap_or(0) as f64 / (elapsed_s * 48_000.0).max(1.0) * 100.0;
    let commit_growth = commit_growth_mb(f);
    let measured_pct = s.measured_minutes as f64 / s.full_minutes.max(1) as f64 * 100.0;
    let list = |pick: fn(&Follow) -> Option<u32>| -> Vec<String> { f.engines.iter().enumerate().filter_map(|(i, e)| pick(e).map(|n| format!("p{i} {n}초"))).collect() };
    let unsynced = list(|e| (!e.metro_synced_end || e.metro_unsynced_secs > 0).then_some(e.metro_unsynced_secs));
    let silent = list(|e| (e.not_sounding_secs > 0).then_some(e.not_sounding_secs));
    let none_or = |v: &[String], none: &str| if v.is_empty() { none.to_string() } else { v.join(", ") };
    // 측정 실패(표본 없음)는 실패로 본다 — 조용히 건너뛰지 않는다.
    let le = |v: Option<f64>, lim: f64| Some(v.is_some_and(|x| x <= lim));
    vec![
        Check {
            item: "커밋 메모리 증가(끝 − 최소, MB) — 전체 기능은 RSS 대신 이것으로 판정",
            limit: format!("≤ {LIMIT_RSS_GROWTH_MB}"),
            value: commit_growth.map(|g| format!("{g:.1}")).unwrap_or_else(|| if cfg!(windows) { "n/a(측정 불가)".into() } else { "n/a(Windows 전용 계수, 판정 제외)".into() }),
            // 다른 전체 기능 항목처럼 측정 실패는 실패다. 계수가 없는 OS(Windows가 아님)에서만 판정에서 뺀다.
            pass: match commit_growth {
                Some(g) => Some(g <= LIMIT_RSS_GROWTH_MB),
                None => cfg!(windows).then_some(false),
            },
        },
        Check {
            item: "음원을 건 횟수(곡이 끝나면 다시 건다)",
            limit: format!("≥ {}", s.songs_min),
            value: f.songs.to_string(),
            pass: Some(f.songs >= s.songs_min),
        },
        Check {
            item: "음원 정렬을 잰 분(6엔진 모두 표본이 찬 분, 온전한 측정 분 대비 %)",
            limit: format!("≥ {LIMIT_BACKING_MEASURED_MIN_PCT}"),
            value: format!("{:.1} ({}/{}분)", measured_pct, s.measured_minutes, s.full_minutes),
            // 1분이 안 되는 실행은 잴 분이 없다 — 실패(조용히 건너뛰지 않는다).
            pass: Some(s.full_minutes > 0 && measured_pct >= LIMIT_BACKING_MEASURED_MIN_PCT),
        },
        Check { item: "음원 정렬: 엔진 간 벌어짐(분 평균, 최대 ms)", limit: format!("≤ {LIMIT_BACKING_SPREAD_MS}"), value: opt(s.spread_max, 3), pass: le(s.spread_max, LIMIT_BACKING_SPREAD_MS) },
        Check {
            item: "음원 정렬 누적: 끝 1분 − 첫 1분(엔진별 최대 절댓값, ms)",
            limit: format!("≤ {LIMIT_BACKING_DRIFT_MS}"),
            value: opt(drift_max, 3),
            pass: Some(all_drift && drift_max.is_some_and(|d| d <= LIMIT_BACKING_DRIFT_MS)),
        },
        Check {
            item: "음원 언더런(엔진별 최대, 재생 시간 대비 %)",
            limit: format!("{LIMIT_BACKING_UNDERRUN_PCT}"),
            value: format!("{underrun_pct:.4} (6엔진 합 {underrun}프레임)"),
            pass: Some(underrun_pct <= LIMIT_BACKING_UNDERRUN_PCT),
        },
        Check { item: "음원이 소리를 내지 않은 초(곡 사이 제외)", limit: "0".into(), value: none_or(&silent, "0"), pass: Some(silent.is_empty()) },
        Check { item: "기준 시계 추정 오차(분 평균, 최대 절댓값 ms)", limit: format!("≤ {LIMIT_CLOCK_ERR_MS}"), value: opt(s.clock_err_max, 3), pass: le(s.clock_err_max, LIMIT_CLOCK_ERR_MS) },
        Check { item: "기준 시계 추정 누적: 끝 − 처음(최대 절댓값 ms)", limit: format!("≤ {LIMIT_CLOCK_DRIFT_MS}"), value: opt(s.clock_drift_max, 3), pass: le(s.clock_drift_max, LIMIT_CLOCK_DRIFT_MS) },
        Check { item: "메트로놈 시간축 없음(synced=false)", limit: "없음".into(), value: none_or(&unsynced, "없음"), pass: Some(unsynced.is_empty()) },
        Check { item: "메트로놈 클릭 수 편차(엔진별 최대, %)", limit: format!("≤ {LIMIT_METRO_CLICK_DEV_PCT}"), value: format!("{:.2}", s.click_dev_pct), pass: Some(s.click_dev_pct <= LIMIT_METRO_CLICK_DEV_PCT) },
        Check {
            item: "방송 탭 프레임(기대 대비 %, 무음 아님)",
            limit: format!("≥ {LIMIT_TAP_MIN_PCT}"),
            value: format!("{:.3}{}", s.tap_pct, if f.tap_nonzero { "" } else { " · 무음" }),
            pass: Some(s.tap_pct >= LIMIT_TAP_MIN_PCT && s.tap_pct <= 101.0 && f.tap_nonzero),
        },
        Check {
            item: "연주자별 레벨 묶음 수(받은 믹스 청크 ÷ 5 대비 %) — 앱과 같은 방송 경로",
            limit: format!("≥ {LIMIT_LEVEL_MIN_PCT}"),
            value: format!("{:.3} ({}개, 간격 최대 {:.0}ms)", s.level_pct, f.levels.bundles, f.levels.gap_max_ms),
            // 위는 100% + 묶음 하나(측정 시작 자리의 어긋남) — 더 오면 창이 겹쳤다.
            pass: Some(s.level_pct >= LIMIT_LEVEL_MIN_PCT && f.levels.bundles as f64 <= f.tap_frames as f64 / (960.0 * LEVEL_CHUNKS) + 1.0),
        },
        Check {
            item: "레벨 묶음 사이 간격의 최대(ms) — 관람자 막대가 빠지는 500ms 미만",
            limit: format!("< {LIMIT_LEVEL_GAP_MAX_MS}"),
            value: format!("{:.0}", f.levels.gap_max_ms),
            pass: Some(f.levels.bundles > 1 && f.levels.gap_max_ms < LIMIT_LEVEL_GAP_MAX_MS),
        },
        Check {
            item: "레벨 묶음 seq 건너뜀 · 범위 밖 값(유한·0..1) · 모르는 연주자",
            limit: "0 · 0 · 0".into(),
            value: format!("{} · {} · {}", f.levels.seq_breaks, f.levels.bad_values, f.levels.unknown),
            pass: Some(f.levels.seq_breaks == 0 && f.levels.bad_values == 0 && f.levels.unknown == 0),
        },
        Check {
            item: "연주자 6명이 모두 실린 레벨 묶음(%)",
            limit: format!("≥ {LIMIT_LEVEL_FULL_MIN_PCT}"),
            value: format!("{:.3} (모자란 묶음 {})", s.level_full_pct, f.levels.short),
            pass: Some(f.levels.bundles > 0 && s.level_full_pct >= LIMIT_LEVEL_FULL_MIN_PCT),
        },
        Check {
            item: "연주자별 평균 레벨의 최소(관객 PA 뒤, 0..1)",
            limit: format!("≥ {LIMIT_LEVEL_MEAN_MIN}"),
            value: format!("{:.3}", s.level_mean_min),
            pass: Some(f.levels.bundles > 0 && s.level_mean_min >= LIMIT_LEVEL_MEAN_MIN),
        },
        Check { item: "녹음 버린 프레임", limit: "0".into(), value: f.rec.dropped_frames.to_string(), pass: Some(f.rec.dropped_frames == 0) },
        Check { item: "녹음 길이 − 벽시계(%)", limit: format!("≤ {LIMIT_REC_LEN_DEV_PCT}"), value: format!("{:.3}", s.rec_len_dev_pct), pass: Some(s.rec_len_dev_pct <= LIMIT_REC_LEN_DEV_PCT) },
        Check { item: "녹음 파일 무결성(7트랙)", limit: "문제 없음".into(), value: none_or(&f.rec.problems, "문제 없음"), pass: Some(f.rec.problems.is_empty()) },
    ]
}

fn render_full(md: &mut String, f: &FullReport, elapsed_s: f64) -> serde_json::Value {
    use std::fmt::Write;
    let s = full_summary(f, elapsed_s);
    let _ = writeln!(md, "\n## 전체 기능\n\n음원 {}초 × 6스템을 {}번 걸었다(6엔진, 기준 p0). 메트로놈 {METRO_BPM}BPM(6엔진). p0: 관객 PA + 방송 탭 + 녹음.\n", f.song_secs, f.songs);
    if !f.stress.is_empty() {
        let _ = writeln!(md, "**부하 도우미를 켠 측정이다(야간 판정용 실행이 아니다): {}.**\n", f.stress);
    }
    let _ = writeln!(md, "| 엔진 | 음원 위치 오차 평균 ms | 분 평균 최소~최대 ms | 끝−처음 ms | 서보 오차 절댓값 p50/p99/최대 ms | 속도 평균 ppm | 다시 맞춤 | 언더런 | 늦은 프레임 | 속도 한도 블록 | 음원 스레드 CPU % | 워커 CPU % | 시계 추정 오차 분 평균 최소~최대 ms | 클릭(늦음) |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
    let range = |v: &[f64]| if v.is_empty() { "n/a".to_string() } else { format!("{:+.3}~{:+.3}", v.iter().cloned().fold(f64::MAX, f64::min), v.iter().cloned().fold(f64::MIN, f64::max)) };
    let mut rows: Vec<serde_json::Value> = Vec::new();
    for (i, e) in f.engines.iter().enumerate() {
        let all: Vec<f32> = e.align.iter().flatten().copied().collect();
        let mm: Vec<f64> = Follow::minute_means(&e.align).into_iter().flatten().collect();
        let cm: Vec<f64> = Follow::minute_means(&e.clock).into_iter().flatten().collect();
        let servo = sorted(e.servo_abs.clone());
        let _ = writeln!(
            md,
            "| p{i} | {:+.3} | {} | {} | {:.3}/{:.3}/{:.3} | {:+.1} | {} | {} | {} | {} | {:.2} | {:.2} | {} | {}({}) |",
            mean(&all),
            range(&mm),
            s.drift[i].map(|d| format!("{d:+.3}")).unwrap_or_else(|| "n/a".into()),
            q(&servo, 0.5),
            q(&servo, 0.99),
            servo.last().cloned().unwrap_or(f32::NAN),
            mean(&e.speed),
            e.resyncs,
            e.underrun,
            e.late,
            e.speed_limited,
            mean(&e.backing_cpu),
            mean(&e.worker_cpu),
            if i == 0 { "기준".to_string() } else { range(&cm) },
            e.clicks,
            e.late_clicks
        );
        rows.push(json!({
            "engine": format!("p{i}"),
            "alignMeanMs": mean(&all),
            "alignMinuteMeansMs": Follow::minute_means(&e.align),
            "alignDriftMs": s.drift[i],
            "servoAbsMs": { "p50": q(&servo, 0.5), "p99": q(&servo, 0.99), "max": servo.last() },
            "speedMeanPpm": mean(&e.speed),
            "resyncs": e.resyncs,
            "underrunFrames": e.underrun,
            "lateFrames": e.late,
            "speedLimitedBlocks": e.speed_limited,
            "backingCpuPct1Core": mean(&e.backing_cpu),
            "workerCpuPct1Core": mean(&e.worker_cpu),
            "clockErrMinuteMeansMs": Follow::minute_means(&e.clock),
            "clicks": e.clicks,
            "lateClicks": e.late_clicks,
            "metronomeUnsyncedSeconds": e.metro_unsynced_secs,
            "notSoundingSeconds": e.not_sounding_secs,
        }));
    }
    // 음원 스레드 밀림(측정 구간): 칸별 횟수(측정 시작 뒤 증분)와 최대
    let edges: Vec<String> = std::iter::once("<1".to_string()).chain(STALL_BIN_EDGES_MS.iter().map(|e| format!("≥{e}"))).collect();
    let _ = writeln!(
        md,
        "\n### 음원 스레드(`band-backing`) 밀림\n\n늦게 깸 = 자겠다고 한 10ms보다 늦게 돌기 시작한 양(CPU를 못 받음) · 도는 시간 = 한 번 도는 벽시계 시간 · CPU 밖 = 그 가운데 CPU를 쓰지 않은 시간(선점·페이지 다시 읽기·락). \
         칸(ms): {}. 최대는 곡을 적재한 뒤(예열 포함) 값이다. 앞서 채운 양(0.1초)보다 길게 밀리면 언더런이 난다.\n\n| 엔진 | 돈 횟수 | 늦게 깸 ≥20ms 횟수 / 최대 ms | 도는 시간 ≥20ms 횟수 / 최대 ms | CPU 밖 ≥20ms 횟수 / 최대 ms | 가장 오래 돈 때의 CPU 밖 ms · 폴트 | 한 번 도는 동안 폴트 최대 | 앞서 채움 최대 ms |\n|---|---|---|---|---|---|---|---|",
        edges.join(" · ")
    );
    let since = |c: &StallHist, b: &StallHist| -> Vec<u32> { c.bins.iter().zip(&b.bins).map(|(x, y)| x.saturating_sub(*y)).collect() };
    let over20 = |v: &[u32]| v[5..].iter().sum::<u32>();
    let ms = |us: u64| us as f64 / 1000.0;
    for (i, (e, row)) in f.engines.iter().zip(rows.iter_mut()).enumerate() {
        let (c, b) = (&e.feeder, &e.feeder0);
        let (wl, tk, oc) = (since(&c.wake_late, &b.wake_late), since(&c.tick, &b.tick), since(&c.off_cpu, &b.off_cpu));
        let _ = writeln!(
            md,
            "| p{i} | {} | {} / {:.1} | {} / {:.1} | {} / {:.1} | {:.1} · {} | {} | {} |",
            c.ticks.saturating_sub(b.ticks),
            over20(&wl),
            ms(c.wake_late.max_us),
            over20(&tk),
            ms(c.tick.max_us),
            over20(&oc),
            ms(c.off_cpu.max_us),
            ms(c.worst_off_cpu_us),
            c.worst_faults,
            c.faults_max,
            e.lead_max_ms
        );
        row["feeder"] = json!({
            "ticks": c.ticks.saturating_sub(b.ticks),
            "binEdgesMs": STALL_BIN_EDGES_MS,
            "wakeLate": { "bins": wl, "maxMs": ms(c.wake_late.max_us) },
            "tick": { "bins": tk, "maxMs": ms(c.tick.max_us) },
            "offCpu": { "bins": oc, "maxMs": ms(c.off_cpu.max_us) },
            "worstTickOffCpuMs": ms(c.worst_off_cpu_us),
            "worstTickFaults": c.worst_faults,
            "tickFaultsMax": c.faults_max,
            "leadMaxMs": e.lead_max_ms,
        });
    }
    let _ = writeln!(md, "\n엔진 스레드 우선순위(p0): {}. 음원 스레드는 그보다 낮고 보통보다 높다(`THREAD_PRIORITY_HIGHEST` — 워커·수신이 Elevated(MMCSS 등록 실패)인 실행에서는 한 단계 아래 `ABOVE_NORMAL`){}.", f.thread_prio, if feeder_prio_off() { " — **이 실행은 끔**" } else { "" });
    let r = &f.rec;
    let _ = writeln!(md, "\n| 항목 | 값 |\n|---|---|");
    let _ = writeln!(md, "| 방송 탭 프레임(기대 대비) | {} ({:.3}%) |", f.tap_frames, s.tap_pct);
    let lv = &f.levels;
    let lv_means = lv.means();
    let per = |v: &dyn Fn(usize) -> String| (0..PEERS).map(|j| format!("p{j} {}", v(j))).collect::<Vec<_>>().join(" · ");
    let _ = writeln!(md, "| 연주자별 레벨 묶음(기대 대비) / 간격 최대 | {} ({:.3}%) / {:.0}ms |", lv.bundles, s.level_pct, lv.gap_max_ms);
    let _ = writeln!(md, "| 레벨 seq 건너뜀 / 범위 밖 값 / 모르는 연주자 / 6명이 안 찬 묶음 | {} / {} / {} / {} |", lv.seq_breaks, lv.bad_values, lv.unknown, lv.short);
    let _ = writeln!(md, "| 연주자별 평균 레벨(p0 = 내 입력) | {} |", per(&|j| format!("{:.3}", lv_means[j])));
    let _ = writeln!(md, "| 연주자별 최대 레벨 | {} |", per(&|j| format!("{:.3}", lv.max[j])));
    let _ = writeln!(md, "| 녹음 길이 / 벽시계 (초) | {:.2} / {:.2} |", r.duration_s, r.wall_s);
    let _ = writeln!(md, "| 녹음 크기 / 트랙 / 버린 프레임 / 마커 구간 | {:.1}MB / {} / {} / {} |", r.bytes as f64 / 1e6, r.tracks, r.dropped_frames, r.markers.map(|m| m.to_string()).unwrap_or_else(|| "n/a".into()));
    let _ = writeln!(md, "| 녹음 파일 문제 | {} |", if r.problems.is_empty() { "없음".to_string() } else { r.problems.join(" / ") });
    let _ = writeln!(md, "\n### 음원 정렬 분 단위(위치 오차 분 평균 ms, 표본 {MIN_BUCKET}개 미만인 분은 —)\n\n| 분 | p0 | p1 | p2 | p3 | p4 | p5 | 벌어짐 |\n|---|---|---|---|---|---|---|---|");
    let means: Vec<Vec<Option<f64>>> = f.engines.iter().map(|e| Follow::minute_means(&e.align)).collect();
    let cell = |v: Option<f64>| v.map(|x| format!("{x:+.3}")).unwrap_or_else(|| "—".into());
    for (k, sp) in s.spread.iter().enumerate() {
        let cols: Vec<String> = means.iter().map(|m| cell(m.get(k).copied().flatten())).collect();
        let _ = writeln!(md, "| {k} | {} | {} |", cols.join(" | "), sp.map(|x| format!("{x:.3}")).unwrap_or_else(|| "—".into()));
    }
    let _ = writeln!(md, "\n### 음원 언더런·RSS 분 단위\n\n| 분 | 언더런 프레임(6엔진 합) | RSS 최소~최대 MB | 커밋 최소~최대 MB | 페이지 폴트 | 그 가운데 디스크에서 읽음 |\n|---|---|---|---|---|---|");
    for (k, m) in f.minutes.iter().enumerate() {
        let _ = writeln!(md, "| {k} | {} | {}~{} | {}~{} | {} | {} |", m.underrun, mb(m.rss_min), mb(m.rss_max), mb(m.commit_min), mb(m.commit_max), m.faults, m.hard_faults);
    }
    if !f.underrun_events.is_empty() {
        const SHOWN: usize = 120;
        let _ = writeln!(md, "\n### 음원 언더런이 난 초({}개 중 처음 {}개)\n\n| 측정 초 | 엔진 | 프레임(ms) | 곡 위치 s | 그 초의 밀림(칸 아래 끝 ms): 늦게 깸 / 도는 시간 / CPU 밖 | 그 초의 페이지 폴트(디스크) |\n|---|---|---|---|---|---|", f.underrun_events.len(), f.underrun_events.len().min(SHOWN));
        let st = |v: Option<u32>| v.map(|x| x.to_string()).unwrap_or_else(|| "—".into());
        for ev in f.underrun_events.iter().take(SHOWN) {
            let _ = writeln!(md, "| {} | p{} | {} ({:.1}) | {:.1} | {} / {} / {} | {} ({}) |", ev.sec, ev.engine, ev.frames, ev.frames as f64 / 48.0, ev.song_pos_s, st(ev.stall_ms[0]), st(ev.stall_ms[1]), st(ev.stall_ms[2]), ev.faults, ev.hard_faults);
        }
    }
    json!({
        "minutes": f.minutes.iter().map(|m| json!({ "underrunFrames": m.underrun, "rssMinBytes": m.rss_min, "rssMaxBytes": m.rss_max, "commitMinBytes": m.commit_min, "commitMaxBytes": m.commit_max, "pageFaults": m.faults, "hardFaults": m.hard_faults })).collect::<Vec<_>>(),
        "underrunEvents": f.underrun_events.iter().map(|ev| json!({ "sec": ev.sec, "engine": ev.engine, "frames": ev.frames, "songPosS": ev.song_pos_s, "wakeLateMs": ev.stall_ms[0], "tickMs": ev.stall_ms[1], "offCpuMs": ev.stall_ms[2], "pageFaults": ev.faults, "hardFaults": ev.hard_faults })).collect::<Vec<_>>(),
        "commitGrowthMb": commit_growth_mb(f),
        "stress": f.stress,
        "threadPriority": f.thread_prio,
        "feederPriorityRaised": !feeder_prio_off(),
        "songSecs": f.song_secs,
        "songs": f.songs,
        "backingSpreadMs": { "max": s.spread_max, "perMinute": s.spread },
        "clockErrMs": { "maxAbs": s.clock_err_max, "driftMaxAbs": s.clock_drift_max },
        "metronomeClickDevPct": s.click_dev_pct,
        "tap": { "frames": f.tap_frames, "pctOfExpected": s.tap_pct, "nonSilent": f.tap_nonzero },
        "levels": {
            "bundles": lv.bundles, "pctOfExpected": s.level_pct, "gapMaxMs": lv.gap_max_ms, "seqBreaks": lv.seq_breaks,
            "badValues": lv.bad_values, "unknownPerformers": lv.unknown, "shortBundles": lv.short, "fullPct": s.level_full_pct,
            "meanByPerformer": lv_means, "maxByPerformer": lv.max, "seenByPerformer": lv.seen,
        },
        "recording": {
            "durationS": r.duration_s, "wallS": r.wall_s, "bytes": r.bytes, "tracks": r.tracks, "trackFrames": r.frames,
            "droppedFrames": r.dropped_frames, "markers": r.markers, "problems": r.problems,
        },
        "engines": rows,
    })
}

fn run(preset: Preset) {
    let _g = SOAK_LOCK.lock();
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        PANICKED.store(true, Ordering::SeqCst);
        prev(info);
    }));
    PANICKED.store(false, Ordering::SeqCst);

    let minutes = soak_minutes();
    let frames_per_s = 1000.0 / preset.cfg.frame_ms as f64;
    println!("soak {} — {} 분, {}", preset.id, minutes, preset.label);

    let _rec_guard = preset.full.then(|| RecDirGuard(rec_dir()));
    set_feeder_promotion(!feeder_prio_off());
    // 멈춤 감지(`sys::stall`): 가짜 장치 스레드가 늦게 깼는지 / 콜백이 오래 걸렸는지와, 엔진과 무관한 감시 스레드. 판정에는 쓰지
    // 않는다 — 은닉·레벨 간격 판정이 떨어졌을 때 그것이 가짜 장치·러너가 멈춘 탓인지 리포트에서 바로 가르는 용도다.
    let stall_origin = Instant::now();
    let device_logs: Vec<Arc<DeviceStallLog>> = (0..PEERS).map(|_| DeviceStallLog::new(stall_origin, DEFAULT_THRESHOLD)).collect();
    let watch = StallWatch::start(stall_origin, DEFAULT_THRESHOLD, false);
    let mut engines: Vec<Engine> = (0..PEERS)
        .map(|i| {
            Engine::start(preset.cfg.clone(), Arc::new(backend(i, device_logs[i].clone())), Arc::new(MixControls::default()), Some((format!("p{i}"), test_net())))
                .unwrap()
        })
        .collect();
    let t_start = Instant::now();
    for (i, e) in engines.iter().enumerate() {
        for (j, o) in engines.iter().enumerate() {
            if i != j {
                e.add_peer(format!("p{j}"), &with_candidate(o.descriptor().unwrap(), addr(o))).unwrap();
            }
        }
    }
    while !engines.iter().all(|e| {
        let s = e.stats();
        s.peers.len() == PEERS - 1 && s.peers.iter().all(|p| p.state == PeerStateKind::Connected)
    }) {
        assert!(t_start.elapsed() < Duration::from_secs(30), "풀메시 연결 실패");
        std::thread::sleep(Duration::from_millis(50));
    }
    let connect_s = t_start.elapsed().as_secs_f64();
    let mut full = preset.full.then(|| FullRun::setup(&mut engines));
    std::thread::sleep(WARMUP);

    // 측정 시작 기준
    let s0: Vec<EngineStats> = engines.iter().map(|e| e.stats()).collect();
    let xr0: Vec<u64> = s0.iter().map(|s| s.xruns).collect();
    let se0: u64 = s0.iter().map(|s| s.stream_errors as u64).sum();
    let mut links: Vec<Vec<Link>> = s0
        .iter()
        .map(|s| {
            s.peers
                .iter()
                .map(|p| Link {
                    peer_id: p.peer_id.clone(),
                    was_connected: true,
                    concealed0: p.concealed,
                    late0: p.late,
                    concealed1: p.concealed,
                    late1: p.late,
                    ..Default::default()
                })
                .collect()
        })
        .collect();
    if let Some(f) = full.as_mut() {
        f.begin_measure(&engines, &s0);
    }
    let rss_start = rss_bytes();
    let mut rss_max = rss_start;
    let mut rss_min = rss_start;
    let (pc0, tsc0) = (process_cycles(), tsc_now());
    let (mut pc_prev, mut tsc_prev) = (pc0, tsc0);

    let dur = Duration::from_secs_f64(minutes * 60.0);
    let t0 = Instant::now();
    watch.arm();
    let stall_ns = |i: Instant| i.saturating_duration_since(stall_origin).as_nanos() as u64;
    let mut worker_stalls: Vec<Stall> = Vec::new();
    let mut wake_seen = [0f32; PEERS];
    let mut next = t0 + TICK;
    let mut ticks = 0u32;
    let mut late_ticks = 0u32;
    let mut send_q_p99 = Vec::new();
    let mut send_q_max = 0f32;
    let mut worker_pct = Vec::new();
    let mut cb_p99_us = Vec::new();
    let mut cb_max_us = 0f32;
    let mut node_cpu_tick = Vec::new();
    let mut timeline: Vec<Minute> = Vec::new();
    let mut xr_minute_prev: u64 = xr0.iter().sum();
    let mut last: Vec<EngineStats> = s0;

    while t0.elapsed() < dur && !PANICKED.load(Ordering::SeqCst) {
        let now = Instant::now();
        if next > now {
            std::thread::sleep(next - now);
        } else if now - next > TICK / 2 {
            late_ticks += 1;
        }
        next += TICK;
        let stats: Vec<EngineStats> = engines.iter().map(|e| e.stats()).collect();
        let (pc, tsc) = (process_cycles(), tsc_now());
        let node = cycle_pct(pc, pc_prev, tsc, tsc_prev).map(|p| p / PEERS as f32 / 4.0);
        (pc_prev, tsc_prev) = (pc, tsc);
        let rss = rss_bytes();
        if let (Some(r), Some(m)) = (rss, rss_max) {
            rss_max = Some(r.max(m));
        }
        if let (Some(r), Some(m)) = (rss, rss_min) {
            rss_min = Some(r.min(m));
        }
        ticks += 1;

        let minute_idx = ((ticks - 1) / 60) as usize;
        while timeline.len() <= minute_idx {
            timeline.push(Minute::default());
        }
        let m = &mut timeline[minute_idx];
        if let Some(n) = node {
            node_cpu_tick.push(n);
            m.node_cpu.push(n);
        }
        m.rss = rss;

        for (i, s) in stats.iter().enumerate() {
            if let Some(sq) = &s.send_queue {
                if sq.packets > 0 {
                    send_q_p99.push(sq.p99_ms);
                    send_q_max = send_q_max.max(sq.max_ms);
                }
            }
            if let Some(w) = s.cpu.worker_pct {
                worker_pct.push(w);
            }
            // 워커가 늦게 깬 최대: 2초 창 값이라 같은 값이 두 번 읽힌다(한 번만 적는다)
            let wake = s.cpu.worker_wake_max_us;
            if wake != wake_seen[i] {
                wake_seen[i] = wake;
                if Duration::from_secs_f64(wake as f64 / 1e6) >= DEFAULT_THRESHOLD {
                    let end = stall_ns(Instant::now());
                    worker_stalls.push(Stall::in_window(format!("worker{i}"), StallKind::WorkerWake, end.saturating_sub(WORKER_WINDOW_NS), end, (wake as f64 * 1000.0) as u64));
                }
            }
            if s.cpu.callbacks > 0 {
                cb_p99_us.push(s.cpu.callback_p99_us);
                cb_max_us = cb_max_us.max(s.cpu.callback_max_us);
            }
            for l in links[i].iter_mut() {
                let Some(p) = s.peers.iter().find(|p| p.peer_id == l.peer_id) else {
                    // 피어가 목록에서 사라짐 = 이탈로 센다
                    l.off_secs += 1;
                    if l.was_connected {
                        l.off_events += 1;
                    }
                    l.was_connected = false;
                    continue;
                };
                let connected = p.state == PeerStateKind::Connected;
                if !connected {
                    l.off_secs += 1;
                    if l.was_connected {
                        l.off_events += 1;
                    }
                }
                l.was_connected = connected;
                l.concealed1 = p.concealed;
                l.late1 = p.late;
                l.conceal_win_max = l.conceal_win_max.max(p.conceal_pct);
                l.loss_max = l.loss_max.max(p.loss_pct);
                l.buffer.push(p.buffer_ms);
                l.target.push(p.target_ms);
                if p.playout_ms > 0.0 {
                    l.playout.push(p.playout_ms);
                }
                l.max_corr_cents = l.max_corr_cents.max(p.max_corr_cents);
                m.conceal_win.push(p.conceal_pct);
                m.buffer.push(p.buffer_ms);
            }
        }
        if let Some(f) = full.as_mut() {
            f.tick(&engines, &stats, minute_idx);
        }
        let xr_now: u64 = stats.iter().map(|s| s.xruns).sum();
        m.xruns += xr_now - xr_minute_prev;
        xr_minute_prev = xr_now;
        last = stats;

        if ticks.is_multiple_of(60) {
            let off: u32 = links.iter().flatten().map(|l| l.off_secs).sum();
            println!(
                "  {:>4.0}분: 은닉(5초 창) 최대 {:.2}% · 버퍼 p50 {:.2}ms · CPU(1명, 4코어) {:.2}% · xrun {} · 이탈 {}초 · RSS {:.1}MB",
                t0.elapsed().as_secs_f64() / 60.0,
                timeline[minute_idx].conceal_win.iter().cloned().fold(0.0, f32::max),
                q(&sorted(timeline[minute_idx].buffer.clone()), 0.5),
                node.unwrap_or(f32::NAN),
                xr_now - xr0.iter().sum::<u64>(),
                off,
                rss.unwrap_or(0) as f64 / 1e6
            );
        }
    }
    let elapsed_s = t0.elapsed().as_secs_f64();
    let watched = watch.finish();
    let stall_t0_ns = stall_ns(t0);
    let mut all_stalls: Vec<Stall> = device_logs.iter().enumerate().flat_map(|(i, l)| l.stalls(&format!("dev{i}"))).collect();
    all_stalls.extend(watched.stalls);
    all_stalls.extend(worker_stalls);
    all_stalls.retain(|s| s.end_ns >= stall_t0_ns);
    let device_max = device_logs.iter().map(|l| l.max_us()).fold((0, 0), |a, b| (a.0.max(b.0), a.1.max(b.1)));
    let (pc1, tsc1) = (process_cycles(), tsc_now());
    let node_cpu_total = cycle_pct(pc1, pc0, tsc1, tsc0).map(|p| p / PEERS as f32 / 4.0).unwrap_or(f32::NAN);
    let rss_end = rss_bytes();
    let not_running: Vec<String> = last.iter().enumerate().filter(|(_, s)| !s.running).map(|(i, _)| format!("p{i}")).collect();
    let full = full.map(|f| f.finish(&mut engines));

    let report = Report {
        preset: preset.id,
        label: preset.label,
        minutes,
        elapsed_s,
        connect_s,
        ticks,
        late_ticks,
        xruns_warmup: xr0.iter().sum(),
        xruns: last.iter().zip(&xr0).map(|(s, x)| s.xruns - x).collect(),
        stream_errors: last.iter().map(|s| s.stream_errors as u64).sum::<u64>() - se0,
        links,
        send_q_p99,
        send_q_max,
        worker_pct,
        cb_p99_us,
        cb_max_us,
        node_cpu_tick,
        node_cpu_total,
        rss_start,
        rss_end,
        rss_max,
        rss_min,
        timeline,
        panicked: PANICKED.load(Ordering::SeqCst),
        not_running,
        full,
        stalls: incidents(all_stalls, STALL_SLACK, false, &watched.os),
        stall_t0_ns,
        stall_os: watched.os,
        stall_max_us: (device_max.0, device_max.1, watched.max_us.0),
    };
    for mut e in engines {
        e.stop();
    }
    let _ = std::panic::take_hook();

    let (md, js) = render(&report, frames_per_s);
    let dir = out_dir();
    std::fs::create_dir_all(&dir).unwrap();
    let stem = format!("soak-{}-{}min", report.preset, fmt_minutes(minutes));
    let md_path = dir.join(format!("{stem}.md"));
    std::fs::write(&md_path, &md).unwrap();
    std::fs::write(dir.join(format!("{stem}.json")), serde_json::to_string_pretty(&js).unwrap()).unwrap();
    println!("\n{md}\n리포트: {}", md_path.display());

    // 판정(P1-14b): 기준은 `LIMIT_*` 상수, 표는 리포트 맨 위에도 있다. 리포트를 먼저 쓰고 실패시킨다.
    let failed: Vec<String> = judge(&report, frames_per_s)
        .into_iter()
        .filter(|c| c.pass == Some(false))
        .map(|c| format!("{} — 기준 {}, 값 {}", c.item, c.limit, c.value))
        .collect();
    assert!(failed.is_empty(), "soak 회귀 판정 실패:\n  {}{}", failed.join("\n  "), stall_note(&report));
}

/// 판정이 떨어졌을 때 덧붙이는 말: 이 실행에 멈춤 사건이 있었으면 무엇이었는지(엔진 쪽인지, 코어와 프로세스가 놀던 사이의 일인지,
/// 가를 값이 없는지 바로 보이게).
fn stall_note(r: &Report) -> String {
    if r.stalls.is_empty() {
        return String::new();
    }
    let lines: Vec<String> = r.stalls.iter().filter(|i| i.cause != Cause::WatchOnly).take(8).map(|i| format!("  {}", stall_line(i, r))).collect();
    let (engine, idle, unknown) = stall_counts(r);
    format!(
        "\n멈춤 사건 {}번(엔진 쪽 {engine} · 코어와 프로세스가 놀던 사이 {idle} · 가르지 못함 {unknown}) — 은닉·레벨 간격이 그 탓인지 리포트의 \"멈춤 사건\" 절을 볼 것:\n{}",
        r.stalls.len(),
        lines.join("\n")
    )
}

/// (엔진 쪽, 코어와 프로세스가 놀던 사이, 가르지 못함) 멈춤 사건 수. 엔진 쪽 = 콜백이 오래 걸렸거나 워커만 늦게 깬 것. 감시
/// 스레드만 밀린 사건은 세지 않는다.
fn stall_counts(r: &Report) -> (usize, usize, usize) {
    let n = |side: Side| r.stalls.iter().filter(|i| i.side == side).count();
    (n(Side::Engine), n(Side::IdleSystem), n(Side::Unknown))
}

/// 사건 한 줄 + 그 사이의 OS 값(프로세스 CPU, 가장 덜 논 코어의 유휴 비율).
fn stall_line(i: &Incident, r: &Report) -> String {
    let slack = STALL_SLACK.as_nanos() as u64;
    let os: Vec<String> = r
        .stall_os
        .iter()
        .filter(|g| g.start_ns <= i.end_ns + slack && g.start_ns + g.len_ns + slack >= i.start_ns)
        .map(|g| {
            let cpu = g.process_cpu_pct.map_or("?".into(), |p| format!("{p:.0}%"));
            let idle = g.idle_pct_per_cpu.iter().copied().reduce(f32::min).map_or("?".into(), |p| format!("{p:.0}%"));
            format!("프로세스 CPU {cpu} · 코어 유휴 최소 {idle}")
        })
        .collect();
    let os = if os.is_empty() { "OS 값 없음".to_string() } else { os.join(" / ") };
    format!("{} — {os}", describe(i, r.stall_t0_ns))
}

/// 판정 표 한 줄. `pass == None`은 판정 제외(측정만).
struct Check {
    item: &'static str,
    limit: String,
    value: String,
    pass: Option<bool>,
}

/// 전체 은닉률(%): 30쌍 누적 은닉 프레임 / (측정 시간 × 프레임률 × 30).
fn conceal_all_pct(r: &Report, frames_per_s: f64) -> f64 {
    let frames = r.elapsed_s * frames_per_s;
    let links = r.links.iter().flatten();
    let n = links.clone().count() as f64;
    links.map(|l| (l.concealed1 - l.concealed0) as f64).sum::<f64>() / (frames * n) * 100.0
}

fn conceal_win_max(r: &Report) -> f32 {
    r.links.iter().flatten().map(|l| l.conceal_win_max).fold(0.0, f32::max)
}

fn judge(r: &Report, frames_per_s: f64) -> Vec<Check> {
    let off: Vec<String> = r
        .links
        .iter()
        .enumerate()
        .flat_map(|(i, ls)| ls.iter().filter(|l| l.off_secs > 0).map(move |l| format!("p{i}→{} {}회 {}초", l.peer_id, l.off_events, l.off_secs)))
        .collect();
    let conceal = conceal_all_pct(r, frames_per_s);
    let win = conceal_win_max(r);
    let rss_growth = match (r.rss_end, r.rss_min) {
        (Some(e), Some(m)) => Some(e.saturating_sub(m) as f64 / 1e6),
        _ => None,
    };
    let xr: u64 = r.xruns.iter().sum();
    let mut checks = vec![
        Check {
            item: "피어 상태 이탈(Connected 아님, 30쌍)",
            limit: "0".into(),
            value: if off.is_empty() { "0".into() } else { off.join(", ") },
            pass: Some(off.is_empty()),
        },
        Check { item: "패닉", limit: "없음".into(), value: if r.panicked { "있음".into() } else { "없음".into() }, pass: Some(!r.panicked) },
        Check {
            item: "정지한 엔진",
            limit: "없음".into(),
            value: if r.not_running.is_empty() { "없음".into() } else { r.not_running.join(", ") },
            pass: Some(r.not_running.is_empty()),
        },
        Check {
            item: "CPU 연주자 1명 몫(4코어 %, 전체 평균)",
            limit: format!("≤ {LIMIT_NODE_CPU_PCT}"),
            value: format!("{:.2}", r.node_cpu_total),
            // NaN(측정 실패)이면 실패 — GOAL 2-3의 핵심 수치를 조용히 건너뛰지 않는다.
            pass: Some(r.node_cpu_total <= LIMIT_NODE_CPU_PCT),
        },
        Check { item: "은닉률 전체(%)", limit: format!("≤ {LIMIT_CONCEAL_ALL_PCT}"), value: format!("{conceal:.3}"), pass: Some(conceal <= LIMIT_CONCEAL_ALL_PCT) },
        Check { item: "은닉률 5초 창 최대(전 쌍, %)", limit: format!("≤ {LIMIT_CONCEAL_WIN_PCT}"), value: format!("{win:.2}"), pass: Some(win <= LIMIT_CONCEAL_WIN_PCT) },
        Check {
            item: "RSS 증가(끝 − 최소, MB)",
            limit: if r.full.is_some() { "판정 제외(커밋으로 판정)".into() } else { format!("≤ {LIMIT_RSS_GROWTH_MB}") },
            value: rss_growth.map(|g| format!("{g:.1}")).unwrap_or_else(|| "n/a(측정 불가, 판정 제외)".into()),
            // 전체 기능은 커밋으로 판정한다(`judge_full`) — 작업 집합은 OS가 덜어 냈다 되돌리는 음원 데이터가 대부분이라 누수 지표가 못 된다.
            pass: if r.full.is_some() { None } else { rss_growth.map(|g| g <= LIMIT_RSS_GROWTH_MB) },
        },
        Check { item: "xrun(6엔진 합)", limit: "판정 제외(가짜 장치)".into(), value: xr.to_string(), pass: None },
        Check {
            item: "멈춤 사건(스레드가 100 ms 넘게 멈춤): 엔진 쪽 / 코어와 프로세스가 놀던 사이 / 가르지 못함",
            limit: "판정 제외(아래 \"멈춤 사건\")".into(),
            value: format!("{} / {} / {}", stall_counts(r).0, stall_counts(r).1, stall_counts(r).2),
            pass: None,
        },
    ];
    if let Some(f) = &r.full {
        checks.extend(judge_full(f, r.elapsed_s));
    }
    checks
}

fn fmt_minutes(m: f64) -> String {
    if m.fract() == 0.0 {
        format!("{m:.0}")
    } else {
        format!("{m}")
    }
}

fn mb(b: Option<u64>) -> String {
    b.map(|b| format!("{:.1}", b as f64 / 1e6)).unwrap_or_else(|| "n/a".into())
}

fn render(r: &Report, frames_per_s: f64) -> (String, serde_json::Value) {
    let frames = r.elapsed_s * frames_per_s;
    let link_rows: Vec<(usize, &Link, f64, f64)> = r
        .links
        .iter()
        .enumerate()
        .flat_map(|(i, ls)| {
            ls.iter().map(move |l| {
                let c = (l.concealed1 - l.concealed0) as f64;
                (i, l, c, (l.late1 - l.late0) as f64)
            })
        })
        .collect();
    let conceal_all_pct = conceal_all_pct(r, frames_per_s);
    let conceal_win_max = conceal_win_max(r);
    let checks = judge(r, frames_per_s);
    let all_pass = checks.iter().all(|c| c.pass != Some(false));
    let per_link_pct: Vec<f32> = link_rows.iter().map(|(_, _, c, _)| (c / frames * 100.0) as f32).collect();
    let per_link_sorted = sorted(per_link_pct.clone());
    let all_buffer = sorted(r.links.iter().flatten().flat_map(|l| l.buffer.iter().cloned()).collect());
    let all_playout = sorted(r.links.iter().flatten().flat_map(|l| l.playout.iter().cloned()).collect());
    let send_q = sorted(r.send_q_p99.clone());
    let node_tick = sorted(r.node_cpu_tick.clone());
    let worker = sorted(r.worker_pct.clone());
    let cb = sorted(r.cb_p99_us.clone());
    let off_secs: u32 = r.links.iter().flatten().map(|l| l.off_secs).sum();
    let off_events: u32 = r.links.iter().flatten().map(|l| l.off_events).sum();
    let xr_total: u64 = r.xruns.iter().sum();

    let mut md = String::new();
    use std::fmt::Write;
    let _ = writeln!(md, "# soak — {} ({} 분)\n", r.label, fmt_minutes(r.minutes));
    let _ = writeln!(
        md,
        "6엔진 풀메시(127.0.0.1 UDP), 가짜 장치(클럭 −50..+50ppm, 기상 지연 0..300µs), 실제 시계. 측정 {:.1}초({}회 표본, 늦은 표본 {}), 연결 {:.2}초 + 예열 {}초 제외.\n",
        r.elapsed_s,
        r.ticks,
        r.late_ticks,
        r.connect_s,
        WARMUP.as_secs()
    );
    let _ = writeln!(md, "## 회귀 판정: {}\n", if all_pass { "통과" } else { "**실패**" });
    let _ = writeln!(md, "| 항목 | 기준 | 값 | 통과 |\n|---|---|---|---|");
    for c in &checks {
        let mark = match c.pass {
            Some(true) => "✅",
            Some(false) => "❌",
            None => "—",
        };
        let _ = writeln!(md, "| {} | {} | {} | {mark} |", c.item, c.limit, c.value);
    }
    if !r.stalls.is_empty() {
        let _ = writeln!(
            md,
            "\n## 멈춤 사건\n\n가짜 장치 스레드·감시 스레드·워커가 {} ms 넘게 멈춘 때(측정 시작부터). 대괄호 안은 모양과 쪽이다. `Engine`(`EngineCallback`·`WorkerOnly`)은 엔진 쪽을 볼 것. `IdleSystem`은 자는 스레드들이 같이 늦게 깬 사이 모든 코어가 놀았고 이 프로세스도 CPU를 거의 쓰지 않았다는 뜻이다 — 엔진의 스레드가 CPU를 붙잡은 것은 아니지만, 무엇이 깨우기를 늦췄는지는 말하지 않는다. `Unknown`은 가를 값이 없다(엔진의 다른 스레드가 장치 스레드를 민 것일 수 있다) — **엔진 탓이 아니라고 읽지 않는다.** 어느 것도 판정에서 빼지 않는다.\n",
            DEFAULT_THRESHOLD.as_millis()
        );
        // 감시 스레드(보통 우선순위)만 밀린 사건은 소리와 무관해 수만 적는다(JSON에는 다 있다)
        let shown: Vec<&Incident> = r.stalls.iter().filter(|i| i.cause != Cause::WatchOnly).collect();
        for i in shown.iter().take(40) {
            let _ = writeln!(md, "- {}", stall_line(i, r));
        }
        if shown.len() > 40 {
            let _ = writeln!(md, "- … 그 밖 {}번", shown.len() - 40);
        }
        let watch_only = r.stalls.len() - shown.len();
        if watch_only > 0 {
            let longest = r.stalls.iter().filter(|i| i.cause == Cause::WatchOnly).map(|i| i.max_len_ns).max().unwrap_or(0);
            let _ = writeln!(md, "- 감시 스레드만 멈춘 사건(`WatchOnly` — 장치·워커는 제때 돌았다) {watch_only}번, 최대 {:.0}ms", longest as f64 / 1e6);
        }
    }
    let _ = writeln!(md, "\n## 측정값\n\n| 항목 | 값 |\n|---|---|");
    let _ = writeln!(
        md,
        "| 멈춤 감시: 장치 스레드가 늦게 깬 최대 / 콜백 한 번 최대(둘은 예열·엔진 시작 구간 포함) / 감시 스레드 간격 최대(주기 10 ms 포함) (ms) | {:.1} / {:.1} / {:.1} |",
        r.stall_max_us.0 as f64 / 1e3,
        r.stall_max_us.1 as f64 / 1e3,
        r.stall_max_us.2 as f64 / 1e3
    );
    let _ = writeln!(md, "| 피어 상태 이탈(Connected 아님, 30쌍 합) | {off_events}회 · {off_secs}초 |");
    let _ = writeln!(md, "| 패닉 / 정지한 엔진 | {} / {:?} |", r.panicked, r.not_running);
    let _ = writeln!(md, "| xrun(측정 구간, 6엔진 합 / 엔진별) | {xr_total} / {:?} (예열까지 {}) |", r.xruns, r.xruns_warmup);
    let _ = writeln!(md, "| 스트림 에러(측정 구간) | {} |", r.stream_errors);
    let _ = writeln!(
        md,
        "| 은닉률 전체(누적 은닉 프레임 / 재생 프레임) | {:.3}% |",
        conceal_all_pct
    );
    let _ = writeln!(
        md,
        "| 은닉률 피어 쌍별 p50 / 최대 | {:.3}% / {:.3}% |",
        q(&per_link_sorted, 0.5),
        per_link_sorted.last().cloned().unwrap_or(f32::NAN)
    );
    let _ = writeln!(
        md,
        "| 은닉률 5초 창 최대(전 쌍) | {:.2}% |",
        conceal_win_max
    );
    let _ = writeln!(md, "| 버퍼 지연 p50 / p99 / 최대 (ms) | {:.2} / {:.2} / {:.2} |", q(&all_buffer, 0.5), q(&all_buffer, 0.99), all_buffer.last().cloned().unwrap_or(f32::NAN));
    let _ = writeln!(md, "| 재생 지연(playout) p50 / p99 (ms) | {:.2} / {:.2} |", q(&all_playout, 0.5), q(&all_playout, 0.99));
    let _ = writeln!(md, "| 송신 큐 지연: 2초 창 p99의 p50 / p99, 최대 (ms) | {:.3} / {:.3}, {:.3} |", q(&send_q, 0.5), q(&send_q, 0.99), r.send_q_max);
    let _ = writeln!(
        md,
        "| 프로세스 CPU 연주자 1명 몫(4코어 기준 %) 전체 평균 / 1초 p50 / p99 / 최대 | **{:.2}** / {:.2} / {:.2} / {:.2} |",
        r.node_cpu_total,
        q(&node_tick, 0.5),
        q(&node_tick, 0.99),
        node_tick.last().cloned().unwrap_or(f32::NAN)
    );
    let _ = writeln!(md, "| 워커 CPU(1코어 %) p50 / p99 | {:.2} / {:.2} |", q(&worker, 0.5), q(&worker, 0.99));
    let _ = writeln!(md, "| 출력 콜백 p99(µs) p50 / p99, 최대 | {:.0} / {:.0}, {:.0} |", q(&cb, 0.5), q(&cb, 0.99), r.cb_max_us);
    let _ = writeln!(md, "| RSS 처음 / 끝 / 최소 / 최대 (MB) | {} / {} / {} / {} |", mb(r.rss_start), mb(r.rss_end), mb(r.rss_min), mb(r.rss_max));

    let _ = writeln!(md, "\n## 피어 쌍별\n\n| 쌍 | 이탈 회/초 | 은닉 % | 늦은 패킷 | 5초 창 은닉 최대 % | 손실 최대 % | 버퍼 p50/p99 ms | 목표 p50 ms | 보정 최대 cent |\n|---|---|---|---|---|---|---|---|---|");
    for ((i, l, _, late), pct) in link_rows.iter().zip(&per_link_pct) {
        let b = sorted(l.buffer.clone());
        let t = sorted(l.target.clone());
        let _ = writeln!(
            md,
            "| p{i}→{} | {}/{} | {:.3} | {} | {:.2} | {:.2} | {:.2}/{:.2} | {:.2} | {:.2} |",
            l.peer_id,
            l.off_events,
            l.off_secs,
            pct,
            late,
            l.conceal_win_max,
            l.loss_max,
            q(&b, 0.5),
            q(&b, 0.99),
            q(&t, 0.5),
            l.max_corr_cents
        );
    }
    let _ = writeln!(md, "\n## 분 단위 추이\n\n| 분 | 5초 창 은닉 최대 % | 버퍼 p50 ms | CPU 1명 몫 평균 % | xrun | RSS MB |\n|---|---|---|---|---|---|");
    for (k, m) in r.timeline.iter().enumerate() {
        let b = sorted(m.buffer.clone());
        let cpu = if m.node_cpu.is_empty() { f32::NAN } else { m.node_cpu.iter().sum::<f32>() / m.node_cpu.len() as f32 };
        let _ = writeln!(
            md,
            "| {k} | {:.2} | {:.2} | {:.2} | {} | {} |",
            m.conceal_win.iter().cloned().fold(0.0, f32::max),
            q(&b, 0.5),
            cpu,
            m.xruns,
            mb(m.rss)
        );
    }

    let full_js = r.full.as_ref().map(|f| render_full(&mut md, f, r.elapsed_s));

    let js = json!({
        "full": full_js,
        "preset": r.preset,
        "label": r.label,
        "minutes": r.minutes,
        "elapsedS": r.elapsed_s,
        "connectS": r.connect_s,
        "warmupS": WARMUP.as_secs(),
        "ticks": r.ticks,
        "lateTicks": r.late_ticks,
        "panicked": r.panicked,
        "notRunning": r.not_running,
        "peerStateExcursions": { "events": off_events, "seconds": off_secs },
        "xruns": { "total": xr_total, "perEngine": r.xruns, "untilWarmupEnd": r.xruns_warmup },
        "stall": {
            "thresholdMs": DEFAULT_THRESHOLD.as_millis() as u64,
            "maxUs": { "deviceWake": r.stall_max_us.0, "callbackExec": r.stall_max_us.1, "watchSleep": r.stall_max_us.2 },
            "engineIncidents": stall_counts(r).0,
            "idleSystemIncidents": stall_counts(r).1,
            "unknownIncidents": stall_counts(r).2,
            "os": r.stall_os,
            // 시각은 측정 시작부터 초(`measureStartNs`를 뺀 값), 길이는 ns
            "measureStartNs": r.stall_t0_ns,
            "incidents": r.stalls,
        },
        "streamErrors": r.stream_errors,
        "concealPct": {
            "overall": conceal_all_pct,
            "perLinkP50": q(&per_link_sorted, 0.5),
            "perLinkMax": per_link_sorted.last(),
            "window5sMax": conceal_win_max,
        },
        "bufferMs": { "p50": q(&all_buffer, 0.5), "p99": q(&all_buffer, 0.99), "max": all_buffer.last() },
        "playoutMs": { "p50": q(&all_playout, 0.5), "p99": q(&all_playout, 0.99) },
        "sendQueueMs": { "p99P50": q(&send_q, 0.5), "p99P99": q(&send_q, 0.99), "max": r.send_q_max },
        "nodeCpuPct4Core": { "mean": r.node_cpu_total, "tickP50": q(&node_tick, 0.5), "tickP99": q(&node_tick, 0.99), "tickMax": node_tick.last() },
        "workerPct1Core": { "p50": q(&worker, 0.5), "p99": q(&worker, 0.99) },
        "callbackP99Us": { "p50": q(&cb, 0.5), "p99": q(&cb, 0.99), "max": r.cb_max_us },
        "rssBytes": { "start": r.rss_start, "end": r.rss_end, "max": r.rss_max, "min": r.rss_min },
        "verdict": {
            "pass": all_pass,
            "checks": checks.iter().map(|c| json!({ "item": c.item, "limit": c.limit, "value": c.value, "pass": c.pass })).collect::<Vec<_>>(),
        },
        "links": link_rows.iter().zip(&per_link_pct).map(|((i, l, _, late), pct)| {
            let b = sorted(l.buffer.clone());
            json!({
                "from": format!("p{i}"),
                "to": l.peer_id,
                "offEvents": l.off_events,
                "offSeconds": l.off_secs,
                "concealPct": pct,
                "late": late,
                "concealWindowMaxPct": l.conceal_win_max,
                "lossMaxPct": l.loss_max,
                "bufferP50Ms": q(&b, 0.5),
                "bufferP99Ms": q(&b, 0.99),
                "maxCorrCents": l.max_corr_cents,
            })
        }).collect::<Vec<_>>(),
        "timeline": r.timeline.iter().enumerate().map(|(k, m)| json!({
            "minute": k,
            "concealWindowMaxPct": m.conceal_win.iter().cloned().fold(0.0, f32::max),
            "bufferP50Ms": q(&sorted(m.buffer.clone()), 0.5),
            "nodeCpuPct4Core": if m.node_cpu.is_empty() { None } else { Some(m.node_cpu.iter().sum::<f32>() / m.node_cpu.len() as f32) },
            "xruns": m.xruns,
            "rssBytes": m.rss,
        })).collect::<Vec<_>>(),
    });
    (md, js)
}

#[test]
#[ignore = "soak(야간 회귀 판정, 기본 60분): SOAK_MINUTES=3 cargo test --release --test soak soak_balanced -- --ignored --nocapture"]
fn soak_balanced() {
    run(preset_balanced());
}

#[test]
#[ignore = "soak(야간 회귀 판정, 기본 60분): SOAK_MINUTES=3 cargo test --release --test soak soak_ultra_low -- --ignored --nocapture"]
fn soak_ultra_low() {
    run(preset_ultra_low());
}

/// 부하 도우미(`Stress`): 보통 우선순위로 쉬지 않고 도는 스레드 `SOAK_HOG_THREADS`개를 `SOAK_HOG_SECS`초 돌린다. `soak_full`이
/// `SOAK_CPU_HOG`를 받으면 이 시험을 자식 프로세스로 띄우고 끝날 때 죽인다. 혼자 돌리면(값 없음) 아무것도 하지 않는다.
#[test]
#[ignore = "soak_full의 부하 도우미(SOAK_CPU_HOG) — 따로 돌리지 않는다"]
fn soak_hog() {
    let num = |k: &str| std::env::var(k).ok().and_then(|v| v.trim().parse::<u64>().ok()).unwrap_or(0);
    let until = Instant::now() + Duration::from_secs(num("SOAK_HOG_SECS"));
    let threads: Vec<_> = (0..num("SOAK_HOG_THREADS"))
        .map(|_| {
            std::thread::spawn(move || {
                let mut x = 1u64;
                while Instant::now() < until {
                    for _ in 0..1_000_000 {
                        x = std::hint::black_box(x.wrapping_mul(6364136223846793005).wrapping_add(1));
                    }
                }
            })
        })
        .collect();
    for t in threads {
        t.join().ok();
    }
}

#[test]
#[ignore = "soak 전체 기능(야간 회귀 판정, 기본 60분 — 녹음 약 7.3GB): SOAK_MINUTES=5 cargo test --release --test soak soak_full -- --ignored --nocapture"]
fn soak_full() {
    run(preset_full());
}
