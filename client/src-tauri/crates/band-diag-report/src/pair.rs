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
//! 범위는 zip 하나의 판정과 같다: 시계 추정 자체의 오차와 헤드폰까지의 지연은 zip에 없다(HUMAN-CHECKS C 휴대폰 녹음).

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use serde_json::Value;

use super::{fmt_s, goal, report, row, running, str_at, u64_at, Diag, GoalRow, Report, Verdict};

/// 두 PC 시스템 시계 차와 1초 표본 간격을 덮는 여유(ms). 짝 세션의 시간 겹침, 기준 쪽 줄 찾기, 다시 맞춤 원인 찾기에 쓴다.
pub(crate) const TOL_MS: u64 = 3_000;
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
            own: own_rows.get(i).cloned().flatten(),
        };
        let mut last: BTreeMap<String, [u64; 3]> = BTreeMap::new();
        let mut prev_xruns: Option<u64> = None;
        for v in all.iter().copied().filter(|v| running(v)) {
            let t = u64_at(v, "t").unwrap_or(0);
            side.span = (side.span.0.min(t), side.span.1.max(t));
            for p in v.get("peers").and_then(Value::as_array).into_iter().flatten() {
                if let Some(id) = str_at(p, "peer") {
                    side.peers.insert(id.to_string());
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
    /// 그 가운데 기준 쪽이 같은 곡을 자기 시계로 틀고 있던 초 · 다른 사람을 따르던 초 · 같은 곡을 틀지 않던 초
    pub(crate) checked_s: f64,
    pub(crate) ref_following_s: f64,
    pub(crate) mismatch_s: f64,
    /// 기준 쪽 피어 목록에 따르는 쪽이 있었나(따르는 쪽 가명이 없으면 None)
    pub(crate) ref_sees_follower: Option<bool>,
    /// 따른 동안(±`TOL_MS`) 기준 쪽: 2 ms 이상 블록 · 다시 맞춤(크기 모름) · 언더런 프레임 · 서보 |오차| 최대
    pub(crate) ref_over2_blocks: u64,
    pub(crate) ref_resyncs: u64,
    pub(crate) ref_unsized_resyncs: u64,
    pub(crate) ref_underrun_frames: u64,
    pub(crate) ref_err_max_ms: Option<f64>,
    /// 초마다 (따르는 쪽 최대 + 그 시각 기준 쪽 최대)의 최대(ms)와 그 합이 2 ms 이상인 초
    pub(crate) bound_max_ms: Option<f64>,
    pub(crate) bound_over2_s: f64,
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
            rows.push(pair_row(diags, f, rp, s.map(|(_, s)| s)));
        }
    }
    let unused = sides
        .iter()
        .enumerate()
        .filter(|(j, s)| !used.contains(j) && s.refs().is_empty())
        .map(|(_, s)| format!("{} (세션 {})", diags[s.file].source, s.session))
        .collect();
    let overall = overall_row(&rows);
    Ok(PairedReport { paired: Paired { rows, unused, overall }, report: r })
}

/// 기준 쪽 세션 `s`에서 시각 `t`(±`TOL_MS`)의 줄들.
fn near(s: &Side, t: u64) -> impl Iterator<Item = &Line> {
    s.lines.iter().filter(move |l| l.t + TOL_MS >= t && l.t <= t + TOL_MS)
}

