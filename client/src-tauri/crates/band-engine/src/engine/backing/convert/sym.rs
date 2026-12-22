//! Symphonia 해독기(`source::AudioSource`): mp3·wav·flac·ogg(Vorbis·Opus)·m4a(AAC-LC·ALAC). 크레이트는 수정 없이 쓴다(MPL-2.0).
//!
//! - Opus는 Symphonia에 해독기가 없어 패킷만 받아 `opus_track`(libopus)이 푼다.
//! - AAC는 `aac`가 머리를 읽는다: HE-AAC는 코어 설정을 넘겨 코어만 풀고 경고를 단다. Symphonia AAC 해독기가 3채널 이상을
//!   거부하므로(0.6.1 `AacDecoder::try_new`) 5.1 AAC는 `backing-unsupported-channels`다.
//! - 깨진 패킷은 건너뛴다(연속 `MAX_BAD_PACKETS`개면 포기). 잘린 파일은 읽은 곳까지 쓴다.
//! - 앞뒤 자르기(gapless): mp3·Vorbis 해독기는 패킷의 trim을 스스로 적용한다. 적용하지 않는 해독기(낸 프레임이 패킷의 유효
//!   길이보다 많을 때)는 여기서 자른다. Symphonia 0.6 MP4는 편집 목록을 읽지 않아 AAC 앞의 인코더 지연(ffmpeg 1024샘플,
//!   약 23 ms)은 무음으로 남는다.

use crate::error::Code;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use symphonia::core::audio::{Channels, Position};
use symphonia::core::codecs::audio::well_known::{CODEC_ID_AAC, CODEC_ID_OPUS};
use symphonia::core::codecs::audio::{AudioCodecParameters, AudioDecoder, AudioDecoderOptions};
use symphonia::core::codecs::CodecParameters;
use symphonia::core::common::Limit;
use symphonia::core::errors::Error;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, FormatReader, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::packet::Packet;
use symphonia::core::units::{Duration, TimeBase};

use super::aac;
use super::downmix::{Speaker, MAX_CHANNELS};
use super::media::BytesSource;
use super::opus_track::OpusTrack;
use super::source::{AudioSource, SourceInfo};

/// 연속으로 깨진 패킷이 이만큼이면 포기한다.
const MAX_BAD_PACKETS: u32 = 64;

enum Codec {
    Sym(Box<dyn AudioDecoder>),
    Opus(OpusTrack),
}

pub(crate) struct SymphoniaSource {
    reader: Box<dyn FormatReader>,
    track_id: u32,
    codec: Codec,
    info: SourceInfo,
    /// trim·길이 단위(트랙 time base)를 해독기 출력 프레임으로 바꾸는 값. 모르면 1/출력 레이트로 본다.
    time_base: Option<TimeBase>,
    furthest: Arc<AtomicU64>,
    total_bytes: u64,
    out: Vec<f32>,
}

fn unsupported(what: impl std::fmt::Display) -> String {
    Code::BackingUnsupportedFormat.err(format!("{what}")).into()
}

