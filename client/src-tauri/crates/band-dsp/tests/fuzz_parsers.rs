//! 입력 파서 퍼징(P2 발굴 — 네트워크 파서). Windows에서 cargo-fuzz(libFuzzer)를 쓰기 어려워 시드 고정 무작위 바이트로 대신한다.
//!
//! 기본 `cargo test`는 짧게(수 초) 돈다. 긴 판: `BAND_FUZZ_LONG=1 cargo test -p band-dsp --release --test fuzz_parsers -- --ignored`.
//! 반복 수는 `BAND_FUZZ_ITERS`로 바꿀 수 있다(짧은 판·긴 판 모두에 곱해지는 배수가 아니라 그 값 자체).
//!
//! 대상: 엔진 패킷 헤더(`packet::Header::parse`)와, 인증을 통과한 **악의적 피어**가 보낼 수 있는 임의 헤더 필드·페이로드를
//! 받는 지터 버퍼(`insert` → `pop`/`end_burst`, Opus·PCM 디코드·FEC·PLC 포함). 판정: panic 없음, 출력 유한, 끝남.
//!
//! 합주실 음원(P2-38)의 Ogg Opus 파서·디코더(`backing::index`·`backing::decoder` — 다른 연주자가 만든 바이트를 받는다):
//! `fuzz_ogg_parser_and_decoder`(짧은 판)·`fuzz_ogg_parser_and_decoder_long`(같은 `BAND_FUZZ_LONG`·`BAND_FUZZ_ITERS`).
//! E2a가 모듈을 공개하면서 `src/backing/tests.rs`에서 옮겼다. 엔진이 쓰는 공개 API(`OggOpusStem::parse`·`StemDecoder`)만 부르고,
//! Ogg 쪽 쓰기·CRC·TOC 길이 규칙은 이 파일에 따로 둔다(구현과 독립된 생성기). 비공개 색인 내용 검사는 `src/backing/tests.rs`의
//! `random_valid_streams_parse_and_index_agrees`에 남았다.

use band_dsp::backing::decoder::StemDecoder;
use band_dsp::backing::index::{OggOpusStem, MAX_TRACK_FRAMES};
use band_dsp::codec::Encoder;
use band_dsp::config::{CodecKind, HEADER_BYTES, MAX_PAYLOAD_BYTES, TAG_BYTES};
use band_dsp::jitter::{JitterBuffer, JitterSettings};
use band_dsp::packet::{Header, PacketType, FLAG_OPUS, FLAG_STEREO, MAGIC, VERSION};
use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};

/// 긴 판은 `BAND_FUZZ_LONG=1`일 때만 돈다. CI realtime 잡(`--run-ignored only`, debug·직렬)이 `#[ignore]`를 모두 돌리므로
/// 가드가 없으면 수십 분이 더해진다(#190 리뷰 H1). 가드에 걸리면 아무것도 하지 않고 통과한다.
fn long_enabled(name: &str) -> bool {
    let on = std::env::var_os("BAND_FUZZ_LONG").is_some_and(|v| v == "1");
    if !on {
        eprintln!("{name}: BAND_FUZZ_LONG=1이 아니라 건너뜀");
    }
    on
}

