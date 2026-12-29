//! 입→귀 총 지연 예산표(GOAL 1-2, GOAL-COVERAGE "새 빈틈" ③) — `loopback::est_latency_budget_table`(GOAL 1-1)의 짝.
//!
//! 앱이 멤버마다 보여 주는 추정(`client/src/features/room/earLatency.ts` `estimateEarLatencyMs`)은 이 표의 **"모델 밖 포함" 값과 같은 정의**다
//! (코덱 지연 = `PeerStats.remoteCodecDelayMs`, 보내는 쪽 입력 리샘플러 = `remoteInputBufferMs`에 포함, 받는 쪽 출력 리샘플러 =
//! `EngineStats.resampler.outDelayMs`). 표의 "앱 표시" 칸은 그 항들을 뺀 값 — 코덱·리샘플러를 넣기 전의 앱 표시이고 래칫이 보는 값이다:
//!
//! ```text
//! 입→귀 = RTT/2 + 상대 입력 장치 버퍼 + 상대 송신 프레임 + 내 재생 지연(playoutMs)
//!   상대 입력 장치 버퍼 = 입력 콜백 프레임 / 장치 레이트      (`PeerStats.remoteInputBufferMs` — Ping 입력 버퍼 블록, startup.rs)
//!   상대 송신 프레임     = 프레임 샘플 / 48k                  (`PeerStats.remoteFrameMs` — 받은 Audio 헤더)
//!   playoutMs           = 벽시계 버퍼 지연 + 출력 장치 버퍼   (`PeerStats.playoutMs` = `wall_buffer_ms` + out_ms, report.rs)
//! ```
//!
//! 벽시계 버퍼 지연(지터 버퍼 + 소스 링)만 식으로 나오지 않는다 — 가상 시간 하네스(`run_multi`: 실제 지터 버퍼·워커 공급·출력 콜백)를
//! **안정 회선**(GOAL 1절 정의: 유선, 망 지터 0~1 ms — `tune_stable_line_buffer_within_goal`과 같은 값)에서 30초 돌려 끝의
//! `wall_buffer_ms`를 쓴다(앱이 보여 주는 바로 그 값). 편도 망 지연(RTT/2)은 일정한 값이라 지터 버퍼를 바꾸지 않으므로 식으로 더한다.
//! 양쪽이 같은 구성이라고 본다(상대 입력·프레임 = 내 구성).
//!
//! 판정: GOAL 1-2는 "같은 도시(RTT ≤ 10ms) ≤ 25ms, 국내 원거리(RTT ≤ 30ms) ≤ 40ms"다. GOAL 1-1이 이름을 적은 저지연 구성
//! (ASIO 128/2.5ms, WASAPI 독점 + 2.5ms 프레임)과 그보다 빠른 초저지연 프리셋의 ASIO 64는 **반드시** 지켜야 한다(넘으면 실패).
//! 그 밖의 구성(기본 프리셋·공유 모드·폴백·44.1kHz)은 표에 "충족"·"초과"로 적고, 지금 값보다 나빠지지 않는다는 래칫과 "충족/초과가
//! 바뀌지 않았다"는 단언만 건다 — 초과 행은 목표를 바꾸지 않고 **[결정] 필요**로 남긴다(조용한 통과가 아니다). 초과가 풀리면
//! 단언이 깨져 행을 고치게 된다.
//!
//! 위 식(버퍼·프레임·재생 지연)에 **없지만 값을 아는 것**은 표의 "모델 밖" 칸에 적고 **판정 값에 더한다**(#381 L2 — 앱은 이제 이 값까지
//! 더해 보인다): Opus 코덱 지연(인코더 lookahead — 균형·안정 프리셋, 엔진과 같은 `RESTRICTED_LOWDELAY` 인코더에서
//! 읽는다)과 리샘플러 필터 지연(장치가 48kHz가 아닐 때). 그래서 표에는 값이 둘이다 — "앱 표시"(래칫이 보는 값)와 "모델 밖 포함"
//! (GOAL 1-2 예산과 견주는 값, 여유도 이 값으로 적는다).
//! 값을 모르는 것(어느 쪽에도 없다): 드라이버가 숨긴 장치 지연, 상대 워커 주기·인코딩·송신 큐(보통 1ms 미만), RTT/2의 대칭 가정.
//! 실회선 값은 에코 측정(`EchoReport.mouthToEarMs`)이 기준이고 [사람] 확인이다 — 이 표는 "예산상 되는가"만 가른다.
//!
//! 실행(표 출력): `cargo test -p band-engine --test sim ear_latency_budget_table -- --nocapture`

