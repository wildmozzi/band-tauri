# 웹 E2E (Playwright)

웹(비 Tauri) 화면을 실제 브라우저(chromium)로 검사한다. 관람 경로 스펙은 WebKit(사파리 엔진)으로도 돌린다(P3-24, 대상은 `playwright.config.ts`의 `webkit` 프로젝트). **운영 Supabase 프로젝트는 하나뿐이라 E2E는 어떤 실제 백엔드에도 닿지 않는다.**

```sh
cd client
npx playwright install chromium webkit   # 처음 한 번 (Linux는 의존 패키지도: npx playwright install-deps chromium webkit)
npm run e2e                       # e2e:build(e2e/vite.config.ts, 포트 무관) → 빈 포트 선택 → vite preview → 테스트
E2E_PORT=47173 npm run e2e        # 포트 지정 (bash. PowerShell은 $env:E2E_PORT='47173')
npm run e2e -- --ui               # 디버깅
npm run e2e:build && npx playwright test e2e/auth-guard.e2e.ts   # playwright 직접 실행은 빌드가 먼저 있어야 한다(없으면 바로 실패, 오래된 빌드 주의)
npm run e2e:typecheck
```

## CI에서는 둘로 나눠 돈다
`ci.yml`의 `e2e-shard`가 시험을 두 조각(`--shard=1/2`·`2/2`, 러너 둘 × workers 2)으로 나눠 돌리고, `Web E2E (Playwright, chromium)` 잡(필수 체크)이 두 조각의 결과를 모은다 — 한 잡으로는 E2E 스텝이 20분 한도에 닿았다(2026-12-29, 시험 시간의 합 약 34분).
- 받는 것은 전과 같이 아티팩트 **`playwright-<run id>-<attempt>` 하나**다: 두 조각의 `.results/`(trace, 기준 이미지와 다른 `*-actual.png`)와 합친 HTML 보고서 `.report/`가 들어 있다. linux 기준 이미지를 고칠 때도 이것 하나에서 `-actual`을 꺼낸다(조각별 아티팩트 `playwright-shard-*`는 하루 뒤 지워진다).
- 실패한 조각만 다시 돌리면(Re-run failed jobs) 그 회차의 아티팩트에는 다시 돈 조각의 결과만 들어간다.
- 로컬 실행은 그대로다(나누지 않는다, HTML 보고서는 `e2e/.report`).

## WebKit (사파리 엔진, P3-24)
- `npx playwright test --project=webkit` — 관람 경로 스펙만(web-viewer·performer-levels·mobile-layout·rooms·room-entry·reconnect·web-followup·community·home-auth·web-polish·ui-modal). `webkit-iphone`(iPhone 13 흉내: isMobile·hasTouch)은 mobile-layout만.
- **Windows용 Playwright WebKit에는 WebRTC·AudioContext가 없다**. 그래서 로컬(Windows)에서는 web-viewer의 협상 테스트가 이유와 함께 건너뛰어지고, CI(Linux) WebKit에서 실제로 돈다. Windows 밖에서 RTCPeerConnection이 없으면 건너뛰지 않고 실패한다.
- 나머지 스펙을 WebKit에서 돌리지 않는 이유: 시각 회귀 기준 이미지는 chromium 것뿐, 데스크톱 앱 mock(Tauri)·결제는 관람과 무관. 노래방(데모)은 `karaoke-audio.e2e.ts`만 WebKit(`webkit`·`webkit-iphone`)에서 돈다: 화면을 여는 것만으로는 AudioContext·Worker를 만들지 않는지(소리 엔진 Tone.js는 스템·MIDI를 올릴 때 받는다), Web Audio가 없는 브라우저에서도 화면이 뜨고 이유를 알리는지, Web Audio가 있으면 기록에서 불러와 재생되는지(이 재생 시험만 chromium에서만 돈다: Windows WebKit에는 Web Audio가 없고, Linux(CI) WebKit은 Tone.js를 받아 AudioContext를 여는 순간 페이지가 가끔 멈춘다 — CI 실행 51652680150, 예전에 노래방 조각을 받은 직후 페이지가 닫히던 것과 같은 모양. 예전의 `param must be an AudioParam` 빈 화면은 Tone.js가 Web Audio 없는 빌드에서 가짜 컨텍스트로 떨어진 것, P2-41 ①②). 실제 Safari·iPhone의 소리는 [사람] 확인. ui-modal은 포커스 복귀를 보려고 키보드로 연다(Safari는 클릭으로 버튼에 포커스를 주지 않음).
- 실제 iOS Safari의 자동재생·오디오 잠금 해제·실 네트워크는 대신하지 못한다 — docs/HUMAN-CHECKS.md E [사람].

