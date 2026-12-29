# fixtures/backing-ogg — 합주실 음원(P2-38) Ogg Opus 검사 fixture

엔진(`client/src-tauri/crates/band-dsp/src/backing/index.rs`)과 서버 올리기 검사기(S1)가 **같은 판정**을 내는지 보는 공용 묶음이다.
규칙의 출처는 [backing-track-design.md](../../docs/overhaul/backing-track-design.md) 1.5절 A-5·2.1절이다.

- `manifest.json` — 기대 판정 표(기계가 읽는 쪽). 두 시험이 이 파일을 읽는다.
- `ok/*` — 통과해야 하는 파일, `bad/*` — 거부해야 하는 파일.
- 이 경로(`fixtures/backing-ogg/`)는 고정이다. 옮기면 두 시험과 CI 경로 필터(`.github/workflows/ci.yml`)를 같이 고친다.

## manifest.json

```json
{ "version": 1, "serverMaxFrames": 28824000, "engineMaxFrames": 30240000,
  "fixtures": [ { "file": "ok/…", "verdict": "ok", "frames": 192000, "channels": 2, "preSkip": 312 },
                { "file": "bad/…", "verdict": "unsupported-format", "rule": "crc" } ] }
```

- `verdict`: `ok` | `unsupported-format`(→ `backing-unsupported-format`, 415) | `too-long`(→ `backing-too-long`, 413).
  **서버와 엔진이 같아야 하는 것은 이 값이다.**
- `serverVerdict`: 길이 한도만 달라 서버 판정이 다른 파일에 있다(지금은 `ok/long-600_6s.ogg` 하나 — 엔진 한도 10분 30초 안, 서버 한도 10분 + 0.5초 밖).
- `frames`(통과 파일): 곡 길이 = 마지막 granule − pre-skip(48 kHz 프레임). 서버가 잰 길이도 이 값이어야 한다.
- `rule`(거부 파일): `band-dsp`가 낸 사유 코드. 검사 순서에 따라 다른 사유가 먼저 걸릴 수 있으므로 서버는 `rule`까지 맞출 필요가 없다.

## fuzz/corpus.json — 차등 퍼징

`ok/*` 가운데 20개를 바탕으로 시드 고정 변형기가 만든 사례 4,000개(비트 뒤집기·자르기·쪽 빼기/겹치기/옮기기·세그먼트 표·플래그·granule·머리 칸·
`OpusHead`/`OpusTags`·TOC 고치기, 끝에 패킷 더하기, 고친 뒤 CRC·granule 다시 맞추기). 사례는 바이트가 아니라 **변형 명령**(바탕 + 명령 목록)과
엔진이 낸 판정(`r` = 사유 또는 `ok`, 통과면 `fr` = 길이)이다. 엔진 시험(`band-dsp/tests/ogg_differential.rs`)이 만들고 디스크와 같은지 보며,
서버 시험(`server/test/backing-ogg-fuzz.test.ts`)이 같은 명령으로 바이트를 되살려 서버 판정(사유까지)이 같은지 본다. **이 corpus에서는 사유까지 같아야 한다.**
명령의 뜻·다시 쓰기·긴 판(사례 수십만 개) 명령은 `ogg_differential.rs` 머리 주석에 있다. 손으로 고치지 않는다. 다시 쓰기:
`cd client/src-tauri && BAND_BACKING_FIXTURES_BLESS=1 cargo test -p band-dsp --test ogg_differential`(다시 쓴 실행은 실패로 끝난다).
엔진 규칙을 바꿔 판정이 바뀌면 다시 쓰고 서버 시험도 돌린다 — 서버가 따라오지 않으면 서버 시험이 실패한다.

## 검사 규칙(요약)

1. 모든 페이지: `OggS`, 버전 0, 플래그는 0x07 안, CRC 일치. serial은 하나. BOS는 첫 페이지에만. **페이지 순번은 보지 않는다**(빠진 페이지는 5가 잡는다).
2. 첫 페이지 = `OpusHead` 패킷 하나(19바이트 이상, 버전 1, 채널 1~2, 매핑 0 — 이 순서로 본다: 버전이 틀리면 채널이 틀려도 `opus-head`), granule 0, continued·EOS 없음. 입력 샘플레이트 칸은 보지 않는다.
   **출력 이득(바이트 16~17, 부호 있는 16비트 LE, Q7.8 dB)은 −3072 ~ +3072(±12 dB)만 받는다**(우리 두 출처는 0을 쓴다).
