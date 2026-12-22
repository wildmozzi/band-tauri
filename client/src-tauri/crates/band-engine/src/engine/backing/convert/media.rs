//! 메모리의 원본 바이트를 Symphonia `MediaSource`로(받은 버퍼를 그대로 가진다 — 사본 없음). 읽은 위치를 원자값으로 내어 진행률에 쓴다.

use std::io::{self, Read, Seek, SeekFrom};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use symphonia::core::io::MediaSource;

pub(crate) struct BytesSource {
    data: Vec<u8>,
    pos: u64,
    /// 지금까지 읽은 가장 먼 위치(진행률).
    furthest: Arc<AtomicU64>,
}

impl BytesSource {
    pub(crate) fn new(data: Vec<u8>) -> (Self, Arc<AtomicU64>) {
        let furthest = Arc::new(AtomicU64::new(0));
        (Self { data, pos: 0, furthest: furthest.clone() }, furthest)
    }
}

impl Read for BytesSource {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let start = (self.pos as usize).min(self.data.len());
        let n = buf.len().min(self.data.len() - start);
        buf[..n].copy_from_slice(&self.data[start..start + n]);
        self.pos += n as u64;
        self.furthest.fetch_max(self.pos, Ordering::Relaxed);
        Ok(n)
    }
}

impl Seek for BytesSource {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let len = self.data.len() as i128;
        let at = match to {
            SeekFrom::Start(n) => n as i128,
            SeekFrom::End(d) => len + d as i128,
            SeekFrom::Current(d) => self.pos as i128 + d as i128,
        };
        if at < 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "음수 위치"));
        }
        self.pos = at as u64;
        Ok(self.pos)
    }
}

impl MediaSource for BytesSource {
    fn is_seekable(&self) -> bool {
        true
    }

    fn byte_len(&self) -> Option<u64> {
        Some(self.data.len() as u64)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_seeks_and_tracks_furthest() {
        let (mut s, far) = BytesSource::new(b"abcdef".to_vec());
        let mut b = [0u8; 4];
        assert_eq!(s.read(&mut b).unwrap(), 4);
        assert_eq!(&b, b"abcd");
        s.seek(SeekFrom::End(-1)).unwrap();
        assert_eq!(s.read(&mut b).unwrap(), 1);
        assert_eq!(far.load(Ordering::Relaxed), 6);
        s.seek(SeekFrom::Start(100)).unwrap();
        assert_eq!(s.read(&mut b).unwrap(), 0, "끝 너머는 0바이트");
        assert!(s.seek(SeekFrom::Current(-1000)).is_err());
    }
}