## 좁은 화면 (P3-24)
`mobile-layout.e2e.ts`: 390×844·360×800·768×1024·1024×768에서 가로 넘침(scrollWidth ≤ clientWidth), 관람 핵심 버튼 터치 대상 44px(768px 이하), 모달이 화면 안, 1024px 채팅 표시를 본다.

## 웹 관람 화면 (UI 개편 2단계 B)
`spectator-room.e2e.ts`: 새 웹 관람 화면의 기준 이미지(PC 1200×700 다크·라이트, 휴대폰 390×780 다크·라이트, 1024×600)와 배치(PC는 채팅이 오른쪽 칸에서 화면 아래까지,
휴대폰은 방송 카드 → 연주자 한 줄 → 채팅). 미리보기 `/dev/room?view=web|web-host&theme=dark|light`를 찍는다. 실제 방 동작은 `web-viewer`·`room-entry`·`host-demote`·`mobile-layout`·`mini-player`가 본다.
연주자 프로필 사진(P2-32): 미리보기에 `&photo=some`을 붙이면 사진 있는 연주자·없는 연주자·못 불러오는 주소(이름 첫 글자로 돌아간다)가 섞여 나온다 — 웹 관람(`web-room-photo-*`), 앱 믹서(`desktop-room-photo-*`), 관객 PA 탭(`audience-pa-photo-light`)의 기준 이미지.
실제 방에서 사진이 붙고(`room-state`) 바뀌고(`participant-updated`) 사라지는 흐름과 사진 요청에 `Referer`가 없는 것은 `web-viewer`가 본다.
연주자별 레벨 막대(P2-32): 미리보기에 `&levels=still`(고정 값)·`zero`(인계 중 — 0으로 자리만)를 붙여 찍는다 — 웹 관람(`web-room-levels-*`), 연주하지 않는 권한자의 관객 PA 탭(`audience-pa-viewer-levels-*`). `&levels=move`는 눈으로 볼 때 쓴다(100 ms마다 바뀐다 — 기준 이미지에 쓰지 않는다).

`performer-levels.e2e.ts`: 연주자별 레벨의 실제 흐름. ① 웹 관람 — 연주자 흉내 PC(`mocks/viewerRtc`의 `performerOffer`가 offer 전에 데이터 채널 `levels`를 만든다, `startLevels`·`stopLevels`·`levelFrame`)가 틀을 보내면 카드 막대가 생겨 움직이고, 500 ms 넘게 끊기면 사라지고, 다시 오면(seq 0부터) 다시 그린다. 틀에 실린 모르는 사람은 아무것도 만들지 못한다. ② 방송 담당 앱(가짜 Tauri, chromium만) — 실제 `MixBroadcaster`가 만든 채널(`ordered: false, maxRetransmits: 0`)로 관람자 흉내 PC가 틀을 받는다. 엔진의 레벨 묶음은 `mocks/tauri`의 `emitTauriChannel(page, 'engine_subscribe_mix', 'onLevels', …)`로 흉내 낸다. ③ 전송량 실측(관람자 1·5명, 연주자 6명, 초당 10번, `getStats`) — 숫자는 annotation `levels-bitrate`에 남는다(`--reporter=json`으로 본다). 회선이 루프백이라 실제 회선의 값이 아니다.

