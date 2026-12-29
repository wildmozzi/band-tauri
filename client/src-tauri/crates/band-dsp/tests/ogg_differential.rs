//! 합주실 음원(P2-38) Ogg Opus 검사기 **차등 퍼징**: 엔진 검사기(`backing::index::OggOpusStem::parse`)와 서버 올리기 검사기
//! (`server/src/lib/backingOgg.ts`)가 같은 변형 바이트에 같은 판정(통과/거부 + 판정 + 거부 사유 `rule`, 통과면 길이)을 내는가.
//!
//! 공용 fixture(`fixtures/backing-ogg/ok/*`)를 바탕으로 시드 고정 변형기(비트 뒤집기·자르기·쪽 순서 바꾸기/겹치기/빼기·세그먼트 표
//! 고치기·머리 칸·granule·TOC 고치기, 고친 뒤 CRC를 다시 맞춰 검사가 깊이 들어가게)가 사례를 만든다. 사례는 **바이트가 아니라
//! 변형 명령**(바탕 파일 + 명령 목록)으로 `fixtures/backing-ogg/fuzz/corpus.json`에 적고, 이 시험이 낸 판정을 함께 적는다.
//! 서버 시험(`server/test/backing-ogg-fuzz.test.ts`)이 같은 명령을 같은 해석기로 바이트로 되살려 서버 검사기 판정과 견준다.
//!
//! 명령(두 해석기가 같아야 한다 — 바꾸면 TS 쪽도 같이):
//! - `["x", at, mask]` 바이트 XOR, `["s", at, v]` 바이트 쓰기, `["t", len]` 자르기, `["d", at, n]` 지우기,
//!   `["i", at, "hex"]` 끼우기, `["r", at, n, seed]` 무작위 바이트 n개 끼우기(xorshift32 — `xorshift_bytes`), `["c", src, n, dst]` `[src, src + n)`을 복사해 `dst`에 끼우기(끼우기 전 버퍼 기준),
//!   `["g", at, "u64 십진"]` `at`에서 시작하는 쪽의 granule 칸(at + 6..14) 쓰기,
//!   `["f", at]` `at`의 쪽 CRC 다시 맞추기(쪽이 버퍼 안에 다 있을 때만, 아니면 아무것도 안 함),
//!   `["F"]` 앞에서부터 쪽 길이로 걸어가며(캡처는 보지 않음, 다 들어오지 않는 쪽에서 멈춤) 모든 쪽 CRC 다시 맞추기.
//!
//! 기본 `cargo test`: 사례 `CI_CASES`개를 만들어 디스크의 corpus와 **바이트 단위로 같은지**(변형기·엔진 판정이 그대로인지) 보고,
//! 사례마다 panic 없음·끝남(사례당 시간 상한, 돌아오지 않으면 감시견 `start_watchdog`이 사례 번호를 찍고 중단)·메모리 상한(`alloc_cap`)을
//! 단언하고, `OggError`의 모든 사유가 한 번 이상 나오는지 본다(`all_rules`). 다시 쓰기(엔진 규칙·변형기를 바꿨을 때):
//! `cd client/src-tauri && BAND_BACKING_FIXTURES_BLESS=1 cargo test -p band-dsp --test ogg_differential`(다시 쓴 실행은 실패로 끝난다).
//!
//! 긴 판(손으로): `BAND_FUZZ_LONG=1 BAND_FUZZ_ITERS=200000 BAND_OGG_FUZZ_SEED=7 cargo test -p band-dsp --release --test ogg_differential
//! -- --ignored --nocapture` → corpus를 `BAND_OGG_FUZZ_OUT`(기본 `<target>/tmp/ogg-fuzz-long.json`)에 쓴다. 그 파일을 서버 쪽에
//! `cd server && BAND_OGG_FUZZ_CORPUS=<그 경로> node --import tsx --test test/backing-ogg-fuzz.test.ts`로 먹인다.

use std::alloc::{GlobalAlloc, Layout, System};
use std::fmt::Write as _;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use band_dsp::backing::index::{OggError, OggOpusStem};

// ---------------------------------------------------------------------------
// 메모리 상한 단언용 할당 계수기(이 시험 바이너리 전체에 걸린다. 짧은 판 시험은 이 파일에 하나뿐이라 겹쳐 세지 않는다)
// ---------------------------------------------------------------------------

struct Counting;
static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let p = unsafe { System.alloc(l) };
        if !p.is_null() {
            let now = LIVE.fetch_add(l.size(), Ordering::Relaxed) + l.size();
            PEAK.fetch_max(now, Ordering::Relaxed);
        }
        p
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        unsafe { System.dealloc(p, l) };
        LIVE.fetch_sub(l.size(), Ordering::Relaxed);
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, new: usize) -> *mut u8 {
        let q = unsafe { System.realloc(p, l, new) };
        if !q.is_null() {
            if new >= l.size() {
                let now = LIVE.fetch_add(new - l.size(), Ordering::Relaxed) + (new - l.size());
                // 옮겨 가는 동안 옛 블록도 살아 있다고 본다(보수적)
                PEAK.fetch_max(now + l.size(), Ordering::Relaxed);
            } else {
                LIVE.fetch_sub(l.size() - new, Ordering::Relaxed);
            }
        }
        q
    }
}

#[global_allocator]
static GLOBAL: Counting = Counting;

// ---------------------------------------------------------------------------
// 설정
// ---------------------------------------------------------------------------

/// CI 사례 수·시드. 바꾸면 corpus를 다시 쓴다.
const CI_CASES: usize = 4000;
const CI_SEED: u64 = 0x0B5E_55ED_F022;
/// 서버 길이 한도(10분 + 0.5초). 두 쪽을 같은 한도로 견준다(엔진 한도는 판정 하나 — `ok/long-600_6s.ogg` — 만 다르다).
const SERVER_MAX_FRAMES: u64 = 28_824_000;
/// 사례 하나의 시간 상한(디버그 빌드). 정상은 수십 µs다 — 넘으면 "끝나지 않음"으로 본다.
const CASE_TIME_LIMIT: Duration = Duration::from_millis(500);

