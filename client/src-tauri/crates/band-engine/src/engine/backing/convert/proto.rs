//! 변환 작업자(자식 프로세스 또는 시험용 스레드) ↔ 엔진 사이의 바이트 약속. 둘 다 이 파일만 본다.
//!
//! - 엔진 → 작업자(표준 입력): `u64` LE 원본 크기, 원본 바이트 그대로, 그다음 시작 바이트 `START` 하나(닫으면 시작하지 않고 끝).
//! - 작업자 → 엔진(표준 출력): 틀 `[종류 u8][길이 u32 LE][내용]`의 연속. `PROBE`(JSON `BackingConvertProbe`) 또는 `FAIL`이
//!   먼저 하나, 시작했으면 `PROGRESS`(진행률 f64 LE + 프레임 u64 LE) 여럿, 끝에 `DONE`(Ogg Opus 바이트) 또는 `FAIL`(에러 문장).
//!   마지막 틀 없이 출력이 닫히면 작업자가 죽은 것이다(panic·abort·종료) — 엔진이 그 변환만 실패로 돌린다.

use std::io::{self, Read, Write};

pub(crate) const START: u8 = b'S';
pub(crate) const PROBE: u8 = b'P';
pub(crate) const PROGRESS: u8 = b'G';
pub(crate) const DONE: u8 = b'D';
pub(crate) const FAIL: u8 = b'E';

/// 틀 하나의 내용 상한: 결과 Ogg(10분 30초 ≈ 13 MB)보다 넉넉하게. 깨진 출력이 큰 할당을 시키지 못하게 한다.
const MAX_FRAME_BYTES: u32 = 64 * 1024 * 1024;

pub(crate) fn write_frame(w: &mut impl Write, kind: u8, body: &[u8]) -> io::Result<()> {
    let len = u32::try_from(body.len()).map_err(|_| io::Error::other("틀이 너무 큽니다"))?;
    w.write_all(&[kind])?;
    w.write_all(&len.to_le_bytes())?;
    w.write_all(body)?;
    w.flush()
}

/// 다음 틀. 출력이 틀 사이에서 닫혔으면 `None`.
pub(crate) fn read_frame(r: &mut impl Read) -> io::Result<Option<(u8, Vec<u8>)>> {
    let mut head = [0u8; 5];
    match r.read_exact(&mut head[..1]) {
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        other => other?,
    }
    r.read_exact(&mut head[1..])?;
    let len = u32::from_le_bytes([head[1], head[2], head[3], head[4]]);
    if len > MAX_FRAME_BYTES {
        return Err(io::Error::other(format!("틀 길이 {len}바이트")));
    }
    let mut body = vec![0u8; len as usize];
    r.read_exact(&mut body)?;
    Ok(Some((head[0], body)))
}

pub(crate) fn progress_body(progress: f64, frames: u64) -> [u8; 16] {
    let mut b = [0u8; 16];
    b[..8].copy_from_slice(&progress.to_le_bytes());
    b[8..].copy_from_slice(&frames.to_le_bytes());
    b
}

pub(crate) fn parse_progress(body: &[u8]) -> Option<(f64, u64)> {
    let b: &[u8; 16] = body.try_into().ok()?;
    let p = f64::from_le_bytes(b[..8].try_into().ok()?);
    let f = u64::from_le_bytes(b[8..].try_into().ok()?);
    Some((if p.is_finite() { p.clamp(0.0, 1.0) } else { 0.0 }, f))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_round_trip_and_eof_between_frames_is_none() {
        let mut buf = Vec::new();
        write_frame(&mut buf, PROBE, b"{}").unwrap();
        write_frame(&mut buf, PROGRESS, &progress_body(0.5, 48_000)).unwrap();
        let mut r = &buf[..];
        assert_eq!(read_frame(&mut r).unwrap(), Some((PROBE, b"{}".to_vec())));
        let (k, body) = read_frame(&mut r).unwrap().unwrap();
        assert_eq!((k, parse_progress(&body)), (PROGRESS, Some((0.5, 48_000))));
        assert_eq!(read_frame(&mut r).unwrap(), None);
        // 틀 중간에서 끊김·터무니없는 길이는 에러
        assert!(read_frame(&mut &buf[..3]).is_err());
        assert!(read_frame(&mut &[DONE, 0xff, 0xff, 0xff, 0xff][..]).is_err());
    }
}
