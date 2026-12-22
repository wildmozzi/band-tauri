//! 음원 저장소: 적재(`begin` → 스템마다 `load_stem` → `commit`)와 한도·검증(설계 1.4절·2.1절·2.2절). 제어 평면 전용.
//!
//! 압축본(`Arc<[u8]>`)과 색인만 든다 — 디코드는 `band-backing` 스레드가 재생하면서 한다. 디스크·네트워크를 건드리지 않는다.

use crate::error::Code;
use std::sync::Arc;

use band_dsp::backing::decoder::StemDecoder;
use band_dsp::backing::index::{OggError, OggOpusStem, MAX_TRACK_FRAMES};

use super::types::{stem_slot, BackingInfo, BackingStemInfo, MAX_STEMS, MAX_STEM_BYTES, MAX_TOTAL_BYTES};

/// `trackId` 길이 상한(raw 커맨드 머리글로도 오간다).
const MAX_TRACK_ID_LEN: usize = 128;

/// 커밋된 스템 하나.
pub(crate) struct Stem {
    pub(crate) name: String,
    /// `types::STEM_NAMES`의 칸 번호(켜기/끄기·음량 칸).
    pub(crate) slot: usize,
    pub(crate) data: Arc<OggOpusStem>,
}

/// 커밋된 곡(불변). 저장소와 `band-backing` 스레드가 `Arc`로 같이 든다.
pub(crate) struct BackingTrack {
    pub(crate) id: String,
    pub(crate) stems: Vec<Stem>,
    /// 곡 길이(트랙 프레임) = 가장 긴 스템의 길이. 짧은 스템의 뒤는 무음이다.
    pub(crate) frames: u64,
    /// 압축본 + 색인 + 스템별 디코더 버퍼.
    pub(crate) memory_bytes: u64,
}

impl BackingTrack {
    pub(crate) fn info(&self) -> BackingInfo {
        BackingInfo {
            track_id: self.id.clone(),
            stems: self.stems.iter().map(|s| s.name.clone()).collect(),
            duration_frames: self.frames,
            memory_bytes: self.memory_bytes,
        }
    }
}

/// 진행 중인 적재.
struct Pending {
    track_id: String,
    /// `begin`에서 알린 길이(한도 검사에만 쓴다 — 곡 길이는 커밋 때 잰 값이다).
    duration_frames: u64,
    stems: Vec<(BackingStemInfo, Option<Arc<[u8]>>)>,
}

#[derive(Default)]
pub(crate) struct Store {
    pending: Option<Pending>,
    track: Option<Arc<BackingTrack>>,
}

fn valid_track_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_TRACK_ID_LEN && id.bytes().all(|b| b.is_ascii_graphic())
}

impl Store {
    #[cfg(test)]
    pub(crate) fn track(&self) -> Option<&Arc<BackingTrack>> {
        self.track.as_ref()
    }

    /// 곡과 진행 중 적재를 모두 버린다.
    pub(crate) fn clear(&mut self) {
        self.pending = None;
        self.track = None;
    }

    /// 적재 시작. 이전 곡과 진행 중 적재는 버린다(한도를 넘어 거부할 때도 — 새 곡을 받기로 한 시점에 옛 곡은 끝났다).
    pub(crate) fn begin(&mut self, track_id: &str, stems: Vec<BackingStemInfo>, duration_frames: u64) -> Result<(), String> {
        self.clear();
        if !valid_track_id(track_id) {
            return Err(Code::BackingInvalid.err("trackId").into());
        }
        if stems.is_empty() || stems.len() > MAX_STEMS {
            return Err(Code::BackingInvalid.err(format!("스템 {}개(1~{MAX_STEMS}개)", stems.len())).into());
        }
        let mut seen = 0u32;
        let mut total = 0u64;
        for s in &stems {
            let slot = stem_slot(&s.name).ok_or_else(|| Code::BackingInvalid.err(format!("모르는 스템 이름 {}", s.name)))?;
            if seen & (1 << slot) != 0 {
                return Err(Code::BackingInvalid.err(format!("스템 이름 중복 {}", s.name)).into());
            }
            seen |= 1 << slot;
            if s.bytes == 0 || s.bytes > MAX_STEM_BYTES {
                return Err(Code::BackingTooLarge.err(format!("{} {}바이트(스템당 {MAX_STEM_BYTES}바이트까지)", s.name, s.bytes)).into());
            }
            total += s.bytes;
        }
        if total > MAX_TOTAL_BYTES {
            return Err(Code::BackingTooLarge.err(format!("합계 {total}바이트({MAX_TOTAL_BYTES}바이트까지)")).into());
        }
        if duration_frames == 0 {
            return Err(Code::BackingInvalid.err("durationFrames").into());
        }
        if duration_frames > MAX_TRACK_FRAMES {
            return Err(Code::BackingTooLong.err(format!("{duration_frames}프레임({MAX_TRACK_FRAMES}프레임까지)")).into());
        }
        self.pending = Some(Pending { track_id: track_id.to_string(), duration_frames, stems: stems.into_iter().map(|s| (s, None)).collect() });
        Ok(())
    }