## 웹 관람 끝에서 끝 — 실제 서버·실제 WebRTC (P3-22b ⑧)
`real-viewer.e2e.ts`(chromium만, 시험 5개 — 한 워커에서 차례로): 다른 스펙이 가짜로 바꾸는 **시그널링 서버와 방송 상대를 진짜로** 둔다.

| 구간 | 실제 / 가짜 |
|---|---|
| 시그널링 서버 | **실제** — 따로 띄운 Node 프로세스(`server/test/e2e/signalingProcess.ts`)가 운영과 같은 `initializeWebSocket` + `signaling/*`을 돈다. 브라우저 WebSocket이 직접 붙는다(Chromium 실행 인자 `--host-resolver-rules`로 `signaling.e2e.test` → 127.0.0.1:빈 포트). 시험마다 새 프로세스 |
| 서버의 로그인 확인·방 정보 | **가짜** — 토큰 검증은 e2e 가짜 토큰(`mocks/supabase` `fakeAccessToken`)의 `sub`만 읽는 시험용 검증기, 방 정보는 표(DB 없음). 운영 서비스·비밀값을 쓰지 않는다 |
| 방송 담당(연주자 앱) | **실제 앱 화면**(다른 브라우저 컨텍스트): 연주 세션 → `MixSource` → AudioWorklet 링 → `MixBroadcaster` → `RTCPeerConnection`(Opus) + 레벨 데이터 채널. **Tauri IPC는 가짜**(`mocks/tauri`) |
| 엔진(믹스 청크·레벨 묶음) | 기본은 **계산한 값**(`real/feed.ts` `SynthFeed`). `VIEWER_FEED_BIN`을 주면 **실제 엔진** 예제 `viewer_feed`(band-engine 둘, 가짜 장치·실제 스레드·Opus·실제 UDP 127.0.0.1)가 `subscribe_mix_with_levels`로 낸 바이트를 옮긴다 — CI `Rust engine (Linux)` 잡 |
| 관람자 | **실제 앱 화면**: `useViewerAudio` → 재생 그래프, `ViewerLevels` → 연주자 카드 막대, 채팅 |
| WebRTC | **실제** ICE·DTLS·SRTP·SCTP — 단 한 기계의 루프백(손실·지터·NAT 없음) |
| 원격 연주자·신원을 속이는 사람 | **실제 WebSocket**(시험 프로세스가 서버에 직접 연다, `real/signalBot.ts`) — 엔진은 없다 |
| Supabase·서버 HTTP API | **가짜**(다른 스펙과 같은 브라우저 안 가로채기) |
| 소리 장치 | **없음**(헤드리스). 소리는 받은 트랙에 건 시험 분석기(`real/viewerProbe.ts`)로 잰다 — 스피커 청취는 [사람] |

보는 것: ① 무음일 때 RMS < 0.002, 소리를 내면 RMS > 0.008·가장 센 주파수 440 Hz ± 15·소리 패킷이 계속 온다, 소리를 낸 연주자의 막대만 움직인다,
막대와 소리의 어긋남 ≤ ±50 ms(`viewerLevelsTiming.test.ts`가 고정한 값 — 4초 동안 막대 변화와 100 ms 창 소리 크기의 상관이 가장 큰 시간차에서 앱이 더한 출력 지연을 뺀다.
시험이 묶음을 페이지로 옮기는 길이 그 구간에 밀렸으면(묶음 간격 > 180 ms) 그 구간은 버리고 다시 잰다 — 여섯 번까지, 결과는 `level-sync` 주석에 남는다), 채팅.
② 나가기 → 다시 들어오기 → 새로고침. ③ 서버 프로세스를 죽였다 다시 띄우기(재연결 배너 → 스스로 복구, 새 clientId). ④ 엔진 → 앱이 멎음(무음, 막대 자리 사라짐 → 돌아옴)과
방송 담당 앱이 닫혔다 다시 뜸. ⑤ 신원 속이기: 메시지에 실은 `userId`·`isHost`·`from`·`nickname`을 서버가 읽지 않는다(방장 아님·방장 전용 조작 거부·offer 중계 안 됨·채팅은 서버가 다시 만든다·익명은 익명).

