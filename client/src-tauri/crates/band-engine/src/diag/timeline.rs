//! 엔진 통계 타임라인(P2-5): 최근 N개 샘플을 담는 링 버퍼와 샘플 형식.
//!
//! 기록은 진단 기록 스레드(`diag::recorder`)가 1초마다 `EngineManager::snapshot()`으로 한다.
//! RT 콜백 경로(`engine/rt.rs`)와는 무관하다. 피어 id와 릴레이 주소는 기록 시점에 마스킹한다.

use std::collections::VecDeque;

use serde::Serialize;

use super::mask::{mask_addr, pseudonymize};
use band_dsp::config::CodecKind;
use band_dsp::relay_codec::CodecReason;
use crate::engine::backing::types::{FeederDiag, StallHist, BackingDiag, BackingState, BackingStats, RefClockDiag, SERVO_ERR_BIN_MS, SERVO_ERR_BINS};
use crate::engine::report::EngineStats;
use band_dsp::clock::RuleCounts;
use crate::net::connlog::{ConnEvent, ConnOutcome, ConnPhase};
use band_dsp::types::{PathKind, PeerStateKind, RelayStateKind};

/// 기본 기록 간격(ms).
pub(crate) const SAMPLE_INTERVAL_MS: u64 = 1000;
/// 기본 용량: 1초 간격 60분.
pub(crate) const DEFAULT_CAPACITY: usize = 3600;

/// 용량이 정해진 링 버퍼. 가득 차면 가장 오래된 항목을 버린다. 순서는 넣은 순서(오래된 것 → 최신)다.
#[derive(Debug)]
pub struct Ring<T> {
    cap: usize,
    buf: VecDeque<T>,
    /// 용량 초과로 버린 개수(누적).
    dropped: u64,
}

impl<T> Ring<T> {
    pub(crate) fn new(cap: usize) -> Self {
        let cap = cap.max(1);
        Self { cap, buf: VecDeque::with_capacity(cap), dropped: 0 }
    }

    /// 합치기 없이 넣는다(시험용 — 기록기는 `push_folding`).
    #[cfg(test)]
    pub(crate) fn push(&mut self, v: T) {
        self.push_folding(v, |_, _| {});
    }

    /// `push`와 같지만, 가득 차서 가장 오래된 항목을 버릴 때 `fold(버린 것, 새 맨 앞)`을 부른다 — 버린 항목의 구간 값을 다음
    /// 항목에 합쳐 "맨 앞 = 시작부터"를 지키는 데 쓴다(`Sample::fold_dropped`). 용량 1이면 새 항목이 곧 맨 앞이다.
    pub(crate) fn push_folding(&mut self, v: T, fold: impl FnOnce(T, &mut T)) {
        self.buf.push_back(v);
        if self.buf.len() > self.cap {
            if let Some(old) = self.buf.pop_front() {
                self.dropped += 1;
                if let Some(front) = self.buf.front_mut() {
                    fold(old, front);
                }
            }
        }
    }

    pub(crate) fn len(&self) -> usize {
        self.buf.len()
    }

    #[cfg(test)]
    pub(crate) fn is_empty(&self) -> bool {
        self.buf.is_empty()
    }

    pub(crate) fn capacity(&self) -> usize {
        self.cap
    }

    pub(crate) fn dropped(&self) -> u64 {
        self.dropped
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = &T> {
        self.buf.iter()
    }

    pub(crate) fn last(&self) -> Option<&T> {
        self.buf.back()
    }
}

/// 피어 한 명의 통계 샘플(PeerStats에서 진단에 쓰는 값만, id는 가명).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PeerSample {
    /// `pseudonymize(peerId)` — 같은 id는 같은 값(다른 연주자의 내보내기와 맞춰 볼 수 있다).
    pub(crate) peer: String,
    pub(crate) state: PeerStateKind,
    pub(crate) path: Option<PathKind>,
    pub(crate) rtt_ms: Option<f32>,
    pub(crate) jitter_ms: f32,
    pub(crate) buffer_ms: f32,
    /// 지터 버퍼 목표 깊이(ms, `PeerStats.targetMs`) — GOAL 1-4 "목표 ±3ms" 판정용(#246).
    pub(crate) target_ms: f32,
    pub(crate) playout_ms: f32,
    pub(crate) loss_pct: f32,
    /// 누적 값(차분은 분석 때 계산)
    pub(crate) late: u64,
    pub(crate) concealed: u64,
    /// 재생한 프레임 수(정상 + 은닉) — 은닉 비율 `concealed / produced`의 분모(#246). 연결 중·무수신 리셋 시간은 들지 않는다.
    pub(crate) produced: u64,
    /// 무수신 재버퍼 횟수와 끊겨 다시 채우느라 소리가 없던 시간(ms, 둘 다 누적 — `PeerStats.rebuffers`·`rebufferMs`, meta.format 3).
    /// 0이면 줄에 넣지 않는다(format 3부터 키 없음 = 0). 결과표 2-1이 "소리 없는 시간"을 기대치 추정 대신 이 실측으로 센다.
    #[serde(skip_serializing_if = "is_zero_u64")]
    pub(crate) rebuffers: u64,
    #[serde(skip_serializing_if = "is_zero_f32")]
    pub(crate) rebuffer_ms: f32,
    pub(crate) level: f32,
    pub(crate) echo_active: bool,
    pub(crate) peer_echoing: bool,
    /// 그 피어에게 보낸 내 소리의 코덱과 릴레이 자동 Opus 여부(P1-4c, 전환 시점 확인용)
    pub(crate) tx_codec: Option<CodecKind>,
    pub(crate) tx_codec_auto: bool,
    /// 자동 전환 이유와 상대가 보고한 내 소리의 수신 손실(P1-4e, 손실 피드백 전환 확인용)
    pub(crate) tx_codec_reason: Option<CodecReason>,
    pub(crate) remote_loss_pct: Option<f32>,
    /// 입장 → 연결·첫 소리(ms, P1-20). 한 번 정하면 그 피어 항목 동안 그대로다.
    pub(crate) connect_ms: Option<f32>,
    pub(crate) first_audio_ms: Option<f32>,
    /// 입장 → `engine_add_peer` 호출(ms, 클라이언트가 알려 준 값, meta.format 3). 결과표 3-3이 `entryLeadMs + firstAudioMs`로
    /// "입장 후 첫 소리"를 가른다. 모르면(옛 클라이언트) 줄에 넣지 않는다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) entry_lead_ms: Option<f32>,
    /// 상대가 보내는 프레임(ms)과 상대가 Ping으로 보고한 입력 버퍼(ms, 65.535 = 보고 상한 이상) — 입→귀 추정 항(P2-8b).
    /// 옛 엔진·보고 전이면 null. 에코 측정 중(`peerEchoing`) `remoteFrameMs`는 되돌아오는 내 프레임일 수 있다.
    pub(crate) remote_frame_ms: Option<f32>,
    pub(crate) remote_input_buffer_ms: Option<f32>,
    /// net 재전송 창에서 버린 수신 패킷(누적, #193): 사본·재전송 / Audio 창보다 옛 것. 망 중복·이중 경로·재생 확인용.
    pub(crate) rx_dup_dropped: u64,
    pub(crate) rx_stale_dropped: u64,
    /// 손실 모양 누적(P2-17h, `PeerStats.lossShape`와 같은 값). 실합주 뒤 진단 내보내기로 모은다.
    pub(crate) loss_shape: band_dsp::jitter::LossShapeStats,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RelaySample {
    pub(crate) state: RelayStateKind,
    /// 대역만(`a.b.x.x:port`)
    pub(crate) addr: String,
    pub(crate) rtt_ms: Option<f32>,
    pub(crate) tx_kbps: f32,
    pub(crate) over_budget: bool,
    pub(crate) auto_opus: bool,
}

/// 연결 시도 → 결과 하나(P1-18, `net::connlog`). 그 이벤트가 난 뒤 첫 샘플의 `conn`에 들어간다.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConnSample {
    /// 이벤트 시각(유닉스 ms) — 샘플의 `t`보다 최대 1초 앞선다.
    pub(crate) t: u64,
    /// `pseudonymize(peerId)`(`peers[].peer`와 같은 값)
    pub(crate) peer: String,
    /// `connect`(첫 시도) | `reconnect`(무수신 뒤 다시 찾음) | `switch`(연결 중 경로 종류 바뀜)
    pub(crate) phase: ConnPhase,
    /// `lan` | `public` | `relay` | `failed`
    pub(crate) result: ConnOutcome,
    /// 시도 시작 → 결과(ms). `switch`면 직전 경로에 머문 시간.
    pub(crate) ms: u32,
}

