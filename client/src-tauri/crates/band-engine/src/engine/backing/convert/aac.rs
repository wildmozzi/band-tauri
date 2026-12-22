//! AAC `AudioSpecificConfig`(ISO/IEC 14496-3 1.6.2.1) 머리만 읽어 HE-AAC(SBR·PS)를 가리고, 코어(AAC-LC) 설정을 만든다.
//!
//! Symphonia 0.6의 AAC 해독기는 AAC-LC만 푼다: SBR이 **알려진**(ASC에 적힌) 파일은 만들 때 거부하고, 알려지지 않은(implicit,
//! 비트스트림 안의 FIL 요소에만 SBR이 있는) 파일은 SBR을 버리고 코어만 푼다. HE-AAC의 코어는 그 자체로 온전한 AAC-LC
//! (절반 샘플레이트, v2는 모노)이므로, 알려진 HE-AAC는 이 모듈이 만든 **코어 설정**을 해독기에 넘겨 같은 결과(고음이 줄어든
//! 소리)를 얻는다. 크레이트는 고치지 않는다 — 넘기는 설정만 바꾼다. 사용자는 경고를 보고 올릴지 고른다(설계 1.5절 C1b).
//!
//! implicit 신호는 비트스트림을 풀어야 보이므로 머리로는 알 수 없다. 대신 **코어 샘플레이트 ≤ 24 kHz**인 AAC는 같은 경고를
//! 낸다(`LowRate`) — implicit HE-AAC의 코어는 늘 그 범위이고, 진짜 저레이트 AAC-LC도 고음이 12 kHz 아래로 잘린 소리라
//! "고음이 줄어든 소리"가 그대로 맞다.

/// 경고: 원본보다 고음이 줄어든 소리로 변환된다(v2는 모노).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ReducedQuality {
    /// HE-AAC v1(SBR): 코어만 — 고음이 줄어든다.
    HeAac,
    /// HE-AAC v2(SBR + PS): 코어만 — 고음이 줄고 모노.
    HeAacV2,
    /// 코어 샘플레이트 24 kHz 이하(implicit HE-AAC일 수 있음): 고음이 이미 잘려 있다.
    LowRate,
}

impl ReducedQuality {
    /// 계약 값(`BackingConvertProbe.warning`).
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::HeAac => "he-aac",
            Self::HeAacV2 => "he-aac-v2",
            Self::LowRate => "low-rate",
        }
    }
}

/// 이 레이트 이하의 AAC 코어는 `LowRate` 경고.
const LOW_RATE_MAX: u32 = 24_000;

const RATES: [u32; 13] = [96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8_000, 7_350];
const AOT_LC: u32 = 2;
const AOT_SBR: u32 = 5;
const AOT_PS: u32 = 29;
const SYNC_SBR: u32 = 0x2b7;
const SYNC_PS: u32 = 0x548;

/// 읽은 ASC.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Asc {
    /// 코어 객체 형식(2 = LC).
    pub(crate) core_aot: u32,
    /// 코어 샘플레이트(해독기가 내는 레이트).
    pub(crate) core_rate: u32,
    /// channelConfiguration(0 = PCE에 있음).
    pub(crate) channel_config: u32,
    /// GASpecificConfig frameLengthFlag(1 = 960 샘플 프레임).
    pub(crate) frame_length_flag: bool,
    pub(crate) sbr: bool,
    pub(crate) ps: bool,
}

impl Asc {
    /// 알려진 SBR이 있으면 해독기에 넘길 코어 설정이 따로 필요하다.
    pub(crate) fn needs_core_config(&self) -> bool {
        self.sbr
    }

    /// 변환 결과의 품질 경고.
    pub(crate) fn warning(&self) -> Option<ReducedQuality> {
        if self.ps {
            Some(ReducedQuality::HeAacV2)
        } else if self.sbr {
            Some(ReducedQuality::HeAac)
        } else if self.core_rate <= LOW_RATE_MAX {
            Some(ReducedQuality::LowRate)
        } else {
            None
        }
    }

    /// 코어만 적은 AAC-LC ASC(SBR·PS 확장 없음).
    pub(crate) fn lc_core_config(&self) -> Vec<u8> {
        let mut w = BitWriter::default();
        w.put(AOT_LC, 5);
        match RATES.iter().position(|&r| r == self.core_rate) {
            Some(i) => w.put(i as u32, 4),
            None => {
                w.put(15, 4);
                w.put(self.core_rate, 24);
            }
        }
        w.put(self.channel_config, 4);
        w.put(u32::from(self.frame_length_flag), 1);
        w.put(0, 1); // dependsOnCoreCoder
        w.put(0, 1); // extensionFlag
        w.finish()
    }
}

/// ASC를 읽는다. 머리가 잘렸거나 레이트 색인이 예약값이면 `None`.
pub(crate) fn parse(bytes: &[u8]) -> Option<Asc> {
    let mut r = BitReader::new(bytes);
    let mut aot = read_aot(&mut r)?;
    let core_rate = read_rate(&mut r)?;
    let channel_config = r.get(4)?;
    let (mut sbr, mut ps) = (false, false);
    if aot == AOT_SBR || aot == AOT_PS {
        // 계층형 명시 신호: 앞의 레이트가 코어, 다음이 SBR 출력 레이트, 그다음이 코어 객체 형식
        sbr = true;
        ps = aot == AOT_PS;
        read_rate(&mut r)?;
        aot = read_aot(&mut r)?;
    }
    let mut frame_length_flag = false;
    if aot == AOT_LC {
        frame_length_flag = r.get(1)? == 1;
        if r.get(1)? == 1 {
            r.get(14)?; // coreCoderDelay
        }
        r.get(1)?; // extensionFlag(LC는 0)
        // 하위 호환 명시 신호: 끝에 동기어 0x2b7 + SBR 객체 형식 + sbrPresentFlag(+ 0x548 + psPresentFlag)
        if !sbr && r.left() >= 16 && r.get(11)? == SYNC_SBR && read_aot(&mut r)? == AOT_SBR && r.get(1)? == 1 {
            sbr = true;
            read_rate(&mut r)?;
            if r.left() >= 12 && r.get(11)? == SYNC_PS {
                ps = r.get(1)? == 1;
            }
        }
    }
    Some(Asc { core_aot: aot, core_rate, channel_config, frame_length_flag, sbr, ps })
}

