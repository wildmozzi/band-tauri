//! `backing` 단위 시험(설계 5절 "Ogg 파서·쓰기·색인·seek", "granule 일치")과 Ogg 파서 퍼징.
//!
//! 서버 검사기(S1)와 같이 쓰는 fixture 묶음은 저장소 루트 `fixtures/backing-ogg/`에 있다(기대 판정 `manifest.json`, 설명
//! `README.md`). 합성 fixture와 `manifest.json`은 이 파일의 표(`table`)가 만든다. 다시 쓰기:
//! `BAND_BACKING_FIXTURES_BLESS=1 cargo test -p band-dsp --lib backing::tests::fixtures_match_table`.
//!
//! 퍼징 긴 판: `BAND_FUZZ_LONG=1 cargo test -p band-dsp --release --lib backing::tests::fuzz -- --ignored`
//! (`tests/fuzz_parsers.rs`와 같은 규칙 — 모듈이 아직 비공개라 통합 시험에서 부를 수 없다).

use std::path::PathBuf;
use std::sync::Arc;

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};

use super::decoder::{StemDecoder, DECODER_BUFFER_BYTES_MAX, PRE_ROLL};
use super::encoder::OggOpusEncoder;
use super::index::{OggError, OggOpusStem, MAX_GAIN_Q8, MAX_TRACK_FRAMES};
use super::ogg::{self, OggOpusWriter, PacketCursor, FLAG_BOS, FLAG_CONTINUED, FLAG_EOS, GRANULE_NONE};

/// 서버 올리기 한도(설계 1.5절 A-5): 10분 + 0.5초.
const SERVER_MAX_FRAMES: u64 = 600 * 48_000 + 24_000;
const SERIAL: u32 = 0x444E_4142; // "BAND"
const PRE: u16 = 312;

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../../fixtures/backing-ogg")
}

fn parse(data: &[u8]) -> Result<OggOpusStem, OggError> {
    OggOpusStem::parse(Arc::from(data), MAX_TRACK_FRAMES)
}

// ───────────────────────── 합성 스트림 만들기 ─────────────────────────

/// fixture용 고정 난수(바이트가 `rand` 버전에 묶이지 않게 직접 둔다).
struct Lcg(u64);

impl Lcg {
    fn next(&mut self) -> u32 {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) as u32
    }
}

/// 페이지 하나의 내용(렌더할 때 CRC를 계산한다).
#[derive(Clone, Debug)]
struct P {
    flags: u8,
    granule: u64,
    serial: u32,
    seq: u32,
    lacing: Vec<u8>,
    body: Vec<u8>,
}

impl P {
    fn of(flags: u8, granule: u64, packets: &[Vec<u8>]) -> Self {
        let mut p = P { flags, granule, serial: SERIAL, seq: 0, lacing: Vec::new(), body: Vec::new() };
        for pk in packets {
            p.push(pk);
        }
        p
    }

    fn push(&mut self, packet: &[u8]) {
        ogg::push_lacing(&mut self.lacing, packet.len());
        self.body.extend_from_slice(packet);
    }
}

fn render(pages: &[P]) -> Vec<u8> {
    let mut out = Vec::new();
    for p in pages {
        ogg::write_page(&mut out, p.flags, p.granule, p.serial, p.seq, &p.lacing, &p.body);
    }
    out
}

/// 렌더한 바이트에서 페이지 `n`이 시작하는 위치.
fn page_at(bytes: &[u8], n: usize) -> usize {
    let mut at = 0;
    for _ in 0..n {
        at += ogg::read_page(&bytes[at..], false).expect("페이지").len;
    }
    at
}

/// `at`에서 시작하는 페이지의 CRC를 다시 쓴다.
fn recrc(bytes: &mut [u8], at: usize) {
    let nseg = bytes[at + 26] as usize;
    let len = 27 + nseg + bytes[at + 27..at + 27 + nseg].iter().map(|&l| l as usize).sum::<usize>();
    let crc = ogg::page_crc(&bytes[at..at + len]);
    bytes[at + 22..at + 26].copy_from_slice(&crc.to_le_bytes());
}

fn head_packet(channels: u8, pre_skip: u16, gain_q8: i16) -> Vec<u8> {
    let mut h = b"OpusHead".to_vec();
    h.push(1);
    h.push(channels);
    h.extend_from_slice(&pre_skip.to_le_bytes());
    h.extend_from_slice(&48_000u32.to_le_bytes());
    h.extend_from_slice(&gain_q8.to_le_bytes());
    h.push(0);
    h
}

fn tags_packet() -> Vec<u8> {
    let mut t = b"OpusTags".to_vec();
    t.extend_from_slice(&4u32.to_le_bytes());
    t.extend_from_slice(b"band");
    t.extend_from_slice(&0u32.to_le_bytes());
    t
}

/// CELT 풀밴드 20 ms 스테레오 프레임 하나(TOC 0xFC) + 아무 바이트. 구조 검사는 TOC만 보고, libopus는 아무 바이트나 디코드한다.
fn fake_packet(rng: &mut Lcg, len: usize) -> Vec<u8> {
    let mut p = vec![0xFC];
    p.extend((1..len).map(|_| rng.next() as u8));
    p
}

/// `head`(TOC, 코드 3이면 프레임 수 바이트까지) 뒤를 아무 바이트로 채운 `len`바이트 패킷.
fn toc_packet(rng: &mut Lcg, head: &[u8], len: usize) -> Vec<u8> {
    let mut p = head.to_vec();
    p.extend((head.len()..len).map(|_| rng.next() as u8));
    p
}

/// 패킷들을 쪽당 세그먼트 255개까지 담은 스트림(끝 자르기 없음 — 길이 = 패킷 길이 합 − pre-skip).
fn stream_of(packets: &[Vec<u8>]) -> Vec<u8> {
    render(&paginate(&head_packet(2, PRE, 0), &tags_packet(), packets, &[255]).0)
}

/// RFC 6716 표 2: config(TOC 위 5비트)별 프레임 길이(48 kHz 샘플). `ogg::packet_samples`와 따로 적은 표다.
const CONFIG_FRAME: [u64; 32] = [
    480, 960, 1920, 2880, 480, 960, 1920, 2880, 480, 960, 1920, 2880, // SILK NB·MB·WB: 10·20·40·60 ms
    480, 960, 480, 960, // 하이브리드 SWB·FB: 10·20 ms
    120, 240, 480, 960, 120, 240, 480, 960, 120, 240, 480, 960, 120, 240, 480, 960, // CELT NB·WB·SWB·FB: 2.5·5·10·20 ms
];

/// `configs`의 config마다 × 프레임 수 코드: 코드 0, 1, 2, 코드 3 × 1, 코드 3 × 최대(VBR 비트 0x80), 코드 3 × 최대(패딩 비트 0x40),
/// 코드 3 × 2(두 비트 다). 길이 합은 config마다 8 × 프레임 + 2 × 5,760이다 — 전체(0~31) 599,040샘플, CELT(16~31) 241,920샘플.
fn toc_configs(configs: std::ops::Range<u8>) -> Vec<Vec<u8>> {
    let mut rng = Lcg(0xB4C0_0004);
    let mut packets = Vec::new();
    for config in configs {
        let toc = (config << 3) | if config % 2 == 1 { 0x04 } else { 0 }; // 스테레오 비트도 번갈아 켠다
        let max = (5760 / CONFIG_FRAME[config as usize]) as u8;
        let heads: [&[u8]; 7] = [&[toc], &[toc | 1], &[toc | 2], &[toc | 3, 1], &[toc | 3, 0x80 | max], &[toc | 3, 0x40 | max], &[toc | 3, 0xC0 | 2]];
        for head in heads {
            let len = head.len() + (rng.next() % 40) as usize;
            packets.push(toc_packet(&mut rng, head, len));
        }
    }
    packets
}

/// 패킷 바이트 한도의 경계: (머리 바이트, 그 TOC의 한도). `ogg::packet_byte_limit`와 따로 손으로 적은 값이다.
const SIZE_LIMITS: &[(&[u8], usize)] = &[
    (&[0xFC], 1276),       // CELT FB 20 ms, 코드 0 — RFC 최대(1 + 1275)
    (&[0xFD], 2551),       // 코드 1 — 1 + 2 × 1275
    (&[0xFE], 2553),       // 코드 2 — 1 + 2 + 2 × 1275
    (&[0xFF, 0x06], 7662), // 코드 3 × 6 — 1277 × 6
    (&[0xFF, 0xC3], 3831), // 코드 3 × 3, VBR·패딩 비트 — 1277 × 3
    (&[0xF8], 1276),       // CELT FB 20 ms 모노
    (&[0xE0], 187),        // CELT FB 2.5 ms — 20 ms당 1500바이트(⌊120 × 25 / 16⌋)
    (&[0xE8], 375),        // 5 ms
    (&[0xF0], 750),        // 10 ms
    (&[0xF1], 1500),       // 10 ms × 2(코드 1) — RFC로는 2551
    (&[0xF3, 0x0C], 9000), // 10 ms × 12 = 120 ms — RFC로는 15,324
    (&[0xE3, 0x30], 9000), // 2.5 ms × 48 = 120 ms — RFC로는 61,296
    (&[0xE3, 0x01], 187),  // 2.5 ms × 1(코드 3)
];

/// 앞뒤에 보통 패킷을 두고 가운데에 `head`로 시작하는 `len`바이트 패킷 하나를 넣은 스트림.
fn sized_stream(head: &[u8], len: usize) -> Vec<u8> {
    let mut rng = Lcg(0xB4C0_0005);
    let packets = [fake_packet(&mut rng, 40), toc_packet(&mut rng, head, len), fake_packet(&mut rng, 40)];
    stream_of(&packets)
}

/// 길이가 `min..min + span`인 `fake_packet`.
fn fake_sized(rng: &mut Lcg, min: usize, span: u32) -> Vec<u8> {
    let len = min + (rng.next() % span) as usize;
    fake_packet(rng, len)
}

fn header_pages(head: &[u8], tags: &[u8]) -> Vec<P> {
    let mut h = P::of(FLAG_BOS, 0, &[head.to_vec()]);
    h.seq = 0;
    let mut t = P::of(0, 0, &[tags.to_vec()]);
    t.seq = 1;
    vec![h, t]
}