```
npx playwright test e2e/real-viewer.e2e.ts --project=chromium                 # 계산한 피드
cd src-tauri && cargo build -p band-engine --example viewer_feed              # 실제 엔진 피드
VIEWER_FEED_BIN=<target>/debug/examples/viewer_feed npx playwright test e2e/real-viewer.e2e.ts --project=chromium
```
서버 프로세스는 `node --import tsx`로 TypeScript를 바로 돈다(루트 `npm ci`가 server 워크스페이스의 tsx를 깐다). 화면에 창을 띄우지 않는다(헤드리스).

## 합주실 대화상자·미니 플레이어 (UI 개편 2단계 C)
`room-dialogs.e2e.ts`: 방 정보·방 설정·녹음 목록·악기 선택·악기 변경 요청 대화상자와 미니 플레이어, 비밀번호 입장 카드의 기준 이미지(PC 다크, 휴대폰 라이트 등 14장),
휴대폰에서 대화상자가 화면 안에 들어오고 누르는 자리가 44px 이상인지·닫기 버튼이 가려지지 않는지, 미니 플레이어 버튼 44px과 화면 아래 알림(`--ui-bottom-notice`) 위로 올라가는지.
미리보기 `/dev/room?dialog=…`, `?view=mini|mini-performer`를 찍는다.

## 방 만들기·내 합주실·방 설정 (UI 개편 3단계 b)
`room-forms.e2e.ts`: 기준 이미지(다크·라이트 × PC·휴대폰, 검사에 걸림·실패·빈 목록 등), 휴대폰 배치·44px, 고대비·움직임 줄이기, 실제 화면에서 진짜 누르기(눌렀다 떼기)로
만들기·검사 포커스·설정·삭제·입장, 지연 조각 받기 실패. 동작 시험은 webkit에서도 돈다. 미리보기 `/dev/shell?screen=create-room`, `&dialog=my-rooms|room-edit`를 찍는다.

## 오디오 설정·앱 업데이트 알림·에코 측정 (UI 개편 3단계 d)
`audio-settings.e2e.ts`: 기준 이미지(다크·라이트 — 설정 화면과 창을 앱 창 800×600·960×600으로, 저장된 장치 없음·장치 검색 실패·찾는 중, 테스트 모니터, 지연 측정 중·결과·불안정,
합주 중의 지터 버퍼·고급, 앱 업데이트 알림 셋, 웹 안내는 휴대폰, 에코 측정 결과, 고대비 둘), 배치(스크롤이 한 곳인지·아래 줄이 늘 보이는지·가로 넘침·이름 칸과 조작 칸), Tab 순서와 포커스 표시,
움직임 줄이기, 실제 화면에서 가짜 Tauri로 독점 전환 → 테스트 시작 → 지연 측정 → 진단 내보내기 → 끄기. 미리보기 `/dev/shell?screen=audio-settings`, `?dialog=audio-settings|echo`, `&audio=…`, `&update=…`를 찍는다.

