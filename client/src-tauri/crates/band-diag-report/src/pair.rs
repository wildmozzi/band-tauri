//! 음원 정렬 — 같은 합주의 zip을 함께 본 판정(`diag_report --pair`, #364 리뷰 M3 후속).
//!
//! zip 하나의 "음원" 줄은 그 PC가 기준 시계(`refPeer`)에 견준 서보 오차만 안다. 기준 연주자의 zip은 내 시계가 기준이라 언제나
//! 판정 불가이고, 따르는 쪽 zip만으로는 그 기준 피어가 정말 같은 곡을 자기 시계로 틀고 있었는지 모른다. 이 모드는 기준 + 따르는 쪽
//! zip을 함께 받아 따르는 쪽 세션마다 기준 쪽 세션을 짝짓고, 따르는 쪽마다 판정 한 줄과 전체 판정 한 줄을 낸다.
//!
//! **짝 맞추기**(진단에는 방 id가 없다 — 가명 세 가지와 시각으로 맞춘다):
//! - 따르는 쪽 세션의 `backing.refPeer`(가명) = 기준 쪽 zip의 `selfPeer`(가명, 같은 peerId의 같은 해시).
//! - 곡 가명(`backing.track`)이 같고, 두 세션의 시간(유닉스 ms)이 겹친다(두 PC 시스템 시계 차 `TOL_MS` 안을 가정).
//! - 주어진 zip은 모두 이렇게 이어져 한 합주를 이뤄야 한다. 이어지지 않는 zip(다른 합주·다른 곡·다른 시각)이 있거나, 같은 사람의
//!   zip이 둘이면(같은 세션을 두 번 내보냄) 오류로 거절한다 — 섞인 zip으로 판정을 내지 않는다.
//!
//! **기준 zip으로 확인하는 것**(따르는 쪽이 판정한 초마다):
//! - 기준 쪽이 같은 곡을 **자기 시계로** 재생하고 있었다(`refPeer` 없음). 다른 사람을 따랐거나, 재생하지 않았거나, 다른 곡이면 어긋난 초로 센다.
//! - 기준 쪽 피어 목록에 따르는 쪽 가명이 있다(같은 방).
//! - 기준 쪽 서보 오차: 기준 쪽 출력도 계획(자기 시계)에서 그만큼 비켜 있다. 두 귀의 차는 많아야 두 오차의 합이라, 초마다
//!   (따르는 쪽 최대 + 그 시각 ±`TOL_MS` 기준 쪽 최대)를 상한으로 본다. 기준 쪽의 2 ms 이상 블록·크기를 모르는 다시 맞춤·언더런도 센다.
//! - 따르는 쪽 다시 맞춤마다 기준 쪽의 같은 시각(±`TOL_MS`)에 xrun·다시 맞춤·재생 상태 변화가 있었는지(원인이 어느 쪽인지 — 판정에는 안 든다).
//!
//! **두 PC 시계 차**(#367 리뷰 M1): 줄의 `t`는 그 PC의 벽시계라, 시계가 몇 초 어긋나면 "초마다 합"이 다른 순간끼리 더해진다. 그래서
//! 두 zip에 같은 순간으로 남는 사건 — 같은 곡의 재생 시작·멈춤(같은 계획이다)과 서로에 대한 같은 연결 결과(`conn`) — 의 시각 차로
//! 시계 차를 추정해 따르는 쪽 시각을 기준 쪽 시계로 옮긴 뒤 맞댄다. 추정이 없거나 엇갈리거나, 어느 쪽 PC 시계가 재생 중에 뛰었으면
//! 시각 정렬을 믿지 않는다: 그때는 시각과 무관한 상한(따른 동안 따르는 쪽 최대 + 기준 쪽 그 곡 재생 전체의 최대)이 2 ms 아래일
//! 때만 충족이고, 아니면 판정 불가다.
//!
//! **전체 판정**(#367 리뷰 M2)은 받은 zip만이 아니라 방의 연주자 모두를 본다: 따른 동안 어느 zip의 피어 목록에든 있었는데 zip이 없는
//! 연주자가 있으면 전체는 판정 불가다.
//!
//! 범위는 zip 하나의 판정과 같다: 시계 추정 자체의 오차와 헤드폰까지의 지연은 zip에 없다(HUMAN-CHECKS C 휴대폰 녹음).

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use serde_json::Value;

use super::{fmt_s, goal, report, row, running, str_at, u64_at, Diag, GoalRow, Report, Verdict};

