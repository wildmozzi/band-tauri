//! 제품의 올릴 파일 변환 작업자 경로(PR #306 재리뷰 L-b): **앱 실행 파일**을 엔진과 같은 인자로 띄우면 창·Tauri 없이 작업자로
//! 돌아 변환 결과를 돌려주는지 본다. `main.rs`의 분기가 빠지거나 인자가 어긋나면 모든 변환이 "변환기가 멈췄습니다"가 되는데,
//! 엔진 시험은 시험용 작업자(`band-convert-worker`)·같은 프로세스 작업자만 써서 잡지 못한다.
//!
//! 틀 약속은 `band-engine/src/engine/backing/convert/proto.rs`와 같다(여기서는 일부러 따로 적는다 — 앱 쪽에서 본 바이트 계약).

use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use band_engine::manager::CONVERT_WORKER_ARG;

/// 0.5초 48 kHz 스테레오 16비트 WAV.
fn wav() -> Vec<u8> {
    let frames = 24_000usize;
    let pcm: Vec<u8> = (0..frames * 2).flat_map(|i| (((i as f32 * 0.01).sin() * 6000.0) as i16).to_le_bytes()).collect();
    let mut w = Vec::new();
    w.extend_from_slice(b"RIFF");
    w.extend_from_slice(&(36 + pcm.len() as u32).to_le_bytes());
    w.extend_from_slice(b"WAVEfmt ");
    w.extend_from_slice(&16u32.to_le_bytes());
    w.extend_from_slice(&1u16.to_le_bytes());
    w.extend_from_slice(&2u16.to_le_bytes());
    w.extend_from_slice(&48_000u32.to_le_bytes());
    w.extend_from_slice(&(48_000u32 * 4).to_le_bytes());
    w.extend_from_slice(&4u16.to_le_bytes());
    w.extend_from_slice(&16u16.to_le_bytes());
    w.extend_from_slice(b"data");
    w.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
    w.extend_from_slice(&pcm);
    w
}

fn frame(r: &mut impl Read) -> Option<(u8, Vec<u8>)> {
    let mut head = [0u8; 5];
    r.read_exact(&mut head).ok()?;
    let mut body = vec![0u8; u32::from_le_bytes([head[1], head[2], head[3], head[4]]) as usize];
    r.read_exact(&mut body).ok()?;
    Some((head[0], body))
}

/// 작업자 쪽 대화: 원본 → 열기 응답 → 시작 → 결과. 열기 응답과 결과 Ogg.
fn talk(mut input: impl Write, mut output: impl Read) -> Result<(String, Vec<u8>), String> {
    let src = wav();
    input.write_all(&(src.len() as u64).to_le_bytes()).map_err(|e| e.to_string())?;
    input.write_all(&src).map_err(|e| e.to_string())?;
    let (kind, probe) = frame(&mut output).ok_or("열기 응답 없이 끝났다")?;
    let probe = String::from_utf8_lossy(&probe).into_owned();
    if kind != b'P' {
        return Err(probe);
    }
    input.write_all(b"S").map_err(|e| e.to_string())?;
    drop(input);
    loop {
        match frame(&mut output).ok_or("결과 없이 끝났다")? {
            (b'G', _) => continue,
            (b'D', ogg) => return Ok((probe, ogg)),
            (k, body) => return Err(format!("{}: {}", k as char, String::from_utf8_lossy(&body))),
        }
    }
}

#[test]
fn app_executable_runs_as_convert_worker() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_band"))
        .arg(CONVERT_WORKER_ARG)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("앱 실행 파일");
    let (input, output) = (child.stdin.take().unwrap(), child.stdout.take().unwrap());
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || tx.send(talk(input, output)));
    // 분기가 빠지면 앱이 창을 띄우고 기다린다 — 매달리지 않고 실패하게 시간을 둔다
    let Ok(answer) = rx.recv_timeout(Duration::from_secs(60)) else {
        let _ = child.kill();
        panic!("앱 실행 파일이 작업자로 답하지 않는다(main.rs의 {CONVERT_WORKER_ARG} 분기?)");
    };
    let (probe, ogg) = answer.unwrap_or_else(|e| panic!("{e}"));
    assert!(probe.contains("\"channels\":2") && probe.contains("\"durationFrames\":24000"), "{probe}");
    assert_eq!(&ogg[..4], b"OggS");
    let t0 = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().unwrap() {
            break s;
        }
        assert!(t0.elapsed() < Duration::from_secs(10), "결과를 준 뒤 끝나지 않는다");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert!(status.success(), "{status:?}");
}
