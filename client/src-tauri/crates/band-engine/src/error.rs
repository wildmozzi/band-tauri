//! 엔진 커맨드 오류의 모양: **코드 + 설명**(설계 문서 4절 "오류 코드", #309 H1).
//!
//! - 코드([`Code`])는 화면·시험이 오류 종류를 가르는 고정 이름이다(소문자 kebab-case). 설명은 사람이 읽는 한국어 문장이고
//!   언제든 다듬어도 된다 — **시험과 프론트는 코드만 비교한다.**
//! - IPC(Tauri 커맨드의 `Err`)로는 `"코드: 설명"` 문자열 하나로 나간다([`EngineError`]의 `Display`). 프론트는
//!   `client/src/native/engineErrors.ts`가 이 꼴을 읽는다.
//! - 엔진 안의 함수는 지금 `Result<_, String>`이다. 코드가 있는 오류는 `Code::X.err("설명")`으로 만들고 `?`나 `.into()`로
//!   그 `String`에 싣는다(문자열은 IPC 꼴 그대로). 코드 없는 옛 오류(한국어 문장만)는 파일을 건드릴 때 차례로 옮긴다.
//!
//! 코드를 더할 때: 아래 `codes!` 목록에 한 줄 + 설계 문서 4절 표 + 프론트 목록(`engineErrors.ts`의 `ENGINE_ERROR_CODES`,
//! 음원 코드는 `backingMessages.ts`의 문구).
//! 첫 낱말이 새로운 코드(`engine`·`measure`·`device`·`backing` 밖)면 `engineApi.ts`의 `CODE_HEAD`에도 그 낱말을 더한다(프론트 시험이 본다). 앱 크레이트 `contract_tests.rs`와 프론트 시험이 셋을 대조한다.
//! `"코드: …"` 문자열을 손으로 쓰지 않는다(제품 코드에서 코드 글자는 이 파일에만 — 같은 시험이 본다).

use std::fmt;

