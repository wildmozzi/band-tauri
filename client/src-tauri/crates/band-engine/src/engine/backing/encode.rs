//! 올릴 음원 변환(설계 1.5절 A-2·A-3): 앱이 넘긴 PCM(48 kHz 2채널 f32)을 `band-backing-encode` 스레드(비RT, 보통보다 낮은
//! 우선순위)에서 Ogg Opus로 인코딩한다. 엔진이 꺼져 있어도 된다.
//!
//! `opus` 0.3에는 complexity ctl이 없어 합주 중 CPU를 줄이는 수단은 스레드 우선순위와 조각마다 양보뿐이다 — 인코딩은
//! 100 ms(4,800프레임)씩 하고 사이마다 양보한다.

use std::sync::mpsc;

use band_dsp::backing::encoder::OggOpusEncoder;
use band_dsp::backing::index::MAX_TRACK_FRAMES;

use super::types::MAX_ENCODE_CHUNK_BYTES;

/// 한 번에 인코딩하는 프레임 수(100 ms). 사이마다 스레드를 양보한다.
const SLICE_FRAMES: usize = 4800;

enum Msg {
    Push(Vec<f32>, mpsc::SyncSender<Result<u64, String>>),
    Finish(mpsc::SyncSender<Result<Vec<u8>, String>>),
}

/// 진행 중인 변환 하나. 버리면(취소·새 변환) 스레드가 끝난다.
pub(crate) struct EncodeJob {
    tx: mpsc::Sender<Msg>,
}

impl EncodeJob {
    /// 변환을 시작한다. `channels`는 2뿐이다(앱이 1·4·6채널을 2채널로 바꿔 넘긴다). 길이가 10분 30초를 넘으면 거부한다.
    pub(crate) fn begin(channels: u32, total_frames: u64) -> Result<Self, String> {
        if channels != 2 {
            return Err(format!("backing-unsupported-format: 채널 {channels}개(2채널만)"));
        }
        if total_frames == 0 {
            return Err("backing-invalid: totalFrames".into());
        }
        if total_frames > MAX_TRACK_FRAMES {
            return Err(format!("backing-too-long: {total_frames}프레임({MAX_TRACK_FRAMES}프레임까지)"));
        }
        // Ogg 스트림 번호는 아무 값이면 된다
        let serial = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0x4241_434B, |d| d.subsec_nanos() ^ d.as_secs() as u32);
        let enc = OggOpusEncoder::new(total_frames, serial)?;
        let (tx, rx) = mpsc::channel::<Msg>();
        std::thread::Builder::new()
            .name("band-backing-encode".into())
            .spawn(move || {
                crate::sys::prio::lower_current_thread();
                run(enc, rx);
            })
            .map_err(|e| format!("음원 변환 스레드 생성 실패: {e}"))?;
        Ok(Self { tx })
    }

    /// PCM 조각(f32 LE 인터리브 2채널 바이트). 인코딩이 끝날 때까지 기다리고 받은 프레임 수를 돌려준다.
    pub(crate) fn push(&self, body: &[u8]) -> Result<u64, String> {
        check_chunk(body)?;
        let pcm: Vec<f32> = body.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect();
        let (rtx, rrx) = mpsc::sync_channel(1);
        self.tx.send(Msg::Push(pcm, rtx)).map_err(|_| gone())?;
        rrx.recv().map_err(|_| gone())?
    }

    /// 마저 인코딩하고 파일 바이트를 받는다.
    pub(crate) fn finish(self) -> Result<Vec<u8>, String> {
        let (rtx, rrx) = mpsc::sync_channel(1);
        self.tx.send(Msg::Finish(rtx)).map_err(|_| gone())?;
        rrx.recv().map_err(|_| gone())?
    }
}