use band_dsp::config::ResampleQuality;
use band_dsp::resample::filter_delay_ms;

use super::tune::{run_multi, MultiSim, NetPeer};

/// GOAL 1-2 예산: (RTT ms, 입→귀 상한 ms).
const BUDGETS: [(f32, f32); 2] = [(10.0, 25.0), (30.0, 40.0)];
/// 래칫 여유(ms): 하네스는 결정적이지만 지터 버퍼 튜닝을 조금 고쳐도 표를 다시 쓰지 않게.
const RATCHET_TOL_MS: f32 = 0.5;

#[derive(Clone, Copy)]
enum Judge {
    /// GOAL이 지켜야 한다고 한 구성: 두 예산 가운데 하나라도 넘으면 실패.
    Must,
    /// 참고·알려진 값: (RTT 10ms에서의 앱 표시 값, RTT 10/30ms에서 "모델 밖 포함" 값이 넘는가). 값은 래칫(이보다 `RATCHET_TOL_MS` 넘게
    /// 나빠지면 실패), 충족/초과가 바뀌면 실패(행을 고칠 것).
    /// 안정 프리셋 행은 벽시계 버퍼가 프리셋의 지터 최소(20ms)에 눌려 있어, 지터 버퍼 목표가 그 바닥 아래에서 나빠지는 것은 이 래칫에
    /// 보이지 않는다(바닥이 값을 정한다) — 그런 퇴행은 바닥이 없는 초저지연·균형 행이 잡는다.
    Known { at_rtt10_ms: f32, over: [bool; 2] },
}

/// 프리셋의 코덱(클라이언트 `ENGINE_PRESETS`): 초저지연은 PCM16(코덱 지연 없음), 균형·안정은 Opus.
#[derive(Clone, Copy, PartialEq)]
enum Codec {
    Pcm16,
    Opus,
}

/// Opus 코덱 지연(ms): 엔진 인코더(`band_dsp::codec::Encoder` — 48kHz, `Application::LowDelay` = RESTRICTED_LOWDELAY)와 같은 설정의
/// 인코더가 알려 주는 lookahead. 디코더는 지연을 더하지 않는다.
fn opus_delay_ms() -> f32 {
    let mut enc = opus::Encoder::new(48_000, opus::Channels::Mono, opus::Application::LowDelay).expect("Opus 인코더");
    let ms = enc.get_lookahead().expect("Opus lookahead") as f32 / 48.0;
    // 앱 표시가 쓰는 값(`PeerStats.remoteCodecDelayMs`)과 같아야 표와 화면이 같은 정의다
    assert_eq!(ms, band_dsp::codec::codec_delay_ms(true), "엔진이 보고하는 Opus 코덱 지연");
    ms
}

struct Row {
    label: &'static str,
    /// 장치 레이트(입·출력 같음).
    rate: u32,
    /// 입·출력 콜백 프레임(장치 레이트 기준).
    in_buf: usize,
    out_buf: usize,
    frame_ms: f32,
    /// 프리셋의 지터 버퍼 한계(ms)와 코덱.
    preset: Preset,
    judge: Judge,
}

type Preset = ((f32, f32), Codec);

