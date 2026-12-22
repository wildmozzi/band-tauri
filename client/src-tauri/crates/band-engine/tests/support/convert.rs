//! 올릴 파일 변환(P2-38 C1b) 시험 도구 — `tests/backing_convert.rs`·`tests/backing_convert_memory.rs`·`tests/backing.rs`가
//! `#[path]`로 함께 쓴다: fixture 읽기, 시험 때 만드는 WAV·긴 mp3, 엔진 변환 커맨드 순서(begin → push × n → open → start →
//! status … → finish), 결과 Ogg Opus 해독.
#![allow(dead_code)]

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use band_dsp::backing::decoder::StemDecoder;
use band_dsp::backing::index::{OggOpusStem, MAX_TRACK_FRAMES};
use band_engine::testing::engine::backing::types::{BackingConvertProbe, BackingConvertState};
use band_engine::testing::engine::backing::Backing;

pub fn fixture(name: &str) -> Vec<u8> {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../../fixtures/backing-convert").join(name);
    std::fs::read(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

/// PCM WAV. `bits` 16·24 = 정수, 32 = float. 3채널 이상은 WAVE_FORMAT_EXTENSIBLE(`mask`). `sample(frame, ch)`는 −1..1.
/// `claim_frames`가 있으면 머리에 그 길이를 적는다(거짓 머리 시험).
pub fn wav(rate: u32, channels: u16, bits: u16, frames: usize, mask: u32, claim_frames: Option<usize>, sample: impl Fn(usize, usize) -> f32) -> Vec<u8> {
    let bps = bits as usize / 8;
    let mut data = Vec::with_capacity(frames * channels as usize * bps);
    for i in 0..frames {
        for c in 0..channels as usize {
            let s = sample(i, c).clamp(-1.0, 1.0);
            match bits {
                16 => data.extend_from_slice(&((s * 32767.0) as i16).to_le_bytes()),
                24 => data.extend_from_slice(&((s * 8_388_607.0) as i32).to_le_bytes()[..3]),
                _ => data.extend_from_slice(&s.to_le_bytes()),
            }
        }
    }
    let ext = channels > 2;
    let fmt_len: u32 = if ext { 40 } else { 16 };
    let data_len = claim_frames.map_or(data.len(), |f| f * channels as usize * bps) as u32;
    let mut out = Vec::with_capacity(data.len() + 80);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(4 + 8 + fmt_len + 8 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&fmt_len.to_le_bytes());
    let tag: u16 = if ext { 0xFFFE } else if bits == 32 { 3 } else { 1 };
    out.extend_from_slice(&tag.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * u32::from(channels) * bps as u32).to_le_bytes());
    out.extend_from_slice(&(channels * bps as u16).to_le_bytes());
    out.extend_from_slice(&bits.to_le_bytes());
    if ext {
        out.extend_from_slice(&22u16.to_le_bytes());
        out.extend_from_slice(&bits.to_le_bytes());
        out.extend_from_slice(&mask.to_le_bytes());
        // KSDATAFORMAT_SUBTYPE_PCM / IEEE_FLOAT
        let sub: u32 = if bits == 32 { 3 } else { 1 };
        out.extend_from_slice(&sub.to_le_bytes());
        out.extend_from_slice(&[0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71]);
    }
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    out.extend_from_slice(&data);
    out
}

/// ID3·Xing 없는 CBR mp3(fixture `tone-raw.mp3`, 약 1.54초)를 이어 붙인 긴 mp3. mp3는 프레임을 이으면 그대로 올바른 스트림이다.
pub fn long_mp3(seconds: f64) -> Vec<u8> {
    let one = fixture("tone-raw.mp3");
    let n = (seconds / 1.541).ceil() as usize;
    let mut out = Vec::with_capacity(one.len() * n);
    for _ in 0..n {
        out.extend_from_slice(&one);
    }
    out
}

/// 엔진 변환을 끝까지(조각 1 MiB). 열기 응답과 결과를 돌려준다.
pub fn convert(b: &Backing, bytes: &[u8]) -> Result<(BackingConvertProbe, Vec<u8>), String> {
    let (id, probe) = receive_and_open(b, bytes)?;
    b.convert_start(id)?;
    wait_finished(b, id);
    Ok((probe, b.convert_finish(id)?))
}

/// 받기 → 열기. 변환 번호와 열기 응답.
pub fn receive_and_open(b: &Backing, bytes: &[u8]) -> Result<(u32, BackingConvertProbe), String> {
    let id = b.convert_begin(bytes.len() as u64)?;
    for c in bytes.chunks(1 << 20) {
        b.convert_push(id, c)?;
    }
    Ok((id, b.convert_open(id)?))
}

pub fn wait_finished(b: &Backing, id: u32) {
    let t0 = Instant::now();
    while b.convert_status(id).unwrap().state != BackingConvertState::Finished {
        assert!(t0.elapsed() < Duration::from_secs(300), "변환이 끝나지 않는다");
        std::thread::sleep(Duration::from_millis(2));
    }
}

/// Ogg Opus → 인터리브 스테레오(엔진 검사기를 거친다).
pub fn decode(ogg: Vec<u8>) -> Vec<f32> {
    let stem = Arc::new(OggOpusStem::parse(Arc::from(ogg), MAX_TRACK_FRAMES).expect("엔진 검사기 통과"));
    let mut dec = StemDecoder::new(stem.clone()).unwrap();
    let mut out = vec![0.0; stem.frames() as usize * 2];
    let mut at = 0;
    while at < out.len() {
        let n = dec.read(&mut out[at..]);
        assert!(n > 0, "해독이 멈췄다");
        at += n * 2;
    }
    out
}
