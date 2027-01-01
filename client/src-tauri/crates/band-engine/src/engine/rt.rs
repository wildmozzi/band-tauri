//! 실시간 오디오 콜백 (설계 문서 1.1절).
//!
//! 이 모듈의 `process` 함수들은 오디오 장치 스레드에서 호출된다. 금지 사항:
//! 힙 할당, Mutex, 시스템콜, 로그, panic 가능 코드(슬라이스·변수 인덱싱은 `get`/`get_mut`/`let-else`로만 — 리터럴 인덱스는
//! 고정 길이 배열(`as_chunks::<2>`)이나 길이를 확인한 슬라이스에만. `tests/architecture/` `rt_index_sites`가 범위·변수 인덱싱을 막는다, #309 M2).
//! 사용하는 것은 사전 할당된 SPSC 링(ringbuf, wait-free)과 원자값뿐이다.
//!
//! ## 콜백 구동 믹스 (P1-0)
//! 출력 콜백은 소스(로컬 모니터 1개 + 피어별 1개)마다 있는 **디코드된 PCM 링**에서 필요한 프레임만큼
//! 직접 꺼내 게인·팬을 곱해 섞는다. 믹스된 출력 링이 따로 없으므로 "출력 링 ≈ 장치 버퍼 1개" 하한이 없다.
//! 디코드·지터 제어·은닉은 워커(비RT)가 소스 링에 미리 넣는다(`worker/`, engine-notes "콜백 구동 믹스").
//! 게인은 워커가 원자값으로 넣어 두고, 소스 레벨과 링 부족(언더런 프레임 수)은 콜백이 원자값으로 알린다.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::Arc;
use std::time::Instant;

use ringbuf::traits::{Consumer, Observer, Producer, Split};
use ringbuf::{HeapCons, HeapProd, HeapRb};

use band_dsp::config::MAX_DEVICE_RATE;
use band_dsp::mixer::{soft_clip, MixControls};
use band_dsp::stats::{AtomicF32, AudioCounters, LevelAcc};

/// 콜백 내부 처리 단위(프레임). 스크래치 버퍼 크기를 결정한다.
const RT_CHUNK_FRAMES: usize = 256;

/// 장치 레이트 상한(`band_dsp::config::MAX_DEVICE_RATE`, 그보다 높은 장치는 워커가 거절). 아래 링 용량은 모두 이 값에서 계산한다(#309 M1).
const MAX_RATE: usize = MAX_DEVICE_RATE as usize;

/// 입력 링 용량: 상한 레이트(192kHz) × 2ch × 0.25초. 지원하는 장치 레이트(상한 이하)에서는 늘 0.25초 이상이다.
pub(crate) const RING_CAPACITY: usize = MAX_RATE / 4 * 2;

/// 제곱합 → 0..1 선형 RMS. 샘플이 없으면 0.
#[inline]
pub(crate) fn rms_of(sum_sq: f32, count: usize) -> f32 {
    if count == 0 {
        0.0
    } else {
        (sum_sq / count as f32).sqrt().min(1.0)
    }
}

/// 장치 샘플 포맷 ↔ f32 변환.
pub trait RtSample: Copy + Send + 'static {
    fn to_f32(self) -> f32;
    fn from_f32(v: f32) -> Self;
    const SILENCE: Self;
}

impl RtSample for f32 {
    #[inline]
    fn to_f32(self) -> f32 {
        self
    }
    #[inline]
    fn from_f32(v: f32) -> Self {
        v
    }
    const SILENCE: Self = 0.0;
}

impl RtSample for i16 {
    #[inline]
    fn to_f32(self) -> f32 {
        self as f32 / 32768.0
    }
    #[inline]
    fn from_f32(v: f32) -> Self {
        (v.clamp(-1.0, 1.0) * 32767.0) as i16
    }
    const SILENCE: Self = 0;
}

impl RtSample for i32 {
    #[inline]
    fn to_f32(self) -> f32 {
        (self as f64 / 2_147_483_648.0) as f32
    }
    #[inline]
    fn from_f32(v: f32) -> Self {
        (v.clamp(-1.0, 1.0) as f64 * 2_147_483_647.0) as i32
    }
    const SILENCE: Self = 0;
}

impl RtSample for u16 {
    #[inline]
    fn to_f32(self) -> f32 {
        (self as f32 - 32768.0) / 32768.0
    }
    #[inline]
    fn from_f32(v: f32) -> Self {
        ((v.clamp(-1.0, 1.0) * 32767.0) + 32768.0) as u16
    }
    const SILENCE: Self = 32768;
}

// ============================================================================
// 지연 측정(P1-1) RT 끝점. 비RT 쪽 절차·분석은 `measure/`(`loopback`·`echo`·`analysis`).
// ============================================================================

/// 측정 자극 링 용량(장치 레이트 모노 샘플): 상한 레이트에서 0.25초.
pub(crate) const STIM_RING_CAPACITY: usize = MAX_RATE / 4;
/// 측정 녹음 링 용량(장치 레이트 모노 샘플): 상한 레이트에서 0.5초. 측정 스레드가 계속 비운다.
pub(crate) const CAPTURE_RING_CAPACITY: usize = MAX_RATE / 2;

/// 측정 제어(측정 스레드 ↔ 입·출력 콜백). 모두 원자값이다.
///
/// 요청 번호(`*_req`)가 바뀌면 콜백이 그 콜백의 첫 프레임 위치(장치 프레임 카운터)를 `*_start`에 적고
/// 같은 번호를 `*_ack`에 적는다. 측정 스레드는 ack를 보고 위치를 읽는다.
#[derive(Debug, Default)]
pub struct MeasureShared {
    /// 켜져 있으면 출력 콜백이 믹스 대신 자극(없으면 무음)을 장치에 쓴다. 루프백 케이블에서 모니터·피어
    /// 소리가 되먹임되지 않게 한다. 믹스 탭·소스 링 소비는 그대로다.
    pub out_override: AtomicBool,
    pub stim_req: AtomicU32,
    pub stim_ack: AtomicU32,
    /// 자극 첫 샘플의 출력 프레임 위치(`out_played_frames` 기준).
    pub(crate) stim_start: AtomicU64,
    /// 녹음 켜기/끄기 요청. `cap_on`을 먼저 쓰고 `cap_req`를 올린다.
    pub cap_on: AtomicBool,
    pub cap_req: AtomicU32,
    pub cap_ack: AtomicU32,
    /// 녹음 첫 샘플의 입력 프레임 위치(`in_captured_frames` 기준).
    pub(crate) cap_start: AtomicU64,
}

/// 입력 콜백 쪽 측정 끝점: 라우팅된 첫 입력 채널(원본, 뮤트 무관)을 녹음 링에 넣는다.
pub struct MeasureIn {
    sh: Arc<MeasureShared>,
    prod: HeapProd<f32>,
    seen: u32,
    recording: bool,
    scratch: Box<[f32]>,
}

/// 출력 콜백 쪽 측정 끝점: 자극 링을 꺼내 모든 출력 채널에 쓴다.
pub struct MeasureOut {
    sh: Arc<MeasureShared>,
    cons: HeapCons<f32>,
    seen: u32,
    playing: bool,
    scratch: Box<[f32]>,
}

/// 측정 녹음 링(입력 콜백 → 측정 스레드)의 원소. 측정 스레드가 이 링을 ringbuf `Consumer::clear`로 비우므로 Drop 글루가 없어야
/// 한다 — 단언과 근거는 `measure/loopback.rs` 머리.
pub(crate) type CaptureSample = f32;

/// 측정 스레드 쪽 끝점: 자극 생산자, 녹음 소비자.
pub struct MeasureEnds {
    pub stim: HeapProd<f32>,
    pub capture: HeapCons<CaptureSample>,
}

/// 측정 경로 생성(링은 여기서 미리 할당).
pub fn measure_path() -> (Arc<MeasureShared>, MeasureIn, MeasureOut, MeasureEnds) {
    let sh = Arc::new(MeasureShared::default());
    let (sp, sc) = HeapRb::<f32>::new(STIM_RING_CAPACITY).split();
    let (cp, cc) = HeapRb::<f32>::new(CAPTURE_RING_CAPACITY).split();
    let input = MeasureIn {
        sh: sh.clone(),
        prod: cp,
        seen: 0,
        recording: false,
        scratch: vec![0.0f32; RT_CHUNK_FRAMES].into_boxed_slice(),
    };
    let output = MeasureOut {
        sh: sh.clone(),
        cons: sc,
        seen: 0,
        playing: false,
        scratch: vec![0.0f32; RT_CHUNK_FRAMES].into_boxed_slice(),
    };
    (sh, input, output, MeasureEnds { stim: sp, capture: cc })
}

impl MeasureIn {
    /// RT: 콜백 시작. `before` = 이 콜백 첫 프레임의 입력 프레임 위치.
    #[inline]
    fn begin(&mut self, before: u64) {
        let req = self.sh.cap_req.load(Ordering::Acquire);
        if req != self.seen {
            self.seen = req;
            self.recording = self.sh.cap_on.load(Ordering::Acquire);
            if self.recording {
                self.sh.cap_start.store(before, Ordering::Relaxed);
            }
            self.sh.cap_ack.store(req, Ordering::Release);
        }
    }

    #[inline]
    fn put(&mut self, i: usize, v: f32) {
        if self.recording {
            if let Some(s) = self.scratch.get_mut(i) {
                *s = v;
            }
        }
    }

    /// RT: 청크 `n`프레임을 녹음 링에 넣는다(가득 차면 버림 — 측정 스레드가 판정에서 거른다).
    #[inline]
    fn flush(&mut self, n: usize) {
        if self.recording {
            if let Some(done) = self.scratch.get(..n.min(self.scratch.len())) {
                self.prod.push_slice(done);
            }
        }
    }
}

impl MeasureOut {
    /// RT: 콜백 시작. `before` = 이 콜백 첫 프레임의 출력 프레임 위치.
    #[inline]
    fn begin(&mut self, before: u64) {
        let req = self.sh.stim_req.load(Ordering::Acquire);
        if req != self.seen {
            self.seen = req;
            self.playing = true;
            self.sh.stim_start.store(before, Ordering::Relaxed);
            self.sh.stim_ack.store(req, Ordering::Release);
        }
    }

