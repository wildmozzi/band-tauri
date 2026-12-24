//! 피어 미디어 상태(엔진 ③, `docs/overhaul/engine-stage3-design.md` 1.2절).
//!
//! - `PeerMedia`(지터 버퍼 + 수신 큐 소비자): 워커가 `Box`로 넘겨받아 혼자 가진다. 락이 없다(③-a3).
//!   net 수신 스레드는 피어별 수신 큐(`net::media_link`)에 넣기만 하고, 워커가 피어마다 `service` 직전에 비워 삽입한다.
//! - `PeerMediaShared`(믹스 제어·통계 스냅샷·재시작 요청, 전부 원자값): 제어 평면(엔진 등록부)과 워커가 `Arc`로 나눈다.
//! - 통계와 손실 보고는 워커가 발행한 스냅샷(seqlock·원자값)으로만 읽는다(③-a1).
//! - 명령(③-a2): 프로필은 `MediaSettings.profile` 원자값, 재시작은 세대 카운터, 추가·제거는 SPSC 명령 큐
//!   (`engine::media_port::MediaPort` → 워커의 `MediaPortRt`, 용량 16. 링은 `media_rings`가 여기서 만든다). 응답은 없고, 제거된 항목은 반환 큐로 제어 평면에 돌아와 해제된다.
//! - 공급 리샘플러(48k → 장치 레이트, 엔진 ⑧ 후속)도 `PeerMedia`가 싣고 간다: 제어 평면에서 만들고, 워커가 슬롯을 배정할 때
//!   꺼내 쓰고, 제거·정지 때 되실어 반환 큐로 돌려보낸다. 워커는 피어 추가·제거에서 할당도 해제도 하지 않는다.

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;

use ringbuf::traits::{Consumer, Producer, Split};
use ringbuf::{HeapCons, HeapProd, HeapRb};

use crate::jitter::{JitterBuffer, JitterSettings, JitterStats, LossShapeStats, MARGIN_BUCKETS, RUN_BUCKETS};
use crate::config::{ResampleQuality, INTERNAL_RATE};
use crate::mixer::PeerMixCtl;
use crate::resample::StreamResampler;
use crate::stats::{AtomicF32, SeqCell};
use crate::media_link::{MediaRx, PeerKey};

/// 피어 하나의 미디어 통계 한 벌(워커가 발행한 스냅샷).
#[derive(Clone, Copy, Default, PartialEq, Debug)]
pub struct MediaStats {
    /// 지터 버퍼가 재생 중인가.
    pub playing: bool,
    pub js: JitterStats,
    /// 이 피어의 실제(은닉이 아닌) 오디오가 처음 재생 링에 들어간 시각(엔진 epoch µs, P1-20). 0 = 아직.
    pub(crate) first_audio_us: u64,
    /// 재생하던 스트림이 끊겨 다시 채우느라 소리가 없던 시간(µs, 누적 — `JitterBuffer::stalled`, 이 항목 동안). 무수신 재버퍼
    /// (`JitterStats.rebuffers`)·스트림 리셋·지터 재시작 뒤 다시 재생할 때까지다. 처음 채우는 시간(첫 소리 전)은 들지 않는다.
    pub stall_us: u64,
}

impl MediaStats {
    /// add_peer(`added_us`) → 첫 실제 오디오 재생(ms, P1-20). 아직이면 None.
    pub fn first_audio_ms(&self, added_us: u64) -> Option<f32> {
        (self.first_audio_us != 0).then(|| self.first_audio_us.saturating_sub(added_us) as f32 / 1000.0)
    }
}

/// `MediaStats`의 원자값 칸 수: `JitterStats` 스칼라 24필드 + playing + first_audio_us + stall_us + 손실 모양(`SHAPE_WORDS`).
/// 필드가 늘면 `unpack`의 구조체 식이 컴파일되지 않으므로 `pack`·`unpack`을 함께 고친다.
const BASE_WORDS: usize = 27;
/// `LossShapeStats`: frame_ms + 연속 길이 두 벌 + 17+ 패킷 합 + 도착 여유 + 은닉 방식 4.
const SHAPE_WORDS: usize = 1 + 2 * RUN_BUCKETS + 1 + MARGIN_BUCKETS + 4;
const STAT_WORDS: usize = BASE_WORDS + SHAPE_WORDS;

fn pack(s: &MediaStats) -> [u64; STAT_WORDS] {
    let mut w = [0u64; STAT_WORDS];
    w[..BASE_WORDS].copy_from_slice(&pack_base(s));
    let sh = &s.js.shape;
    let mut i = BASE_WORDS;
    let mut put = |v: u64| {
        w[i] = v;
        i += 1;
    };
    put(sh.frame_ms.to_bits() as u64);
    sh.loss_runs.iter().chain(&sh.late_runs).chain(&sh.arrival_margin).for_each(|&v| put(v));
    [sh.loss_long_pkts, sh.conceal_fec, sh.conceal_plc, sh.conceal_pcm, sh.conceal_underrun].into_iter().for_each(&mut put);
    w
}

fn unpack_shape(w: &[u64]) -> LossShapeStats {
    let mut it = w.iter().copied();
    let mut next = || it.next().unwrap_or(0);
    let mut sh = LossShapeStats { frame_ms: f32::from_bits(next() as u32), ..LossShapeStats::default() };
    sh.loss_runs.iter_mut().chain(sh.late_runs.iter_mut()).chain(sh.arrival_margin.iter_mut()).for_each(|v| *v = next());
    sh.loss_long_pkts = next();
    sh.conceal_fec = next();
    sh.conceal_plc = next();
    sh.conceal_pcm = next();
    sh.conceal_underrun = next();
    sh
}

