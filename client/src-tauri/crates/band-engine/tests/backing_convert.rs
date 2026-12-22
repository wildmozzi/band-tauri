//! 올릴 파일 변환(P2-38 C1b, 설계 backing-track-design.md 1.5절): 형식마다 fixture(`fixtures/backing-convert/`, 1.5초·0.5초)를
//! 엔진 변환 커맨드 순서대로 돌려 결과가 엔진 검사기를 통과하고 길이·채널·소리 위치가 맞는지 본다. 긴 파일은 시험 때 만든다.
//! 실제 HE-AAC 파일 확인은 `real_he_aac_files_decode_to_the_end`(파일을 저장소에 넣지 않는다 — `BAND_HEAAC_DIR`).

#[path = "support/convert.rs"]
mod convert;

use band_engine::testing::engine::backing::types::BackingConvertState;
use band_engine::testing::engine::backing::Backing;
use convert::{convert, decode, fixture, long_mp3, receive_and_open, wait_finished, wav};

/// 왼쪽·오른쪽 최대 크기.
fn peaks(pcm: &[f32]) -> (f32, f32) {
    pcm.chunks(2).fold((0f32, 0f32), |(l, r), f| (l.max(f[0].abs()), r.max(f[1].abs())))
}

/// 결과 길이가 `seconds`(48 kHz)에서 `slack` 프레임 안.
fn assert_len(name: &str, pcm: &[f32], seconds: f64, slack: usize) {
    let want = (seconds * 48_000.0).round() as i64;
    let got = (pcm.len() / 2) as i64;
    assert!((got - want).unsigned_abs() as usize <= slack, "{name}: 길이 {got} (기대 {want} ± {slack})");
}

/// 440 Hz 사인(진폭 약 0.125 = ffmpeg `sine` 기본)이 왼쪽에만, 오른쪽은 무음인 스테레오 fixture.
#[test]
fn every_stereo_format_converts_with_left_only_tone() {
    // (파일, 컨테이너, 코덱, 원본 레이트, 길이 여유 프레임 — 손실 코덱의 인코더 지연·끝 채움)
    let cases = [
        ("tone.mp3", "mp3", "mp3", 44_100, 0),
        ("tone.flac", "flac", "flac", 44_100, 0),
        ("tone.ogg", "ogg", "vorbis", 44_100, 0),
        ("tone.opus", "ogg", "opus", 48_000, 0),
        // Symphonia MP4는 편집 목록을 읽지 않아 AAC 인코더 지연(1024샘플)·끝 채움이 남는다
        ("tone-aac.m4a", "isomp4", "aac", 44_100, 2_400),
        ("tone-alac.m4a", "isomp4", "alac", 44_100, 0),
    ];
    let b = Backing::default();
    for (name, container, codec, rate, slack) in cases {
        let (probe, ogg) = convert(&b, &fixture(name)).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!((probe.container.as_str(), probe.codec.as_str(), probe.sample_rate, probe.channels), (container, codec, rate, 2), "{name}");
        assert_eq!(probe.warning, None, "{name}");
        let pcm = decode(ogg);
        assert_len(name, &pcm, 1.5, slack.max(30));
        let (l, r) = peaks(&pcm[4_800..pcm.len() - 4_800]);
        assert!((0.09..0.17).contains(&l) && r < 0.01, "{name}: 왼쪽 {l} 오른쪽 {r}");
    }
}