/// 프리셋(클라이언트 `ENGINE_PRESETS`): 초저지연 64·2.5ms·0..40, 균형 128·5ms·0..80, 안정 256·10ms·20..150. 프로필은 기본 0.5.
/// 장치 주기 가정은 `est_latency_budget_table`과 같다: ASIO는 요청 버퍼 그대로, WASAPI 독점은 최소 주기 3ms(144), IAudioClient3
/// 저지연 공유는 2.67ms(128), cpal 공유 폴백은 10ms(48k 480 / 44.1k 441). 프리셋 버퍼가 그보다 크면 프리셋 버퍼.
fn rows() -> Vec<Row> {
    const ULTRA: Preset = ((0.0, 40.0), Codec::Pcm16);
    const BAL: Preset = ((0.0, 80.0), Codec::Opus);
    const STABLE: Preset = ((20.0, 150.0), Codec::Opus);
    let known = |at_rtt10_ms: f32, over: [bool; 2]| Judge::Known { at_rtt10_ms, over };
    vec![
        Row { label: "ASIO 128 / 2.5ms (GOAL 1-1 구성)", rate: 48_000, in_buf: 128, out_buf: 128, frame_ms: 2.5, preset: ULTRA, judge: Judge::Must },
        Row { label: "초저지연 · ASIO 64 / 2.5ms", rate: 48_000, in_buf: 64, out_buf: 64, frame_ms: 2.5, preset: ULTRA, judge: Judge::Must },
        Row { label: "초저지연 · WASAPI 독점 3ms(144) / 2.5ms (권장 설정)", rate: 48_000, in_buf: 144, out_buf: 144, frame_ms: 2.5, preset: ULTRA, judge: Judge::Must },
        Row { label: "균형(기본 프리셋) · ASIO 128 / 5ms", rate: 48_000, in_buf: 128, out_buf: 128, frame_ms: 5.0, preset: BAL, judge: known(KNOWN[0], OVER[0]) },
        Row { label: "균형 · WASAPI 독점 3ms(144) / 5ms (권장 설정 + 기본 프리셋)", rate: 48_000, in_buf: 144, out_buf: 144, frame_ms: 5.0, preset: BAL, judge: known(KNOWN[1], OVER[1]) },
        Row { label: "균형 · IAudioClient3 공유 2.67ms(128) / 5ms (앱 기본 드라이버)", rate: 48_000, in_buf: 128, out_buf: 128, frame_ms: 5.0, preset: BAL, judge: known(KNOWN[2], OVER[2]) },
        Row { label: "초저지연 · cpal 공유 폴백 10ms(480) / 2.5ms", rate: 48_000, in_buf: 480, out_buf: 480, frame_ms: 2.5, preset: ULTRA, judge: known(KNOWN[3], OVER[3]) },
        Row { label: "균형 · cpal 공유 폴백 10ms(480) / 5ms", rate: 48_000, in_buf: 480, out_buf: 480, frame_ms: 5.0, preset: BAL, judge: known(KNOWN[4], OVER[4]) },
        Row { label: "균형 · cpal 공유 폴백 44.1k 10ms(441) / 5ms", rate: 44_100, in_buf: 441, out_buf: 441, frame_ms: 5.0, preset: BAL, judge: known(KNOWN[5], OVER[5]) },
        Row { label: "안정 · WASAPI 독점 256 / 10ms", rate: 48_000, in_buf: 256, out_buf: 256, frame_ms: 10.0, preset: STABLE, judge: known(KNOWN[6], OVER[6]) },
        Row { label: "안정 · cpal 공유 폴백 10ms(480) / 10ms", rate: 48_000, in_buf: 480, out_buf: 480, frame_ms: 10.0, preset: STABLE, judge: known(KNOWN[7], OVER[7]) },
        Row { label: "안정 · cpal 공유 폴백 44.1k 10ms(441) / 10ms (1-1 est 32.75ms 행)", rate: 44_100, in_buf: 441, out_buf: 441, frame_ms: 10.0, preset: STABLE, judge: known(KNOWN[8], OVER[8]) },
    ]
}