/// 변형의 바탕: 공용 fixture의 통과 파일 20개(`app-stereo`·`ffmpeg-stereo`는 82 KB라 서버 조각 단위 판의 창(쪽 하나 최대 65,307바이트)
/// 경계를 지난다). 빠진 셋(`gain-minus-12db`·`page-seq-arbitrary`·`long-600_6s`)은 들어 있는 바탕과 한 칸만 다르다.
const BASES: &[&str] = &[
    "ok/app-stereo.ogg",
    "ok/ffmpeg-stereo.ogg",
    "ok/synthetic-base.ogg",
    "ok/synthetic-spanning.ogg",
    "ok/empty-page-mid.ogg",
    "ok/single-audio-page.ogg",
    "ok/one-frame.ogg",
    "ok/end-trim-max.ogg",
    "ok/end-trim-none.ogg",
    "ok/packet-len-255-multiple.ogg",
    "ok/packet-1-byte.ogg",
    "ok/head-21-bytes.ogg",
    "ok/tags-316-bytes.ogg",
    "ok/toc-celt-configs.ogg",
    "ok/packet-size-limits.ogg",
    "ok/limit-600_5s.ogg",
    "ok/gain-plus-12db.ogg",
    "ok/ffmpeg-mono.ogg",
    "ok/app-gain-minus6db.ogg",
    "ok/app-spanning.ogg",
];

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../../fixtures/backing-ogg")
}

// ---------------------------------------------------------------------------
// 난수(SplitMix64 — corpus가 rand 판에 묶이지 않게 직접 둔다)
// ---------------------------------------------------------------------------

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    /// `[0, n)`. n = 0이면 0.
    fn below(&mut self, n: usize) -> usize {
        if n == 0 {
            0
        } else {
            (self.next() % n as u64) as usize
        }
    }
    fn chance(&mut self, percent: u64) -> bool {
        self.next() % 100 < percent
    }
    fn pick<T: Copy>(&mut self, xs: &[T]) -> T {
        xs[self.below(xs.len())]
    }
}

// ---------------------------------------------------------------------------
// 변형 명령과 해석기(서버 시험의 `applyOps`와 같아야 한다)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
enum Op {
    Xor(usize, u8),
    Set(usize, u8),
    Trunc(usize),
    Del(usize, usize),
    Ins(usize, Vec<u8>),
    Rand(usize, usize, u32),
    Copy(usize, usize, usize),
    Granule(usize, u64),
    Fix(usize),
    FixAll,
}

impl Op {
    fn json(&self, out: &mut String) {
        match self {
            Op::Xor(a, m) => write!(out, "[\"x\",{a},{m}]"),
            Op::Set(a, v) => write!(out, "[\"s\",{a},{v}]"),
            Op::Trunc(n) => write!(out, "[\"t\",{n}]"),
            Op::Del(a, n) => write!(out, "[\"d\",{a},{n}]"),
            Op::Ins(a, b) => {
                let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
                write!(out, "[\"i\",{a},\"{hex}\"]")
            }
            Op::Rand(a, n, seed) => write!(out, "[\"r\",{a},{n},{seed}]"),
            Op::Copy(s, n, d) => write!(out, "[\"c\",{s},{n},{d}]"),
            Op::Granule(a, g) => write!(out, "[\"g\",{a},\"{g}\"]"),
            Op::Fix(a) => write!(out, "[\"f\",{a}]"),
            Op::FixAll => write!(out, "[\"F\"]"),
        }
        .unwrap();
    }
}

const CRC_TABLE: [u32; 256] = {
    let mut t = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut r = (i as u32) << 24;
        let mut k = 0;
        while k < 8 {
            r = if r & 0x8000_0000 != 0 { (r << 1) ^ 0x04C1_1DB7 } else { r << 1 };
            k += 1;
        }
        t[i] = r;
        i += 1;
    }
    t
};

/// `at`에서 시작하는 쪽의 길이(캡처·버전은 보지 않는다). 버퍼 안에 다 있지 않으면 None.
fn page_len_at(b: &[u8], at: usize) -> Option<usize> {
    if at + 27 > b.len() {
        return None;
    }
    let n = b[at + 26] as usize;
    let lacing = b.get(at + 27..at + 27 + n)?;
    let len = 27 + n + lacing.iter().map(|&l| l as usize).sum::<usize>();
    (at + len <= b.len()).then_some(len)
}

fn fix_crc(b: &mut [u8], at: usize) {
    let Some(len) = page_len_at(b, at) else { return };
    b[at + 22..at + 26].fill(0);
    let mut crc = 0u32;
    for &x in &b[at..at + len] {
        crc = (crc << 8) ^ CRC_TABLE[(((crc >> 24) as u8) ^ x) as usize];
    }
    b[at + 22..at + 26].copy_from_slice(&crc.to_le_bytes());
}

/// 앞에서부터 쪽 길이로 걷는다(`F`·변형기가 쪽을 고르는 데 같이 쓴다): (시작, 길이).
fn walk(b: &[u8]) -> Vec<(usize, usize)> {
    let mut v = Vec::new();
    let mut at = 0;
    while let Some(len) = page_len_at(b, at) {
        v.push((at, len));
        at += len;
    }
    v
}

/// `r` 명령의 바이트: xorshift32(13, 17, 5), 상태 = 씨앗 | 1, 바이트 = 상태의 아래 8비트.
fn xorshift_bytes(seed: u32, n: usize) -> Vec<u8> {
    let mut x = seed | 1;
    (0..n)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            x as u8
        })
        .collect()
}