impl ConnSample {
    pub(crate) fn from_event(e: &ConnEvent) -> Self {
        Self { t: e.at_ms, peer: pseudonymize(&e.peer_id), phase: e.phase, result: e.outcome, ms: e.ms }
    }
}

/// 음원 정렬 진단(진단 형식 4, P2-38): 곡이 적재돼 있으면 줄마다 하나. 누적 값(`resyncs` 등)은 `EngineStats.backing`과 같은 값이고
/// (곡을 적재한 뒤 누적 — 엔진을 다시 시작해도 이어 센다), `err`·`errHist`·`clock`은 **이 줄의 구간 값**(직전 줄 뒤로 센 수 — 곡이
/// 바뀌었거나 기준 피어·엔진 세션이 바뀌었으면 처음부터)이다.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BackingSample {
    /// `pseudonymize(trackId)` — 값이 바뀐 곳이 곡 교체(누적 값이 0부터)다.
    pub(crate) track: String,
    pub(crate) state: BackingState,
    /// 기준 피어의 가명(`peers[].peer`와 같은 값). null = 내 시계가 기준(내가 재생을 눌렀다) 또는 정지 계획.
    pub(crate) ref_peer: Option<String>,
    pub(crate) synced: bool,
    pub(crate) resyncs: u64,
    /// `resyncs` 가운데 옮기기 전 어긋난 양을 `errHist`에 센 것(누적). 나머지는 크기를 모른다.
    pub(crate) sized_resyncs: u64,
    pub(crate) underrun_frames: u64,
    pub(crate) late_frames: u64,
    pub(crate) speed_limited: u64,
    /// 이 구간에 만든 블록들의 서보 |오차| 요약. 블록이 없으면(재생 중이 아니다) 키가 없다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) err: Option<ErrWindow>,
    /// 같은 구간의 히스토그램(0이 아닌 칸만 `[칸, 블록 수]`, 칸 폭 `SERVO_ERR_BIN_MS` — 결과표가 세션 전체 분위수를 낸다).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) err_hist: Vec<[u32; 2]>,
    /// 기준 피어 시계 추정의 이 구간 값: 표본마다 쓸 수 있던 뜀 규칙의 수, 다시 시작 횟수와 움직인 양의 |합|. 내 시계가 기준이면 키가 없다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) clock: Option<ClockWindow>,
    /// 음원 스레드(`band-backing`)가 이 구간에 20 ms 넘게 밀렸으면 그 크기(P1-14d). 밀리지 않은 줄에는 키가 없다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) feeder: Option<FeederWindow>,
}

/// 음원 스레드 밀림의 구간 값(ms — 칸의 아래 끝: 0·1·2·5·10·20·50·100·200·500, `STALL_BIN_EDGES_MS`). `wakeLateMs` = 자겠다고 한
/// 시간보다 늦게 돌기 시작한 양의 최대(CPU를 못 받음), `tickMs` = 한 번 도는 데 걸린 시간의 최대, `offCpuMs` = 그 가운데 CPU를 쓰지
/// 않은 시간의 최대(도는 도중 밀려남·페이지 다시 읽기·락). 링에 앞서 채운 양(0.1초)을 넘으면 언더런이 난다.
#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FeederWindow {
    pub(crate) wake_late_ms: u32,
    pub(crate) tick_ms: u32,
    pub(crate) off_cpu_ms: u32,
}

/// 이보다 덜 밀린 구간은 적지 않는다(ms).
const FEEDER_STALL_MIN_MS: u32 = 20;

impl FeederWindow {
    /// 앞 누적 `prev`와의 차에서. 20 ms 넘게 밀린 것이 없으면 None.
    fn since(cur: &FeederDiag, prev: &FeederDiag) -> Option<Self> {
        let top = |c: &StallHist, p: &StallHist| c.top_ms_since(p).unwrap_or(0);
        let w = Self { wake_late_ms: top(&cur.wake_late, &prev.wake_late), tick_ms: top(&cur.tick, &prev.tick), off_cpu_ms: top(&cur.off_cpu, &prev.off_cpu) };
        (w.wake_late_ms.max(w.tick_ms).max(w.off_cpu_ms) >= FEEDER_STALL_MIN_MS).then_some(w)
    }
}