    /// RT: 이번 청크의 자극 `n`프레임(없으면 0). 요청을 본 뒤에만 꺼낸다(요청 전 링에 넣어 둔 자극의
    /// 시작 위치가 기록되지 않은 채 재생되지 않게).
    #[inline]
    fn chunk(&mut self, n: usize) -> &[f32] {
        let n = n.min(self.scratch.len());
        let Some(buf) = self.scratch.get_mut(..n) else {
            return &[];
        };
        let got = if self.playing { self.cons.pop_slice(buf) } else { 0 };
        if got < n {
            self.playing = false;
            if let Some(rest) = buf.get_mut(got..) {
                rest.fill(0.0);
            }
        }
        buf
    }
}

/// 입력 콜백 상태. 장치 샘플을 내부 채널(1/2)로 라우팅해 입력 링에 넣는다.
pub struct InputRt {
    prod: HeapProd<f32>,
    counters: Arc<AudioCounters>,
    /// 장치 채널 인덱스(0-based). 길이는 `route_len`.
    route: [usize; 2],
    route_len: usize,
    internal_channels: usize,
    scratch: Box<[f32]>,
    measure: Option<MeasureIn>,
}

pub use band_dsp::config::MAX_SOURCES;
pub use band_dsp::config::LOCAL_SOURCE;
/// 소스 링 용량(장치 레이트 스테레오 샘플): 상한 레이트에서 0.1초.
pub(crate) const SOURCE_RING_CAPACITY: usize = MAX_RATE / 10 * 2;
/// 믹스 탭 링 용량(장치 레이트 스테레오 샘플): 상한 레이트에서 0.5초.
pub(crate) const TAP_RING_CAPACITY: usize = MAX_RATE / 2 * 2;
/// "관객 소리 듣기" 전환 크로스페이드 길이(장치 프레임). 48kHz에서 약 5.3ms — 장치 레이트와 무관하게 프레임 수 고정이다
/// (콜백은 레이트를 모른다. 192kHz에서도 1.3ms라 뚝 끊기는 소리는 나지 않는다).
pub(crate) const PA_FADE_FRAMES: usize = 256;
const PA_FADE_STEP: f32 = 1.0 / PA_FADE_FRAMES as f32;

/// 슬롯 상태: 비어 있음(콜백이 읽지 않음).
pub const SLOT_FREE: u8 = 0;
/// 슬롯 상태: 콜백이 읽어 섞음.
pub const SLOT_ACTIVE: u8 = 1;
/// 슬롯 상태: 워커가 해제를 요청함. 콜백이 남은 샘플을 버리고 `SLOT_FREE`로 바꾼다.
pub const SLOT_DRAIN: u8 = 2;

/// 소스 하나의 공유 상태(워커 ↔ 출력 콜백). 모두 원자값이다.
#[derive(Debug, Default)]
pub struct SourceShared {
    pub state: AtomicU8,
    /// 출력 버스 게인(L, R). 로컬은 모니터 게인, 피어는 gain·pan·mute.
    pub(crate) bus_l: AtomicF32,
    pub(crate) bus_r: AtomicF32,
    /// 녹음 믹스 트랙 게인(L, R) = 개인 믹스. 로컬은 1(모니터 설정 무관), 피어는 버스와 같음. 믹스 트랙을 녹음하는 동안만 읽는다.
    pub(crate) mix_l: AtomicF32,
    pub(crate) mix_r: AtomicF32,
    /// 관객 PA 게인(L, R, P2-30): 믹스 탭(관람 방송)과 "관객 소리 듣기"에 쓰는 버스. 개인 믹서와 따로 둔 값이다.
    pub(crate) pa_l: AtomicF32,
    pub(crate) pa_r: AtomicF32,
    /// true일 때만 링 부족을 언더런(xrun)으로 센다. 워커가 재생 중인 소스에만 켠다.
    pub playing: AtomicBool,
    /// 재생 중 링이 모자라 0으로 채운 누적 장치 프레임. 워커는 같은 양을 스트림에서 건너뛰어
    /// 재생 시각을 장치 시각에 붙여 둔다(언더런 때 지연이 쌓이지 않음).
    pub(crate) underrun_frames: AtomicU64,
    /// 콜백 1회분 소스 RMS(0..1).
    pub(crate) level: AtomicF32,
    /// 누적 제곱합·프레임 수(게인 전, P2-32). 콜백이 끝에서 `level`과 함께 더하고, 믹스 탭 스레드가 두 시점의 차이로 창 RMS를
    /// 낸다(`engine/levels.rs` — 연주자별 레벨 묶음). 엔진이 다시 열리면 0부터다.
    pub level_acc: LevelAcc,
    /// 슬롯 점유자(피어 ssrc, 로컬은 0). 워커가 `SLOT_ACTIVE`로 바꾸기 전에 넣는다. 녹음 트랙 구분용(P2-4).
    pub(crate) occupant: AtomicU32,
}

impl SourceShared {
    /// `bus` = 장치 출력(개인 믹서), `mix` = 녹음 믹스 트랙(개인 믹스), `pa` = 관객 PA(믹스 탭·듣는 중).
    pub fn set_gains(&self, bus: (f32, f32), mix: (f32, f32), pa: (f32, f32)) {
        self.bus_l.store(bus.0);
        self.bus_r.store(bus.1);
        self.mix_l.store(mix.0);
        self.mix_r.store(mix.1);
        self.pa_l.store(pa.0);
        self.pa_r.store(pa.1);
    }
}

/// 모든 소스 슬롯의 공유 상태.
#[derive(Debug, Default)]
pub struct SourceBank {
    pub slots: [SourceShared; MAX_SOURCES],
}

/// 워커 쪽 출력 끝점: 소스 링 생산자들과 믹스 탭 링 소비자.
pub struct OutputFeed {
    pub prods: Vec<HeapProd<SourceSample>>,
    pub bank: Arc<SourceBank>,
    pub tap: HeapCons<TapSample>,
}

/// 소스 링(워커 → 출력 콜백)의 원소. 링 선언(`OutputFeed::prods`·`OutputRt::cons`)과 아래 단언이 같은 별칭을 쓴다.
pub(crate) type SourceSample = f32;
/// 믹스 탭 링(출력 콜백 → 탭 스레드)의 원소. 탭 스레드가 이 링을 `clear`로 비운다 — 단언은 `engine/mod.rs`.
pub(crate) type TapSample = f32;

// 출력 콜백이 해제된 슬롯의 소스 링을 ringbuf `Consumer::clear`로 비운다(`OutputRt::mix_source`의 SLOT_DRAIN). ringbuf 0.4.8의
// `skip`/`clear`는 원소 `Drop`이 panic하면 double free가 난다(RUSTSEC-2026-0293, 0.5.2+에서 수정) — 원소에 Drop 글루가 없어야
// 그 경로가 닿지 않는다(콜백에서 원소 Drop을 돌리지 않는다는 RT 규칙이기도 하다). 깨지면 `clear`를 쓰지 않거나 ringbuf를
// 올린다(docs/overhaul/deps-audit-2026-11-18.md 6번).
const _: () = assert!(!core::mem::needs_drop::<SourceSample>());

/// 출력 콜백 상태. 소스 링들에서 꺼내 섞고 장치 채널로 기록한다(콜백 구동 믹스).
pub struct OutputRt {
    cons: Vec<HeapCons<SourceSample>>,
    bank: Arc<SourceBank>,
    controls: Arc<MixControls>,
    tap: HeapProd<TapSample>,
    /// 직전 콜백이 구독 중에 탭 링이 가득 차 샘플을 버렸다(넘침 횟수를 이어진 콜백마다 세지 않으려고).
    tap_full: bool,
    counters: Arc<AudioCounters>,
    scratch: Box<[f32]>,
    /// 개인 믹스(장치 출력) 버스.
    bus: Box<[f32]>,
    /// 관객 PA 버스(P2-30): PA 게인으로 섞고 PA 전체 음량·soft clip 뒤 믹스 탭 링으로 간다. "듣는 중"이면 장치 출력으로도 간다.
    pa_bus: Box<[f32]>,
    /// 녹음 믹스 트랙 버스(개인 믹스 + 내 입력 1, soft clip). 믹스 트랙을 녹음하는 동안만 섞는다.
    mix_bus: Box<[f32]>,
    /// "관객 소리 듣기" 크로스페이드 위치: 0 = 개인 믹스, 1 = PA 버스. 샘플마다 `PA_FADE_STEP`씩 목표로 간다.
    pa_fade: f32,
    level_acc: [f32; MAX_SOURCES],
    measure: Option<MeasureOut>,
    /// 공유 메트로놈 클릭(P2-3). 장치 출력에만 섞고 믹스 탭에는 넣지 않는다.
    click: Option<super::metronome::click::ClickRt>,
    /// 합주 녹음 핸드오프(P2-4). 녹음 중일 때만 소스별 샘플(게인 전)과 믹스를 녹음 링에 넣는다.
    rec: Option<super::record::rt_ring::RecordPortRt>,
    /// 음원 함께 재생(P2-38): 음원 링의 콜백 쪽 끝과 청크 버퍼. 클릭처럼 장치 출력에만 섞는다 — 믹스 탭·녹음 링·측정 자극에는
    /// 넣지 않는다(설계 2.6절, 설정 없음).
    backing: Option<super::backing::rt::BackingRt>,
    backing_buf: Box<[f32]>,
}

/// 입력 링(입력 콜백 → 워커).
pub fn input_ring() -> (HeapProd<f32>, HeapCons<f32>) {
    HeapRb::<f32>::new(RING_CAPACITY).split()
}

/// 출력 경로 생성: (출력 콜백 상태, 워커 쪽 끝점). 링은 모두 여기서 미리 할당한다.
pub fn output_path(counters: Arc<AudioCounters>, controls: Arc<MixControls>) -> (OutputRt, OutputFeed) {
    let mut prods = Vec::with_capacity(MAX_SOURCES);
    let mut cons = Vec::with_capacity(MAX_SOURCES);
    for _ in 0..MAX_SOURCES {
        let (p, c) = HeapRb::<f32>::new(SOURCE_RING_CAPACITY).split();
        prods.push(p);
        cons.push(c);
    }
    let (tap_p, tap_c) = HeapRb::<f32>::new(TAP_RING_CAPACITY).split();
    let bank = Arc::new(SourceBank::default());
    let rt = OutputRt {
        cons,
        bank: bank.clone(),
        controls,
        tap: tap_p,
        tap_full: false,
        counters,
        scratch: vec![0.0f32; RT_CHUNK_FRAMES * 2].into_boxed_slice(),
        bus: vec![0.0f32; RT_CHUNK_FRAMES * 2].into_boxed_slice(),
        pa_bus: vec![0.0f32; RT_CHUNK_FRAMES * 2].into_boxed_slice(),
        mix_bus: vec![0.0f32; RT_CHUNK_FRAMES * 2].into_boxed_slice(),
        pa_fade: 0.0,
        level_acc: [0.0; MAX_SOURCES],
        measure: None,
        click: None,
        rec: None,
        backing: None,
        backing_buf: vec![0.0f32; RT_CHUNK_FRAMES * 2].into_boxed_slice(),
    };
    (rt, OutputFeed { prods, bank, tap: tap_c })
}

