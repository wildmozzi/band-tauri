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