/// 서보 |오차|(ms) 요약 — 값은 칸의 위 끝(0.05 ms 단위, 20 ms 이상 칸은 20)이다. `over2` = 2 ms 이상인 블록 수.
#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ErrWindow {
    pub(crate) blocks: u64,
    pub(crate) p50_ms: f32,
    pub(crate) p95_ms: f32,
    pub(crate) max_ms: f32,
    pub(crate) over2: u64,
}

impl ErrWindow {
    /// 칸별 블록 수에서. 블록이 없으면 None.
    pub(crate) fn of(hist: &[u32]) -> Option<Self> {
        let blocks: u64 = hist.iter().map(|&n| n as u64).sum();
        if blocks == 0 {
            return None;
        }
        let edge = |i: usize| ((i + 1).min(SERVO_ERR_BINS - 1) as f64 * SERVO_ERR_BIN_MS) as f32;
        let quantile = |q: f64| {
            let want = ((blocks as f64 * q).ceil() as u64).max(1);
            let mut acc = 0;
            hist.iter().position(|&n| {
                acc += n as u64;
                acc >= want
            })
        };
        let over_from = (2.0 / SERVO_ERR_BIN_MS).round() as usize;
        Some(Self {
            blocks,
            p50_ms: edge(quantile(0.5).unwrap_or(0)),
            p95_ms: edge(quantile(0.95).unwrap_or(0)),
            max_ms: edge(hist.iter().rposition(|&n| n > 0).unwrap_or(0)),
            over2: hist.iter().skip(over_from).map(|&n| n as u64).sum(),
        })
    }
}

/// `RefClockDiag`의 구간 값(직렬화용).
#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClockWindow {
    pub(crate) early: u32,
    pub(crate) clean: u32,
    pub(crate) backoff: u32,
    pub(crate) rough: u32,
    pub(crate) restarts: u32,
    /// 다시 시작마다 추정이 움직인 양의 |합|(ms).
    pub(crate) jump_ms: f32,
}

impl ClockWindow {
    fn of(c: RefClockDiag) -> Self {
        let r = c.rules;
        Self { early: r.early, clean: r.clean, backoff: r.backoff, rough: r.rough, restarts: c.restarts, jump_ms: (c.jump_abs_us / 1000.0) as f32 }
    }
}

/// 기록기가 줄 사이에 기억하는 직전 누적(`BackingSample::record`).
#[derive(Debug, Default)]
pub(crate) struct BackingSeen {
    /// (곡 id, 히스토그램 누적)
    hist: Option<(String, Vec<u32>)>,
    /// (엔진 세션, 기준 피어 id, 시계 추정 누적)
    clock: Option<(u64, String, RefClockDiag)>,
    /// (곡 id, 음원 스레드 밀림 누적)
    feeder: Option<(String, FeederDiag)>,
}

impl BackingSample {
    /// 통계와 진단 누적에서 한 줄을 만든다. `seen`이 있으면 구간 값(직전 누적과의 차)으로, 없으면 곡을 적재한 뒤 누적으로(`lastStats`).
    pub(crate) fn record(st: &BackingStats, d: Option<&BackingDiag>, session: u64, seen: Option<&mut BackingSeen>) -> Self {
        let d = d.filter(|d| d.track_id == st.track_id);
        let mut seen = seen;
        // 밀림: 앞 줄의 누적과의 차(곡이 바뀌었거나 누적이 줄었으면 — 곡을 다시 적재 — 처음부터), `lastStats`는 곡을 적재한 뒤 전부
        let feeder = d.and_then(|d| {
            let zero = FeederDiag::default();
            let prev = seen.as_deref().and_then(|s| s.feeder.as_ref()).filter(|(t, p)| *t == d.track_id && p.ticks <= d.feeder.ticks).map_or(zero, |x| x.1);
            if let Some(s) = seen.as_deref_mut() {
                s.feeder = Some((d.track_id.clone(), d.feeder));
            }
            FeederWindow::since(&d.feeder, &prev)
        });
        let (hist, clock) = match (d, seen) {
            (Some(d), Some(seen)) => {
                let hist = match &seen.hist {
                    Some((t, prev)) if *t == d.track_id && prev.len() == d.err_hist.len() && prev.iter().zip(&d.err_hist).all(|(a, b)| a <= b) => {
                        d.err_hist.iter().zip(prev).map(|(b, a)| b - a).collect()
                    }
                    _ => d.err_hist.clone(),
                };
                seen.hist = Some((d.track_id.clone(), d.err_hist.clone()));
                let clock = match (d.clock, st.ref_peer_id.as_deref()) {
                    (Some(cur), Some(peer)) => {
                        let (c, p) = (cur.rules, seen.clock.as_ref().filter(|(s, id, _)| *s == session && id == peer).map(|x| x.2));
                        let fresh = match p {
                            Some(prev)
                                if prev.rules.early <= c.early
                                    && prev.rules.clean <= c.clean
                                    && prev.rules.backoff <= c.backoff
                                    && prev.rules.rough <= c.rough
                                    && prev.restarts <= cur.restarts
                                    && prev.jump_abs_us <= cur.jump_abs_us =>
                            {
                                let r = prev.rules;
                                RefClockDiag {
                                    rules: RuleCounts { early: c.early - r.early, clean: c.clean - r.clean, backoff: c.backoff - r.backoff, rough: c.rough - r.rough },
                                    restarts: cur.restarts - prev.restarts,
                                    jump_abs_us: cur.jump_abs_us - prev.jump_abs_us,
                                }
                            }
                            _ => cur,
                        };
                        seen.clock = Some((session, peer.to_string(), cur));
                        Some(fresh)
                    }
                    _ => None,
                };
                (hist, clock)
            }
            (Some(d), None) => (d.err_hist.clone(), d.clock.filter(|_| st.ref_peer_id.is_some())),
            (None, _) => (Vec::new(), None),
        };
        Self {
            track: pseudonymize(&st.track_id),
            state: st.state,
            ref_peer: st.ref_peer_id.as_deref().map(pseudonymize),
            synced: st.synced,
            resyncs: st.resyncs,
            sized_resyncs: d.map_or(0, |d| d.sized_resyncs),
            underrun_frames: st.underrun_frames,
            late_frames: st.late_frames,
            speed_limited: st.speed_limited,
            err: ErrWindow::of(&hist),
            err_hist: hist.iter().enumerate().filter(|(_, n)| **n > 0).map(|(i, n)| [i as u32, *n]).collect(),
            clock: clock.map(ClockWindow::of),
            feeder,
        }
    }
}