impl OutputRt {
    /// 지연 측정 자극 끝점을 붙인다(엔진 시작 시, 장치를 열기 전).
    pub fn attach_measure(&mut self, m: MeasureOut) {
        self.measure = Some(m);
    }

    /// 메트로놈 클릭 생성기를 붙인다(엔진 시작 시, 장치를 열기 전).
    pub fn attach_click(&mut self, c: super::metronome::click::ClickRt) {
        self.click = Some(c);
    }

    /// 녹음 핸드오프 끝점을 붙인다(엔진 시작 시, 장치를 열기 전).
    pub fn attach_record(&mut self, r: super::record::rt_ring::RecordPortRt) {
        self.rec = Some(r);
    }

    /// 음원 링의 콜백 쪽 끝을 붙인다(엔진 시작 시, 장치를 열기 전).
    pub fn attach_backing(&mut self, b: super::backing::rt::BackingRt) {
        self.backing = Some(b);
    }
}

impl InputRt {
    pub fn new(
        prod: HeapProd<f32>,
        counters: Arc<AudioCounters>,
        input_channels: &[u16],
        internal_channels: usize,
    ) -> Self {
        let mut route = [0usize; 2];
        let route_len = input_channels.len().clamp(1, 2);
        for (r, c) in route.iter_mut().zip(input_channels) {
            *r = *c as usize;
        }
        Self {
            prod,
            counters,
            route,
            route_len,
            internal_channels: internal_channels.clamp(1, 2),
            scratch: vec![0.0f32; RT_CHUNK_FRAMES * 2].into_boxed_slice(),
            measure: None,
        }
    }

    /// 지연 측정 녹음 끝점을 붙인다(엔진 시작 시, 장치를 열기 전).
    pub fn attach_measure(&mut self, m: MeasureIn) {
        self.measure = Some(m);
    }

    /// 라우팅에 필요한 최소 장치 채널 수.
    pub(crate) fn required_device_channels(&self) -> usize {
        self.route.get(..self.route_len).unwrap_or(&self.route).iter().copied().max().unwrap_or(0) + 1
    }

    #[inline]
    fn sample<T: RtSample>(frame: &[T], idx: usize) -> f32 {
        match frame.get(idx) {
            Some(s) => s.to_f32(),
            None => 0.0,
        }
    }

    /// RT: 장치 입력 버퍼 처리.
    pub fn process<T: RtSample>(&mut self, data: &[T], device_channels: usize) {
        if device_channels == 0 {
            return;
        }
        // 실행시간 측정(P1-10): QPC 읽기, 사용자 모드·비블로킹(`cpuprof` 모듈 문서).
        let t0 = Instant::now();
        let frames = data.len() / device_channels;
        self.counters.in_cb_frames.store(frames as u32, Ordering::Relaxed);
        let before = self.counters.in_captured_frames.fetch_add(frames as u64, Ordering::Relaxed);
        if let Some(m) = self.measure.as_mut() {
            m.begin(before);
        }
        let ich = self.internal_channels;
        let mut sum_sq = 0.0f32;
        let mut count = 0usize;
        let mut overrun = false;
        let mut done = 0;
        while done < frames {
            let n = (frames - done).min(RT_CHUNK_FRAMES);
            for i in 0..n {
                let base = (done + i) * device_channels;
                let frame = match data.get(base..base + device_channels) {
                    Some(f) => f,
                    None => break,
                };
                let a = Self::sample(frame, self.route[0]);
                let b = if self.route_len == 2 { Self::sample(frame, self.route[1]) } else { a };
                if let Some(m) = self.measure.as_mut() {
                    m.put(i, a);
                }
                if ich == 1 {
                    let m = if self.route_len == 2 { (a + b) * 0.5 } else { a };
                    if let Some(s) = self.scratch.get_mut(i) {
                        *s = m;
                    }
                    sum_sq += m * m;
                    count += 1;
                } else {
                    if let Some(s) = self.scratch.get_mut(i * 2..i * 2 + 2) {
                        s[0] = a;
                        s[1] = b;
                    }
                    sum_sq += a * a + b * b;
                    count += 2;
                }
            }
            let len = (n * ich).min(self.scratch.len());
            // 오버런 시 프레임 단위로만 기록한다. 부분 기록하면 스테레오 L/R이 영구히 뒤바뀐다(리뷰 L3).
            let room = self.prod.vacant_len() / ich * ich;
            let len_ok = len.min(room);
            if let Some(rec) = self.scratch.get(..len_ok) {
                self.prod.push_slice(rec);
            }
            if len_ok < len {
                overrun = true;
            }
            if let Some(m) = self.measure.as_mut() {
                m.flush(n);
            }
            done += n;
        }
        if overrun {
            self.counters.xruns.fetch_add(1, Ordering::Relaxed);
        }
        // 레벨 = 0..1 선형 RMS (입력 뮤트와 무관하게 계속 갱신)
        self.counters.input_level.store(rms_of(sum_sq, count));
        self.counters.rt_timing.record_in(t0.elapsed());
    }
}

impl OutputRt {
    /// RT: 소스 하나를 `n`프레임 꺼내 개인 버스와 관객 PA 버스에 더한다(`rec_mix`면 녹음 믹스 버스에도). 링이 모자라면 꼬리를
    /// 페이드아웃하고 0으로 채운다. 반환: 재생 중인 소스가 모자랐는지.
    #[inline]
    fn mix_source(&mut self, s: usize, n: usize, rec_mix: bool) -> bool {
        let want = n * 2;
        let Some(sh) = self.bank.slots.get(s) else {
            return false;
        };
        let Some(cons) = self.cons.get_mut(s) else {
            return false;
        };
        match sh.state.load(Ordering::Acquire) {
            SLOT_ACTIVE => {}
            SLOT_DRAIN => {
                // 워커가 슬롯을 해제했다: 남은 샘플을 버리고 비운다(다음 소스가 이전 피어 소리를 이어받지 않게).
                cons.clear();
                sh.state.store(SLOT_FREE, Ordering::Release);
                return false;
            }
            _ => return false,
        }
        let Some(scratch) = self.scratch.get_mut(..want) else {
            return false;
        };
        let got = cons.pop_slice(scratch) & !1;
        let mut short = false;
        let mut short_frames = 0;
        if got < want {
            // 받은 꼬리를 짧게 페이드아웃해 클릭을 줄인다(리뷰 L9).
            let fade = (got / 2).min(32);
            for k in 0..fade {
                let g = (fade - k) as f32 / (fade + 1) as f32;
                let idx = got - (fade - k) * 2;
                if let Some(x) = scratch.get_mut(idx..idx + 2) {
                    x[0] *= g;
                    x[1] *= g;
                }
            }
            if let Some(rest) = scratch.get_mut(got..) {
                rest.fill(0.0);
            }
            if sh.playing.load(Ordering::Relaxed) {
                short_frames = (want - got) / 2;
                sh.underrun_frames.fetch_add(short_frames as u64, Ordering::Relaxed);
                short = true;
            }
        }
        // 녹음(P2-4): 재생한 그대로(게인·팬·뮤트 전, 부족분 0 포함). 부족분은 언더런 마커로(P2-4a).
        if let Some(r) = self.rec.as_mut().and_then(|p| p.active()) {
            r.source(s, sh.occupant.load(Ordering::Relaxed), scratch, short_frames);
        }
        let (bl, br, pl, pr) = (sh.bus_l.load(), sh.bus_r.load(), sh.pa_l.load(), sh.pa_r.load());
        let mut sq = 0.0f32;
        for ((x, b), p) in scratch
            .as_chunks::<2>()
            .0
            .iter()
            .zip(self.bus.as_chunks_mut::<2>().0.iter_mut())
            .zip(self.pa_bus.as_chunks_mut::<2>().0.iter_mut())
        {
            sq += x[0] * x[0] + x[1] * x[1];
            b[0] += x[0] * bl;
            b[1] += x[1] * br;
            p[0] += x[0] * pl;
            p[1] += x[1] * pr;
        }
        // 녹음 믹스 트랙(개인 믹스): 믹스 트랙을 녹음하는 동안만 치른다(P2-30). 평소 샘플당 연산은 버스 둘 그대로다.
        if rec_mix {
            let (ml, mr) = (sh.mix_l.load(), sh.mix_r.load());
            for (x, m) in scratch.as_chunks::<2>().0.iter().zip(self.mix_bus.as_chunks_mut::<2>().0.iter_mut()) {
                m[0] += x[0] * ml;
                m[1] += x[1] * mr;
            }
        }
        if let Some(a) = self.level_acc.get_mut(s) {
            *a += sq;
        }
        short
    }

