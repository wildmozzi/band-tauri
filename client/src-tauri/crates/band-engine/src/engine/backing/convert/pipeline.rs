//! 스트리밍 변환(설계 1.5절 C1b): 해독 조각 → 스테레오 다운믹스 → 48 kHz 리샘플(엔진의 `StreamResampler` 고음질 sinc) →
//! 올리기 인코더(`OggOpusEncoder`, 160k VBR) → Ogg Opus. 조각 단위로 흘려 PCM 전체를 들고 있지 않는다 — 정점 메모리는
//! 원본 바이트 + 결과 Ogg + 조각 몇 개(측정: 설계 1.5절 표).
//!
//! 위치: `StreamResampler`(rubato sinc)는 첫 출력에서 필터 지연을 스스로 빼므로(임펄스 시험 ±1프레임) 앞은 그대로 두고, 끝은
//! 0을 넣어 필터에 남은 꼬리를 꺼낸 뒤 `입력 프레임 × 48000 / 원본 레이트`(반올림)로 자른다 — 결과 길이가 원본 길이와 같고
//! 소리 위치가 밀리지 않는다(`tests::keeps_length_and_position_across_rates_and_block_sizes`).
//! 취소는 해독 조각·인코딩 조각(100 ms)마다 보고, 인코딩 조각마다 스레드를 양보한다(합주 중 CPU, 1.5절 비용 ②).

use crate::error::Code;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};

use band_dsp::backing::encoder::OggOpusEncoder;
use band_dsp::backing::index::MAX_TRACK_FRAMES;
use band_dsp::config::ResampleQuality;
use band_dsp::resample::StreamResampler;

use super::downmix::Downmix;
use super::source::AudioSource;

const OUT_RATE: u32 = 48_000;
/// 리샘플러에서 한 번에 꺼내 인코딩하는 프레임(100 ms). 사이마다 취소를 보고 양보한다.
const SLICE_FRAMES: usize = 4_800;
/// 취소된 변환의 에러.
pub(crate) fn cancelled() -> String {
    Code::BackingCancelled.err("변환을 취소했습니다").into()
}

/// 변환 스레드 ↔ 제어 평면 공유 값.
#[derive(Default)]
pub(crate) struct Control {
    cancel: AtomicBool,
    /// 진행률(0..1, f32 비트).
    progress: AtomicU32,
    /// 지금까지 낸 48 kHz 프레임.
    frames: AtomicU64,
}

impl Control {
    pub(crate) fn cancel(&self) {
        self.cancel.store(true, Ordering::Relaxed);
    }

    pub(crate) fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    pub(crate) fn progress(&self) -> f64 {
        f64::from(f32::from_bits(self.progress.load(Ordering::Relaxed)))
    }

    pub(crate) fn frames(&self) -> u64 {
        self.frames.load(Ordering::Relaxed)
    }

    fn set_progress(&self, p: f64) {
        self.progress.store((p.clamp(0.0, 1.0) as f32).to_bits(), Ordering::Relaxed);
    }
}

/// 리샘플러 출력 → 인코더.
struct Sink {
    rs: StreamResampler,
    enc: OggOpusEncoder,
    slice: Vec<f32>,
}

impl Sink {
    /// 꺼낼 수 있는 만큼 인코딩한다. `cap` = 넣을 수 있는 총 프레임. 넘는 출력은 `overflow_is_error`면 에러(해독 중 — 곡 길이
    /// 한도), 아니면 버린다(끝의 필터 꼬리 — 길이가 정확히 한도여도 거짓 에러가 나지 않게, 리뷰 L2).
    fn drain(&mut self, cap: u64, overflow_is_error: bool, ctl: &Control) -> Result<(), String> {
        while self.rs.available() > 0 {
            if ctl.cancelled() {
                return Err(cancelled());
            }
            let n = self.rs.pop(&mut self.slice);
            let mut pcm = &self.slice[..n * 2];
            let room = cap.saturating_sub(self.enc.pushed()) as usize;
            if pcm.len() / 2 > room {
                if overflow_is_error {
                    return Err(too_long());
                }
                pcm = &pcm[..room * 2];
            }
            if !pcm.is_empty() {
                self.enc.push(pcm)?;
                ctl.frames.store(self.enc.pushed(), Ordering::Relaxed);
            }
            std::thread::yield_now();
        }
        Ok(())
    }
}

fn too_long() -> String {
    Code::BackingTooLong.err(format!("10분 30초({MAX_TRACK_FRAMES}프레임)를 넘습니다")).into()
}