/// 1초 샘플 하나(JSONL 한 줄).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    /// 유닉스 시각(ms, UTC)
    pub(crate) t: u64,
    pub(crate) running: bool,
    /// 합주(네트워크) 세션이면 true, 테스트 모드면 false. 정지 표시 샘플은 직전 세션 값을 유지한다.
    pub(crate) network: bool,
    /// 엔진 세션 번호(시작마다 바뀜). 값이 바뀐 곳이 엔진 재시작 경계라, 누적 카운터(`xruns`, `late`, `concealed`)가
    /// 거기서 0부터 다시 센다. 1초 안에 재시작해 정지 표시 샘플이 없어도 경계가 보인다.
    pub(crate) session: u64,
    pub(crate) backend: String,
    pub(crate) sample_rate: u32,
    pub(crate) device_buffer: u32,
    pub(crate) device_period_ms: f32,
    pub(crate) est_latency_ms: f32,
    pub(crate) monitor_latency_ms: f32,
    pub(crate) input_level: f32,
    pub(crate) output_level: f32,
    /// 누적 값
    pub(crate) xruns: u64,
    pub(crate) stream_errors: u32,
    pub(crate) stream_restarts: u32,
    pub(crate) input_discontinuities: u64,
    pub(crate) input_silent_packets: u64,
    pub(crate) device_lost: bool,
    /// 드라이버 리셋 요청으로 장치를 다시 열어야 함(P1-11). 켜지면 `device_lost`도 켜져 있다.
    pub(crate) device_reset: bool,
    pub(crate) stream_failed: bool,
    pub(crate) peers: Vec<PeerSample>,
    pub(crate) relay: Option<RelaySample>,
    /// 워커·수신 스레드의 코어 배치 표본 수 `[P, E, LP-E]`(P1-21). 기록기가 넣는 타임라인 샘플은 **구간 값**(같은 세션의 직전
    /// 샘플 뒤로 센 수)이고, 타임라인에 보이는 세션 첫 줄은 시작부터다 — 60분 링이 넘쳐 앞 샘플을 버릴 때 그 수를 같은 세션의
    /// 다음 샘플에 합친다(`fold_dropped`). 그래서 한 세션의 줄을 모두 더하면 시작부터의 누적이다. 내보내기 `lastStats`는 늘
    /// 시작부터 누적이다(`session_placement`). 비Windows는 줄에 넣지 않는다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) core_placement: Option<crate::sys::placement::PlacementWindow>,
    /// 워커·수신 스레드에 적용한 코어 배치 정책과 결과(P1-21 2단계, `EngineStats.threadPolicy`). 스레드 시작 때 한 번 정해지는
    /// 값이라 기록기는 **같은 세션에서 값이 바뀐 줄에만** 넣는다(세션 첫 줄, 그리고 첫 샘플이 적용 전(`pending`)이었으면 그다음 줄).
    /// 링이 넘쳐 그 줄을 버리면 같은 세션의 다음 줄로 옮긴다(`fold_dropped`). 내보내기 `lastStats`에는 늘 들어간다
    /// (`session_policy`). 비Windows는 줄에 넣지 않는다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) thread_policy: Option<crate::sys::placement::ThreadPolicyStats>,
    /// 송신 큐 지연 p99(ms, 0.01ms 단위로 반올림, `EngineStats.sendQueue.p99Ms` — 직전 2초 창, meta.format 3). 송신이 있었던 창만.
    /// 기록기는 **같은 세션에서 값이 바뀐 줄에만** 넣는다 — 키가 없는 줄은 직전 값 그대로다(결과표는 앞 값을 이어 쓴다).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) send_queue_p99_ms: Option<f32>,
    /// 시작 때 STUN 결과로 정한 NAT 매핑 추정(`net::NatProbe`, meta.format 3, 결과표 3-1). 세션 동안 그대로라 **값이 바뀐 줄에만**
    /// (세션 첫 줄) 넣는다. 링이 넘쳐 그 줄을 버리면 같은 세션의 다음 줄로 옮긴다(`fold_dropped`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) nat: Option<crate::net::NatProbe>,
    /// 내보낸 쪽 자신의 가명(`pseudonymize(내 peerId)` — 상대 zip의 `peers[].peer`와 같은 값, meta.format 3). 결과표 3-1이 zip을
    /// "내보낸 사람"으로 묶고(같은 PC가 두 번 내보낸 zip은 한 사람) 참가자 모두의 zip이 있는지 짝을 맞춘다(#250 H1). 새 개인정보가
    /// 아니다 — 같은 가명이 상대의 zip에 이미 피어 id로 들어간다. NAT처럼 같은 세션에서 **값이 바뀐 줄에만** 넣는다.
    #[serde(rename = "selfPeer", skip_serializing_if = "Option::is_none")]
    pub(crate) self_peer: Option<String>,
    /// 믹스 탭 넘침·보내기 시간(`EngineStats.mixTap` — 엔진 시작부터 누적, P3-22b). 한 번이라도 구독한 세션에서 **값이 바뀐 줄에만**
    /// 넣는다(구독 시작·끝, 넘침, 더 긴 보내기). 키가 없는 줄은 직전 값 그대로다. 링이 넘쳐 그 줄을 버리면 같은 세션의 다음 줄로
    /// 옮긴다(`fold_dropped`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) mix_tap: Option<crate::engine::report::MixTapStats>,
    /// 음원 정렬 진단(진단 형식 4, `BackingSample`). 곡이 적재돼 있을 때만.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) backing: Option<BackingSample>,
    /// 직전 샘플 뒤로 생긴 연결 이벤트(P1-18). 없으면 줄에 넣지 않는다(기존 줄 형식 그대로).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) conn: Vec<ConnSample>,
}

