//! 해독기 경계(설계 1.5절 C1b): 변환 파이프라인은 이 트레이트만 본다. 지금 구현은 Symphonia 하나(`sym`)이고, 판매 전 확인에서
//! AAC 특허가 문제되면 m4a만 다른 구현(예: Windows Media Foundation)으로 `open`에서 갈라 끼운다.

use super::aac::ReducedQuality;
use super::downmix::Speaker;

/// 연 파일의 모양. `rate`·`layout`은 해독기가 **내는** 값이다(HE-AAC는 코어 레이트·코어 채널).
#[derive(Debug, Clone)]
pub(crate) struct SourceInfo {
    /// 컨테이너 짧은 이름(`mp3`·`wav`·`flac`·`ogg`·`isomp4` 등).
    pub(crate) container: &'static str,
    /// 코덱 짧은 이름(`mp3`·`aac`·`alac`·`flac`·`vorbis`·`opus`·`pcm_s16le` 등).
    pub(crate) codec: &'static str,
    pub(crate) rate: u32,
    pub(crate) layout: Vec<Speaker>,
    /// 길이(`rate` 프레임). 머리에 없으면 `None`. 거짓일 수 있다 — 거부에만 쓰고 끝은 해독이 정한다.
    pub(crate) frames: Option<u64>,
    /// `frames`가 없을 때 컨테이너의 시간 길이로 어림한 길이(`rate` 프레임, MP4 timescale ≠ 샘플레이트 등). 정확하지 않다 —
    /// 해독 전 10분 30초 거부와 진행률에만 쓴다.
    pub(crate) length_hint: Option<u64>,
    pub(crate) warning: Option<ReducedQuality>,
}

/// 해독한 PCM을 조각으로 내는 쪽.
pub(crate) trait AudioSource: Send {
    fn info(&self) -> &SourceInfo;
    /// 다음 조각(인터리브 f32, `info().layout` 순서). 끝이면 `None`. 깨진 패킷 하나는 건너뛰고, 이어 갈 수 없는 오류만 `Err`.
    fn next_block(&mut self) -> Result<Option<&[f32]>, String>;
    /// 읽은 원본 바이트 비율(0..1, 길이를 모를 때의 진행률).
    fn read_ratio(&self) -> f64;
}

/// 원본 바이트를 연다. 형식을 모르거나 풀 수 없으면 `backing-unsupported-format: …`.
pub(crate) fn open(bytes: Vec<u8>) -> Result<Box<dyn AudioSource>, String> {
    Ok(Box::new(super::sym::SymphoniaSource::open(bytes)?))
}