## 지연 조각 받기 실패
`lazy-recovery.e2e.ts`(chromium·webkit): 내 합주실·방 정보 조각의 JS·CSS·안쪽 묶음 받기를 실패시키고(요청 가로채기), 안내가 뜨고 화면은 그대로인지,
다시 시도하면 제 모양(스타일 포함)으로 열리는지, 조용한 미리 받기가 실패한 뒤에도 처음 누름에 열리는지, 거듭 실패하면 새로고침을 주고 합주실 안이면 먼저 묻는지,
받는 동안의 안내가 0.3초 전에는 안 보이는지(받기를 붙잡아 두고 애니메이션 시계를 옮겨 본다 — 벽시계로 재면 바쁜 기계에서 흔들린다),
키보드로 다시 시도해도 포커스가 body로 빠지지 않는지, 라우트 화면(커뮤니티)을 못 받아도 앱 틀 안에 안내가 뜨고 미니 플레이어·세션이 그대로인지를 본다.
안쪽 묶음(kit·form) 실패도 두 엔진 모두 새로고침 없이 다시 시도로 열려야 한다. 빌드 쪽 처리(`client/vite/lazyChunks.ts`)가 있는 e2e 빌드에서만 뜻이 있다 — 이유는 docs/frontend-architecture.md "지연 조각 받기 실패".
가로챈 요청은 HTTP 캐시를 거치지 않아 받는 시간 측정에는 쓰지 않는다.

## 데스크톱 앱 합주실 (UI 개편 2단계)
`desktop-room.e2e.ts`: 새 합주실 화면의 기준 이미지(다크·라이트 960×600, 800×450, 앱에서 관람 중), 창 하나에 들어가는지(페이지 스크롤 없음·낮아지면 페이더가 줄어듦),
가짜 Tauri로 본 동작(창 전체 사용·참여 요청 팝업·엔진 진단·채팅, P2-29: 방장의 "정한 마디만 울리기"·녹음 전 카운트인과 취소, 방장이 아닌 연주자는 설정 없이 바로 녹음). 기준 이미지는 엔진·서버 없이 가짜 상태로 그리는 미리보기 `/dev/room?view=performer|member|viewer&theme=dark|light`
(`src/features/room/dev`, e2e 빌드와 개발 서버에만 있다)를 찍는다. 눈으로 볼 때도 같은 주소를 연다.


## 관객 PA 탭 (P2-30 C2)
`audience-pa.e2e.ts`: 데스크톱 앱 합주실의 "관객 PA" 믹서 탭. 미리보기 `/dev/room?view=performer|viewer&pa=tab|listening|empty|undelivered|closed`로 본다.
기준 이미지(다크·라이트 × 1280×800·800×450: 관객 PA 탭 / 권한 없는 연주자의 탭 없는 화면, 960×600: 듣는 중·연주자 없음 다크·라이트, 연주하지 않는 권한자, 전달 안 됨 안내, 탭이 닫힌 안내, 듣기 전 안내 대화상자),
배치(1280×800~800×450에서 안내가 떠 있어도 페이지 스크롤 없음·도구 줄이 겹치지 않음)와 동작(권한이 없으면 탭·`관객 PA` 글자가 DOM에 없음, 조작하면 값이 따라 바뀌고 개인 믹서 값은 그대로, 탭을 떠나면 듣기가 꺼짐,
모니터링을 꺼 둔 사람의 듣기 전 안내와 다시 보지 않기, 기본값으로 확인, 연주하지 않는 권한자의 "방송으로 듣는 중"과 채널 레벨 막대 없음, 연주자가 없으면 그 글자도 없음). 서버·엔진과의 왕복은 가짜 명령이라 보지 못한다 — 규칙은 `paSession`·`paLogic`·`PaMixer` 단위 시험, 실제 소리는 [사람](../../docs/HUMAN-CHECKS.md).

## 음원 함께 재생 (P2-38 C2)
`backing.e2e.ts`: 데스크톱 앱 합주실 왼쪽 칸의 음원 칸. 가짜 Tauri(엔진 커맨드는 정해 둔 값만 답한다) + 가짜 시그널링(`backing-control`·`backing-ready`는 기록만 하고,
서버가 돌려주는 `backing-state`는 시험이 `pushToRoom`으로 보낸다) + 가짜 서버 API(`/api/rooms/:id/backing-track/*`, 기록 목록)로 기록에서 고르기 → 적재 → 준비 → 재생 →
답이 없는 조작 안내, 파일 올리기의 품질 경고(HE-AAC)를 본다. 모양은 미리보기 `/dev/room?view=performer&backing=<상태>`로 상태마다 넘침이 없는지 보고 주요 상태의 기준 이미지와 비교한다.
실제 엔진의 소리·동기는 보지 못한다 — docs/HUMAN-CHECKS.md [사람]