    /// RT: 장치 출력 버퍼 채우기. 소스 링에서 필요한 만큼만 꺼내 섞는다(콜백 구동 믹스).
    /// 재생 중인 소스가 모자라면 그 부분을 0으로 채우고 xrun을 센다(콜백당 1회).
    pub fn process<T: RtSample>(&mut self, data: &mut [T], device_channels: usize) {
        if device_channels == 0 {
            return;
        }
        let t0 = Instant::now();
        let frames = data.len() / device_channels;
        // 워커가 "콜백 도중/직후"에 읽은 링 점유량을 걸러내도록 시작·끝을 알린다(SeqCst: 링 인덱스 갱신과 순서 고정).
        self.counters.out_cb_begin.fetch_add(1, Ordering::SeqCst);
        self.counters.out_cb_frames.store(frames as u32, Ordering::Relaxed);
        // 믹스 탭 넘침을 셀지는 탭 링에 넣기 **전에** 정한다(#395 리뷰 M1): 지금 구독 중이면 탭 스레드의 링 비우기는 이미 끝났다.
        // 콜백 도중에 구독이 시작되면(가득 찬 링을 비운다) 그 전에 못 넣은 프레임은 넘침이 아니다 — 이 콜백은 세지 않는다.
        let tap_counting = self.counters.tap.counting();
        let before = self.counters.out_played_frames.load(Ordering::Relaxed);
        let mut override_out = false;
        if let Some(m) = self.measure.as_mut() {
            m.begin(before);
            override_out = m.sh.out_override.load(Ordering::Relaxed);
        }
        let master = self.controls.master_gain.load();
        let click_gain = if self.controls.click_muted.load(Ordering::Relaxed) { 0.0 } else { self.controls.click_gain.load() };
        if let Some(c) = self.click.as_mut() {
            let sound = self.controls.click_sound.load(Ordering::Relaxed);
            let accent = self.controls.click_accent.load(Ordering::Relaxed);
            c.begin(before, frames, !override_out, sound, accent);
        }
        if let Some(p) = self.rec.as_mut() {
            p.poll();
        }
        // 믹스 트랙을 녹음하는 중인가(콜백 동안 바뀌지 않는다 — 녹음 끝점은 `poll`에서만 바뀐다).
        let rec_mix = self.rec.as_mut().and_then(|p| p.active()).is_some_and(|r| r.wants_mix());
        // 관객 PA(P2-30): 전체 음량과 "듣는 중"(크로스페이드 목표 — 0 = 개인 믹스, 1 = PA 버스).
        let pa_master = self.controls.pa_master.load();
        let pa_target = if self.controls.pa_monitor.load(Ordering::Relaxed) { 1.0f32 } else { 0.0 };
        let mut pa_sq = 0.0f32;
        let backing_gain = if self.controls.backing_muted.load(Ordering::Relaxed) { 0.0 } else { self.controls.backing_gain.load() };
        self.level_acc = [0.0; MAX_SOURCES];
        let mut sum_sq = 0.0f32;
        let mut underrun = false;
        let mut tap_dropped = 0usize;
        let mut done = 0;
        while done < frames {
            let n = (frames - done).min(RT_CHUNK_FRAMES);
            let want = n * 2;
            if let Some(b) = self.bus.get_mut(..want) {
                b.fill(0.0);
            }
            if let Some(p) = self.pa_bus.get_mut(..want) {
                p.fill(0.0);
            }
            if rec_mix {
                if let Some(m) = self.mix_bus.get_mut(..want) {
                    m.fill(0.0);
                }
            }
            if let Some(r) = self.rec.as_mut().and_then(|p| p.active()) {
                r.begin(before + done as u64, n);
            }
            for s in 0..MAX_SOURCES {
                underrun |= self.mix_source(s, n, rec_mix);
            }
            // 관객 PA 버스 마무리: 전체 음량 → soft clip. 이 값이 믹스 탭(관람 방송)으로 가고, "듣는 중"이면 아래에서 장치로도 간다.
            // 믹스 탭: 링이 가득 차면 **새 샘플을 버린다**(덮어쓰지 않고 기다리지 않는다 — 링에는 옛 것이 남는다). 구독자가 없으면
            // 링이 늘 가득 차 그냥 버려진다. 프레임 단위로만 기록하고, 버린 프레임 수는 콜백 끝에서 한 번 센다(`tap_dropped`).
            if let Some(p) = self.pa_bus.get_mut(..want) {
                for x in p.iter_mut() {
                    *x = soft_clip(*x * pa_master);
                    pa_sq += *x * *x;
                }
                let room = self.tap.vacant_len() & !1;
                let k = want.min(room);
                if let Some(p) = p.get(..k) {
                    self.tap.push_slice(p);
                }
                tap_dropped += (want - k) / 2;
            }
            // 음원(P2-38): 이 청크의 장치 프레임에 맞는 블록을 꺼낸다. 측정 자극이 출력을 대신하는 동안은 소비만 한다.
            let mut has_backing = false;
            if let (Some(b), Some(buf)) = (self.backing.as_mut(), self.backing_buf.get_mut(..want)) {
                has_backing = b.render(before + done as u64, buf) && !override_out;
            }
            if override_out {
                // 측정 중: 장치에는 자극만 쓴다(믹스는 탭으로만). 모든 출력 채널에 같은 값.
                if let Some(m) = self.measure.as_mut() {
                    let stim = m.chunk(n);
                    for (i, &v) in stim.iter().enumerate() {
                        let base = (done + i) * device_channels;
                        if let Some(frame) = data.get_mut(base..base + device_channels) {
                            frame.fill(T::from_f32(v));
                        }
                        sum_sq += v * v * 2.0;
                    }
                }
                // 자극만 나가는 동안에는 섞을 것이 없다: "듣는 중" 전환은 그 자리에서 끝낸다.
                self.pa_fade = pa_target;
            }
            for i in 0..n {
                if override_out {
                    break;
                }
                let (Some(&l), Some(&r)) = (self.bus.get(i * 2), self.bus.get(i * 2 + 1)) else {
                    break;
                };
                // 클릭은 장치 출력에만(탭 버스와 별개). 게인 0이어도 파형 위치는 진행한다.
                // 의도: 클릭도 마스터 게인을 타고, 출력 레벨(`outputLevel`)은 장치로 나가는 소리 그대로라 클릭이 포함된다.
                let click = match self.click.as_mut() {
                    Some(c) => c.sample(done + i) * click_gain,
                    None => 0.0,
                };
                // 음원도 장치 출력에만(클릭과 같은 자리): 버스 + 음원 × 음원 전체 음량 + 클릭 × 클릭 음량 → 마스터 → soft clip.
                let (bl, br) = match (has_backing, self.backing_buf.get(i * 2), self.backing_buf.get(i * 2 + 1)) {
                    (true, Some(&bl), Some(&br)) => (bl * backing_gain, br * backing_gain),
                    _ => (0.0, 0.0),
                };
                let (mut l, mut r) = (l + bl + click, r + br + click);
                // "관객 소리 듣기"(P2-30): 장치 출력 = PA 버스(soft clip 뒤). 개인 버스·음원·클릭은 그동안 나가지 않지만 위에서
                // 위치는 그대로 진행했다(끄면 제자리에서 이어진다). 전환은 `PA_FADE_FRAMES` 선형 크로스페이드. 꺼져 있고 전환도
                // 끝났으면(평소) 이 분기를 타지 않아 장치 출력이 전과 비트 단위로 같다.
                if self.pa_fade > 0.0 || pa_target > 0.0 {
                    let a = if self.pa_fade < pa_target { (self.pa_fade + PA_FADE_STEP).min(pa_target) } else { (self.pa_fade - PA_FADE_STEP).max(pa_target) };
                    self.pa_fade = a;
                    let (pl, pr) = match (self.pa_bus.get(i * 2), self.pa_bus.get(i * 2 + 1)) {
                        (Some(&pl), Some(&pr)) => (pl, pr),
                        _ => (0.0, 0.0),
                    };
                    if a >= 1.0 {
                        (l, r) = (pl, pr);
                    } else {
                        l = l * (1.0 - a) + pl * a;
                        r = r * (1.0 - a) + pr * a;
                    }
                }
                let l = soft_clip(l * master);
                let r = soft_clip(r * master);
                sum_sq += l * l + r * r;
                let base = (done + i) * device_channels;
                let Some(frame) = data.get_mut(base..base + device_channels) else {
                    break;
                };
                match frame {
                    [m] => *m = T::from_f32((l + r) * 0.5),
                    [fl, fr, rest @ ..] => {
                        *fl = T::from_f32(l);
                        *fr = T::from_f32(r);
                        for s in rest {
                            *s = T::SILENCE;
                        }
                    }
                    [] => {}
                }
            }
            // 녹음 믹스 트랙 = 개인 믹스(soft clip — 관객 PA 전에 믹스 트랙이 받던 탭 버스와 샘플 단위로 같다, P2-30).
            let mix_len = if rec_mix { want } else { 0 };
            if let Some(m) = self.mix_bus.get_mut(..mix_len) {
                for x in m.iter_mut() {
                    *x = soft_clip(*x);
                }
            }
            // 녹음 청크 머리는 믹스 버스와 상관없이 늘 닫는다(PR #47 L1: 안 닫으면 머리 없는 샘플이 링에 남아 이후 블록이 모두 밀림).
            // 믹스 트랙을 쓰지 않는 녹음이면 빈 믹스로 닫는다.
            if let Some(r) = self.rec.as_mut().and_then(|p| p.active()) {
                r.finish(self.mix_bus.get(..mix_len).unwrap_or(&[]));
            }
            done += n;
        }
        // 남는 꼬리(채널 수로 나눠떨어지지 않는 경우)
        for s in data.iter_mut().skip(frames * device_channels) {
            *s = T::SILENCE;
        }
        if underrun {
            self.counters.xruns.fetch_add(1, Ordering::Relaxed);
        }
        for (sh, acc) in self.bank.slots.iter().zip(self.level_acc.iter()) {
            sh.level.store(rms_of(*acc, frames * 2));
            // 연주자별 레벨 묶음용 누적(P2-32): 슬롯마다 원자값 읽기 2·쓰기 2. 빈 슬롯은 제곱합 0에 프레임 수만 는다.
            sh.level_acc.add(*acc, frames);
        }
        self.counters.out_played_frames.fetch_add(frames as u64, Ordering::Relaxed);
        self.counters.output_level.store(rms_of(sum_sq, frames * 2));
        self.counters.pa_level.store(rms_of(pa_sq, frames * 2));
        // 믹스 탭 넘침(P3-22b): 구독 중에 버린 프레임과 넘침 횟수(이어진 콜백은 한 번). 콜백마다 드는 것은 시작의 읽기 한 번이고,
        // 덧셈은 구독 중에 버린 콜백에서만 한다.
        let tap_lost = tap_counting && tap_dropped > 0;
        if tap_lost {
            self.counters.tap.note_dropped(tap_dropped as u64, !self.tap_full);
        }
        self.tap_full = tap_lost;
        self.counters.out_cb_end.fetch_add(1, Ordering::SeqCst);
        self.counters.rt_timing.record_out(t0.elapsed());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn input_routing_mono_from_ch2() {
        let (prod, mut cons) = input_ring();
        let counters = Arc::new(AudioCounters::default());
        let mut rt = InputRt::new(prod, counters.clone(), &[1], 1);
        assert_eq!(rt.required_device_channels(), 2);
        // 4채널 장치, 3프레임
        let data: Vec<i32> = vec![0, 1 << 30, 0, 0, 0, -(1 << 30), 0, 0, 0, 0, 0, 0];
        rt.process(&data, 4);
        let mut out = [0f32; 8];
        let n = cons.pop_slice(&mut out);
        assert_eq!(n, 3, "모노는 1채널만 링에 들어감");
        assert!((out[0] - 0.5).abs() < 1e-6 && (out[1] + 0.5).abs() < 1e-6 && out[2] == 0.0);
        // RMS([0.5, -0.5, 0]) = sqrt(0.5 / 3)
        assert!((counters.input_level.load() - (0.5f32 / 3.0).sqrt()).abs() < 1e-6);
        assert_eq!(counters.in_cb_frames.load(Ordering::Relaxed), 3);
    }

    #[test]
    fn input_routing_stereo_swap_and_downmix() {
        let (prod, mut cons) = input_ring();
        let counters = Arc::new(AudioCounters::default());
        let mut rt = InputRt::new(prod, counters.clone(), &[1, 0], 2);
        rt.process(&[0.1f32, 0.2, 0.3, 0.4], 2);
        let mut out = [0f32; 4];
        assert_eq!(cons.pop_slice(&mut out), 4);
        assert_eq!(out, [0.2, 0.1, 0.4, 0.3]);

        let (prod, mut cons) = input_ring();
        let mut rt = InputRt::new(prod, counters, &[0, 1], 1);
        rt.process(&[0.2f32, 0.4], 2);
        let mut out = [0f32; 1];
        assert_eq!(cons.pop_slice(&mut out), 1);
        assert!((out[0] - 0.3).abs() < 1e-6);
    }

    #[test]
    fn input_overrun_keeps_stereo_alignment() {
        let (prod, mut cons) = input_ring();
        let counters = Arc::new(AudioCounters::default());
        let mut rt = InputRt::new(prod, counters.clone(), &[0, 1], 2);
        // 링을 L=0.1, R=0.9 프레임으로 넘치게 채운다
        let frame = [0.1f32, 0.9];
        let block: Vec<f32> = frame.iter().copied().cycle().take(2 * 257).collect();
        for _ in 0..(RING_CAPACITY / block.len() + 4) {
            rt.process(&block, 2);
        }
        assert!(counters.xruns.load(Ordering::Relaxed) > 0, "오버런 발생");
        assert_eq!(cons.occupied_len(), RING_CAPACITY);
        // 빈자리를 홀수(3)로 만든 뒤 다시 넘치게 → 한 프레임(2샘플)만 기록되어야 한다
        let mut three = [0f32; 3];
        cons.pop_slice(&mut three);
        rt.process(&block, 2);
        assert_eq!(cons.occupied_len(), RING_CAPACITY - 1, "부분 프레임을 쓰면 안 됨");
    }

    fn out_rt() -> (OutputRt, OutputFeed, Arc<AudioCounters>, Arc<MixControls>) {
        let counters = Arc::new(AudioCounters::default());
        let controls = Arc::new(MixControls::default());
        let (rt, feed) = output_path(counters.clone(), controls.clone());
        (rt, feed, counters, controls)
    }

    fn activate(feed: &OutputFeed, s: usize, playing: bool) {
        let sh = &feed.bank.slots[s];
        sh.set_gains((1.0, 1.0), (1.0, 1.0), (1.0, 1.0));
        sh.playing.store(playing, Ordering::Relaxed);
        sh.state.store(SLOT_ACTIVE, Ordering::Release);
    }

    #[test]
    fn output_underrun_fills_zero_and_counts() {
        let (mut rt, mut feed, counters, _) = out_rt();
        activate(&feed, LOCAL_SOURCE, false);
        let mut dev = vec![1.0f32; 2 * 600]; // 600 프레임 > 청크
        // 처음 비어 있음 → 재생 중이 아니므로 xrun 아님
        rt.process(&mut dev, 2);
        assert!(dev.iter().all(|&x| x == 0.0));
        assert_eq!(counters.xruns.load(Ordering::Relaxed), 0);
        feed.bank.slots[LOCAL_SOURCE].playing.store(true, Ordering::Relaxed);
        feed.prods[LOCAL_SOURCE].push_slice(&vec![0.5f32; 1200]);
        rt.process(&mut dev, 2);
        assert!(dev.iter().all(|&x| x == 0.5));
        // 이제 부족 → xrun, 부족분은 소스별 언더런 프레임으로 알린다
        feed.prods[LOCAL_SOURCE].push_slice(&[0.25f32; 10]);
        rt.process(&mut dev, 2);
        assert_eq!(counters.xruns.load(Ordering::Relaxed), 1);
        assert_eq!(feed.bank.slots[LOCAL_SOURCE].underrun_frames.load(Ordering::Relaxed), 595);
        // 장치 재생 시간은 언더런과 무관하게 콜백 프레임 수만큼 흐른다(PR #5 H-1)
        assert_eq!(counters.out_played_frames.load(Ordering::Relaxed), 3 * 600);
        // 받은 5프레임은 페이드아웃(단조 감소, 0보다 큼), 나머지는 0
        for f in 0..5 {
            assert_eq!(dev[f * 2], dev[f * 2 + 1]);
            assert!(dev[f * 2] > 0.0 && dev[f * 2] < 0.25);
            if f > 0 {
                assert!(dev[f * 2] < dev[(f - 1) * 2]);
            }
        }
        assert!(dev[10..].iter().all(|&x| x == 0.0));
        assert_eq!(feed.prods[LOCAL_SOURCE].occupied_len(), 0);
    }

    /// P2-32: 콜백마다 슬롯의 누적 제곱합·프레임 수가 더해진다(게인 전 — 버스·PA 게인과 무관). 빈 슬롯은 프레임 수만 는다.
    #[test]
    fn level_acc_accumulates_per_callback_before_gains() {
        let (mut rt, mut feed, _, _) = out_rt();
        activate(&feed, 3, true);
        feed.bank.slots[3].set_gains((0.0, 0.0), (0.0, 0.0), (0.0, 0.0));
        let acc = |s: usize| feed.bank.slots[s].level_acc.mark();
        let (m0, idle0) = (acc(3), acc(5));
        feed.prods[3].push_slice(&[0.5f32; 256]);
        rt.process(&mut [0f32; 256], 2);
        let m1 = acc(3);
        assert!((m0.rms_until(&m1) - 0.5).abs() < 1e-6, "게인이 0이어도 게인 전 값");
        assert!((feed.bank.slots[3].level.load() - 0.5).abs() < 1e-6, "통계용 콜백 1회분 값은 그대로");
        // 크기가 다른 콜백(4채널 장치 300프레임 = 내부 청크 256을 넘는다)도 그 프레임 수만큼
        feed.prods[3].push_slice(&[0.25f32; 600]);
        rt.process(&mut [0i16; 1200], 4);
        let m2 = acc(3);
        assert!((m1.rms_until(&m2) - 0.25).abs() < 1e-6);
        assert!((m0.rms_until(&m2) - ((0.25 * 128.0 + 0.0625 * 300.0) / 428.0f32).sqrt()).abs() < 1e-6, "두 콜백에 걸친 창");
        // 빈 슬롯: 제곱합 0, 프레임 수는 같이 는다(창 RMS 0)
        assert_eq!(idle0.rms_until(&acc(5)), 0.0);
        assert_ne!(idle0, acc(5));
    }

    /// P2-32(설계 1.2절 (1), 리뷰 M4): 같은 신호를 128·256·1024프레임 콜백으로 돌려도 100 ms 창 RMS가 같다(±0.2 dB) — 낮은 음
    /// (41 Hz, 창에 4주기)에서도. 콜백 1회분 RMS(`level`)는 콜백이 짧을수록 순간 진폭에 가까워져 버퍼 크기에 따라 달라진다.
    #[test]
    fn window_rms_is_independent_of_callback_size() {
        const AMP: f32 = 0.5;
        let db = |x: f32| 20.0 * (x / (AMP / 2f32.sqrt())).log10();
        for hz in [41.0f64, 1000.0] {
            let mut per_size = Vec::new();
            for frames in [128usize, 256, 1024] {
                let (mut rt, mut feed, _, _) = out_rt();
                activate(&feed, 3, true);
                let acc = &feed.bank.slots[3].level_acc;
                let mut dev = vec![0f32; frames * 2];
                let mut src = vec![0f32; frames * 2];
                let (mut n, mut since, mut from) = (0u64, 0usize, acc.mark());
                let (mut windows, mut cb_levels) = (Vec::new(), Vec::new());
                while windows.len() < 10 {
                    for f in src.as_chunks_mut::<2>().0 {
                        *f = [((n as f64 / 48_000.0) * hz * std::f64::consts::TAU).sin() as f32 * AMP; 2];
                        n += 1;
                    }
                    feed.prods[3].push_slice(&src);
                    rt.process(&mut dev, 2);
                    cb_levels.push(feed.bank.slots[3].level.load());
                    since += frames;
                    // 탭 스레드처럼 100 ms(4800프레임)가 넘는 첫 콜백 경계에서 읽는다(경계는 콜백 크기마다 다르다)
                    if since >= 4800 {
                        let now = acc.mark();
                        windows.push(from.rms_until(&now));
                        (from, since) = (now, 0);
                    }
                }
                for w in &windows {
                    assert!(db(*w).abs() < 0.2, "{hz} Hz, {frames}프레임 콜백: 창 RMS {w} ({:+.2} dB)", db(*w));
                }
                let spread = cb_levels.iter().fold((f32::MAX, 0f32), |(lo, hi), &x| (lo.min(x), hi.max(x)));
                per_size.push((frames, windows[5], spread));
            }
            println!("{hz} Hz 창 RMS(콜백 크기, 창 RMS, 콜백 1회분 RMS 최소~최대): {per_size:?}");
            // 대조: 41 Hz에서 128프레임 콜백 1회분 값은 순간 진폭을 따라 크게 흔들린다(창 RMS가 필요한 이유)
            if hz < 100.0 {
                let (_, _, (lo, hi)) = per_size[0];
                assert!(hi / lo.max(1e-6) > 2.0, "콜백 1회분 값이 흔들리지 않는다: {lo}..{hi}");
            }
        }
    }

    #[test]
    fn output_channel_mapping() {
        let (mut rt, mut feed, _, _) = out_rt();
        activate(&feed, LOCAL_SOURCE, true);
        feed.prods[LOCAL_SOURCE].push_slice(&[0.5f32, -0.5, 0.2, 0.4]);
        let mut dev = vec![7i16; 8]; // 4채널 2프레임
        rt.process(&mut dev, 4);
        assert_eq!(dev[0], i16::from_f32(0.5));
        assert_eq!(dev[1], i16::from_f32(-0.5));
        assert_eq!(&dev[2..4], &[0, 0]);
        feed.prods[LOCAL_SOURCE].push_slice(&[0.2f32, 0.4]);
        let mut mono = vec![0f32; 1];
        rt.process(&mut mono, 1);
        assert!((mono[0] - 0.3).abs() < 1e-6);
    }

    #[test]
    fn output_mixes_sources_with_gains_master_and_tap() {
        let (mut rt, mut feed, _, controls) = out_rt();
        activate(&feed, LOCAL_SOURCE, true);
        activate(&feed, 3, true);
        // 로컬: 모니터 꺼짐(버스 0), 탭(관객 PA) 1. 피어: 버스 (0.5, 0.25), 탭(관객 PA)도 (0.5, 0.25)
        feed.bank.slots[LOCAL_SOURCE].set_gains((0.0, 0.0), (1.0, 1.0), (1.0, 1.0));
        feed.bank.slots[3].set_gains((0.5, 0.25), (0.5, 0.25), (0.5, 0.25));
        controls.master_gain.store(2.0);
        feed.prods[LOCAL_SOURCE].push_slice(&[0.1f32; 8]);
        feed.prods[3].push_slice(&[0.4f32; 8]);
        let mut dev = vec![0f32; 8];
        rt.process(&mut dev, 2);
        for f in dev.as_chunks::<2>().0 {
            assert!((f[0] - 0.4).abs() < 1e-6, "L = 0.4·0.5·2 = {}", f[0]);
            assert!((f[1] - 0.2).abs() < 1e-6, "R = 0.4·0.25·2 = {}", f[1]);
        }
        let mut tap = [0f32; 8];
        assert_eq!(feed.tap.pop_slice(&mut tap), 8);
        // 탭 = 로컬 0.1 + 피어(0.2, 0.1), 마스터 무관
        assert!((tap[0] - 0.3).abs() < 1e-6 && (tap[1] - 0.2).abs() < 1e-6, "{tap:?}");
        assert!((feed.bank.slots[3].level.load() - 0.4).abs() < 1e-6);
    }

    /// 믹스 탭 링이 가득 찼을 때(탭 스레드가 멈춤) 출력 콜백이 하는 일(P3-22b): **새 샘플을 버린다** — 링에는 옛 것이 그대로 남고
    /// (덮어쓰지 않는다), 장치 출력은 탭을 제때 비우는 경로와 비트 단위로 같다(콜백은 링 때문에 기다리거나 달라지지 않는다).
    /// 버린 프레임은 구독 중(`active`)일 때만 세고, 넘침 횟수는 이어진 콜백을 한 번으로 센다.
    #[test]
    fn full_tap_ring_drops_new_samples_and_never_changes_device_output() {
        const FRAMES: usize = 600;
        let cap_frames = TAP_RING_CAPACITY / 2;
        // 링을 채우고도 50콜백 더
        let calls = cap_frames / FRAMES + 50;
        let setup = || {
            let (rt, feed, counters, controls) = out_rt();
            activate(&feed, LOCAL_SOURCE, true);
            activate(&feed, PEER, true);
            apply(&feed, &controls, &PLAIN);
            (rt, feed, counters)
        };
        let feed_and_run = |rt: &mut OutputRt, feed: &mut OutputFeed, i: usize| {
            // 콜백마다 다른 신호: 링에 남은 것이 어느 콜백의 것인지 가릴 수 있게 크기를 바꾼다
            let g = 0.1 + 0.8 * (i % 7) as f32 / 7.0;
            let (local, peer) = signals(FRAMES);
            feed.prods[LOCAL_SOURCE].push_slice(&local.iter().map(|x| x * g).collect::<Vec<_>>());
            feed.prods[PEER].push_slice(&peer.iter().map(|x| x * g).collect::<Vec<_>>());
            let mut dev = vec![0f32; FRAMES * 2];
            rt.process(&mut dev, 2);
            dev
        };
        // 기준: 탭을 콜백마다 비운다(탭 스레드가 제때 읽는다)
        let (mut rt_a, mut feed_a, counters_a) = setup();
        counters_a.tap.set_active(true);
        // 멈춘 쪽: 한 번도 읽지 않는다. 처음 절반은 구독 없음(세지 않는다), 그 뒤로 구독 중
        let (mut rt_b, mut feed_b, counters_b) = setup();
        let mut tap_a = Vec::new();
        let mut buf = vec![0f32; FRAMES * 2];
        for i in 0..calls {
            let dev_a = feed_and_run(&mut rt_a, &mut feed_a, i);
            assert_eq!(feed_a.tap.pop_slice(&mut buf), FRAMES * 2);
            tap_a.extend_from_slice(&buf);
            let dev_b = feed_and_run(&mut rt_b, &mut feed_b, i);
            assert_eq!(bits(&dev_a), bits(&dev_b), "콜백 {i}: 탭 링이 찬 쪽의 장치 출력이 달라졌다");
        }
        let load = |c: &AudioCounters| (c.tap.dropped_frames.load(Ordering::Relaxed), c.tap.overflows.load(Ordering::Relaxed));
        assert_eq!(load(&counters_a), (0, 0), "제때 비운 쪽은 버린 것이 없다");
        assert_eq!(load(&counters_b), (0, 0), "구독이 없으면 가득 찬 링은 잃은 것이 아니다");
        assert_eq!(counters_a.xruns.load(Ordering::Relaxed), counters_b.xruns.load(Ordering::Relaxed));
        // 링에 남은 것 = 가장 오래된 것(처음 `cap_frames`프레임) — 새 것을 버렸다
        assert_eq!(feed_b.tap.occupied_len(), TAP_RING_CAPACITY);
        let mut kept = vec![0f32; TAP_RING_CAPACITY];
        assert_eq!(feed_b.tap.pop_slice(&mut kept), TAP_RING_CAPACITY);
        assert_eq!(bits(&kept), bits(&tap_a[..TAP_RING_CAPACITY]), "링에는 처음 넣은 것이 그대로 남아야 한다(덮어쓰지 않는다)");

        // 구독 중: 링을 다시 채운 뒤 넘치는 만큼을 정확히 센다. 이어진 콜백은 넘침 한 번. 세는 경로가 도는 이 구간에서도 장치
        // 출력은 제때 비우는 쪽과 비트 단위로 같다(#395 리뷰 L3)
        counters_b.tap.set_active(true);
        for i in 0..calls {
            let dev_a = feed_and_run(&mut rt_a, &mut feed_a, i);
            assert_eq!(feed_a.tap.pop_slice(&mut buf), FRAMES * 2);
            let dev_b = feed_and_run(&mut rt_b, &mut feed_b, i);
            assert_eq!(bits(&dev_a), bits(&dev_b), "콜백 {i}(구독 중): 넘침을 세는 쪽의 장치 출력이 달라졌다");
        }
        assert_eq!(load(&counters_a), (0, 0));
        let lost = (calls * FRAMES - cap_frames) as u64;
        assert_eq!(load(&counters_b), (lost, 1), "버린 프레임 = 넣으려던 것 − 링 용량");
        // 조금 비우면(탭 스레드가 다시 돎) 그만큼은 들어가고, 다시 차면 넘침이 한 번 더다
        assert_eq!(feed_b.tap.pop_slice(&mut buf), FRAMES * 2);
        feed_and_run(&mut rt_b, &mut feed_b, 0);
        assert_eq!(load(&counters_b), (lost, 1), "자리가 있던 콜백은 버리지 않는다");
        feed_and_run(&mut rt_b, &mut feed_b, 1);
        feed_and_run(&mut rt_b, &mut feed_b, 2);
        assert_eq!(load(&counters_b), (lost + 2 * FRAMES as u64, 2));
        // 구독이 끝나면 더 세지 않는다
        counters_b.tap.set_active(false);
        feed_and_run(&mut rt_b, &mut feed_b, 3);
        assert_eq!(load(&counters_b), (lost + 2 * FRAMES as u64, 2));
    }

    std::thread_local! {
        /// `Hooked::from_f32`가 처음 불릴 때 한 번 도는 일(콜백 도중에 다른 스레드가 한 일을 흉내 낸다).
        static MID_CALLBACK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> = const { std::cell::RefCell::new(None) };
    }

    /// 장치 샘플 형식 — 콜백이 장치 버퍼에 쓰는 자리에서 `MID_CALLBACK`을 한 번 돌린다.
    #[derive(Clone, Copy)]
    struct Hooked;

    impl RtSample for Hooked {
        fn to_f32(self) -> f32 {
            0.0
        }
        fn from_f32(_: f32) -> Self {
            if let Some(f) = MID_CALLBACK.with(|h| h.borrow_mut().take()) {
                f();
            }
            Hooked
        }
        const SILENCE: Self = Hooked;
    }

    /// 가득 찬 링 위에 구독이 시작될 때(#395 리뷰 M1 — 앱에서는 엔진이 2초 넘게 돈 뒤 관람자가 붙으므로 늘 이 모양이다): 콜백이
    /// 도는 도중에 탭 스레드가 링을 비우고 `active`를 켜도, 그 콜백이 비우기 전에 못 넣은 프레임은 넘침으로 세지 않는다.
    /// 콜백 끝에서 `active`를 읽던 때는 이 콜백 하나 몫(첫 청크 256프레임)이 `droppedFrames`·`overflows` 1로 세어졌다.
    #[test]
    fn subscribing_onto_a_full_tap_ring_mid_callback_counts_no_overflow() {
        const FRAMES: usize = 600;
        let (mut rt, feed, counters, _) = out_rt();
        let OutputFeed { tap, .. } = feed;
        let tap = std::rc::Rc::new(std::cell::RefCell::new(tap));
        let load = |c: &AudioCounters| (c.tap.dropped_frames.load(Ordering::Relaxed), c.tap.overflows.load(Ordering::Relaxed));
        // 구독 없이 링을 가득 채운다
        let fill = TAP_RING_CAPACITY / 2 / FRAMES + 2;
        for _ in 0..fill {
            rt.process(&mut [0f32; FRAMES * 2], 2);
        }
        assert_eq!(tap.borrow().occupied_len(), TAP_RING_CAPACITY);
        assert_eq!(load(&counters), (0, 0));
        // 이 콜백의 첫 청크(256프레임)는 링이 가득 차 못 넣는다. 그 청크를 장치에 쓰는 자리에서 구독이 시작된다: 비우고 → 켠다
        let (t, c) = (tap.clone(), counters.clone());
        MID_CALLBACK.with(|h| {
            *h.borrow_mut() = Some(Box::new(move || {
                t.borrow_mut().clear();
                c.tap.set_active(true);
            }))
        });
        rt.process(&mut [Hooked; FRAMES * 2], 2);
        assert!(MID_CALLBACK.with(|h| h.borrow().is_none()), "콜백 도중의 구독이 돌지 않았다(시험이 공회전)");
        // 비운 뒤의 청크(344프레임)만 링에 들어갔다 = 첫 청크는 못 넣었다
        assert_eq!(tap.borrow().occupied_len(), (FRAMES - RT_CHUNK_FRAMES) * 2);
        assert_eq!(load(&counters), (0, 0), "구독이 시작된 콜백에서 비우기 전에 못 넣은 프레임을 넘침으로 셌다");
        // 그 뒤는 평소대로: 자리가 있으면 세지 않고, 구독 중에 다시 가득 차면 센다
        rt.process(&mut [0f32; FRAMES * 2], 2);
        assert_eq!(load(&counters), (0, 0));
        for _ in 0..fill {
            rt.process(&mut [0f32; FRAMES * 2], 2);
        }
        let (dropped, overflows) = load(&counters);
        assert!(dropped > 0 && overflows == 1, "구독 중의 진짜 넘침: {dropped}프레임 · {overflows}회");
    }

    // ── 관객 PA(P2-30): 개인 믹스 ↔ 방송 믹스 분리, 전체 음량, "관객 소리 듣기" ──

    /// 한 번의 콜백에 넣을 믹스 설정. 기본값 = 개인 믹서도 PA도 손대지 않은 상태(모니터 꺼짐).
    #[derive(Clone, Copy)]
    struct Mix {
        peer_bus: (f32, f32),
        monitor: f32,
        master: f32,
        peer_pa: (f32, f32),
        local_pa: (f32, f32),
        pa_master: f32,
    }

    const PLAIN: Mix = Mix { peer_bus: (1.0, 1.0), monitor: 0.0, master: 1.0, peer_pa: (1.0, 1.0), local_pa: (1.0, 1.0), pa_master: 1.0 };
    const PEER: usize = 3;

    /// 내 입력(슬롯 0)과 피어(슬롯 3) 시험 신호. 둘을 더하면 soft clip 무릎(0.8)을 넘는 구간이 있다.
    fn signals(frames: usize) -> (Vec<f32>, Vec<f32>) {
        let local = (0..frames * 2).map(|i| 0.9 * ((i / 2) as f32 * 0.07 + (i % 2) as f32 * 0.5).sin()).collect();
        let peer = (0..frames * 2).map(|i| 0.8 * ((i / 2) as f32 * 0.11 + 1.0 + (i % 2) as f32 * 0.3).sin()).collect();
        (local, peer)
    }

    fn apply(feed: &OutputFeed, controls: &MixControls, m: &Mix) {
        // 워커가 하는 일 그대로: 개인 믹서 값은 버스·녹음 믹스에, PA 값은 PA에
        feed.bank.slots[LOCAL_SOURCE].set_gains((m.monitor, m.monitor), (1.0, 1.0), m.local_pa);
        feed.bank.slots[PEER].set_gains(m.peer_bus, m.peer_bus, m.peer_pa);
        controls.master_gain.store(m.master);
        controls.pa_master.store(m.pa_master);
    }

    /// 콜백 한 번(`frames`프레임): 시험 신호를 넣고 (장치 출력, 탭 링 샘플)을 돌려준다.
    fn pump(rt: &mut OutputRt, feed: &mut OutputFeed, frames: usize) -> (Vec<f32>, Vec<f32>) {
        let (local, peer) = signals(frames);
        feed.prods[LOCAL_SOURCE].push_slice(&local);
        feed.prods[PEER].push_slice(&peer);
        let mut dev = vec![0f32; frames * 2];
        rt.process(&mut dev, 2);
        let mut tap = vec![0f32; frames * 2];
        assert_eq!(feed.tap.pop_slice(&mut tap), frames * 2);
        (dev, tap)
    }

    /// 새 출력 경로에서 `m`으로 600프레임(청크 256을 넘김)을 돌린 (장치 출력, 탭, paLevel).
    fn render(m: &Mix) -> (Vec<f32>, Vec<f32>, f32) {
        let (mut rt, mut feed, counters, controls) = out_rt();
        activate(&feed, LOCAL_SOURCE, true);
        activate(&feed, PEER, true);
        apply(&feed, &controls, m);
        let (dev, tap) = pump(&mut rt, &mut feed, 600);
        (dev, tap, counters.pa_level.load())
    }

    fn bits(v: &[f32]) -> Vec<u32> {
        v.iter().map(|x| x.to_bits()).collect()
    }

    /// 완료 조건 "개인 볼륨·뮤트를 바꿔도 방송 믹스 불변": 피어 개인 게인·팬·뮤트, 모니터, 마스터를 바꿔도 탭 링 샘플이 비트 단위로
    /// 같다. 반대로 PA 값(피어·내 입력·전체 음량)을 바꾸면 탭만 바뀌고 장치 출력은 비트 단위로 같다.
    #[test]
    fn personal_mix_and_pa_mix_do_not_touch_each_other() {
        let (dev0, tap0, pa_level0) = render(&PLAIN);
        // 기본값의 탭 = 관객 PA 전(탭 = 개인 믹스)의 기본 상태와 같은 식: 슬롯 순서대로 더하고 soft clip
        let (local, peer) = signals(600);
        let want: Vec<f32> = local.iter().zip(&peer).map(|(l, p)| soft_clip(0.0 + l * 1.0 + p * 1.0)).collect();
        assert_eq!(bits(&tap0), bits(&want));
        // 기본 상태의 장치 출력도 PA 전과 같은 식: (개인 버스 + 음원 0 + 클릭 0) × 마스터 → soft clip. 모니터가 꺼져 있어 피어뿐이다.
        let want_dev: Vec<f32> = peer.iter().map(|p| soft_clip((0.0 + p * 1.0 + 0.0 + 0.0) * 1.0)).collect();
        assert_eq!(bits(&dev0), bits(&want_dev), "듣는 중이 꺼져 있으면 장치 출력은 관객 PA 전과 비트 단위로 같다");
        assert!(local.iter().zip(&peer).any(|(l, p)| (l + p).abs() > 0.9), "시험 신호가 soft clip 구간을 지나야 한다");
        let rms = (want.iter().map(|x| x * x).sum::<f32>() / want.len() as f32).sqrt();
        assert!((pa_level0 - rms).abs() < 1e-3, "paLevel {pa_level0} = soft clip 뒤 PA 버스 RMS {rms}");

        let personal = [
            Mix { peer_bus: (0.3, 0.9), ..PLAIN },
            Mix { peer_bus: (0.0, 0.0), ..PLAIN }, // 음소거
            Mix { peer_bus: (2f32.sqrt(), 0.0), ..PLAIN }, // 왼쪽 끝 팬
            Mix { monitor: 1.0, ..PLAIN },
            Mix { monitor: 2.5, peer_bus: (4.0, 4.0), ..PLAIN },
            Mix { master: 0.25, ..PLAIN },
            Mix { master: 0.0, ..PLAIN },
        ];
        for (i, m) in personal.iter().enumerate() {
            let (dev, tap, pa_level) = render(m);
            assert_eq!(bits(&tap), bits(&tap0), "개인 믹서 변경 {i}: 방송(탭)이 바뀌었다");
            assert_eq!(pa_level.to_bits(), pa_level0.to_bits(), "개인 믹서 변경 {i}: paLevel이 바뀌었다");
            assert_ne!(bits(&dev), bits(&dev0), "개인 믹서 변경 {i}: 장치 출력은 바뀌어야 한다(시험이 공회전)");
        }
        let pa = [
            Mix { peer_pa: (0.5, 0.2), ..PLAIN },
            Mix { peer_pa: (0.0, 0.0), ..PLAIN }, // PA 음소거
            Mix { local_pa: (0.0, 0.0), ..PLAIN },
            Mix { local_pa: (2.0, 0.5), peer_pa: (0.0, 2f32.sqrt()), ..PLAIN },
            Mix { pa_master: 0.5, ..PLAIN },
            Mix { pa_master: 3.0, ..PLAIN },
        ];
        for (i, m) in pa.iter().enumerate() {
            let (dev, tap, _) = render(m);
            assert_eq!(bits(&dev), bits(&dev0), "PA 변경 {i}: 내 귀(장치 출력)가 바뀌었다");
            assert_ne!(bits(&tap), bits(&tap0), "PA 변경 {i}: 방송(탭)은 바뀌어야 한다(시험이 공회전)");
        }
    }

    /// PA 게인·전체 음량이 탭에 실리는 값: (내 입력 × 내 PA + 피어 × 피어 PA) × 전체 음량 → soft clip. 개인 믹서 값은 식에 없다.
    #[test]
    fn tap_carries_pa_gains_times_pa_master_then_soft_clip() {
        let m = Mix { peer_bus: (0.1, 0.1), monitor: 1.0, master: 0.5, peer_pa: (0.5, 1.5), local_pa: (2.0, 0.25), pa_master: 1.5 };
        let (_, tap, pa_level) = render(&m);
        let (local, peer) = signals(600);
        let mut clipped = 0;
        for (i, t) in tap.iter().enumerate() {
            let (gl, gp) = if i % 2 == 0 { (2.0, 0.5) } else { (0.25, 1.5) };
            let sum = (local[i] * gl + peer[i] * gp) * 1.5;
            clipped += (sum.abs() > 0.8) as usize;
            assert!((t - soft_clip(sum)).abs() < 1e-6, "샘플 {i}: {t} vs {}", soft_clip(sum));
            assert!(t.abs() <= 1.0);
        }
        assert!(clipped > 100, "전체 음량을 올린 PA 믹스는 soft clip을 지난다({clipped})");
        assert!(pa_level > 0.3 && pa_level <= 1.0, "paLevel {pa_level}");
    }

    /// 믹스 트랙을 녹음하지 않는 동안에는 녹음 믹스 버스를 섞지 않는다(값은 녹음 중에만 치른다). 파일 내용 시험은 `record::tests`.
    #[test]
    fn record_mix_bus_is_untouched_when_not_recording() {
        let (mut rt, mut feed, _, controls) = out_rt();
        activate(&feed, LOCAL_SOURCE, true);
        activate(&feed, PEER, true);
        apply(&feed, &controls, &PLAIN);
        pump(&mut rt, &mut feed, 600);
        assert!(rt.mix_bus.iter().all(|&x| x == 0.0));
        assert!(rt.pa_bus.iter().any(|&x| x != 0.0) && rt.bus.iter().any(|&x| x != 0.0));
    }

    /// "관객 소리 듣기": 켜면 `PA_FADE_FRAMES`에 걸쳐 장치 출력이 개인 믹스에서 PA 버스(soft clip 뒤) × 마스터로 넘어가고, 끄면
    /// 같은 길이로 돌아온다. 모니터를 꺼 둔 내 입력도 들린다(결정 11). 탭(방송)은 스위치와 무관하다.
    #[test]
    fn pa_monitor_crossfades_device_output_to_pa_bus() {
        let m = Mix { peer_bus: (0.5, 0.5), monitor: 0.0, master: 0.5, peer_pa: (0.25, 1.0), local_pa: (1.0, 0.5), pa_master: 1.0 };
        let (mut rt, mut feed, _, controls) = out_rt();
        activate(&feed, LOCAL_SOURCE, true);
        activate(&feed, PEER, true);
        apply(&feed, &controls, &m);
        // 상수 신호로 바꿔 넣는다(전환 곡선을 값으로 확인): 내 입력 0.2, 피어 0.4
        let step = |rt: &mut OutputRt, feed: &mut OutputFeed, frames: usize| {
            feed.prods[LOCAL_SOURCE].push_slice(&vec![0.2f32; frames * 2]);
            feed.prods[PEER].push_slice(&vec![0.4f32; frames * 2]);
            let mut dev = vec![0f32; frames * 2];
            rt.process(&mut dev, 2);
            let mut tap = vec![0f32; frames * 2];
            assert_eq!(feed.tap.pop_slice(&mut tap), frames * 2);
            (dev, tap)
        };
        // 개인: 피어 0.4 × 0.5 = 0.2(모니터 꺼짐) → × 마스터 0.5 = 0.1. PA: (0.2 + 0.1, 0.1 + 0.4) = (0.3, 0.5) → × 마스터 = (0.15, 0.25)
        let personal = (0.1f32, 0.1f32);
        let pa = (0.15f32, 0.25f32);
        let (dev, tap_off) = step(&mut rt, &mut feed, 300);
        assert!(dev.as_chunks::<2>().0.iter().all(|f| (f[0] - personal.0).abs() < 1e-6 && (f[1] - personal.1).abs() < 1e-6));

        controls.pa_monitor.store(true, Ordering::Relaxed);
        // 전환이 콜백·청크 경계를 넘는다: 100프레임 + 300프레임
        let (a, tap_a) = step(&mut rt, &mut feed, 100);
        let (b, tap_b) = step(&mut rt, &mut feed, 300);
        let dev: Vec<f32> = a.into_iter().chain(b).collect();
        for (i, f) in dev.as_chunks::<2>().0.iter().enumerate() {
            let t = ((i + 1) as f32 / PA_FADE_FRAMES as f32).min(1.0);
            let want = (personal.0 + (pa.0 - personal.0) * t, personal.1 + (pa.1 - personal.1) * t);
            assert!((f[0] - want.0).abs() < 1e-6 && (f[1] - want.1).abs() < 1e-6, "켜는 중 프레임 {i}: {f:?} vs {want:?}");
        }
        // 한 프레임에 전체 차이의 1/256만 움직인다(뚝 끊기지 않는다)
        let max_step = dev.as_chunks::<2>().0.windows(2).map(|w| (w[1][1] - w[0][1]).abs()).fold(0.0f32, f32::max);
        assert!(max_step <= (pa.1 - personal.1) / PA_FADE_FRAMES as f32 + 1e-6, "최대 계단 {max_step}");
        assert_eq!(rt.pa_fade, 1.0);
        // 다 켜진 뒤: PA 버스 그대로(개인 버스 몫 0)
        let (dev, tap_on) = step(&mut rt, &mut feed, 64);
        assert!(dev.as_chunks::<2>().0.iter().all(|f| f[0] == pa.0 && f[1] == pa.1), "{:?}", &dev[..4]);

        controls.pa_monitor.store(false, Ordering::Relaxed);
        let (dev, _) = step(&mut rt, &mut feed, 300);
        for (i, f) in dev.as_chunks::<2>().0.iter().enumerate() {
            let t = 1.0 - ((i + 1) as f32 / PA_FADE_FRAMES as f32).min(1.0);
            let want = personal.1 + (pa.1 - personal.1) * t;
            assert!((f[1] - want).abs() < 1e-6, "끄는 중 프레임 {i}: {} vs {want}", f[1]);
        }
        assert_eq!(rt.pa_fade, 0.0);
        let (dev, _) = step(&mut rt, &mut feed, 64);
        assert!(dev.as_chunks::<2>().0.iter().all(|f| f[0] == personal.0 && f[1] == personal.1), "끈 뒤에는 전과 같은 개인 믹스");
        // 방송(탭)은 듣는 중 스위치와 무관하다
        for t in [&tap_off, &tap_a, &tap_b, &tap_on] {
            assert!(t.as_chunks::<2>().0.iter().all(|f| (f[0] - 0.3).abs() < 1e-6 && (f[1] - 0.5).abs() < 1e-6));
        }
    }

    /// 듣는 중에는 메트로놈 클릭과 음원이 장치로 나가지 않는다(결정 2) — 관객에게 안 들리는 소리다. 클릭은 그동안에도 소비되고
    /// (`clicks` 증가), 끄면 다시 들린다. 측정 자극이 출력을 대신하는 동안은 듣는 중이어도 자극만 나간다.
    #[test]
    fn pa_monitor_excludes_click_and_backing_and_yields_to_measure_override() {
        use crate::engine::metronome::click::{ClickRt, ClickShared};
        let (mut rt, mut feed, counters, controls) = out_rt();
        let click = Arc::new(ClickShared::default());
        click.step.store(1.0);
        rt.attach_click(ClickRt::new(click.clone()));
        let (bk_rt, mut bk) = crate::engine::backing::rt::backing_ring();
        rt.attach_backing(bk_rt);
        let epoch = bk.next_epoch();
        bk.set_live_until(u64::MAX);
        let (msh, _m_in, m_out, _ends) = measure_path();
        rt.attach_measure(m_out);
        activate(&feed, LOCAL_SOURCE, true);
        // 내 입력만(0.2), 모니터 꺼짐: 개인 버스는 무음이라 장치 출력 = 클릭 + 음원
        feed.bank.slots[LOCAL_SOURCE].set_gains((0.0, 0.0), (1.0, 1.0), (1.0, 1.0));
        let mut step = |rt: &mut OutputRt, bk: &mut crate::engine::backing::rt::BackingProd| {
            let played = counters.out_played_frames.load(Ordering::Relaxed);
            feed.prods[LOCAL_SOURCE].push_slice(&[0.2f32; 512]);
            bk.push_block(epoch, played, &[0.3f32; 512]);
            click.next.store((played + 10) << 1, Ordering::Release);
            let mut dev = vec![0f32; 512];
            rt.process(&mut dev, 2);
            dev
        };
        let dev = step(&mut rt, &mut bk);
        assert!(dev.iter().any(|&x| (x - 0.3).abs() > 0.01), "평소: 클릭이 들린다");
        assert!(dev.iter().all(|&x| x != 0.2), "평소: 모니터를 끈 내 입력은 안 들린다");
        let clicks0 = click.clicks.load(Ordering::Relaxed);
        assert!(clicks0 >= 1);

        controls.pa_monitor.store(true, Ordering::Relaxed);
        step(&mut rt, &mut bk); // 전환(256프레임)
        let dev = step(&mut rt, &mut bk);
        assert!(dev.iter().all(|&x| x == 0.2), "듣는 중: 내 입력(PA)만 — 클릭·음원 없음: {:?}", &dev[..6]);
        assert!(click.clicks.load(Ordering::Relaxed) >= clicks0 + 2, "듣는 중에도 클릭은 소비된다(위치가 진행)");
        // 측정 자극이 출력을 대신하는 동안: 자극(없으면 무음)만
        msh.out_override.store(true, Ordering::Relaxed);
        let dev = step(&mut rt, &mut bk);
        assert!(dev.iter().all(|&x| x == 0.0), "측정 중에는 자극만");
        msh.out_override.store(false, Ordering::Relaxed);

        controls.pa_monitor.store(false, Ordering::Relaxed);
        step(&mut rt, &mut bk);
        let dev = step(&mut rt, &mut bk);
        assert!(dev.iter().any(|&x| (x - 0.3).abs() > 0.01) && dev.iter().all(|&x| x != 0.2), "끄면 클릭·음원이 돌아온다");
    }

    #[test]
    fn drained_slot_discards_leftover_samples() {
        let (mut rt, mut feed, counters, _) = out_rt();
        activate(&feed, 2, true);
        feed.prods[2].push_slice(&[0.7f32; 100]);
        feed.bank.slots[2].state.store(SLOT_DRAIN, Ordering::Release);
        let mut dev = vec![0f32; 8];
        rt.process(&mut dev, 2);
        assert_eq!(feed.bank.slots[2].state.load(Ordering::Acquire), SLOT_FREE);
        assert_eq!(feed.prods[2].occupied_len(), 0, "이전 피어 소리가 남으면 안 됨");
        assert!(dev.iter().all(|&x| x == 0.0));
        // 비활성 슬롯은 언더런으로 세지 않는다
        rt.process(&mut dev, 2);
        assert_eq!(counters.xruns.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn sample_conversions() {
        assert_eq!(i16::from_f32(2.0), 32767);
        assert_eq!(i16::from_f32(-2.0), -32767);
        assert!((i32::from_f32(0.5).to_f32() - 0.5).abs() < 1e-6);
        assert!((u16::from_f32(0.0).to_f32()).abs() < 1e-4);
    }
}
