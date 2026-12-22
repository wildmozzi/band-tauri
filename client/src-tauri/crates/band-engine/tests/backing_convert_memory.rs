//! 올릴 파일 변환의 메모리 정점(P2-38 C1b, 설계 1.5절 표): 이 시험 실행 파일 전체의 힙을 세는 할당자를 걸고, 변환
//! (`begin` → `finish`) 동안 늘어난 정점을 잰다. 시험이 들고 있는 원본 사본은 기준에 들어 있다(앱에서는 웹뷰가 들고 있다) —
//! 잰 값 = 엔진이 받은 원본 + 해독·리샘플·인코드 작업 + 결과 Ogg. libopus(C)의 상태 수십 KB는 세지 않는다.
//!
//! 보통 실행은 2분 mp3(시험 때 이어 붙여 만든다)로 상한을 지키고, 10분·실제 파일은 수동(`BAND_CONVERT_MEDIA`).

#[path = "support/convert.rs"]
mod convert;

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

use band_engine::testing::engine::backing::Backing;
use convert::{convert, long_mp3};

struct Peak;

static NOW: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Peak {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let p = unsafe { System.alloc(l) };
        if !p.is_null() {
            let now = NOW.fetch_add(l.size(), Ordering::Relaxed) + l.size();
            PEAK.fetch_max(now, Ordering::Relaxed);
        }
        p
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        unsafe { System.dealloc(p, l) };
        NOW.fetch_sub(l.size(), Ordering::Relaxed);
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, new: usize) -> *mut u8 {
        let q = unsafe { System.realloc(p, l, new) };
        if !q.is_null() {
            if new >= l.size() {
                let now = NOW.fetch_add(new - l.size(), Ordering::Relaxed) + new - l.size();
                PEAK.fetch_max(now, Ordering::Relaxed);
            } else {
                NOW.fetch_sub(l.size() - new, Ordering::Relaxed);
            }
        }
        q
    }
}

#[global_allocator]
static GLOBAL: Peak = Peak;

/// 변환 하나의 (정점 증가 MB, 결과 바이트, 걸린 초).
fn measure(bytes: &[u8]) -> (f64, usize, f64) {
    let b = Backing::default();
    let base = NOW.load(Ordering::Relaxed);
    PEAK.store(base, Ordering::Relaxed);
    let t0 = Instant::now();
    let (_, ogg) = convert(&b, bytes).expect("변환");
    let secs = t0.elapsed().as_secs_f64();
    let peak = PEAK.load(Ordering::Relaxed) - base;
    (peak as f64 / 1048576.0, ogg.len(), secs)
}

/// 2분 mp3(128k, 약 1.9 MB): 정점이 원본 + 결과 + 16 MB 안. 웹뷰 변환은 같은 길이에서 수백 MB였다.
#[test]
fn two_minute_mp3_peak_is_small() {
    let src = long_mp3(120.0);
    let (mb, out, secs) = measure(&src);
    let src_mb = src.len() as f64 / 1048576.0;
    println!("2분 mp3: 원본 {src_mb:.1} MB, 결과 {:.1} MB, 정점 증가 {mb:.1} MB, {secs:.1}초", out as f64 / 1048576.0);
    assert!(mb < src_mb + out as f64 / 1048576.0 + 16.0, "정점 {mb:.1} MB");
}

/// 10분 파일들의 정점·속도(PR 수치): `BAND_CONVERT_MEDIA=<폴더>`의 파일을 모두, 없으면 이어 붙인 10분 mp3 하나.
#[test]
#[ignore = "측정: cargo test --release --test backing_convert_memory ten_minute -- --ignored --nocapture"]
fn ten_minute_files_peak_and_speed() {
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    if let Ok(dir) = std::env::var("BAND_CONVERT_MEDIA") {
        let mut paths: Vec<_> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()).collect();
        paths.sort();
        for p in paths {
            files.push((p.file_name().unwrap().to_string_lossy().into_owned(), std::fs::read(&p).unwrap()));
        }
    } else {
        files.push(("이어 붙인 mp3 128k 10분".into(), long_mp3(600.0)));
    }
    for (name, bytes) in files {
        if bytes.len() > 50 * 1024 * 1024 {
            println!("{name}: 원본 {:.1} MB — 50 MB 한도로 거부(측정 생략)", bytes.len() as f64 / 1048576.0);
            continue;
        }
        let b = Backing::default();
        let base = NOW.load(Ordering::Relaxed);
        PEAK.store(base, Ordering::Relaxed);
        let t0 = Instant::now();
        match convert(&b, &bytes) {
            Ok((probe, ogg)) => {
                let secs = t0.elapsed().as_secs_f64();
                let peak = (PEAK.load(Ordering::Relaxed) - base) as f64 / 1048576.0;
                let len = probe.duration_frames.unwrap_or(0) as f64 / 48_000.0;
                println!(
                    "{name}: {} {} {} Hz {}채널, 원본 {:.1} MB → 결과 {:.1} MB, 정점 증가 {peak:.1} MB, {secs:.1}초(실시간의 {:.0}배)",
                    probe.container,
                    probe.codec,
                    probe.sample_rate,
                    probe.channels,
                    bytes.len() as f64 / 1048576.0,
                    ogg.len() as f64 / 1048576.0,
                    len / secs.max(1e-9)
                );
            }
            Err(e) => println!("{name}: 거부 {e}"),
        }
    }
}