## 테마와 색 대비 (UI 개편 5단계)
- **색 구성은 다크로 못 박는다**(`playwright.config.ts`의 `colorScheme: 'dark'`). 앱은 시스템 설정을 따르므로, 못 박지 않으면 실행 기계·Playwright 기본값(라이트)에 따라 실제 화면의 테마가 달라진다.
  미리보기(`/dev/*`)의 테마는 주소의 `?theme=`이 정한다. 라이트·시스템 변경을 보는 시험만 그 안에서 `emulateMedia`로 바꾼다.
- `theme.e2e.ts`(chromium·webkit): 앱 묶음(JS)을 붙잡아 둔 채로도 `<html data-theme>`·바탕색·`color-scheme`이 이미 맞는지(첫 그리기 — 저장값·시스템 설정의 조합, 모르는 저장값, 저장소 막힘, 가짜 Tauri),
  시스템 설정을 바꾸면 '시스템 설정'일 때만 따라가는지, 프로필에서 고르면 새로고침 뒤에도 남고 고른 표시가 맞는지, 열려 있는 다른 탭이 따라오는지, 휴대폰 320px에서 누르는 자리.
- `contrast.e2e.ts`: 미리보기 화면 전부(`/dev/shell` 60개 상태 × PC·휴대폰, `/dev/room` 12개 × 앱 창·휴대폰, `/dev/ui`)를 다크·라이트로 열어 **실제로 그려진** 글자·아이콘·레벨 막대 채움의 대비를 잰다
  (글자 4.5:1, 큰 글자·아이콘·채움 3:1 — 재는 법은 `contrast.ts`: 조상의 배경을 알파로 겹치고 opacity를 섞는다. 그라디언트 면(UI A+의 단추·채널 판·표시창)은 색 멈춤을 모두 바탕 후보로 놓고 **가장 낮은 대비**로 판정한다). 기준 이미지는 "지난번과 같은가"만 보므로, 바탕과 같은 색의 아이콘 같은 것은 여기서 걸린다.
  빼는 것: 꺼진 조작 요소, focus 상태. 마우스를 올린 상태는 맨 아래 시험이 몇 곳(합주실 목록·커뮤니티의 줄, 테마 고르기, 합주실 단추)에서 따로 잰다. 그림(url) 위라 바탕을 알 수 없는 것은 실패로 알린다(넘어가려면 `UNKNOWN_ALLOWED`에 이유와 함께).
  기준 이미지 비교는 `test.ts`의 `expect`가 "무른" 단정으로 돌린다 — 다르면 시험은 실패하지만 멈추지 않아, 한 번의 실행에서 다른 이미지가 모두 `-actual`로 남는다(허용 오차는 그대로). 새 화면·상태를 만들면 목록(`SHELL`·`ROOM`)에 더한다.

## 격리 방식
- `vite.config.ts`: 앱을 `env.ts`의 가짜 주소(`*.e2e.test`)로 따로 빌드한다. `envDir`를 빈 폴더로 돌려 개발자 `client/.env`를 읽지 않는다.
- `mocks/`: 브라우저 안에서 요청을 가로챈다(Playwright `context.route` / `routeWebSocket`).
  - `supabase.ts` Auth(로그인·세션·사용자), REST(`postgrest.ts` 메모리 DB), Realtime(Phoenix join/heartbeat)
  - `api.ts` 서버 HTTP API (`mock.api.on('POST /api/...', handler)`로 테스트마다 덮어쓰기)
  - `signaling.ts` 시그널링 WS (welcome → auth-result → join/room-state, 비밀번호 실패·제한, 채팅)
  - `index.ts` 토스 SDK 스텁, **guard**: 앱·mock 호스트 밖으로 나가는 HTTP/WS는 차단하고 테스트를 실패시킨다