impl Sample {
    /// 엔진 통계에서 샘플을 만든다(피어 id·릴레이 주소 마스킹).
    pub(crate) fn from_stats(t: u64, network: bool, session: u64, s: &EngineStats) -> Self {
        Self {
            t,
            running: s.running,
            network,
            session,
            backend: s.backend.clone(),
            sample_rate: s.sample_rate,
            device_buffer: s.device_buffer,
            device_period_ms: s.device_period_ms,
            est_latency_ms: s.est_latency_ms,
            monitor_latency_ms: s.monitor_latency_ms,
            input_level: s.input_level,
            output_level: s.output_level,
            xruns: s.xruns,
            stream_errors: s.stream_errors,
            stream_restarts: s.stream_restarts,
            input_discontinuities: s.input_discontinuities,
            input_silent_packets: s.input_silent_packets,
            device_lost: s.device_lost,
            device_reset: s.device_reset,
            stream_failed: s.stream_failed,
            peers: s
                .peers
                .iter()
                .map(|p| PeerSample {
                    peer: pseudonymize(&p.peer_id),
                    state: p.state,
                    path: p.path,
                    rtt_ms: p.rtt_ms,
                    jitter_ms: p.jitter_ms,
                    buffer_ms: p.buffer_ms,
                    target_ms: p.target_ms,
                    playout_ms: p.playout_ms,
                    loss_pct: p.loss_pct,
                    late: p.late,
                    concealed: p.concealed,
                    produced: p.produced,
                    rebuffers: p.rebuffers,
                    rebuffer_ms: (p.rebuffer_ms * 10.0).round() / 10.0,
                    level: p.level,
                    echo_active: p.echo_active,
                    peer_echoing: p.peer_echoing,
                    tx_codec: p.tx_codec,
                    tx_codec_auto: p.tx_codec_auto,
                    tx_codec_reason: p.tx_codec_reason,
                    remote_loss_pct: p.remote_loss_pct,
                    connect_ms: p.connect_ms,
                    first_audio_ms: p.first_audio_ms,
                    entry_lead_ms: p.entry_lead_ms,
                    remote_frame_ms: p.remote_frame_ms,
                    remote_input_buffer_ms: p.remote_input_buffer_ms,
                    rx_dup_dropped: p.rx_dup_dropped,
                    rx_stale_dropped: p.rx_stale_dropped,
                    loss_shape: p.loss_shape,
                })
                .collect(),
            relay: s.relay.as_ref().map(|r| RelaySample {
                state: r.state,
                addr: mask_addr(&r.addr),
                rtt_ms: r.rtt_ms,
                tx_kbps: r.tx_kbps,
                over_budget: r.over_budget,
                auto_opus: r.auto_opus,
            }),
            core_placement: s.core_placement.as_ref().map(crate::sys::placement::PlacementWindow::cumulative),
            thread_policy: s.thread_policy,
            send_queue_p99_ms: s.send_queue.filter(|q| q.packets > 0).map(|q| (q.p99_ms * 100.0).round() / 100.0),
            nat: None,
            self_peer: None,
            mix_tap: s.mix_tap.filter(|m| !m.is_untouched()),
            backing: None,
            conn: Vec::new(),
        }
    }

    /// 엔진이 없어진(정지) 시점 표시용 샘플. `network`·`session`은 방금 끝난 세션 값이다.
    pub(crate) fn stopped(t: u64, network: bool, session: u64) -> Self {
        Self::from_stats(t, network, session, &EngineStats::stopped())
    }

    /// 링이 넘쳐 버린 샘플(`dropped`)의 코어 배치 구간 값을 같은 세션의 다음 샘플(`next`)에 합친다(P1-21a — 넘친 뒤에도 보이는
    /// 세션 첫 줄이 시작부터가 되게). 다른 세션이거나 어느 쪽이든 배치가 없으면 그대로 둔다(배치 없는 샘플 뒤의 값은 기록기가
    /// 이미 시작부터로 넣는다). 누적 카운터(`xruns` 등)는 원래 누적이라 손대지 않는다.
    pub(crate) fn fold_dropped(dropped: Self, next: &mut Self) {
        if dropped.session != next.session {
            return;
        }
        if let (Some(d), Some(n)) = (dropped.core_placement, next.core_placement.as_mut()) {
            *n = n.plus(&d);
        }
        // 스레드 정책은 값이 바뀐 줄에만 있다: 버리는 줄의 값을 다음 줄이 물려받는다(다음 줄에 새 값이 있으면 그것이 최신).
        if next.thread_policy.is_none() {
            next.thread_policy = dropped.thread_policy;
        }
        // NAT 추정·송신 큐 p99도 값이 바뀐 줄에만 있다(format 3) — 같은 규칙으로 물려받는다.
        if next.nat.is_none() {
            next.nat = dropped.nat;
        }
        if next.send_queue_p99_ms.is_none() {
            next.send_queue_p99_ms = dropped.send_queue_p99_ms;
        }
        if next.self_peer.is_none() {
            next.self_peer = dropped.self_peer;
        }
        if next.mix_tap.is_none() {
            next.mix_tap = dropped.mix_tap;
        }
    }
}

/// 타임라인에서 세션 `session`의 코어 배치를 시작부터 누적한다(P1-21a — 엔진이 사라진 뒤 내보내는 `engine.json` `lastStats`용).
/// 실행 중 샘플의 구간 값을 더하고, 배치 없는 실행 중 샘플을 만나면 다시 센다(기록기가 그 뒤 값을 시작부터로 넣으므로). 정지
/// 표시 샘플은 건너뛴다. 그 세션에 배치가 없으면 None.
pub(crate) fn session_placement(tl: &Timeline, session: u64) -> Option<crate::sys::placement::PlacementWindow> {
    let mut acc: Option<crate::sys::placement::PlacementWindow> = None;
    for s in tl.iter().filter(|s| s.session == session && s.running) {
        acc = match (acc, s.core_placement) {
            (Some(a), Some(c)) => Some(a.plus(&c)),
            (None, Some(c)) => Some(c),
            (_, None) => None,
        };
    }
    acc
}

/// 타임라인에서 세션 `session`의 믹스 탭 통계(P3-22b): 그 세션에서 마지막으로 기록된 값(누적 값이라 그것이 지금 값이다). 없으면 None.
pub(crate) fn session_mix_tap(tl: &Timeline, session: u64) -> Option<crate::engine::report::MixTapStats> {
    tl.iter().filter(|s| s.session == session).filter_map(|s| s.mix_tap).last()
}

/// 타임라인에서 세션 `session`의 스레드 정책(P1-21 2단계): 그 세션에서 마지막으로 기록된 값. 없으면 None.
pub(crate) fn session_policy(tl: &Timeline, session: u64) -> Option<crate::sys::placement::ThreadPolicyStats> {
    tl.iter().filter(|s| s.session == session).filter_map(|s| s.thread_policy).last()
}

/// 세션 `session`에서 마지막으로 기록된 NAT 추정·송신 큐 p99(값이 바뀐 줄에만 있는 값 — 내보내기 `lastStats`를 채운다).
pub(crate) fn session_nat(tl: &Timeline, session: u64) -> Option<crate::net::NatProbe> {
    tl.iter().filter(|s| s.session == session).filter_map(|s| s.nat).last()
}