fn apply(b: &mut Vec<u8>, op: &Op) {
    match *op {
        Op::Xor(a, m) => b[a] ^= m,
        Op::Set(a, v) => b[a] = v,
        Op::Trunc(n) => {
            assert!(n <= b.len());
            b.truncate(n)
        }
        Op::Del(a, n) => {
            b.drain(a..a + n);
        }
        Op::Ins(a, ref x) => {
            assert!(a <= b.len());
            b.splice(a..a, x.iter().copied());
        }
        Op::Rand(a, n, seed) => {
            assert!(a <= b.len());
            b.splice(a..a, xorshift_bytes(seed, n));
        }
        Op::Copy(s, n, d) => {
            assert!(d <= b.len());
            let piece = b[s..s + n].to_vec();
            b.splice(d..d, piece);
        }
        Op::Granule(a, g) => b[a + 6..a + 14].copy_from_slice(&g.to_le_bytes()),
        Op::Fix(a) => fix_crc(b, a),
        Op::FixAll => {
            for (at, _) in walk(b) {
                fix_crc(b, at);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 변형기 — 이 파일의 TOC·granule 계산은 검사기와 독립이다(검사기 코드를 부르지 않는다)
// ---------------------------------------------------------------------------

/// TOC 길이(48 kHz 샘플). 셀 수 없으면 None. `granule 다시 맞추기`에만 쓴다.
fn toc_samples(first: u8, second: Option<u8>) -> Option<u64> {
    let config = first >> 3;
    let frame: u64 = if config < 12 {
        [480, 960, 1920, 2880][(config & 3) as usize]
    } else if config < 16 {
        [480, 960][(config & 1) as usize]
    } else {
        [120, 240, 480, 960][(config & 3) as usize]
    };
    let count = match first & 3 {
        0 => 1,
        1 | 2 => 2,
        _ => u64::from(second? & 0x3F),
    };
    (count > 0 && frame * count <= 5760).then_some(frame * count)
}

struct Builder<'a> {
    rng: &'a mut Rng,
    buf: Vec<u8>,
    ops: Vec<Op>,
}

impl Builder<'_> {
    fn push(&mut self, op: Op) {
        apply(&mut self.buf, &op);
        self.ops.push(op);
    }
    fn pages(&self) -> Vec<(usize, usize)> {
        walk(&self.buf)
    }
    /// 쪽 하나(없으면 None). `audio`면 셋째 쪽부터를 더 자주 고른다.
    fn page(&mut self, audio: bool) -> Option<(usize, usize)> {
        let p = self.pages();
        if p.is_empty() {
            return None;
        }
        let i = if audio && p.len() > 2 && self.rng.chance(80) { 2 + self.rng.below(p.len() - 2) } else { self.rng.below(p.len()) };
        Some(p[i])
    }
    fn fix(&mut self, at: usize) {
        self.push(Op::Fix(at));
    }
    fn set_u16(&mut self, at: usize, v: u16) {
        let [a, b] = v.to_le_bytes();
        self.push(Op::Set(at, a));
        self.push(Op::Set(at + 1, b));
    }
    fn set_u32(&mut self, at: usize, v: u32) {
        for (k, x) in v.to_le_bytes().into_iter().enumerate() {
            self.push(Op::Set(at + k, x));
        }
    }
    fn random_bytes(&mut self, n: usize) -> Vec<u8> {
        (0..n).map(|_| self.rng.next() as u8).collect()
    }
    /// 무작위 바이트 `n`개 끼우기 — corpus에는 바이트 대신 씨앗만 적는다(`r`).
    fn insert_random(&mut self, at: usize, n: usize) {
        let seed = self.rng.next() as u32;
        self.push(Op::Rand(at, n, seed));
    }

    /// 패킷이 시작하는 본문 위치들(버퍼 절대 위치)과 그 패킷의 길이(이 쪽 안의 몫).
    fn packet_starts(&self, at: usize) -> Vec<(usize, usize)> {
        let b = &self.buf;
        let n = b[at + 26] as usize;
        let lacing = &b[at + 27..at + 27 + n];
        let mut body = at + 27 + n;
        let mut starting = b[at + 5] & 1 == 0;
        let mut out = Vec::new();
        let mut cur: Option<(usize, usize)> = None;
        for &l in lacing {
            if starting {
                cur = Some((body, 0));
            }
            if let Some(c) = cur.as_mut() {
                c.1 += l as usize;
            }
            body += l as usize;
            starting = l < 255;
            if starting {
                if let Some(c) = cur.take() {
                    out.push(c);
                }
            }
        }
        out
    }

    // ---- 전략들 ----

    fn bit_flip(&mut self) {
        if self.buf.is_empty() {
            return;
        }
        let at = self.rng.below(self.buf.len());
        let mask = 1u8 << self.rng.below(8);
        self.push(Op::Xor(at, mask));
        if self.rng.chance(70) {
            // 뒤집은 바이트가 든 쪽의 CRC를 맞춘다(쪽 머리를 건드렸으면 쪽 경계가 바뀌어 맞출 쪽이 없을 수도 있다)
            if let Some(&(p, _)) = self.pages().iter().rev().find(|(p, _)| *p <= at) {
                self.fix(p);
            }
        }
    }

    fn byte_set(&mut self) {
        if self.buf.is_empty() {
            return;
        }
        let at = self.rng.below(self.buf.len());
        let v = self.rng.pick(&[0u8, 1, 2, 3, 4, 7, 8, 0x0F, 0x10, 0x7F, 0x80, 0xFE, 0xFF]);
        self.push(Op::Set(at, v));
        if let Some(&(p, _)) = self.pages().iter().rev().find(|(p, _)| *p <= at) {
            self.fix(p);
        }
    }

    fn truncate(&mut self) {
        let p = self.pages();
        let len = self.buf.len();
        let n = if !p.is_empty() && self.rng.chance(50) {
            let (at, l) = p[self.rng.below(p.len())];
            let edge = if self.rng.chance(50) { at } else { at + l };
            (edge as i64 + self.rng.below(7) as i64 - 3).clamp(0, len as i64) as usize
        } else {
            self.rng.below(len + 1)
        };
        self.push(Op::Trunc(n));
    }

    fn page_delete(&mut self) {
        if let Some((at, l)) = self.page(true) {
            self.push(Op::Del(at, l));
        }
    }

    fn page_duplicate(&mut self) {
        let p = self.pages();
        if p.is_empty() {
            return;
        }
        let (at, l) = self.page(true).unwrap();
        // 자기 뒤, 아무 쪽 경계, 또는 끝
        let dst = match self.rng.below(3) {
            0 => at + l,
            1 => p[self.rng.below(p.len())].0,
            _ => self.buf.len(),
        };
        self.push(Op::Copy(at, l, dst));
    }

    fn page_move(&mut self) {
        let p = self.pages();
        if p.len() < 2 {
            return;
        }
        let i = self.rng.below(p.len());
        let mut j = self.rng.below(p.len() + 1);
        if j == i || j == i + 1 {
            j = if i + 2 <= p.len() { i + 2 } else { 0 };
        }
        let (at, l) = p[i];
        let dst = if j == p.len() { p[p.len() - 1].0 + p[p.len() - 1].1 } else { p[j].0 };
        self.push(Op::Copy(at, l, dst));
        let src = if dst <= at { at + l } else { at };
        self.push(Op::Del(src, l));
    }

    /// 세그먼트 표 값 하나를 바꾼다. `consistent`면 본문도 그만큼 늘리거나 줄여 쪽 경계를 지킨다(검사가 깊이 들어간다).
    fn lacing_edit(&mut self, consistent: bool) {
        let Some((at, _)) = self.page(true) else { return };
        let n = self.buf[at + 26] as usize;
        if n == 0 {
            return;
        }
        let k = self.rng.below(n);
        let old = self.buf[at + 27 + k] as usize;
        let new = match self.rng.below(6) {
            0 => 0,
            1 => 255,
            2 => old.saturating_sub(1),
            3 => (old + 1).min(255),
            4 => 254,
            _ => self.rng.below(256),
        };
        self.push(Op::Set(at + 27 + k, new as u8));
        if consistent {
            let seg_end = at + 27 + n + self.buf[at + 27..at + 27 + k].iter().map(|&l| l as usize).sum::<usize>() + old;
            if new > old {
                self.insert_random(seg_end, new - old);
            } else if new < old {
                self.push(Op::Del(seg_end - (old - new), old - new));
            }
        }
        self.fix(at);
    }

    /// 세그먼트를 하나 더하거나(끝에) 뺀다(끝 것). 본문도 같이 고친다.
    fn segment_add_remove(&mut self) {
        let Some((at, l)) = self.page(true) else { return };
        let n = self.buf[at + 26] as usize;
        if self.rng.chance(50) && n < 255 {
            let v = self.rng.pick(&[0usize, 1, 2, 3, 100, 254, 255]);
            self.push(Op::Set(at + 26, (n + 1) as u8));
            self.push(Op::Ins(at + 27 + n, vec![v as u8]));
            self.insert_random(at + l + 1, v);
            if v > 0 {
                let toc = self.rng.pick(&[0xFCu8, 0xFF, 0xE3, 0x78, 0x00]);
                self.push(Op::Set(at + l + 1, toc));
            }
        } else if n > 0 {
            let last = self.buf[at + 27 + n - 1] as usize;
            self.push(Op::Set(at + 26, (n - 1) as u8));
            self.push(Op::Del(at + 27 + n - 1, 1));
            let end = at + l - 1;
            self.push(Op::Del(end - last, last));
        }
        self.fix(at);
    }

    fn flags_edit(&mut self) {
        let audio = self.rng.chance(70);
        let Some((at, _)) = self.page(audio) else { return };
        let old = self.buf[at + 5];
        let v = match self.rng.below(5) {
            0 => old ^ (1 << self.rng.below(3)),
            1 => self.rng.pick(&[0u8, 1, 2, 3, 4, 5, 6, 7]),
            2 => old | 0x08,
            3 => old | (1 << (3 + self.rng.below(5))),
            _ => self.rng.next() as u8,
        };
        self.push(Op::Set(at + 5, v));
        self.fix(at);
    }

    fn granule_value(&mut self, cur: u64, pre_skip: u64) -> u64 {
        let d = self.rng.pick(&[1u64, 2, 120, 240, 312, 388, 480, 960, 4799, 4800, 4801]);
        match self.rng.below(12) {
            0 => 0,
            1 => u64::MAX,
            2 => cur.wrapping_add(d),
            3 => cur.wrapping_sub(d),
            4 => (1u64 << 53) - 1,
            5 => 1u64 << 53,
            6 => i64::MAX as u64,
            7 => 1u64 << 63,
            8 => u64::MAX - 1,
            9 => pre_skip + SERVER_MAX_FRAMES + self.rng.below(3) as u64 - 1,
            10 => pre_skip + self.rng.below(3) as u64,
            _ => self.rng.next() >> self.rng.below(64),
        }
    }

    fn pre_skip(&self) -> u64 {
        // 첫 쪽 본문의 바이트 10..12(첫 쪽이 온전할 때만 뜻이 있다)
        let p = walk(&self.buf);
        if let Some(&(at, _)) = p.first() {
            let body = at + 27 + self.buf[at + 26] as usize;
            if body + 12 <= self.buf.len() {
                return u64::from(u16::from_le_bytes([self.buf[body + 10], self.buf[body + 11]]));
            }
        }
        0
    }

    fn granule_edit(&mut self) {
        let Some((at, _)) = self.page(true) else { return };
        let cur = u64::from_le_bytes(self.buf[at + 6..at + 14].try_into().unwrap());
        let ps = self.pre_skip();
        let g = self.granule_value(cur, ps);
        self.push(Op::Granule(at, g));
        self.fix(at);
    }

    fn header_misc(&mut self) {
        let Some((at, _)) = self.page(true) else { return };
        match self.rng.below(4) {
            0 => {
                let v = self.rng.pick(&[1u8, 2, 0x80, 0xFF]);
                self.push(Op::Set(at + 4, v)) // 버전
            }
            1 => {
                let serial = u32::from_le_bytes(self.buf[at + 14..at + 18].try_into().unwrap());
                let v = serial ^ (1 << self.rng.below(32));
                self.set_u32(at + 14, v)
            }
            2 => {
                let v = self.rng.next() as u32;
                self.set_u32(at + 18, v) // 순번(보지 않는다 — 통과해야 한다)
            }
            _ => {
                let v = self.rng.pick(&[b'o', b'G', b'S', 0]);
                let k = self.rng.below(4);
                self.push(Op::Set(at + k, v)) // 캡처
            }
        }
        self.fix(at);
    }

    /// `OpusHead` 칸: 여러 칸을 한꺼번에 고치기도 한다(검사 순서가 갈리는 자리).
    fn opus_head_edit(&mut self) {
        let p = self.pages();
        let Some(&(at, _)) = p.first() else { return };
        let body = at + 27 + self.buf[at + 26] as usize;
        let n = 1 + self.rng.below(3);
        for _ in 0..n {
            let blen = self.buf.len();
            match self.rng.below(7) {
                0 if body + 9 <= blen => {
                    let v = self.rng.pick(&[0u8, 1, 2, 3, 15, 16, 0x81, 255]);
                    self.push(Op::Set(body + 8, v))
                }
                1 if body + 10 <= blen => {
                    let v = self.rng.pick(&[0u8, 1, 2, 3, 8, 255]);
                    self.push(Op::Set(body + 9, v))
                }
                2 if body + 19 <= blen => {
                    let v = self.rng.pick(&[0u8, 1, 2, 255]);
                    self.push(Op::Set(body + 18, v))
                }
                3 if body + 12 <= blen => {
                    let v = self.rng.pick(&[0u16, 1, 311, 312, 313, 3840, 65535]);
                    self.set_u16(body + 10, v)
                }
                4 if body + 18 <= blen => {
                    let v = self.rng.pick(&[0i16, 3072, 3073, -3072, -3073, i16::MAX, i16::MIN, -1536]);
                    self.set_u16(body + 16, v as u16)
                }
                5 if body + 8 <= blen => {
                    let k = self.rng.below(8);
                    let v = self.rng.pick(&[b'X', b'o', 0]);
                    self.push(Op::Set(body + k, v))
                }
                _ => {
                    // 길이: 첫 쪽 세그먼트 표를 고쳐 본문을 늘리거나 줄인다
                    if self.buf[at + 26] >= 1 {
                        let nseg = self.buf[at + 26] as usize;
                        let old = self.buf[at + 27 + nseg - 1] as usize;
                        let new = self.rng.pick(&[0usize, 8, 9, 10, 18, 19, 20, 21, 255]).min(old + 64);
                        self.push(Op::Set(at + 27 + nseg - 1, new as u8));
                        let end = body + self.buf[at + 27..at + 27 + nseg - 1].iter().map(|&l| l as usize).sum::<usize>() + old;
                        if new > old {
                            self.insert_random(end, new - old);
                        } else if new < old {
                            self.push(Op::Del(end - (old - new), old - new));
                        }
                    }
                }
            }
        }
        self.fix(at);
    }

    fn opus_tags_edit(&mut self) {
        let p = self.pages();
        let Some(&(at, _)) = p.get(1) else { return };
        let body = at + 27 + self.buf[at + 26] as usize;
        let k = self.rng.below(8);
        if body + k < self.buf.len() {
            let v = self.rng.pick(&[b'X', b'H', 0]);
            self.push(Op::Set(body + k, v));
        }
        if self.rng.chance(30) {
            // 순서를 바꿔 OpusHead·OpusTags 둘 다 머리 쪽에 둔다
            self.page_move();
            return;
        }
        self.fix(at);
    }

    fn toc_edit(&mut self) {
        let Some((at, _)) = self.page(true) else { return };
        let starts = self.packet_starts(at);
        let starts: Vec<_> = starts.into_iter().filter(|&(_, l)| l > 0).collect();
        if starts.is_empty() {
            return;
        }
        let (pos, len) = starts[self.rng.below(starts.len())];
        let toc = match self.rng.below(6) {
            0 => self.rng.pick(&[0x00u8, 0x48, 0x60, 0x78, 0x7C, 0x7F, 0x80, 0x83, 0xE0, 0xE3, 0xF3, 0xFC, 0xFD, 0xFE, 0xFF]),
            1 => self.buf[pos] ^ 3, // 프레임 수 코드
            2 => self.buf[pos] ^ (1 << (3 + self.rng.below(5))), // config
            _ => self.rng.next() as u8,
        };
        self.push(Op::Set(pos, toc));
        if len >= 2 && toc & 3 == 3 && self.rng.chance(60) {
            let v = self.rng.pick(&[0u8, 1, 2, 6, 12, 24, 48, 49, 63, 0x80 | 6, 0x40 | 3, 0xFF]);
            self.push(Op::Set(pos + 1, v));
        }
        self.fix(at);
    }

    fn garbage(&mut self) {
        let n = 1 + self.rng.below(16);
        let mut bytes = self.random_bytes(n);
        if self.rng.chance(30) && bytes.len() >= 4 {
            bytes[..4].copy_from_slice(b"OggS");
        }
        let at = match self.rng.below(3) {
            0 => self.buf.len(),
            1 => {
                let p = self.pages();
                if p.is_empty() {
                    0
                } else {
                    p[self.rng.below(p.len())].0
                }
            }
            _ => self.rng.below(self.buf.len() + 1),
        };
        self.push(Op::Ins(at, bytes));
    }

    fn range_copy(&mut self) {
        let len = self.buf.len();
        if len == 0 {
            return;
        }
        let s = self.rng.below(len);
        let n = 1 + self.rng.below((len - s).min(64));
        let d = self.rng.below(len + 1);
        self.push(Op::Copy(s, n, d));
        if self.rng.chance(50) {
            self.push(Op::FixAll);
        }
    }

    /// 끝 쪽: EOS를 옮기거나 끝 자르기 경계를 건드린다.
    fn end_edit(&mut self) {
        let p = self.pages();
        let Some(&(at, _)) = p.last() else { return };
        let ps = self.pre_skip();
        match self.rng.below(4) {
            0 => {
                let v = self.buf[at + 5] & !4;
                self.push(Op::Set(at + 5, v)); // EOS 끄기
            }
            1 if p.len() >= 2 => {
                let (q, _) = p[p.len() - 2];
                let v = self.buf[q + 5] | 4;
                self.push(Op::Set(q + 5, v)); // 앞 쪽에 EOS
                self.fix(q);
            }
            2 => {
                let g = self.rng.pick(&[ps, ps + 1, ps.saturating_sub(1), 0]);
                self.push(Op::Granule(at, g));
            }
            _ => {
                let cur = u64::from_le_bytes(self.buf[at + 6..at + 14].try_into().unwrap());
                let d = self.rng.pick(&[1u64, 959, 960, 961, 4799, 4800, 4801]);
                let g = if self.rng.chance(50) { cur.wrapping_sub(d) } else { cur.wrapping_add(d) };
                self.push(Op::Granule(at, g));
            }
        }
        self.fix(at);
    }

    /// 마지막 쪽에 한 바이트짜리 패킷(TOC만)을 몇 개 더하고 granule을 다시 맞춘다 — 길이 한도(`too-long`)·한도 바로 위아래에 닿는다.
    fn extend(&mut self) {
        let p = self.pages();
        let Some(&(at, l)) = p.last() else { return };
        let n = self.buf[at + 26] as usize;
        let k = (1 + self.rng.below(3)).min(255 - n);
        if k == 0 || n == 0 || self.buf[at + 27 + n - 1] == 255 {
            return;
        }
        let toc = self.rng.pick(&[0xFCu8, 0xF8, 0xE0, 0xFD]);
        self.push(Op::Set(at + 26, (n + k) as u8));
        self.push(Op::Ins(at + 27 + n, vec![1; k]));
        self.push(Op::Ins(at + l + k, vec![toc; k]));
        self.regranule();
        self.fix(at);
    }

    /// 오디오 쪽 granule을 이 파일의 TOC 계산으로 다시 맞춘다(TOC·세그먼트를 고친 뒤에도 granule 검사 너머로 가게).
    /// 마지막 쪽은 끝 자르기를 그 쪽 길이 합 안에서 무작위로 둔다.
    fn regranule(&mut self) {
        let p = self.pages();
        if p.len() < 3 {
            return;
        }
        let mut cum = 0u64;
        let mut in_pkt = false;
        let mut head = [0u8; 2];
        let mut plen = 0usize;
        let last = p.len() - 1;
        for (i, &(at, _)) in p.iter().enumerate().skip(2) {
            let n = self.buf[at + 26] as usize;
            let mut body = at + 27 + n;
            let mut ended = 0u64;
            let mut any = false;
            for k in 0..n {
                let l = self.buf[at + 27 + k] as usize;
                if !in_pkt {
                    in_pkt = true;
                    plen = 0;
                }
                let take = l.min(2usize.saturating_sub(plen));
                if take > 0 {
                    head[plen..plen + take].copy_from_slice(&self.buf[body..body + take]);
                }
                plen += l;
                body += l;
                if l < 255 {
                    in_pkt = false;
                    any = true;
                    let second = (plen >= 2).then_some(head[1]);
                    ended += if plen == 0 { 0 } else { toc_samples(head[0], second).unwrap_or(0) };
                }
            }
            cum += ended;
            let g = if !any {
                u64::MAX
            } else if i == last && ended > 0 {
                cum - self.rng.below(ended as usize) as u64
            } else {
                cum
            };
            if u64::from_le_bytes(self.buf[at + 6..at + 14].try_into().unwrap()) != g {
                self.push(Op::Granule(at, g));
                self.fix(at);
            }
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash, PartialOrd, Ord)]
enum Strategy {
    BitFlip,
    ByteSet,
    Truncate,
    PageDelete,
    PageDuplicate,
    PageMove,
    LacingRaw,
    LacingConsistent,
    SegmentAddRemove,
    Flags,
    Granule,
    HeaderMisc,
    OpusHead,
    OpusTags,
    Toc,
    Garbage,
    RangeCopy,
    End,
    Extend,
}

impl Strategy {
    const ALL: [Strategy; 19] = [
        Strategy::Extend,
        Strategy::BitFlip,
        Strategy::ByteSet,
        Strategy::Truncate,
        Strategy::PageDelete,
        Strategy::PageDuplicate,
        Strategy::PageMove,
        Strategy::LacingRaw,
        Strategy::LacingConsistent,
        Strategy::SegmentAddRemove,
        Strategy::Flags,
        Strategy::Granule,
        Strategy::HeaderMisc,
        Strategy::OpusHead,
        Strategy::OpusTags,
        Strategy::Toc,
        Strategy::Garbage,
        Strategy::RangeCopy,
        Strategy::End,
    ];
    fn name(self) -> &'static str {
        match self {
            Strategy::BitFlip => "bit-flip",
            Strategy::ByteSet => "byte-set",
            Strategy::Truncate => "truncate",
            Strategy::PageDelete => "page-delete",
            Strategy::PageDuplicate => "page-duplicate",
            Strategy::PageMove => "page-move",
            Strategy::LacingRaw => "lacing-raw",
            Strategy::LacingConsistent => "lacing",
            Strategy::SegmentAddRemove => "segment",
            Strategy::Flags => "flags",
            Strategy::Granule => "granule",
            Strategy::HeaderMisc => "header",
            Strategy::OpusHead => "opus-head",
            Strategy::OpusTags => "opus-tags",
            Strategy::Toc => "toc",
            Strategy::Garbage => "garbage",
            Strategy::RangeCopy => "range-copy",
            Strategy::End => "end",
            Strategy::Extend => "extend",
        }
    }
}

struct Case {
    base: usize,
    name: String,
    ops: Vec<Op>,
    bytes: Vec<u8>,
}

fn generate(seed: u64, n: usize, bases: &[Vec<u8>]) -> Vec<Case> {
    let mut rng = Rng(seed);
    (0..n)
        .map(|_| {
            let base = rng.below(bases.len());
            let mut b = Builder { rng: &mut rng, buf: bases[base].clone(), ops: Vec::new() };
            let steps = match b.rng.below(10) {
                0..=5 => 1,
                6..=8 => 2,
                _ => 3,
            };
            let mut names = Vec::new();
            for _ in 0..steps {
                let s = b.rng.pick(&Strategy::ALL);
                names.push(s.name());
                match s {
                    Strategy::BitFlip => b.bit_flip(),
                    Strategy::ByteSet => b.byte_set(),
                    Strategy::Truncate => b.truncate(),
                    Strategy::PageDelete => b.page_delete(),
                    Strategy::PageDuplicate => b.page_duplicate(),
                    Strategy::PageMove => b.page_move(),
                    Strategy::LacingRaw => b.lacing_edit(false),
                    Strategy::LacingConsistent => b.lacing_edit(true),
                    Strategy::SegmentAddRemove => b.segment_add_remove(),
                    Strategy::Flags => b.flags_edit(),
                    Strategy::Granule => b.granule_edit(),
                    Strategy::HeaderMisc => b.header_misc(),
                    Strategy::OpusHead => b.opus_head_edit(),
                    Strategy::OpusTags => b.opus_tags_edit(),
                    Strategy::Toc => b.toc_edit(),
                    Strategy::Garbage => b.garbage(),
                    Strategy::RangeCopy => b.range_copy(),
                    Strategy::End => b.end_edit(),
                    Strategy::Extend => b.extend(),
                }
            }
            // 구조를 바꾼 변형은 granule을 다시 맞춰 granule 검사 너머의 규칙(packet·packet-size·opus-mode·end-trim·too-long …)에 닿게 한다
            if b.rng.chance(25) {
                names.push("regranule");
                b.regranule();
            }
            if b.rng.chance(30) {
                b.push(Op::FixAll);
            }
            Case { base, name: names.join("+"), ops: b.ops, bytes: b.buf }
        })
        .collect()
}

// ---------------------------------------------------------------------------
// 판정과 corpus
// ---------------------------------------------------------------------------

#[derive(Clone, PartialEq, Eq, Debug)]
enum Verdict {
    Ok { frames: u64 },
    Bad { verdict: &'static str, rule: &'static str },
}

struct Run {
    verdict: Verdict,
    took: Duration,
    /// 검사 중 늘어난 할당의 최댓값(바이트). 입력 바이트(`Arc`)는 검사 전에 잡혀 있어 들지 않는다.
    peak_extra: usize,
    memory_bytes: usize,
}

/// 감시견: 검사가 돌아오지 않으면(무한 루프) `CASE_TIME_LIMIT` 단언은 끝내 재지 못한다. 별도 스레드가 지금 사례와 시작 시각을 보고
/// `HANG_LIMIT`를 넘으면 사례 번호를 찍고 프로세스를 끝낸다(CI 잡 시간 한도까지 멈춰 있지 않게, 어느 사례인지 남게).
/// 서버 쪽은 같은 corpus라 여기서 찾은 번호로 재현한다(동기 검사는 이벤트 루프를 막아 node 안에서 감시할 수 없다).
const HANG_LIMIT: Duration = Duration::from_secs(10);
/// 지금 검사 중인 사례 번호 + 1(0 = 검사 중 아님)과 그 시작 시각(`epoch()`부터 ms).
static CURRENT_CASE: AtomicU64 = AtomicU64::new(0);
static CASE_STARTED_MS: AtomicU64 = AtomicU64::new(0);

fn epoch() -> Instant {
    static EPOCH: OnceLock<Instant> = OnceLock::new();
    *EPOCH.get_or_init(Instant::now)
}

fn start_watchdog() {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        epoch();
        std::thread::spawn(|| loop {
            std::thread::sleep(Duration::from_millis(100));
            let case = CURRENT_CASE.load(Ordering::Acquire);
            let started = CASE_STARTED_MS.load(Ordering::Acquire);
            let now = epoch().elapsed().as_millis() as u64;
            if case != 0 && now.saturating_sub(started) > HANG_LIMIT.as_millis() as u64 {
                eprintln!("ogg 차등 퍼징: 사례 {}의 검사가 {:?} 넘게 돌아오지 않는다(무한 루프) — 중단", case - 1, HANG_LIMIT);
                std::process::abort();
            }
        });
    });
}