fn pack_base(s: &MediaStats) -> [u64; BASE_WORDS] {
    let j = &s.js;
    let f = |v: f32| v.to_bits() as u64;
    [
        s.playing as u64,
        f(j.buffer_ms),
        f(j.target_ms),
        f(j.jitter_ms),
        f(j.loss_pct),
        j.late,
        j.concealed,
        j.concealed_loss,
        j.produced,
        j.dropped_frames,
        j.samples_dropped,
        j.samples_inserted,
        j.rebuffers,
        f(j.conceal_pct),
        f(j.lead_ms),
        f(j.jitter_est_ms),
        f(j.corr_time_pct),
        f(j.max_corr_cents),
        j.late_dropped,
        j.burst_events,
        f(j.wall_buffer_ms),
        f(j.tail_ms),
        j.tail_adjusts,
        j.tail_resets,
        j.min_transit as u64,
        s.first_audio_us,
        s.stall_us,
    ]
}

fn unpack(w: &[u64; STAT_WORDS]) -> MediaStats {
    let f = |v: u64| f32::from_bits(v as u32);
    MediaStats {
        playing: w[0] != 0,
        js: JitterStats {
            buffer_ms: f(w[1]),
            target_ms: f(w[2]),
            jitter_ms: f(w[3]),
            loss_pct: f(w[4]),
            late: w[5],
            concealed: w[6],
            concealed_loss: w[7],
            produced: w[8],
            dropped_frames: w[9],
            samples_dropped: w[10],
            samples_inserted: w[11],
            rebuffers: w[12],
            conceal_pct: f(w[13]),
            lead_ms: f(w[14]),
            jitter_est_ms: f(w[15]),
            corr_time_pct: f(w[16]),
            max_corr_cents: f(w[17]),
            late_dropped: w[18],
            burst_events: w[19],
            wall_buffer_ms: f(w[20]),
            tail_ms: f(w[21]),
            tail_adjusts: w[22],
            tail_resets: w[23],
            min_transit: w[24] as i64,
            shape: unpack_shape(&w[BASE_WORDS..]),
        },
        first_audio_us: w[25],
        stall_us: w[26],
    }
}

/// `MediaStats` seqlock(설계 3.2절). 쓰는 쪽은 워커 하나뿐이고 기다리지 않는다. 읽는 쪽은 발행 중이면 다시 읽는다.
/// 알고리즘은 `SeqCell`(`engine::stats`, ②b-6a)이고, 이 셀은 칸 배치(`pack`/`unpack`)와 단일 작성자 보장을 더한다.
/// 누적 카운터는 짝으로 쓰이므로(`produced − concealed`) 한 벌 일관성이 필요하다.
pub(crate) struct MediaStatsCell(SeqCell<STAT_WORDS>);

impl Default for MediaStatsCell {
    fn default() -> Self {
        let cell = Self(SeqCell::default());
        cell.write(&MediaStats::default());
        cell
    }
}

impl MediaStatsCell {
    /// 쓰기. 쓰는 스레드는 하나여야 한다(둘이면 버전이 깨진다). 부르는 곳은 워커 단독 소유 `PeerMedia::publish(&mut self)`
    /// 하나이고, `PeerMediaShared`는 `PeerMedia::new`가 짝으로만 만들며 `PeerMedia.shared`는 private이다 — 한 셀에 작성자가
    /// 하나임이 타입으로 보장된다(#116 L-1, #118 L-3, #124 L-4·L-5).
    fn write(&self, s: &MediaStats) {
        self.0.write(&pack(s));
    }

    /// 한 번 읽어 본다. 발행 중이었거나 그 사이 발행이 끼었으면 None.
    #[cfg(test)]
    pub(crate) fn try_read(&self) -> Option<MediaStats> {
        self.0.try_read().map(|w| unpack(&w))
    }

    /// 일관된 한 벌(`SeqCell::read` — 찢긴 값은 절대 돌려주지 않는다). 비RT 독자(커맨드·`band-diag`·측정)만 부른다.
    /// RT 경로가 읽어야 한다면 `try_read`만 쓴다(이 셀은 지금 RT 경로에서 쓰지 않는다).
    pub(crate) fn read(&self) -> MediaStats {
        unpack(&self.0.read())
    }
}

/// 피어 하나의 미디어 상태 중 여러 스레드가 보는 쪽. 전부 원자값이라 누구도 락을 잡지 않는다(설계 1.2절).
pub struct PeerMediaShared {
    pub key: PeerKey,
    pub peer_id: String,
    /// 녹음 트랙·에코 프로브 대조용(불변).
    pub ssrc: u32,
    /// gain·muted·pan: 커맨드가 쓴다. level: 워커가 쓴다.
    pub mix: PeerMixCtl,
    /// 워커가 반복마다 발행하는 통계 스냅샷(쓰는 쪽은 `PeerMedia::publish` 하나).
    stats: MediaStatsCell,
    /// 재시작 요청 세대: 제어가 +1, 워커가 마지막으로 본 값과 비교한다(여러 요청은 한 번으로 합쳐져도 결과가 같다).
    restart_req: AtomicU32,
    /// `add_peer` 시각(엔진 epoch µs, 불변). `firstAudioMs`의 기준(P1-20).
    pub added_us: u64,
    /// 입장 → `add_peer` 호출(µs + 1, 0 = 모름): 클라이언트가 `engine_add_peer`의 `entryLeadMs`로 알려 준 값(진단 3-3 "입장 후 첫 소리").
    /// 추가 직후 한 번 쓴다(`set_entry_lead_ms`).
    entry_lead: AtomicU64,
}