impl SymphoniaSource {
    pub(crate) fn open(bytes: Vec<u8>) -> Result<Self, String> {
        let total_bytes = bytes.len() as u64;
        let (src, furthest) = BytesSource::new(bytes);
        let mss = MediaSourceStream::new(Box::new(src), Default::default());
        // 앨범 그림 등은 읽지 않는다(메모리)
        let meta = MetadataOptions::default().limit_visual_bytes(Limit::Maximum(0));
        let reader = symphonia::default::get_probe()
            .probe(&Hint::new(), mss, FormatOptions::default(), meta)
            .map_err(|e| unsupported(format!("형식을 알 수 없음({e})")))?;
        let track = reader.default_track(TrackType::Audio).or_else(|| reader.first_track_known_codec(TrackType::Audio)).ok_or_else(|| unsupported("오디오 트랙 없음"))?;
        let Some(CodecParameters::Audio(params)) = track.codec_params.clone() else {
            return Err(unsupported("오디오 트랙 설정 없음"));
        };
        let (track_id, time_base) = (track.id, track.time_base);
        let container_rate = params.sample_rate;
        let num_frames = track.num_frames;
        let track_duration = track.duration;
        let container = reader.format_info().short_name;

        let mut warning = None;
        let (codec, codec_name, rate, channels) = if params.codec == CODEC_ID_OPUS {
            let head = params.extra_data.as_deref().ok_or_else(|| unsupported("OpusHead 없음"))?;
            (Codec::Opus(OpusTrack::new(head)?), "opus", 48_000, Channels::Positioned(Position::FRONT_LEFT | Position::FRONT_RIGHT))
        } else {
            let mut params = params.clone();
            if params.codec == CODEC_ID_AAC {
                warning = prepare_aac(&mut params)?;
            }
            let dec = symphonia::default::get_codecs()
                .make_audio_decoder(&params, &AudioDecoderOptions::default())
                .map_err(|e| unsupported(format!("코덱을 풀 수 없음({e})")))?;
            let out = dec.codec_params();
            let rate = out.sample_rate.ok_or_else(|| unsupported("샘플레이트 모름"))?;
            let channels = out.channels.clone().ok_or_else(|| unsupported("채널 모름"))?;
            let name = dec.codec_info().short_name;
            (Codec::Sym(dec), name, rate, channels)
        };
        if !(8_000..=384_000).contains(&rate) {
            return Err(unsupported(format!("샘플레이트 {rate} Hz")));
        }
        let layout = layout_of(&channels)?;
        // 머리의 길이(컨테이너 레이트) → 해독기 출력 레이트(HE-AAC는 코어 레이트가 절반)
        let frames = num_frames.map(|n| match container_rate {
            Some(c) if c != rate && c > 0 => (n as u128 * rate as u128 / c as u128) as u64,
            _ => n,
        });
        // 프레임 수가 없으면(MP4 timescale ≠ 샘플레이트 등, 리뷰 L3) 트랙 시간 길이로 어림한다 — 거부·진행률에만
        let length_hint = match (frames, track_duration, time_base) {
            // 터무니없는 값은 잘리지 않고 최대로(사전 거부를 피하지 못하게, 재리뷰 L-c)
            (None, Some(d), Some(tb)) => Some(u64::try_from(d.get() as u128 * tb.numer.get() as u128 * rate as u128 / tb.denom.get() as u128).unwrap_or(u64::MAX)),
            _ => None,
        };
        let info = SourceInfo { container, codec: codec_name, rate, layout, frames, length_hint, warning };
        Ok(Self { reader, track_id, codec, info, time_base, furthest, total_bytes, out: Vec::new() })
    }

    /// trim·길이(트랙 time base) → 출력 프레임.
    fn to_frames(&self, d: Duration) -> usize {
        match self.time_base {
            Some(tb) => (d.get() as u128 * tb.numer.get() as u128 * self.info.rate as u128 / tb.denom.get() as u128) as usize,
            None => d.get() as usize,
        }
    }

    /// 해독기가 자르지 않은 패킷이면 trim을 적용한다(프레임 수가 유효 길이보다 많을 때만).
    fn trim(&mut self, packet: &Packet, channels: usize) {
        let n = self.out.len() / channels;
        let valid = self.to_frames(packet.dur);
        if n <= valid || (packet.trim_start.get() == 0 && packet.trim_end.get() == 0) {
            return;
        }
        let start = self.to_frames(packet.trim_start).min(n);
        let end = self.to_frames(packet.trim_end).min(n - start);
        self.out.truncate((n - end) * channels);
        self.out.drain(..start * channels);
    }
}