fn run(case: usize, bytes: &[u8]) -> Run {
    let data: Arc<[u8]> = Arc::from(bytes);
    let before = LIVE.load(Ordering::Relaxed);
    PEAK.store(before, Ordering::Relaxed);
    CASE_STARTED_MS.store(epoch().elapsed().as_millis() as u64, Ordering::Release);
    CURRENT_CASE.store(case as u64 + 1, Ordering::Release);
    let t = Instant::now();
    let res = std::panic::catch_unwind(|| OggOpusStem::parse(data.clone(), SERVER_MAX_FRAMES));
    let took = t.elapsed();
    CURRENT_CASE.store(0, Ordering::Release);
    let peak_extra = PEAK.load(Ordering::Relaxed).saturating_sub(before);
    let res = res.unwrap_or_else(|_| panic!("OggOpusStem::parse가 panic했다(입력 {} 바이트)", bytes.len()));
    let (verdict, memory_bytes) = match res {
        Ok(s) => (Verdict::Ok { frames: s.frames() }, s.memory_bytes()),
        Err(e) => (Verdict::Bad { verdict: e.verdict(), rule: e.code() }, 0),
    };
    Run { verdict, took, peak_extra, memory_bytes }
}

/// 문서의 메모리 상한(`OggOpusStem::memory_bytes`): 압축본 + 색인. 색인 한 칸 16바이트, 끝나는 패킷이 있는 쪽마다 한 칸이고
/// 쪽은 최소 28바이트(머리 27 + 세그먼트 1)라 색인 ≤ 압축본 × 16 / 28. 검사 중에는 `Vec`이 두 배씩 자라므로(옮기는 동안 옛 블록과
/// 새 블록이 같이 있다) 그 세 배를 상한으로 둔다.
fn alloc_cap(len: usize) -> usize {
    3 * (len / 28 + 1) * 16 + (len / 4096 + 1) * 16 + 256
}