/// 항마다 못 박은 행(RTT 10ms): (label 앞부분, [RTT/2, 입력 버퍼, 입력 리샘플러, 프레임, 코덱, 벽시계 버퍼, 출력 버퍼, 출력 리샘플러], 합 = 모델 밖 포함 값).
/// 화면(`estimateEarLatencyMs`)이 더하는 항과 하나씩 짝이다: RTT/2 · `remoteInputBufferMs`(입력 버퍼 + 입력 리샘플러) · `remoteFrameMs` ·
/// `remoteCodecDelayMs` · `playoutMs`(벽시계 버퍼 + 출력 버퍼) · `resampler.outDelayMs`. 44.1kHz 고음질 리샘플러는 입력 69/48 = 1.44, 출력 58/44.1 = 1.32ms.
const PINNED: [(&str, [f32; 8], f32); 2] = [
    ("균형(기본 프리셋) · ASIO 128 / 5ms", [5.0, 2.67, 0.0, 5.0, 2.5, 6.08, 2.67, 0.0], 23.92),
    ("균형 · cpal 공유 폴백 44.1k 10ms(441) / 5ms", [5.0, 10.0, 1.44, 5.0, 2.5, 8.90, 10.0, 1.32], 44.15),
];

/// 참고 행의 지금 값(RTT 10ms의 앱 표시 값, ms)과 충족/초과("모델 밖 포함" 값 기준) — 표를 처음 낸 2026-12-29 값. 순서는 `rows()`의 `known(..)` 순서.
const KNOWN: [f32; 9] = [21.42, 22.00, 21.42, 38.31, 38.90, 38.90, 46.12, 54.88, 54.88];
const OVER: [[bool; 2]; 9] = [[false, false], [false, false], [false, false], [true, true], [true, true], [true, true], [true, true], [true, true], [true, true]];

struct Out {
    in_ms: f32,
    out_ms: f32,
    wall_ms: f32,
    buffer_med_ms: f32,
    target_ms: f32,
    /// 모델 밖: 리샘플러 필터 지연(보내는 쪽 입력 단계 + 받는 쪽 출력 단계, ms).
    resampler_ms: f32,
    /// 모델 밖: 코덱 지연(Opus lookahead, ms — PCM16이면 0).
    codec_ms: f32,
}

impl Out {
    /// 앱 표시와 같은 식(`estimateEarLatencyMs`).
    fn ear_ms(&self, r: &Row, rtt_ms: f32) -> f32 {
        rtt_ms / 2.0 + self.in_ms + r.frame_ms + self.wall_ms + self.out_ms
    }
    /// 앱 표시에 없지만 값을 아는 지연(코덱 + 리샘플러).
    fn outside_ms(&self) -> f32 {
        self.codec_ms + self.resampler_ms
    }
}

fn measure(r: &Row) -> Out {
    // 하네스는 48kHz 격자다: 장치 콜백 길이(ms)가 같도록 48k 프레임으로 옮긴다(44.1k 441 = 10ms = 48k 480).
    let at48 = |frames: usize| (frames as f64 * 48_000.0 / r.rate as f64).round() as usize;
    let frame = (r.frame_ms * 48.0).round() as usize;
    let mut np = NetPeer::new(frame, 3);
    np.in_buf = at48(r.in_buf);
    np.net_jitter_us = 1000;
    let mut sim = MultiSim::new(30.0, vec![np]);
    sim.out_buf = at48(r.out_buf);
    sim.jitter_ms = r.preset.0;
    let res = run_multi(&sim);
    let p = &res.peers[0];
    assert_eq!(p.conceal_pct(), 0.0, "{}: 안정 회선에서 은닉(버퍼가 모자라게 낮다 — 표의 값이 의미 없다)", r.label);
    assert_eq!(res.xruns, 0, "{}: xrun", r.label);
    assert!(p.js.wall_buffer_ms > 0.0, "{}: 재생 전(wall_buffer_ms 0)", r.label);
    // 엔진과 같은 품질 규칙(`EngineConfig::resample_quality`의 auto: 프레임 3ms 미만이면 저지연, 아니면 고음질)
    let q = if r.frame_ms < 3.0 { ResampleQuality::LowLatency } else { ResampleQuality::HighQuality };
    Out {
        in_ms: r.in_buf as f32 * 1000.0 / r.rate as f32,
        out_ms: r.out_buf as f32 * 1000.0 / r.rate as f32,
        wall_ms: p.js.wall_buffer_ms,
        buffer_med_ms: p.median_buffer(5.0, 30.0),
        target_ms: p.js.target_ms,
        resampler_ms: filter_delay_ms(r.rate, 48_000, q) + filter_delay_ms(48_000, r.rate, q),
        codec_ms: if r.preset.1 == Codec::Opus { opus_delay_ms() } else { 0.0 },
    }
}