impl PeerMediaShared {
    /// `PeerMedia::new`만 부른다(짝 하나로만 생긴다 — seqlock 단일 작성자의 타입 보장, #118 리뷰 L-3).
    fn new(key: PeerKey, peer_id: String, ssrc: u32, added_us: u64) -> Self {
        Self { key, peer_id, ssrc, mix: PeerMixCtl::default(), stats: MediaStatsCell::default(), restart_req: AtomicU32::new(0), added_us, entry_lead: AtomicU64::new(0) }
    }

    /// 내 입장(클라이언트 기준: 연주 시작) → 이 `add_peer` 호출까지(ms). 음수·NaN·None은 모름(뒤에 온 연주자·재추가는 클라이언트가 None).
    pub fn set_entry_lead_ms(&self, ms: Option<f32>) {
        let v = ms.filter(|m| m.is_finite() && *m >= 0.0).map_or(0, |m| ((m as f64 * 1000.0).round() as u64).saturating_add(1));
        self.entry_lead.store(v, Ordering::Relaxed);
    }

    /// `set_entry_lead_ms`로 받은 값(ms). 없으면 None.
    pub fn entry_lead_ms(&self) -> Option<f32> {
        match self.entry_lead.load(Ordering::Relaxed) {
            0 => None,
            v => Some(((v - 1) as f64 / 1000.0) as f32),
        }
    }

    /// 교체(같은 peerId 재추가) 때 옛 상태의 믹스 설정(gain·muted·pan)을 이어받는다.
    pub fn inherit_mix(&self, old: &PeerMediaShared) {
        self.mix.gain.store(old.mix.gain.load());
        self.mix.muted.store(old.mix.muted.load(Ordering::Relaxed), Ordering::Relaxed);
        self.mix.pan.store(old.mix.pan.load());
        // 관객 PA 값(P2-30)도 같이 넘긴다: 피어가 다시 붙는 순간 방송 믹스가 기본값으로 튀지 않게.
        self.mix.pa_gain.store(old.mix.pa_gain.load());
        self.mix.pa_muted.store(old.mix.pa_muted.load(Ordering::Relaxed), Ordering::Relaxed);
        self.mix.pa_pan.store(old.mix.pa_pan.load());
    }

    /// 워커가 마지막으로 발행한 통계(락 없음, 최대 워커 반복 1회 전의 값).
    pub fn stats(&self) -> MediaStats {
        self.stats.read()
    }

    /// 지터 버퍼를 처음부터 다시 채우라고 요청한다(에코 측정 시작·끝에서 스트림이 바뀔 때). 워커가 다음 반복에 적용한다.
    pub fn request_restart(&self) {
        self.restart_req.fetch_add(1, Ordering::Release);
    }
}

/// 워커가 혼자 가지는 피어 미디어 상태: 지터 버퍼(락 없음)와 수신 큐 소비자(설계 1.2절).
/// 제어 평면 스레드에서 만들어(지터 버퍼 할당) 명령 큐로 넘기고, 제거되면 반환 큐로 돌아와 제어 평면에서 해제된다.
pub struct PeerMedia {
    shared: Arc<PeerMediaShared>,
    rx: MediaRx,
    jitter: JitterBuffer,
    restart_seen: u32,
    /// 이 지터 버퍼에 마지막으로 적용한 프로필(비트).
    profile_applied: u32,
    /// 첫 실제 오디오를 재생 링에 넣은 시각(엔진 epoch µs, 0 = 아직). 이 항목의 수명 동안 한 번만 정한다(P1-20).
    first_audio_us: u64,
    /// 리버퍼 무음 누적(µs)과, 직전 반복에 지터 버퍼가 `stalled`였으면 그 반복 시각(`note_stall`).
    stall_us: u64,
    stall_prev_us: Option<u64>,
    /// 공급 리샘플러(48k → 장치 출력 레이트, 스테레오). 제어 평면에서 만들어 싣고 온다. 워커가 소스 슬롯을 배정하면 꺼내
    /// `PeerFeed`가 쥐고(None), 제거·정지 때 되실어 보낸다 — 할당·해제는 둘 다 제어 평면이다(엔진 ⑧ 후속).
    feed_rs: Option<StreamResampler>,
}

impl PeerMedia {
    /// 공유 쪽(읽기 전용 참조 — 바꿔 끼울 수 없게 필드는 private, #124 리뷰 L-4).
    pub fn shared(&self) -> &PeerMediaShared {
        &self.shared
    }