fn read_aot(r: &mut BitReader) -> Option<u32> {
    let aot = r.get(5)?;
    if aot == 31 {
        Some(32 + r.get(6)?)
    } else {
        Some(aot)
    }
}

fn read_rate(r: &mut BitReader) -> Option<u32> {
    match r.get(4)? {
        15 => Some(r.get(24)?),
        i => RATES.get(i as usize).copied(),
    }
}

struct BitReader<'a> {
    bytes: &'a [u8],
    bit: usize,
}

impl<'a> BitReader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, bit: 0 }
    }

    fn left(&self) -> usize {
        self.bytes.len() * 8 - self.bit
    }

    fn get(&mut self, n: usize) -> Option<u32> {
        if n > self.left() {
            return None;
        }
        let mut v = 0u32;
        for _ in 0..n {
            let b = (self.bytes[self.bit / 8] >> (7 - self.bit % 8)) & 1;
            v = (v << 1) | u32::from(b);
            self.bit += 1;
        }
        Some(v)
    }
}

#[derive(Default)]
struct BitWriter {
    out: Vec<u8>,
    bit: usize,
}

impl BitWriter {
    fn put(&mut self, v: u32, n: usize) {
        for i in (0..n).rev() {
            if self.bit.is_multiple_of(8) {
                self.out.push(0);
            }
            let b = ((v >> i) & 1) as u8;
            let last = self.out.len() - 1;
            self.out[last] |= b << (7 - self.bit % 8);
            self.bit += 1;
        }
    }

    fn finish(self) -> Vec<u8> {
        self.out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(s: &str) -> Vec<u8> {
        (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
    }

    /// 실제 파일의 ASC(ffmpeg 9.0.1 `aac`, samples.ffmpeg.org의 Nero HE-AAC·aacPlus 적합성 시험 비트스트림 — 파일은 저장소에 넣지 않는다).
    #[test]
    fn detects_he_aac_signalling_in_real_configs() {
        // ffmpeg aac 44.1k 스테레오 LC
        let lc = parse(&hex("1210")).unwrap();
        assert_eq!((lc.core_aot, lc.core_rate, lc.channel_config, lc.sbr, lc.ps), (2, 44_100, 2, false, false));
        assert_eq!(lc.warning(), None);
        // ffmpeg aac 5.1(channelConfiguration 6)
        assert_eq!(parse(&hex("1230")).unwrap().channel_config, 6);
        // Nero HE-AAC: 하위 호환 명시 신호(LC 22.05k 스테레오 + 0x2b7 SBR 44.1k)
        let nero = parse(&hex("139056e5a0")).unwrap();
        assert_eq!((nero.core_rate, nero.channel_config, nero.sbr, nero.ps), (22_050, 2, true, false));
        assert_eq!(nero.warning(), Some(ReducedQuality::HeAac));
        // aacPlus File3: 하위 호환 SBR, PS 동기어 없음 / File4: + 0x548 psPresentFlag = 1
        assert_eq!(parse(&hex("138856e5a0")).unwrap().warning(), Some(ReducedQuality::HeAac));
        let v2 = parse(&hex("138856e5a54880")).unwrap();
        assert_eq!((v2.core_rate, v2.channel_config, v2.sbr, v2.ps), (22_050, 1, true, true));
        assert_eq!(v2.warning(), Some(ReducedQuality::HeAacV2));
        // aacPlus File5: 계층형 명시 신호(AOT 29 = PS, 코어 LC)
        let h = parse(&hex("eb8a0800")).unwrap();
        assert_eq!((h.core_aot, h.sbr, h.ps, h.channel_config), (2, true, true, 1));
        assert_eq!(h.core_rate, 22_050);
        // aacPlus File2: implicit 신호(LC 22.05k 모노만 적힘) — 저레이트 경고
        let implicit = parse(&hex("1388")).unwrap();
        assert!(!implicit.sbr && implicit.core_rate == 22_050);
        assert_eq!(implicit.warning(), Some(ReducedQuality::LowRate));
    }

    #[test]
    fn core_config_is_plain_lc_and_round_trips() {
        for src in ["139056e5a0", "138856e5a54880", "eb8a0800"] {
            let asc = parse(&hex(src)).unwrap();
            assert!(asc.needs_core_config());
            let core = parse(&asc.lc_core_config()).unwrap();
            assert_eq!((core.core_aot, core.core_rate, core.channel_config, core.sbr, core.ps), (2, asc.core_rate, asc.channel_config, false, false), "{src}");
        }
        // 표에 없는 레이트는 24비트 명시
        let odd = Asc { core_aot: 2, core_rate: 20_000, channel_config: 2, frame_length_flag: false, sbr: true, ps: false };
        assert_eq!(parse(&odd.lc_core_config()).unwrap().core_rate, 20_000);
    }

    #[test]
    fn rejects_truncated_or_reserved() {
        assert!(parse(&[]).is_none());
        assert!(parse(&[0x12]).is_none());
        // 레이트 색인 13(예약)
        assert!(parse(&hex("16a0")).is_none());
    }
}
