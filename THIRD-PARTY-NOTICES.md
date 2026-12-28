# 제3자 구성 요소 고지

데스크톱 앱(`client/src-tauri`)에 들어가는 구성 요소 가운데 고지가 필요한 것. 여기 없는 Rust 의존은 MIT·Apache-2.0 등 허용 라이선스다(`cargo tree`로 볼 수 있다).

## Symphonia — MPL-2.0

- 쓰는 곳: 엔진의 올릴 파일 변환(`crates/band-engine/src/engine/backing/convert/`, mp3·wav·flac·ogg·m4a 해독)
- 크레이트: `symphonia` 0.6과 그 하위 크레이트(`symphonia-core`·`symphonia-bundle-mp3`·`symphonia-codec-aac`·`symphonia-codec-alac`·`symphonia-bundle-flac`·`symphonia-codec-vorbis`·`symphonia-codec-pcm`·`symphonia-format-riff`·`symphonia-format-ogg`·`symphonia-format-isomp4`·`symphonia-metadata`·`symphonia-common` 등, 정확한 버전은 `client/src-tauri/Cargo.lock`)
- 저작권: Copyright (c) 2019-2026 The Project Symphonia Developers
- 라이선스: Mozilla Public License 2.0 — https://mozilla.org/MPL/2.0/
- 소스: https://github.com/pdeljanov/Symphonia (crates.io에서 받은 그대로 쓰며 **수정하지 않았다**). MPL-2.0 3.2절에 따라 이 구성 요소의 소스는 위 주소에서 받을 수 있다.

## libopus — BSD-3-Clause

- 쓰는 곳: 합주 음성 코덱·음원 인코딩/해독(`opus` 크레이트가 정적으로 묶는다)
- 저작권: Copyright 2001-2011 Xiph.Org, Skype Limited, Octasic, Jean-Marc Valin, Timothy B. Terriberry, CSIRO, Gregory Maxwell, Mark Borgerding, Erik de Castro Lopo (`audiopus_sys` 0.2.2에 든 libopus의 COPYING)
- 라이선스: https://opus-codec.org/license/

## 글꼴 — SIL Open Font License 1.1

화면 글꼴 세 가지. 데스크톱 앱과 웹(`client`) 산출물에 woff2 파일로 들어간다(`@fontsource/*` 패키지에서 받은 그대로 쓰며 **수정하지 않았다** — 쓰는 글자 범위의 파일만 고른다, `client/vite/uiFonts.ts`). 글꼴 이름을 바꾸거나 따로 팔지 않는다.

- **Gothic A1** (본문·한글) — `@fontsource/gothic-a1` 6.0.0. (C) Copyright HanYang I&C Co.,Ltd. All rights reserved.
- **Barlow Semi Condensed** (숫자·영문 표기) — `@fontsource/barlow-semi-condensed` 6.0.1. Copyright 2017 The Barlow Project Authors (https://github.com/jpt/barlow)
- **Doto** (표시창 숫자) — `@fontsource/doto` 6.0.0. Copyright 2024 The Doto Project Authors (https://github.com/oliverlalan/Doto)
- 라이선스: SIL Open Font License, Version 1.1 — https://openfontlicense.org (전문은 각 패키지의 `LICENSE`)