3. 둘째 페이지 = `OpusTags` 패킷 하나(**한 페이지 안에서 끝남** — 세그먼트는 여럿이어도 된다. RFC 7845는 여러 페이지에 걸친 `OpusTags`를 허용하지만 우리는 거부한다), granule 0, continued 없음.
4. 오디오 패킷: 빈 패킷 거부, **CELT 전용만 받는다 — `config = TOC >> 3`이 16 미만(SILK 0~11·하이브리드 12~15)이면 거부**(`opus-mode`. 우리 두 출처는 CELT만 내고, SILK·하이브리드는 seek 뒤 오차 한도를 못 지킨다 — 설계 2.1절). 길이는 TOC로 센다(아래 표. 코드 3은 둘째 바이트의 아래 6비트가 프레임 수 — 1 이상, 합계 120 ms 이하. 위 두 비트(VBR 0x80·패딩 0x40)는 길이와 무관하다). 패킷 안쪽은 보지 않는다. TOC 한 바이트뿐인 코드 0 패킷은 통과한다.
   continued 플래그 = "앞 페이지의 패킷이 이어지는가"와 같아야 한다(첫 오디오 페이지는 continued 아님).
   **패킷 바이트 한도**: 패킷 전체 길이(TOC 포함)가 아래 둘 가운데 작은 값을 넘으면 거부한다(가장 큰 값은 9,000바이트).
   - RFC 6716 프레임 수 코드별 최대(프레임 하나 ≤ 1,275바이트): 코드 0 = 1,276, 코드 1 = 2,551, 코드 2 = 2,553, 코드 3(프레임 M개) = 1,277 × M(VBR·패딩 비트와 무관).
   - 소리 20 ms당 1,500바이트: `floor(TOC 길이(48 kHz 샘플) × 25 / 16)` — 2.5 ms 187, 5 ms 375, 10 ms 750, 20 ms 1,500, 40 ms 3,000, 60 ms 4,500, 120 ms 9,000.
5. **granule 일치**(RFC 7845 4절 — granule은 pre-skip으로 버릴 샘플도 센 값이다. 시작 오프셋 0만 받는다):
   - 끝나는 패킷이 있는 페이지: `granule = 그 페이지까지 끝난 모든 오디오 패킷의 TOC 길이 합`.
   - 끝나는 패킷이 없는 페이지: granule은 `-1`이어야 한다(다른 값 거부). 세그먼트가 0개인 페이지도 여기 든다.
   - 마지막(EOS) 페이지만 `granule ≤ 합`이고, `합 − granule`(끝 자르기) `<` 그 페이지에서 끝나는 패킷 길이 합. 끝나는 패킷이 없는 EOS 페이지는 거부.
6. EOS는 마지막 페이지에만, 반드시 있어야 한다. 마지막 페이지가 끝나지 않은 패킷으로 끝나면 거부. EOS 뒤에 남는 바이트 거부.
7. 길이 = `마지막 granule − pre-skip`. 음수·**0 거부**(1프레임부터 통과). 한도 초과는 `too-long`(서버 28,824,000프레임, 엔진 30,240,000프레임).

TOC 길이 표(RFC 6716 3.1절): `config = TOC >> 3`, 프레임 수 코드 = `TOC & 3`(0 → 1개, 1·2 → 2개, 3 → `둘째 바이트 & 0x3F`개). 패킷 길이 = 프레임 길이 × 프레임 수.

| config | 프레임 길이(48 kHz 샘플) |
|---|---|
| 0~11 (SILK) | **거부**(`opus-mode`) — 길이로는 `[480, 960, 1920, 2880][config & 3]` = 10·20·40·60 ms |
| 12~15 (하이브리드) | **거부**(`opus-mode`) — 길이로는 `[480, 960][config & 1]` = 10·20 ms |
| 16~31 (CELT) | `[120, 240, 480, 960][config & 3]` = 2.5·5·10·20 ms |

`ok/toc-celt-configs.ogg`가 통과하는 표 전체(CELT 16 config × 코드 0·1·2·3)를, `bad/opus-mode-config-*.ogg`가 거부 경계(config 15까지 거부, 16부터 통과)를, `ok/packet-size-limits.ogg`와 `bad/packet-size-*.ogg`가 바이트 한도의 양쪽 경계를 고정한다.