/// 끝까지 변환해 Ogg Opus 바이트를 돌려준다. 취소면 `cancelled()`(`backing-cancelled`).
pub(crate) fn run(src: &mut dyn AudioSource, ctl: &Control, serial: u32) -> Result<Vec<u8>, String> {
    let info = src.info().clone();
    let mix = Downmix::new(&info.layout)?;
    let ch = mix.channels();
    // 레이트는 올린 파일에서 온다 — 리샘플러가 못 받는 레이트면 지원하지 않는 형식
    let rs = StreamResampler::new(info.rate, OUT_RATE, 2, ResampleQuality::HighQuality).map_err(|e| Code::BackingUnsupportedFormat.err(format!("샘플레이트 {} Hz: {e}", info.rate)))?;
    let expected = info.frames.map_or(0, |f| out_frames(f, info.rate));
    let enc = OggOpusEncoder::open(MAX_TRACK_FRAMES, expected, serial)?;
    let mut sink = Sink { rs, enc, slice: vec![0.0; SLICE_FRAMES * 2] };
    let mut stereo = Vec::new();
    let mut in_frames = 0u64;
    while let Some(block) = src.next_block()? {
        if ctl.cancelled() {
            return Err(cancelled());
        }
        in_frames += (block.len() / ch) as u64;
        stereo.clear();
        mix.apply(block, &mut stereo);
        sink.rs.push(&stereo);
        sink.drain(MAX_TRACK_FRAMES, true, ctl)?;
        let p = match info.frames.or(info.length_hint) {
            Some(total) if total > 0 => in_frames as f64 / total as f64,
            _ => src.read_ratio(),
        };
        ctl.set_progress(p.min(0.99));
    }
    if in_frames == 0 {
        return Err(Code::BackingUnsupportedFormat.err("소리가 없습니다").into());
    }
    let target = out_frames(in_frames, info.rate);
    if target > MAX_TRACK_FRAMES {
        return Err(too_long());
    }
    // 꼬리: 0을 넣어 필터에 남은 소리를 꺼낸다
    let zeros = vec![0.0f32; 2 * 256];
    while sink.enc.pushed() + (sink.rs.available() as u64) < target {
        sink.rs.push(&zeros);
    }
    sink.drain(target, false, ctl)?;
    if sink.enc.pushed() != target {
        return Err(Code::EngineInternal.err(format!("음원 변환 길이가 어긋남({} ≠ {target})", sink.enc.pushed())).into());
    }
    let ogg = sink.enc.finish()?;
    ctl.set_progress(1.0);
    Ok(ogg)
}

/// 원본 레이트 프레임 → 48 kHz 프레임(반올림).
pub(crate) fn out_frames(frames: u64, rate: u32) -> u64 {
    ((frames as u128 * OUT_RATE as u128 + rate as u128 / 2) / rate as u128) as u64
}

#[cfg(test)]
mod tests {
    use super::super::aac::ReducedQuality;
    use super::super::downmix::Speaker;
    use super::super::source::SourceInfo;
    use super::*;
    use band_dsp::backing::decoder::StemDecoder;
    use band_dsp::backing::index::OggOpusStem;
    use std::sync::Arc;

    /// 사인파를 주어진 조각 크기로 내는 가짜 해독기.
    struct Tone {
        info: SourceInfo,
        left: u64,
        block: usize,
        freq: f64,
        at: u64,
        buf: Vec<f32>,
    }

    impl Tone {
        fn new(rate: u32, layout: Vec<Speaker>, frames: u64, block: usize) -> Self {
            let info = SourceInfo { container: "test", codec: "pcm", rate, layout, frames: Some(frames), length_hint: None, warning: None::<ReducedQuality> };
            Self { info, left: frames, block, freq: 1_000.0, at: 0, buf: Vec::new() }
        }
    }

    impl AudioSource for Tone {
        fn info(&self) -> &SourceInfo {
            &self.info
        }
        fn read_ratio(&self) -> f64 {
            0.0
        }
        fn next_block(&mut self) -> Result<Option<&[f32]>, String> {
            if self.left == 0 {
                return Ok(None);
            }
            let n = (self.block as u64).min(self.left) as usize;
            let ch = self.info.layout.len();
            self.buf.clear();
            for i in 0..n {
                let t = (self.at + i as u64) as f64 / self.info.rate as f64;
                let s = (0.3 * (std::f64::consts::TAU * self.freq * t).sin()) as f32;
                // 첫 채널(앞 왼쪽 또는 모노)에만 소리
                self.buf.extend((0..ch).map(|c| if c == 0 { s } else { 0.0 }));
            }
            self.at += n as u64;
            self.left -= n as u64;
            Ok(Some(&self.buf))
        }
    }

    fn decode(ogg: Vec<u8>) -> Vec<f32> {
        let stem = Arc::new(OggOpusStem::parse(Arc::from(ogg), MAX_TRACK_FRAMES).expect("엔진 검사기 통과"));
        let mut dec = StemDecoder::new(stem.clone()).unwrap();
        let mut out = vec![0.0; stem.frames() as usize * 2];
        let mut at = 0;
        while at < out.len() {
            let n = dec.read(&mut out[at..]);
            assert!(n > 0);
            at += n * 2;
        }
        out
    }

