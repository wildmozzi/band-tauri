//! 음원 함께 재생(P2-38) 계약 DTO와 한도(`native-engine-design.md` 1.6절·4절). 스레드·락·I/O 없음.

use serde::{Deserialize, Serialize};

/// 스템 이름(계약). 이 밖의 이름은 `begin`이 거부한다. 켜기/끄기·트랙별 음량은 이 순서의 칸에 둔다.
pub(crate) const STEM_NAMES: [&str; 7] = ["vocals", "drums", "bass", "piano", "guitar", "other", "mix"];
/// 스템 이름 수.
pub(crate) const STEM_SLOTS: usize = STEM_NAMES.len();

/// 엔진 쪽 한도(설계 2.2절): 스템 ≤ 6개, 스템당 ≤ 24 MB, 합계 ≤ 100 MB. 길이는 `band_dsp::backing::index::MAX_TRACK_FRAMES`.
pub(crate) const MAX_STEMS: usize = 6;
pub const MAX_STEM_BYTES: u64 = 24 * 1024 * 1024;
pub(crate) const MAX_TOTAL_BYTES: u64 = 100 * 1024 * 1024;

/// 스템 이름 → 칸 번호.
pub(crate) fn stem_slot(name: &str) -> Option<usize> {
    STEM_NAMES.iter().position(|n| *n == name)
}

/// `engine_backing_begin`의 스템 하나: 이름과 파일 바이트 수.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingStemInfo {
    pub name: String,
    pub bytes: u64,
}

/// `engine_set_backing_transport`의 입력. E2a는 `playing`·`pos_frames`만 쓴다("지금부터 재생") — `start_us`·`ref_peer_id`는
/// 받기만 하고 E2b(공통 시간축)에서 쓴다.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingTransport {
    pub playing: bool,
    /// 트랙 프레임(48 kHz).
    pub pos_frames: u64,
    #[serde(default)]
    pub start_us: Option<f64>,
    #[serde(default)]
    pub ref_peer_id: Option<String>,
}

/// 올리기 변환(`engine_backing_encode_push`)의 PCM 조각 하나의 상한(바이트): 10초(48 kHz 2채널 f32 = 3.84 MB).
/// 어댑터가 본문을 복사하기 전에 보고, 조각 하나를 인코딩하는 동안만 변환 락을 쥐므로 취소가 늦지 않는다.
pub const MAX_ENCODE_CHUNK_BYTES: usize = 10 * 48_000 * 2 * 4;

/// 적용한 계획(받은 그대로 — `pos_frames`만 곡 길이로 자른다). E2a는 `start_us`·`ref_peer_id`를 타이밍에 쓰지 않지만
/// 계획의 신원으로 저장·비교하고 그대로 돌려준다(화면이 서버 상태와 비교한다).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingPlan {
    pub playing: bool,
    pub pos_frames: u64,
    pub start_us: Option<f64>,
    pub ref_peer_id: Option<String>,
}

/// `engine_backing_commit`의 결과.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingInfo {
    pub track_id: String,
    pub stems: Vec<String>,
    pub duration_frames: u64,
    /// 압축본 + 색인 + 스템별 디코더 버퍼(설계 2.2절).
    pub memory_bytes: u64,
}

/// 재생 상태.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BackingState {
    /// 적재만 됨(아직 조작 없음).
    Ready,
    Playing,
    Paused,
    /// 곡 끝까지 재생함.
    Ended,
}

/// `EngineStats.backing`(곡이 없으면 null).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingStats {
    pub track_id: String,
    pub state: BackingState,
    /// 지금 재생 중인가(`state == Playing`).
    pub playing: bool,
    /// 적용한 계획 그대로(`BackingPlan`과 같은 값): 재생 중에도 나아가지 않는다. 들리는 위치는 `play_pos_frames`.
    pub pos_frames: u64,
    pub start_us: Option<f64>,
    pub ref_peer_id: Option<String>,
    /// 지금 들리는 트랙 프레임: 재생 중이면 장치에 넘긴 프레임 기준으로 계산한 위치(출력 지연만큼 앞선다), 멈춰 있으면
    /// 멈춘 위치, 곡 끝이면 곡 길이.
    pub play_pos_frames: u64,
    pub duration_frames: u64,
    /// 기준 시계와 맞춰졌는가. E2a는 자기 장치 시계뿐이라 엔진이 돌고 장치 레이트가 지원 범위면 true.
    pub synced: bool,
    /// 서보 오차(ms)·속도 보정(ppm). E2a에는 서보가 없어 null.
    pub sync_error_ms: Option<f32>,
    pub speed_ppm: Option<f32>,
    /// 속도 한도에 닿은 블록 수(E2a는 0).
    pub speed_limited: u64,
    /// 다시 맞춘 횟수(스레드가 재생 위치보다 크게 뒤처져 건너뛴 횟수). 아래 둘과 함께 이 곡을 적재(커밋)한 뒤 누적.
    pub resyncs: u64,
    /// 링이 비어 무음으로 낸 장치 프레임 수.
    pub underrun_frames: u64,
    /// 늦게 도착해 버린 장치 프레임 수.
    pub late_frames: u64,
    pub memory_bytes: u64,
}