- `build-safety.e2e.ts`: 빌드 산출물에 가짜 env 값이 모두 있고, 운영 흔적(`*.supabase.co`, `fly.dev`, `vercel.app`, JWT 형태 키, 토스 실키)이 없는지 확인 (guard와 이중 방어)
- 포트: 실행마다 OS가 준 빈 포트(`port.ts`, 환경변수 `E2E_PORT`로 덮어쓰기). 여러 워크트리·CI self-hosted runner가
  같은 PC에서 동시에 돌려도 겹치지 않는다. `strictPort` + `reuseExistingServer: false` — 포트를 못 잡으면 다른 포트로 넘어가거나
  다른 워크트리의 서버(실제 env 빌드)에 붙지 않고 실패한다.
  빌드는 포트를 고르기 전에 끝내므로 "빈 포트 확인 → 바인딩" 틈은 vite preview 기동 시간뿐이다(선택된 포트는 실행 첫 줄 `[e2e] 미리보기 포트 …`).
  같은 워크트리에서 두 실행을 겹치면 빌드 산출물(`e2e/.dist`)·결과 폴더를 공유하므로 권장하지 않는다.

## 한계
- **RLS 미구현**: 메모리 PostgREST는 Authorization을 보지 않는다. DB 권한 거부(남의 댓글 수정 등)는 E2E가 보장하지 않는다 — server/test의 마이그레이션 테스트와 개발용 DB E2E 모드에서 다룬다.
- 시그널링 비밀번호 실패 제한은 서버 코드(`server/src/lib/roomPassword.ts`의 `PasswordAttemptLimiter`·운영 기본값)를 그대로 import한다. 그 밖의 시그널링 의미(승인 요청·WebRTC 등)는 구현하지 않으며, 모르는 메시지 타입은 위반으로 실패한다.

## 테스트 작성
- `import { test, expect } from './test'` — 자동 fixture가 테스트 끝에 **콘솔 에러 0**과 **mock 위반 0**을 검사한다.
  의도한 실패 응답(예: 503)은 `consoleErrors.allow(/패턴/)`로 그 테스트에서만 허용한다.
- 로그인 상태: `await mock.loginAs(ALICE)` 후 `page.goto(...)`.
- 고정 데이터는 `fixtures/` (테스트마다 새 DB 사본). 상태 확인은 `mock.supabase.db.table('posts')`, `mock.api.calls`, `mock.signaling.received`.
- 파일 이름은 `*.e2e.ts` (vitest가 `*.test.ts`/`*.spec.ts`를 집어 가므로).
- 셀렉터는 역할·텍스트 우선, 부족하면 최소한의 `data-testid`만 앱에 추가한다.

## 계산 스타일 스냅샷 (CSS 구조 정리용, CI 밖)
CSS 파일 분리·import 위치 이동·지연 로딩이 화면을 바꾸지 않았는지 확인하는 수동 도구(P3-2 ③-3). 주요 화면·상태 32개에서
모든 요소(+ `::before`/`::after`)의 `getComputedStyle` 주요 속성을 DOM 경로 키로 JSON에 덤프하고 두 덤프를 비교한다.

```sh
STYLE_SNAPSHOT_OUT=../../style-base npm run e2e:styles    # 정리 전 커밋에서 기준
STYLE_SNAPSHOT_OUT=../../style-after npm run e2e:styles   # 정리 후
node e2e/tools/style-diff.ts ../../style-base ../../style-after   # 차이 0이어야 병합 (차이가 있으면 종료 코드 1)
```
화면 목록·속성·한계(:hover 등 상호작용 상태, 열지 않은 모달, 1280px 한 폭)는 `tools/style-snapshot.tool.ts` 머리말.