/// 두 PC 시스템 시계 차와 1초 표본 간격을 덮는 여유(ms). 짝 세션의 시간 겹침, 기준 쪽 줄 찾기, 다시 맞춤 원인 찾기에 쓴다.
pub(crate) const TOL_MS: u64 = 3_000;
/// 시계 차 추정: 재생 시작·멈춤 짝은 이 안(ms)에서만, 연결 결과 짝은 `CONN_SEARCH_MS` 안에서만 찾는다(늦게 들어온 연주자의 재생 시작은
/// 기준 쪽에 짝이 없다 — 멀리 있는 다른 전이와 짝짓지 않게).
pub(crate) const EDGE_SEARCH_MS: i64 = 30_000;
pub(crate) const CONN_SEARCH_MS: i64 = 600_000;
/// 같은 세션의 이어진 두 줄 사이가 이보다 길거나 뒤로 가면 PC 시계가 뛴 것으로 본다(1초 기록기 — 앱이 바빠 늦는 2~3초는 넘지 않는다).
pub(crate) const JUMP_MS: u64 = 5_000;
/// 따르는 동안 기준 쪽이 같은 곡을 자기 시계로 틀지 않은 초가 이만큼(초)과 따른 시간의 1%를 더한 것보다 길면 판정하지 않는다.
/// 곡 시작·정지 경계에서 두 PC의 표본 시각이 어긋나는 몇 초를 위한 여유다.
pub(crate) const MISMATCH_S: f64 = 5.0;
pub(crate) const MISMATCH_SHARE: f64 = 0.01;

/// 음원 줄 하나(실행 샘플).
struct Line {
    t: u64,
    track: String,
    playing: bool,
    ref_peer: Option<String>,
    served: bool,
    max_ms: Option<f64>,
    over2: u64,
    /// 이 줄의 피어 가명들
    peers: Vec<String>,
    /// 곡별 직전 줄 대비 증가(다시 맞춤, 그 가운데 크기를 잰 것, 언더런 프레임)
    resyncs: u64,
    sized: u64,
    underrun: u64,
    xrun_rose: bool,
}

/// zip 하나의 세션 하나(음원 줄이 있는 것).
struct Side {
    file: usize,
    session: u64,
    self_peer: Option<String>,
    peers: BTreeSet<String>,
    span: (u64, u64),
    lines: Vec<Line>,
    /// 연결 이벤트 (시각, 피어 가명, 단계, 결과)
    conn: Vec<(u64, String, String, String)>,
    /// PC 시계가 뛴 곳(뛴 뒤 줄의 시각) — 같은 세션의 이어진 실행 줄 사이가 뒤로 가거나 `JUMP_MS`보다 길다
    jumps: Vec<u64>,
    /// 그 세션의 zip 단독 "음원" 판정
    own: Option<GoalRow>,
}

impl Side {
    fn tracks(&self) -> BTreeSet<&str> {
        self.lines.iter().map(|l| l.track.as_str()).collect()
    }
    fn refs(&self) -> BTreeSet<&str> {
        self.lines.iter().filter_map(|l| l.ref_peer.as_deref()).collect()
    }
    fn overlaps(&self, o: &Side) -> bool {
        self.span.0 <= o.span.1 + TOL_MS && o.span.0 <= self.span.1 + TOL_MS
    }
    /// 같은 합주의 두 기록인가: 시간이 겹치고, 한쪽이 다른 쪽을 피어나 기준으로 봤고, 같은 곡을 적재했다.
    fn linked(&self, o: &Side) -> bool {
        let sees = |a: &Side, b: &Side| b.self_peer.as_deref().is_some_and(|p| a.peers.contains(p) || a.refs().contains(p));
        self.overlaps(o) && (sees(self, o) || sees(o, self)) && !self.tracks().is_disjoint(&o.tracks())
    }
}

fn sides_of(d: &Diag, file: usize, own_rows: &[Option<GoalRow>]) -> Vec<Side> {
    let mut order: Vec<u64> = Vec::new();
    let mut groups: BTreeMap<u64, Vec<&Value>> = BTreeMap::new();
    for v in &d.lines {
        let s = u64_at(v, "session").unwrap_or(0);
        if !groups.contains_key(&s) {
            order.push(s);
        }
        groups.entry(s).or_default().push(v);
    }
    let mut out = Vec::new();
    for (i, s) in order.into_iter().enumerate() {
        let all = &groups[&s];
        let mut side = Side {
            file,
            session: s,
            self_peer: all.iter().rev().find_map(|v| str_at(v, "selfPeer")).map(str::to_string),
            peers: BTreeSet::new(),
            span: (u64::MAX, 0),
            lines: Vec::new(),
            conn: Vec::new(),
            jumps: Vec::new(),
            own: own_rows.get(i).cloned().flatten(),
        };
        let mut last: BTreeMap<String, [u64; 3]> = BTreeMap::new();
        let mut prev_xruns: Option<u64> = None;
        let mut prev_t: Option<u64> = None;
        for v in all {
            for c in v.get("conn").and_then(Value::as_array).into_iter().flatten() {
                if let (Some(t), Some(peer), Some(phase), Some(result)) = (u64_at(c, "t"), str_at(c, "peer"), str_at(c, "phase"), str_at(c, "result")) {
                    side.conn.push((t, peer.into(), phase.into(), result.into()));
                }
            }
        }
        for v in all.iter().copied().filter(|v| running(v)) {
            let t = u64_at(v, "t").unwrap_or(0);
            if prev_t.is_some_and(|p| t < p || t - p > JUMP_MS) {
                side.jumps.push(t);
            }
            prev_t = Some(t);
            side.span = (side.span.0.min(t), side.span.1.max(t));
            let mut peers = Vec::new();
            for p in v.get("peers").and_then(Value::as_array).into_iter().flatten() {
                if let Some(id) = str_at(p, "peer") {
                    side.peers.insert(id.to_string());
                    peers.push(id.to_string());
                }
            }
            let xruns = u64_at(v, "xruns");
            let xrun_rose = matches!((prev_xruns, xruns), (Some(a), Some(b)) if b > a);
            prev_xruns = xruns.or(prev_xruns);
            let Some(b) = v.get("backing") else { continue };
            let track = str_at(b, "track").unwrap_or("?").to_string();
            let cum = ["resyncs", "sizedResyncs", "underrunFrames"].map(|k| u64_at(b, k).unwrap_or(0));
            let base = *last.get(&track).unwrap_or(&cum);
            let d: [u64; 3] = std::array::from_fn(|i| if cum[i] >= base[i] { cum[i] - base[i] } else { cum[i] });
            last.insert(track.clone(), cum);
            let err = b.get("err");
            side.lines.push(Line {
                t,
                track,
                playing: str_at(b, "state") == Some("playing"),
                ref_peer: str_at(b, "refPeer").map(str::to_string),
                served: b.get("synced").and_then(Value::as_bool) == Some(true) && err.is_some(),
                max_ms: err.and_then(|e| e.get("maxMs")).and_then(Value::as_f64),
                over2: err.and_then(|e| u64_at(e, "over2")).unwrap_or(0),
                peers,
                resyncs: d[0],
                sized: d[1],
                underrun: d[2],
                xrun_rose,
            });
        }
        if !side.lines.is_empty() {
            out.push(side);
        }
    }
    out
}