struct Stats {
    by_rule: std::collections::BTreeMap<String, usize>,
    by_strategy: std::collections::BTreeMap<String, usize>,
    max_took: Duration,
    max_peak_ratio: f64,
    max_peak: usize,
}

fn corpus(seed: u64, n: usize) -> (String, Stats) {
    let dir = fixture_dir();
    let bases: Vec<Vec<u8>> = BASES.iter().map(|f| std::fs::read(dir.join(f)).unwrap_or_else(|e| panic!("{f}: {e}"))).collect();
    let cases = generate(seed, n, &bases);
    let mut out = String::new();
    writeln!(out, "{{\"version\":1,\"seed\":{seed},\"maxFrames\":{SERVER_MAX_FRAMES},").unwrap();
    out.push_str("\"bases\":[");
    for (i, (f, b)) in BASES.iter().zip(&bases).enumerate() {
        if i > 0 {
            out.push(',');
        }
        write!(out, "{{\"file\":\"{f}\",\"bytes\":{}}}", b.len()).unwrap();
    }
    out.push_str("],\n\"cases\":[\n");
    let mut stats = Stats {
        by_rule: Default::default(),
        by_strategy: Default::default(),
        max_took: Duration::ZERO,
        max_peak_ratio: 0.0,
        max_peak: 0,
    };
    start_watchdog();
    for (i, c) in cases.iter().enumerate() {
        let r = run(i, &c.bytes);
        assert!(r.took < CASE_TIME_LIMIT, "사례 {i}({}): 검사가 {:?} 걸렸다", c.name, r.took);
        let cap = alloc_cap(c.bytes.len());
        assert!(r.peak_extra <= cap, "사례 {i}({}): 검사 중 할당 {} > 상한 {cap}(입력 {})", c.name, r.peak_extra, c.bytes.len());
        if r.memory_bytes > 0 {
            assert!(
                r.memory_bytes <= c.bytes.len() + (c.bytes.len() / 28 + 1) * 16,
                "사례 {i}({}): memory_bytes {} — 문서 상한 밖(입력 {})",
                c.name,
                r.memory_bytes,
                c.bytes.len()
            );
        }
        stats.max_took = stats.max_took.max(r.took);
        stats.max_peak = stats.max_peak.max(r.peak_extra);
        if !c.bytes.is_empty() {
            stats.max_peak_ratio = stats.max_peak_ratio.max(r.peak_extra as f64 / c.bytes.len() as f64);
        }
        let rule = match &r.verdict {
            Verdict::Ok { .. } => "ok",
            Verdict::Bad { rule, .. } => rule,
        };
        *stats.by_rule.entry(rule.to_string()).or_default() += 1;
        for s in c.name.split('+') {
            *stats.by_strategy.entry(s.to_string()).or_default() += 1;
        }
        write!(out, "{{\"b\":{},\"m\":\"{}\",\"o\":[", c.base, c.name).unwrap();
        for (k, op) in c.ops.iter().enumerate() {
            if k > 0 {
                out.push(',');
            }
            op.json(&mut out);
        }
        out.push_str("],");
        match r.verdict {
            Verdict::Ok { frames } => write!(out, "\"r\":\"ok\",\"fr\":{frames}}}").unwrap(),
            // 판정은 사유에서 정해진다(`too-long`만 `too-long`, 나머지 `unsupported-format` — 계약). 엔진이 그 대응을 지키는지 여기서 본다
            Verdict::Bad { verdict, rule } => {
                assert_eq!(verdict, if rule == "too-long" { "too-long" } else { "unsupported-format" }, "사례 {i}");
                write!(out, "\"r\":\"{rule}\"}}").unwrap()
            }
        }
        out.push_str(if i + 1 < cases.len() { ",\n" } else { "\n" });
    }
    out.push_str("]}\n");
    (out, stats)
}