    /// 스템 하나. `begin`에 없는 이름·크기 불일치·다른 곡이면 거부한다(적재분은 그대로 — 다시 보낼 수 있다).
    pub(crate) fn load_stem(&mut self, track_id: &str, stem: &str, bytes: Vec<u8>) -> Result<(), String> {
        let p = self.pending.as_mut().filter(|p| p.track_id == track_id).ok_or_else(|| Code::BackingStaleTrack.err("진행 중인 적재가 아닙니다"))?;
        let (info, slot) = p.stems.iter_mut().find(|(i, _)| i.name == stem).ok_or_else(|| Code::BackingInvalid.err(format!("begin에 없는 스템 {stem}")))?;
        if bytes.len() as u64 != info.bytes {
            return Err(Code::BackingInvalid.err(format!("{stem} 크기 {}바이트(begin에서 알린 값 {})", bytes.len(), info.bytes)).into());
        }
        *slot = Some(Arc::from(bytes));
        Ok(())
    }

    /// 색인·검증하고 곡으로 올린다. 실패하면 적재분을 버린다.
    pub(crate) fn commit(&mut self, track_id: &str) -> Result<Arc<BackingTrack>, String> {
        let p = match self.pending.take() {
            Some(p) if p.track_id == track_id => p,
            other => {
                self.pending = other;
                return Err(Code::BackingStaleTrack.err("진행 중인 적재가 아닙니다").into());
            }
        };
        let mut stems = Vec::with_capacity(p.stems.len());
        let mut frames = 0u64;
        let mut memory = 0u64;
        for (info, data) in p.stems {
            let data = data.ok_or_else(|| Code::BackingInvalid.err(format!("{} 스템을 받지 못했습니다", info.name)))?;
            // 길이 초과만 `backing-too-long`, 나머지 검사 실패는 `backing-unsupported-format`.
            let stem = OggOpusStem::parse(data, MAX_TRACK_FRAMES).map_err(|e| {
                let code = if matches!(e, OggError::TooLong) { Code::BackingTooLong } else { Code::BackingUnsupportedFormat };
                code.err(format!("{} ({})", info.name, e.code()))
            })?;
            let stem = Arc::new(stem);
            // 디코더를 한 번 만들어 본다: 만들 수 있는지와 버퍼 크기(`memoryBytes`에 든다). 재생용 디코더는 스레드가 따로 만든다.
            let dec = StemDecoder::new(stem.clone()).map_err(|e| Code::BackingUnsupportedFormat.err(format!("{} ({e})", info.name)))?;
            memory += (stem.memory_bytes() + dec.memory_bytes()) as u64;
            frames = frames.max(stem.frames());
            let slot = stem_slot(&info.name).ok_or_else(|| Code::BackingInvalid.err("스템 이름"))?;
            stems.push(Stem { name: info.name, slot, data: stem });
        }
        // 색인이 큰 조작 파일(설계 2.2절)까지 실제 크기로 막는다
        if memory > MAX_TOTAL_BYTES {
            return Err(Code::BackingTooLarge.err(format!("메모리 {memory}바이트({MAX_TOTAL_BYTES}바이트까지)")).into());
        }
        // 알린 길이와 잰 길이가 달라도 거부하지 않는다(잰 값이 기준 — 모든 피어가 같은 바이트에서 잰다). 기록만 남긴다.
        if frames != p.duration_frames {
            log::warn!("음원 길이가 알린 값과 다릅니다: 알린 값 {}프레임, 잰 값 {frames}프레임(잰 값을 씁니다)", p.duration_frames);
        }
        let track = Arc::new(BackingTrack { id: p.track_id, stems, frames, memory_bytes: memory });
        self.track = Some(track.clone());
        Ok(track)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use band_dsp::backing::encoder::OggOpusEncoder;

    /// 시험용 스템: `frames`프레임의 사인(진폭 `amp`, `hz`)을 앱 인코더로 만든 Ogg Opus.
    pub(crate) fn tone_ogg(frames: usize, hz: f32, amp: f32) -> Vec<u8> {
        let mut enc = OggOpusEncoder::new(frames as u64, 0x4241_434B).unwrap();
        let pcm: Vec<f32> = (0..frames).flat_map(|i| [(i as f32 * hz * std::f32::consts::TAU / 48_000.0).sin() * amp; 2]).collect();
        for c in pcm.chunks(9600) {
            enc.push(c).unwrap();
        }
        enc.finish().unwrap()
    }

    fn info(name: &str, bytes: usize) -> BackingStemInfo {
        BackingStemInfo { name: name.into(), bytes: bytes as u64 }
    }

    #[test]
    fn begin_load_commit_roundtrip() {
        let a = tone_ogg(48_000, 440.0, 0.5);
        let b = tone_ogg(24_000, 220.0, 0.5);
        let mut s = Store::default();
        s.begin("t1", vec![info("drums", a.len()), info("bass", b.len())], 48_000).unwrap();
        assert!(s.commit("t1").err().unwrap().contains("받지 못했습니다"), "스템이 빠진 커밋은 거부하고 적재분을 버린다");
        assert!(s.load_stem("t1", "drums", a.clone()).unwrap_err().starts_with("backing-stale-track"));

        s.begin("t1", vec![info("drums", a.len()), info("bass", b.len())], 48_000).unwrap();
        assert!(s.load_stem("t2", "drums", a.clone()).unwrap_err().starts_with("backing-stale-track"));
        assert!(s.load_stem("t1", "vocals", a.clone()).unwrap_err().contains("begin에 없는"));
        assert!(s.load_stem("t1", "drums", b.clone()).unwrap_err().contains("크기"));
        s.load_stem("t1", "drums", a.clone()).unwrap();
        s.load_stem("t1", "bass", b.clone()).unwrap();
        assert!(s.commit("t2").err().unwrap().starts_with("backing-stale-track"));
        let t = s.commit("t1").unwrap();
        let i = t.info();
        assert_eq!((i.track_id.as_str(), i.stems.as_slice(), i.duration_frames), ("t1", &["drums".to_string(), "bass".to_string()][..], 48_000));
        // 메모리 예산(설계 2.2절): 압축본 + 색인 + 스템별 디코더 버퍼(스템당 ≤ 55,080바이트)
        let compressed = (a.len() + b.len()) as u64;
        assert!(i.memory_bytes > compressed + 2 * 46_080, "디코더 PCM 버퍼가 들어 있다: {} / {compressed}", i.memory_bytes);
        assert!(i.memory_bytes <= compressed + 2 * 55_080 + 4096, "{} / {compressed}", i.memory_bytes);
        assert_eq!(t.stems.iter().map(|s| s.slot).collect::<Vec<_>>(), vec![1, 2]);
        assert!(s.track().is_some());
        // 새 적재를 시작하면 옛 곡은 버린다
        s.begin("t3", vec![info("mix", a.len())], 48_000).unwrap();
        assert!(s.track().is_none());
    }

    #[test]
    fn limits_are_enforced() {
        let mut s = Store::default();
        let e = |r: Result<(), String>| r.unwrap_err();
        assert!(e(s.begin("", vec![info("mix", 10)], 1)).starts_with("backing-invalid"));
        assert!(e(s.begin("has space", vec![info("mix", 10)], 1)).starts_with("backing-invalid"));
        assert!(e(s.begin("t", vec![], 1)).starts_with("backing-invalid"));
        let seven: Vec<_> = super::super::types::STEM_NAMES.iter().map(|n| info(n, 10)).collect();
        assert!(e(s.begin("t", seven, 1)).starts_with("backing-invalid"), "스템 7개");
        assert!(e(s.begin("t", vec![info("kazoo", 10)], 1)).contains("모르는 스템"));
        assert!(e(s.begin("t", vec![info("mix", 10), info("mix", 10)], 1)).contains("중복"));
        assert!(e(s.begin("t", vec![info("mix", 0)], 1)).starts_with("backing-too-large"));
        assert!(e(s.begin("t", vec![info("mix", 24 * 1024 * 1024 + 1)], 1)).starts_with("backing-too-large"));
        let five: Vec<_> = ["vocals", "drums", "bass", "piano", "guitar"].iter().map(|n| info(n, 24 * 1024 * 1024)).collect();
        assert!(e(s.begin("t", five, 1)).contains("합계"), "스템당 한도 안이어도 합계 100 MB를 넘으면 거부");
        assert!(e(s.begin("t", vec![info("mix", 10)], 0)).starts_with("backing-invalid"));
        assert!(e(s.begin("t", vec![info("mix", 10)], MAX_TRACK_FRAMES + 1)).starts_with("backing-too-long"));
        s.begin("t", vec![info("mix", 10)], MAX_TRACK_FRAMES).unwrap();
    }

    #[test]
    fn commit_rejects_bad_ogg_and_drops_pending() {
        let mut s = Store::default();
        let junk = vec![7u8; 500];
        s.begin("t", vec![info("mix", junk.len())], 100).unwrap();
        s.load_stem("t", "mix", junk).unwrap();
        let err = s.commit("t").err().unwrap();
        assert!(err.starts_with("backing-unsupported-format: mix (capture)"), "{err}");
        assert!(s.track().is_none());
        assert!(s.commit("t").err().unwrap().starts_with("backing-stale-track"), "실패한 커밋은 적재분을 버린다");
    }
}