## 파일 만들기

- 합성 파일과 `manifest.json`은 `band-dsp`의 시험 표가 만든다(`src/backing/tests.rs`의 `table`). 손으로 고치지 않는다. 다시 쓰기:
  `cd client/src-tauri && BAND_BACKING_FIXTURES_BLESS=1 cargo test -p band-dsp --lib backing::tests::fixtures_match_table`
  (다시 쓴 실행은 실패로 끝난다 — diff를 보고 커밋한 뒤 환경변수 없이 다시 돌린다). 보통 실행은 디스크의 파일이 표와 바이트 단위로 같은지 본다.
- 합성 파일의 오디오 패킷은 따로 적지 않으면 TOC `0xFC`(CELT 20 ms 스테레오) + 아무 바이트다. 구조만 맞고 소리는 잡음이다(libopus가 거부하는 패킷은 엔진에서 무음이 된다).
  기준 스트림(`synthetic-base`)은 머리 2쪽 + 오디오 4쪽 × 패킷 5개(쪽마다 4,800샘플), pre-skip 312, 마지막 granule 18,812다. 대부분의 `bad/*`는 여기서 **한 군데만** 고친 것이다.
- `ok/app-stereo.ogg`: 앱 인코더(`backing/encoder.rs`, 160k VBR·20 ms·쪽당 패킷 10개)로 만든 4초. libopus 빌드에 따라 바이트가 달라질 수 있어 **없을 때만** 다시 만든다.
- `ok/ffmpeg-*.ogg`: ffmpeg 9.0.1(libopus)로 `server/src/services/stemEncoder.ts`와 같은 인자로 만들었다(쪽이 약 1초). 표가 만들지 않는다.
  ```
  ffmpeg -f lavfi -i "anoisesrc=color=pink:seed=7:amplitude=0.25:sample_rate=44100:duration=4" \
         -f lavfi -i "aevalsrc='0.25*sin(2*PI*(200+300*t)*t)|0.25*sin(2*PI*(1500-150*t)*t)':sample_rate=44100:duration=4" \
         -filter_complex "[0:a]tremolo=f=3:d=0.9,pan=stereo|c0=c0|c1=c0[n];[n][1:a]amix=inputs=2:normalize=0[o]" -map "[o]" -c:a pcm_s16le in.wav
  ffmpeg -threads 1 -i in.wav -vn -map_metadata -1 -c:a libopus -b:a 160k -vbr on -application audio -compression_level 5 -ar 48000 -ac 2 -f ogg ffmpeg-stereo.ogg
  ffmpeg -threads 1 -t 2 -i in.wav -vn -map_metadata -1 -c:a libopus -b:a 64k -vbr on -application audio -compression_level 5 -ar 48000 -ac 1 -f ogg ffmpeg-mono.ogg
  ffmpeg -threads 1 -t 3 -i in.wav -vn -map_metadata -1 -c:a libopus -b:a 16k -vbr on -application voip -compression_level 5 -ar 48000 -ac 1 -f ogg ffmpeg-voip-hybrid.ogg
  ffmpeg -threads 1 -t 3 -i in.wav -vn -map_metadata -1 -c:a libopus -b:a 12k -vbr on -application voip -compression_level 5 -ar 48000 -ac 1 -f ogg ffmpeg-voip-silk.ogg
  ```
  `ffmpeg-voip-*`는 `stemEncoder`의 인자가 **아니다** — SILK·하이브리드 패킷으로 된 실제 파일이 필요해 만들었고 `bad/`에 있다(서버·앱은 이런 파일을 만들지 않는다). `stemEncoder` 인자(160k `-application audio`)로는 무음·8 kHz·16 kHz 입력에서도 모든 패킷이 CELT(`0xFC`)였다(20초 × 4개 확인).

## 통과(`ok/`) — verdict `ok`