/// `OggError`의 모든 사유 코드. match가 빠짐없어야 컴파일되므로 사유가 늘면 여기도 늘어야 한다(목록과 enum이 어긋나지 않는다).
fn all_rules() -> Vec<&'static str> {
    use OggError::*;
    let all = [
        Truncated, Capture, PageVersion, PageFlags, Crc, Serial, Bos, OpusHead, Channels, Mapping, Gain, OpusTags, HeaderGranule, Continued,
        Packet, OpusMode, PacketSize, Granule, Eos, NoEos, EndTrim, PreSkip, ZeroLength, DanglingPacket, TrailingBytes, NoAudio, TooLong,
    ];
    for e in all {
        match e {
            Truncated | Capture | PageVersion | PageFlags | Crc | Serial | Bos | OpusHead | Channels | Mapping | Gain | OpusTags
            | HeaderGranule | Continued | Packet | OpusMode | PacketSize | Granule | Eos | NoEos | EndTrim | PreSkip | ZeroLength
            | DanglingPacket | TrailingBytes | NoAudio | TooLong => {}
        }
    }
    all.iter().map(|e| e.code()).collect()
}

fn report(stats: &Stats, n: usize, took: Duration) {
    eprintln!("ogg 차등 퍼징: 사례 {n}개, {:.2}초(만들기 + 엔진 판정)", took.as_secs_f64());
    eprintln!("  사례당 최대 {:?}, 검사 중 할당 최대 {} 바이트(입력 대비 최대 {:.3})", stats.max_took, stats.max_peak, stats.max_peak_ratio);
    eprintln!("  판정: {:?}", stats.by_rule);
    eprintln!("  전략: {:?}", stats.by_strategy);
}