const BASE_FRAMES: u64 = 18_500;

/// 기준 스트림: 머리 2쪽 + 오디오 4쪽 × 패킷 5개(각 960샘플). 마지막 쪽은 EOS이고 700샘플을 잘라낸다.
/// 쪽 번호: 0 = OpusHead, 1 = OpusTags, 2~5 = 오디오.
fn base() -> Vec<P> {
    let mut rng = Lcg(0xB4C0_0001);
    let mut pages = header_pages(&head_packet(2, PRE, 0), &tags_packet());
    for k in 0..4u64 {
        let packets: Vec<Vec<u8>> = (0..5).map(|_| fake_sized(&mut rng, 20, 40)).collect();
        let mut p = P::of(0, 4800 * (k + 1), &packets);
        p.seq = 2 + k as u32;
        pages.push(p);
    }
    let last = pages.last_mut().unwrap();
    last.flags = FLAG_EOS;
    last.granule = u64::from(PRE) + BASE_FRAMES;
    pages
}

fn toc_samples(packet: &[u8]) -> u64 {
    u64::from(ogg::packet_samples(packet[0], packet.get(1).copied()).expect("TOC"))
}

/// 패킷들을 쪽에 나눠 담는다. 쪽 k는 세그먼트를 `seg_limits[k % len]`개까지 갖는다(작게 주면 패킷이 쪽을 넘고, 끝나는 패킷이
/// 없는 쪽은 granule -1이 된다). 마지막 쪽은 EOS이고 granule은 자르지 않은 값이다(부르는 쪽이 줄인다).
/// 돌려주는 값: (쪽들, 마지막 쪽에서 끝나는 패킷 길이 합).
fn paginate(head: &[u8], tags: &[u8], packets: &[Vec<u8>], seg_limits: &[usize]) -> (Vec<P>, u64) {
    let mut pages = header_pages(head, tags);
    // 세그먼트 열: (lacing 값, 이 세그먼트에서 패킷이 끝나면 그 길이)
    let mut segs: Vec<(u8, &[u8], Option<u64>)> = Vec::new();
    for pk in packets {
        let mut lacing = Vec::new();
        ogg::push_lacing(&mut lacing, pk.len());
        let mut at = 0;
        for (i, &l) in lacing.iter().enumerate() {
            let piece = &pk[at..at + l as usize];
            at += l as usize;
            segs.push((l, piece, (i + 1 == lacing.len()).then(|| toc_samples(pk))));
        }
    }
    let mut cum = 0u64;
    let mut continued = false;
    let mut last_sum = 0;
    let mut i = 0;
    while i < segs.len() {
        let limit = seg_limits[(pages.len() - 2) % seg_limits.len()].clamp(1, 255);
        let chunk = &segs[i..(i + limit).min(segs.len())];
        i += chunk.len();
        let ended: u64 = chunk.iter().filter_map(|s| s.2).sum();
        let any_end = chunk.iter().any(|s| s.2.is_some());
        cum += ended;
        let mut p = P {
            flags: if continued { FLAG_CONTINUED } else { 0 },
            granule: if any_end { cum } else { GRANULE_NONE },
            serial: SERIAL,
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

/// 120 ms 패킷(`[0xFF, 0x06]` = CELT 20 ms × 6, 프레임 길이 0)만으로 만든 긴 스트림. 구조 검사(길이 한도)용이라 작다.
fn long_stream(frames: u64) -> Vec<u8> {
    let n = (frames + u64::from(PRE)).div_ceil(5760) as usize;
    let packets = vec![vec![0xFFu8, 0x06]; n];
    let (mut pages, _) = paginate(&head_packet(2, PRE, 0), &tags_packet(), &packets, &[255]);
    pages.last_mut().unwrap().granule = u64::from(PRE) + frames;
    render(&pages)
}

/// 검증된 파일에서 (OpusHead, OpusTags, 오디오 패킷들)을 꺼낸다.
fn packets_of(data: &[u8]) -> (Vec<u8>, Vec<u8>, Vec<Vec<u8>>) {
    let stem = parse(data).expect("검증된 파일");
    let head = ogg::read_page(data, true).unwrap();
    let tags = ogg::read_page(&data[head.len..], true).unwrap();
    let mut cur = stem.entries()[0].start;
    let mut scratch = vec![0u8; stem.max_packet_bytes()];
    let mut packets = Vec::new();
    while let Some(p) = ogg::next_packet(data, &mut cur, &mut scratch) {
        packets.push(p.to_vec());
    }
    (head.body.to_vec(), tags.body.to_vec(), packets)
}

// ───────────────────────── fixture 표 ─────────────────────────

#[derive(Clone, Debug, PartialEq)]
enum Expect {
    Ok { frames: u64, channels: u8, pre_skip: u16 },
    Bad(&'static str),
}

struct Fx {
    file: &'static str,
    /// `None`이면 표가 만들지 않는 파일(인코더·ffmpeg 산출물 — 디스크의 것을 그대로 읽는다).
    bytes: Option<Vec<u8>>,
    expect: Expect,
    /// 실제 소리가 든 파일(seek 정확도 시험 대상).
    audio: bool,
}

const APP_FILE: &str = "ok/app-stereo.ogg";
const APP_FRAMES: u64 = 4 * 48_000;

fn ok(file: &'static str, bytes: Vec<u8>, frames: u64) -> Fx {
    Fx { file, bytes: Some(bytes), expect: Expect::Ok { frames, channels: 2, pre_skip: PRE }, audio: false }
}

fn bad(file: &'static str, bytes: Vec<u8>, rule: &'static str) -> Fx {
    Fx { file, bytes: Some(bytes), expect: Expect::Bad(rule), audio: false }
}

/// 기준 스트림의 쪽들을 고쳐서 렌더한다.
fn with(f: impl FnOnce(&mut Vec<P>)) -> Vec<u8> {
    let mut pages = base();
    f(&mut pages);
    render(&pages)
}

/// 렌더한 기준 스트림의 바이트를 고친다(인자: 바이트, 쪽 3이 시작하는 위치).
fn with_bytes(f: impl FnOnce(&mut Vec<u8>, usize)) -> Vec<u8> {
    let mut bytes = render(&base());
    let at = page_at(&bytes, 3);
    f(&mut bytes, at);
    bytes
}

/// 쪽을 넘는 패킷이 있는 합성 스트림(세그먼트 한도 1~4): (쪽들, 자르지 않은 길이).
fn spanning() -> (Vec<P>, u64) {
    let mut rng = Lcg(0xB4C0_0002);
    let packets: Vec<Vec<u8>> = (0..24).map(|_| fake_sized(&mut rng, 100, 800)).collect();
    let (pages, _) = paginate(&head_packet(2, PRE, 0), &tags_packet(), &packets, &[1, 2, 3, 1, 4]);
    (pages, 24 * 960)
}

fn table() -> Vec<Fx> {
    let none = GRANULE_NONE;
    let pre = u64::from(PRE);
    let mut t = Vec::new();

    // ── 통과: 합성 ──
    t.push(ok("ok/synthetic-base.ogg", render(&base()), BASE_FRAMES));
    t.push(ok("ok/end-trim-none.ogg", with(|p| p[5].granule = 19_200), 19_200 - pre));
    t.push(ok("ok/end-trim-max.ogg", with(|p| p[5].granule = 19_200 - 4799), 19_200 - 4799 - pre));
    t.push(ok("ok/empty-page-mid.ogg", with(|p| p.insert(4, P::of(0, none, &[]))), BASE_FRAMES));
    t.push(ok("ok/page-seq-arbitrary.ogg", with(|p| p.iter_mut().for_each(|x| x.seq = 7)), BASE_FRAMES));
    t.push(ok(
        "ok/head-21-bytes.ogg",
        with(|p| {
            let mut h = head_packet(2, PRE, 0);
            h.extend_from_slice(&[0, 0]);
            p[0] = P::of(FLAG_BOS, 0, &[h]);
        }),
        BASE_FRAMES,
    ));
    t.push(ok(
        "ok/single-audio-page.ogg",
        with(|p| {
            p.truncate(3);
            p[2].flags = FLAG_EOS;
            p[2].granule = pre + 4000;
        }),
        4000,
    ));
    {
        // 길이가 255의 배수인 패킷(세그먼트 표가 255, 0 / 255, 255, 0으로 끝난다)
        let mut rng = Lcg(0xB4C0_0003);
        let packets: Vec<Vec<u8>> = [255usize, 40, 510, 254, 256].iter().map(|&n| fake_packet(&mut rng, n)).collect();
        let (pages, _) = paginate(&head_packet(2, PRE, 0), &tags_packet(), &packets, &[255]);
        t.push(ok("ok/packet-len-255-multiple.ogg", render(&pages), 4800 - pre));
    }
    {
        let (mut pages, len) = spanning();
        pages.last_mut().unwrap().granule -= 100;
        t.push(ok("ok/synthetic-spanning.ogg", render(&pages), len - 100 - pre));
    }
    // 길이 1프레임(가장 짧은 통과 — 길이 0은 `bad/zero-length.ogg`)
    t.push(ok(
        "ok/one-frame.ogg",
        with(|p| {
            p.truncate(3);
            p[2].flags = FLAG_EOS;
            p[2].granule = pre + 1;
        }),
        1,
    ));
    // 출력 이득의 양 끝(±12 dB = Q7.8 ±3072)
    let gain = |g: i16| with(|p| p[0] = P::of(FLAG_BOS, 0, &[head_packet(2, PRE, g)]));
    t.push(ok("ok/gain-plus-12db.ogg", gain(MAX_GAIN_Q8), BASE_FRAMES));
    t.push(ok("ok/gain-minus-12db.ogg", gain(-MAX_GAIN_Q8), BASE_FRAMES));
    // TOC 길이 표: CELT config 16~31 × 프레임 수 코드(쪽을 여러 크기로 나눠 granule이 표의 합과 맞아야 통과한다).
    // 같은 방식의 전체 config 0~31은 첫 패킷(SILK)에서 거부된다 — granule은 맞으므로 CELT 전용 규칙만 어긴다.
    let toc_stream = |configs: std::ops::Range<u8>| {
        let (mut pages, _) = paginate(&head_packet(2, PRE, 0), &tags_packet(), &toc_configs(configs), &[7, 3, 255, 1, 20]);
        pages.last_mut().unwrap().granule -= 200;
        render(&pages)
    };
    t.push(ok("ok/toc-celt-configs.ogg", toc_stream(16..32), 241_920 - 200 - pre));
    // TOC 한 바이트뿐인 패킷(코드 0 — 프레임 길이 0, 잃은 프레임 표시로 유효하다)
    t.push(ok(
        "ok/packet-1-byte.ogg",
        with(|p| {
            p[3].push(&[0xFC]);
            p[3..].iter_mut().for_each(|x| x.granule += 960);
        }),
        BASE_FRAMES + 960,
    ));
    // 패킷 바이트 한도에 딱 맞는 패킷들(TOC마다 하나)
    {
        let mut rng = Lcg(0xB4C0_0006);
        let packets: Vec<Vec<u8>> = SIZE_LIMITS.iter().map(|&(head, max)| toc_packet(&mut rng, head, max)).collect();
        t.push(ok("ok/packet-size-limits.ogg", stream_of(&packets), 27_840 - pre));
    }
    // `OpusTags`가 255바이트를 넘지만(세그먼트 둘) 한 쪽 안에서 끝난다
    let long_tags = || {
        let mut tags = b"OpusTags".to_vec();
        tags.extend_from_slice(&300u32.to_le_bytes());
        tags.extend_from_slice(&[b'v'; 300]);
        tags.extend_from_slice(&0u32.to_le_bytes());
        tags
    };
    t.push(ok("ok/tags-316-bytes.ogg", with(|p| p[1] = P::of(0, 0, &[long_tags()])), BASE_FRAMES));
    t.push(ok("ok/limit-600_5s.ogg", long_stream(SERVER_MAX_FRAMES), SERVER_MAX_FRAMES));
    // 서버 한도(10분 + 0.5초)는 넘고 엔진 한도(10분 30초)는 안 넘는다 → 서버만 too-long(manifest의 serverVerdict).
    t.push(ok("ok/long-600_6s.ogg", long_stream(28_828_000), 28_828_000));

    // ── 통과: 인코더·ffmpeg 산출물과 거기서 만든 것 ──
    t.push(Fx { file: APP_FILE, bytes: None, expect: Expect::Ok { frames: APP_FRAMES, channels: 2, pre_skip: PRE }, audio: true });
    t.push(Fx {
        file: "ok/ffmpeg-stereo.ogg",
        bytes: None,
        expect: Expect::Ok { frames: 4 * 48_000, channels: 2, pre_skip: PRE },
        audio: true,
    });
    t.push(Fx { file: "ok/ffmpeg-mono.ogg", bytes: None, expect: Expect::Ok { frames: 2 * 48_000, channels: 1, pre_skip: PRE }, audio: true });
    if let Ok(app) = std::fs::read(fixture_dir().join(APP_FILE)) {
        let (head, tags, packets) = packets_of(&app);
        // 앞 2초를 세그먼트 한도 1~3으로 다시 나눈다: 패킷마다 쪽을 넘고 granule -1 쪽이 생긴다.
        let (mut pages, _) = paginate(&head, &tags, &packets[..101], &[1, 3, 2, 1, 1, 5]);
        pages.last_mut().unwrap().granule = pre + 96_000;
        t.push(Fx { audio: true, ..ok("ok/app-spanning.ogg", render(&pages), 96_000) });
        // 앞 1초, 출력 이득 -6 dB(Q7.8 = -1536)
        let (mut pages, _) = paginate(&head_packet(2, PRE, -1536), &tags, &packets[..51], &[255]);
        pages.last_mut().unwrap().granule = pre + 48_000;
        t.push(Fx { audio: true, ..ok("ok/app-gain-minus6db.ogg", render(&pages), 48_000) });
    }

    // ── 거부: Ogg가 아님·페이지 구조 ──
    t.push(bad("bad/empty.ogg", Vec::new(), "truncated"));
    t.push(bad("bad/not-ogg-html.ogg", b"<!doctype html>\n<html><body>not audio</body></html>\n".to_vec(), "capture"));
    t.push(bad("bad/not-ogg-mp3.ogg", [&b"ID3\x04\x00\x00\x00\x00\x00\x15"[..], &[0xFF, 0xFB, 0x90, 0x64, 0, 0, 0, 0][..]].concat(), "capture"));
    t.push(bad("bad/not-ogg-m3u8.ogg", b"#EXTM3U\n#EXTINF:10,\nhttp://example.invalid/a.ts\n".to_vec(), "capture"));
    t.push(bad("bad/page-capture.ogg", with_bytes(|b, at| b[at] = b'X'), "capture"));
    t.push(bad(
        "bad/page-version.ogg",
        with_bytes(|b, at| {
            b[at + 4] = 1;
            recrc(b, at);
        }),
        "page-version",
    ));
    t.push(bad("bad/page-flags-reserved.ogg", with(|p| p[3].flags |= 0x08), "page-flags"));
    t.push(bad("bad/crc-body.ogg", with_bytes(|b, at| b[at + 40] ^= 0x10), "crc"));
    t.push(bad("bad/crc-header.ogg", with_bytes(|b, at| b[at + 6] ^= 0x01), "crc"));
    t.push(bad(
        "bad/truncated-mid-page.ogg",
        with_bytes(|b, _| {
            let n = b.len() - 10;
            b.truncate(n);
        }),
        "truncated",
    ));
    t.push(bad(
        "bad/truncated-page-header.ogg",
        with_bytes(|b, _| {
            let n = page_at(b, 5) + 10;
            b.truncate(n);
        }),
        "truncated",
    ));
    t.push(bad(
        "bad/no-eos-cut-last-page.ogg",
        with(|p| {
            p.pop();
        }),
        "no-eos",
    ));
    t.push(bad(
        "bad/no-eos-flag.ogg",
        with(|p| {
            p[5].flags = 0;
            p[5].granule = 19_200;
        }),
        "no-eos",
    ));
    t.push(bad(
        "bad/trailing-garbage.ogg",
        with_bytes(|b, _| b.extend_from_slice(b"\0\0\0\0trailing")),
        "trailing-bytes",
    ));
    t.push(bad(
        "bad/page-after-eos.ogg",
        with(|p| {
            let mut rng = Lcg(9);
            let extra = P::of(0, 19_200 + 960, &[fake_packet(&mut rng, 30)]);
            p.push(extra);
        }),
        "eos",
    ));
    t.push(bad("bad/eos-mid-stream.ogg", with(|p| p[3].flags |= FLAG_EOS), "eos"));
    t.push(bad("bad/serial-change.ogg", with(|p| p[4].serial ^= 1), "serial"));
    t.push(bad(
        "bad/second-stream.ogg",
        with(|p| {
            let mut other = P::of(FLAG_BOS, 0, &[head_packet(2, PRE, 0)]);
            other.serial = SERIAL + 1;
            p.insert(1, other);
        }),
        "serial",
    ));
    t.push(bad("bad/bos-missing.ogg", with(|p| p[0].flags = 0), "bos"));
    t.push(bad("bad/bos-late.ogg", with(|p| p[3].flags |= FLAG_BOS), "bos"));

    // ── 거부: OpusHead·OpusTags ──
    let head_with = |f: &dyn Fn(&mut Vec<u8>)| {
        with(|p| {
            let mut h = head_packet(2, PRE, 0);
            f(&mut h);
            p[0] = P::of(FLAG_BOS, 0, &[h]);
        })
    };
    t.push(bad("bad/head-magic.ogg", head_with(&|h| h[7] = b'X'), "opus-head"));
    t.push(bad("bad/head-vorbis.ogg", head_with(&|h| *h = b"\x01vorbis\0\0\0\0\x02\x80\xbb\0\0\0\0\0\0\0\0\0\0\0\0\0\0\xb8\x01".to_vec()), "opus-head"));
    t.push(bad("bad/head-short.ogg", head_with(&|h| h.truncate(18)), "opus-head"));
    t.push(bad("bad/head-version-2.ogg", head_with(&|h| h[8] = 2), "opus-head"));
    t.push(bad("bad/head-channels-0.ogg", head_with(&|h| h[9] = 0), "channels"));
    t.push(bad("bad/head-channels-3.ogg", head_with(&|h| h[9] = 3), "channels"));
    t.push(bad("bad/head-mapping-1.ogg", head_with(&|h| h[18] = 1), "mapping"));
    t.push(bad("bad/head-eos.ogg", with(|p| p[0].flags |= FLAG_EOS), "no-audio"));
    t.push(bad("bad/gain-over-plus-12db.ogg", gain(MAX_GAIN_Q8 + 1), "output-gain"));
    t.push(bad("bad/gain-under-minus-12db.ogg", gain(-MAX_GAIN_Q8 - 1), "output-gain"));
    t.push(bad("bad/head-two-packets.ogg", with(|p| p[0].push(&tags_packet())), "opus-head"));
    t.push(bad("bad/head-granule.ogg", with(|p| p[0].granule = 1), "header-granule"));
    t.push(bad(
        "bad/tags-missing.ogg",
        with(|p| {
            p.remove(1);
        }),
        "opus-tags",
    ));
    t.push(bad("bad/tags-magic.ogg", with(|p| p[1].body[7] = b'z'), "opus-tags"));
    t.push(bad(
        "bad/tags-with-audio.ogg",
        with(|p| {
            let mut rng = Lcg(10);
            p[1].push(&fake_packet(&mut rng, 30));
        }),
        "opus-tags",
    ));
    // `OpusTags`가 두 쪽에 걸침(RFC 7845는 허용, 우리는 거부 — 설계 2.1절). 둘째 쪽은 continued, 두 쪽 다 granule 0.
    t.push(bad(
        "bad/tags-spanning.ogg",
        with(|p| {
            let tags = long_tags();
            let first = P { lacing: vec![255], body: tags[..255].to_vec(), ..P::of(0, 0, &[]) };
            let second = P::of(FLAG_CONTINUED, 0, &[tags[255..].to_vec()]);
            p.splice(1..2, [first, second]);
        }),
        "opus-tags",
    ));
    t.push(bad("bad/continued-header.ogg", with(|p| p[1].flags |= FLAG_CONTINUED), "continued"));
    t.push(bad("bad/tags-granule.ogg", with(|p| p[1].granule = 960), "header-granule"));
    t.push(bad(
        "bad/headers-only.ogg",
        with(|p| {
            p.truncate(2);
            p[1].flags = FLAG_EOS;
        }),
        "no-audio",
    ));
    t.push(bad("bad/headers-only-no-eos.ogg", with(|p| p.truncate(2)), "no-eos"));

    // ── 거부: granule ≠ 패킷 길이 합 ──
    t.push(bad("bad/granule-plus-one.ogg", with(|p| p[3].granule += 1), "granule"));
    t.push(bad("bad/granule-minus-one.ogg", with(|p| p[3].granule -= 1), "granule"));
    t.push(bad("bad/granule-start-offset.ogg", with(|p| p[2..].iter_mut().for_each(|x| x.granule += 960)), "granule"));
    t.push(bad("bad/granule-decreasing.ogg", with(|p| p[4].granule = p[3].granule - 960), "granule"));
    t.push(bad("bad/granule-none-with-packets.ogg", with(|p| p[3].granule = none), "granule"));
    t.push(bad("bad/granule-negative.ogg", with(|p| p[3].granule = 0x8000_0000_0000_0000 + 9912), "granule"));
    {
        // 끝나는 패킷이 없는 쪽(-1이어야 한다)에 앞 쪽의 granule을 적은 것
        let (mut pages, _) = spanning();
        let i = pages.iter().position(|p| p.granule == none).unwrap();
        pages[i].granule = 960 * 3;
        t.push(bad("bad/granule-on-page-without-packet-end.ogg", render(&pages), "granule"));
    }
    // 세그먼트가 0개인 쪽에 앞 쪽의 granule을 적은 것(일부 muxer가 그렇게 쓴다 — -1이어야 한다)
    t.push(bad(
        "bad/granule-on-empty-page.ogg",
        with(|p| {
            let g = p[3].granule;
            p.insert(4, P::of(0, g, &[]));
        }),
        "granule",
    ));
    t.push(bad(
        "bad/page-lost.ogg",
        with(|p| {
            p.remove(4);
        }),
        "granule",
    ));
    t.push(bad(
        "bad/page-duplicated.ogg",
        with(|p| {
            let dup = p[3].clone();
            p.insert(3, dup);
        }),
        "granule",
    ));
    t.push(bad("bad/end-overrun.ogg", with(|p| p[5].granule = 19_201), "granule"));
    t.push(bad("bad/end-trim-whole-page.ogg", with(|p| p[5].granule = 19_200 - 4800), "end-trim"));
    // 오디오 한 쪽(4800샘플)인데 마지막 granule이 pre-skip(312)보다 작다 → 곡 길이가 음수
    t.push(bad(
        "bad/end-before-pre-skip.ogg",
        with(|p| {
            p.truncate(3);
            p[2].flags = FLAG_EOS;
            p[2].granule = 100;
        }),
        "pre-skip",
    ));
    // 마지막 granule = pre-skip: 길이 0
    t.push(bad(
        "bad/zero-length.ogg",
        with(|p| {
            p.truncate(3);
            p[2].flags = FLAG_EOS;
            p[2].granule = pre;
        }),
        "zero-length",
    ));
    let eos_empty = |granule: u64| {
        with(|p| {
            p[5].flags = 0;
            p[5].granule = 19_200;
            p.push(P::of(FLAG_EOS, granule, &[]));
        })
    };
    t.push(bad("bad/eos-empty-page.ogg", eos_empty(19_200), "end-trim"));
    t.push(bad("bad/eos-empty-page-none.ogg", eos_empty(none), "end-trim"));
    t.push(bad(
        "bad/dangling-packet.ogg",
        with(|p| {
            p[5].lacing.push(255);
            p[5].body.extend_from_slice(&[0xFC; 255]);
        }),
        "dangling-packet",
    ));

    // ── 거부: continued 플래그·패킷 ──
    t.push(bad("bad/continued-first-audio.ogg", with(|p| p[2].flags |= FLAG_CONTINUED), "continued"));
    t.push(bad("bad/continued-stray.ogg", with(|p| p[4].flags |= FLAG_CONTINUED), "continued"));
    {
        let (mut pages, _) = spanning();
        let i = pages.iter().position(|p| p.flags & FLAG_CONTINUED != 0).unwrap();
        pages[i].flags &= !FLAG_CONTINUED;
        t.push(bad("bad/continued-missing.ogg", render(&pages), "continued"));
    }
    t.push(bad("bad/packet-empty.ogg", with(|p| p[3].push(&[])), "packet"));
    t.push(bad("bad/packet-code3-no-count.ogg", with(|p| p[3].push(&[0xFF])), "packet"));
    t.push(bad("bad/packet-code3-count-0.ogg", with(|p| p[3].push(&[0xFF, 0x00])), "packet"));
    t.push(bad("bad/packet-over-120ms.ogg", with(|p| p[3].push(&[0xFF, 0x07])), "packet"));

    // ── 거부: CELT 전용이 아닌 패킷(TOC config 0~15) ──
    // 기준 스트림의 쪽 3에 20 ms 패킷 하나를 더한 것(granule은 맞춘다). config 15가 경계다(16부터 통과 — `toc-celt-configs`).
    let mode = |toc: u8, samples: u64| {
        with(|p| {
            let mut rng = Lcg(0xB4C0_0008);
            p[3].push(&toc_packet(&mut rng, &[toc], 30));
            p[3..].iter_mut().for_each(|x| x.granule += samples);
        })
    };
    t.push(bad("bad/opus-mode-config-0.ogg", mode(0x00, 480), "opus-mode"));
    t.push(bad("bad/opus-mode-config-9.ogg", mode(0x48, 960), "opus-mode"));
    t.push(bad("bad/opus-mode-config-12.ogg", mode(0x60, 480), "opus-mode"));
    t.push(bad("bad/opus-mode-config-15.ogg", mode(0x7C, 960), "opus-mode"));
    t.push(bad("bad/toc-all-configs.ogg", toc_stream(0..32), "opus-mode"));
    // 실제 ffmpeg 산출물(`-application voip` 16k·12k): 하이브리드(TOC 0x78)·SILK(TOC 0x48) 패킷. 표가 만들지 않는다.
    for file in ["bad/ffmpeg-voip-hybrid.ogg", "bad/ffmpeg-voip-silk.ogg"] {
        t.push(Fx { file, bytes: None, expect: Expect::Bad("opus-mode"), audio: false });
    }

    // ── 거부: 패킷 바이트 한도(한도 + 1바이트) ──
    t.push(bad("bad/packet-size-code0.ogg", sized_stream(&[0xFC], 1277), "packet-size"));
    t.push(bad("bad/packet-size-code1.ogg", sized_stream(&[0xFD], 2552), "packet-size"));
    t.push(bad("bad/packet-size-code2.ogg", sized_stream(&[0xFE], 2554), "packet-size"));
    t.push(bad("bad/packet-size-code3.ogg", sized_stream(&[0xFF, 0x06], 7663), "packet-size"));
    t.push(bad("bad/packet-size-rate-2_5ms.ogg", sized_stream(&[0xE0], 188), "packet-size"));
    t.push(bad("bad/packet-size-rate-120ms.ogg", sized_stream(&[0xE3, 0x30], 9001), "packet-size"));
    {
        // 70,000바이트 패킷 하나(두 쪽에 걸친다. TOC 뒤는 0) — 구조·granule은 맞다
        let mut rng = Lcg(0xB4C0_0007);
        let mut giant = vec![0u8; 70_000];
        giant[0] = 0xFC;
        t.push(bad("bad/packet-size-giant.ogg", stream_of(&[fake_packet(&mut rng, 40), giant, fake_packet(&mut rng, 40)]), "packet-size"));
    }

    // ── 거부: 길이 ──
    t.push(bad("bad/too-long-631s.ogg", long_stream(631 * 48_000), "too-long"));
    t
}

fn manifest_text(table: &[Fx]) -> String {
    let fixtures: Vec<serde_json::Value> = table
        .iter()
        .map(|fx| match &fx.expect {
            Expect::Ok { frames, channels, pre_skip } => {
                let mut v = serde_json::json!({ "file": fx.file, "verdict": "ok", "frames": frames, "channels": channels, "preSkip": pre_skip });
                if *frames > SERVER_MAX_FRAMES {
                    v["serverVerdict"] = "too-long".into();
                }
                v
            }
            Expect::Bad(rule) => {
                let verdict = if *rule == "too-long" { "too-long" } else { "unsupported-format" };
                serde_json::json!({ "file": fx.file, "verdict": verdict, "rule": rule })
            }
        })
        .collect();
    let doc = serde_json::json!({
        "version": 1,
        "serverMaxFrames": SERVER_MAX_FRAMES,
        "engineMaxFrames": MAX_TRACK_FRAMES,
        "fixtures": fixtures,
    });
    serde_json::to_string_pretty(&doc).unwrap() + "\n"
}

/// 시험용 음악 비슷한 신호(2채널 인터리브): 처프 + 화음 + 타악성 잡음. 주기적이지 않아 교차상관의 최대가 하나다.
fn music(frames: usize) -> Vec<f32> {
    let mut rng = Lcg(0x5EED_0001);
    let mut out = Vec::with_capacity(frames * 2);
    let (mut ph1, mut ph2, mut lp) = (0f64, 0f64, 0f32);
    for i in 0..frames {
        let t = i as f64 / 48_000.0;
        let f1 = 180.0 + 900.0 * (t * 0.9).sin().abs();
        let f2 = 2400.0 - 1500.0 * (t * 0.53).cos().abs();
        ph1 += std::f64::consts::TAU * f1 / 48_000.0;
        ph2 += std::f64::consts::TAU * f2 / 48_000.0;
        let chord = (std::f64::consts::TAU * 261.63 * t).sin() + (std::f64::consts::TAU * 329.63 * t).sin() + (std::f64::consts::TAU * 392.0 * t).sin();
        let env = 0.5 + 0.5 * (std::f64::consts::TAU * 0.7 * t).sin();
        let white = (rng.next() as f32 / u32::MAX as f32) * 2.0 - 1.0;
        lp += 0.2 * (white - lp);
        let hit = (-(t % 0.37) * 35.0).exp() as f32;
        let l = 0.22 * ph1.sin() as f32 + 0.07 * (chord * env) as f32 + 0.30 * white * hit + 0.10 * lp;
        let r = 0.22 * ph2.sin() as f32 + 0.07 * (chord * (1.0 - env)) as f32 + 0.25 * white * hit - 0.10 * lp;
        out.push(l);
        out.push(r);
    }
    out
}

fn encode(pcm: &[f32]) -> Vec<u8> {
    let mut enc = OggOpusEncoder::new((pcm.len() / 2) as u64, SERIAL).unwrap();
    // 크기가 제각각인 조각으로 넘긴다(프레임 경계와 무관해야 한다).
    let mut at = 0;
    for n in [2usize, 1918, 7000, 100_000].iter().cycle() {
        if at == pcm.len() {
            break;
        }
        let end = (at + n).min(pcm.len());
        assert_eq!(enc.push(&pcm[at..end]).unwrap(), (end - at) / 2);
        at = end;
    }
    enc.finish().unwrap()
}

/// 공용 fixture 묶음: 합성 fixture·manifest가 표와 같고, 모든 파일의 판정이 기대와 같다. 서버 시험(S1)이 같은
/// `manifest.json`을 읽는다.
#[test]
fn fixtures_match_table() {
    let dir = fixture_dir();
    let bless = std::env::var("BAND_BACKING_FIXTURES_BLESS").as_deref() == Ok("1");
    let mut rewritten = Vec::new();
    let mut write_if_changed = |rel: &str, bytes: &[u8]| {
        let path = dir.join(rel);
        if std::fs::read(&path).ok().as_deref() != Some(bytes) {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, bytes).unwrap();
            rewritten.push(rel.to_string());
        }
    };
    if bless && !dir.join(APP_FILE).exists() {
        // 앱 인코더 fixture는 libopus 빌드에 따라 바이트가 달라질 수 있어 없을 때만 만든다(지우고 다시 만들 수 있다).
        write_if_changed(APP_FILE, &encode(&music(APP_FRAMES as usize)));
    }
    let table = table();
    assert!(table.iter().any(|f| f.file == "ok/app-spanning.ogg"), "{APP_FILE}이 없다 — BAND_BACKING_FIXTURES_BLESS=1로 만들 것");
    for fx in &table {
        let Some(bytes) = &fx.bytes else { continue };
        if bless {
            write_if_changed(fx.file, bytes);
        } else {
            let disk = std::fs::read(dir.join(fx.file)).unwrap_or_else(|e| panic!("{}: {e}", fx.file));
            assert!(&disk == bytes, "{}: 디스크의 fixture가 표와 다르다(BAND_BACKING_FIXTURES_BLESS=1로 다시 쓸 것)", fx.file);
        }
    }
    let manifest = manifest_text(&table);
    if bless {
        write_if_changed("manifest.json", manifest.as_bytes());
    } else {
        let disk = std::fs::read_to_string(dir.join("manifest.json")).expect("manifest.json").replace("\r\n", "\n");
        assert!(disk == manifest, "manifest.json이 표와 다르다(BAND_BACKING_FIXTURES_BLESS=1로 다시 쓸 것)");
    }

    // 판정
    for fx in &table {
        let data = std::fs::read(dir.join(fx.file)).unwrap_or_else(|e| panic!("{}: {e}", fx.file));
        let got = match parse(&data) {
            Ok(s) => Expect::Ok { frames: s.frames(), channels: s.channels(), pre_skip: s.pre_skip() },
            Err(e) => {
                assert_eq!(e.verdict() == "too-long", e == OggError::TooLong);
                Expect::Bad(e.code())
            }
        };
        assert_eq!(got, fx.expect, "{}", fx.file);
        // 서버 한도로 보면: 통과 fixture 가운데 길이가 넘는 것만 too-long, 나머지 판정은 같다.
        let server = OggOpusStem::parse(Arc::from(&data[..]), SERVER_MAX_FRAMES).map(|s| s.frames()).map_err(|e| e.code());
        match &fx.expect {
            Expect::Ok { frames, .. } if *frames > SERVER_MAX_FRAMES => assert_eq!(server, Err("too-long"), "{}", fx.file),
            Expect::Ok { frames, .. } => assert_eq!(server, Ok(*frames), "{}", fx.file),
            Expect::Bad(rule) => assert_eq!(server, Err(*rule), "{}", fx.file),
        }
    }

    // 디렉터리의 파일 = 표의 파일(표에 없는 fixture를 두지 않는다), README가 모든 파일을 설명한다.
    let mut on_disk = Vec::new();
    for sub in ["ok", "bad"] {
        for e in std::fs::read_dir(dir.join(sub)).unwrap() {
            on_disk.push(format!("{sub}/{}", e.unwrap().file_name().to_string_lossy()));
        }
    }
    on_disk.sort();
    let mut listed: Vec<String> = table.iter().map(|f| f.file.to_string()).collect();
    listed.sort();
    assert_eq!(on_disk, listed, "fixtures/backing-ogg의 파일과 표가 다르다");
    let readme = std::fs::read_to_string(dir.join("README.md")).expect("README.md");
    for fx in &table {
        let name = fx.file.split('/').next_back().unwrap();
        assert!(readme.contains(&format!("`{name}`")), "README.md에 {name} 설명이 없다");
    }
    assert!(rewritten.is_empty(), "fixture를 다시 썼다 — git diff를 확인하고 커밋한 뒤 BLESS 없이 다시 돌릴 것: {rewritten:?}");
}

// ───────────────────────── 페이지·TOC·쓰기 ─────────────────────────

/// TOC 길이 계산이 libopus와 같다(모든 TOC 바이트 × 둘째 바이트).
#[test]
fn packet_samples_matches_libopus() {
    for toc in 0..=255u8 {
        assert_eq!(ogg::packet_samples(toc, None).is_some(), toc & 3 != 3, "둘째 바이트가 없는 코드 3만 거부: {toc:#x}");
        for second in 0..=255u8 {
            let lib = opus::packet::get_nb_samples(&[toc, second], 48_000).ok().filter(|&n| n > 0).map(|n| n as u32);
            assert_eq!(ogg::packet_samples(toc, Some(second)), lib, "toc {toc:#x} second {second:#x}");
        }
    }
}

/// 패킷 바이트 한도: 손으로 적은 경계 표와 같고, 길이를 셀 수 있는 TOC에는 늘 한도가 있으며 그 최댓값이 `MAX_PACKET_BYTES`다.
#[test]
fn packet_byte_limit_matches_table() {
    for &(head, max) in SIZE_LIMITS {
        assert_eq!(ogg::packet_byte_limit(head[0], head.get(1).copied()), Some(max), "{head:#x?}");
    }
    let mut top = 0;
    for toc in 0..=255u8 {
        assert_eq!(ogg::packet_byte_limit(toc, None).is_some(), toc & 3 != 3);
        for second in 0..=255u8 {
            let limit = ogg::packet_byte_limit(toc, Some(second));
            assert_eq!(limit.is_some(), ogg::packet_samples(toc, Some(second)).is_some());
            if let Some(n) = limit {
                // 20 ms당 1,500바이트를 넘지 않고, TOC·프레임 수 바이트는 늘 들어간다.
                let samples = ogg::packet_samples(toc, Some(second)).unwrap() as usize;
                assert!(n >= 2 && n * 960 <= samples * 1500, "toc {toc:#x} second {second:#x}: {n}");
                top = top.max(n);
            }
        }
    }
    assert_eq!(top, ogg::MAX_PACKET_BYTES);
}

/// 디코더 버퍼는 파일과 무관한 상수로 묶이고(`memoryBytes`에 더할 값), 실제 인코더 산출물의 패킷은 한도보다 한참 작다.
#[test]
fn decoder_buffers_are_bounded_and_counted() {
    for fx in table().iter().filter(|f| matches!(f.expect, Expect::Ok { .. })) {
        let stem = load(fx.file);
        assert!(stem.max_packet_bytes() <= ogg::MAX_PACKET_BYTES, "{}", fx.file);
        assert!(stem.memory_bytes() >= stem.data().len() + stem.entries().len() * 16, "{}", fx.file);
        let d = StemDecoder::new(stem.clone()).unwrap();
        assert_eq!(d.memory_bytes(), 5760 * 2 * 4 + stem.max_packet_bytes(), "{}", fx.file);
        assert!(d.memory_bytes() <= DECODER_BUFFER_BYTES_MAX);
        if fx.audio {
            eprintln!("decoder_buffers_are_bounded_and_counted {}: 가장 긴 패킷 {}바이트", fx.file, stem.max_packet_bytes());
            assert!(stem.max_packet_bytes() <= 1276, "{}: 20 ms 패킷", fx.file);
        }
    }
    assert_eq!(load("ok/packet-size-limits.ogg").max_packet_bytes(), ogg::MAX_PACKET_BYTES);
    assert_eq!(DECODER_BUFFER_BYTES_MAX, 55_080);
}

#[test]
fn page_roundtrip_and_errors() {
    let mut out = Vec::new();
    let body: Vec<u8> = (0..300u32).map(|i| i as u8).collect();
    ogg::write_page(&mut out, FLAG_EOS, 12_345, 77, 3, &[255, 45], &body);
    let p = ogg::read_page(&out, true).unwrap();
    assert_eq!((p.flags, p.granule, p.serial, p.lacing, p.body, p.len), (FLAG_EOS, 12_345, 77, &[255u8, 45][..], &body[..], out.len()));
    use ogg::PageError as E;
    for cut in 0..out.len() {
        assert_eq!(ogg::read_page(&out[..cut], true).unwrap_err(), E::Truncated, "{cut}바이트로 자름");
    }
    let flip = |i: usize, v: u8| {
        let mut b = out.clone();
        b[i] ^= v;
        ogg::read_page(&b, true).unwrap_err()
    };
    assert_eq!(flip(0, 1), E::Capture);
    assert_eq!(flip(4, 1), E::Version);
    assert_eq!(flip(5, 0x80), E::Flags);
    assert_eq!(flip(6, 1), E::Crc);
    assert_eq!(flip(out.len() - 1, 1), E::Crc);
}

/// 쓰기 규칙(페이지당 패킷 10개, granule, 끝 자르기, EOS)과 색인·패킷 읽기의 왕복.
#[test]
fn writer_output_passes_check_and_reads_back() {
    let mut rng = Lcg(42);
    let packets: Vec<Vec<u8>> = (0..37).map(|_| fake_sized(&mut rng, 1, 700)).collect();
    let frames = 37 * 960 - 500 - 312;
    let mut w = OggOpusWriter::new(2, 312, frames, 5, 0);
    for p in &packets {
        w.push_packet(p).unwrap();
    }
    let data = w.finish().unwrap();
    let stem = parse(&data).unwrap();
    assert_eq!((stem.frames(), stem.channels(), stem.pre_skip(), stem.gain_q8()), (frames, 2, 312, 0));
    assert_eq!(stem.entries().len(), 4, "패킷 37개 = 10 + 10 + 10 + 7");
    assert_eq!(stem.entries().iter().map(|e| e.end).collect::<Vec<_>>(), [9600, 19_200, 28_800, 35_520]);
    assert_eq!(stem.max_packet_bytes(), packets.iter().map(Vec::len).max().unwrap());
    assert_eq!(packets_of(&data).2, packets);
    assert!(stem.memory_bytes() >= data.len());

    // 거부: TOC가 틀린 패킷, 길이를 덮지 못함, 패킷이 너무 많음
    let mut w = OggOpusWriter::new(2, 312, 960, 5, 0);
    assert!(w.push_packet(&[]).is_err());
    assert!(w.push_packet(&[0xFF, 0]).is_err());
    assert!(w.push_packet(&[0xFC; 1277]).is_err(), "바이트 한도를 넘는 패킷");
    assert!(w.push_packet(&[0x78, 1, 2]).is_err() && w.push_packet(&[0x48, 1, 2]).is_err(), "CELT 전용이 아닌 패킷");
    assert!(OggOpusWriter::new(2, 0, 0, 5, 0).finish().is_err(), "길이 0");
    w.push_packet(&packets[0]).unwrap();
    assert!(w.finish().is_err(), "960 + 312 > 960");
    let mut w = OggOpusWriter::new(2, 0, 960, 5, 0);
    w.push_packet(&packets[0]).unwrap();
    w.push_packet(&packets[1]).unwrap();
    assert!(parse(&w.finish().unwrap()).is_ok(), "한 쪽 안에서는 끝 자르기가 패킷 하나를 넘어도 된다(쪽 합보다 작다)");
    let mut w = OggOpusWriter::new(2, 0, 960, 5, 0);
    for p in &packets[..11] {
        w.push_packet(p).unwrap();
    }
    assert!(w.finish().is_err(), "마지막 쪽(패킷 1개)을 통째로 잘라야 하는 길이");
}

// ───────────────────────── 디코드·seek ─────────────────────────

fn load(file: &str) -> Arc<OggOpusStem> {
    let data = std::fs::read(fixture_dir().join(file)).unwrap_or_else(|e| panic!("{file}: {e}"));
    Arc::new(parse(&data).unwrap_or_else(|e| panic!("{file}: {e:?}")))
}

fn decode_all(stem: &Arc<OggOpusStem>) -> Vec<f32> {
    let mut d = StemDecoder::new(stem.clone()).unwrap();
    let mut out = vec![0f32; stem.frames() as usize * 2];
    assert_eq!(d.read(&mut out), stem.frames() as usize);
    assert_eq!(d.position(), stem.frames());
    assert_eq!(d.read(&mut [0.0; 64]), 0, "끝난 뒤에는 0");
    out
}

fn rms_db(a: &[f32], b: &[f32]) -> f32 {
    let e: f64 = a.iter().zip(b).map(|(x, y)| f64::from(x - y).powi(2)).sum::<f64>() / a.len().max(1) as f64;
    (10.0 * e.max(1e-20).log10()) as f32
}

fn max_abs(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| (x - y).abs()).fold(0.0, f32::max)
}

/// `a`(위치 `at`에서 시작한다고 주장하는 2채널 조각)와 기준 `full`의 교차상관이 최대인 지연(프레임, ±`range`).
fn best_lag(a: &[f32], full: &[f32], at: usize, range: i64) -> i64 {
    let n = a.len() / 2;
    let mut best = (f64::MIN, 0);
    for lag in -range..=range {
        let mut dot = 0f64;
        for i in 0..n {
            let j = at as i64 + i as i64 + lag;
            if j >= 0 && (j as usize) < full.len() / 2 {
                dot += f64::from(a[i * 2]) * f64::from(full[j as usize * 2]) + f64::from(a[i * 2 + 1]) * f64::from(full[j as usize * 2 + 1]);
            }
        }
        if dot > best.0 {
            best = (dot, lag);
        }
    }
    best.1
}

/// 앱 인코더: 넣은 소리가 같은 위치에서 나온다(pre-skip·끝 자르기 처리 — 지연 0, 길이 일치).
#[test]
fn encoder_output_decodes_in_place() {
    let frames = 72_345usize; // 프레임 경계가 아닌 길이
    let pcm = music(frames);
    let data = encode(&pcm);
    let stem = Arc::new(parse(&data).unwrap());
    assert_eq!(stem.frames(), frames as u64);
    assert_eq!(stem.channels(), 2);
    let pages = (0..).scan(0usize, |at, _| ogg::read_page(data.get(*at..)?, true).ok().inspect(|p| *at += p.len)).count();
    assert_eq!(pages, 2 + (frames + stem.pre_skip() as usize).div_ceil(9600), "쪽당 패킷 10개(200 ms)");
    let out = decode_all(&stem);
    assert_eq!(best_lag(&out[48_000..96_000], &pcm, 24_000, 480), 0, "디코드 결과가 입력과 같은 위치");
    let db = rms_db(&out, &pcm);
    eprintln!("encoder_output_decodes_in_place: 160k 왕복 오차 RMS {db:.1} dBFS, {} 바이트 / {:.2}초", data.len(), frames as f64 / 48_000.0);
    assert!(db < -25.0, "왕복 오차 {db} dBFS");
    // 길이 규칙: 넘치게·모자라게 넣으면 거부
    let mut e = OggOpusEncoder::new(10, SERIAL).unwrap();
    assert!(e.push(&[0.0; 22]).is_err());
    assert!(e.push(&[0.0; 3]).is_err());
    e.push(&[0.0; 18]).unwrap();
    assert!(e.finish().is_err());
    assert!(OggOpusEncoder::new(0, SERIAL).is_err());
}

/// 말소리 비슷한 신호(2채널 인터리브): 낮은 기본 주파수의 배음열에 느린 포먼트 변화, 음절 사이 쉼, 작은 음량.
fn speech_like(frames: usize) -> Vec<f32> {
    let mut out = Vec::with_capacity(frames * 2);
    let mut ph = 0f64;
    for i in 0..frames {
        let t = i as f64 / 48_000.0;
        let f0 = 110.0 + 25.0 * (std::f64::consts::TAU * 0.8 * t).sin();
        ph += std::f64::consts::TAU * f0 / 48_000.0;
        let formant = 700.0 + 500.0 * (std::f64::consts::TAU * 1.3 * t).sin();
        let voiced: f64 = (1..=24).map(|k| (ph * k as f64).sin() / (1.0 + ((k as f64 * f0 - formant) / 250.0).powi(2))).sum();
        let syllable = if (t % 0.45) < 0.3 { (std::f64::consts::PI * (t % 0.45) / 0.3).sin() } else { 0.0 };
        let s = (0.05 * voiced * syllable) as f32;
        out.push(s);
        out.push(s);
    }
    out
}

/// 앱 인코더(160k, `Application::Audio`)는 어떤 내용에서도 **CELT 전용 패킷**(TOC config 16~31)만 낸다 — 검사기가
/// SILK·하이브리드를 거부하므로(`opus-mode`) 우리 인코더의 산출물이 거부되면 안 된다. libopus는 비트레이트로 모드를 고르고
/// 신호 내용(무음·말소리·모노)은 이 비트레이트에서 모드를 바꾸지 않는다는 것을 내용별로 확인한다.
#[test]
fn encoder_output_is_celt_only() {
    let n = 3 * 48_000usize;
    let mut rng = Lcg(0x5EED_0002);
    let silence = vec![0f32; n * 2];
    let quiet_noise: Vec<f32> = (0..n * 2).map(|_| ((rng.next() as f32 / u32::MAX as f32) * 2.0 - 1.0) * 1e-4).collect();
    let sine: Vec<f32> = (0..n).flat_map(|i| [0.5 * (std::f32::consts::TAU * 440.0 * i as f32 / 48_000.0).sin(); 2]).collect();
    let low_sine: Vec<f32> = (0..n).flat_map(|i| [0.3 * (std::f32::consts::TAU * 60.0 * i as f32 / 48_000.0).sin(); 2]).collect();
    let clicks: Vec<f32> = (0..n).flat_map(|i| [if i % 12_000 == 0 { 0.9 } else { 0.0 }; 2]).collect();
    let full_scale: Vec<f32> = (0..n * 2).map(|_| (rng.next() as f32 / u32::MAX as f32) * 2.0 - 1.0).collect();
    // 무음 → 음악 → 무음 → 말소리(중간에 내용이 바뀌어도 모드가 바뀌지 않는다)
    let mut mixed = vec![0f32; 48_000 * 2];
    mixed.extend(music(48_000));
    mixed.extend(vec![0f32; 48_000 * 2]);
    mixed.extend(speech_like(48_000));
    let cases: [(&str, Vec<f32>); 9] = [
        ("music", music(n)),
        ("speech-like", speech_like(n)),
        ("silence", silence),
        ("quiet-noise", quiet_noise),
        ("sine-440", sine),
        ("sine-60", low_sine),
        ("clicks", clicks),
        ("full-scale-noise", full_scale),
        ("mixed", mixed),
    ];
    for (name, pcm) in &cases {
        let data = encode(pcm);
        let stem = parse(&data).unwrap_or_else(|e| panic!("{name}: 검사기가 우리 인코더 산출물을 거부: {e:?}"));
        assert_eq!(stem.frames(), (pcm.len() / 2) as u64, "{name}");
        let (_, _, packets) = packets_of(&data);
        let mut tocs: Vec<u8> = packets.iter().map(|p| p[0]).collect();
        assert!(tocs.iter().all(|&t| t >> 3 >= 16), "{name}: CELT 전용이 아닌 패킷");
        let longest = packets.iter().map(Vec::len).max().unwrap();
        tocs.sort_unstable();
        tocs.dedup();
        eprintln!("encoder_output_is_celt_only {name}: 패킷 {}개, TOC {tocs:x?}, 가장 긴 패킷 {longest}바이트", packets.len());
        assert!(tocs.iter().all(|&t| t >> 3 == 31 && t & 3 == 0), "{name}: 풀밴드 20 ms 프레임 하나짜리 패킷이 아니다 {tocs:#x?}");
    }
}

/// seek 뒤 위치·오차(설계 5절): 처음부터 디코드한 것과 교차상관 최대가 지연 0, 목표 뒤 첫 20 ms와 그 뒤 구간의 차이가 한도 안.
/// 비트 단위 일치는 요구하지 않는다(pre-roll은 디코더 상태를 수렴시킬 뿐이다).
///
/// SILK·하이브리드 패킷은 이 한도를 못 지킨다(ffmpeg `-application voip` 12k·16k 파일 실측: pre-roll 240 ms에서 첫 20 ms
/// −36.8 ~ −38.7 dBFS, 최대 절대 오차 0.020 ~ 0.025. 480·960 ms로 늘려도 −48 ~ −55 dBFS에서 멈춘다) — 그래서 검사기가
/// CELT 전용만 받는다(`opus-mode`, 설계 2.1절). 그 두 파일은 `bad/ffmpeg-voip-*`에 있다.
///
/// 실측(2026-12-15, CELT 전용 fixture들의 seek 137~338회 가운데 최악, 첫 20 ms RMS / 그 뒤 RMS / 최대 절대 오차):
/// pre-roll 80 ms −31.7 dBFS / −44.1 dBFS / 0.071(`app-stereo` 하나만 잼) — 한도 밖. 160 ms −52.2 / −65.1 / 0.0063. **240 ms −75.4 / −88.8 / 0.00036.**
/// 320 ms −100.5 / −114.0 / 0.00002. 80 ms마다 약 24 dB씩 준다(CELT 밴드 에너지 예측이 20 ms 프레임마다 절반씩 수렴).
#[test]
fn seek_matches_sequential_decode() {
    // 한도(설계 시작값 그대로): 차이 RMS ≤ -50 dBFS, 최대 절대 오차 ≤ 0.01.
    const RMS_LIMIT_DB: f32 = -50.0;
    const MAX_LIMIT: f32 = 0.01;
    let window = 9600usize; // 200 ms
    for fx in table().iter().filter(|f| f.audio) {
        let stem = load(fx.file);
        let full = decode_all(&stem);
        assert!(full.iter().all(|s| s.is_finite()));
        let frames = stem.frames() as usize;
        let mut rng = StdRng::seed_from_u64(0x5EE4_0001);
        let mut targets: Vec<usize> = vec![0, 1, 311, 312, 959, 960, 961, 3839, 3840, 3841, 4800, 9599, 9600, 9601, frames - 1, frames - 500, frames - window];
        targets.extend(stem.entries().iter().flat_map(|e| [e.end as usize - 313, e.end as usize - 312, e.end as usize - 311]).filter(|&t| t < frames));
        targets.extend((0..120).map(|_| rng.gen_range(0..frames)));
        let mut d = StemDecoder::new(stem.clone()).unwrap();
        let (mut worst_head, mut worst_tail, mut worst_abs) = (f32::MIN, f32::MIN, 0f32);
        let mut lag_checked = 0;
        for &t in &targets {
            d.seek(t as u64);
            assert_eq!(d.position(), t as u64);
            let n = window.min(frames - t);
            let mut got = vec![0f32; n * 2];
            assert_eq!(d.read(&mut got), n, "{} seek {t}", fx.file);
            let want = &full[t * 2..(t + n) * 2];
            let head = n.min(960);
            worst_head = worst_head.max(rms_db(&got[..head * 2], &want[..head * 2]));
            if n > head {
                worst_tail = worst_tail.max(rms_db(&got[head * 2..], &want[head * 2..]));
            }
            worst_abs = worst_abs.max(max_abs(&got, want));
            let energy: f32 = got.iter().map(|s| s * s).sum::<f32>() / got.len() as f32;
            if n == window && energy > 1e-5 {
                assert_eq!(best_lag(&got, &full, t, 240), 0, "{} seek {t}: 위치가 어긋남", fx.file);
                lag_checked += 1;
            }
        }
        eprintln!(
            "seek_matches_sequential_decode {}: seek {}회(지연 확인 {lag_checked}) — 첫 20 ms RMS {worst_head:.1} dBFS, 그 뒤 {worst_tail:.1} dBFS, 최대 절대 오차 {worst_abs:.5}",
            fx.file,
            targets.len()
        );
        assert!(lag_checked > 100, "{}: 지연을 확인한 seek가 너무 적다", fx.file);
        assert!(worst_head <= RMS_LIMIT_DB && worst_tail <= RMS_LIMIT_DB, "{}: RMS {worst_head} / {worst_tail} dBFS", fx.file);
        assert!(worst_abs <= MAX_LIMIT, "{}: 최대 절대 오차 {worst_abs}", fx.file);
    }
}

/// 처음부터 센 패킷 위치(원시 위치)의 표: (패킷 자리, 시작 원시 위치, 길이).
fn packet_map(stem: &OggOpusStem) -> Vec<(PacketCursor, u64, u64)> {
    let mut cur = stem.entries()[0].start;
    let mut scratch = vec![0u8; stem.max_packet_bytes()];
    let mut raw = 0;
    let mut map = Vec::new();
    loop {
        let at = cur;
        let Some(p) = ogg::next_packet(stem.data(), &mut cur, &mut scratch) else { break };
        let n = toc_samples(p);
        map.push((at, raw, n));
        raw += n;
    }
    map
}

/// 색인이 맞다: 묶음의 끝이 처음부터 센 패킷 경계와 같고, seek가 고른 시작 패킷이 "목표 − pre-roll이 든 패킷"이다.
fn check_index(stem: &Arc<OggOpusStem>, targets: &[u64]) {
    let map = packet_map(stem);
    let total: u64 = map.iter().map(|m| m.2).sum();
    let last = stem.entries().last().unwrap();
    assert_eq!(last.end, total, "마지막 묶음 끝 = 패킷 길이 합");
    assert!(stem.frames() + u64::from(stem.pre_skip()) <= total, "끝 자르기");
    let mut prev_end = 0;
    for e in stem.entries() {
        assert!(e.end > prev_end, "묶음 끝은 늘어난다");
        let first = map.iter().find(|m| m.1 == prev_end).expect("묶음은 패킷 경계에서 시작한다");
        // 자리 표기는 둘일 수 있다(쪽 끝 = 다음 쪽 첫 세그먼트, 빈 쪽을 건너뜀) — 읽고 난 다음 자리로 비교한다.
        let mut scratch = vec![0u8; stem.max_packet_bytes()];
        let (mut a, mut b) = (first.0, e.start);
        assert!(ogg::next_packet(stem.data(), &mut a, &mut scratch).is_some() && ogg::next_packet(stem.data(), &mut b, &mut scratch).is_some());
        assert_eq!(a, b, "묶음 시작 자리 = 그 위치의 패킷이 시작하는 자리");
        prev_end = e.end;
    }
    let mut d = StemDecoder::new(stem.clone()).unwrap();
    for &t in targets {
        let t = t.min(stem.frames());
        d.seek(t);
        let from = (t + u64::from(stem.pre_skip())).saturating_sub(PRE_ROLL);
        let want = map.iter().rev().find(|m| m.1 <= from).unwrap();
        assert_eq!(d.raw_next(), want.1, "seek {t}: 시작 패킷");
        assert!(from < want.1 + want.2, "seek {t}: 목표 − pre-roll이 시작 패킷 안에 있다");
    }
}

#[test]
fn index_agrees_with_sequential_packet_count() {
    for fx in table().iter().filter(|f| matches!(f.expect, Expect::Ok { .. })) {
        let stem = load(fx.file);
        let mut rng = StdRng::seed_from_u64(7);
        let mut targets: Vec<u64> = (0..200).map(|_| rng.gen_range(0..=stem.frames())).collect();
        targets.extend([0, 1, stem.frames().saturating_sub(1), stem.frames(), stem.frames() + 99]);
        check_index(&stem, &targets);
    }
}

/// 조각 크기와 무관하게 같은 샘플이 나온다(비트 단위 — 같은 디코드 경로).
#[test]
fn chunked_read_equals_whole_read() {
    let stem = load("ok/app-spanning.ogg");
    let full = decode_all(&stem);
    let mut d = StemDecoder::new(stem.clone()).unwrap();
    let mut got = Vec::new();
    let mut buf = [0f32; 2 * 4096];
    for n in [1usize, 7, 128, 441, 960, 961, 4096, 3].iter().cycle() {
        let k = d.read(&mut buf[..n * 2]);
        got.extend_from_slice(&buf[..k * 2]);
        if k < *n {
            break;
        }
    }
    assert!(got == full);
    // 같은 자리로 다시 seek하면 같은 샘플(seek끼리는 비트 단위로 같다 — 늦은 입장한 두 기기)
    let mut a = vec![0f32; 2 * 5000];
    let mut b = a.clone();
    d.seek(33_333);
    d.read(&mut a);
    d.seek(70_000);
    d.read(&mut b);
    d.seek(33_333);
    d.read(&mut b);
    assert!(a == b);
}

/// `OpusHead` 출력 이득(Q7.8 dB)을 곱한다.
#[test]
fn output_gain_is_applied() {
    let gained = load("ok/app-gain-minus6db.ogg");
    assert_eq!(gained.gain_q8(), -1536);
    // 같은 패킷, 이득 0
    let (_, tags, packets) = packets_of(gained.data());
    let (mut pages, _) = paginate(&head_packet(2, PRE, 0), &tags, &packets, &[255]);
    pages.last_mut().unwrap().granule = u64::from(PRE) + gained.frames();
    let plain = Arc::new(parse(&render(&pages)).unwrap());
    let (a, b) = (decode_all(&gained), decode_all(&plain));
    let k = 10f32.powf(-6.0 / 20.0);
    assert!(b.iter().map(|s| s * s).sum::<f32>() > 100.0, "기준이 무음이면 안 된다");
    for (x, y) in a.iter().zip(&b) {
        assert!((x - y * k).abs() <= 1e-6, "{x} vs {y} × {k}");
    }
}

/// 디코더는 만든 뒤 할당하지 않는다(`seek`·`read` — 쪽을 넘는 패킷의 이어 붙이기 포함). Rust 할당만 센다(libopus의 C
/// `malloc`은 안 잡힌다 — 디코더 상태는 생성 때 한 번 잡는다).
#[test]
fn decoder_seek_and_read_do_not_allocate() {
    for file in ["ok/app-spanning.ogg", "ok/ffmpeg-stereo.ogg", "ok/toc-celt-configs.ogg", "ok/packet-size-limits.ogg"] {
        let stem = load(file);
        let mut d = StemDecoder::new(stem.clone()).unwrap();
        let mut buf = vec![0f32; 2 * 4096];
        let frames = stem.frames();
        let before = super::alloc_probe::count();
        let mut total = 0u64;
        for t in [0, frames / 3, frames - 1, 5, frames / 2, frames + 10, 0] {
            d.seek(t);
            total += d.read(&mut buf) as u64;
        }
        while d.read(&mut buf) > 0 {}
        let allocs = super::alloc_probe::count() - before;
        assert!(total > 0);
        assert_eq!(allocs, 0, "{file}: seek·read 중 할당 {allocs}회");
    }
}

/// 1채널 파일은 양쪽에 같은 소리로 나온다.
#[test]
fn mono_file_decodes_to_both_channels() {
    let stem = load("ok/ffmpeg-mono.ogg");
    assert_eq!(stem.channels(), 1);
    let out = decode_all(&stem);
    assert!(out.as_chunks::<2>().0.iter().all(|f| f[0] == f[1]));
    assert!(out.iter().map(|s| s * s).sum::<f32>() > 100.0);
}

/// 길이 한도는 인자다: 서버 한도로는 `long-600_6s`가 too-long, 엔진 한도로는 통과. 긴 색인에서도 seek가 맞다.
#[test]
fn length_limits_and_long_index() {
    let dir = fixture_dir();
    let at_limit = std::fs::read(dir.join("ok/limit-600_5s.ogg")).unwrap();
    let over = std::fs::read(dir.join("ok/long-600_6s.ogg")).unwrap();
    assert_eq!(OggOpusStem::parse(Arc::from(&at_limit[..]), SERVER_MAX_FRAMES).unwrap().frames(), SERVER_MAX_FRAMES);
    assert_eq!(OggOpusStem::parse(Arc::from(&at_limit[..]), SERVER_MAX_FRAMES - 1).unwrap_err(), OggError::TooLong);
    assert_eq!(OggOpusStem::parse(Arc::from(&over[..]), SERVER_MAX_FRAMES).unwrap_err(), OggError::TooLong);
    let stem = Arc::new(parse(&over).unwrap());
    assert_eq!(stem.entries().len(), 5005usize.div_ceil(255));
    let mut d = StemDecoder::new(stem.clone()).unwrap();
    let mut buf = vec![1f32; 2 * 20_000];
    d.seek(stem.frames() - 10_000);
    assert_eq!(d.read(&mut buf), 10_000, "끝까지만");
    assert!(buf[..20_000].iter().all(|s| s.is_finite()));
    assert!(buf[20_000..].iter().all(|&s| s == 1.0), "채우지 않은 뒤쪽은 건드리지 않는다");
}

// ───────────────────────── 퍼징 ─────────────────────────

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

/// 아무 바이트나 넣어도: panic 없음, 끝남. 통과한 것은 색인이 처음부터 센 것과 같고, 끝까지 디코드·seek해도 유한한 샘플이
/// 곡 길이만큼 나온다. 통과했으면 true.
fn check_any(data: &[u8], rng: &mut StdRng) -> bool {
    let stem = match parse(data) {
        Ok(s) => Arc::new(s),
        Err(e) => {
            assert!(!e.code().is_empty());
            return false;
        }
    };
    assert!((1..=MAX_TRACK_FRAMES).contains(&stem.frames()));
    assert!(stem.gain_q8().abs() <= MAX_GAIN_Q8 && stem.max_packet_bytes() <= ogg::MAX_PACKET_BYTES);
    let targets: Vec<u64> = (0..4).map(|_| rng.gen_range(0..=stem.frames())).collect();
    check_index(&stem, &targets);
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
    for t in targets {
        d.seek(t);
        let n = d.read(&mut buf);
        assert_eq!(n as u64, (stem.frames() - t).min(4000));
        assert!(buf[..n * 2].iter().all(|s| s.is_finite()));
    }
    true
}

/// 무작위로 만든 **올바른** 스트림(패킷 길이·TOC·쪽 나누기·pre-skip·끝 자르기 무작위).
fn random_valid(rng: &mut StdRng) -> Vec<P> {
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
                let frame = ogg::packet_samples(p[0] & !3, None).unwrap();
                p[1] = (p[1] & 0xC0) | rng.gen_range(1..=(5760 / frame).min(48)) as u8;
            }
            // 바이트 한도 안으로 자른다(긴 패킷은 한도에 딱 맞게 된다).
            p.truncate(ogg::packet_byte_limit(p[0], p.get(1).copied()).unwrap());
            p
        })
        .collect();
    let limits: Vec<usize> = (0..rng.gen_range(1..5)).map(|_| if rng.gen_bool(0.5) { rng.gen_range(1..6) } else { rng.gen_range(1..256) }).collect();
    let channels = rng.gen_range(1..=2);
    let (mut pages, last_sum) = paginate(&head_packet(channels, 0, 0), &tags_packet(), &packets, &limits);
    let last = pages.last_mut().unwrap();
    last.granule -= rng.gen_range(0..last_sum);
    // pre-skip은 마지막 granule 미만(곡 길이 ≥ 1 — 끝 자르기가 마지막 쪽 합보다 작으므로 마지막 granule ≥ 1)
    let pre_skip = if rng.gen_bool(0.5) { 312 } else { rng.gen::<u16>() }.min((last.granule - 1).min(u64::from(u16::MAX)) as u16);
    pages[0] = P::of(FLAG_BOS, 0, &[head_packet(channels, pre_skip, rng.gen_range(-MAX_GAIN_Q8..=MAX_GAIN_Q8))]);
    pages
}