macro_rules! codes {
    ($($(#[$doc:meta])* $name:ident => $text:literal,)+) => {
        /// 오류 코드. 글자(`as_str`)가 IPC 계약이고, 한번 내보낸 코드는 뜻을 바꾸지 않는다.
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        pub enum Code {
            $($(#[$doc])* $name,)+
        }

        impl Code {
            /// 모든 코드(문서·프론트 대조용).
            pub const ALL: &'static [Code] = &[$(Code::$name,)+];

            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Code::$name => $text,)+
                }
            }
        }
    };
}

// 아래 줄 모양(이름, 화살표, 따옴표 친 코드, 쉼표)을 바꾸지 말 것: 프론트 시험(`engineErrors.test.ts`·`backingMessages.test.ts`)이 이 줄을 정규식으로 읽는다.
codes! {
    // --- 엔진 수명 ---
    /// 엔진이 꺼져 있다(시작 전이거나 정지 뒤).
    EngineNotRunning => "engine-not-running",
    /// 엔진이 시작하는 중이라 아직 커맨드를 받을 수 없다(잠깐 뒤 다시).
    EngineStarting => "engine-starting",
    /// 시작이 끝나기 전에 정지·새 시작이 들어와 이 시작을 버렸다(실패가 아니다).
    EngineStartCancelled => "engine-start-cancelled",
    /// 엔진 스레드(오디오·워커·수신·제어·녹음·믹스 탭)를 만들지 못했다(OS 자원 부족).
    EngineThreadFailed => "engine-thread-failed",
    /// 네트워크 없이(측정 전용) 시작한 엔진이라 피어·릴레이 요청을 받을 수 없다.
    EngineNoNetwork => "engine-no-network",
    // --- 네트워크·피어·릴레이 (#309 H1 2단계 — 첫 낱말은 웹 첫 묶음의 글 처리 때문에 `engine`) ---
    /// UDP 소켓을 열지 못했다(포트 사용 중·권한).
    EngineBindFailed => "engine-bind-failed",
    /// 이 엔진이 모르는 피어 id.
    EnginePeerUnknown => "engine-peer-unknown",
    /// 피어 수 상한(본인 포함 6명)을 넘는다.
    EnginePeerLimit => "engine-peer-limit",
    /// 피어 id·descriptor(공개키·후보 주소)를 쓸 수 없다. 설명 = 검증 사유.
    EnginePeerInvalid => "engine-peer-invalid",
    /// 릴레이 주소·토큰·Bind 키를 쓸 수 없다. 설명 = 검증 사유.
    EngineRelayInvalid => "engine-relay-invalid",
    // --- 녹음·메트로놈 ---
    /// 이미 녹음 중이거나 이전 녹음이 아직 정리되지 않았다(잠깐 뒤 다시).
    EngineRecordBusy => "engine-record-busy",
    /// 녹음 중이 아니다.
    EngineRecordNotRunning => "engine-record-not-running",
    /// 녹음 폴더를 만들지 못했다. 설명 = OS 사유.
    EngineRecordFolderFailed => "engine-record-folder-failed",
    /// 메트로놈 설정(BPM·박자·마디·startUs·보정값)이 범위 밖이다.
    EngineMetronomeInvalid => "engine-metronome-invalid",
    /// 다른 측정(루프백·에코)이 진행 중이다.
    MeasureBusy => "measure-busy",
    /// 측정을 취소했다(`engine_cancel_measure`). 실패가 아니다.
    MeasureCancelled => "measure-cancelled",
    /// 합주 중이라 루프백 측정을 할 수 없다(테스트 모드에서만).
    MeasureInSession => "measure-in-session",
    // --- 장치 ---
    /// 오디오 장치를 열지 못했다(없는 장치, 다른 앱이 독점, 드라이버 오류, 응답 없음). 설명은 백엔드가 준 사유.
    DeviceOpenFailed => "device-open-failed",
    /// 장치는 열렸지만 샘플레이트가 지원 범위(8 kHz ~ 192 kHz) 밖이다.
    DeviceRateUnsupported => "device-rate-unsupported",
    // --- 음원 함께 재생(P2-38) ---
    BackingInvalid => "backing-invalid",
    BackingTooLarge => "backing-too-large",
    BackingTooLong => "backing-too-long",
    BackingFileTooLarge => "backing-file-too-large",
    BackingUnsupportedFormat => "backing-unsupported-format",
    BackingUnsupportedChannels => "backing-unsupported-channels",
    BackingUnsupportedDevice => "backing-unsupported-device",
    BackingStaleTrack => "backing-stale-track",
    BackingStaleConvert => "backing-stale-convert",
    BackingUnsynced => "backing-unsynced",
    BackingRawRequired => "backing-raw-required",
    BackingCancelled => "backing-cancelled",
    BackingConvertBusy => "backing-convert-busy",
    BackingConvertCrashed => "backing-convert-crashed",
}

impl Code {
    /// 이 코드의 오류. `Result<_, String>`인 곳에서는 `?`나 `.into()`로 IPC 문자열이 된다.
    pub fn err(self, message: impl Into<String>) -> EngineError {
        EngineError { code: self, message: message.into() }
    }

    /// IPC 문자열(`"코드: 설명"`)의 코드. 코드가 없거나(옛 오류) 모르는 코드면 `None`. 시험이 오류 종류를 볼 때 쓴다.
    pub fn of(text: &str) -> Option<Code> {
        let (head, _) = text.split_once(": ")?;
        Code::ALL.iter().copied().find(|c| c.as_str() == head)
    }
}

impl fmt::Display for Code {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// 코드가 붙은 오류. `Display`가 IPC 꼴(`"코드: 설명"`)이다.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EngineError {
    pub code: Code,
    pub message: String,
}

impl fmt::Display for EngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code.as_str(), self.message)
    }
}

impl std::error::Error for EngineError {}

impl From<EngineError> for String {
    fn from(e: EngineError) -> String {
        e.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wire_format_is_code_colon_message() {
        let wire: String = Code::EngineNotRunning.err("엔진이 실행 중이 아닙니다").into();
        assert_eq!(wire, "engine-not-running: 엔진이 실행 중이 아닙니다");
        assert_eq!(Code::of(&wire), Some(Code::EngineNotRunning));
        // `?`로도 실린다
        let through = || -> Result<(), String> { Err(Code::MeasureBusy.err("m"))? };
        assert_eq!(Code::of(&through().unwrap_err()), Some(Code::MeasureBusy));
    }

    #[test]
    fn uncoded_or_unknown_text_has_no_code() {
        assert_eq!(Code::of("알 수 없는 피어"), None);
        assert_eq!(Code::of("jitterProfile은 0..1 범위여야 합니다: 2"), None);
        assert_eq!(Code::of("engine-not-running"), None, "설명 없는 글은 IPC 꼴이 아니다");
        assert_eq!(Code::of("backing-new-code: x"), None);
    }

    #[test]
    fn codes_are_unique_kebab_case() {
        let mut seen = std::collections::HashSet::new();
        for c in Code::ALL {
            let s = c.as_str();
            assert!(seen.insert(s), "코드 중복: {s}");
            assert!(s.contains('-') && s.split('-').all(|w| !w.is_empty() && w.bytes().all(|b| b.is_ascii_lowercase())), "kebab-case가 아니다: {s}");
            assert_eq!(Code::of(&c.err("x").to_string()), Some(*c));
        }
    }
}