/// AAC 머리: HE-AAC면 코어 설정으로 바꾸고 경고. 3채널 이상은 거부.
fn prepare_aac(params: &mut AudioCodecParameters) -> Result<Option<aac::ReducedQuality>, String> {
    let too_many = |n: usize| Code::BackingUnsupportedChannels.err(format!("AAC {n}채널(AAC는 2채널까지 — 5.1은 FLAC·WAV·ALAC로)")).into();
    let Some(asc) = params.extra_data.as_deref().map(aac::parse) else {
        // ADTS 등 머리 없는 AAC: 컨테이너 값만
        if let Some(n) = params.channels.as_ref().map(Channels::count).filter(|n| *n > 2) {
            return Err(too_many(n));
        }
        let low = params.sample_rate.is_some_and(|r| r <= 24_000);
        return Ok(low.then_some(aac::ReducedQuality::LowRate));
    };
    let asc = asc.ok_or_else(|| unsupported("AAC 설정(ASC)이 틀림"))?;
    if asc.core_aot != 2 {
        return Err(unsupported(format!("AAC 객체 형식 {}(AAC-LC·HE-AAC만)", asc.core_aot)));
    }
    // channelConfiguration 0 = 채널 구성이 PCE에 있다(ffmpeg는 5.1(side)를 이렇게 쓴다) — 채널 수는 컨테이너 값으로 본다
    let n = match asc.channel_config {
        0 => params.channels.as_ref().map_or(0, Channels::count),
        7 => 8,
        c => c as usize,
    };
    if n > 2 {
        return Err(too_many(n));
    }
    if asc.channel_config == 0 {
        // PCE는 거의 다채널(Symphonia 0.6은 PCE를 풀지 못한다)
        return Err(Code::BackingUnsupportedChannels.err("AAC 채널 구성(PCE) — 다채널 AAC는 열 수 없습니다(5.1은 FLAC·WAV·ALAC로)").into());
    }
    if asc.needs_core_config() {
        params.with_extra_data(asc.lc_core_config().into_boxed_slice()).with_sample_rate(asc.core_rate);
    }
    Ok(asc.warning())
}

/// Symphonia 채널 집합 → 위치 목록(해독기 버퍼 순서 = 위치 비트 오름차순).
fn layout_of(channels: &Channels) -> Result<Vec<Speaker>, String> {
    let n = channels.count();
    if n == 0 || n > MAX_CHANNELS {
        return Err(Code::BackingUnsupportedChannels.err(format!("채널 {n}개({MAX_CHANNELS}채널까지)")).into());
    }
    let bits = match channels {
        Channels::Positioned(p) => p.bits(),
        Channels::Discrete(1) => Position::FRONT_CENTER.bits(),
        // 위치 없는 채널은 WAVE 기본 순서(FL FR FC LFE BL BR …)로 본다
        Channels::Discrete(c) => (1u64 << c) - 1,
        _ => return Err(unsupported("채널 배치(앰비소닉·이름표)")),
    };
    Ok((0..64).filter(|b| bits & (1 << b) != 0).map(speaker_of).collect())
}

fn speaker_of(bit: u32) -> Speaker {
    match Position::from_bits_truncate(1 << bit) {
        Position::FRONT_LEFT => Speaker::FrontLeft,
        Position::FRONT_RIGHT => Speaker::FrontRight,
        Position::FRONT_CENTER => Speaker::FrontCenter,
        Position::LFE1 | Position::LFE2 => Speaker::Lfe,
        Position::REAR_LEFT => Speaker::BackLeft,
        Position::REAR_RIGHT => Speaker::BackRight,
        Position::FRONT_LEFT_CENTER => Speaker::FrontLeftCenter,
        Position::FRONT_RIGHT_CENTER => Speaker::FrontRightCenter,
        Position::REAR_CENTER => Speaker::BackCenter,
        Position::SIDE_LEFT => Speaker::SideLeft,
        Position::SIDE_RIGHT => Speaker::SideRight,
        _ => Speaker::Other,
    }
}

impl AudioSource for SymphoniaSource {
    fn info(&self) -> &SourceInfo {
        &self.info
    }

    fn read_ratio(&self) -> f64 {
        if self.total_bytes == 0 {
            return 1.0;
        }
        (self.furthest.load(Ordering::Relaxed) as f64 / self.total_bytes as f64).min(1.0)
    }

