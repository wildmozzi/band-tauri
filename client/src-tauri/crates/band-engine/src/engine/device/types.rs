//! 장치 값 타입과 순수 함수(계층 1). `wasapi`·워커·측정·보고가 쓴다.

use crate::error::Code;
use serde::Serialize;

use band_dsp::config::{DriverKind, MAX_DEVICE_RATE};

/// 지원하는 장치 레이트 하한. 상한은 `band_dsp::config::MAX_DEVICE_RATE`(192 kHz — 링 크기가 그 값에서 나온다, #309 M1).
const MIN_DEVICE_RATE: u32 = 8_000;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub(crate) id: String,
    pub name: String,
    pub driver: DriverKind,
    pub is_input: bool,
    pub(crate) is_default: bool,
    pub channels: u16,
    pub sample_rates: Vec<u32>,
}

// 구성(백엔드 피처·`test-support`)에 따라 만들지 않는 변형이 있다 — 보고 문자열(`as_str`)의 계약 목록이라 cfg로 가르지 않는다(⑨b-2).
/// 실제로 열린 오디오 백엔드.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)]
pub(crate) enum BackendKind {
    /// 자체 WASAPI 이벤트 구동 독점 모드.
    WasapiExclusive,
    /// 자체 WASAPI `IAudioClient3` 저지연 공유 모드.
    WasapiShared3,
    /// cpal WASAPI(공유 모드, 보통 10ms 주기).
    CpalWasapi,
    /// cpal ASIO.
    CpalAsio,
    /// 테스트용 가짜 장치.
    Fake,
}

impl BackendKind {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            BackendKind::WasapiExclusive => "wasapiExclusive",
            BackendKind::WasapiShared3 => "wasapiShared3",
            BackendKind::CpalWasapi => "cpalWasapi",
            BackendKind::CpalAsio => "cpalAsio",
            BackendKind::Fake => "fake",
        }
    }
}

/// 시험 표면: 변형 이름 → 보고 문자열(`BackendKind::as_str`). 진단 보고서 도구(`band-diag-report`)의 시험이 보고서의 백엔드 분류를
/// 이 문자열로 대조한다(#309 M4 — 열거형을 `pub`으로 올리지 않으려고 문자열만 내보낸다).
#[cfg(any(test, feature = "test-support"))]
pub const BACKEND_KIND_STRINGS: [(&str, &str); 5] = [
    ("WasapiExclusive", BackendKind::WasapiExclusive.as_str()),
    ("WasapiShared3", BackendKind::WasapiShared3.as_str()),
    ("CpalWasapi", BackendKind::CpalWasapi.as_str()),
    ("CpalAsio", BackendKind::CpalAsio.as_str()),
    ("Fake", BackendKind::Fake.as_str()),
];

/// 열린 스트림 정보.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamInfo {
    pub in_rate: u32,
    pub out_rate: u32,
    pub(crate) in_channels: usize,
    pub(crate) out_channels: usize,
    /// 요청한 장치 버퍼 크기(프레임). 실제 크기는 콜백 길이로 측정한다.
    pub(crate) buffer_frames: u32,
    pub(crate) in_backend: BackendKind,
    pub(crate) out_backend: BackendKind,
    /// 장치에 설정된 주기(프레임). 0이면 알 수 없음(콜백 크기로 측정).
    pub in_period_frames: u32,
    pub out_period_frames: u32,
    /// 드라이버가 보고한 입력/출력 지연(프레임, 장치 레이트). 0이면 알 수 없음.
    /// ASIO는 `ASIOGetLatencies`, 자체 WASAPI는 `IAudioClient::GetStreamLatency`. 지연 측정 보고서에 쓴다.
    pub(crate) in_reported_latency_frames: u32,
    pub(crate) out_reported_latency_frames: u32,
    /// 실제로 연 입력/출력 장치의 식별 태그(`device_tag`). 기본 장치(`None`)로 열었어도 그때 고른 장치를 가리키므로
    /// OS 기본 장치가 바뀌면 달라진다. 루프백 보정값의 장치 구성 키(`Engine::device_key`)에 쓴다.
    pub(crate) in_device_tag: u64,
    pub(crate) out_device_tag: u64,
}

/// 장치 이름(또는 엔드포인트 ID)의 안정적인 64비트 태그(FNV-1a). `StreamInfo`를 `Copy`로 두려고 문자열 대신 쓴다.
#[cfg(any(test, feature = "backend-cpal", feature = "test-support", all(windows, feature = "backend-wasapi")))]
pub(crate) fn device_tag(name: &str) -> u64 {
    name.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ b as u64).wrapping_mul(0x0000_0100_0000_01b3))
}

