# 올릴 파일 변환 fixture (P2-38 C1b)

`crates/band-engine/tests/backing_convert.rs`가 쓴다. 모두 ffmpeg 9.0.1로 만든 합성음(저작물 아님): 왼쪽 채널에만 440 Hz 사인(정점 약 −18 dBFS), 오른쪽은 무음 — 변환 뒤 소리가 왼쪽에만 있는지로 채널 순서를 본다. `-bitexact`, 메타데이터 없음. 다채널(`*-51.*`, 48 kHz)은 가운데(FC)에만 사인 — 다운믹스 뒤 양쪽에 0.7071배로 나와야 한다.

| 파일 | 형식 | 길이 |
|---|---|---|
| `tone.mp3` | MP3 96k 44.1k 스테레오(Xing 머리 있음) | 1.5 s |
| `tone-raw.mp3` | MP3 128k 44.1k 스테레오, Xing·ID3 없음(길이를 머리로 알 수 없음 — 긴 mp3를 시험 때 이어 붙여 만드는 재료) | 1.541 s |
| `tone.flac` | FLAC 16비트 44.1k 스테레오 | 1.5 s |
| `tone.ogg` | Ogg Vorbis 44.1k 스테레오 | 1.5 s |
| `tone.opus` | Ogg Opus 48k 스테레오 | 1.5 s(+ pre-skip) |
| `tone-aac.m4a` | AAC-LC 44.1k 스테레오 | 1.5 s |
| `tone-aac-22k.m4a` | AAC-LC 22.05k 스테레오(신호 없는 HE-AAC처럼 보이는 낮은 레이트 → `low-rate` 경고) | 1.5 s |
| `tone-alac.m4a` | ALAC 16비트 44.1k 스테레오 | 1.5 s |
| `tone-51.flac`·`tone-alac-51.m4a` | FLAC·ALAC 5.1(side) | 0.5 s |
| `tone-aac-51.m4a` | AAC-LC 5.1(ffmpeg는 채널 구성을 PCE로 쓴다 → `backing-unsupported-channels`) | 1.5 s |

WAV는 시험이 만든다(`tests/support/convert.rs`의 `wav`). 실제 HE-AAC 표본은 저장소에 넣지 않는다 — `BAND_HEAAC_DIR`(ignore 시험), 10분 파일 정점 측정은 `BAND_CONVERT_MEDIA`(`tests/backing_convert_memory.rs`).