fn iters(default: usize) -> usize {
    std::env::var("BAND_FUZZ_ITERS").ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

/// 무작위 바이트. 절반은 앞 4바이트를 그럴듯한 엔진 헤더로 만들어 파서 깊이 들어가게 한다.
fn packet_like(rng: &mut StdRng) -> Vec<u8> {
    let len = match rng.gen_range(0..4) {
        0 => rng.gen_range(0..HEADER_BYTES + TAG_BYTES + 2),
        _ => rng.gen_range(0..1400),
    };
    let mut b: Vec<u8> = (0..len).map(|_| rng.gen()).collect();
    if rng.gen_bool(0.5) && b.len() >= 4 {
        b[0..2].copy_from_slice(&MAGIC);
        b[2] = if rng.gen_bool(0.9) { VERSION } else { rng.gen() };
        b[3] = rng.gen_range(0..12);
    }
    b
}

fn header_parse_fuzz(seed: u64, n: usize) {
    let mut rng = StdRng::seed_from_u64(seed);
    let mut accepted = 0usize;
    for _ in 0..n {
        let b = packet_like(&mut rng);
        if let Some(h) = Header::parse(&b) {
            accepted += 1;
            // 수락 조건 = 길이·magic·version·type 전부 맞음
            assert!(b.len() >= HEADER_BYTES + TAG_BYTES, "짧은 패킷 수락: {b:02x?}");
            assert_eq!(&b[0..3], &[MAGIC[0], MAGIC[1], VERSION]);
            assert!((1..=6).contains(&b[3]), "모르는 type 수락: {}", b[3]);
            // 왕복: 다시 쓰면 원래 헤더 바이트와 같다(필드 손실·혼동 없음)
            let mut hb = [0u8; HEADER_BYTES];
            h.write(&mut hb);
            assert_eq!(&hb[..], &b[..HEADER_BYTES]);
        } else if b.len() >= HEADER_BYTES + TAG_BYTES && b[0..3] == [MAGIC[0], MAGIC[1], VERSION] {
            assert!(!(1..=6).contains(&b[3]), "올바른 헤더 거부: {:02x?}", &b[..HEADER_BYTES]);
        }
    }
    assert!(accepted > 0, "생성기가 파서 안쪽까지 못 들어감");
}

#[test]
fn header_parse_random_bytes() {
    header_parse_fuzz(0xB4ED_0001, iters(50_000));
}

#[test]
#[ignore = "긴 퍼징: BAND_FUZZ_LONG=1 cargo test -p band-dsp --release --test fuzz_parsers -- --ignored"]
fn header_parse_random_bytes_long() {
    if !long_enabled("header_parse_random_bytes_long") {
        return;
    }
    header_parse_fuzz(0xB4ED_1001, iters(5_000_000));
}

/// 인증을 통과한(키를 가진) 피어가 보낼 수 있는 아무 Audio 패킷: 헤더 필드는 전부 공격자 마음대로다.
struct Hostile {
    rng: StdRng,
    seq: u32,
    ts: u32,
    enc: [Encoder; 2],
}

impl Hostile {
    fn new(seed: u64) -> Self {
        let rng = StdRng::seed_from_u64(seed);
        let enc = [Encoder::new(CodecKind::Opus, 1, 64_000).unwrap(), Encoder::new(CodecKind::Opus, 2, 96_000).unwrap()];
        Self { rng, seq: 0xFFFF_FF00, ts: 0, enc }
    }

    fn next(&mut self) -> (Header, Vec<u8>) {
        let r = &mut self.rng;
        // seq: 대부분 순서대로, 가끔 역행·중복·먼 미래·랩어라운드
        self.seq = match r.gen_range(0..20) {
            0 => r.gen(),
            1 => self.seq.wrapping_sub(r.gen_range(0..40)),
            2 => self.seq.wrapping_add(r.gen_range(0..2000)),
            3 => self.seq,
            _ => self.seq.wrapping_add(1),
        };
        self.ts = if r.gen_range(0..10) == 0 { r.gen() } else { self.ts.wrapping_add(240) };
        let frame_code: u8 = if r.gen_range(0..8) == 0 { r.gen() } else { [1u8, 2, 4][r.gen_range(0..3)] };
        let flags: u8 = if r.gen_range(0..8) == 0 { r.gen() } else { r.gen_range(0..4) };
        let payload: Vec<u8> = match r.gen_range(0..6) {
            // 제대로 된 Opus 패킷(프레임 크기는 헤더와 다를 수 있다)
            0 | 1 => {
                let fs = [120usize, 240, 480, 960][r.gen_range(0..4)];
                let ch = if r.gen_bool(0.5) { 2 } else { 1 };
                let pcm: Vec<f32> = (0..fs * ch).map(|_| r.gen_range(-1.0..1.0)).collect();
                let mut out = [0u8; 1500];
                let n = self.enc[ch - 1].encode(&pcm, &mut out).unwrap();
                let mut p = out[..n].to_vec();
                if r.gen_bool(0.3) && !p.is_empty() {
                    let i = r.gen_range(0..p.len());
                    p[i] ^= 1 << r.gen_range(0..8); // 비트 하나 뒤집기
                }
                if r.gen_bool(0.2) {
                    p.truncate(r.gen_range(0..=p.len()));
                }
                p
            }
            // 아무 바이트(길이 0..최대+α: 상한 넘는 것도 넣어 본다)
            2 | 3 => (0..r.gen_range(0..MAX_PAYLOAD_BYTES + 40)).map(|_| r.gen()).collect(),
            // 홀수 길이 PCM, 빈 페이로드
            4 => (0..r.gen_range(0..8) * 2 + 1).map(|_| r.gen()).collect(),
            _ => Vec::new(),
        };
        (Header { ptype: PacketType::Audio, ssrc: 1, seq: self.seq, timestamp: self.ts, flags, frame_code }, payload)
    }
}

fn jitter_hostile_fuzz(seed: u64, packets: usize) {
    let mut src = Hostile::new(seed);
    let mut jb = JitterBuffer::new(JitterSettings { min_ms: 0.0, max_ms: 80.0, profile: 0.5 });
    jb.set_consumer_lead(72.0);
    let mut out = vec![0f32; 2 * 2048];
    let mut now: u64 = 0;
    for i in 0..packets {
        let burst = src.rng.gen_range(0..4);
        for _ in 0..burst {
            let (h, p) = src.next();
            jb.insert(&h, &p, now);
        }
        // 소비: 장치 콜백 크기 1..1024 프레임, 가끔 0
        let frames = [0usize, 1, 64, 120, 128, 240, 256, 441, 480, 512, 1024][src.rng.gen_range(0..11)];
        jb.pop(&mut out[..frames * 2]);
        for (k, s) in out[..frames * 2].iter().enumerate() {
            // 크기는 보지 않는다: 깨진(그러나 인증된) Opus는 ±1을 넘게 디코드될 수 있고(관찰 최대 ≈ 11), 믹서 `soft_clip`이
            // 출력 전에 1.0 안으로 누른다. NaN·inf는 soft_clip을 지나 장치까지 가므로 막아야 한다.
            assert!(s.is_finite(), "seed {seed:#x} 반복 {i}: 출력[{k}] = {s}");
        }
        let _ = jb.real_frames();
        now += src.rng.gen_range(0..6_000);
        if src.rng.gen_range(0..50) == 0 {
            now += src.rng.gen_range(0..2_000_000); // 긴 정지(절전·디버거)
        }
        jb.end_burst(now, now, src.rng.gen_range(0.0..500.0));
        let st = jb.stats();
        assert!(st.buffer_ms.is_finite(), "seed {seed:#x} 반복 {i}: buffer_ms {}", st.buffer_ms);
        if src.rng.gen_range(0..5000) == 0 {
            jb.restart();
        }
    }
}

#[test]
fn jitter_survives_hostile_peer() {
    for s in 0..4u64 {
        jitter_hostile_fuzz(0x717E_0000 + s, iters(5_000));
    }
}

#[test]
#[ignore = "긴 퍼징: BAND_FUZZ_LONG=1 cargo test -p band-dsp --release --test fuzz_parsers -- --ignored"]
fn jitter_survives_hostile_peer_long() {
    if !long_enabled("jitter_survives_hostile_peer_long") {
        return;
    }
    for s in 0..16u64 {
        jitter_hostile_fuzz(0x717E_1000 + s, iters(200_000));
    }
}

/// 상한(`MAX_PAYLOAD_BYTES`)을 넘는 페이로드는 슬롯 복사 전에 버린다(경계값 회귀): 통계·상태가 새 버퍼와 같고, 상한 그대로는 받는다.
#[test]
fn jitter_rejects_oversized_payload() {
    let settings = JitterSettings { min_ms: 0.0, max_ms: 80.0, profile: 0.5 };
    // 같은 pop·end_burst를 받되 insert는 받지 않는 기준 버퍼(목표 계산은 소비 패턴으로도 바뀐다)
    let mut reference = JitterBuffer::new(settings);
    let mut jb = JitterBuffer::new(settings);
    let mut out = [0f32; 960];
    for (i, len) in [MAX_PAYLOAD_BYTES + 1, 4096].into_iter().enumerate() {
        for k in 0..40u32 {
            let h = Header { ptype: PacketType::Audio, ssrc: 1, seq: 5 + k, timestamp: k * 240, flags: FLAG_OPUS | FLAG_STEREO, frame_code: 2 };
            jb.insert(&h, &vec![0x7f; len], u64::from(k) * 5000);
            for b in [&mut jb, &mut reference] {
                b.pop(&mut out);
                b.end_burst(u64::from(k) * 5000, u64::from(k) * 5000, 0.0);
            }
        }
        assert!(!jb.is_playing(), "{i}: 상한 초과 패킷으로 재생 시작");
        assert_eq!(jb.stats(), reference.stats(), "{i}: 상한 초과 패킷이 통계에 들어감");
    }
    let h = Header { ptype: PacketType::Audio, ssrc: 1, seq: 100, timestamp: 0, flags: 0, frame_code: 2 };
    jb.insert(&h, &vec![0x7f; MAX_PAYLOAD_BYTES], 300_000);
    for b in [&mut jb, &mut reference] {
        b.end_burst(300_000, 300_000, 0.0);
    }
    assert_ne!(jb.stats(), reference.stats(), "상한 그대로의 패킷은 받는다(시험이 거름을 지나는지 확인)");
}

// ───────────────────────── 합주실 음원: Ogg Opus 파서·디코더 ─────────────────────────

const OGG_SERIAL: u32 = 0x444E_4142;
const FLAG_CONTINUED: u8 = 0x01;
const FLAG_BOS: u8 = 0x02;
const FLAG_EOS: u8 = 0x04;
const GRANULE_NONE: u64 = u64::MAX;
/// `OpusHead` 출력 이득 한도(±12 dB, Q7.8).
const MAX_GAIN_Q8: i16 = 12 * 256;
/// 디코더 버퍼 상한(설계 2.2절): 120 ms 스테레오 f32 + 가장 긴 패킷(9,000바이트).
const DECODER_BUFFER_BYTES_MAX: usize = 5760 * 2 * 4 + 9000;

/// Ogg 페이지 CRC(다항식 0x04c11db7, 초기값 0, 반사 없음). CRC 필드(22..26)는 0으로 보고 센다.
fn ogg_crc(page: &[u8]) -> u32 {
    let mut crc = 0u32;
    for (i, &b) in page.iter().enumerate() {
        let b = if (22..26).contains(&i) { 0 } else { b };
        crc ^= u32::from(b) << 24;
        for _ in 0..8 {
            crc = if crc & 0x8000_0000 != 0 { (crc << 1) ^ 0x04C1_1DB7 } else { crc << 1 };
        }
    }
    crc
}

/// `bytes[at..]`가 온전한 페이지 모양이면 그 길이.
fn ogg_page_len(bytes: &[u8], at: usize) -> Option<usize> {
    let b = bytes.get(at..)?;
    if b.len() < 27 || &b[..4] != b"OggS" {
        return None;
    }
    let nseg = b[26] as usize;
    let len = 27 + nseg + b.get(27..27 + nseg)?.iter().map(|&l| l as usize).sum::<usize>();
    (len <= b.len()).then_some(len)
}

fn push_lacing(lacing: &mut Vec<u8>, packet_len: usize) {
    lacing.extend(std::iter::repeat_n(255u8, packet_len / 255));
    lacing.push((packet_len % 255) as u8);
}

/// 페이지 하나의 내용(렌더할 때 CRC를 계산한다).
#[derive(Clone, Debug)]
struct OggPage {
    flags: u8,
    granule: u64,
    serial: u32,
    seq: u32,
    lacing: Vec<u8>,
    body: Vec<u8>,
}

impl OggPage {
    fn of(flags: u8, granule: u64, seq: u32, packet: &[u8]) -> Self {
        let mut p = OggPage { flags, granule, serial: OGG_SERIAL, seq, lacing: Vec::new(), body: Vec::new() };
        p.push(packet);
        p
    }

    fn push(&mut self, packet: &[u8]) {
        push_lacing(&mut self.lacing, packet.len());
        self.body.extend_from_slice(packet);
    }
}

fn ogg_render(pages: &[OggPage]) -> Vec<u8> {
    let mut out = Vec::new();
    for p in pages {
        let at = out.len();
        out.extend_from_slice(b"OggS");
        out.push(0);
        out.push(p.flags);
        out.extend_from_slice(&p.granule.to_le_bytes());
        out.extend_from_slice(&p.serial.to_le_bytes());
        out.extend_from_slice(&p.seq.to_le_bytes());
        out.extend_from_slice(&[0; 4]);
        out.push(p.lacing.len() as u8);
        out.extend_from_slice(&p.lacing);
        out.extend_from_slice(&p.body);
        let crc = ogg_crc(&out[at..]);
        out[at + 22..at + 26].copy_from_slice(&crc.to_le_bytes());
    }
    out
}

fn opus_head(channels: u8, pre_skip: u16, gain_q8: i16) -> Vec<u8> {
    let mut h = b"OpusHead".to_vec();
    h.push(1);
    h.push(channels);
    h.extend_from_slice(&pre_skip.to_le_bytes());
    h.extend_from_slice(&48_000u32.to_le_bytes());
    h.extend_from_slice(&gain_q8.to_le_bytes());
    h.push(0);
    h
}

fn opus_tags() -> Vec<u8> {
    let mut t = b"OpusTags".to_vec();
    t.extend_from_slice(&4u32.to_le_bytes());
    t.extend_from_slice(b"band");
    t.extend_from_slice(&0u32.to_le_bytes());
    t
}

/// Opus 패킷이 내는 샘플 수(48 kHz, RFC 6716 3.1절 TOC). 프레임 수 0·120 ms 초과는 `None`.
fn toc_samples(first: u8, second: Option<u8>) -> Option<u32> {
    let config = first >> 3;
    let frame = match config {
        0..=11 => [480, 960, 1920, 2880][(config & 3) as usize],
        12..=15 => [480, 960][(config & 1) as usize],
        _ => [120, 240, 480, 960][(config & 3) as usize],
    };
    let count = match first & 3 {
        0 => 1,
        1 | 2 => 2,
        _ => u32::from(second? & 0x3F),
    };
    (count > 0 && frame * count <= 5760).then_some(frame * count)
}

/// 이 TOC의 패킷이 가질 수 있는 가장 긴 바이트 수(설계 2.1절: RFC 6716 코드별 최대와 20 ms당 1,500바이트 중 작은 값).
fn toc_byte_limit(first: u8, second: Option<u8>) -> Option<usize> {
    let samples = toc_samples(first, second)? as usize;
    let rfc = match first & 3 {
        0 => 1276,
        1 => 2551,
        2 => 2553,
        _ => 1277 * usize::from(second? & 0x3F),
    };
    Some(rfc.min(samples * 25 / 16))
}

/// 패킷들을 쪽에 나눠 담는다. 쪽 k는 세그먼트를 `seg_limits[k % len]`개까지 갖는다(작게 주면 패킷이 쪽을 넘고, 끝나는 패킷이
/// 없는 쪽은 granule -1). 마지막 쪽은 EOS이고 granule은 자르지 않은 값이다. 돌려주는 값: (쪽들, 마지막 쪽에서 끝나는 패킷 길이 합).
fn ogg_paginate(head: &[u8], packets: &[Vec<u8>], seg_limits: &[usize]) -> (Vec<OggPage>, u64) {
    let mut pages = vec![OggPage::of(FLAG_BOS, 0, 0, head), OggPage::of(0, 0, 1, &opus_tags())];
    // 세그먼트 열: (lacing 값, 조각, 이 세그먼트에서 패킷이 끝나면 그 길이)
    let mut segs: Vec<(u8, &[u8], Option<u64>)> = Vec::new();
    for pk in packets {
        let mut lacing = Vec::new();
        push_lacing(&mut lacing, pk.len());
        let mut at = 0;
        for (i, &l) in lacing.iter().enumerate() {
            let piece = &pk[at..at + l as usize];
            at += l as usize;
            segs.push((l, piece, (i + 1 == lacing.len()).then(|| u64::from(toc_samples(pk[0], pk.get(1).copied()).expect("TOC")))));
        }
    }
    let (mut cum, mut continued, mut last_sum, mut i) = (0u64, false, 0, 0);
    while i < segs.len() {
        let limit = seg_limits[(pages.len() - 2) % seg_limits.len()].clamp(1, 255);
        let chunk = &segs[i..(i + limit).min(segs.len())];
        i += chunk.len();
        let ended: u64 = chunk.iter().filter_map(|s| s.2).sum();
        cum += ended;
        let mut p = OggPage {
            flags: if continued { FLAG_CONTINUED } else { 0 },
            granule: if chunk.iter().any(|s| s.2.is_some()) { cum } else { GRANULE_NONE },
            serial: OGG_SERIAL,
            seq: pages.len() as u32,
            lacing: chunk.iter().map(|s| s.0).collect(),
            body: chunk.iter().flat_map(|s| s.1.iter().copied()).collect(),
        };
        continued = chunk.last().unwrap().2.is_none();
        if i == segs.len() {
            p.flags |= FLAG_EOS;
            last_sum = ended;
        }
        pages.push(p);
    }
    (pages, last_sum)
}

/// 아무 바이트나 넣어도: panic 없음, 끝남. 통과한 것은 끝까지 디코드·seek해도 유한한 샘플이 곡 길이만큼 나온다. 통과했으면 true.
fn ogg_check_any(data: &[u8], rng: &mut StdRng) -> bool {
    let stem = match OggOpusStem::parse(std::sync::Arc::from(data), MAX_TRACK_FRAMES) {
        Ok(s) => std::sync::Arc::new(s),
        Err(e) => {
            assert!(!e.code().is_empty() && !e.verdict().is_empty());
            return false;
        }
    };
    assert!((1..=MAX_TRACK_FRAMES).contains(&stem.frames()));
    assert!(stem.memory_bytes() >= data.len());
    let targets: Vec<u64> = (0..4).map(|_| rng.gen_range(0..=stem.frames())).collect();
    let mut d = StemDecoder::new(stem.clone()).unwrap();
    assert!(d.memory_bytes() <= DECODER_BUFFER_BYTES_MAX);
    let mut buf = vec![0f32; 2 * 4000];
    let mut total = 0u64;
    loop {
        let n = d.read(&mut buf);
        assert!(buf[..n * 2].iter().all(|s| s.is_finite()));
        total += n as u64;
        if n < 4000 {
            break;
        }
    }
    assert_eq!(total, stem.frames());
    assert_eq!(d.position(), stem.frames());
    for t in targets {
        d.seek(t);
        assert_eq!(d.position(), t);
        let n = d.read(&mut buf);
        assert_eq!(n as u64, (stem.frames() - t).min(4000));
        assert!(buf[..n * 2].iter().all(|s| s.is_finite()));
    }
    true
}

/// 무작위로 만든 **올바른** 스트림(패킷 길이·TOC·쪽 나누기·pre-skip·끝 자르기 무작위).
fn ogg_random_valid(rng: &mut StdRng) -> Vec<OggPage> {
    let n = rng.gen_range(1..40);
    let packets: Vec<Vec<u8>> = (0..n)
        .map(|_| {
            let len = match rng.gen_range(0..10) {
                0 => rng.gen_range(1..4),
                1 => 255 * rng.gen_range(1..4),
                2 => rng.gen_range(600..3000),
                _ => rng.gen_range(2..300),
            };
            let mut p: Vec<u8> = (0..len).map(|_| rng.gen()).collect();
            p[0] |= 0x80; // CELT 전용(config 16~31)
            // 코드 3이면 프레임 수를 1 이상·120 ms 이하로 맞춘다.
            if p[0] & 3 == 3 {
                if p.len() < 2 {
                    p.push(0);
                }
                let frame = toc_samples(p[0] & !3, None).unwrap();
                p[1] = (p[1] & 0xC0) | rng.gen_range(1..=(5760 / frame).min(48)) as u8;
            }
            // 바이트 한도 안으로 자른다(긴 패킷은 한도에 딱 맞게 된다).
            p.truncate(toc_byte_limit(p[0], p.get(1).copied()).unwrap());
            p
        })
        .collect();
    let limits: Vec<usize> = (0..rng.gen_range(1..5)).map(|_| if rng.gen_bool(0.5) { rng.gen_range(1..6) } else { rng.gen_range(1..256) }).collect();
    let channels = rng.gen_range(1..=2);
    let (mut pages, last_sum) = ogg_paginate(&opus_head(channels, 0, 0), &packets, &limits);
    let last = pages.last_mut().unwrap();
    last.granule -= rng.gen_range(0..last_sum);
    // pre-skip은 마지막 granule 미만(곡 길이 ≥ 1 — 끝 자르기가 마지막 쪽 합보다 작으므로 마지막 granule ≥ 1)
    let pre_skip = if rng.gen_bool(0.5) { 312 } else { rng.gen::<u16>() }.min((last.granule - 1).min(u64::from(u16::MAX)) as u16);
    pages[0] = OggPage::of(FLAG_BOS, 0, 0, &opus_head(channels, pre_skip, rng.gen_range(-MAX_GAIN_Q8..=MAX_GAIN_Q8)));
    pages
}

fn ogg_mutate_pages(pages: &mut Vec<OggPage>, rng: &mut StdRng) {
    let i = rng.gen_range(0..pages.len());
    match rng.gen_range(0..12) {
        0 => pages[i].granule = pages[i].granule.wrapping_add(rng.gen_range(1..2000)),
        1 => pages[i].granule = if rng.gen_bool(0.5) { GRANULE_NONE } else { rng.gen() },
        2 => pages[i].flags ^= 1 << rng.gen_range(0..3),
        3 => {
            pages.remove(i);
        }
        4 => {
            let p = pages[i].clone();
            pages.insert(rng.gen_range(0..=pages.len()), p);
        }
        5 => {
            let j = rng.gen_range(0..pages.len());
            pages.swap(i, j);
        }
        6 => pages[i].serial ^= 1,
        7 if !pages[i].body.is_empty() => {
            let k = rng.gen_range(0..pages[i].body.len());
            pages[i].body[k] = rng.gen();
        }
        8 if !pages[i].lacing.is_empty() => {
            // 세그먼트 표를 바꾸고 본문 길이를 맞춘다(패킷 경계가 달라진다).
            let k = rng.gen_range(0..pages[i].lacing.len());
            pages[i].lacing[k] = rng.gen();
            let need: usize = pages[i].lacing.iter().map(|&l| l as usize).sum();
            pages[i].body.resize(need, 0xFC);
        }
        9 => pages[i].push(&[rng.gen(), rng.gen()]),
        10 if pages[i].lacing.len() < 255 => {
            pages[i].lacing.push(255);
            pages[i].body.extend_from_slice(&[0xFC; 255]);
        }
        _ => pages[i].granule = pages[i].granule.wrapping_sub(rng.gen_range(1..2000)),
    }
}

fn ogg_mutate_bytes(bytes: &mut Vec<u8>, rng: &mut StdRng) {
    if bytes.is_empty() {
        return;
    }
    match rng.gen_range(0..5) {
        0 => {
            let i = rng.gen_range(0..bytes.len());
            bytes[i] ^= 1 << rng.gen_range(0..8);
        }
        1 => bytes.truncate(rng.gen_range(0..bytes.len())),
        2 => bytes.extend((0..rng.gen_range(1..40)).map(|_| rng.gen::<u8>())),
        3 => {
            let i = rng.gen_range(0..bytes.len());
            bytes.insert(i, rng.gen());
        }
        _ => {
            let i = rng.gen_range(0..bytes.len());
            bytes.remove(i);
        }
    }
    // 절반은 CRC를 다시 맞춰 파서 안쪽까지 들어가게 한다.
    if rng.gen_bool(0.5) {
        let mut at = 0;
        while let Some(len) = ogg_page_len(bytes, at) {
            let crc = ogg_crc(&bytes[at..at + len]);
            bytes[at + 22..at + 26].copy_from_slice(&crc.to_le_bytes());
            at += len;
        }
    }
}

fn ogg_fuzz(seed: u64, n: usize) {
    let mut rng = StdRng::seed_from_u64(seed);
    let (mut valid, mut accepted_mutants, mut rejected) = (0usize, 0usize, 0usize);
    for i in 0..n {
        let pages = ogg_random_valid(&mut rng);
        if i % 4 == 0 {
            assert!(ogg_check_any(&ogg_render(&pages), &mut rng), "seed {seed:#x} 반복 {i}: 올바른 스트림을 거부");
            valid += 1;
            continue;
        }
        let mut pages = pages;
        for _ in 0..rng.gen_range(0..3) {
            ogg_mutate_pages(&mut pages, &mut rng);
            if pages.is_empty() {
                break;
            }
        }
        let mut bytes = ogg_render(&pages);
        for _ in 0..rng.gen_range(0..3) {
            ogg_mutate_bytes(&mut bytes, &mut rng);
        }
        if rng.gen_range(0..20) == 0 {
            bytes = (0..rng.gen_range(0..600)).map(|_| rng.gen()).collect();
            if rng.gen_bool(0.5) && bytes.len() >= 4 {
                bytes[..4].copy_from_slice(b"OggS");
            }
        }
        if ogg_check_any(&bytes, &mut rng) {
            accepted_mutants += 1;
        } else {
            rejected += 1;
        }
    }
    assert!(valid > 0 && rejected > n / 4, "seed {seed:#x}: 생성기가 치우쳤다(올바름 {valid}, 변이 통과 {accepted_mutants}, 거부 {rejected})");
}

#[test]
fn fuzz_ogg_parser_and_decoder() {
    for s in 0..4u64 {
        ogg_fuzz(0x0660_0000 + s, iters(1500));
    }
}

#[test]
#[ignore = "긴 퍼징: BAND_FUZZ_LONG=1 cargo test -p band-dsp --release --test fuzz_parsers -- --ignored"]
fn fuzz_ogg_parser_and_decoder_long() {
    if !long_enabled("fuzz_ogg_parser_and_decoder_long") {
        return;
    }
    for s in 0..16u64 {
        ogg_fuzz(0x0660_1000 + s, iters(200_000));
    }
}