fn mutate_pages(pages: &mut Vec<P>, rng: &mut StdRng) {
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

fn mutate_bytes(bytes: &mut Vec<u8>, rng: &mut StdRng) {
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
        while let Some(Ok(len)) = bytes.get(at..).map(|b| ogg::read_page(b, false).map(|p| p.len)) {
            recrc(bytes, at);
            at += len;
        }
    }
}

fn fuzz(seed: u64, n: usize) {
    let mut rng = StdRng::seed_from_u64(seed);
    let (mut valid, mut accepted_mutants, mut rejected) = (0usize, 0usize, 0usize);
    for i in 0..n {
        let pages = random_valid(&mut rng);
        if i % 4 == 0 {
            assert!(check_any(&render(&pages), &mut rng), "seed {seed:#x} 반복 {i}: 올바른 스트림을 거부");
            valid += 1;
            continue;
        }
        let mut pages = pages;
        for _ in 0..rng.gen_range(0..3) {
            mutate_pages(&mut pages, &mut rng);
            if pages.is_empty() {
                break;
            }
        }
        let mut bytes = render(&pages);
        for _ in 0..rng.gen_range(0..3) {
            mutate_bytes(&mut bytes, &mut rng);
        }
        if rng.gen_range(0..20) == 0 {
            bytes = (0..rng.gen_range(0..600)).map(|_| rng.gen()).collect();
            if rng.gen_bool(0.5) && bytes.len() >= 4 {
                bytes[..4].copy_from_slice(b"OggS");
            }
        }
        if check_any(&bytes, &mut rng) {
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
        fuzz(0x0660_0000 + s, iters(1500));
    }
}

#[test]
#[ignore = "긴 퍼징: BAND_FUZZ_LONG=1 cargo test -p band-dsp --release --lib backing::tests::fuzz -- --ignored"]
fn fuzz_ogg_parser_and_decoder_long() {
    if !long_enabled("fuzz_ogg_parser_and_decoder_long") {
        return;
    }
    for s in 0..16u64 {
        fuzz(0x0660_1000 + s, iters(200_000));
    }
}

/// 변이마다 판정이 하나로 정해진다: 기준 스트림의 한 군데만 고친 것은 표의 사유로 거부된다(표와 별개로, 거부 사유가
/// 앞선 검사에 가려지지 않는지 본다 — 서버 검사기가 같은 순서를 따를 필요는 없고 verdict만 같으면 된다).
#[test]
fn every_error_code_has_a_fixture() {
    let mut codes: Vec<&str> = table().iter().filter_map(|f| if let Expect::Bad(r) = f.expect { Some(r) } else { None }).collect();
    codes.sort_unstable();
    codes.dedup();
    let all = [
        "bos",
        "capture",
        "channels",
        "continued",
        "crc",
        "dangling-packet",
        "end-trim",
        "eos",
        "granule",
        "header-granule",
        "mapping",
        "no-audio",
        "no-eos",
        "opus-head",
        "opus-mode",
        "opus-tags",
        "output-gain",
        "packet",
        "packet-size",
        "page-flags",
        "page-version",
        "pre-skip",
        "serial",
        "too-long",
        "trailing-bytes",
        "truncated",
        "zero-length",
    ];
    assert_eq!(codes, all, "거부 사유마다 fixture가 하나 이상 있어야 한다");
}
