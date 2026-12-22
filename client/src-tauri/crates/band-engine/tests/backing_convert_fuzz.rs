//! 올릴 파일 해독 퍼징(PR #306 리뷰 M1): `fixtures/backing-convert/`의 파일과 시험이 만든 WAV를 무작위로 망가뜨려
//! 작업자 쪽 전체(열기 → 해독 → 다운믹스 → 리샘플 → 인코드, `testing::engine::backing::convert::convert_bytes`)를 이 스레드에서
//! 돌린다. 판정: panic 없음, 끝남(에러는 괜찮다). 제품은 해독을 자식 프로세스에서 하므로 panic이 앱을 끝내지는 않지만, 그래도
//! 그 파일은 올릴 수 없다 — Symphonia를 올릴 때 이 시험이 회귀를 잡는다.
//!
//! 기본 `cargo test`는 짧게 돈다(`BAND_FUZZ_ITERS`, 기본 fixture마다 12개). 긴 판:
//! `BAND_FUZZ_LONG=1 cargo test -p band-engine --release --test backing_convert_fuzz -- --ignored`(기본 fixture마다 300개).

#[path = "support/convert.rs"]
mod convert;

use band_engine::testing::engine::backing::convert::convert_bytes;
use convert::{fixture, wav};
use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};

const FIXTURES: [&str; 11] = [
    "tone.mp3",
    "tone-raw.mp3",
    "tone.flac",
    "tone-51.flac",
    "tone.ogg",
    "tone.opus",
    "tone-aac.m4a",
    "tone-aac-22k.m4a",
    "tone-aac-51.m4a",
    "tone-alac.m4a",
    "tone-alac-51.m4a",
];

fn iters(default: usize) -> usize {
    std::env::var("BAND_FUZZ_ITERS").ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

/// 원본 하나를 망가뜨린다: 덮어쓰기·비트 뒤집기·0xFF 채우기(파일 전체 또는 앞 4 KiB 머리만)·자르기.
fn mutate(rng: &mut StdRng, src: &[u8]) -> Vec<u8> {
    let mut b = src.to_vec();
    let head_only = rng.gen_bool(0.5);
    for _ in 0..rng.gen_range(1..=8) {
        let span = if head_only { b.len().min(4096) } else { b.len() };
        let at = rng.gen_range(0..span);
        match rng.gen_range(0..4) {
            0 => {
                let n = rng.gen_range(1..=16).min(b.len() - at);
                rng.fill(&mut b[at..at + n]);
            }
            1 => b[at] ^= 1 << rng.gen_range(0..8),
            2 => {
                let n = rng.gen_range(1..=64).min(b.len() - at);
                b[at..at + n].fill(0xFF);
            }
            _ => b.truncate(at.max(1)),
        }
        if b.is_empty() {
            break;
        }
    }
    b
}

fn sources() -> Vec<(String, Vec<u8>)> {
    let mut v: Vec<_> = FIXTURES.iter().map(|n| (n.to_string(), fixture(n))).collect();
    v.push(("wav 24비트 5.1".into(), wav(44_100, 6, 24, 22_050, 0x3F, None, |i, c| ((i + c) as f32 * 0.01).sin() * 0.5)));
    v.push(("wav float 모노".into(), wav(32_000, 1, 32, 16_000, 0, None, |i, _| (i as f32 * 0.02).sin() * 0.5)));
    v
}

fn run(per_source: usize, seed: u64) {
    let mut failures = Vec::new();
    let mut outcomes = (0usize, 0usize);
    for (k, (name, src)) in sources().into_iter().enumerate() {
        let mut rng = StdRng::seed_from_u64(seed ^ (k as u64) << 32);
        for i in 0..per_source {
            let bytes = mutate(&mut rng, &src);
            match std::panic::catch_unwind(|| convert_bytes(bytes)) {
                Ok(Ok(_)) => outcomes.0 += 1,
                Ok(Err(_)) => outcomes.1 += 1,
                Err(p) => {
                    let msg = p.downcast_ref::<String>().cloned().or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string())).unwrap_or_default();
                    failures.push(format!("{name} #{i} (시드 {seed}): {msg}"));
                }
            }
        }
    }
    eprintln!("퍼징: 변환됨 {} · 거부 {} · panic {}", outcomes.0, outcomes.1, failures.len());
    assert!(failures.is_empty(), "해독기 panic:\n{}", failures.join("\n"));
}

#[test]
fn fuzz_convert_short() {
    run(iters(12), 0xC1B0_0306);
}

/// 긴 판은 `BAND_FUZZ_LONG=1`일 때만(CI realtime 잡이 `#[ignore]`를 모두 돌린다 — band-dsp `fuzz_parsers`와 같은 가드).
#[test]
#[ignore = "긴 판: BAND_FUZZ_LONG=1 cargo test -p band-engine --release --test backing_convert_fuzz -- --ignored"]
fn fuzz_convert_long() {
    if std::env::var_os("BAND_FUZZ_LONG").is_none_or(|v| v != "1") {
        eprintln!("fuzz_convert_long: BAND_FUZZ_LONG=1이 아니라 건너뜀");
        return;
    }
    let seed = std::env::var("BAND_FUZZ_SEED").ok().and_then(|v| v.parse().ok()).unwrap_or(0xC1B0_1306);
    run(iters(300), seed);
}