/// 5.1(가운데에만 소리) → 양쪽에 0.7071배. LFE·뒤는 무음. 5.1 AAC는 Symphonia가 풀지 못해 분명한 사유로 거부.
#[test]
fn surround_downmixes_to_stereo_and_surround_aac_is_rejected() {
    let b = Backing::default();
    for name in ["tone-51.flac", "tone-alac-51.m4a"] {
        let (probe, ogg) = convert(&b, &fixture(name)).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(probe.channels, 6, "{name}");
        let pcm = decode(ogg);
        assert_len(name, &pcm, 0.5, 30);
        let (l, r) = peaks(&pcm[2_400..pcm.len() - 2_400]);
        assert!((l - r).abs() < 0.01 && (0.07..0.11).contains(&l), "{name}: {l} {r}");
    }
    // ffmpeg는 5.1(side)를 PCE로 적는다(channelConfiguration 0). 6으로 적은 경우는 단위 시험(`sym::tests`)
    let err = convert(&b, &fixture("tone-aac-51.m4a")).unwrap_err();
    assert!(err.starts_with("backing-unsupported-channels: AAC"), "{err}");
}

/// WAV(시험 때 만든다): 16비트 모노 → 양쪽, 24비트 스테레오 96 kHz, float 7.1(EXTENSIBLE).
#[test]
fn wav_variants() {
    let b = Backing::default();
    let tone = |i: usize, rate: f64| (0.25 * (std::f64::consts::TAU * 440.0 * i as f64 / rate).sin()) as f32;
    let mono = wav(44_100, 1, 16, 44_100, 0, None, |i, _| tone(i, 44_100.0));
    let (probe, ogg) = convert(&b, &mono).unwrap();
    assert_eq!((probe.codec.as_str(), probe.channels), ("pcm_s16le", 1));
    let pcm = decode(ogg);
    assert_len("mono", &pcm, 1.0, 0);
    let (l, r) = peaks(&pcm[4_800..]);
    assert!((l - r).abs() < 0.01 && l > 0.2, "모노는 양쪽에: {l} {r}");

    let hi = wav(96_000, 2, 24, 96_000, 0, None, |i, c| if c == 1 { tone(i, 96_000.0) } else { 0.0 });
    let (probe, ogg) = convert(&b, &hi).unwrap();
    assert_eq!(probe.sample_rate, 96_000);
    let pcm = decode(ogg);
    assert_len("96k", &pcm, 1.0, 0);
    let (l, r) = peaks(&pcm[4_800..]);
    assert!(l < 0.01 && r > 0.2, "오른쪽만: {l} {r}");

    // 7.1: FL FR FC LFE BL BR SL SR(0x63F) — 옆 왼쪽(7번째)에만 소리 → 왼쪽에 0.7071배
    let s71 = wav(48_000, 8, 32, 48_000, 0x63F, None, |i, c| if c == 6 { tone(i, 48_000.0) } else { 0.0 });
    let (probe, ogg) = convert(&b, &s71).unwrap();
    assert_eq!(probe.channels, 8);
    let (l, r) = peaks(&decode(ogg)[4_800..]);
    assert!((l - 0.25 * std::f32::consts::FRAC_1_SQRT_2).abs() < 0.02 && r < 0.01, "{l} {r}");
}

/// 저레이트 AAC(22.05 kHz — implicit HE-AAC일 수 있음)는 경고를 단다. 실제 HE-AAC는 아래 수동 시험.
#[test]
fn low_rate_aac_carries_warning() {
    let b = Backing::default();
    let (id, probe) = receive_and_open(&b, &fixture("tone-aac-22k.m4a")).unwrap();
    assert_eq!((probe.sample_rate, probe.warning.as_deref()), (22_050, Some("low-rate")));
    // 경고를 보고도 올리기로 하면 끝까지 간다
    b.convert_start(id).unwrap();
    wait_finished(&b, id);
    // 인코더 지연·끝 채움이 원본 레이트 1024샘플씩 — 22.05 kHz에서 48 kHz 약 4,460프레임
    assert_len("22k", &decode(b.convert_finish(id).unwrap()), 1.5, 4_600);
}