fn pair_row(diags: &[Diag], f: &Side, rp: &str, s: Option<&Side>) -> PairRow {
    let iv = 1.0; // 1초 기록기(`Diagnostics::record`) — 줄 하나 = 1초
    let follow: Vec<&Line> = f.lines.iter().filter(|l| l.playing && l.served && l.ref_peer.as_deref() == Some(rp)).collect();
    let mut p = PairRow {
        follower: diags[f.file].source.clone(),
        session: f.session,
        follower_peer: f.self_peer.clone(),
        ref_peer: rp.to_string(),
        reference: s.map(|s| diags[s.file].source.clone()),
        reference_session: s.map(|s| s.session),
        follow_s: follow.len() as f64 * iv,
        checked_s: 0.0,
        ref_following_s: 0.0,
        mismatch_s: 0.0,
        ref_sees_follower: None,
        ref_over2_blocks: 0,
        ref_resyncs: 0,
        ref_unsized_resyncs: 0,
        ref_underrun_frames: 0,
        ref_err_max_ms: None,
        bound_max_ms: None,
        bound_over2_s: 0.0,
        resyncs: Vec::new(),
        single: f.own.as_ref().map(|g| g.verdict),
        goal: row("음원(합침)", "", String::new(), String::new(), Verdict::Unknown, None),
    };
    let f_start = f.lines.first().map_or(0, |l| l.t);
    for l in f.lines.iter().filter(|l| l.resyncs > 0 && l.ref_peer.as_deref() == Some(rp)) {
        let reference = s.map_or_else(Vec::new, |s| {
            let mut ev = BTreeSet::new();
            let mut prev: Option<(bool, &str)> = None;
            for x in near(s, l.t) {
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
        p.ref_sees_follower = f.self_peer.as_ref().map(|me| s.peers.contains(me));
        let (lo, hi) = follow.first().zip(follow.last()).map_or((u64::MAX, 0), |(a, b)| (a.t.saturating_sub(TOL_MS), b.t + TOL_MS));
        for x in s.lines.iter().filter(|x| x.t >= lo && x.t <= hi) {
            p.ref_over2_blocks += x.over2;
            p.ref_resyncs += x.resyncs;
            p.ref_unsized_resyncs += x.resyncs - x.sized.min(x.resyncs);
            p.ref_underrun_frames += x.underrun;
            if let Some(m) = x.max_ms {
                p.ref_err_max_ms = Some(p.ref_err_max_ms.map_or(m, |a: f64| a.max(m)));
            }
        }
        for l in &follow {
            let same: Vec<&Line> = near(s, l.t).filter(|x| x.track == l.track && x.playing).collect();
            if same.iter().any(|x| x.ref_peer.is_none()) {
                p.checked_s += iv;
            } else if !same.is_empty() {
                p.ref_following_s += iv;
            } else {
                p.mismatch_s += iv;
            }
            // 두 귀의 차 ≤ |따르는 쪽 오차| + |기준 쪽 오차| — 그 초의 따르는 쪽 최대 + 그 시각 기준 쪽(자기 시계) 최대
            let r = same.iter().filter(|x| x.ref_peer.is_none()).filter_map(|x| x.max_ms).fold(None, |a: Option<f64>, m| Some(a.map_or(m, |a| a.max(m))));
            if let (Some(a), Some(b)) = (l.max_ms, r) {
                let sum = ((a + b) * 100.0).round() / 100.0;
                p.bound_max_ms = Some(p.bound_max_ms.map_or(sum, |x: f64| x.max(sum)));
                if sum >= goal::BACKING_ALIGN_MS {
                    p.bound_over2_s += iv;
                }
            }
        }
    }
    p.goal = pair_goal(&p, f.own.as_ref());
    p
}

/// 따르는 쪽 하나의 합친 판정. 순서대로(먼저 걸리는 것):
/// 1. 따르는 쪽 단독 미달, 또는 따른 동안 기준 쪽에 2 ms 이상 블록 → 미달.
/// 2. 기준 zip이 없다 · 기준 쪽이 따르는 쪽을 피어로 본 적 없다 · 따르는 동안 기준 쪽이 다른 사람을 따랐거나 같은 곡을 틀지 않았다
///    (`MISMATCH_S` + 1% 넘게) · 기준 쪽에 크기를 모르는 다시 맞춤이나 언더런 · 양쪽 오차 합이 2 ms 이상인 초 → 판정 불가.
/// 3. 따르는 쪽 단독 판정이 판정 불가면 그 이유로 판정 불가, 충족이면 충족.
fn pair_goal(p: &PairRow, own: Option<&GoalRow>) -> GoalRow {
    use Verdict::*;
    let target = format!("같은 트랙 프레임의 귀 도착 차 ≤ {}ms, {}분 내내 — 두 PC의 서보 |오차| 합", goal::BACKING_ALIGN_MS, goal::BACKING_SESSION_S / 60.0);
    let ms = |v: Option<f64>| v.map_or_else(|| "없음".to_string(), |x| format!("{x:.2}ms"));
    let measured = format!(
        "따름 {} — 기준 쪽 확인 {} · 기준도 따름 {} · 어긋남 {} · 양쪽 합 최대 {}(2ms 이상 {}) · 기준 쪽 최대 {} · 따르는 쪽 다시 맞춤 {}회",
        fmt_s(p.follow_s),
        fmt_s(p.checked_s),
        fmt_s(p.ref_following_s),
        fmt_s(p.mismatch_s),
        ms(p.bound_max_ms),
        fmt_s(p.bound_over2_s),
        ms(p.ref_err_max_ms),
        p.resyncs.len()
    );
    let single = own.map_or_else(|| "단독 판정 없음".to_string(), |g| format!("단독 판정 {} — {}", g.verdict.label(), g.note.as_deref().unwrap_or("")));
    let cap = MISMATCH_S + MISMATCH_SHARE * p.follow_s;
    let (verdict, note) = if own.is_some_and(|g| g.verdict == NotMet) {
        (NotMet, format!("따르는 쪽 {single}"))
    } else if p.ref_over2_blocks > 0 {
        (NotMet, format!("따르는 동안 기준 쪽 출력이 자기 시계에서 2ms 이상 어긋난 블록 {}개 — 기준 쪽 zip의 음원 표를 보라", p.ref_over2_blocks))
    } else if p.reference.is_none() {
        (Unknown, format!("기준 피어 {}의 zip이 없다 — 기준 연주자의 zip을 같이 주세요. {single}", p.ref_peer))
    } else if p.ref_sees_follower != Some(true) {
        let why = if p.ref_sees_follower.is_none() { "따르는 쪽 zip에 자기 가명(selfPeer)이 없어" } else { "기준 쪽 zip의 피어 목록에 따르는 쪽이 없어" };
        (Unknown, format!("{why} 같은 방인지 확인하지 못했다"))
    } else if p.ref_following_s + p.mismatch_s > cap {
        (
            Unknown,
            format!(
                "타임라인이 맞지 않는다 — 따르는 동안 기준 쪽이 다른 연주자를 따른 {} · 같은 곡을 틀지 않은 {} > 여유 {}(두 PC 시계 차가 {}초를 넘으면 이렇게 보인다)",
                fmt_s(p.ref_following_s),
                fmt_s(p.mismatch_s),
                fmt_s(cap),
                TOL_MS / 1000
            ),
        )
    } else if p.ref_unsized_resyncs > 0 || p.ref_underrun_frames > 0 {
        (Unknown, format!("따르는 동안 기준 쪽에 크기를 모르는 다시 맞춤 {}회 · 언더런 {}프레임 — 기준 쪽 출력이 그만큼 비켰는지 zip으로 모른다", p.ref_unsized_resyncs, p.ref_underrun_frames))
    } else if p.bound_over2_s > 0.0 {
        (Unknown, format!("양쪽 서보 오차 최대의 합이 2ms 이상인 초 {} — 두 최대가 같은 순간·같은 방향인지 1초 줄로는 가를 수 없다", fmt_s(p.bound_over2_s)))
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
        (Met, format!("기준 zip으로 기준 피어·타임라인을 확인했고 양쪽 오차 합도 2ms 아래다.{causes} 시계 추정 자체의 오차와 헤드폰까지의 지연은 zip에 없다"))
    };
    row("음원(합침)", &format!("음원 정렬 — {} ← {}", p.follower, p.reference.as_deref().unwrap_or(&p.ref_peer)), target, measured, verdict, Some(note))
}

fn overall_row(rows: &[PairRow]) -> GoalRow {
    use Verdict::*;
    let target = format!("따르는 쪽 모두 ≤ {}ms, {}분 내내", goal::BACKING_ALIGN_MS, goal::BACKING_SESSION_S / 60.0);
    let count = |v: Verdict| rows.iter().filter(|r| r.goal.verdict == v).count();
    let measured = format!("따르는 쪽 {}명 — 충족 {} · 미달 {} · 판정 불가 {}", rows.len(), count(Met), count(NotMet), count(Unknown));
    let (verdict, note) = if rows.is_empty() {
        (Unknown, "다른 연주자의 시계를 따른 zip이 없다 — 따르는 쪽 zip을 같이 주세요".to_string())
    } else if count(NotMet) > 0 {
        (NotMet, "미달인 따르는 쪽이 있다".to_string())
    } else if count(Unknown) > 0 {
        (Unknown, "판정 불가인 따르는 쪽이 있다 — 줄마다 이유".to_string())
    } else {
        (Met, "따르는 쪽 모두 기준 zip과 맞춰 충족".to_string())
    };
    row("음원(합침)", "음원 정렬 — 전체", target, measured, verdict, Some(note))
}