| 파일 | 내용 | frames |
|---|---|---|
| `synthetic-base.ogg` | 기준 스트림(끝 자르기 388샘플) | 18,500 |
| `end-trim-none.ogg` | 마지막 granule = 패킷 길이 합(자르기 0) | 18,888 |
| `end-trim-max.ogg` | 끝 자르기 4,799(마지막 쪽 합 4,800보다 1 작음 — 허용 한계) | 14,089 |
| `empty-page-mid.ogg` | 중간에 세그먼트 0개인 쪽(granule -1) | 18,500 |
| `page-seq-arbitrary.ogg` | 모든 쪽의 순번이 7(순번은 보지 않는다) | 18,500 |
| `head-21-bytes.ogg` | `OpusHead`가 21바이트(19바이트 이상이면 통과) | 18,500 |
| `single-audio-page.ogg` | 오디오 쪽 하나(EOS) | 4,000 |
| `packet-len-255-multiple.ogg` | 길이가 255·510바이트인 패킷(세그먼트 표가 0으로 끝남) | 4,488 |
| `synthetic-spanning.ogg` | 패킷이 쪽을 넘어 이어짐, 끝나는 패킷이 없는 쪽은 granule -1 | 22,628 |
| `one-frame.ogg` | 마지막 granule = pre-skip + 1(길이 1 — 가장 짧은 통과) | 1 |
| `gain-plus-12db.ogg` | `OpusHead` 출력 이득 +3072(+12 dB — 허용 한계) | 18,500 |
| `gain-minus-12db.ogg` | `OpusHead` 출력 이득 −3072(−12 dB — 허용 한계) | 18,500 |
| `toc-celt-configs.ogg` | CELT config 16~31 각각 패킷 7개: 코드 0, 코드 1, 코드 2, 코드 3 × 1, 코드 3 × 최대(둘째 바이트에 VBR 비트 0x80), 코드 3 × 최대(패딩 비트 0x40), 코드 3 × 2(두 비트 다). 홀수 config는 스테레오 비트(0x04)도 켬. 패킷 112개, 길이 합 241,920샘플, 쪽을 세그먼트 7·3·255·1·20개로 나눔, 끝 자르기 200 | 241,408 |
| `packet-1-byte.ogg` | 쪽 3에 TOC 한 바이트뿐인 패킷(`0xFC`, 960샘플) 추가 | 19,460 |
| `packet-size-limits.ogg` | 바이트 한도에 **딱 맞는** 패킷 13개(모두 CELT): `FC` 1,276 · `FD` 2,551 · `FE` 2,553 · `FF 06` 7,662 · `FF C3` 3,831 · `F8` 1,276 · `E0` 187 · `E8` 375 · `F0` 750 · `F1` 1,500 · `F3 0C` 9,000 · `E3 30` 9,000 · `E3 01` 187 | 27,528 |
| `tags-316-bytes.ogg` | `OpusTags`가 316바이트(세그먼트 255 + 61, 한 쪽 안) | 18,500 |
| `limit-600_5s.ogg` | 길이가 정확히 서버 한도(10분 + 0.5초). 120 ms 패킷 5,005개 | 28,824,000 |
| `long-600_6s.ogg` | 서버 한도 초과·엔진 한도 안 → **serverVerdict `too-long`** | 28,828,000 |
| `app-stereo.ogg` | 앱 인코더 4초(실제 소리) | 192,000 |
| `ffmpeg-stereo.ogg` | ffmpeg 스테레오 4초(실제 소리, 입력 44.1 kHz) | 192,000 |
| `ffmpeg-mono.ogg` | ffmpeg 모노 2초(채널 1) | 96,000 |
| `app-spanning.ogg` | `app-stereo` 앞 2초를 세그먼트 1~5개짜리 쪽으로 다시 나눔(패킷마다 쪽을 넘음) | 96,000 |
| `app-gain-minus6db.ogg` | `app-stereo` 앞 1초, `OpusHead` 출력 이득 -6 dB(Q7.8 -1536) | 48,000 |

## 거부(`bad/`) — verdict `unsupported-format`(마지막 하나만 `too-long`)

`packet-size-*`는 보통 패킷 둘 사이에 문제의 패킷 하나를 넣은 스트림이다(granule은 맞다).