#[test]
fn rejects_bad_input_before_decoding() {
    let b = Backing::default();
    let e = receive_and_open(&b, b"not an audio file at all, just some text bytes").unwrap_err();
    assert!(e.starts_with("backing-unsupported-format"), "{e}");
    assert!(b.convert_begin(50 * 1024 * 1024 + 1).unwrap_err().starts_with("backing-file-too-large"));
    assert!(b.convert_begin(0).is_err());
    // 머리가 20분이라고 적은 WAV는 해독하지 않고 거부
    let liar = wav(48_000, 2, 16, 4_800, 0, Some(20 * 60 * 48_000), |_, _| 0.0);
    assert!(receive_and_open(&b, &liar).unwrap_err().starts_with("backing-too-long"));
    // 알린 크기보다 많이 보내기·다 받기 전에 열기
    let id = b.convert_begin(10).unwrap();
    assert!(b.convert_push(id, &[0; 11]).unwrap_err().starts_with("backing-invalid"));
    b.convert_push(id, &[0; 4]).unwrap();
    assert!(b.convert_open(id).unwrap_err().starts_with("backing-invalid"));
    // 빈 조각(앱의 raw 확인)은 변환이 없어도 된다
    b.convert_cancel(id);
    assert_eq!(b.convert_push(0, &[]).unwrap(), 0);
    assert!(b.convert_push(id, &[1]).is_err());
    assert!(b.convert_status(id).is_err() && b.convert_finish(id).is_err());
}

/// 잘린 파일은 읽은 곳까지 쓴다.
#[test]
fn truncated_mp3_converts_what_is_there() {
    let full = fixture("tone.mp3");
    let (_, ogg) = convert(&Backing::default(), &full[..full.len() / 2]).unwrap();
    let frames = decode(ogg).len() / 2;
    assert!((24_000..48_000).contains(&frames), "{frames}");
}

/// 진행률은 오르고, 취소하면 스레드가 멈추고 변환이 사라진다. 끝나기 전 `finish`는 busy.
#[test]
fn progress_and_cancel() {
    let b = Backing::default();
    let src = long_mp3(240.0);
    let (id, _) = receive_and_open(&b, &src).unwrap();
    b.convert_start(id).unwrap();
    let t0 = std::time::Instant::now();
    let mut seen = 0.0;
    while seen == 0.0 && t0.elapsed().as_secs() < 30 {
        let st = b.convert_status(id).unwrap();
        seen = st.progress;
        assert!(matches!(st.state, BackingConvertState::Running | BackingConvertState::Finished));
    }
    assert!(seen > 0.0 && seen < 1.0, "진행률 {seen}");
    if b.convert_status(id).unwrap().state == BackingConvertState::Running {
        assert!(b.convert_finish(id).unwrap_err().starts_with("backing-convert-busy"));
    }
    b.convert_cancel(id);
    assert!(b.convert_status(id).is_err());
    // 취소 뒤 새 변환은 그대로 된다
    convert(&b, &fixture("tone.flac")).unwrap();
}

/// 10분 30초를 넘는 mp3는 열 때(CBR은 크기로 어림한 길이) 또는 해독하다 거부한다. 머리 없이 해독 중 거부하는 경로는
/// `pipeline::tests::rejects_too_long_and_empty_and_honours_cancel`가 본다.
#[test]
fn over_length_mp3_is_rejected() {
    let b = Backing::default();
    let err = match receive_and_open(&b, &long_mp3(640.0)) {
        Err(e) => e,
        Ok((id, _)) => {
            b.convert_start(id).unwrap();
            wait_finished(&b, id);
            b.convert_finish(id).unwrap_err()
        }
    };
    assert!(err.starts_with("backing-too-long"), "{err}");
}