/// CI 판: corpus를 만들어 디스크와 견준다(`BAND_BACKING_FIXTURES_BLESS=1`이면 다시 쓰고 실패로 끝난다).
#[test]
fn differential_corpus_matches_engine() {
    let t = Instant::now();
    let (text, stats) = corpus(CI_SEED, CI_CASES);
    report(&stats, CI_CASES, t.elapsed());
    // 전략·판정이 고루 나오는가(변형기가 조용히 망가져 모두 `crc`로 떨어지는 것을 막는다)
    assert!(stats.by_rule.get("ok").copied().unwrap_or(0) >= CI_CASES / 50, "통과 사례가 너무 적다: {:?}", stats.by_rule);
    // 모든 거부 사유가 한 번 이상 나온다 — 변형기가 망가져 깊은 규칙(`too-long`·`end-trim`·`pre-skip` …)이 조용히 빠지지 않게
    let missing: Vec<_> = all_rules().into_iter().filter(|r| !stats.by_rule.contains_key(*r)).collect();
    assert!(missing.is_empty(), "corpus에 한 번도 나오지 않은 사유: {missing:?} (분포 {:?})", stats.by_rule);
    let path = fixture_dir().join("fuzz/corpus.json");
    if std::env::var("BAND_BACKING_FIXTURES_BLESS").as_deref() == Ok("1") {
        let disk = std::fs::read_to_string(&path).ok().map(|s| s.replace("\r\n", "\n"));
        if disk.as_deref() != Some(text.as_str()) {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, &text).unwrap();
            panic!("fuzz/corpus.json을 다시 썼다 — diff를 보고 커밋한 뒤 환경변수 없이 다시 돌릴 것");
        }
    }
    let disk = std::fs::read_to_string(&path).expect("fixtures/backing-ogg/fuzz/corpus.json").replace("\r\n", "\n");
    if disk != text {
        let line = disk.lines().zip(text.lines()).position(|(a, b)| a != b).unwrap_or(0);
        panic!(
            "fuzz/corpus.json이 변형기·엔진 판정과 다르다(첫 차이 {}줄: 디스크 {:?} / 지금 {:?}). 규칙을 바꿨으면 BAND_BACKING_FIXTURES_BLESS=1로 다시 쓰고 서버 시험도 돌릴 것",
            line + 1,
            disk.lines().nth(line),
            text.lines().nth(line)
        );
    }
}