/// 세션 `session`에서 마지막으로 기록된 내 가명(`selfPeer`, 값이 바뀐 줄에만 있다 — 내보내기 `lastStats`를 채운다).
pub(crate) fn session_self(tl: &Timeline, session: u64) -> Option<String> {
    tl.iter().filter(|s| s.session == session).filter_map(|s| s.self_peer.clone()).last()
}

pub(crate) fn session_send_queue(tl: &Timeline, session: u64) -> Option<f32> {
    tl.iter().filter(|s| s.session == session && s.running).filter_map(|s| s.send_queue_p99_ms).last()
}

fn is_zero_u64(v: &u64) -> bool {
    *v == 0
}

fn is_zero_f32(v: &f32) -> bool {
    *v == 0.0
}

/// 엔진 통계 타임라인.
pub(crate) type Timeline = Ring<Sample>;

/// 타임라인을 JSONL(샘플 한 줄씩, 오래된 것부터)로.
pub fn to_jsonl(tl: &Timeline) -> String {
    let mut out = String::new();
    for s in tl.iter() {
        // Sample은 직렬화가 실패할 수 없는 타입(문자열·숫자·불·Option·Vec)이다.
        if let Ok(line) = serde_json::to_string(s) {
            out.push_str(&line);
            out.push('\n');
        }
    }
    out
}

/// 시험용 엔진 통계(실행 중, 릴레이 피어 1명·릴레이 결속) — timeline·export 단위 시험과 진단 보고서 도구(`band-diag-report`)의
/// 시험이 같이 쓴다(`testing::diag::timeline::stats_with_peer`, #309 M4에서 `tests`에서 옮겼다).
#[cfg(any(test, feature = "test-support"))]
pub(crate) mod fixture {
    use super::*;
    use crate::engine::report::PeerStats;
    use band_dsp::types::RelayStats;

    /// 재생 중인 음원 통계(기준 피어 `peer`, 다시 맞춤 `resyncs`, 언더런 256프레임).
    #[cfg(test)]
    pub(crate) fn backing_stats(track: &str, peer: Option<&str>, resyncs: u64) -> BackingStats {
        BackingStats {
            track_id: track.into(),
            state: BackingState::Playing,
            playing: true,
            pos_frames: 0,
            start_us: Some(1e6),
            ref_peer_id: peer.map(str::to_owned),
            play_pos_frames: 0,
            duration_frames: 48_000,
            synced: true,
            ref_clock_unsupported: false,
            sync_error_ms: Some(0.1),
            speed_ppm: Some(0.0),
            speed_limited: 4,
            resyncs,
            underrun_frames: 256,
            late_frames: 0,
            memory_bytes: 1,
        }
    }

    pub fn stats_with_peer() -> EngineStats {
        let mut s = EngineStats::stopped();
        s.running = true;
        s.backend = "wasapiExclusive".into();
        s.xruns = 3;
        s.peers.push(PeerStats {
            peer_id: "8a1f0c2e-1111-2222-3333-444455556666".into(),
            state: PeerStateKind::Connected,
            path: Some(PathKind::Relay),
            rtt_ms: Some(42.0),
            jitter_ms: 1.5,
            buffer_ms: 12.0,
            target_ms: 10.0,
            conceal_pct: 0.0,
            corr_time_pct: 0.0,
            max_corr_cents: 0.0,
            loss_pct: 0.5,
            late: 1,
            concealed: 7,
            produced: 1400,
            rebuffers: 2,
            rebuffer_ms: 431.26,
            entry_lead_ms: Some(812.0),
            level: 0.2,
            playout_ms: 15.0,
            echo_requested: false,
            echo_active: false,
            peer_echoing: false,
            tx_codec: Some(CodecKind::Opus),
            tx_codec_auto: true,
            tx_codec_reason: Some(CodecReason::LossFeedback),
            remote_loss_pct: Some(2.5),
            remote_conceal_pct: Some(2.6),
            connect_ms: Some(120.0),
            first_audio_ms: Some(180.5),
            remote_frame_ms: Some(5.0),
            remote_input_buffer_ms: Some(2.67),
            remote_input_includes_resampler: true,
            remote_codec_delay_ms: Some(0.0),
            rx_dup_dropped: 4,
            rx_stale_dropped: 1,
            loss_shape: band_dsp::jitter::LossShapeStats { frame_ms: 2.5, loss_runs: [3, 1, 0, 0, 0, 0], conceal_fec: 2, ..Default::default() },
        });
        s.relay = Some(RelayStats {
            state: RelayStateKind::Bound,
            addr: "203.0.113.45:3479".into(),
            rtt_ms: Some(20.0),
            tx_kbps: 300.0,
            over_budget: false,
            auto_opus: true,
        });
        s
    }