/// MP4 timescale이 샘플레이트와 다르면 Symphonia가 프레임 수를 주지 않는다 — 그래도 트랙 시간 길이(표본 표 `stts` 합 ÷
/// timescale)로 어림해 10분 30초 초과를 해독 전에 거부한다(리뷰 L3). fixture의 `mdhd` timescale과 `stts` 간격을 고쳐 만든다.
#[test]
fn m4a_with_other_timescale_is_measured_and_long_ones_rejected_early() {
    let be = |b: &[u8], at: usize| u32::from_be_bytes(b[at..at + 4].try_into().unwrap());
    let retime = |timescale: u32, delta_mul: u32| {
        let mut b = fixture("tone-aac.m4a");
        let m = b.windows(4).position(|w| w == b"mdhd").expect("mdhd");
        assert_eq!(b[m + 4], 0, "mdhd 버전 0");
        b[m + 16..m + 20].copy_from_slice(&timescale.to_be_bytes());
        let t = b.windows(4).position(|w| w == b"stts").expect("stts");
        for e in 0..be(&b, t + 8) as usize {
            let at = t + 12 + e * 8 + 4;
            let d = be(&b, at) * delta_mul;
            b[at..at + 4].copy_from_slice(&d.to_be_bytes());
        }
        b
    };
    let b = Backing::default();
    // 2 × 44.1 kHz timescale(간격도 2배): 같은 1.5초(+ AAC 앞 지연)
    let (_, probe) = receive_and_open(&b, &retime(88_200, 2)).unwrap();
    let f = probe.duration_frames.expect("어림 길이");
    assert!((72_000..72_000 + 4_000).contains(&f), "{f}");
    // timescale 100에 간격 그대로: 약 680초로 보인다 → 해독 전에 거부
    let e = receive_and_open(&b, &retime(100, 1)).unwrap_err();
    assert!(e.starts_with("backing-too-long"), "{e}");
}

/// 실제 HE-AAC 파일(저장소에 넣지 않는다): `BAND_HEAAC_DIR`의 `*.mp4`·`*.m4a`를 모두 끝까지 변환하고 경고·길이를 적는다.
/// 2026-12-22 확인한 파일: samples.ffmpeg.org `A-codecs/AAC/ct_nero-heaac.mp4`, `aacPlusDecoderCheckPackage_v2.1/bitstreams/File2~5.mp4`.
#[test]
#[ignore = "수동: BAND_HEAAC_DIR=<폴더> cargo test --test backing_convert real_he_aac -- --ignored --nocapture"]
fn real_he_aac_files_decode_to_the_end() {
    // CI realtime 잡이 `#[ignore]`를 모두 돌린다 — 폴더를 주지 않으면 건너뛴다(fuzz_convert_long과 같은 가드)
    let Some(dir) = std::env::var_os("BAND_HEAAC_DIR") else {
        eprintln!("real_he_aac_files_decode_to_the_end: BAND_HEAAC_DIR가 없어 건너뜀");
        return;
    };
    let b = Backing::default();
    let mut n = 0;
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if !matches!(path.extension().and_then(|e| e.to_str()), Some("mp4" | "m4a")) {
            continue;
        }
        let bytes = std::fs::read(&path).unwrap();
        let (probe, ogg) = convert(&b, &bytes).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        let pcm = decode(ogg);
        let (l, r) = peaks(&pcm);
        let head = probe.duration_frames.map(|f| f as f64 / 48_000.0);
        println!(
            "{}: 코어 {} Hz {}채널, 경고 {:?}, 결과 {:.3}초(머리 {head:?}초), 최대 L {l:.3} R {r:.3}",
            path.file_name().unwrap().to_string_lossy(),
            probe.sample_rate,
            probe.channels,
            probe.warning,
            pcm.len() as f64 / 2.0 / 48_000.0
        );
        assert!(probe.warning.is_some(), "HE-AAC인데 경고가 없다");
        if let Some(h) = head {
            assert!((pcm.len() as f64 / 2.0 / 48_000.0 - h).abs() < 0.2, "끝까지 풀지 못했다");
        }
        assert!(l > 0.01, "소리가 없다");
        n += 1;
    }
    assert!(n > 0, "파일이 없다");
}