    fn next_block(&mut self) -> Result<Option<&[f32]>, String> {
        let channels = self.info.layout.len();
        let mut bad = 0u32;
        loop {
            let packet = match self.reader.next_packet() {
                Ok(Some(p)) => p,
                Ok(None) => return Ok(None),
                // 잘린 파일: 읽은 곳까지
                Err(Error::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
                Err(Error::DecodeError(_)) if bad < MAX_BAD_PACKETS => {
                    bad += 1;
                    continue;
                }
                Err(Error::ResetRequired) => return Err(unsupported("트랙 구성이 중간에 바뀜")),
                Err(e) => return Err(unsupported(format!("읽기 실패({e})"))),
            };
            if packet.track_id != self.track_id {
                continue;
            }
            let decoded = match &mut self.codec {
                Codec::Sym(dec) => match dec.decode(&packet) {
                    Ok(buf) => {
                        if buf.spec().rate() != self.info.rate || buf.spec().channels().count() != channels {
                            return Err(unsupported("샘플레이트·채널이 중간에 바뀜"));
                        }
                        buf.copy_to_vec_interleaved(&mut self.out);
                        true
                    }
                    Err(Error::DecodeError(_)) | Err(Error::IoError(_)) => false,
                    Err(e) => return Err(unsupported(format!("해독 실패({e})"))),
                },
                Codec::Opus(dec) => match dec.decode(&packet.data, packet.trim_start.get() > 0) {
                    Ok(pcm) => {
                        self.out.clear();
                        self.out.extend_from_slice(pcm);
                        true
                    }
                    Err(_) => false,
                },
            };
            if !decoded {
                bad += 1;
                if bad >= MAX_BAD_PACKETS {
                    return Err(unsupported(format!("깨진 패킷이 {MAX_BAD_PACKETS}개 이어짐")));
                }
                continue;
            }
            bad = 0;
            self.trim(&packet, channels);
            if !self.out.is_empty() {
                return Ok(Some(&self.out));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_symphonia_layouts() {
        let five_one = Position::FRONT_LEFT | Position::FRONT_RIGHT | Position::FRONT_CENTER | Position::LFE1 | Position::SIDE_LEFT | Position::SIDE_RIGHT;
        assert_eq!(
            layout_of(&Channels::Positioned(five_one)).unwrap(),
            [Speaker::FrontLeft, Speaker::FrontRight, Speaker::FrontCenter, Speaker::Lfe, Speaker::SideLeft, Speaker::SideRight]
        );
        assert_eq!(layout_of(&Channels::Discrete(1)).unwrap(), [Speaker::FrontCenter]);
        assert_eq!(layout_of(&Channels::Discrete(4)).unwrap(), [Speaker::FrontLeft, Speaker::FrontRight, Speaker::FrontCenter, Speaker::Lfe]);
        assert!(layout_of(&Channels::Discrete(9)).unwrap_err().starts_with("backing-unsupported-channels"));
        assert!(layout_of(&Channels::None).is_err());
    }

    #[test]
    fn aac_preparation_rewrites_he_aac_and_rejects_surround() {
        let mut p = AudioCodecParameters::new();
        p.for_codec(CODEC_ID_AAC).with_sample_rate(44_100).with_extra_data(vec![0x13, 0x90, 0x56, 0xe5, 0xa0].into_boxed_slice());
        assert_eq!(prepare_aac(&mut p).unwrap(), Some(aac::ReducedQuality::HeAac));
        assert_eq!(p.sample_rate, Some(22_050));
        assert!(!aac::parse(p.extra_data.as_deref().unwrap()).unwrap().sbr, "코어 설정으로 바뀌었다");
        let mut p = AudioCodecParameters::new();
        p.for_codec(CODEC_ID_AAC).with_extra_data(vec![0x12, 0x30].into_boxed_slice());
        assert!(prepare_aac(&mut p).unwrap_err().starts_with("backing-unsupported-channels: AAC 6채널"));
        let mut p = AudioCodecParameters::new();
        p.for_codec(CODEC_ID_AAC).with_extra_data(vec![0x12, 0x10].into_boxed_slice());
        assert_eq!(prepare_aac(&mut p).unwrap(), None);
    }
}