| 파일 | 고친 곳 | rule |
|---|---|---|
| `empty.ogg` | 0바이트 | truncated |
| `not-ogg-html.ogg` | HTML 텍스트 | capture |
| `not-ogg-mp3.ogg` | ID3 + MPEG 동기 바이트 | capture |
| `not-ogg-m3u8.ogg` | m3u8 재생목록 | capture |
| `page-capture.ogg` | 쪽 3의 `OggS` 첫 글자 | capture |
| `page-version.ogg` | 쪽 3의 버전 1(CRC는 맞춤) | page-version |
| `page-flags-reserved.ogg` | 쪽 3의 플래그 0x08 | page-flags |
| `crc-body.ogg` | 쪽 3 본문 한 비트 | crc |
| `crc-header.ogg` | 쪽 3 granule 한 비트(CRC 그대로) | crc |
| `truncated-mid-page.ogg` | 끝 10바이트 없음 | truncated |
| `truncated-page-header.ogg` | 마지막 쪽 머리 10바이트에서 끊김 | truncated |
| `no-eos-cut-last-page.ogg` | 마지막 쪽 없음(쪽 경계에서 잘림) | no-eos |
| `no-eos-flag.ogg` | 마지막 쪽에 EOS 없음 | no-eos |
| `trailing-garbage.ogg` | EOS 쪽 뒤에 12바이트 | trailing-bytes |
| `page-after-eos.ogg` | EOS 쪽 뒤에 온전한 쪽 하나 | eos |
| `eos-mid-stream.ogg` | 쪽 3에도 EOS | eos |
| `serial-change.ogg` | 쪽 4의 serial | serial |
| `second-stream.ogg` | 첫 쪽 뒤에 다른 serial의 BOS 쪽 | serial |
| `bos-missing.ogg` | 첫 쪽에 BOS 없음 | bos |
| `bos-late.ogg` | 쪽 3에 BOS | bos |
| `head-magic.ogg` | `OpusHeaX` | opus-head |
| `head-vorbis.ogg` | 첫 패킷이 Vorbis 식별 머리 | opus-head |
| `head-short.ogg` | `OpusHead` 18바이트 | opus-head |
| `head-version-2.ogg` | `OpusHead` 버전 2 | opus-head |
| `head-version-2-channels-3.ogg` | `OpusHead` 버전 2 + 채널 3 — **버전을 채널·매핑·이득보다 먼저 본다**(차등 퍼징이 찾은 사유 어긋남: 엔진 `channels`, 서버 `opus-head`였다) | opus-head |
| `head-channels-0.ogg` | 채널 0 | channels |
| `head-channels-3.ogg` | 채널 3 | channels |
| `head-mapping-1.ogg` | 채널 매핑 1 | mapping |
| `head-eos.ogg` | 첫 쪽에 EOS | no-audio |
| `gain-over-plus-12db.ogg` | `OpusHead` 출력 이득 +3073 | output-gain |
| `gain-under-minus-12db.ogg` | `OpusHead` 출력 이득 −3073 | output-gain |
| `head-two-packets.ogg` | 첫 쪽에 패킷 둘(`OpusHead` + `OpusTags`) | opus-head |
| `head-granule.ogg` | 첫 쪽 granule 1 | header-granule |
| `tags-missing.ogg` | `OpusTags` 쪽 없음 | opus-tags |
| `tags-magic.ogg` | `OpusTagz` | opus-tags |
| `tags-with-audio.ogg` | 둘째 쪽에 오디오 패킷이 같이 있음 | opus-tags |
| `tags-spanning.ogg` | `OpusTags`(316바이트)가 두 쪽에 걸침: 둘째 쪽 세그먼트 255(끝나지 않음), 셋째 쪽 continued + 61. 두 쪽 다 granule 0 — **RFC 7845로는 올바른 파일, 우리는 거부** | opus-tags |
| `continued-header.ogg` | 둘째 쪽(`OpusTags`)에 continued | continued |
| `tags-granule.ogg` | 둘째 쪽 granule 960 | header-granule |
| `headers-only.ogg` | 머리 2쪽뿐, 둘째 쪽에 EOS | no-audio |
| `headers-only-no-eos.ogg` | 머리 2쪽뿐 | no-eos |
| `granule-plus-one.ogg` | 쪽 3 granule +1 | granule |
| `granule-minus-one.ogg` | 쪽 3 granule −1 | granule |
| `granule-start-offset.ogg` | 모든 오디오 쪽 granule +960(시작 오프셋이 0이 아님 — RFC는 허용, 우리는 거부) | granule |
| `granule-decreasing.ogg` | 쪽 4 granule이 쪽 3보다 작음 | granule |
| `granule-none-with-packets.ogg` | 패킷이 끝나는 쪽 3의 granule이 -1 | granule |
| `granule-negative.ogg` | 쪽 3 granule이 음수(-1 아님) | granule |
| `granule-on-page-without-packet-end.ogg` | 끝나는 패킷이 없는 쪽에 granule 값 | granule |
| `granule-on-empty-page.ogg` | 세그먼트 0개인 쪽에 앞 쪽의 granule 값(-1이어야 함) | granule |
| `page-lost.ogg` | 쪽 4 없음 | granule |
| `page-duplicated.ogg` | 쪽 3이 두 번 | granule |
| `end-overrun.ogg` | 마지막 granule이 패킷 길이 합 + 1 | granule |
| `end-trim-whole-page.ogg` | 끝 자르기 = 마지막 쪽 합(4,800) | end-trim |
| `end-before-pre-skip.ogg` | 오디오 한 쪽, 마지막 granule 100 < pre-skip 312 | pre-skip |
| `zero-length.ogg` | 오디오 한 쪽, 마지막 granule = pre-skip(길이 0) | zero-length |
| `eos-empty-page.ogg` | 끝나는 패킷이 없는 EOS 쪽(granule = 앞 쪽과 같음) | end-trim |
| `eos-empty-page-none.ogg` | 끝나는 패킷이 없는 EOS 쪽(granule -1) | end-trim |
| `dangling-packet.ogg` | 마지막 쪽이 끝나지 않은 패킷(세그먼트 255)으로 끝남 | dangling-packet |
| `continued-first-audio.ogg` | 첫 오디오 쪽에 continued | continued |
| `continued-stray.ogg` | 이어지는 패킷이 없는데 쪽 4에 continued | continued |
| `continued-missing.ogg` | 패킷이 이어지는데 continued 없음 | continued |
| `packet-empty.ogg` | 길이 0인 패킷 | packet |
| `packet-code3-no-count.ogg` | 코드 3 패킷이 1바이트(프레임 수 없음) | packet |
| `packet-code3-count-0.ogg` | 코드 3, 프레임 수 0 | packet |
| `packet-over-120ms.ogg` | 코드 3, 20 ms × 7 = 140 ms | packet |
| `opus-mode-config-0.ogg` | 쪽 3에 SILK NB 10 ms 패킷(`00`) 추가(granule 맞춤) | opus-mode |
| `opus-mode-config-9.ogg` | 쪽 3에 SILK WB 20 ms 패킷(`48`) 추가 | opus-mode |
| `opus-mode-config-12.ogg` | 쪽 3에 하이브리드 SWB 10 ms 패킷(`60`) 추가 | opus-mode |
| `opus-mode-config-15.ogg` | 쪽 3에 하이브리드 FB 20 ms 스테레오 패킷(`7C`) 추가 — 거부 경계(config 16부터 통과) | opus-mode |
| `toc-all-configs.ogg` | `toc-celt-configs`와 같은 방식으로 config 0~31 전부(패킷 224개, 길이 합 599,040샘플 — granule은 맞다). 첫 패킷이 SILK | opus-mode |
| `ffmpeg-voip-hybrid.ogg` | 실제 ffmpeg 모노 3초, 16k `-application voip`: 하이브리드 패킷(TOC `0x78`) — 구조·granule은 맞다 | opus-mode |
| `ffmpeg-voip-silk.ogg` | 실제 ffmpeg 모노 3초, 12k `-application voip`: SILK 패킷(TOC `0x48`) — 구조·granule은 맞다 | opus-mode |
| `packet-size-code0.ogg` | `FC`(20 ms, 코드 0) 1,277바이트 | packet-size |
| `packet-size-code1.ogg` | `FD`(코드 1) 2,552바이트 | packet-size |
| `packet-size-code2.ogg` | `FE`(코드 2) 2,554바이트 | packet-size |
| `packet-size-code3.ogg` | `FF 06`(코드 3 × 6) 7,663바이트 | packet-size |
| `packet-size-rate-2_5ms.ogg` | `E0`(2.5 ms) 188바이트 — RFC 최대 안, 20 ms당 1,500바이트 밖 | packet-size |
| `packet-size-rate-120ms.ogg` | `E3 30`(2.5 ms × 48) 9,001바이트 — RFC 최대 안, 20 ms당 1,500바이트 밖 | packet-size |
| `packet-size-giant.ogg` | 70,000바이트 패킷 하나(`FC` + 0, 두 쪽에 걸침) | packet-size |
| `too-long-631s.ogg` | 길이 631초(엔진 한도 630초 초과) | too-long |