#[test]
fn ear_latency_budget_table() {
    let mut fails = Vec::new();
    let mut exceptions = Vec::new();
    println!("입→귀 = RTT/2 + 상대 입력 버퍼 + 상대 프레임 + playoutMs(벽시계 버퍼 지연 + 출력 버퍼). 안정 회선(망 지터 0~1ms), 양쪽 같은 구성, 프로필 0.5.");
    println!("모델 밖 = 앱 표시 식에 없지만 값을 아는 지연(Opus 코덱 lookahead {:.2}ms + 리샘플러). 예산과 견주는 값은 **모델 밖 포함**(= 앱 표시 + 모델 밖)이다.", opus_delay_ms());
    println!("| 구성 | 상대 입력 | 프레임 | 벽시계 버퍼(중앙값 bufferMs / 목표) | 출력 | 앱 표시 RTT 10 / 30ms | 모델 밖(코덱 + 리샘플러) | **모델 밖 포함 RTT 10ms** (≤ 25, 여유) | **모델 밖 포함 RTT 30ms** (≤ 40, 여유) | 판정 |");
    println!("|---|---|---|---|---|---|---|---|---|---|");
    for r in rows() {
        let o = measure(&r);
        // 앱 표시 값(래칫이 보는 값)과, 예산과 견주는 값(모델 밖 포함)
        let ears = BUDGETS.map(|(rtt, _)| o.ear_ms(&r, rtt));
        let totals = ears.map(|e| e + o.outside_ms());
        let over = [totals[0] > BUDGETS[0].1, totals[1] > BUDGETS[1].1];
        // 화면 계산과 같은 정의인지 항마다 못 박은 행(리뷰 #384 L2): 클라이언트 `earLatency.test.ts`가 같은 숫자를 항별로 넣어
        // 같은 합(23.92 / 44.15)을 확인한다. 여기 값이 바뀌면 그 시험의 숫자도 같이 고친다.
        if let Some((_, want_terms, want_total)) = PINNED.iter().find(|(label, ..)| r.label.starts_with(label)) {
            let q = if r.frame_ms < 3.0 { ResampleQuality::LowLatency } else { ResampleQuality::HighQuality };
            let terms = [BUDGETS[0].0 / 2.0, o.in_ms, filter_delay_ms(r.rate, 48_000, q), r.frame_ms, o.codec_ms, o.wall_ms, o.out_ms, filter_delay_ms(48_000, r.rate, q)];
            let cents = |v: f32| (v * 100.0).round() as i32;
            if terms.map(cents) != want_terms.map(cents) || cents(totals[0]) != cents(*want_total) {
                fails.push(format!(
                    "{}: 못 박은 항이 바뀜 — [RTT/2, 입력 버퍼, 입력 리샘플러, 프레임, 코덱, 벽시계 버퍼, 출력 버퍼, 출력 리샘플러] 지금 {terms:.2?} 합 {:.2}, 적힌 값 {want_terms:.2?} 합 {want_total:.2}. `PINNED`와 client `earLatency.test.ts`를 같이 고칠 것",
                    r.label, totals[0]
                ));
            }
            if (terms.iter().sum::<f32>() - totals[0]).abs() > 0.001 {
                fails.push(format!("{}: 항의 합 {:.3} ≠ 모델 밖 포함 값 {:.3} — 표가 세는 항이 바뀜", r.label, terms.iter().sum::<f32>(), totals[0]));
            }
        }
        let cell = |i: usize| {
            let margin = BUDGETS[i].1 - totals[i];
            format!("**{:.2}** ({})", totals[i], if over[i] { format!("{:.2} 초과", -margin) } else { format!("여유 {margin:.2}") })
        };
        let verdict = match r.judge {
            Judge::Must => {
                for i in 0..2 {
                    if over[i] {
                        fails.push(format!("{}: RTT {}ms 입→귀 {:.2}ms(모델 밖 포함) > {}ms (GOAL 1-2)", r.label, BUDGETS[i].0, totals[i], BUDGETS[i].1));
                    }
                }
                "판정(지켜야 함)".to_string()
            }
            Judge::Known { at_rtt10_ms, over: known_over } => {
                if ears[0] > at_rtt10_ms + RATCHET_TOL_MS {
                    fails.push(format!("{}: 참고 행이 더 나빠짐 — RTT 10ms {:.2}ms > 래칫 {at_rtt10_ms} + {RATCHET_TOL_MS}", r.label, ears[0]));
                }
                if over != known_over {
                    fails.push(format!("{}: 충족/초과가 바뀜 — 지금 {over:?}, 적힌 값 {known_over:?} (모델 밖 포함 RTT 10/30ms {:.2}/{:.2}ms). `KNOWN`·`OVER`와 GOAL-COVERAGE 표를 고칠 것", r.label, totals[0], totals[1]));
                }
                // 래칫이 낡아 느슨해지지 않게: 값이 눈에 띄게 좋아져도 적힌 값을 고치게 한다.
                if ears[0] < at_rtt10_ms - 2.0 {
                    fails.push(format!("{}: 적힌 값보다 2ms 넘게 좋아짐 — RTT 10ms {:.2}ms, 적힌 값 {at_rtt10_ms}. `KNOWN`을 고칠 것", r.label, ears[0]));
                }
                if over[0] || over[1] {
                    exceptions.push(format!(
                        "{}: RTT 10ms {:.2}ms{} · RTT 30ms {:.2}ms{} (모델 밖 포함 — 앱 표시 {:.2} / {:.2}ms)",
                        r.label,
                        totals[0],
                        if over[0] { "(25 초과)" } else { "" },
                        totals[1],
                        if over[1] { "(40 초과)" } else { "" },
                        ears[0],
                        ears[1]
                    ));
                    format!("초과 — [결정] 필요(앱 표시 래칫 ≤ {at_rtt10_ms})")
                } else {
                    format!("충족(참고, 앱 표시 래칫 ≤ {at_rtt10_ms})")
                }
            }
        };
        println!(
            "| {} | {:.2} | {:.2} | {:.2} ({:.2} / {:.2}) | {:.2} | {:.2} / {:.2} | {} | {} | {} | {verdict} |",
            r.label,
            o.in_ms,
            r.frame_ms,
            o.wall_ms,
            o.buffer_med_ms,
            o.target_ms,
            o.out_ms,
            ears[0],
            ears[1],
            if o.outside_ms() > 0.0 { format!("+{:.2} ({:.2} + {:.2})", o.outside_ms(), o.codec_ms, o.resampler_ms) } else { "—".into() },
            cell(0),
            cell(1),
        );
    }
    println!("\nGOAL 1-2를 넘는 구성(문서로 남긴 예외 — 목표를 바꾸지 않았다, 사용자 [결정] 필요):");
    for e in &exceptions {
        println!("- {e}");
    }
    assert!(fails.is_empty(), "입→귀 예산표:\n{}", fails.join("\n"));
}