impl StreamInfo {
    /// 열린 장치의 입력·출력 레이트가 지원 범위(8 kHz ~ `MAX_DEVICE_RATE`) 안인지. 엔진 시작이 장치를 연 직후에 부른다
    /// (#309 M1) — 링·리샘플러·워커는 이 범위를 전제로 한다.
    pub(crate) fn check_rates(&self) -> Result<(), String> {
        for (what, r) in [("입력", self.in_rate), ("출력", self.out_rate)] {
            if r > MAX_DEVICE_RATE {
                return Err(Code::DeviceRateUnsupported.err(format!(
                    "{what} 장치 샘플레이트 {r}Hz는 지원하지 않습니다(최대 {}kHz). 장치 설정(Windows 소리 설정의 기본 형식 또는 오디오 인터페이스 제어판)에서 {}kHz 이하로 바꾼 뒤 다시 시작해 주세요",
                    MAX_DEVICE_RATE / 1000,
                    MAX_DEVICE_RATE / 1000
                )).into());
            }
            if r < MIN_DEVICE_RATE {
                return Err(Code::DeviceRateUnsupported.err(format!("지원하지 않는 {what} 장치 레이트: {r}Hz")).into());
            }
        }
        Ok(())
    }

    /// `EngineStats.backend` 문자열: 입·출력이 같으면 하나, 다르면 `입력/출력`.
    pub(crate) fn backend_label(&self) -> String {
        if self.in_backend == self.out_backend {
            self.out_backend.as_str().to_string()
        } else {
            format!("{}/{}", self.in_backend.as_str(), self.out_backend.as_str())
        }
    }
}

pub(crate) const ID_SEP: &str = "::";

pub fn device_id(driver: DriverKind, name: &str) -> String {
    let prefix = match driver {
        DriverKind::Asio => "asio",
        DriverKind::WasapiShared | DriverKind::WasapiExclusive => "wasapi",
    };
    format!("{prefix}{ID_SEP}{name}")
}

/// id에서 장치 이름 부분. 접두사가 없으면 전체를 이름으로 본다.
#[cfg(any(test, feature = "backend-cpal", all(windows, feature = "backend-wasapi")))]
pub(crate) fn device_name_from_id(id: &str) -> &str {
    id.split_once(ID_SEP).map(|(_, n)| n).unwrap_or(id)
}

/// 선호 레이트 선택: 48k 지원 시 48k, 아니면 기본 레이트.
#[cfg(any(test, feature = "backend-cpal"))]
pub(crate) fn choose_rate(supported: &[(u32, u32)], default_rate: u32) -> u32 {
    if supported.iter().any(|&(lo, hi)| lo <= band_dsp::config::INTERNAL_RATE && band_dsp::config::INTERNAL_RATE <= hi) {
        band_dsp::config::INTERNAL_RATE
    } else {
        default_rate
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids() {
        let id = device_id(DriverKind::Asio, "Focusrite USB ASIO");
        assert_eq!(id, "asio::Focusrite USB ASIO");
        assert_eq!(device_name_from_id(&id), "Focusrite USB ASIO");
        assert_eq!(device_name_from_id("Speakers"), "Speakers");
        assert_eq!(device_id(DriverKind::WasapiExclusive, "X"), "wasapi::X");
    }

    /// 장치 레이트 범위(#309 M1): 8 kHz ~ 192 kHz. 입력·출력 어느 쪽이든 밖이면 거절하고, 상한 초과는 고치는 방법을 알려 준다.
    #[test]
    fn device_rates_outside_range_are_rejected() {
        let info = |in_rate, out_rate| StreamInfo {
            in_rate,
            out_rate,
            in_channels: 2,
            out_channels: 2,
            buffer_frames: 128,
            in_backend: BackendKind::Fake,
            out_backend: BackendKind::Fake,
            in_period_frames: 0,
            out_period_frames: 0,
            in_reported_latency_frames: 0,
            out_reported_latency_frames: 0,
            in_device_tag: 0,
            out_device_tag: 0,
        };
        for ok in [8_000, 44_100, 48_000, 192_000] {
            assert_eq!(info(ok, ok).check_rates(), Ok(()), "{ok}");
        }
        let high = info(48_000, 384_000).check_rates().unwrap_err();
        assert!(high.contains("출력 장치 샘플레이트 384000Hz") && high.contains("192kHz 이하로"), "{high}");
        let high_in = info(192_001, 48_000).check_rates().unwrap_err();
        assert!(high_in.contains("입력 장치 샘플레이트 192001Hz"), "{high_in}");
        let low_in = info(7_999, 48_000).check_rates().unwrap_err();
        assert!(low_in.contains("입력") && low_in.contains("7999Hz"), "{low_in}");
        let low_out = info(48_000, 0).check_rates().unwrap_err();
        assert!(low_out.contains("출력") && low_out.contains("0Hz"), "{low_out}");
        for e in [&high, &high_in, &low_in, &low_out] {
            assert_eq!(Code::of(e), Some(Code::DeviceRateUnsupported), "{e}");
        }
    }

    #[test]
    fn rate_choice() {
        assert_eq!(choose_rate(&[(44_100, 96_000)], 44_100), 48_000);
        assert_eq!(choose_rate(&[(44_100, 44_100)], 44_100), 44_100);
        assert_eq!(choose_rate(&[], 96_000), 96_000);
    }
}