/// 따르는 쪽 다시 맞춤 하나와 그 시각 기준 쪽에서 난 일.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResyncMatch {
    /// 따르는 쪽 세션 시작부터(s)
    pub(crate) at_s: f64,
    /// 옮기기 전 오차를 잰 것(서보가 부른 것)
    pub(crate) sized: bool,
    /// 기준 쪽 같은 시각(±`TOL_MS`)의 사건(xrun · 다시 맞춤 · 상태 바뀜). 비면 따르는 쪽에서만 난 것
    pub(crate) reference: Vec<String>,
}

/// 따르는 쪽 세션 하나의 합친 판정.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PairRow {
    pub(crate) follower: String,
    pub(crate) session: u64,
    pub(crate) follower_peer: Option<String>,
    /// 따른 기준 피어(가명)와 그 사람의 zip(없으면 None)
    pub(crate) ref_peer: String,
    pub(crate) reference: Option<String>,
    pub(crate) reference_session: Option<u64>,
    /// 따르는 쪽이 이 기준을 따라 서보가 돈 재생(s)
    pub(crate) follow_s: f64,
    /// 그 가운데 기준 쪽이 같은 곡을 자기 시계로 틀며 서보가 돈(오차를 낸) 초 · 자기 시계로 틀었지만 서보 기록이 없는 초 ·
    /// 다른 사람을 따르던 초 · 같은 곡을 틀지 않던 초
    pub(crate) checked_s: f64,
    pub(crate) ref_unserved_s: f64,
    pub(crate) ref_following_s: f64,
    pub(crate) mismatch_s: f64,
    /// 두 PC 시계 차 추정(s, 따르는 쪽 − 기준 쪽)과 그 근거 사건 수(재생 시작·멈춤, 연결 결과). 근거가 엇갈리면 None
    pub(crate) clock_offset_s: Option<f64>,
    pub(crate) offset_events: usize,
    /// 따른 동안 어느 쪽 PC 시계가 뛴 횟수
    pub(crate) clock_jumps: usize,
    /// 시각 정렬을 믿었나(추정이 있고 시계가 뛰지 않았다) — 아니면 초마다 합 대신 시각과 무관한 상한만 쓴다
    pub(crate) aligned: bool,
    /// 따른 동안 기준 쪽 피어 목록에 따르는 쪽이 있었나(따르는 쪽 가명이 없으면 None)
    pub(crate) ref_sees_follower: Option<bool>,
    /// 따른 동안(±`TOL_MS`) 기준 쪽: 2 ms 이상 블록 · 다시 맞춤(크기 모름) · 언더런 프레임 · 서보 |오차| 최대
    pub(crate) ref_over2_blocks: u64,
    pub(crate) ref_resyncs: u64,
    pub(crate) ref_unsized_resyncs: u64,
    pub(crate) ref_underrun_frames: u64,
    pub(crate) ref_err_max_ms: Option<f64>,
    /// 초마다 (따르는 쪽 최대 + 그 시각 기준 쪽 최대)의 최대(ms)와 그 합이 2 ms 이상인 초(시각 정렬을 믿을 때만 판정에 쓴다)
    pub(crate) bound_max_ms: Option<f64>,
    pub(crate) bound_over2_s: f64,
    /// 시각과 무관한 상한(ms): 따른 동안 따르는 쪽 최대 + 기준 쪽이 그 곡을 자기 시계로 튼 줄 전체의 최대
    pub(crate) global_bound_ms: Option<f64>,
    pub(crate) resyncs: Vec<ResyncMatch>,
    /// zip 단독 판정(따르는 쪽)
    pub(crate) single: Option<Verdict>,
    pub(crate) goal: GoalRow,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Paired {
    pub(crate) rows: Vec<PairRow>,
    /// 따르는 쪽으로 짝지어지지 않은 기준 쪽 zip(누구도 이 사람을 따르지 않았다)
    pub(crate) unused: Vec<String>,
    /// 따른 동안 피어 목록에 있었는데 zip이 없는 연주자(가명)
    pub(crate) missing: Vec<String>,
    pub(crate) overall: GoalRow,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PairedReport {
    pub(crate) paired: Paired,
    pub(crate) report: Report,
}

/// 같은 합주의 zip들 → 합친 음원 판정 + 보통 보고서. 이어지지 않는 zip이 있으면 오류.
pub(crate) fn paired_report(diags: &[Diag]) -> Result<PairedReport, String> {
    let r = report(diags);
    let files: Vec<usize> = (0..diags.len()).filter(|&i| r.files[i].duplicate_of.is_none()).collect();
    if files.len() < 2 {
        return Err("--pair는 같은 합주의 zip이 둘 이상 필요하다(기준 연주자 + 따르는 쪽)".into());
    }
    let mut sides: Vec<Side> = Vec::new();
    for &i in &files {
        let own: Vec<Option<GoalRow>> = r.files[i].sessions.iter().map(|s| s.goal.iter().find(|g| g.id == "음원").cloned()).collect();
        let s = sides_of(&diags[i], i, &own);
        if s.is_empty() {
            return Err(format!("{}: 음원 기록이 없다(진단 형식 4 이전이거나 곡을 적재한 적이 없다) — --pair에서 뺀다", diags[i].source));
        }
        sides.extend(s);
    }
    // 같은 사람(selfPeer)의 zip이 둘이고 시간이 겹치면 같은 세션을 두 번 내보낸 것이다 — 따르는 쪽을 두 번 세지 않게 거절한다.
    for a in 0..sides.len() {
        for b in a + 1..sides.len() {
            let (x, y) = (&sides[a], &sides[b]);
            if x.file != y.file && x.self_peer.is_some() && x.self_peer == y.self_peer && x.overlaps(y) {
                return Err(format!(
                    "{}와 {}는 같은 사람({})이 같은 시각에 내보낸 zip이다 — 나중에 내보낸 것 하나만 주세요",
                    diags[x.file].source,
                    diags[y.file].source,
                    x.self_peer.as_deref().unwrap_or("?")
                ));
            }
        }
    }
    // zip을 같은 합주로 묶는다(이어진 세션이 하나라도 있으면 같은 무리). 무리가 둘 이상이면 섞인 것이다.
    let mut group: BTreeMap<usize, usize> = files.iter().map(|&f| (f, f)).collect();
    fn root(g: &BTreeMap<usize, usize>, mut f: usize) -> usize {
        while g[&f] != f {
            f = g[&f];
        }
        f
    }
    for a in 0..sides.len() {
        for b in a + 1..sides.len() {
            if sides[a].file != sides[b].file && sides[a].linked(&sides[b]) {
                let (ra, rb) = (root(&group, sides[a].file), root(&group, sides[b].file));
                group.insert(ra.max(rb), ra.min(rb));
            }
        }
    }
    let mut clusters: BTreeMap<usize, Vec<&str>> = BTreeMap::new();
    for &f in &files {
        clusters.entry(root(&group, f)).or_default().push(&diags[f].source);
    }
    if clusters.len() > 1 {
        let list = clusters.values().map(|c| format!("[{}]", c.join(", "))).collect::<Vec<_>>().join(" / ");
        return Err(format!(
            "같은 합주의 zip이 아니다: {list} — 서로를 피어·기준으로 본 기록, 같은 곡, 겹치는 시각(±{}초)으로 이어지지 않는다. 한 합주의 zip만 함께 주세요",
            TOL_MS / 1000
        ));
    }

    let mut rows = Vec::new();
    let mut used: BTreeSet<usize> = BTreeSet::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    for f in &sides {
        for rp in f.refs() {
            let s = sides
                .iter()
                .enumerate()
                .filter(|(_, s)| s.file != f.file && s.self_peer.as_deref() == Some(rp) && s.overlaps(f))
                .max_by_key(|(_, s)| s.span.1.min(f.span.1).saturating_sub(s.span.0.max(f.span.0)));
            if let Some((j, _)) = s {
                used.insert(j);
            }
            let (row, peers) = pair_row(diags, f, rp, s.map(|(_, s)| s));
            seen.extend(peers);
            rows.push(row);
        }
    }
    let unused = sides
        .iter()
        .enumerate()
        .filter(|(j, s)| !used.contains(j) && s.refs().is_empty())
        .map(|(_, s)| format!("{} (세션 {})", diags[s.file].source, s.session))
        .collect();
    let have: BTreeSet<&str> = sides.iter().filter_map(|s| s.self_peer.as_deref()).collect();
    let missing: Vec<String> = seen.into_iter().filter(|p| !have.contains(p.as_str())).collect();
    let overall = overall_row(&rows, &missing);
    Ok(PairedReport { paired: Paired { rows, unused, missing, overall }, report: r })
}

/// 세션 `s`에서 시각 `t`(그 세션의 시계, ±`TOL_MS`)의 줄들.
fn near(s: &Side, t: i64) -> impl Iterator<Item = &Line> {
    s.lines.iter().filter(move |l| (l.t as i64 - t).abs() <= TOL_MS as i64)
}

/// 재생 시작(true)·멈춤(false) 시각: 그 곡이 적재된 앞 줄이 재생 아님 → `ok`인 재생 줄이면 시작, `ok`인 재생 줄 → 재생 아님이면 멈춤.
/// 세션 첫 줄이 이미 재생 중인 것(엔진을 다시 켰다)은 전이가 아니다.
fn edges(s: &Side, track: &str, ok: impl Fn(&Line) -> bool) -> Vec<(bool, i64)> {
    let mut out = Vec::new();
    for w in s.lines.windows(2) {
        let (a, b) = (&w[0], &w[1]);
        if a.track != track || b.track != track {
            continue;
        }
        if !a.playing && b.playing && ok(b) {
            out.push((true, b.t as i64));
        } else if a.playing && ok(a) && !b.playing {
            out.push((false, b.t as i64));
        }
    }
    out
}

/// 두 PC 시계 차(ms, 따르는 쪽 − 기준 쪽)와 근거 수. 근거마다 가장 가까운 짝의 차를 모아 중앙값을 내고, 하나라도 중앙값에서
/// `TOL_MS`보다 멀면(엇갈림) None.
fn clock_offset(f: &Side, s: &Side, rp: &str) -> (Option<i64>, usize) {
    let mut diffs: Vec<i64> = Vec::new();
    let nearest = |x: i64, ys: &[i64], lim: i64| ys.iter().map(|y| x - y).filter(|d| d.abs() <= lim).min_by_key(|d| d.abs());
    for track in f.tracks().intersection(&s.tracks()) {
        let fe = edges(f, track, |l| l.ref_peer.as_deref() == Some(rp));
        let se = edges(s, track, |l| l.ref_peer.is_none());
        for kind in [true, false] {
            let ys: Vec<i64> = se.iter().filter(|e| e.0 == kind).map(|e| e.1).collect();
            diffs.extend(fe.iter().filter(|e| e.0 == kind).filter_map(|e| nearest(e.1, &ys, EDGE_SEARCH_MS)));
        }
    }
    if let Some(me) = f.self_peer.as_deref() {
        for (t, _, phase, result) in f.conn.iter().filter(|c| c.1 == rp) {
            let ys: Vec<i64> = s.conn.iter().filter(|c| c.1 == me && &c.2 == phase && &c.3 == result).map(|c| c.0 as i64).collect();
            diffs.extend(nearest(*t as i64, &ys, CONN_SEARCH_MS));
        }
    }
    if diffs.is_empty() {
        return (None, 0);
    }
    let n = diffs.len();
    diffs.sort_unstable();
    let mid = diffs[n / 2];
    ((diffs.iter().all(|d| (d - mid).abs() <= TOL_MS as i64)).then_some(mid), n)
}

fn max_opt(a: Option<f64>, b: f64) -> Option<f64> {
    Some(a.map_or(b, |a| a.max(b)))
}

/// 따르는 쪽 하나의 합친 판정과, 따른 동안 양쪽 피어 목록에 있던 가명들(전체 판정의 "zip이 없는 연주자").
fn pair_row(diags: &[Diag], f: &Side, rp: &str, s: Option<&Side>) -> (PairRow, BTreeSet<String>) {
    let iv = 1.0; // 1초 기록기(`Diagnostics::record`) — 줄 하나 = 1초
    let follow: Vec<&Line> = f.lines.iter().filter(|l| l.playing && l.served && l.ref_peer.as_deref() == Some(rp)).collect();
    let (offset, offset_events) = s.map_or((None, 0), |s| clock_offset(f, s, rp));
    let mut p = PairRow {
        follower: diags[f.file].source.clone(),
        session: f.session,
        follower_peer: f.self_peer.clone(),
        ref_peer: rp.to_string(),
        reference: s.map(|s| diags[s.file].source.clone()),
        reference_session: s.map(|s| s.session),
        follow_s: follow.len() as f64 * iv,
        checked_s: 0.0,
        ref_unserved_s: 0.0,
        ref_following_s: 0.0,
        mismatch_s: 0.0,
        clock_offset_s: offset.map(|o| o as f64 / 1000.0),
        offset_events,
        clock_jumps: 0,
        aligned: false,
        ref_sees_follower: None,
        ref_over2_blocks: 0,
        ref_resyncs: 0,
        ref_unsized_resyncs: 0,
        ref_underrun_frames: 0,
        ref_err_max_ms: None,
        bound_max_ms: None,
        bound_over2_s: 0.0,
        global_bound_ms: None,
        resyncs: Vec::new(),
        single: f.own.as_ref().map(|g| g.verdict),
        goal: row("음원(합침)", "", String::new(), String::new(), Verdict::Unknown, None),
    };
    let mut peers: BTreeSet<String> = follow.iter().flat_map(|l| l.peers.iter().cloned()).collect();
    // 따르는 쪽 시각 → 기준 쪽 시계(추정이 없으면 그대로)
    let off = offset.unwrap_or(0);
    let to_ref = |t: u64| t as i64 - off;
    let (lo, hi) = follow.first().zip(follow.last()).map_or((i64::MAX, i64::MIN), |(a, b)| (to_ref(a.t) - TOL_MS as i64, to_ref(b.t) + TOL_MS as i64));
    let in_window = |t: i64| t >= lo && t <= hi;
    p.clock_jumps = f.jumps.iter().filter(|&&t| in_window(to_ref(t))).count();
    let f_start = f.lines.first().map_or(0, |l| l.t);
    for l in f.lines.iter().filter(|l| l.resyncs > 0 && l.ref_peer.as_deref() == Some(rp)) {
        let reference = s.map_or_else(Vec::new, |s| {
            let mut ev = BTreeSet::new();
            let mut prev: Option<(bool, &str)> = None;
            for x in near(s, to_ref(l.t)) {
                if x.xrun_rose {
                    ev.insert("xrun");
                }
                if x.resyncs > 0 {
                    ev.insert("다시 맞춤");
                }
                if prev.is_some_and(|p| p != (x.playing, x.track.as_str())) {
                    ev.insert("재생 상태 바뀜");
                }
                prev = Some((x.playing, x.track.as_str()));
            }
            ev.into_iter().map(str::to_string).collect()
        });
        let at_s = (l.t.saturating_sub(f_start)) as f64 / 1000.0;
        for k in 0..l.resyncs {
            p.resyncs.push(ResyncMatch { at_s, sized: k < l.sized, reference: reference.clone() });
        }
    }
    if let Some(s) = s {
        p.clock_jumps += s.jumps.iter().filter(|&&t| in_window(t as i64)).count();
        p.aligned = offset.is_some() && p.clock_jumps == 0;
        let window: Vec<&Line> = s.lines.iter().filter(|x| in_window(x.t as i64)).collect();
        p.ref_sees_follower = f.self_peer.as_ref().map(|me| window.iter().any(|x| x.peers.contains(me)));
        for x in &window {
            peers.extend(x.peers.iter().cloned());
            p.ref_over2_blocks += x.over2;
            p.ref_resyncs += x.resyncs;
            p.ref_unsized_resyncs += x.resyncs - x.sized.min(x.resyncs);
            p.ref_underrun_frames += x.underrun;
            if let Some(m) = x.max_ms {
                p.ref_err_max_ms = max_opt(p.ref_err_max_ms, m);
            }
        }
        // 시각과 무관한 상한: 따르는 쪽 최대 + 기준 쪽이 따른 곡들을 자기 시계로 튼 줄 전체의 최대
        let tracks: BTreeSet<&str> = follow.iter().map(|l| l.track.as_str()).collect();
        let ref_all = s.lines.iter().filter(|x| x.ref_peer.is_none() && tracks.contains(x.track.as_str())).filter_map(|x| x.max_ms).fold(None, max_opt);
        let fol_all = follow.iter().filter_map(|l| l.max_ms).fold(None, max_opt);
        p.global_bound_ms = fol_all.zip(ref_all).map(|(a, b)| ((a + b) * 100.0).round() / 100.0);
        for l in &follow {
            let same: Vec<&Line> = near(s, to_ref(l.t)).filter(|x| x.track == l.track && x.playing).collect();
            let own: Vec<&Line> = same.iter().copied().filter(|x| x.ref_peer.is_none()).collect();
            // 기준 쪽 서보가 오차를 낸 줄만 "확인" — 재생 중이어도 서보 기록이 없으면 기준 쪽 출력이 계획에서 얼마나 비켰는지 모른다(#367 리뷰 H1)
            let r = own.iter().filter(|x| x.served).filter_map(|x| x.max_ms).fold(None, max_opt);
            if r.is_some() {
                p.checked_s += iv;
            } else if !own.is_empty() {
                p.ref_unserved_s += iv;
            } else if !same.is_empty() {
                p.ref_following_s += iv;
            } else {
                p.mismatch_s += iv;
            }
            // 두 귀의 차 ≤ |따르는 쪽 오차| + |기준 쪽 오차| — 그 초의 따르는 쪽 최대 + 그 시각 기준 쪽(자기 시계) 최대
            if let (Some(a), Some(b)) = (l.max_ms, r) {
                let sum = ((a + b) * 100.0).round() / 100.0;
                p.bound_max_ms = max_opt(p.bound_max_ms, sum);
                if sum >= goal::BACKING_ALIGN_MS {
                    p.bound_over2_s += iv;
                }
            }
        }
    }
    p.goal = pair_goal(&p, f.own.as_ref());
    (p, peers)
}

/// 따르는 쪽 하나의 합친 판정. 순서대로(먼저 걸리는 것):
/// 1. 따르는 쪽 단독 미달, 또는 따른 동안 기준 쪽에 2 ms 이상 블록(기준 쪽 출력이 자기 계획에서 그만큼 비켰다 — 따르는 쪽 단독 미달과
///    같은 뜻이다. 두 오차가 같은 방향이면 귀 차는 그보다 작을 수 있다) → 미달.
/// 2. 판정 불가: 기준 zip이 없다 · 따른 동안 기준 쪽이 따르는 쪽을 피어로 본 적 없다 · 따른 초 가운데 기준 쪽이 같은 곡을 자기 시계로
///    서보를 돌리며 틀지 않은 초(서보 기록 없음·다른 사람을 따름·안 틂)가 `MISMATCH_S` + 1%를 넘는다 · 기준 쪽에 크기를 모르는 다시
///    맞춤이나 언더런 · 기준 쪽 서보 오차를 한 초도 맞대지 못했다 · 양쪽 오차 합이 2 ms 이상: 시각 정렬을 믿으면 초마다 합으로, 못 믿으면
///    (시계 차 추정 없음·엇갈림·PC 시계가 뜀) 시각과 무관한 상한으로 가른다 · 확인된 시간이 10분 미만.
/// 3. 따르는 쪽 단독 판정이 판정 불가면 그 이유로 판정 불가, 충족이면 충족(단독 비고의 단서를 이어 붙인다).
fn pair_goal(p: &PairRow, own: Option<&GoalRow>) -> GoalRow {
    use Verdict::*;
    let target = format!("같은 트랙 프레임의 귀 도착 차 ≤ {}ms, {}분 내내 — 두 PC의 서보 |오차| 합", goal::BACKING_ALIGN_MS, goal::BACKING_SESSION_S / 60.0);
    let ms = |v: Option<f64>| v.map_or_else(|| "없음".to_string(), |x| format!("{x:.2}ms"));
    let offset = match (p.clock_offset_s, p.offset_events) {
        (Some(o), n) => format!("{o:+.1}s(근거 {n})"),
        (None, 0) => "근거 없음".into(),
        (None, n) => format!("엇갈림(근거 {n})"),
    };
    let measured = format!(
        "따름 {} — 기준 쪽 확인 {} · 기준 서보 없음 {} · 기준도 따름 {} · 어긋남 {} · PC 시계 차 {offset}{} · 양쪽 합 최대 {}(2ms 이상 {}) · 시각 무관 상한 {} · 기준 쪽 최대 {} · 따르는 쪽 다시 맞춤 {}회",
        fmt_s(p.follow_s),
        fmt_s(p.checked_s),
        fmt_s(p.ref_unserved_s),
        fmt_s(p.ref_following_s),
        fmt_s(p.mismatch_s),
        if p.clock_jumps > 0 { format!(" · PC 시계 뜀 {}회", p.clock_jumps) } else { String::new() },
        ms(p.bound_max_ms),
        fmt_s(p.bound_over2_s),
        ms(p.global_bound_ms),
        ms(p.ref_err_max_ms),
        p.resyncs.len()
    );
    let single = own.map_or_else(|| "단독 판정 없음".to_string(), |g| format!("단독 판정 {} — {}", g.verdict.label(), g.note.as_deref().unwrap_or("")));
    let cap = MISMATCH_S + MISMATCH_SHARE * p.follow_s;
    let global_ok = p.global_bound_ms.is_some_and(|b| b < goal::BACKING_ALIGN_MS);
    let (verdict, note) = if own.is_some_and(|g| g.verdict == NotMet) {
        (NotMet, format!("따르는 쪽 {single}"))
    } else if p.ref_over2_blocks > 0 {
        (
            NotMet,
            format!("따르는 동안 기준 쪽 출력이 자기 시계에서 2ms 이상 어긋난 블록 {}개 — 따르는 쪽 단독 미달과 같은 뜻(한쪽 출력이 계획에서 2ms 넘게 비켰다). 기준 쪽 zip의 음원 표를 보라", p.ref_over2_blocks),
        )
    } else if p.reference.is_none() {
        (Unknown, format!("기준 피어 {}의 zip이 없다 — 기준 연주자의 zip을 같이 주세요. {single}", p.ref_peer))
    } else if p.ref_sees_follower != Some(true) {
        let why = if p.ref_sees_follower.is_none() { "따르는 쪽 zip에 자기 가명(selfPeer)이 없어" } else { "따른 동안 기준 쪽 zip의 피어 목록에 따르는 쪽이 없어" };
        (Unknown, format!("{why} 같은 방인지 확인하지 못했다"))
    } else if p.ref_unserved_s + p.ref_following_s + p.mismatch_s > cap {
        (
            Unknown,
            format!(
                "기준 쪽과 맞대지 못한 초가 많다 — 따르는 동안 기준 쪽이 자기 시계로 틀었지만 서보 기록이 없던 {} · 다른 연주자를 따른 {} · 같은 곡을 틀지 않은 {} > 여유 {}",
                fmt_s(p.ref_unserved_s),
                fmt_s(p.ref_following_s),
                fmt_s(p.mismatch_s),
                fmt_s(cap)
            ),
        )
    } else if p.ref_unsized_resyncs > 0 || p.ref_underrun_frames > 0 {
        (Unknown, format!("따르는 동안 기준 쪽에 크기를 모르는 다시 맞춤 {}회 · 언더런 {}프레임 — 기준 쪽 출력이 그만큼 비켰는지 zip으로 모른다", p.ref_unsized_resyncs, p.ref_underrun_frames))
    } else if p.bound_max_ms.is_none() {
        (Unknown, "기준 쪽 서보 오차를 한 초도 맞대지 못했다".into())
    } else if !p.aligned && !global_ok {
        let why = if p.clock_jumps > 0 {
            format!("PC 시계가 재생 중에 {}회 뛰었다", p.clock_jumps)
        } else if p.offset_events == 0 {
            "두 zip에 같은 순간으로 남은 사건(같은 곡의 재생 시작·멈춤, 서로에 대한 연결 결과)이 없어 PC 시계 차를 확인하지 못했다".into()
        } else {
            format!("PC 시계 차 추정이 엇갈린다(근거 {})", p.offset_events)
        };
        (Unknown, format!("{why} — 초마다 합을 믿을 수 없고, 시각과 무관한 상한 {}가 2ms 아래가 아니다", ms(p.global_bound_ms)))
    } else if p.aligned && p.bound_over2_s > 0.0 {
        (Unknown, format!("양쪽 서보 오차 최대의 합이 2ms 이상인 초 {} — 두 최대가 같은 순간·같은 방향인지 1초 줄로는 가를 수 없다", fmt_s(p.bound_over2_s)))
    } else if p.checked_s < goal::BACKING_SESSION_S {
        (Unknown, format!("기준 쪽과 맞대 확인한 재생 {} < {}분", fmt_s(p.checked_s), goal::BACKING_SESSION_S / 60.0))
    } else if let Some(g) = own.filter(|g| g.verdict != Met) {
        (Unknown, format!("기준 zip과는 맞는다. 따르는 쪽 {}", g.note.as_deref().unwrap_or("단독 판정 불가")))
    } else if own.is_none() {
        (Unknown, "따르는 쪽 단독 판정이 없다".into())
    } else {
        let causes: Vec<String> = p
            .resyncs
            .iter()
            .map(|r| format!("{:.0}s {}", r.at_s, if r.reference.is_empty() { "따르는 쪽만".to_string() } else { format!("기준 쪽 {}", r.reference.join("·")) }))
            .collect();
        let causes = if causes.is_empty() { String::new() } else { format!(" 다시 맞춤: {}.", causes.join(", ")) };
        let how = if p.aligned { format!("PC 시계 차 {offset}로 맞춘 초마다 합") } else { format!("시각과 무관한 상한 {}", ms(p.global_bound_ms)) };
        let single_note = own.and_then(|g| g.note.as_deref()).unwrap_or("");
        (Met, format!("기준 zip으로 기준 피어·타임라인을 확인했고 {how}도 2ms 아래다.{causes} 따르는 쪽 단독: {single_note}"))
    };
    row("음원(합침)", &format!("음원 정렬 — {} ← {}", p.follower, p.reference.as_deref().unwrap_or(&p.ref_peer)), target, measured, verdict, Some(note))
}

fn overall_row(rows: &[PairRow], missing: &[String]) -> GoalRow {
    use Verdict::*;
    let target = format!("방의 따르는 쪽 모두 ≤ {}ms, {}분 내내", goal::BACKING_ALIGN_MS, goal::BACKING_SESSION_S / 60.0);
    let count = |v: Verdict| rows.iter().filter(|r| r.goal.verdict == v).count();
    let mut measured = format!("따르는 쪽 {}명 — 충족 {} · 미달 {} · 판정 불가 {}", rows.len(), count(Met), count(NotMet), count(Unknown));
    if !missing.is_empty() {
        measured += &format!(" · zip 없는 연주자 {}명", missing.len());
    }
    let (verdict, note) = if count(NotMet) > 0 {
        (NotMet, "미달인 따르는 쪽이 있다".to_string())
    } else if rows.is_empty() {
        (Unknown, "다른 연주자의 시계를 따른 zip이 없다 — 따르는 쪽 zip을 같이 주세요".to_string())
    } else if !missing.is_empty() {
        (Unknown, format!("따른 동안 피어 목록에 있었는데 zip이 없는 연주자 {}명: {} — 그 사람의 zip도 같이 주세요", missing.len(), missing.join(", ")))
    } else if count(Unknown) > 0 {
        (Unknown, "판정 불가인 따르는 쪽이 있다 — 줄마다 이유".to_string())
    } else {
        (Met, "방의 연주자 모두의 zip을 받았고 따르는 쪽 모두 기준 zip과 맞춰 충족".to_string())
    };
    row("음원(합침)", "음원 정렬 — 전체", target, measured, verdict, Some(note))
}