    /// 피어 통계의 재생 프레임 누적(`produced`, 크레이트 밖에서 쓸 수 없다)을 정한다 — 진단 보고서 도구 시험이 은닉 % 분모를 만든다.
    pub fn set_produced(p: &mut PeerStats, produced: u64) {
        p.produced = produced;
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::fixture::stats_with_peer;
    use super::*;

    #[test]
    fn ring_keeps_capacity_and_order() {
        let mut r = Ring::new(3);
        assert!(r.is_empty());
        for i in 0..5 {
            r.push(i);
        }
        assert_eq!(r.len(), 3);
        assert_eq!(r.capacity(), 3);
        assert_eq!(r.dropped(), 2);
        assert_eq!(r.iter().copied().collect::<Vec<_>>(), vec![2, 3, 4]);
        assert_eq!(r.last(), Some(&4));
    }

    #[test]
    fn ring_zero_capacity_is_one() {
        let mut r = Ring::new(0);
        r.push(1);
        r.push(2);
        assert_eq!(r.iter().copied().collect::<Vec<_>>(), vec![2]);
    }

    #[test]
    fn default_capacity_is_60_minutes() {
        assert_eq!(DEFAULT_CAPACITY as u64 * SAMPLE_INTERVAL_MS, 60 * 60 * 1000);
    }

    #[test]
    fn sample_masks_peer_and_relay() {
        let s = Sample::from_stats(1_000, true, 1, &stats_with_peer());
        assert_eq!(s.peers.len(), 1);
        assert!(!s.peers[0].peer.contains("8a1f0c2e"));
        assert!(s.peers[0].peer.starts_with("id-"));
        assert_eq!(s.relay.as_ref().unwrap().addr, "203.0.x.x:3479");
        let line = serde_json::to_string(&s).unwrap();
        assert!(!line.contains("203.0.113.45"));
        assert!(line.contains("\"bufferMs\":12.0"));
        assert!(line.contains("\"targetMs\":10.0") && line.contains("\"produced\":1400"), "{line}");
        assert!(line.contains("\"path\":\"relay\""));
        assert!(line.contains("\"txCodec\":\"opus\"") && line.contains("\"txCodecAuto\":true"), "{line}");
        assert!(line.contains("\"autoOpus\":true"), "{line}");
        assert!(line.contains("\"connectMs\":120.0") && line.contains("\"firstAudioMs\":180.5"), "{line}");
        assert!(line.contains("\"remoteFrameMs\":5.0") && line.contains("\"remoteInputBufferMs\":2.67"), "{line}");
        assert!(line.contains("\"rxDupDropped\":4") && line.contains("\"rxStaleDropped\":1"), "{line}");
        assert!(line.contains("\"lossShape\":{\"frameMs\":2.5,\"lossRuns\":[3,1,0,0,0,0],\"lossLongPkts\":0,\"lateRuns\":[0,0,0,0,0,0]"), "{line}");
        assert!(line.contains("\"concealFec\":2"), "{line}");
        // format 3: 리버퍼 실측(0.1ms 반올림)·입장 → 추가
        assert!(line.contains("\"rebuffers\":2,\"rebufferMs\":431.3"), "{line}");
        assert!(line.contains("\"entryLeadMs\":812.0"), "{line}");
    }

    /// format 3 새 값은 0·모름이면 키가 없다(60분 zip 크기). 송신 큐는 송신이 있던 창만 0.01ms 단위로.
    #[test]
    fn new_keys_are_omitted_when_zero_or_unknown() {
        let mut st = stats_with_peer();
        st.peers[0].rebuffers = 0;
        st.peers[0].rebuffer_ms = 0.0;
        st.peers[0].entry_lead_ms = None;
        let line = serde_json::to_string(&Sample::from_stats(1_000, true, 1, &st)).unwrap();
        for k in ["rebuffers", "rebufferMs", "entryLeadMs", "sendQueueP99Ms", "\"nat\""] {
            assert!(!line.contains(k), "{k}: {line}");
        }
        st.send_queue = Some(crate::net::txlat::SendQueueStats { p50_ms: 0.05, p99_ms: 0.1234, max_ms: 0.3, packets: 0 });
        assert_eq!(Sample::from_stats(1_000, true, 1, &st).send_queue_p99_ms, None, "송신 없는 창");
        st.send_queue = Some(crate::net::txlat::SendQueueStats { p50_ms: 0.05, p99_ms: 0.1234, max_ms: 0.3, packets: 400 });
        let s = Sample::from_stats(1_000, true, 1, &st);
        assert_eq!(s.send_queue_p99_ms, Some(0.12));
        assert!(serde_json::to_string(&s).unwrap().contains("\"sendQueueP99Ms\":0.12"));
    }

    /// 옛 엔진(두 값 없음)이면 키는 남고 값이 null이다.
    #[test]
    fn remote_terms_are_null_when_unknown() {
        let mut st = stats_with_peer();
        st.peers[0].remote_frame_ms = None;
        st.peers[0].remote_input_buffer_ms = None;
        let line = serde_json::to_string(&Sample::from_stats(1_000, true, 1, &st)).unwrap();
        assert!(line.contains("\"remoteFrameMs\":null") && line.contains("\"remoteInputBufferMs\":null"), "{line}");
    }

    /// 형식 4 `backing`: 누적 값은 통계 그대로, 서보 오차·뜀 규칙은 직전 줄과의 차(곡·기준 피어·세션이 바뀌면 처음부터). 칸의 위 끝으로 낸다.
    #[test]
    fn backing_line_is_cumulative_counts_and_window_errors() {
        let st = fixture::backing_stats;
        let diag = |track: &str, bins: &[(usize, u32)], clean: u32| {
            let mut err_hist = vec![0; SERVO_ERR_BINS];
            for &(i, n) in bins {
                err_hist[i] = n;
            }
            let restarts = clean / 50;
            let clock = RefClockDiag { rules: RuleCounts { clean, ..Default::default() }, restarts, jump_abs_us: restarts as f64 * 1500.0 };
            BackingDiag { track_id: track.into(), err_hist, sized_resyncs: restarts as u64, clock: Some(clock), feeder: Default::default() }
        };
        let mut seen = BackingSeen::default();
        const PEER: &str = "8a1f0c2e-1111-2222-3333-444455556666";
        let peer = Some(PEER);
        let a = BackingSample::record(&st("t1", peer, 0), Some(&diag("t1", &[(2, 90), (39, 10)], 50)), 1, Some(&mut seen));
        assert_eq!(a.err, Some(ErrWindow { blocks: 100, p50_ms: 0.15, p95_ms: 2.0, max_ms: 2.0, over2: 0 }));
        assert_eq!((a.err_hist.clone(), a.clock.unwrap().clean, a.clock.unwrap().restarts, a.clock.unwrap().jump_ms, a.sized_resyncs), (vec![[2, 90], [39, 10]], 50, 1, 1.5, 1));
        assert_eq!(a.ref_peer.as_deref(), Some(pseudonymize(PEER).as_str()));
        // 다음 줄: 차만. 2.00 ms 칸(40)은 2 ms 이상
        let b = BackingSample::record(&st("t1", peer, 1), Some(&diag("t1", &[(2, 95), (39, 10), (40, 1), (400, 1)], 58)), 1, Some(&mut seen));
        assert_eq!(b.err, Some(ErrWindow { blocks: 7, p50_ms: 0.15, p95_ms: 20.0, max_ms: 20.0, over2: 2 }));
        assert_eq!((b.err_hist.clone(), b.clock.unwrap().clean, b.resyncs, b.underrun_frames), (vec![[2, 5], [40, 1], [400, 1]], 8, 1, 256));
        // 다시 시작은 구간 값(1 → 1이라 0), 크기를 센 다시 맞춤은 누적
        assert_eq!((b.clock.unwrap().restarts, b.clock.unwrap().jump_ms, b.sized_resyncs), (0, 0.0, 1));
        // 블록이 없는 줄은 err 키가 없다
        let c = BackingSample::record(&st("t1", peer, 1), Some(&diag("t1", &[(2, 95), (39, 10), (40, 1), (400, 1)], 58)), 1, Some(&mut seen));
        let line = serde_json::to_string(&c).unwrap();
        assert!(c.err.is_none() && !line.contains("\"err\"") && !line.contains("errHist") && line.contains("\"clock\":{\"early\":0,\"clean\":0") && line.contains("\"restarts\":0,\"jumpMs\":0.0") && line.contains("\"sizedResyncs\":1"), "{line}");
        // 새 곡(누적이 0부터), 엔진 재시작(새 세션 — 피어 객체가 새것)은 그 누적부터
        let d = BackingSample::record(&st("t2", peer, 0), Some(&diag("t2", &[(1, 3)], 4)), 2, Some(&mut seen));
        assert_eq!((d.err.unwrap().blocks, d.clock.unwrap().clean), (3, 4));
        // 내 시계가 기준이면 clock 키가 없고, 누적(lastStats)은 곡을 적재한 뒤 전부
        let e = BackingSample::record(&st("t2", None, 0), Some(&diag("t2", &[(1, 3)], 4)), 2, None);
        assert!(e.clock.is_none() && e.ref_peer.is_none() && e.err.unwrap().blocks == 3);
        assert!(!serde_json::to_string(&e).unwrap().contains("clock"));
    }

    /// `backing.feeder`(P1-14d): 그 줄의 구간에 20 ms 넘게 밀렸을 때만 붙고(값은 칸의 아래 끝), 안 밀린 줄에는 키가 없다. 곡이 바뀌거나
    /// 누적이 줄면(곡을 다시 적재) 처음부터 세고, `lastStats`(seen 없음)는 곡을 적재한 뒤 전부다.
    #[test]
    fn backing_feeder_key_only_on_stalled_lines() {
        use crate::engine::backing::types::{FeederDiag, StallHist, STALL_BINS};
        let st = fixture::backing_stats;
        // 칸: 4 = 10~20 ms, 5 = 20~50 ms, 6 = 50~100 ms, 0 = 1 ms 미만
        let hist = |bins: &[(usize, u32)]| {
            let mut h = StallHist { bins: [0; STALL_BINS], max_us: 0 };
            for &(i, n) in bins {
                h.bins[i] = n;
            }
            h
        };
        let diag = |track: &str, ticks: u64, wake: &[(usize, u32)], tick: &[(usize, u32)], off: &[(usize, u32)]| BackingDiag {
            track_id: track.into(),
            err_hist: vec![0; SERVO_ERR_BINS],
            sized_resyncs: 0,
            clock: None,
            feeder: FeederDiag { ticks, wake_late: hist(wake), tick: hist(tick), off_cpu: hist(off), ..Default::default() },
        };
        let line = |s: &BackingSample| serde_json::to_string(s).unwrap();
        let mut seen = BackingSeen::default();
        let mut rec = |track: &str, d: &BackingDiag| BackingSample::record(&st(track, None, 0), Some(d), 1, Some(&mut seen));
        // 안 밀린 줄(가장 늦은 것이 10~20 ms 칸): 키가 없다
        let a = rec("t1", &diag("t1", 100, &[(0, 99), (4, 1)], &[(0, 100)], &[(0, 100)]));
        assert!(a.feeder.is_none() && !line(&a).contains("feeder"), "{}", line(&a));
        // 밀린 줄: 50 ms 넘게 늦게 깨고 20 ms 넘게 돌았다(그 가운데 CPU 밖은 1 ms 미만)
        let b = rec("t1", &diag("t1", 200, &[(0, 198), (4, 1), (6, 1)], &[(0, 199), (5, 1)], &[(0, 200)]));
        assert!(line(&b).contains("\"feeder\":{\"wakeLateMs\":50,\"tickMs\":20,\"offCpuMs\":0}"), "{}", line(&b));
        // 다음 줄은 차만 본다: 더 밀리지 않았으면 키가 없다
        let c = rec("t1", &diag("t1", 300, &[(0, 298), (4, 1), (6, 1)], &[(0, 299), (5, 1)], &[(0, 300)]));
        assert!(c.feeder.is_none() && !line(&c).contains("feeder"), "{}", line(&c));
        // 문턱은 20 ms: 도는 시간만 20~50 ms 칸에 하나 더
        let d = rec("t1", &diag("t1", 400, &[(0, 398), (4, 1), (6, 1)], &[(0, 398), (5, 2)], &[(0, 400)]));
        assert_eq!(d.feeder, Some(FeederWindow { wake_late_ms: 0, tick_ms: 20, off_cpu_ms: 0 }));
        // 같은 곡을 다시 적재(누적이 줄었다): 처음부터 — 앞 누적을 빼지 않는다
        let e = rec("t1", &diag("t1", 10, &[(6, 1), (0, 9)], &[(0, 10)], &[(5, 1), (0, 9)]));
        assert_eq!(e.feeder, Some(FeederWindow { wake_late_ms: 50, tick_ms: 0, off_cpu_ms: 20 }));
        // 곡이 바뀌었다(누적은 더 크다): 처음부터
        let f = rec("t2", &diag("t2", 500, &[(6, 1), (0, 499)], &[(0, 500)], &[(0, 500)]));
        assert_eq!(f.feeder, Some(FeederWindow { wake_late_ms: 50, tick_ms: 0, off_cpu_ms: 0 }));
        let g = rec("t2", &diag("t2", 600, &[(6, 1), (0, 599)], &[(0, 600)], &[(0, 600)]));
        assert!(g.feeder.is_none());
        // lastStats(seen 없음): 곡을 적재한 뒤 전부
        let all = BackingSample::record(&st("t2", None, 0), Some(&diag("t2", 600, &[(6, 1), (0, 599)], &[(0, 600)], &[(0, 600)])), 1, None);
        assert_eq!(all.feeder, Some(FeederWindow { wake_late_ms: 50, tick_ms: 0, off_cpu_ms: 0 }));
        // 다른 곡의 진단(통계와 곡 id가 다르다)은 쓰지 않는다
        let other = BackingSample::record(&st("t3", None, 0), Some(&diag("t2", 600, &[(6, 1)], &[], &[])), 1, None);
        assert!(other.feeder.is_none());
    }

    #[test]
    fn jsonl_is_one_line_per_sample_in_order() {
        let mut tl = Timeline::new(2);
        tl.push(Sample::stopped(1, false, 0));
        tl.push(Sample::from_stats(2, true, 1, &stats_with_peer()));
        tl.push(Sample::stopped(3, true, 1));
        let text = to_jsonl(&tl);
        let lines: Vec<_> = text.lines().collect();
        assert_eq!(lines.len(), 2);
        let ts: Vec<u64> = lines
            .iter()
            .map(|l| serde_json::from_str::<serde_json::Value>(l).unwrap()["t"].as_u64().unwrap())
            .collect();
        assert_eq!(ts, vec![2, 3]);
    }
}