/// PCM 조각의 모양·크기 검사(변환본을 만들기 전). 여기서 거부된 조각은 변환을 끝내지 않는다.
pub(crate) fn check_chunk(body: &[u8]) -> Result<(), String> {
    if !body.len().is_multiple_of(8) {
        return Err("backing-invalid: PCM 본문이 2채널 f32 프레임 단위가 아닙니다".into());
    }
    if body.len() > MAX_ENCODE_CHUNK_BYTES {
        return Err(format!("backing-too-large: PCM 조각 {}바이트(조각당 {MAX_ENCODE_CHUNK_BYTES}바이트 = 10초까지)", body.len()));
    }
    Ok(())
}

fn gone() -> String {
    "음원 변환이 이미 끝났습니다(앞 조각이 실패했거나 취소됨)".into()
}

fn run(mut enc: OggOpusEncoder, rx: mpsc::Receiver<Msg>) {
    // 보내는 쪽(`EncodeJob`)이 사라지면 끝난다
    while let Ok(msg) = rx.recv() {
        match msg {
            Msg::Push(pcm, reply) => {
                let mut frames = 0u64;
                let mut result = Ok(0);
                for slice in pcm.chunks(SLICE_FRAMES * 2) {
                    match enc.push(slice) {
                        Ok(n) => frames += n as u64,
                        Err(e) => {
                            result = Err(e);
                            break;
                        }
                    }
                    std::thread::yield_now();
                }
                let failed = result.is_err();
                let _ = reply.send(result.map(|_: u64| frames));
                if failed {
                    // 인코더 상태가 어긋났다: 이 변환은 끝이다(다음 호출은 "이미 끝났습니다")
                    return;
                }
            }
            Msg::Finish(reply) => {
                let _ = reply.send(enc.finish());
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use band_dsp::backing::index::OggOpusStem;
    use std::sync::Arc;

    fn le_bytes(pcm: &[f32]) -> Vec<u8> {
        pcm.iter().flat_map(|s| s.to_le_bytes()).collect()
    }

    #[test]
    fn encodes_chunks_into_a_valid_ogg_opus_file() {
        let frames = 48_000usize + 1234;
        let pcm: Vec<f32> = (0..frames).flat_map(|i| [(i as f32 * 0.05).sin() * 0.4; 2]).collect();
        let job = EncodeJob::begin(2, frames as u64).unwrap();
        let mut sent = 0;
        for c in pcm.chunks(2 * 20_000) {
            sent += job.push(&le_bytes(c)).unwrap();
        }
        assert_eq!(sent, frames as u64);
        let ogg = job.finish().unwrap();
        let stem = OggOpusStem::parse(Arc::from(ogg), MAX_TRACK_FRAMES).expect("엔진 검사기를 통과");
        assert_eq!(stem.frames(), frames as u64);
    }

    #[test]
    fn rejects_bad_requests() {
        assert!(EncodeJob::begin(1, 100).err().unwrap().starts_with("backing-unsupported-format"));
        assert!(EncodeJob::begin(2, 0).err().unwrap().starts_with("backing-invalid"));
        assert!(EncodeJob::begin(2, MAX_TRACK_FRAMES + 1).err().unwrap().starts_with("backing-too-long"));
        let job = EncodeJob::begin(2, 100).unwrap();
        assert!(job.push(&[0u8; 12]).unwrap_err().starts_with("backing-invalid"), "프레임 단위가 아닌 본문");
        // 조각 상한(10초)을 넘는 본문은 변환본을 만들기 전에 거부한다(그 변환은 이어 갈 수 있다)
        assert!(job.push(&vec![0u8; MAX_ENCODE_CHUNK_BYTES + 8]).unwrap_err().starts_with("backing-too-large"));
        // 알린 길이보다 많이 넣으면 그 변환은 끝난다
        assert!(job.push(&le_bytes(&[0.0; 400])).unwrap_err().contains("많음"));
        assert!(job.push(&le_bytes(&[0.0; 2])).unwrap_err().contains("이미 끝났습니다"));
        // 덜 넣고 끝내면 거부
        let job = EncodeJob::begin(2, 100).unwrap();
        job.push(&le_bytes(&[0.0; 100])).unwrap();
        assert!(job.finish().unwrap_err().contains("적음"));
    }
}