    /// 지터 버퍼(슬롯 1024개 ≈ 1.19MB + 디코더)를 여기서 할당한다. 제어 평면 스레드에서 부른다.
    /// 공유 쪽(`PeerMediaShared`)도 여기서 함께 만들어 짝으로 돌려준다: `PeerMediaShared`는 이 함수로만 생기므로 한 공유 상태에
    /// 작성자(`PeerMedia`, `Clone` 아님, `publish(&mut self)`)가 정확히 하나다 — seqlock 단일 작성자가 모듈 규약이 아니라
    /// 타입으로 보장된다(#116 L-1, #118 리뷰 L-3).
    /// `added_us`: `add_peer` 시각(엔진 epoch µs, `firstAudioMs` 기준, P1-20).
    /// `out_rate`: 이 피어를 받을 워커의 장치 출력 레이트(`StreamInfo.out_rate` — 엔진 수명 동안 고정). 공급 리샘플러를 여기서
    /// 만든다(엔진 ⑧ 후속). 만들 수 없으면 에러 — 워커에 닿기 전에 호출자에게 돌아간다.
    /// `quality`: 공급 리샘플러 품질(P2-17e, 엔진 설정의 `EngineConfig::resample_quality()`). 48k 장치면 통과라 상관없다.
    #[allow(clippy::too_many_arguments)]
    pub fn new(key: PeerKey, peer_id: String, ssrc: u32, added_us: u64, settings: JitterSettings, rx: MediaRx, out_rate: u32, quality: ResampleQuality) -> Result<(Arc<PeerMediaShared>, Box<Self>), String> {
        let feed_rs = Some(StreamResampler::new(INTERNAL_RATE, out_rate, 2, quality)?);
        let shared = Arc::new(PeerMediaShared::new(key, peer_id, ssrc, added_us));
        let restart_seen = shared.restart_req.load(Ordering::Acquire);
        let me = Box::new(Self { shared: shared.clone(), rx, jitter: JitterBuffer::new(settings), restart_seen, profile_applied: settings.profile.to_bits(), first_audio_us: 0, stall_us: 0, stall_prev_us: None, feed_rs });
        Ok((shared, me))
    }

    /// 워커의 슬롯 배정: 싣고 온 공급 리샘플러를 꺼낸다(옮기기만 한다 — 할당 없음). 출력 레이트가 워커의 장치 레이트와 다르면
    /// 꺼내지 않는다(None): 그 피어는 슬롯 없이 `ingest`·`publish`만 하고, 리샘플러는 그대로 실려 있다가 제거 때 돌아간다.
    /// 이미 꺼냈으면 None.
    pub fn take_feed_resampler(&mut self, out_rate: u32) -> Option<StreamResampler> {
        self.feed_rs.take_if(|rs| rs.out_rate() == out_rate)
    }

    /// 제거·정지: 공급에 쓰던 리샘플러를 되싣는다(해제는 반환 큐를 거쳐 제어 평면에서).
    pub fn put_feed_resampler(&mut self, rs: StreamResampler) {
        debug_assert!(self.feed_rs.is_none(), "공급 리샘플러는 피어당 하나다");
        self.feed_rs = Some(rs);
    }

    /// 공급 리샘플러가 실려 있는가(하네스·테스트).
    #[cfg(any(test, feature = "test-support"))]
    pub fn has_feed_resampler(&self) -> bool {
        self.feed_rs.is_some()
    }

    /// 워커 반복의 앞부분(그 피어의 `service` 바로 앞, 설계 2.4절·4절):
    /// ① 수신 큐를 **끝까지** 비워 도착 순서·도착 시각 그대로 `insert` → ② 재시작 요청 → ③ 프로필.
    /// 큐를 비운 뒤 재시작하는 이유: 요청 전에 도착한 옛 스트림 패킷이 새 버퍼의 지연 통계에 섞이지 않게.
    /// `profile`은 이번 반복에 읽은 `MediaSettings.profile`. 마지막 적용값과 같으면 아무것도 하지 않는다.
    pub fn ingest(&mut self, profile: f32) -> (&PeerMediaShared, &mut JitterBuffer) {
        let jb = &mut self.jitter;
        self.rx.drain(|p| jb.insert(&p.hdr, p.payload(), p.arrival_us));
        let req = self.shared.restart_req.load(Ordering::Acquire);
        if req != self.restart_seen {
            self.restart_seen = req;
            self.jitter.restart();
        }
        if profile.to_bits() != self.profile_applied {
            self.profile_applied = profile.to_bits();
            self.jitter.set_profile(profile);
        }
        (&self.shared, &mut self.jitter)
    }

    /// 이번 반복에 이 피어의 실제(은닉이 아닌) 오디오를 재생 링에 넣었다(워커, `service` 직후). 처음 한 번만 기록한다.
    /// 지터 재시작(에코 측정)·경로 전환은 다시 재지 않는다 — 같은 항목의 "입장 → 첫 소리"는 한 번뿐이다.
    pub fn note_audio(&mut self, now_us: u64) {
        if self.first_audio_us == 0 {
            self.first_audio_us = now_us.max(1);
        }
    }

    /// 워커 반복 맨 앞(그 피어의 `ingest` 전, 반복 시각 `now_us`): 직전 반복이 끝났을 때 지터 버퍼가 끊겨 다시 채우는 중
    /// (`JitterBuffer::stalled`)이었으면 그 사이 시간을 리버퍼 무음에 더한다. 원자값·할당 없음(워커 전용, RT 콜백 아님).
    /// 재는 단위가 워커 반복 간격이라 끝 오차는 반복 하나(≈ 1ms) 안이다.
    pub fn note_stall(&mut self, now_us: u64) {
        if let Some(prev) = self.stall_prev_us.take() {
            self.stall_us += now_us.saturating_sub(prev);
        }
        if self.jitter.stalled() {
            self.stall_prev_us = Some(now_us);
        }
    }