    /// 0에서 시작한 1 kHz 사인이 기대 위치에서 몇 프레임 밀렸는지(왼쪽, 1초~1.2초 구간의 위상 — 한 주기 48프레임 안에서).
    fn lag_frames(pcm: &[f32]) -> f64 {
        let (mut s, mut c) = (0f64, 0f64);
        for n in 48_000..57_600 {
            let ph = std::f64::consts::TAU * 1_000.0 * n as f64 / 48_000.0;
            s += f64::from(pcm[n * 2]) * ph.sin();
            c += f64::from(pcm[n * 2]) * ph.cos();
        }
        // x[n] = sin(ph − δ) → 위상 −δ
        -c.atan2(s) / std::f64::consts::TAU * 48.0
    }

    #[test]
    fn keeps_length_and_position_across_rates_and_block_sizes() {
        for (rate, block) in [(44_100, 1152), (48_000, 1024), (22_050, 333), (96_000, 4096)] {
            let frames = rate as u64 * 3 + 17;
            let mut src = Tone::new(rate, vec![Speaker::FrontLeft, Speaker::FrontRight], frames, block);
            let ctl = Control::default();
            let ogg = run(&mut src, &ctl, 7).unwrap();
            let pcm = decode(ogg);
            assert_eq!(pcm.len() / 2, out_frames(frames, rate) as usize, "{rate}: 길이");
            assert_eq!(ctl.progress(), 1.0);
            // 위치: 리샘플러 지연(sinc 64입력 프레임 ≈ 70프레임)을 한 번 더 빼거나 남기면 한 주기 안에서 십수 프레임 밀린다
            let lag = lag_frames(&pcm);
            assert!(lag.abs() < 1.5, "{rate}: {lag:.2}프레임 밀림");
            // 오른쪽은 무음 그대로
            let right: f32 = pcm.chunks(2).map(|f| f[1].abs()).fold(0.0, f32::max);
            assert!(right < 0.02, "{rate}: 오른쪽 새는 소리 {right}");
        }
    }

    #[test]
    fn downmixes_surround_and_mono() {
        // 5.1에서 FL만: 왼쪽에만
        let layout = vec![Speaker::FrontLeft, Speaker::FrontRight, Speaker::FrontCenter, Speaker::Lfe, Speaker::SideLeft, Speaker::SideRight];
        let pcm = decode(run(&mut Tone::new(48_000, layout, 48_000, 960), &Control::default(), 1).unwrap());
        let (l, r) = pcm.chunks(2).fold((0f32, 0f32), |(l, r), f| (l.max(f[0].abs()), r.max(f[1].abs())));
        assert!(l > 0.25 && r < 0.02, "{l} {r}");
        // 모노는 양쪽에
        let pcm = decode(run(&mut Tone::new(44_100, vec![Speaker::FrontCenter], 44_100, 512), &Control::default(), 1).unwrap());
        let (l, r) = pcm.chunks(2).fold((0f32, 0f32), |(l, r), f| (l.max(f[0].abs()), r.max(f[1].abs())));
        assert!(l > 0.25 && (l - r).abs() < 0.02, "{l} {r}");
    }

    #[test]
    fn rejects_too_long_and_empty_and_honours_cancel() {
        let mut long = Tone::new(48_000, vec![Speaker::FrontCenter], MAX_TRACK_FRAMES + 1, 48_000);
        assert!(run(&mut long, &Control::default(), 1).unwrap_err().starts_with("backing-too-long"));
        let mut empty = Tone::new(48_000, vec![Speaker::FrontCenter], 0, 100);
        assert!(run(&mut empty, &Control::default(), 1).unwrap_err().starts_with("backing-unsupported-format"));
        let ctl = Control::default();
        ctl.cancel();
        assert_eq!(run(&mut Tone::new(48_000, vec![Speaker::FrontCenter], 48_000, 960), &ctl, 1).unwrap_err(), cancelled());
    }

    /// 리뷰 L2: 끝 꼬리에서 상한(`target`)을 넘는 출력은 잘라 내고 에러가 아니다 — 결과가 정확히 10분 30초여도. 해독 중에는
    /// 상한을 넘으면 에러다. (10분 30초를 실제로 변환하면 디버그 시험이 너무 길어 작은 상한으로 두 뜻을 본다.)
    #[test]
    fn tail_overflow_is_cut_but_decode_overflow_is_too_long() {
        let ctl = Control::default();
        let new_sink = || Sink {
            rs: StreamResampler::new(44_100, OUT_RATE, 2, ResampleQuality::HighQuality).unwrap(),
            enc: OggOpusEncoder::open(MAX_TRACK_FRAMES, 0, 1).unwrap(),
            slice: vec![0.0; SLICE_FRAMES * 2],
        };
        let mut sink = new_sink();
        sink.rs.push(&vec![0.0; 2 * 44_100]);
        sink.drain(1_000, false, &ctl).unwrap();
        assert_eq!(sink.enc.pushed(), 1_000);
        let mut sink = new_sink();
        sink.rs.push(&vec![0.0; 2 * 44_100]);
        assert!(sink.drain(1_000, true, &ctl).unwrap_err().starts_with("backing-too-long"));
    }
}