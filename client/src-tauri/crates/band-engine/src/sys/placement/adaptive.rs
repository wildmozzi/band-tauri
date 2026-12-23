//! 조건부 고정(P 코어 정책 3안)의 워커 쪽 판단기와 P 코어 바쁨 표본.

use std::sync::Arc;

use super::os;
use crate::sys::pin_adapt::{AdaptivePin, Collector, Decider};

/// 조건부 고정의 판단기: 워커가 반복마다 관측을 올리고(`note_*`), 1초 창이 차면 판단해 공유 상태에 적는다(`tick`).
/// 워커 스레드만 만지는 지역 값이다(반복 안 할당 없음 — 버퍼는 만들 때 잡는다).
#[derive(Debug)]
pub(crate) struct AdaptiveDriver {
    pub(super) shared: Arc<AdaptivePin>,
    pub(super) decider: Decider,
    pub(super) window: Collector,
    pub(super) busy: PBusy,
    /// 시험 전용: 판단에 넣을 P 코어 바쁨을 고정한다. OS 조회는 그대로 해서 할당·시스템콜 경로는 지나가되, 판단은 실제 기계
    /// 상태에 좌우되지 않게 한다(#258 재리뷰 M2).
    #[cfg(test)]
    pub(super) fixed_busy: Option<Option<u8>>,
}

impl AdaptiveDriver {
    /// 수면에서 깬 뒤: 요청보다 늦게 깬 양.
    #[inline]
    pub(crate) fn note_wake(&mut self, overshoot: std::time::Duration) {
        self.window.note_wake(overshoot);
    }

    /// 반복 본문 하나가 끝난 뒤: 본문 시간과 지금 시각, RT 콜백이 올린 누적 xrun(원자값을 읽은 값). 창이 찼으면 판단한다
    /// (그때만 P 코어 바쁨 추정 — 시스템콜 하나).
    #[inline]
    pub(crate) fn tick(&mut self, body: std::time::Duration, now: std::time::Instant, xruns_total: u64) {
        self.window.note_body(body);
        let busy = &mut self.busy;
        #[cfg(test)]
        let fixed = self.fixed_busy;
        let sample = || {
            let got = busy.sample();
            #[cfg(test)]
            if let Some(f) = fixed {
                return f;
            }
            got
        };
        if let Some(w) = self.window.roll(now, xruns_total, sample) {
            let v = self.decider.step(w);
            self.shared.publish(v, w.p_busy_pct);
        }
    }
}

/// P 코어 포화 추정(조건부 고정의 신호 ③): P 코어 논리 프로세서들의 **유휴 스레드 사이클**(`QueryIdleProcessorCycleTimeEx`)
/// 증분을 TSC 증분으로 나눠 "바쁜 비율"을 낸다(P 코어 평균, %). 창마다 한 번(1초) 워커가 부른다 — 시스템콜 하나, 할당 없음
/// (버퍼는 `new`에서 잡는다). x86_64 Windows이고 P 코어가 모두 프로세서 그룹 하나에 있을 때만 값을 낸다(아니면 None — 그때
/// 판단은 xrun·멈칫과 기다림만으로 한다).
#[derive(Debug)]
pub(crate) struct PBusy {
    /// P 코어 논리 프로세서 번호(그룹 `group` 안).
    numbers: Vec<u8>,
    group: u16,
    /// 그룹의 프로세서별 유휴 사이클(지금·직전). 길이 = 그룹의 논리 프로세서 수.
    cur: Vec<u64>,
    prev: Vec<u64>,
    prev_tsc: Option<u64>,
}

impl PBusy {
    pub(crate) fn new(p_procs: &[(u16, u8)]) -> Self {
        let group = p_procs.first().map_or(0, |p| p.0);
        let one_group = !p_procs.is_empty() && p_procs.iter().all(|p| p.0 == group);
        let len = if one_group { os::idle_cycles_len(group) } else { 0 };
        let numbers: Vec<u8> = if len > 0 { p_procs.iter().map(|p| p.1).filter(|&n| (n as usize) < len).collect() } else { Vec::new() };
        let mut s = Self { numbers, group, cur: vec![0; len], prev: vec![0; len], prev_tsc: None };
        // 기준점(첫 창은 여기부터 잰다)
        s.sample();
        s
    }

    /// 직전 호출 뒤 구간의 P 코어 바쁨(%). 처음 호출·못 읽음·지원 안 함은 None.
    pub(crate) fn sample(&mut self) -> Option<u8> {
        if self.numbers.is_empty() {
            return None;
        }
        let tsc = crate::sys::cpu::tsc_now()?;
        if !os::idle_cycles(self.group, &mut self.cur) {
            return None;
        }
        let out = self.prev_tsc.and_then(|t0| p_busy_pct(&self.cur, &self.prev, &self.numbers, tsc.checked_sub(t0)?));
        std::mem::swap(&mut self.cur, &mut self.prev);
        self.prev_tsc = Some(tsc);
        out
    }
}

/// 유휴 사이클 증분 → P 코어 평균 바쁨(%). `tsc_delta`가 0이면 None. 유휴 증분이 TSC 증분을 넘으면(읽는 시점 차이) 0%로 자른다.
pub(super) fn p_busy_pct(cur: &[u64], prev: &[u64], numbers: &[u8], tsc_delta: u64) -> Option<u8> {
    if tsc_delta == 0 || numbers.is_empty() {
        return None;
    }
    let idle: f64 = numbers
        .iter()
        .map(|&n| {
            let d = cur[n as usize].saturating_sub(prev[n as usize]);
            (d as f64 / tsc_delta as f64).min(1.0)
        })
        .sum();
    Some(((1.0 - idle / numbers.len() as f64) * 100.0).round().clamp(0.0, 100.0) as u8)
}