    /// 워커 반복의 뒷부분(`service` 직후): 통계 스냅샷과 손실 보고를 발행한다. `&mut self`라 쓰는 쪽이 이 항목의
    /// 단독 소유자(워커) 하나임이 타입으로 보장된다 — seqlock의 단일 작성자 조건(#116 L-1).
    pub fn publish(&mut self) {
        let js = self.jitter.stats();
        let playing = self.jitter.is_playing();
        self.shared.stats.write(&MediaStats { playing, js, first_audio_us: self.first_audio_us, stall_us: self.stall_us });
        self.rx.set_loss_report(playing.then_some((js.loss_pct, js.conceal_pct)));
    }

    /// 지터 버퍼 읽기(하네스·테스트).
    #[cfg(any(test, feature = "test-support"))]
    pub fn jitter(&self) -> &JitterBuffer {
        &self.jitter
    }

    /// 수신 큐 넘침 누적(하네스·테스트).
    #[cfg(any(test, feature = "test-support"))]
    pub fn rx_dropped(&self) -> u64 {
        self.rx.dropped()
    }
}

/// 워커 명령(소유권이 넘어가는 것만. 값은 원자값으로, 설계 4절).
pub enum MediaCmd {
    Add(Box<PeerMedia>),
    Remove(PeerKey),
}

/// 명령 큐 용량. 워커가 반복(≤ 약 1ms)마다 비우므로 차는 것은 워커가 멈췄을 때뿐이다.
pub const MEDIA_CMD_CAPACITY: usize = 16;

/// 워커 쪽 끝.
pub struct MediaPortRt {
    cmd: HeapCons<MediaCmd>,
    ret: HeapProd<Box<PeerMedia>>,
}

/// 반환 큐 용량. 제어 평면이 살아 있는 동안 가득 차지 않게 잡는다: 제어 호출은 직렬이고(`EngineManager` 슬롯 락)
/// `add_peer`·`remove_peer`는 맨 앞에서 `reclaim`한 뒤 `Remove`를 많아야 하나 넣는다. 그래서 마지막 `reclaim` 뒤에 워커가
/// 돌려보낼 수 있는 것은 그때 명령 큐에 있던 `Remove`(≤ 16) + 그 호출이 넣은 하나 = 17개까지다. 엔진 정지 때는 워커가 표에
/// 남은 피어(≤ `MAX_PEERS` + 교체 중 하나)를 마저 돌려보낸다 — 17 + 6 ≤ 32. `Engine::stats`(`report.rs`, 프론트가 주기적으로
/// 부른다)와 `stop`도 `reclaim`하므로 실제 점유는 이보다 훨씬 낮다. 넘치는 경우(이 규약이 깨졌을 때)의 처리는
/// `MediaPortRt::give_back`.
pub const MEDIA_RET_CAPACITY: usize = 2 * MEDIA_CMD_CAPACITY;

/// 명령·반환 링을 여기서 사전할당하고 날것의 끝 셋을 돌려준다: 명령 생산자·반환 소비자(제어 평면 쪽, `engine::media_port`가
/// 감싼다)와 워커 쪽 끝.
pub fn media_rings() -> (HeapProd<MediaCmd>, HeapCons<Box<PeerMedia>>, MediaPortRt) {
    let (cp, cc) = HeapRb::<MediaCmd>::new(MEDIA_CMD_CAPACITY).split();
    let (rp, rc) = HeapRb::<Box<PeerMedia>>::new(MEDIA_RET_CAPACITY).split();
    (cp, rc, MediaPortRt { cmd: cc, ret: rp })
}

impl MediaPortRt {
    /// 워커 반복 맨 앞: 명령을 끝까지 비워 표에 반영한다. `table`은 용량을 미리 잡아 둔 `Vec`이다.
    /// 제거한 항목은 반환 큐로 보낸다. 모르는 키의 제거는 무시한다.
    #[cfg(any(test, feature = "test-support"))]
    pub fn drain(&mut self, table: &mut Vec<Box<PeerMedia>>) {
        while let Some(cmd) = self.next_cmd() {
            match cmd {
                MediaCmd::Add(m) => table.push(m),
                MediaCmd::Remove(key) => {
                    if let Some(i) = table.iter().position(|m| m.shared.key == key) {
                        let m = table.remove(i);
                        let _ = self.give_back(m);
                    }
                }
            }
        }
    }

    /// 다음 명령(없으면 None). 워커(`PeerSources`)가 반복 맨 앞에서 끝까지 꺼내 자기 표에 반영한다(엔진 ②b-4 — 표가 미디어와
    /// 공급 상태를 함께 가지므로 반영은 표 주인이 한다).
    pub fn next_cmd(&mut self) -> Option<MediaCmd> {
        self.cmd.try_pop()
    }

    /// 제거한 미디어를 반환 큐로 보낸다(해제는 제어 평면에서). 반환 큐는 제어 평면이 규약대로 비우는 한 차지 않는다
    /// (`MEDIA_RET_CAPACITY`). 그래도 가득 차 있으면 그 자리(워커)에서 해제한다 — 누수보다 낫고, 규약이 깨진 것이므로 경고를
    /// 남긴다. 돌려보냈으면 true.
    pub fn give_back(&mut self, m: Box<PeerMedia>) -> bool {
        match self.ret.try_push(m) {
            Ok(()) => true,
            Err(m) => {
                log::warn!("미디어 반환 큐가 가득 참: 피어 {}의 상태를 워커에서 해제합니다", m.shared.peer_id);
                false
            }
        }
    }
}

/// 전역 미디어 설정(엔진 소유). 새 피어의 지터 버퍼 설정이고, 프로필은 실행 중에 바뀐다.
pub struct MediaSettings {
    min_ms: f32,
    max_ms: f32,
    profile: AtomicF32,
}