/// 긴 판(손으로): `BAND_FUZZ_LONG=1`, 사례 수 `BAND_FUZZ_ITERS`(기본 100,000), 시드 `BAND_OGG_FUZZ_SEED`(기본 1),
/// 출력 `BAND_OGG_FUZZ_OUT`(기본 `<target>/tmp/ogg-fuzz-long.json`). 서버 쪽은 `BAND_OGG_FUZZ_CORPUS=<출력>`으로 같은 시험을 돌린다.
#[test]
#[ignore]
fn differential_corpus_long() {
    if std::env::var_os("BAND_FUZZ_LONG").is_none_or(|v| v != "1") {
        eprintln!("differential_corpus_long: BAND_FUZZ_LONG=1이 아니라 건너뜀");
        return;
    }
    let n = std::env::var("BAND_FUZZ_ITERS").ok().and_then(|v| v.parse().ok()).unwrap_or(100_000);
    let seed = std::env::var("BAND_OGG_FUZZ_SEED").ok().and_then(|v| v.parse().ok()).unwrap_or(1);
    let out = std::env::var_os("BAND_OGG_FUZZ_OUT")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join("ogg-fuzz-long.json"));
    let t = Instant::now();
    let (text, stats) = corpus(seed, n);
    report(&stats, n, t.elapsed());
    std::fs::write(&out, text).unwrap();
    eprintln!("  corpus: {}", out.display());
}