impl MediaSettings {
    pub fn new(s: JitterSettings) -> Self {
        Self { min_ms: s.min_ms, max_ms: s.max_ms, profile: AtomicF32::new(s.profile) }
    }

    pub fn current(&self) -> JitterSettings {
        JitterSettings { min_ms: self.min_ms, max_ms: self.max_ms, profile: self.profile.load() }
    }

    pub fn set_profile(&self, profile: f32) {
        self.profile.store(profile);
    }

    /// 워커가 반복마다 읽는 지금 프로필.
    pub fn profile(&self) -> f32 {
        self.profile.load()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media_link::{media_link, MediaTx};
    use std::sync::atomic::AtomicBool;

    fn sample(n: u64) -> MediaStats {
        let js = JitterStats {
            buffer_ms: n as f32 * 0.5,
            target_ms: 7.25,
            jitter_ms: 1.5,
            loss_pct: 0.25,
            late: n + 1,
            concealed: n / 3,
            concealed_loss: n / 5,
            produced: n,
            dropped_frames: 2,
            samples_dropped: 3,
            samples_inserted: 4,
            rebuffers: 5,
            conceal_pct: 0.75,
            lead_ms: 2.5,
            jitter_est_ms: 3.5,
            corr_time_pct: 4.5,
            max_corr_cents: 5.5,
            late_dropped: 6,
            burst_events: 7,
            wall_buffer_ms: 8.5,
            tail_ms: 9.5,
            tail_adjusts: 10,
            tail_resets: 11,
            min_transit: -123_456,
            shape: LossShapeStats {
                frame_ms: 2.5,
                loss_runs: [n, 1, 2, 3, 4, 5],
                loss_long_pkts: n + 99,
                late_runs: [6, 7, 8, 9, 10, n + 2],
                arrival_margin: [11, 12, 13, 14, 15, 16, 17, 18, 19, n + 3],
                conceal_fec: 20,
                conceal_plc: 21,
                conceal_pcm: 22,
                conceal_underrun: 23,
            },
        };
        MediaStats { playing: n % 2 == 1, js, first_audio_us: n * 11, stall_us: n * 13 + 1 }
    }

    #[test]
    fn pack_roundtrip_keeps_every_field() {
        for n in [0, 1, 99, u32::MAX as u64 + 5] {
            let s = sample(n);
            assert_eq!(unpack(&pack(&s)), s);
        }
    }

    #[test]
    fn cell_starts_as_default_and_returns_last_write() {
        let c = MediaStatsCell::default();
        assert_eq!(c.read(), MediaStats::default());
        c.write(&sample(41));
        assert_eq!(c.read(), sample(41));
    }

    /// 한 벌이면 기본값(첫 발행 전) 아니면 `sample(n)`이다.
    fn assert_whole(s: &MediaStats) {
        let n = s.js.produced;
        assert!(s.js.concealed <= s.js.produced);
        assert_eq!(*s, if n == 0 && s.js.late == 0 { MediaStats::default() } else { sample(n) }, "찢긴 스냅샷");
    }

    /// 쓰기 폭주(쉬지 않는 쓰는 스레드) 중에도 `read()`는 찢긴 값을 돌려주지 않는다(#116 M-1: 전에는 재시도 상한 뒤
    /// 검증 없는 값을 돌려줘 약 1e-4로 찢겼다). 읽는 스레드 넷 × 각 2만 회, 실제보다 수천 배 거센 조건이다.
    #[test]
    fn seqlock_read_never_returns_torn_under_write_storm() {
        let c = Arc::new(MediaStatsCell::default());
        let stop = Arc::new(AtomicBool::new(false));
        let writer = {
            let (c, stop) = (c.clone(), stop.clone());
            std::thread::spawn(move || {
                let mut n = 1u64;
                while !stop.load(Ordering::Relaxed) {
                    c.write(&sample(n));
                    n += 1;
                }
                n
            })
        };
        let readers: Vec<_> = (0..4)
            .map(|_| {
                let c = c.clone();
                std::thread::spawn(move || {
                    for _ in 0..20_000 {
                        assert_whole(&c.read());
                    }
                })
            })
            .collect();
        for r in readers {
            r.join().unwrap();
        }
        stop.store(true, Ordering::Relaxed);
        assert!(writer.join().unwrap() > 1, "쓰기가 돌지 않았다");
    }

    /// 쓰는 스레드 하나 + 읽는 스레드 넷: 성공한 읽기는 언제나 한 벌이다(`concealed ≤ produced`, 같은 n에서 나온 값).
    #[test]
    fn seqlock_reads_are_never_torn() {
        // 읽는 스레드가 모두 돈 뒤에 쓰기를 시작하고(Barrier), 쓰는 쪽이 가끔 양보해 느린 CI에서도 읽기가 끼어들 틈을 준다.
        // 검사 대상은 "성공한 읽기는 언제나 한 벌"이다 — 성공 횟수 자체는 스케줄러에 달려 있어 전체 합만 본다.
        let c = Arc::new(MediaStatsCell::default());
        let stop = Arc::new(AtomicBool::new(false));
        let start = Arc::new(std::sync::Barrier::new(5));
        let readers: Vec<_> = (0..4)
            .map(|_| {
                let (c, stop, start) = (c.clone(), stop.clone(), start.clone());
                std::thread::spawn(move || {
                    start.wait();
                    let mut ok = 0u64;
                    while !stop.load(Ordering::Relaxed) {
                        if let Some(s) = c.try_read() {
                            assert_whole(&s);
                            ok += 1;
                        }
                    }
                    ok
                })
            })
            .collect();
        start.wait();
        for n in 1..200_000u64 {
            c.write(&sample(n));
            if n % 256 == 0 {
                std::thread::yield_now();
            }
        }
        stop.store(true, Ordering::Relaxed);
        let total: u64 = readers.into_iter().map(|r| r.join().unwrap()).sum();
        assert!(total > 0, "쓰는 동안 읽기가 한 번도 성공하지 못했다");
        // 쓰기가 멈춘 뒤에는 언제나 성공하고 마지막 값이어야 한다
        let last = c.try_read().expect("쓰기가 없을 때 try_read는 성공한다");
        assert_whole(&last);
    }

    fn media(key: u64, profile: f32) -> (Box<PeerMedia>, MediaTx) {
        let k = PeerKey::from_raw(key);
        let (tx, rx) = media_link(k);
        (PeerMedia::new(k, format!("p{key}"), key as u32, 0, JitterSettings { min_ms: 0.0, max_ms: 80.0, profile }, rx, 48_000, crate::config::ResampleQuality::Auto).unwrap().1, tx)
    }

    /// 재시작 요청은 세대가 바뀐 반복에 한 번만 적용되고, 여러 요청은 한 번으로 합쳐진다.
    /// 입장 → add_peer(진단 3-3): 받은 값만 돌려주고, 음수·NaN·None은 "모름"이다. 0ms(재입장·이미 들린 뒤 재추가)도 값이다.
    #[test]
    fn entry_lead_roundtrip_and_unknown() {
        let (pm, _tx) = media(4, 0.5);
        assert_eq!(pm.shared.entry_lead_ms(), None);
        pm.shared.set_entry_lead_ms(Some(1234.5));
        assert_eq!(pm.shared.entry_lead_ms(), Some(1234.5));
        pm.shared.set_entry_lead_ms(Some(0.0));
        assert_eq!(pm.shared.entry_lead_ms(), Some(0.0));
        // 아주 큰 유한값: `as u64`가 포화해도 +1이 넘치지 않는다(#250 L1 — debug panic 없음)
        pm.shared.set_entry_lead_ms(Some(f32::MAX));
        assert!(pm.shared.entry_lead_ms().is_some_and(|v| v > 1e9));
        for bad in [Some(-1.0), Some(f32::NAN), Some(f32::INFINITY), None] {
            pm.shared.set_entry_lead_ms(bad);
            assert_eq!(pm.shared.entry_lead_ms(), None, "{bad:?}");
        }
    }

    #[test]
    fn ingest_applies_restart_once_per_generation() {
        let (mut pm, _tx) = media(1, 0.5);
        assert_eq!(pm.restart_seen, 0);
        pm.shared.request_restart();
        pm.shared.request_restart();
        let _ = pm.ingest(0.5);
        assert_eq!(pm.restart_seen, 2);
        let _ = pm.ingest(0.5);
        assert_eq!(pm.restart_seen, 2);
    }

    /// 첫 소리(P1-20): 처음 한 번만 기록되고 지터 재시작(에코 측정)에도 다시 재지 않는다. 기준은 `added_us`.
    #[test]
    fn first_audio_recorded_once_relative_to_add() {
        let (_tx, rx) = media_link(PeerKey::from_raw(3));
        let (s, mut pm) = PeerMedia::new(PeerKey::from_raw(3), "p3".into(), 3, 1_000_000, JitterSettings { min_ms: 0.0, max_ms: 80.0, profile: 0.5 }, rx, 48_000, crate::config::ResampleQuality::Auto).unwrap();
        pm.publish();
        assert_eq!(s.stats().first_audio_ms(s.added_us), None);
        pm.note_audio(1_250_500);
        pm.publish();
        assert_eq!(s.stats().first_audio_ms(s.added_us), Some(250.5));
        s.request_restart();
        let _ = pm.ingest(0.5);
        pm.note_audio(9_000_000);
        pm.publish();
        assert_eq!(s.stats().first_audio_ms(s.added_us), Some(250.5));
    }

    /// 리버퍼 무음 시간(진단): 지터 버퍼가 끊겨 다시 채우는 동안의 반복 간격만 쌓이고, 다시 재생하면 멈춘다. 처음 채우기는 안 센다.
    #[test]
    fn note_stall_accumulates_only_while_rebuffering() {
        use crate::packet::{Header, PacketType};
        let (mut pm, _tx) = media(9, 0.5);
        let fcode = crate::config::frame_code_from_samples(240).unwrap();
        let h = |seq: u32| Header { ptype: PacketType::Audio, ssrc: 9, seq, timestamp: seq * 240, flags: 0, frame_code: fcode };
        let pcm = [0u8; 480];
        let mut out = vec![0f32; 480];
        let mut t = 0u64;
        let mut seq = 0u32;
        // 처음 채우기 → 재생
        while !pm.jitter.is_playing() || seq < 30 {
            pm.note_stall(t);
            pm.jitter.insert(&h(seq), &pcm, t);
            pm.jitter.pop(&mut out);
            pm.jitter.end_burst(t, t, 0.0);
            seq += 1;
            t += 5_000;
            assert!(seq < 200);
        }
        pm.publish();
        assert_eq!(pm.shared.stats().stall_us, 0, "처음 채우는 시간은 무음으로 세지 않는다");
        // 무수신 → 재버퍼
        while !pm.jitter.stalled() {
            pm.note_stall(t);
            pm.jitter.pop(&mut out);
            pm.jitter.end_burst(t, t, 0.0);
            t += 5_000;
            assert!(t < 3_000_000, "재버퍼링이 일어나지 않았다");
        }
        pm.note_stall(t); // 끊긴 뒤 첫 반복: 여기부터 센다
        pm.note_stall(t + 7_000);
        pm.note_stall(t + 10_000);
        pm.publish();
        assert_eq!(pm.shared.stats().stall_us, 10_000);
        assert!(pm.jitter.stats().rebuffers >= 1);
        // 다시 받아 재생하면 멈춘다
        t += 10_000;
        while !pm.jitter.is_playing() {
            pm.note_stall(t);
            pm.jitter.insert(&h(seq), &pcm, t);
            pm.jitter.pop(&mut out);
            pm.jitter.end_burst(t, t, 0.0);
            seq += 1;
            t += 5_000;
            assert!(t < 6_000_000, "다시 재생하지 않았다");
        }
        pm.note_stall(t);
        let after = { pm.publish(); pm.shared.stats().stall_us };
        assert!(after > 10_000, "다시 채우는 동안도 무음: {after}");
        pm.note_stall(t + 50_000);
        pm.note_stall(t + 90_000);
        pm.publish();
        assert_eq!(pm.shared.stats().stall_us, after, "재생 중에는 늘지 않는다");
    }

    /// 프로필 ↔ 추가 경합(#115 리뷰 L4): 옛 프로필로 만든 피어도 워커의 다음 반복에서 지금 프로필로 맞춰진다.
    #[test]
    fn ingest_catches_up_profile_set_before_the_peer_reached_the_worker() {
        let (mut pm, _tx) = media(2, 0.2);
        let (_, jb) = pm.ingest(0.9);
        assert_eq!(jb.tuning(), crate::jitter::JitterTuning::from_profile(0.9));
        let (_, jb) = pm.ingest(0.1);
        assert_eq!(jb.tuning(), crate::jitter::JitterTuning::from_profile(0.1));
    }

    /// `ingest`는 큐를 끝까지 비워 지터 버퍼에 넣고, `publish`는 재생 여부를 발행한다. 큐 넘침은 `PeerMedia::rx_dropped`(하네스·시험)로 본다 — 발행 칸(`MediaStats::rx_dropped`)은 밖에서 읽는 곳이 없어 ⑨b-2에서 지웠다(#165 리뷰 L1).
    #[test]
    fn ingest_drains_queue_and_publish_reports_rx_dropped() {
        use crate::media_link::AUDIO_QUEUE_PACKETS;
        use crate::packet::{Header, PacketType};
        let (mut pm, mut tx) = media(5, 0.5);
        let fcode = crate::config::frame_code_from_samples(240).unwrap();
        let h = |seq: u32| Header { ptype: PacketType::Audio, ssrc: 5, seq, timestamp: seq * 240, flags: 0, frame_code: fcode };
        let pcm = [0u8; 480];
        for i in 0..(AUDIO_QUEUE_PACKETS as u32 + 3) {
            tx.push(&h(i), &pcm, 1_000 + i as u64 * 5_000);
        }
        let (_, jb) = pm.ingest(0.5);
        // 128개가 지터 버퍼로 갔다(삽입된 패킷은 아직 pop 전이라 버퍼에 쌓여 있다)
        assert!(jb.stats().late == 0);
        pm.publish();
        let s = pm.shared.stats();
        assert_eq!(pm.rx_dropped(), 3);
        assert_eq!(s.playing, pm.jitter().is_playing());
        assert_eq!(tx.loss_cell().get().is_some(), s.playing);
        // 다시 비우면 남은 것이 없다
        let mut n = 0;
        pm.rx.drain(|_| n += 1);
        assert_eq!(n, 0);
    }

    /// 공급 리샘플러(엔진 ⑧ 후속): 제어 평면에서 만든 것이 실려 가고, 워커의 장치 레이트와 맞을 때만 꺼내진다. 맞지 않으면
    /// 그대로 실려 있다(워커는 새로 만들지 않는다). 꺼낸 것은 되실을 수 있다. 만들 수 없는 레이트는 `new`가 에러를 낸다.
    #[test]
    fn feed_resampler_rides_with_media_and_is_taken_only_at_matching_rate() {
        let k = PeerKey::from_raw(7);
        let js = JitterSettings { min_ms: 0.0, max_ms: 80.0, profile: 0.5 };
        let (_s, mut pm) = PeerMedia::new(k, "p7".into(), 7, 0, js, media_link(k).1, 44_100, crate::config::ResampleQuality::Auto).unwrap();
        assert!(pm.has_feed_resampler());
        assert!(pm.take_feed_resampler(48_000).is_none(), "레이트가 다르면 꺼내지 않는다");
        assert!(pm.has_feed_resampler(), "꺼내지 않은 것은 그대로 실려 있다");
        let rs = pm.take_feed_resampler(44_100).expect("맞는 레이트");
        assert_eq!(rs.out_rate(), 44_100);
        assert!(!rs.is_passthrough());
        assert!(pm.take_feed_resampler(44_100).is_none(), "한 번만");
        pm.put_feed_resampler(rs);
        assert!(pm.has_feed_resampler());
        assert!(PeerMedia::new(k, "p7".into(), 7, 0, js, media_link(k).1, 0, crate::config::ResampleQuality::Auto).is_err(), "만들 수 없는 레이트는 제어 평면에서 에러");
    }
}
