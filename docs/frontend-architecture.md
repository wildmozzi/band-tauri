# 프런트엔드 구조 (client/src)

실시간 합주 앱의 프런트(React 18 + Vite, 데스크톱은 Tauri WebView, 웹은 Vercel) 목표 구조와 규칙.
목표는 **바뀌는 이유가 같은 코드는 한곳에, 의존은 한 방향으로** — 기능을 고치거나 지울 때 그 기능 폴더만 보면 되게 한다.

**대상 브라우저**(빌드 하한, `client/vite/browserTargets.ts`): `es2020, edge88, firefox78, chrome87, safari14` — vite 5 기본값을 vite 8에서도 명시해 유지한다(웹 관람은 링크로 들어오므로 구형 iPhone 포함). JS·CSS(`cssTarget`) 모두 이 값이고, 빌드된 CSS에 미디어 쿼리 범위 문법(`width<=`)이 없는지 `e2e/bundle-budget`이 검사한다. 하한을 올릴지는 사용자 결정이다(값과 득실은 [이력](frontend-architecture-history.md#대상-브라우저-하한)).

- 구조 **결정**의 기준은 [ARCHITECTURE-DECISIONS.md](ARCHITECTURE-DECISIONS.md)(D0·D3). 이 문서는 그 결정의 프런트 상세이며, 다르면 ADR이 맞고 이 문서를 고친다.
- 엔진(Rust) 계약은 [overhaul/native-engine-design.md](overhaul/native-engine-design.md). 이 문서는 그 위의 TS 계층만 다룬다.
- 규칙은 ESLint로 강제한다(6절). 문서와 lint가 다르면 lint가 맞고 문서를 고친다.
- 서버(`server/`, 시그널링 `server/src/signaling/*`)는 이 문서 범위 밖이다. 구조는 [server-architecture.md](server-architecture.md)에서 다룬다.
- 화면마다의 배치·부품·접근성 기록은 [frontend-screens.md](frontend-screens.md), 규칙이 왜 그렇게 정해졌는지(측정·조사·옛 값 옮기기)는 [frontend-architecture-history.md](frontend-architecture-history.md). 이 문서는 **지금 지킬 규칙**만 적는다.

## 1. 계층과 의존 방향

```
            ┌──────────────────────────────────────────────┐
  app/      │ main.tsx 진입 → App(전역 Provider·라우트·셸)  │   기능을 조립만 한다
            └───────────────┬──────────────────────────────┘
                            │ features/<x>/index.ts 만
            ┌───────────────▼──────────────────────────────┐
  features/ │ room · rooms · auth · settings · payment ·   │   기능 = 화면 + 상태 + 서버 호출
            │ profile · community · home · demo-*          │   다른 기능은 index.ts로만, 순환 금지
            └───────┬───────────────────────┬──────────────┘
                    │                       │
            ┌───────▼──────────┐            │
  native/   │ 엔진 브릿지       │            │   Tauri 커맨드 래퍼·연주 세션·관람 방송
            │ (React 몰라도 됨) │            │   features를 모른다
            └───────┬──────────┘            │
            ┌───────▼───────────────────────▼──────────────┐
  shared/   │ ui(공용 컴포넌트·토큰) · lib(supabase·apiUrl…) │   어떤 기능도 모른다
            │ · test(테스트 도우미)                          │
            └──────────────────────────────────────────────┘
```

| 계층 | 넣는 것 | import해도 되는 것 |
|---|---|---|
| `app/` | 진입 조립: Provider 순서, 라우트 표(`routeTable.ts`)·화면 연결(`routes.tsx`), 앱 셸(내비게이션), 탭 제목, QueryClient, 전역 CSS(`index.css`), 404 | features(index만), native, shared |
| `features/<x>/` | 한 기능의 화면·컴포넌트·훅·상태·서버 호출·순수 로직·CSS·테스트 | 자기 폴더 전부, 다른 기능의 `index.ts`, native, shared |
| `native/` | 엔진 Tauri 커맨드 래퍼(`engineApi`, 계약 타입은 `engineTypes`에 두고 `engineApi`가 다시 내보낸다), 연주 세션 컨트롤러(`performSession`)와 그 React 어댑터(`useNativeSession`), 관람자 방송(`mixBridge`), 엔진 설정·측정·업데이터 | 자기 폴더, shared |
| `shared/` | 기능과 무관한 재사용 코드. 두 기능 이상이 쓰고 어느 기능의 규칙도 담지 않는 것만 | 자기 폴더 |

왜 이 방향인가:
- **native는 기능 아래에 있다.** 엔진 브릿지는 "합주실" 화면이 없어도 성립해야 하고(측정 도구·설정 화면·테스트에서도 쓴다), 엔진 계약이 바뀔 때 고칠 곳이 한 폴더로 모인다. 그래서 native는 React 없이 테스트 가능한 컨트롤러(클래스·순수 함수)를 중심에 두고, React 연결은 얇은 훅 하나(`useNativeSession`)로 끝낸다.
- **데스크톱 전용 코드는 지연 묶음이다(웹 관람 묶음 분리).** 웹 첫 화면 JS(gzip 상한 172 kB — `e2e/bundle-budget`, 2026-12-29 잰 값 168 kB)에 엔진 런타임과 데스크톱 화면을 싣지 않는다.
  - 첫 화면 모듈은 묶음 둘(`vendor` = node_modules, `first` = 우리 코드 — `vite/preloadDeps.ts`의 `FIRST_LOAD_CHUNKS`)로 모은다. 번들러가 공유 모듈마다 작은 묶음을 만들게 두면(33개였다) 같은 코드가 압축이 덜 돼 15 kB쯤 더 든다. 같은 플러그인이 지연 조각의 "미리 받을 목록"에서 이미 받은 첫 화면 묶음 이름을 뺀다. supabase에서 쓰지 않는 부분(관리자 API·Realtime presence 등)은 `vite/supabaseSlim.ts`가 빈 것으로 바꾼다 — 그 기능을 쓰게 되면 그 목록에서 뺀다(쓰면 바로 던진다).
  - 연주 세션 본체(`performSession`·`sessionLogic`과 3절의 하위 객체)와 관람 방송(`mixBridge` — `mixRing`·`mixSource`·`mixBroadcaster`)은 `native/nativeRuntime` 묶음에만 있고, `native/runtimeLoader`가 데스크톱 앱에서만 동적 import한다. 데스크톱 앱은 `main.tsx`에서 이 묶음을 받은 뒤 첫 그리기를 해 합주실이 처음부터 진짜 세션을 갖는다. 관객 PA 세션(`paSession`과 그 규칙 `paLogic`, P2-30)도 이 묶음에만 있다 — 첫 화면 코드는 형식과 빈 값(`native/paView`)만 쓰고, 웹에는 PA 세션이 없다(`runtimeLoader.createPaSession`이 주는 함수가 null을 돌려준다). 웹은 시작한 적 없는 세션과 똑같이 동작하는 `idleSession`을 쓴다(같은지 `idleSession.test.ts`가 비교). 데스크톱에서 불러오기에 실패하면 엔진 없는 세션으로 시작하고 연주 시작 때 다시 불러온다(`runtimeLoader`의 `DeferredPerformSession`) — 또 실패하면 앱 재시작 안내.
  - 이 묶음 전용 모듈은 묶음 밖에서 **값으로 정적 import하지 않는다**(`import type`은 괜찮다). 모듈과 import해도 되는 파일의 목록은 `native/nativeSplit.test.ts`의 `RUNTIME_ONLY`다 — 데스크톱 전용 모듈을 새로 만들면 거기에 더한다.
  - 데스크톱 화면도 지연 묶음이다: 합주실 화면(`features/room/components/desktop/DesktopRoom` — `desktopRoomLoader`), 연주 중에만 그리는 조각(`desktop/performerUi` — `performerUiLoader`), 에코 측정 `EchoMeasure`, 진단 내보내기 버튼 `DiagnosticsExportButton`은 `shared/lib/preloadable`로 두고, 데스크톱 앱은 `main.tsx`에서 받아 둔 뒤 그린다(폴백 없이 바로 그림). 화면과 연주자 조각은 따로 받는다 — 조각만 못 받으면 그 자리에만 "다시 시도"가 뜬다. 데스크톱만 쓰는 순수 함수(`desktop/engineText`·`engineDiagLines`·`mixerModel`)도 `desktop/`에 둔다. 지연 화면은 **항상 로더로** 받는다 — 정적 import가 한 곳이라도 생기면(예: 미리보기) 그 코드가 첫 화면과 같이 쓰는 묶음으로 올라간다.
  - 웹·데스크톱이 같이 쓰는 모듈은 웹 첫 묶음에 통째로 실린다(다른 묶음이 쓰는 export는 지워지지 않는다). 그래서 **웹에도 필요한 것만** 둔다: 신호 해석·문구 `performSignals`, 방송 담당 선정 `broadcastLogic`. 데스크톱에서만 쓰는 것은 따로 둔다 — 연주 중 문구 `performMessages`·`performErrorText`, 엔진 오류 코드 목록 `engineErrors`(첫 화면 코드는 `engineEnv`의 `engineErrorMessage`만 쓴다), 테스트 모니터 리셋 문구 `testMonitorReset`과 루프백 보정값 `loopbackOffsetStore`(둘 다 테스트 모니터 컨트롤러 `features/settings/testMonitorController`가 동적 import한다. 첫 화면 `Navigation`이 쓰는 이벤트 이름만 `audioSettingsEvents`).
  - 웹 첫 화면 코드가 쓰는 엔진 쪽 이름(`isNativeApp`·`engineErrorMessage`·`MAX_PERFORMERS` 같은 상수)은 `engineEnv`에서 가져온다 — `engineApi`를 값으로 import하면 커맨드 래퍼 전부와 `@tauri-apps/api/core`가 첫 묶음에 실린다(`engineApi`도 같은 이름을 다시 내보내 데스크톱 지연 묶음은 어느 쪽이든 된다). 첫 화면 묶음에 드는 모듈이 `engineApi`를 값으로 가져오지 않는지는 `native/nativeSplit.test.ts`가 허용 목록으로 본다.
  - 앱 업데이트 본체 `native/updater`(+ `@tauri-apps/plugin-updater`)는 지연 묶음(배너 `UpdateNotice`·설정 화면)만 값으로 import한다. 앱 루트는 `features/settings/UpdateNoticeGate`가 데스크톱에서만 배너를 동적 import하고(실패면 null), 합주실의 방 참여 여부(연주 중 설치 보류)는 첫 화면용 `native/updaterGate`가 들고 있다가 본체가 뜰 때 넘긴다.
  - 오디오 설정 Provider: 컨텍스트·훅·모양은 첫 묶음의 `features/settings/audioSettingsHook`(쓰는 쪽은 `useAudioSettings`를 여기서 받는다), 본체 `AudioSettingsContext`(계정 설정 읽기·저장, 장치, 테스트 모니터 — 수명은 React 밖 `testMonitorController`, #308 L4)와 엔진 설정 규칙 `native/engineConfig`는 지연 묶음이다. 입구 `AudioSettingsGate`가 데스크톱 앱에서는 `main.tsx`가 받아 둔 본체를 그리고(받지 못하면 앱 대신 안내와 다시 시도), 웹에서는 고정값 `webAudioSettings`를 넣는다(설정 화면은 "데스크톱 앱 전용" 안내만). 첫 화면 코드가 기본값이 필요하면 `native/engineConfigDefaults`에서 가져간다.
  - 스타일은 CSS Modules라 지연 CSS로 같이 간다(묶음 순서에 기대지 않는다).
  - 검사: `nativeSplit.test.ts`(값 import), e2e `bundle-budget.e2e.ts`(하위 의존까지 첫 화면 JS에 없는지, 첫 화면 JS gzip 상한).
- **음원 함께 재생(P2-38)도 같은 지연 묶음이다.** 컨트롤러 `native/backingSession`은 `PerformSession`이 갖고(`session.backing`, 웹은 null), 상태는 `perform.backing`으로 스토어에 미러된다. 서버 HTTP는 `features/room/backingApi`에 있고 native가 features를 import하지 못하므로 `RoomProvider`가 세션 환경(`SessionEnv.backing.http`)에 동적 import로 넣어 준다. 화면은 `hooks/useBackingControls`·`hooks/useBackingPicker`만 쓴다(표시용 순수 함수는 `features/room/backingModel`). 계약: [backing-track-design.md](overhaul/backing-track-design.md) 3.8절.
- **shared는 맨 아래.** shared가 기능을 알면 "공용"이 아니다. 기능 하나만 쓰는 코드는 shared로 올리지 않는다(쓰는 곳이 둘이 된 뒤에 올린다).
- **기능끼리는 공개 API(`index.ts`)로만.** 내부 파일 이름·구조를 바꿔도 다른 기능이 깨지지 않는다. 기능 간 의존은 **비순환**이어야 한다(순환이면 둘 중 하나의 책임이 잘못 나뉜 것).

## 2. 폴더 지도

```
client/src/
├─ main.tsx                 진입점(index.html이 가리킴). 전역 CSS 순서: tokens → (앱) → index
├─ app/                     App.tsx, routes.tsx, routeTable.ts, pageTitle.ts, queryClient.ts, NotFound.tsx,
│                           shell/(앱 틀: AppFrame·SiteHeader·Navigation — [화면 문서](frontend-screens.md) "앱 틀"), index.css(전역 스타일 — 모든 화면의 바탕),
│                           dev/(부품 미리보기 UiPreview, 앱 틀 미리보기 ShellPreview — 개발·e2e 빌드만)
├─ features/
│  ├─ room/                 합주실 안(라이브 세션): 입구(RoomDetail — 방 정보·입장·화면 고르기)·데스크톱 앱 화면·웹 관람 화면·채팅·미니 플레이어
│  │  ├─ state/             RoomSessionStore·signalReducer·RoomProvider(디스패처)·JoinLifecycle(입장·재연결)·선택자 훅(roomHooks)·미디어 훅(시그널링·관람 수신·웹 믹서·녹음)
│  │  ├─ components/        두 화면이 함께 쓰는 조각(채팅 RoomChat, 참여 요청 팝업 RequestsPopover, 연주자 메뉴 PerformerMenu, LevelMeter, 모달, 안내 띠)
│  │  │  ├─ desktop/        데스크톱 앱 합주실 화면([화면 문서](frontend-screens.md) "데스크톱 앱 합주실 화면") — 지연 묶음
│  │  │  └─ spectator/      웹 관람 화면([화면 문서](frontend-screens.md) "웹 관람 화면") — 웹 첫 화면 묶음
│  │  ├─ hooks/             화면 전용 훅(입장/퇴장·방장 동작·설정 폼·메트로놈 조작·엔진 녹음 등)
│  │  └─ dev/               합주실 미리보기(/dev/room — 개발·e2e 빌드만)
│  ├─ rooms/                방 카탈로그: 목록·만들기·내 방 관리, 방 모델·서버 상태(조회/수정/삭제), 입장 규칙(비밀번호·코드·초대 링크)
│  │  ├─ components/        그리기만 하는 조각(목록 RoomListView·RoomRow·RoomCodeJoin·GenreFilter, 만들기 CreateRoomView, 내 합주실 MyRoomsDialog, 방 설정 RoomEditDialog, 같이 쓰는 RoomExtras)
│  │  ├─ form/              방 입력 폼의 모양 — 만들기·내 합주실 설정·합주실 안의 방 설정(room)이 같이 쓴다. 지연 묶음에서만 import하는 두 번째 공개 입구([화면 문서](frontend-screens.md) "방 만들기·내 합주실")
│  │  └─ dev/               합주실 화면 미리보기와 가짜 방(/dev/shell — 개발·e2e 빌드만)
│  ├─ auth/                 로그인 세션(AuthProvider·useAuth·useRequireAuth)·로그인 화면(지연 묶음), 사용자 프로필 데이터(profiles 테이블 query·프로필 사진 URL `profilePhotoOf`)
│  ├─ settings/             오디오 장치 설정(AudioSettingsProvider)·지연/에코 측정·진단 내보내기·개발 서버 대상·앱 업데이트 알림·설정 화면
│  ├─ payment/              요금제·결제(Toss)·구독 상태(PremiumProvider·usePremium)·플랜 안내. account/는 프로필의 이용권 관리 조각 — 지연 묶음에서만 import하는 두 번째 공개 입구
│  ├─ profile/              프로필 화면
│  ├─ community/            게시판(목록·상세·작성·수정·댓글·이미지 업로드) — 모양은 components/, 미리보기는 dev/
│  ├─ home/                 홈 화면
│  ├─ demo-karaoke/         노래방·음원 분리(stems)·악보 재생 데모 (합주 목표 밖)
│  ├─ demo-recording/       브라우저 녹음 데모
│  └─ demo-mixlab/          믹스 연습 데모
├─ native/                  엔진 브릿지(위 1절). testing/은 시험용 가짜(fakePerformSession) — 테스트에서만 import
└─ shared/
   ├─ ui/                   cx, 디자인 토큰(tokens.css), 앱 내려받기 버튼(AppDownloadButton), kit/, theme/
   │  ├─ kit/               디자인 부품(5절). core.ts는 웹 첫 화면용 작은 입구
   │  └─ theme/             테마 고르기 부품(ThemeChoices)·이름과 아이콘(themeChoiceInfo) — 5절 "테마"
   ├─ lib/                  supabaseClient, apiUrl·authHeaders·apiRequest(서버 API 호출 공통), uploadError·signedUpload(서명 URL 업로드 3단계), brand, devServerTarget, theme·useTheme(테마 전환), appChrome(앱 틀 숨김 요청), preloadable, removeQueriesWhenUnobserved(지운 글·방의 상세 캐시 정리), webrtcAudio, database.types
   └─ test/                 테스트 도우미(queryWrapper, supabaseMock) — 테스트에서만 import
```

### 기능별 책임과 의존

| 기능 | 책임(바뀌는 이유) | 의존하는 기능 |
|---|---|---|
| auth | 로그인·회원가입·세션, 사용자 프로필 행(닉네임·오디오 설정 저장) | — |
| rooms | 방 목록·생성·수정·삭제, 방 데이터 모델, 입장 규칙(비밀번호 형식·방 코드·초대 링크·입장 거부 사유) | auth |
| settings | 오디오 장치·버퍼 설정과 테스트, 지연·에코 측정, 진단 내보내기, 앱 업데이트 | auth |
| room | 합주 세션: 시그널링 입장/재연결, 연주자 목록, 엔진 연주 시작/정지, 관람 수신·방송, 개인 믹서, 메트로놈, 채팅, 참여 요청, 녹음, 미니 플레이어 | auth, rooms, settings |
| payment | 플랜·결제·구독 상태 | auth, rooms(정원 상한) |
| profile | 프로필 화면 | auth, payment |
| community | 게시판 | auth |
| home | 홈 | auth, payment |
| demo-karaoke | 노래방·음원 분리 (합주 목표 밖 데모) | auth |
| demo-recording, demo-mixlab | 데모 화면 (합주 목표 밖) | — |

데모(`demo-*`)는 다른 기능이 import하지 않는다(app의 라우트와 dev 미리보기만 참조). 지우는 법은 9절.

`room`과 `rooms`를 나눈 이유: 방 **카탈로그**(DB의 rooms 행을 만들고 고치는 일)와 방 **안의 실시간 세션**(WS·엔진·WebRTC)은 바뀌는 이유와 속도가 전혀 다르다. 세션 쪽이 카탈로그를 쓰고(방 상세 조회, 정원 표시), 반대 방향은 없다.

오디오 설정 저장 위치(`settings/AudioSettingsContext`·`deviceLocalSettings` — 데스크톱 앱에서만 돈다. 웹은 계정 설정을 읽지도 저장하지도 않는다, `AudioSettingsGate`): 계정(`profiles.audio_settings`, 로컬 캐시 `band_engine_config_v2`)에는 코덱·프레임·모노/스테레오·지터·리샘플러만 올린다. PC마다 다른 값 — 드라이버·장치 id·입력 채널·장치 버퍼(`DEVICE_LOCAL_KEYS`, `band_device_settings_v1`)와 스레드 정책(`band_thread_policy_v2`) — 은 그 PC의 localStorage에만 두고 계정 값으로 덮어쓰지 않는다(같은 PC에서 계정을 바꿔도 장치 설정은 그대로). 저장된 장치가 이 PC에 없으면 엔진 시작 때 이번 실행만 기본 장치로 넘어간다(`native/deviceFallback`). 설정 화면은 입력 절 맨 위에 "이 PC에만 저장" 한 줄을 보인다. 이 PC에 저장값이 없을 때 처음 정하는 순서와 옛 키 옮기기는 [이력](frontend-architecture-history.md#오디오-설정-저장-위치-옛-값-옮기기).

`auth`가 프로필 데이터(profiles 테이블)를 갖는 이유: 회원가입이 프로필 행을 만들고, 설정(오디오 설정 저장)·합주실(방장 닉네임)·프로필 화면이 모두 그 행을 읽는다. 프로필 **화면**만 `profile`에 둔다. 첫 화면(내비게이션)이 쓰는 프로필 사진 URL도 `auth`에 둔다 — 첫 화면이 지연 라우트 기능(`profile`)의 index.ts를 정적으로 import하면 그 화면 전체가 첫 묶음에 실린다(`e2e/bundle-budget`이 검사). 데이터까지 `profile`에 두면 auth ↔ profile 순환이 생긴다(프로필 화면은 로그인 가드를 쓴다).

## 3. 상태 관리 원칙

상태는 **어디서 오고 얼마나 자주 바뀌는가**로 나눈다. 한 컨텍스트에 성격이 다른 상태를 섞지 않는다.

| 종류 | 도구 | 위치 | 예 |
|---|---|---|---|
| 서버 상태(DB/HTTP) | TanStack Query | `features/<x>/queries.ts` — 쿼리 키·API·무효화 규칙을 파일 머리 주석에 | 방 목록·상세, 게시글, 프로필, stems 기록 |
| 실시간 세션 상태(WS·엔진·WebRTC) | React 밖 스토어/컨트롤러(`subscribe`·`getSnapshot`) + 선택 구독 훅 | 엔진: `native/performSession`(클래스) → `useNativeSession`. 방: `features/room/state`의 `RoomSessionStore` → `useRoomSelector`(4절) | 연주 단계, 연주자 목록, 엔진 통계, 채팅 |
| 앱 전역 클라이언트 상태 | 컨텍스트(작게) | 그 상태를 가진 기능(`AuthProvider`·`AudioSettingsProvider`·`PremiumProvider`·`RoomProvider`) | 로그인 사용자, 오디오 설정 |
| UI 상태 | `useState` 로컬 | 쓰는 컴포넌트 | 모달 열림, 입력값 |
| 기기 저장 선호 | 작은 저장소 함수(주입 가능한 storage) | 그 값을 쓰는 기능/계층 | 메트로놈 볼륨, 루프백 보정값, 방 비밀번호 기억 |

실시간 세션 상태 규칙:
1. **로직은 React 밖에.** 상태기계·재시도·직렬화는 순수 함수나 클래스로 두고 단위 테스트한다(`sessionLogic`, `performSession`, `relayLogic`, `restartLogic`, `performRequestState`, `roomAccess`, `joinLifecycle`, `signalingClient`, `testMonitorController`). 훅은 그 결과를 React 상태로 옮기기만 한다.
2. **선택 구독.** 엔진 통계(500ms)·레벨 미터(수십 ms)·녹음 시간(1s)처럼 자주 바뀌는 값을 입장 상태·채팅과 한 객체(컨텍스트)로 내보내면 미니 플레이어·업데이트 알림까지 매 틱 다시 그린다. 상태는 외부 스토어에 두고 컴포넌트는 필요한 조각만 `useSyncExternalStore`로 구독한다(4절). 컨텍스트에는 바뀌지 않는 것(스토어·명령 객체)만 둔다.
3. **명령은 안정 참조.** `joinRoom`·`sendChatMessage` 같은 함수는 `useCallback`/ref로 고정해 소비자의 effect·memo가 쓸데없이 다시 돌지 않게 한다.
4. **신원은 서버가 붙인 값만.** 시그널링 메시지의 `from`/`oderId`는 서버가 붙인 값만 쓰고, 다른 클라이언트가 보낸 `isHost`/`userId`를 권한 근거로 쓰지 않는다(CLAUDE.md 서버 규칙의 클라이언트 쪽 짝).

### 연주 세션의 하위 객체 (#308 H1)

`PerformSession`은 엔진 시작·정지 큐와 세대 번호, 시그널 분배, 화면에 내보내는 상태(`PerformState`)만 갖는다. 한 가지 일(릴레이 토큰, 음원 …)의 타이머·필드는 하위 객체가 갖고, 세션은 수명만 알려 준다. 본보기는 `BackingSession`과 `PerformRelay`(`native/performRelay.ts`), `PeerConnector`(`native/peerConnector.ts` — engine_add_peer와 실패 재시도), `DeviceRecovery`(`native/deviceRecovery.ts` — 장치 분실·드라이버 리셋 자동 재시작), `PerformMetronome`(`native/performMetronome.ts` — 공유 메트로놈: 방장 계획 줄·마디 끝 정지 타이머, 따르기, 재시작 때 기억)이다. 새 조각도 같은 모양으로 뗀다. 세션의 바깥 형식(`EngineBackend`·`SessionEnv`·`PerformState`·`StartOptions` …)은 `native/performTypes.ts`에 있고 `performSession`이 다시 내보낸다 — 하위 객체는 세션을 import하지 않으려고 `performTypes`에서 바로 받는다.

- **파일**: `native/` 바로 아래, 한 조각에 한 파일과 그 시험 파일(`performRelay.ts` + `performRelay.test.ts`). 세션만 값으로 import하므로 `nativeSplit.test.ts`의 `RUNTIME_ONLY`에 더한다.
- **받는 것**: 자기가 쓰는 엔진 커맨드만 담은 좁은 인터페이스(`RelayEngine`), 세션이 만들어 주는 host, 옵션(`now`는 세션의 시계 그대로). host에는 통로(`send`·`enqueue`)와 조회(`isRunning`·`generation`), 그리고 상태를 알리는 콜백만 둔다. 통로·조회 넷은 `native/performHost.ts`의 `PerformHost`로 세션이 한 번만 만들고, 조각마다 자기 콜백을 얹어 넘긴다 — 각 조각의 host 형식은 그중 쓰는 것만 고른다(`Pick<PerformHost, …>`). 하위 객체는 `PerformSession`을 import하지 않고 세션의 필드를 직접 만지지 않는다.
- **엔진을 멈추고 다시 여는 일은 세션의 것**이다(세대·큐·서버 알림·방장 메트로놈 기억이 걸려 있다). `DeviceRecovery`는 엔진 커맨드를 직접 부르지 않고 host의 `stopForRestart`·`restartWith`·`stopWithError`·`gaveUp`으로 세션에 시킨다 — 언제·어떤 설정으로 다시 열지(디바운스, 반복 상한, 재시도 사다리, 대기 중 취소)만 정한다. 세션은 재시작 중인지(`active`)만 묻고, 바깥 정지 때 `cancel()`을 부른다.
- **재시작의 상태와 판단은 순수 모듈 `native/restartLogic.ts`**(#308 H2)에 있다. 상태는 주인별로 하나씩이다: 세션의 `RestartState`(재시작이 남겨 둔 일 — 새 엔진에서 다시 켤 방장 메트로놈, 서버에 밀린 연주 중단 알림)와 `DeviceRecovery`의 `DeviceRestartRun`(장치 재시작 한 번 — 사유와 마지막 시작 실패 사유. 있으면 재시작 중이고, 대기에서 깨어난 반복문은 그것이 제 객체인지로 취소를 안다). 엔진 시작이 실패했을 때 "재시작을 이어 감 / idle + 서버에 알려야 함 / idle"은 `startFailureOutcome`의 표가 정한다. 재시작 경합을 고칠 때는 깃발을 더하지 말고 이 상태·표와 그 시험(`restartLogic.test.ts`)을 먼저 고친다. `RestartState`의 방장 메트로놈 쪽을 바꾸는 자리는 `PerformMetronome`의 메서드 셋뿐이다: `rememberForRestart`(재시작 앞 정지 직전 — 따르는 쪽에 정지를 알리고 기억), `restoreAfterRestart`(새 엔진에서 다시 켬 — 켜기 전에 버린다), `forgetForRestart`(사용자 시작·바깥 정지·장치 재시작 포기 — 세션이 부른다). 상태는 세션에 하나로 두고 host의 `restartState`·`setRestartState`로 건넨다(밀린 알림 쪽은 세션만 바꾼다). 세션의 세대 번호(`gen`)는 재시작 전용이 아니라 그대로 세션에 있다. 재시작 앞 정지(engine_stop)를 기다리는 사이의 바깥 정지는 세션의 `outerStops`(바깥 정지 횟수)로 안다 — 그사이 사용자가 멈췄으면 `restartWith`는 엔진을 다시 열지 않는다(겹친 다른 재시작의 시작도 `gen`을 올리므로 `gen`으로는 가릴 수 없다). 겹친 재시작의 순서는 `performSession.test.ts`의 "겹친 재시작" 묶음이 바깥 API로 고정한다.
- **세션이 부르는 수명 이벤트**: `engineStarted(…)`(엔진이 뜸 — 시작·재시작), `stopped()`(엔진이 멈춤 — 재시작 앞 정지 포함), `onStats(stats)`(500ms 통계), `handleSignal(payload)`(자기 신호), `dispose()`(타이머 정리). 필요한 것만 둔다.
- **엔진 믹서 조작도 세션을 거친다**(#308 M1). 피어 볼륨(`setPeerGain`), 입력 뮤트(`setInputMuted`), 모니터링(`setMonitor`), 마스터 볼륨(`setMasterGain`)은 모두 `PerformSession`의 명령이다 — 합주실(`RoomProvider`)은 `engineApi`의 믹서 커맨드를 직접 부르지 않고 값이 바뀌면 세션에 알리기만 한다. 세션은 마지막 값을 기억해 연주 중이면 큐로 보내고, 엔진이 (재)시작될 때 `startEngine` 끝에서 다시 맞춘다(아직 정하지 않은 값은 보내지 않는다). 그래서 "재시작 뒤 어떤 값이 다시 적용되는가"는 `startEngine` 한 곳만 보면 된다. 피어 볼륨은 피어가 엔진에 붙을 때마다 합주실의 effect가 다시 보낸다(피어 구성은 엔진 통계가 안다). 내 클릭 볼륨·소리는 세션이 아니라 `native/metronomePrefs`(사용자별 저장 + 엔진 적용, 연주 여부와 무관)가 맡는다.
- **엔진 커맨드는 세션의 큐로**(`host.enqueue`). 시작·정지와 한 줄로 서야 순서가 꼬이지 않는다. 기다린 뒤에는 `host.generation()`이 그대로인지 보고, 바뀌었으면 옛 엔진의 결과라 버린다.
- **상태의 주인은 세션**이다. 순수 상태기계(`sessionLogic.NativeSignalMachine`)와 첫 소리 추적도 세션이 갖는다 — `PeerConnector`는 결과를 콜백(`onAdded`·`onAddFailed`·`onRetryDue`)으로 알릴 뿐이다. 하위 객체는 바뀔 때 콜백으로 알리고(`onError` → `PerformState.relayError`, `PerformMetronome`의 `onChange` → `PerformState.metronome`), 지금 값이 필요하면 host의 조회로 묻는다(`view()` — 사본을 따로 두지 않는다). 세션이 정지하면서 함께 지우는 값은 `stopped()`에서 자기 사본만 지운다(다시 알리지 않는다).
- **시계는 하나**: 메모리 안에서 "앞 사건에서 얼마나 지났나"를 보는 간격·반복 판정은 주입한 `now()`로 잰다(시험이 시계 하나만 돌리면 된다, #308 L1). 벽시계 `Date.now()`는 서버 시각(`expiresAt`·`serverNow`)과 비교하거나 저장할 때만 쓴다 — 예: `relayLogic.parseRelayToken`. `now()`는 단조 시계라 서버 시각과 맞댈 수 없다.
- **시험**: 하위 객체는 가짜 host로 단위 시험하고, 세션에 붙었을 때의 순서(재시작·정지와 겹칠 때)는 `performSession.test.ts`가 바깥 API로 본다. 옮길 때 `performSession.test.ts`의 기존 시험은 바꾸지 않는다.

## 4. 합주실 데이터 흐름

```
                     ┌──────────────────────── features/room/state ────────────────────────────┐
서버(ws, JWT 인증) ◄──┤ useSignaling ─ 메시지 ─► RoomProvider(디스패처)                           │
                     │   └─ ready·closed·gaveUp ─► JoinLifecycle(입장·재연결, React 밖)          │
                     │                          ├─ session.handleSignal ───────────────────────┼─► native/PerformSession
                     │                          │   (엔진 세션 메시지면 여기서 끝)                 │   (엔진 수명주기·descriptor·릴레이)
                     │                          ├─ reduceRoomSignal(순수) ─► { 상태 변경, effects }│        │ subscribe
                     │                          │     채팅 → 참여/악기 요청 → 입장 오류 → 참가자·WebRTC│        ▼ (스냅샷 미러)
                     │                          ├─ store.update(상태 변경) ───────────────► RoomSessionStore ◄─┘
                     │                          └─ effects 실행(엔진·관람 수신·방송·재시도 타이머)       │ subscribe/getSnapshot
                     │ 브라우저 미디어 훅: useViewerAudio(recvonly) · useWebAudioMixer · useRecording ─► store │
                     └─────────────────────────────────────────────────────────────────────┬──────┘
                                         useRoomSelector(useSyncExternalStore) ◄────────────┘
                                         → useRoomConnection·useRoomChat·… (컴포넌트는 필요한 조각만 구독)
방송 담당 연주자 앱: engine_subscribe_mix → native/mixBridge(mixRing → MixSource → MixBroadcaster) → 관람자별 WebRTC sendonly
```

- **시그널링**: 한 WS 연결(`useSignaling`)이 모든 방 메시지를 받는다. 디스패처는 방 사라짐 확인의 답인지 먼저 보고(`JoinLifecycle.handleGoneCheckReply`), 엔진 세션(`session.handleSignal`)에 주고, 거기서 처리하지 않은 메시지를 순수 함수 `reduceRoomSignal`이 채팅 → 참여·악기 변경 요청 → 입장 오류 → 참가자/WebRTC 순으로 처리한다. 메시지 핸들러는 ref로 넘겨 WS 재연결 없이 최신 클로저를 쓴다. 연결 이벤트(ready·closed·gaveUp)는 Provider를 거치지 않고 `JoinLifecycle`이 받는다(아래 "입장·재연결").
- **엔진 세션**(앱 연주자): `PerformSession`이 엔진 시작·descriptor 교환·피어 추가/제거·릴레이 토큰·재연결을 소유한다. 연주자끼리는 WebRTC를 쓰지 않는다.
- **관람 방송**: 연주자 중 한 명(`selectBroadcaster`)의 앱이 엔진 믹스를 관람자에게 WebRTC로 보낸다. 관람자(웹·앱)는 offer에 answer만 한다(`useViewerAudio`).
- **녹음**: 연주 중이면 엔진 믹스(`MixSource` lease), 관람 중이면 웹 믹서 출력. 엔진 파일 녹음(멀티트랙)은 `hooks/useEngineRecording`(화면 `desktop/EngineRecording`)이 엔진 커맨드로 직접.
- **연주자별 레벨**(P2-32, [performer-display-design](overhaul/performer-display-design.md) 2절): 방송 담당 앱은 엔진의 레벨 묶음(`engineSubscribeMix`의 `onLevels`)을 `native/levelFrame`의 이진 틀로 바꿔 관람자마다 데이터 채널 `levels`로 보낸다(`MixSource.onLevels` → `levelFrameSender` → `MixBroadcaster.pushLevels` — **스토어·React를 거치지 않는다**. 채널은 offer 전에 만들고 관람자 연결과 함께 닫는다). 관람자는 `useViewerAudio`가 그 채널을 받아 `state/viewerLevels`(`ViewerLevels` — React 없음)에 넘기고, 이 객체가 순서(`seq`)·소리와 맞춘 지연·끊김·인계를 맡아 스토어 `levels.performerLevels`를 쓴다(`null` = 막대 자리 없음, 객체 = 연주자 ID → 0..1). **틀에서 신원을 얻지 않는다**: 틀의 표식은 서버 명단(스토어 `roster` — 원격 연주자 표)에서 찾을 때만 쓰고, 모르는 표식은 버린다. 화면은 `components/PerformerLevelMeter`(웹 연주자 카드, 연주하지 않는 권한자의 관객 PA 채널). **묶음**: `levelFrame`·`viewerLevels`·`PerformerLevelMeter`는 첫 화면 JS에 없다 — `useViewerAudio`가 레벨 채널을 받을 때, 카드가 막대를 그릴 때 받는다(`spectator/lazyParts`). 첫 화면 묶음의 코드(`useViewerAudio`·`roomHooks`·`PerformerCards`)에서 이 셋을 값으로 import하지 않는다.

### 방 상태: React 밖 스토어 + 선택 구독 (P3-2 ②)

엔진 세션(`PerformSession` + `useNativeSession`)과 같은 모양으로 맞춘다 — **상태와 로직은 React 밖, React는 구독만.** 패턴이 하나라 엔진·방 상태를 같은 방식으로 읽고 테스트한다.

| 파일 | 역할 |
|---|---|
| `state/roomSessionStore.ts` | `RoomSessionStore` — React 없는 순수 클래스. `getSnapshot()`·`subscribe()`·`update(patch)`. 스냅샷은 불변이고 바뀐 슬라이스만 새 참조가 된다. 파생 값(나를 합친 연주자 목록, 방송 담당, 관람자 목록, 표시용 연결 상태 등)은 입력 슬라이스가 바뀔 때만 다시 계산해 스냅샷에 둔다 → 선택자는 고르기만 한다 |
| `state/signalReducer.ts` | `reduceRoomSignal(state, msg, ctx) → { patch, effects }` 순수 함수. 상태 변경과 부수효과 기술(엔진 세션 호출·관람 수신 닫기·방송 응답·재시도 예약 등)을 돌려준다. React·WS 없이 단위 테스트 |
| `state/RoomProvider.tsx` | 디스패처·조립자. 시그널링 WS·엔진 세션·브라우저 미디어 훅을 소유하고, 메시지 → 리듀서 → `store.update` + effects 실행. 명령(입장·퇴장·요청 등)은 한 번 만든 안정 객체 하나로 컨텍스트에 둔다(값이 바뀌지 않으므로 리렌더를 퍼뜨리지 않는다) |
| `state/usePerformWiring.ts`·`useBroadcastWiring.ts`·`useMixerWiring.ts` | Provider 전용 배선 훅(#308 M2). 로직은 만들지 않고 Provider의 effect를 기능별로 옮겨 둔 것: 연주 세션 → 스토어 미러·설정 화면 테스트 막기·끝난 요청 상태 비우기 / 방송 담당 시작·정지·관람자 맞추기·주기 재시도 / 피어 볼륨·마스터·모니터를 세션에 알림·클릭 저장값 복원. Provider는 스토어에서 고른 값을 넘겨 부르기만 한다. 새 배선(음원 등)도 같은 모양으로 Provider 밖 훅에 둔다 |
| `state/usePaWiring.ts` | 관객 PA(P2-30) 배선 훅: 관객 PA 세션(`native/paSession` — React 없는 컨트롤러, 데스크톱 전용 지연 묶음)의 화면용 상태를 스토어 `pa` 슬라이스에 미러하고, 엔진에 붙은 피어가 바뀌면 세션에 알리고, 화면이 뜰 때 "관객 소리 듣기" 표시를 엔진에 맞춘다. 세션이 아는 일은 Provider가 알려 준다: 연결(`connected`), 연주 세션이 보낸 메시지(`sessionSent` — descriptor를 보낸 연결에서만 구독), `room-state`·연주자 변경·`pa-*` 메시지(리듀서의 `pa-room-state`·`pa-signal` 효과), 실제 방송 시작·정지(`MixBroadcaster`의 `onStart`·`onStop` — `isBroadcaster` 값이 아니다), 퇴장(`leftRoom`). 규칙은 순수 모듈 `native/paLogic`(`epoch`·`rev` 적용, 내 조작의 메아리, 엔진에 넣을 차이, 구독할 때). 개인 믹서(`useMixerWiring`)와는 값도 길도 따로다. 화면(관객 PA 탭 — `components/desktop/PaMixer`)은 `useRoomPa`로 슬라이스를 읽고 `RoomActions.pa()`만 부른다: 탭은 `pa.canControl`로만 생기고, 탭을 떠나면 듣기를 끄는 것·끄는 동안 값 지키기·5초 넘는 방송 담당 어긋남 안내는 화면 훅 `desktop/usePaMixer`, 표시 규칙은 순수 함수 `desktop/paMixerModel`에 있다([화면 문서](frontend-screens.md) "관객 PA 탭"). 세션의 전송은 채널별 50 ms에 더해 연결 전체를 초당 32개(순간 8)로 묶는다 — 서버 버킷(초당 40) 아래라 여러 채널을 같이 움직여도 버려지는 조작이 없다. 설계: [audience-pa-design.md](overhaul/audience-pa-design.md) |
| `state/signalingClient.ts` | `SignalingClient`(`createSignalingClient`) — React 없는 WebSocket 클라이언트(#308 M3). 연결·인증 대기 큐·구 서버 fallback·생존 확인(ping/pong)·재연결 예산 타이머·세션/익명 재개·신원 변경 시 연결 버리기를 갖는다. 소켓 생성 함수·시계를 주입받고(시험은 `shared/test/fakeWebSocket`), 화면에 보일 값(연결 상태·clientId·인증 판정)은 콜백으로 알린다. `JoinLifecycle`과 같은 이유로 클래스가 아니라 클로저다. `useSignaling`은 만들고 해제하며 supabase 인증 변화·pagehide를 넘기고 값을 스토어에 미러만 한다. `SignalingHandlers` 모양은 이 파일에 있고 `useSignaling`이 다시 내보낸다 |
| `state/joinLifecycle.ts` | `JoinLifecycle`(`createJoinLifecycle`) — React 없는 컨트롤러. 입장·재입장·재연결의 상태(화면이 모르는 것)와 명령·연결 이벤트 처리. 아래 "입장·재연결" |
| `state/useRoomSelector.ts` | `useSyncExternalStore`(React 18 내장, 의존 추가 없음) + 얕은 비교. 선택 결과가 그대로면 그 컴포넌트는 다시 그리지 않는다 |
| `state/roomHooks.ts` | 아래 얇은 선택자 훅들 |

스냅샷 슬라이스: `connection`(시그널링 상태·clientId·피어·현재 방·입장 결과·방장 여부·닉네임·내 프로필 사진 `avatarUrl` — 로그인 정보에서 읽는다) · `roster`(원격 연주자 — 서버가 붙인 프로필 사진 `avatarUrl` 포함, P2-32) · `perform`(엔진 세션 스냅샷 미러) · `chat` · `requests` · `viewer`(관람 수신) · `mixer`(개인 믹서 설정) · `levels`(레벨 미터 — `audioLevels`·`masterLevel`은 엔진 통계나 웹 믹서가, `performerLevels`는 관람 연결의 연주자별 레벨이 채운다: 아래 "연주자별 레벨") · `recording` · `local`(모니터·메트로놈 볼륨·방송 관람자 수·안내 오류) · `miniPlayer`.

| 선택자 훅 | 고르는 것 | 다시 그리는 때 |
|---|---|---|
| `useRoomConnection` | 시그널링 상태, clientId, 피어 목록, 현재 방, 입장 결과·오류, 방장 여부, 닉네임 + 입장/퇴장/비밀번호/재시도 | 입장·퇴장·재연결 |
| `useRoomPerform` | 연주 가능/중/시작 중, 내 악기, 연주자 목록, 릴레이 오류, 모니터, 입력 뮤트, 방송 담당·관람자 수 + 시작·정지 | 연주 시작/정지, 연주자 변동, 설정 조작 |
| `useRoomMetronome` | 공유 메트로놈, 내 클릭 볼륨·뮤트 + 방장 시작/정지 | 메트로놈 변경 |
| `useRoomBacking` | 음원 함께 재생 상태(`perform.backing`)와 세션의 음원 컨트롤러 | 음원 상태 변경 |
| `useRoomPa` | 관객 PA(P2-30) 값(`pa` 슬라이스)과 조작(`RoomActions.pa()` — 웹은 null). 데스크톱 합주실의 관객 PA 탭만 쓴다 | PA 값·권한·듣는 중·안내가 바뀔 때 |
| `useDeviceNotice`·`useAudioFallbackNotice`·`useSessionEndedNotice` | 장치 분실·재시작 안내, 기본 장치로 넘어간 안내, 세션 종료 안내(안내 띠용) | 그 안내가 바뀔 때 |
| `useRoomTelemetry(...keys)` | 엔진 통계·피어 통계, 레벨 미터, 관람 회선 통계. 쓰는 키만 넘기면 그 값이 바뀔 때만 다시 그린다 | 주기적(수십 ms~2s) — 표시하는 컴포넌트만 |
| `useRoomEngineStats(select)` | 엔진 통계에서 고른 값 하나(얕은 비교) | 고른 값이 바뀔 때만 |
| `useRoomPeerStats(peerId, pick)` | 한 연주자의 엔진 통계에서 고른 조각(얕은 비교). pick은 그 연주자의 통계와 내 엔진 값(`PeerEngineContext` — 릴레이 상태·송신 프레임·출력 리샘플러 지연)을 받는다. 그 둘이 앞과 같으면(통계와 무관한 스토어 변경) pick을 다시 부르지 않는다 | 고른 값이 바뀔 때만 — 화면에 보이는 글자를 고르면 그 글자가 바뀔 때만 |
| `useRoomMixer` | 표시용 연결 상태·오류, 수신 스트림, 개인 믹서 설정·마스터 + 오디오 컨텍스트 재개 | 사용자 조작, 수신 연결 변화 |
| `useRoomChat` | 채팅 메시지 + 보내기 | 메시지 |
| `useRoomRequests` | 연주 참여·악기 변경 요청 + 승인/거절/요청/취소 | 요청 |
| `useRoomRecording` | 브라우저 녹음 상태·목록·시간 + 시작/정지/삭제 | 녹음 상태, 녹음 중 1초 |
| `useRoomRecordings`·`useUndownloadedRecordingCount` | 녹음 목록만 / 아직 내려받지 않은 녹음 수(나갈 때 확인용) | 목록 변경 |
| `useMiniPlayer` | 미니 플레이어 모드 + 진입/복귀/종료 | 화면 이동 |
| `useRoomLevel(peerId, paint)` | 그 연주자(null이면 전체 출력)의 레벨이 바뀔 때마다 `paint`를 부른다 — 구독만 하고 React 상태를 거치지 않는다(kit `Meter`의 `ref.set`에 잇는다) | 다시 그리지 않는다 |
| `useRoomPaLevel(paint)` · `useHasRoomPaLevel()` | 엔진의 방송 믹스 레벨(관객 PA 탭의 방송 레벨 막대)이 바뀔 때마다 `paint`를 부른다 · 엔진이 그 레벨을 주고 있는지(연주 중) | 앞의 것은 다시 그리지 않는다 · 뒤의 것은 연주 시작·끝에만 |
| `useRoomPerformerLevel(peerId, paint)` · `useHasPerformerLevels()` | 관람 연결로 받은 그 연주자의 레벨(P2-32)이 바뀔 때마다 `paint`를 부른다(`useRoomLevel`과 같은 방식) · 레벨이 오고 있는지(막대 자리를 그릴지) | 앞의 것은 다시 그리지 않는다 · 뒤의 것은 오기 시작할 때·끊길 때만 |
| `useReconnectBanner` | 재연결 안내 띠 종류(`none`·`reconnecting`·`gave-up`·`replaced`, 순수 선택자 `selectReconnectBanner`)와 엔진 오디오 유지 여부 + 다시 입장 | 방 안에서 끊김·복구·포기 |

`useRoom()`(전부 한 객체)은 없앤다 — 다시 생기면 전체 리렌더가 돌아온다.

**엔진 통계 틱(500ms)에 다시 그리는 범위**: 통계를 통째로 구독하는 것은 열어 둔 엔진 진단(`EngineDiagnostics`)뿐이다. 믹서(`MixerStrips`)·채널 틀(`PeerStrip`)은 통계를 구독하지 않고, 틱마다 바뀌는 글자를 보이는 가장 작은 조각이 `useRoomPeerStats`·`useRoomEngineStats`로 **보이는 그대로의 값**(글자·상태 — `components/desktop/peerLinkModel.ts`의 pick)을 고른다: 채널 맨 아래 줄(`PeerLink` — 입→귀 지연 글자와 도움말), 열어 둔 채널 메뉴의 연결 자세히(`PeerDetails`), 에코 측정 요청 안내(`PeerEchoConsent`), 상태 줄(`AudioStatusBar`). 레벨은 React를 거치지 않는다(`useRoomLevel`·`useRoomPaLevel`). 틱마다 그려지는 컴포넌트 수는 `e2e/tools/render-count.mjs`로 센다(레벨만 바뀐 틱 0개, 회선 값이 바뀐 틱은 연주자마다 `PeerLink` 하나 — 통계를 부모에서 구독해 props로 내려 주면 믹서 전체(약 120개)가 다시 그려진다).

미디어 훅(`useViewerAudio`·`useWebAudioMixer`·`useRecording`)과 `useSignaling`은 브라우저 객체(RTCPeerConnection·AudioContext·MediaRecorder·WebSocket)를 ref로 갖고, 화면에 보일 값만 스토어 슬라이스에 쓴다. 테스트: `signalReducer.test.ts`(메시지별 상태 변경·효과·처리 순서), `joinLifecycle.test.ts`(입장·재입장·재연결·다시 입장·방 사라짐 확인의 이벤트 순서), `roomSessionStore.test.ts`(바뀐 슬라이스만 교체·파생 값 참조 유지), `signalingClient.test.ts`(인증 대기 큐·fallback·연결 시간 초과·재개·생존 확인·replaced/gave-up·익명 재개·신원 변경 — React 없이 가짜 WebSocket·가짜 타이머), `RoomProvider.test.tsx`(엔진 통계·채팅이 바뀔 때 그 조각을 구독한 컴포넌트만 다시 그리는지, 입장 중 앱 업데이트 보류).

### 입장·재연결: `JoinLifecycle` (#308 H3)

입장 → 끊김 → 재입장/세션 재개 → 포기 → 다시 입장, 그리고 "방 조회가 없다고 할 때 서버에 되묻기"는 하나의 흐름이다. 그 상태와 명령은 `state/joinLifecycle.ts`의 `JoinLifecycle`(React 비의존, `createJoinLifecycle(store, host)`)이 갖고, `RoomProvider`는 하나 만들어 잇기만 한다 — 연주 세션의 하위 객체(3절)처럼 host로만 바깥을 부른다. 다만 클래스가 아니라 클로저다: 이 모듈은 웹 첫 화면 묶음에 실리고, 클래스 필드 이름은 빌드가 줄이지 못해 첫 화면 JS 상한을 넘겼다(지역 변수는 줄어든다). 첫 화면에 실리는 컨트롤러를 더 만들 때도 같은 이유로 크기를 잰다.

- **갖는 것**: 화면이 모르는 값만 — 다음 ready에서 보낼 join(`none`·`rejoin`·`fresh`), 재입장 응답 대기(`rejoining`), 재개 직후 내 연주 상태 확인 표시, 일시 오류 자동 재시도(횟수·타이머), 방 사라짐 확인, 끊긴 동안 유지해 둔 관람 수신·방송의 clientId, 재연결용 비밀번호 사본, 입장마다 한 번 띄우는 폴백 알림. 화면에 보이는 값(`connection`의 방 id·입장 결과·오류·안내)은 스토어에 쓴다. **Provider에 입장·재연결용 ref를 다시 만들지 않는다** — 새 상태는 이 모듈의 지역 변수로 둔다.
- **들어오는 것**: 명령 6개(`join`·`submitPassword`·`retryJoin`·`leave`·`confirmGone`·`reenter` — `RoomActions`의 같은 이름 명령이 그대로 넘긴다), 연결 이벤트 3개(`ready(id, resumed)`·`closed()`·`gaveUp()` — `useSignaling` 핸들러가 바로 부른다. `SignalingHandlers` 모양은 그대로), 방 메시지 쪽 셋: `handleGoneCheckReply(p)`(사라짐 확인의 답이면 여기서 끝), `signalContext(p)`(리듀서에 넘길 재입장 문맥), `runEffect(e)`(리듀서 효과 중 입장 쪽 5개 — 비밀번호 사본·재입장 대기·자동 재시도 — 를 실행하고 true, 나머지는 false라 Provider가 실행한다). 메시지 분배 순서는 Provider에 남는다.
- **나가는 것**: host(`JoinLifecycleHost`)로만 — 시그널링 통로(`send`·`isOpen`·`restartSignaling`), 조회(`canResume`·`wasBroadcaster`·`hasViewer`), 시키기(`session()`의 수명 메서드, `stopBroadcast`·`closeViewers`·`resetRoomMedia`). 엔진·방송·관람 수신·웹 믹서의 객체를 직접 잡지 않고 Provider·React를 import하지 않는다.
- **판단은 순수 함수 그대로**: 끊긴 동안 유지할지 `viewerHold`, 사라짐 확인의 답 `reduceGoneCheckReply`, 입장 오류·room-state의 상태 변경 `reduceRoomSignal`, 다시 입장 가능 여부 `canReenter`. 이 모듈은 그것들을 순서대로 부르고 상태를 든다.
- **연결 수명은 `useSignaling`(실제로는 그 안의 `SignalingClient`)의 것**이다(재연결 예산·백오프·ping·세션 재개 요청). `JoinLifecycle`은 그 결과 이벤트만 받는다.
- **시험**: `joinLifecycle.test.ts`가 진짜 스토어 + 가짜 host로 시나리오마다 이벤트 순서를 고정한다(React·WebSocket·`act` 없음). 재연결 버그는 여기에 시험을 먼저 더한다. `reconnect.test.tsx`(실제 `useSignaling` + Provider + 가짜 WebSocket)는 배선과 연결 수명을 보는 통합 시험으로 그대로 둔다 — 지우지 않는다.

## 5. 기능 폴더 안 규칙

- **공개 API는 `index.ts` 하나.** 다른 기능·app이 쓰는 것만 다시 내보낸다(화면 컴포넌트, Provider, 훅, 다른 기능이 쓰는 타입·순수 함수). 내부 전용은 내보내지 않는다.
- **평평하게 시작한다.** 파일이 15~20개를 넘으면 `components/`·`hooks/`·`state/`로 나눈다(지금은 `room`만). 한 곳에서만 쓰는 래퍼·팩토리·추상 계층을 만들지 않는다.
- **서버 호출은 기능 안에.** HTTP/Supabase 호출 모듈(`roomApi`, `communityApi`, `paymentApi` …)과 그 query 훅(`queries.ts`)은 그 기능 폴더에 둔다. 모든 기능이 쓰는 클라이언트(`supabaseClient`, `apiUrl`, `authHeaders`)만 shared. 우리 서버 API는 `shared/lib/apiRequest`로 부른다 — 주소는 부를 때 읽고, 응답 없음·JSON 아닌 본문·`success:false`를 한 모양으로 받아 각 기능이 자기 오류 형식(던지기·결과 객체·오류 코드)으로 바꾼다(#308 L3). 클라이언트는 Supabase의 auth·postgrest·realtime만 쓴다 — storage·functions는 빌드에서 빈 구현으로 바꿔 첫 묶음에서 뺐다(`client/vite/supabaseSlim.ts`; 쓰면 바로 오류, 파일 업로드는 서버 서명 URL). 쓰게 되면 그 경로만 원래 패키지를 동적 import하고 별칭을 정리한다. 같은 파일의 `supabaseSlimModules` 플러그인이 패키지 안쪽 모듈도 바꾼다(앱·e2e 빌드와 개발 서버 사전 묶음): postgrest-js의 `tslib`은 `__importDefault`만, auth-js의 패스키 MFA·지갑 로그인은 쓰면 바로 오류인 빈 구현 — 쓰게 되면 그 항목부터 뺀다. supabase-js를 올릴 때 `vite/supabaseSlim.test.ts`·`e2e/bundle-budget`이 어긋남을 잡는다.
- **디자인 부품과 토큰.** 모든 화면은 `shared/ui/kit`(부품)과 `--ui-*` 토큰(`tokens.css`)만 쓴다. 규칙:
  - kit은 `shared/ui/kit`에서 import한다. **웹 첫 화면 묶음에 실리는 코드(웹 관람 화면과 그 조각)는 `shared/ui/kit/core`에서 import한다** — 전체 입구를 거치면 첫 화면이 쓰지 않는 부품(Popover·Tabs·NumberField·Select·Checkbox)까지 첫 화면 JS에 실린다(`e2e/bundle-budget` 172 kB). `core`는 글꼴을 스스로 받지 않으므로 그 화면이 뜰 때 `loadUiFonts()`를 부른다.
  - 손가락으로 누르는 화면(웹 관람·합주실 대화상자)은 부품의 `touch`를 켠다(UiButton·IconButton·TextInput·TextArea·Select·Checkbox·Tabs·가로 Slider): 폭 768px 이하와 높이 540px 이하(가로로 든 휴대폰 — 데스크톱 앱 창은 600px 아래로 줄지 않는다)에서 누르는 자리가 44px(`--ui-control-touch`)이 된다. (`Switch`도.) 새 부품: `Dialog`(모달 대화상자), `TextArea`(여러 줄 입력) — 둘 다 전체 입구(`shared/ui/kit`)에만 있다. CSS 쓰는 법은 아래 "스타일 규칙". 토큰 값·글자 대비(AA)는 `tokens.test.ts`가, 실제 화면에 그려진 글자·아이콘·막대의 대비는 `e2e/contrast`가 검사한다.
  - 테마는 아래 "테마" 절. 다른 `--ui-*`에서 파생되는 토큰은 다크·라이트 두 블록에 다시 적는다.
  - 자주 바뀌는 레벨은 `Meter`의 `ref.set()`으로 그린다(리렌더 없음). 막대마다 요소 둘(창과 그 안의 그림)의 transform만 바뀐다(배치·그리기 없음. 같은 값이면 아무것도 쓰지 않는다). `set()`으로 온 값은 지금 보이는 값보다 높으면 바로, 낮으면 일정한 빠르기로 내려온다(JS로 프레임마다 쓰지 않는다 — 합성 단계 움직임을 한 번 걸고 내려오는 동안에는 다시 걸지 않는다. 움직임 줄이기 설정이면 바로). 이 움직임과 "느린 기기에서는 계단으로" 판단은 첫 화면에 없고 레벨이 처음 올 때 받는 조각 `kit/levelMotion`에 있다(판단은 순수 함수 `kit/motionBudget` — 1초에 메인 스레드를 얼마나 쓰는지로 정한다. 받기 전에는 바로 그린다). 레벨 구독(`useRoomLevel`·`useRoomPerformerLevel`)은 값을 바로 그리지 않고 `kit/levelPaint`의 `queueLevelPaint`에 맡긴다 — 한 번에 모아 그리고(같은 틱에 온 값은 한 프레임), 탭이 가려져 있으면 그리지 않는다. 데스크톱 앱은 창이 최소화된 동안도 그리지 않는다: WebView2는 최소화돼도 `document.visibilityState`가 `visible`이라, `native/windowMinimized`(main.tsx가 앱에서만 지연 import)가 Tauri 창에 주기적으로 물어(보이는 동안 1초, 최소화된 동안 0.2초마다 + 페이지가 포커스를 받을 때 — 창 이벤트는 듣지 않는다: 이벤트마다 Tauri가 웹뷰 목록 락을 쥐고 `eval`해 관람 방송의 청크 보내기와 부딪힌다) `setLevelPaintSuspended`로 알리고 `<html data-window-minimized>`를 붙인다(그동안 CSS 애니메이션도 멈춘다 — `app/index.css`). 돌아오면 마지막 값을 내려오는 움직임 없이 바로 그린다. 쉬는 것은 그리기뿐이다(통계 폴링·스토어·관람자에게 보내는 믹스와 레벨은 그대로). 막대와 움직임 조각이 같이 쓰는 것(마지막으로 그린 값·가리는 양 쓰는 법)은 `kit/meterState`. **쓰는 쪽에서 프레임마다 값을 내리지 않는다** — 내려오는 움직임은 `Meter`에만 둔다(겹치면 두 번 느려진다). `value` 속성은 바로 그린다. 모양과 구조: [ui-aplus-design](overhaul/ui-aplus-design.md).
  - 레벨을 따라가는 다른 것(UI A+ 2단계)도 **막대를 그리는 그 자리에서** 같이 그린다 — 구독·타이머·프레임 콜백을 따로 두지 않는다: 사진 고리 `LevelRing`(`paintLevelRing(고리, 레벨)` — opacity 하나, 8단계, 같으면 쓰지 않음, 움직임 없음), 웹 관람의 VU 바늘(`spectator/VuMeter` — 회전 하나). room의 `LevelMeter`·`PerformerLevelMeter`·`PaLevelMeter`가 `ringRef`(고리)·`followerRef`(바늘)를 받아 잇는다. 막대는 값이 바뀔 때만 그리므로, 나중에 붙는 것(지연 조각인 바늘)은 붙는 순간 스토어에서 지금 레벨을 한 번 읽는다(구독 아님 — 첫 화면 JS를 늘리지 않게 조각 안에서). 바늘이 새 자리로 가는 동작만 kit `glide`(합성 단계에서만 도는 Web Animations 하나)로 건다 — 고리는 움직임 없이 바로 바뀐다(여럿이라 시작 비용이 컸다).
  - A+의 작은 부품: `Knob`(돌리는 손잡이 — 안의 range 입력이 키보드·이름·값을 맡고, 끌기·두 번 눌러 가운데로는 겉에서), `KeyLed`(단추 안의 표시등 — `aria-pressed`인 단추 안에서 켜진다), `RuleLabel`(새긴 구획 이름과 가는 줄), `LevelRing`. 세로 `Slider`는 Chromium 119+·Firefox 120+·Safari 17.4+라 데스크톱 앱 믹서에만 쓴다.
  - 글꼴(한글 Gothic A1, 숫자·영문 라벨 Barlow Semi Condensed `--ui-font-num`, 표시창 숫자 Doto `--ui-font-dot`)은 자체 호스팅이다 — 선언은 지연 CSS 묶음(`loadUiFonts`), 파일은 쓰인 글자 조각만 받는다(`vite/uiFonts.ts`). 외부 글꼴 요청 금지(CSP). 내려받는 양은 `e2e/tools/font-cost.mjs`로 잰다.
  - 모양 확인은 개발 서버의 `/dev/ui`(`app/dev/UiPreview`, e2e 빌드에도 있고 운영 빌드에는 없다). 부품을 바꾸면 여기에 상태를 더하고 `e2e/ui-preview` 기준 이미지를 갱신한다. 옮긴 화면은 엔진·서버 없이 가짜 상태로 그리는 미리보기를 둔다 — 데스크톱 앱 합주실은 `/dev/room?view=performer|member|viewer&theme=dark|light`(`features/room/dev/RoomPreview`, 기준 이미지 `e2e/desktop-room` — 관객 PA 탭은 `&pa=tab|listening|empty|undelivered|closed`, 기준 이미지 `e2e/audience-pa`), 웹 관람 화면은 `/dev/room?view=web|web-host&theme=dark|light`(창을 1200×700·390×780으로, 기준 이미지 `e2e/spectator-room`), 앱 틀·홈·합주실 목록은 `/dev/shell`([화면 문서](frontend-screens.md) "앱 틀").
  - 폼: 입력 하나는 `FormField`(이름·도움말·오류 — 받은 속성을 입력에 펼치면 `aria-describedby`·`aria-invalid`가 이어지고 오류는 `role="alert"`로 읽힌다), 조작 여럿은 `FormGroup`(`role="group"`), 켜고 끄는 설정은 `Switch`. 둘 다 `layout="row"`면 이름 옆에 조작이 놓이는 설정 줄이 된다(이름 칸 폭은 `--ui-field-label`, 폭 480px 이하에서는 쌓인다) — 기본(`stack`)의 DOM은 그대로다. `FormField id`로 입력의 id를 정할 수 있다. `Select` 선택지의 `disabled`, `Meter clipAt`(그 값을 넘는 동안 막대가 경고색 — `ref.set` 경로에서 속성만 바꾼다), `NumberField step·wide`, `Slider`·`Switch`의 `aria-describedby`도 설정 화면 때문에 더했다. 제출이 검사에 걸리면 `useFocusInvalid`로 첫 잘못된 입력에 포커스를 옮긴다(`<form noValidate>`). 오류는 제출로 걸린 칸에만, 지금 값으로 계산해 보인다 — 고치면 사라지고, 아직 걸리지 않은 칸은 조용하다. 스크롤되는 대화상자 안의 여러 줄 입력은 `TextArea grow`(내용만큼 자람 — `field-sizing`이 없는 브라우저는 고정 높이). 지연 조각을 받지 못한 자리의 안내는 `LoadFailedNotice`(core).
  - **알림과 확인은 `shared/ui/notify`** (브라우저 `alert`·`confirm`·`prompt`는 eslint `no-alert`·`no-restricted-globals`·`no-restricted-properties`가 막는다 — `self.alert()`, `const { confirm } = window`도): 지나가는 안내·실패는 `showNotice(글, 'info'|'warn'|'bad')` — 앱 루트의 `NoticeHost`(첫 화면 묶음, 지연시키지 않는다)가 알림 줄(kit `Notice`)로 띄운다. 읽기는 늘 있는 두 `aria-live` 영역(실패 assertive, 나머지 polite). 안내 4초·주의 7초 뒤 내리고 **실패는 닫을 때까지 남는다**, 마우스·포커스가 알림 위에 있으면 시간이 멈춘다. 자리는 화면 아래 가운데(`--ui-bottom-notice`·safe-area 위, 층 1250 — 받기 실패 안내 1200 위), 화면이 `useNoticeAnchor(ref)`로 자리를 주면 그 위쪽 안(데스크톱 합주실은 채팅 칸 — 믹서·마이크 끄기를 덮지 않는다, 최대 2개). 그릴 곳이 없으면 쌓지 않는다. 되돌릴 수 없는 일 앞의 확인은 화면 안에서 `useAskConfirm()`으로 받은 함수(화면이 내려가면 열린 확인이 취소로 닫힌다), 화면 밖(`native/reloadApp`)은 `askConfirm` — kit `Dialog`(처음 포커스는 취소, Esc·바깥 누르기는 취소, 닫으면 연 자리로)이고 처음 물을 때 받는 지연 묶음이다. **그 묶음을 받지 못하면 첫 화면 부품으로 만든 대신 창(`role="alertdialog"`)으로 같은 것을 묻는다** — 조각을 못 받는 동안의 "새로고침"도 동작한다. 그릴 곳이 없으면 묻지 않고 false. 클립보드를 못 쓸 때는 `showCopyText(이름, 글)`(창을 못 받으면 글을 실패 알림으로). 그 화면 안에 자리가 있는 안내(폼 칸 오류, 대화상자 안 실패, 음원 분리 실패 줄)는 화면 안이 먼저이고 알림 줄로 한 번 더 띄우지 않는다. 시험은 `shared/ui/notify/testing`(`noticeMessages`·`stubConfirm`·`resetNotices`·`removeTestHost`), e2e는 `screens.appNotices(page, 'bad'|'calm')`.
  - 화면을 옮기는 것은 링크다: `<a>`·라우터 `<Link>`에 `uiButtonClass()`(버튼과 같은 모양)를 건다 — 버튼(`UiButton`)에 `navigate`를 달지 않는다. 짧은 꼬리표(태그·분류·요금제 이름)는 `Tag`. 폭이 모자라면 옆으로 미는 한 줄(메뉴·고르기 버튼)은 `ScrollRow` — 스크롤바 대신 가려진 쪽 가장자리를 흐리고, 키보드로 포커스가 간 항목과 고른 항목(`current`가 바뀔 때·폭이 바뀔 때)을 보이는 곳으로 민다. 줄을 움직이는 규칙은 `kit/useRowScroll` 한곳에 있다: 누르는 동안에는 절대 움직이지 않고(누름이 사라진다), 폭이 바뀌어 다시 맞추는 것(회전·늦게 온 글꼴)은 사용자가 누르거나 밀지 않은 줄만 한다. 키보드 입력인지는 `kit/inputModality`가 가린다.
- **CSS는 그 화면 옆에.** 디자인 토큰(`shared/ui/tokens.css`)과 모든 화면의 바탕(`app/index.css`)만 전역이다. 나머지는 컴포넌트 옆의 `*.module.css`(아래 "스타일 규칙").

화면별 배치·부품·접근성·미리보기 기록(데스크톱 합주실, 웹 관람, 합주실 둘레, 앱 틀·홈, 방 만들기, 오디오 설정, 커뮤니티, 노래방, 녹음·Mix Lab, 요금제·결제, 로그인·프로필)은 [frontend-screens.md](frontend-screens.md)에 있다. 아래는 모든 화면에 걸친 규칙이다.

### 지연 조각 받기 실패

지연 조각(`shared/lib/preloadable`·`lazyScreens`·`lazyParts`·라우트 화면 `app/routeScreen`)은 받기에 실패해도 다음 시도에 회복해야 한다. vite의 미리 받기 도우미(preload-helper)를 그대로 두면 회복을 막아서, 빌드 플러그인 `client/vite/lazyChunks.ts`가 고친다(앱 빌드·e2e 빌드 같이 — vite를 올려 도우미 모양이 바뀌면 빌드가 실패한다).
- **JS**: Chromium 계열(데스크톱 WebView2·Chrome·Edge)은 vite 그대로 modulepreload로 미리 받는다. 그 밖(WebKit 등 — 받지 못한 모듈을 기억해 같은 주소의 `import()`를 새로고침 전까지 거절한다)에서는 `fetch()`로 조각의 deps를 모두 받아 보고, 하나라도 못 받으면 `import()`를 부르지 않고 실패한다 — 모듈 지도에 실패가 남지 않아 다시 시도가 듣는다. 첫 화면 HTML의 modulepreload는 그대로다. 도우미를 고치지 못했거나 도우미의 id가 바뀌면 빌드가 실패한다. 조사 기록과 남은 틈은 [이력](frontend-architecture-history.md#지연-조각-받기-실패-webkit-조사).
- **CSS**: 도우미는 시도한 CSS 주소를 기억하고 실패한 `<link>`도 남겨, 다음 시도에서 조각이 CSS 없이 성공해 스타일 없이 그려졌다(안내도 없이). 실패한 CSS는 잊고 link를 지워 다시 받는다 — CSS 실패도 JS처럼 안내와 다시 시도가 된다.
- **새로고침**: 같은 조각이 거듭 실패하면(`PreloadErrorContext.repeated`, 조용한 미리 받기 실패도 센다) 안내에 새로고침을 함께 준다. 대화상자는 다시 시도 옆에, 좁은 방장 도구는 다시 시도 아이콘 옆에 새로고침 아이콘을 더한다 — **다시 시도를 새로고침으로 바꾸지 않는다**(연결이 돌아와도 방을 나가야만 열 수 있게 된다). 합주실 안이면 먼저 묻는다(`native/reloadApp`).
- **포커스**: 다시 시도를 누르면 조각을 연 요소로 포커스를 돌려(열린 대화상자가 닫히면 그리로 돌아간다), 또 실패하면 새 안내의 첫 버튼, 열렸는데 포커스를 잃었으면 조각의 첫 버튼으로 옮긴다 — body로 빠지지 않는다.
- **라우트 화면**: 라우트에 들어갈 때 받는 화면(커뮤니티 4개·녹음·Mix Lab·노래방·프로필·요금제·결제 3개·오디오 설정)과 머리글의 오디오 설정 창은 `app/routeScreen`이 같은 경계로 감싼다 — 못 받으면 앱 틀 안에 안내(앱 전체가 빈 화면이 되지 않는다), 합주실 세션·미니 플레이어는 라우트 밖이라 그대로다. 받는 동안은 App의 Suspense를 쓴다(`suspense: false` — 이동 중 앞 화면 유지). 결제·오디오 설정은 받는 함수(`loadPricing` 등)만 내보내고 경계는 라우트가 붙인다. **새 지연 화면에 `React.lazy`를 경계 없이 쓰지 않는다**(예외: 개발·e2e 빌드에만 있는 `/dev/*` 미리보기, 그리고 불러오기 거절을 스스로 받아 빈 그림을 돌려주는 조용한 조각 — 예: `features/settings/UpdateNoticeGate`. 취지는 "받기 실패가 앱 전체를 흰 화면으로 만들지 않는다"이다).
- 시험: e2e `lazy-recovery`(chromium·webkit — JS·CSS·안쪽 묶음 실패, 조용한 미리 받기, 포커스, 새로고침과 묻기, 라우트 화면), `vite/lazyChunks.test.ts`, `shared/lib/preloadable.test.tsx`.

### 스타일 규칙 (새 화면·옮긴 화면)

도구: CSS Modules(Vite 내장) + Stylelint(`client/stylelint.config.js`, `npm run lint`에 포함 — 따로는 `npm run lint:css`). Tailwind·런타임 UI 라이브러리는 쓰지 않는다. 규칙과 이유는 설정 파일의 주석에 있고, 문서와 다르면 설정이 맞다.

**CSS Modules가 표준**
- 컴포넌트 옆에 `<컴포넌트>.module.css`, 클래스는 camelCase(`styles.sectionTitle`). TSX에서 `cx()`로 잇는다. `styles.오타`는 타입 검사에 안 걸리므로 `app/cssModules.test.ts`가 TSX와 CSS를 대조한다(없는 클래스·안 쓰는 클래스 실패). 모듈은 `styles.name`으로만 쓴다 — 변형은 `const SIZE = { sm: styles.sm, md: undefined } satisfies Record<…>` 표로 고르고(값이 늘면 타입 오류), `styles[변수]`·구조 분해·이름 바꿔 담기는 시험이 실패한다.
- 선택자의 모든 조각은 클래스로 시작한다. 태그·`*`·id, 클래스 없는 `[role='button']`·`:disabled`·`:root`(`.a :disabled`처럼 자손이어도)와 `:global`은 쓰지 않는다 — 전역이나 안에 든 kit 부품에 샌다. 모듈의 at-rule은 `@media`·`@supports`·`@keyframes`만(`@import`·`@value`·`@font-face` 금지).
- **우선순위를 파일 순서에 기대지 않는다.** 한 요소에 여러 모듈의 클래스를 이으면 같은 속성을 두 모듈에 적지 않는다(겹치면 클래스를 나누거나 한 파일 안의 변형으로). kit 부품에 넘기는 `className`은 배치(여백·폭·flex)만 정하고 부품이 정한 속성은 변형(props)으로 바꾼다.
- 다른 파일의 `composes`는 쓰지 않는다: Vite는 가져온 CSS를 쓰는 파일마다 복사해 넣어, 뒤에 나온 사본이 앞 부품의 규칙을 덮는다. 여러 부품이 같이 쓰는 조각은 `kit/base.module.css`(글꼴+같은 폭 숫자 `text`, 포커스 선 `focusRing`·`focusRingInset`·`focusTarget`, 꺼짐 `disableable`·`dimTarget`, 누르는 것과 선택 모양 `pressable`, 투명 입력 `nativeInput` — 고대비 모드까지)·`kit/field.module.css`(입력칸)에 두고 TSX에서 잇는다. 화면 맨 바깥에는 `uiText`(kit)를 건다.
- 시험·e2e는 클래스로 찾지 않는다(이름은 빌드가 정한다). 역할·이름(aria), `data-testid`, 장식 조각은 `data-part`/`data-status`.
- 모듈 클래스의 명시도(0,1,0)가 전역 태그 규칙(`button`)을 이긴다. 상태는 클래스+의사 클래스(0,2,0) 이상으로 적어 `button:hover`·`input:disabled`(0,1,1)를 이긴다.

**토큰**
- 색은 `--ui-*`만. 색 리터럴은 `tokens.css`에만 적는다(`forced-colors` 안의 시스템 색은 괜찮다). 옛 팔레트·의미 토큰(`--white-a10`, `--accent` …)은 다크 전용이라 금지.
- 정의 안 된 변수는 실패한다. 컴포넌트가 인라인으로 주는 값은 같은 파일에 기본값을 정의해 두고(`--ui-slider-ratio: 0`), 쓰는 쪽이 주는 선택 값은 대체 값을 적는다(`var(--ui-meter-size, 8px)`).

**전역 CSS는 둘뿐이다** — 새 전역 CSS 파일은 만들 수 없다(`*.module.css`가 아니면 lint가 실패한다). 검사에서 빼는 파일은 없다.
- `shared/ui/tokens.css`: 토큰 정의(`--ui-*`)와 테마별 `color-scheme`. 색을 직접 적는 유일한 곳.
- `app/index.css`: `box-sizing`, 기본 여백 없애기, 문서 뿌리의 바탕·글자색·글꼴, `body` 줄바꿈, 고른 글자 색(`::selection`), 키보드 포커스 기본(`:where()`, 명시도 0)처럼 모든 화면의 바탕. 태그 선택자는 여기서만 쓰고, 부품·화면의 모양(버튼·입력 등)은 넣지 않는다.

### 테마

기본은 **시스템 설정 따르기**이고, 직접 고른 값(다크·라이트)은 이 기기(`localStorage`의 `band.theme`)에 남아 시스템 설정을 이긴다(사용자 결정). 계정에는 올리지 않는다.

```
index.html <head> 맨 앞  인라인 스크립트(vite/themeBoot.ts가 빌드 때 넣는다) — 첫 그리기 전에 <html data-theme>를 정한다
main.tsx                  getThemeController().start() — 같은 값을 다시 적용하고 변경을 따라가기 시작한다
shared/lib/theme          ThemeController(React 밖): 해석 · 저장 · 구독 · <html data-theme> · <meta name="theme-color">
shared/lib/useTheme       화면이 구독하는 훅(useSyncExternalStore)
shared/ui/theme           ThemeChoices(고르기 부품 — 라디오 묶음, 모양 buttons·segments·list) · themeChoiceInfo(이름·아이콘, 첫 화면 묶음용)
features/profile          '테마 변경' 탭(ThemeSection): kit FormGroup(함수 children — 이름·설명 id를 라디오 묶음에 넘긴다) + ThemeChoices buttons
app/shell                 넓은 머리글의 테마 팝업(ThemeMenu — list), 좁은 머리글 메뉴 패널의 테마 한 줄(segments). 로그인과 상관없이
tokens.css                :root,[data-theme='dark'] / [data-theme='light'] — 토큰 값과 color-scheme
```

- **테마 상태는 `ThemeController` 한곳에만 있다.** 화면은 `useTheme()`으로 읽고 `setPreference`로 바꾼다 — `data-theme`를 직접 건드리거나 저장소를 따로 읽지 않는다. 나중의 사용자 강조색도 여기에 더한다(토큰 쪽 자리는 `tokens.css`의 `data-accent='custom'`).
- **첫 그리기(깜박임 없음)**: 앱 묶음은 모듈이라 문서를 다 읽은 뒤에 돈다(데스크톱 앱은 엔진 묶음까지 기다린 뒤 그린다). 그래서 머리 맨 앞의 작은 인라인 스크립트가 저장값과 시스템 설정으로 `data-theme`를 먼저 정한다 — 저장소가 막혔거나(접근이 던진다) 모르는 값이면 시스템 설정. 규칙은 `theme.ts`와 같아야 하고 `vite/themeBoot.test.ts`가 모든 경우를 대조한다(스크립트는 앱 소스를 import하지 않는다). 데스크톱 앱의 CSP(`script-src 'self'`)는 Tauri 빌드가 index.html의 인라인 스크립트 해시를 넣어 통과시킨다 — 막히더라도 `main.tsx`가 다시 적용한다(그때는 한 번 깜박인다). 창 자체의 바탕(웹뷰가 뜨기 전)은 Tauri 설정이라 테마를 따르지 못한다 — [사람] 확인 항목.
- **따라가기**: 시스템 설정 변경(`prefers-color-scheme`)은 고른 값이 '시스템 설정'일 때만, 다른 탭·창의 변경은 `storage` 이벤트로 따라간다. 바뀌면 구독자(프로필의 고른 표시)에게 알린다.
- **색 구성**: 테마 블록이 `color-scheme`을 같이 걸어 스크롤바·네이티브 입력 부품(파일·재생 막대)·자동 완성이 테마를 따른다. 주소창 색(`theme-color`)은 그 테마의 `--ui-bg`(`THEME_COLOR` — `tokens.test.ts`가 대조).
- **다크 전용으로 두는 것**: 악보(`ScoreDisplay`)는 어느 테마에서나 흰 종이다(의도).
- **고르는 곳은 셋이다**(로그인 전에도): 넓은 머리글의 테마 팝업, 좁은 머리글 메뉴 패널의 테마 한 줄, 프로필의 '테마 변경' 탭. 셋 다 `ThemeChoices` 하나를 모양만 바꿔 쓴다([화면 문서](frontend-screens.md) "앱 틀").
- **고르기는 라디오 묶음이다**: 셋 중 하나만 고르므로 눌린 버튼 셋(`aria-pressed`)이 아니라 `role="radiogroup"` + `role="radio"`·`aria-checked` — 화면 낭독기가 "3개 중 n번째, 선택됨"으로 읽는다. Tab은 묶음에 한 번 들어온다(고른 항목만 `tabIndex=0`), 화살표(←↑ 이전 · →↓ 다음, 끝에서 처음으로)·Home·End는 옮기며 바로 고른다(라디오의 규칙). 고른 것은 색만이 아니라 굵은 글자와 체크(buttons·list)·테두리(segments)로도 보인다.
- **주소창 색도 첫 그리기 전에**: 첫 그리기 스크립트는 index.html의 `<meta name="theme-color">` 바로 뒤에 들어가 `data-theme`와 그 meta의 색을 같이 정한다(meta가 없거나 여럿이면 빌드가 멈춘다).
- 시험: `shared/lib/theme.test.ts`·`vite/themeBoot.test.ts`(첫 그리기 스크립트 = 컨트롤러 규칙)·`shared/ui/theme/ThemeChoices.test.tsx`·`app/shell/SiteHeader.test.tsx`·`features/profile/Profile.test.tsx`, e2e `theme`·`shell`·`mobile-layout`·`contrast`(무엇을 보는지는 [이력](frontend-architecture-history.md#테마-시험이-보는-것)). e2e는 색 구성을 다크로 못 박는다(`playwright.config.ts` `colorScheme`) — 실행 기계의 기본값에 기대지 않는다.

## 6. 경계 규칙과 강제

`client/eslint.config.js`의 `import-x/no-restricted-paths`(eslint-plugin-import-x)로 강제한다. `npm run lint`가 실패하면 CI가 막는다.

| 규칙 | 위반 예 |
|---|---|
| ① 다른 기능의 내부 파일 import 금지 — `features/<y>/index.ts`만(예외: 지연 묶음용 두 번째 입구 `rooms/form/index.ts`·`payment/account/index.ts`, `LAZY_ENTRIES`) | `features/room/…`에서 `../rooms/roomModel` |
| ① app·native·shared도 기능 내부 금지 | `app/App.tsx`에서 `../features/room/state/RoomProvider` |
| ② shared → features·native·app 금지 | `shared/ui/…`에서 `../../features/auth` |
| ③ native → features·app 금지 | `native/…`에서 `../features/room` |
| ④ features → app 금지 | `features/home/…`에서 `../../app/routeTable` |
| ⑤ 기능 간 순환 금지 — `import-x/no-cycle`(features·native·shared 안의 모든 import 순환) | rooms → room → rooms |
| ⑥ Tauri `invoke`·`engineApi.invoke`는 `native/*` 래퍼 안에서만(동적 import 포함 — `no-restricted-imports`·`no-restricted-syntax`). 필요한 커맨드는 native에 래퍼 함수를 더해 부른다 — 래퍼가 한곳에 모여야 커맨드 계약 대조(`contract_tests.rs` — 프런트 소스 `client/src` 전체에서 `invoke('…')` 이름을 찾아 Rust와 맞춘다)와 지연 묶음 경계가 native 래퍼 단위로 지켜진다 | `features/room/…`에서 `invoke('engine_start')` |

- 기능 목록은 `src/features`의 폴더에서 lint 설정이 읽어 만든다(새 기능 폴더를 만들면 자동 적용).
- 경계는 경로를 실제 파일로 해석하는 `eslint-plugin-import-x`로 본다(ESLint 기본 `no-restricted-imports`는 import 문자열만 봐서 상대 경로로 같은 곳을 가리키면 놓친다). 고른 이유는 [이력](frontend-architecture-history.md#경계-lint-플러그인).

## 7. 테스트 배치

- 단위·컴포넌트 테스트는 대상 옆에 `*.test.ts(x)`(vitest, jsdom). 순수 로직 테스트가 기본이고, 훅·컴포넌트 테스트는 경계(서버·엔진)를 `vi.mock`으로 끊는다.
- 테스트도 경계 규칙을 따른다(다른 기능은 `index.ts`로 import). `vi.mock`은 실제로 끊을 모듈 파일을 가리켜도 된다(모의 대상 지정이지 의존이 아니다).
- 테스트 도우미는 `shared/test`. 한 계층의 가짜(그 계층 형식을 그대로 만족해 API가 바뀌면 컴파일 오류가 나는 것)는 그 계층의 `testing/`(`native/testing/fakePerformSession` — 합주실 Provider 시험의 가짜 연주 세션, `features/settings/testing`). 픽스처는 쓰는 테스트 옆 `__fixtures__/`.
- E2E는 `client/e2e`(Playwright, 가짜 엔드포인트, 시각 회귀 스냅샷). 소스 구조와 무관하게 화면으로만 검증한다.
- 엔진 계약은 `native/*.test.ts`가 엔진 타입 그대로의 픽스처로 검증한다.

## 8. 모범 구조와 비교한 근거

- **Feature-Sliced Design / bulletproof-react**: 기능 단위 폴더 + 공개 API + 단방향 계층(app → features → shared)을 따른다. FSD의 `pages`·`widgets`·`entities` 계층은 두지 않았다 — 화면 수가 20개 안팎이고 기능 간 공유 엔티티가 적어(방, 사용자) 계층을 더 두면 이동 비용만 커진다. 공유 엔티티가 필요한 곳은 소유 기능을 하나 정하고(방=rooms, 사용자 프로필=auth) 나머지가 그 공개 API를 쓴다. 기능이 늘어 순환이 자주 생기면 `entities/`를 도입한다.
- **실시간 협업 앱(Figma 멀티플레이·Excalidraw·Liveblocks류)의 공통점**: 전송(WS/WebRTC)·세션 상태기계를 UI 프레임워크 밖의 객체로 두고, UI는 스냅샷을 **구독**한다. 이 프로젝트의 `PerformSession`(React 비의존, 커맨드 큐 직렬화) + `useNativeSession`이 같은 형태다. 방 상태도 같은 방향으로 옮긴다(디스패처는 하나, 구독은 조각별).
- **고빈도 상태 분리**: 레벨 미터·통계처럼 초당 여러 번 바뀌는 값은 선택 구독으로 그 값을 표시하는 컴포넌트만 다시 그린다. React 컨텍스트는 선택 구독이 없어 컨텍스트를 쪼개면 Provider 중첩만 늘어난다. 그래서 외부 스토어 + `useSyncExternalStore`(React 18 내장)를 쓴다. 외부 상태 라이브러리(zustand 등)는 도입하지 않는다 — 필요한 것은 작은 스토어 클래스와 선택자 훅 하나뿐이고 의존이 늘지 않는다.

## 9. 데모 기능 (합주 목표 밖)

- `demo-karaoke`·`demo-recording`·`demo-mixlab`은 [GOAL.md](GOAL.md) 밖의 데모다. 유지하되 라우트 지연 화면(`app/routeScreen`)으로만 받는다 — 악보(OSMD)는 `/karaoke`에 들어갈 때, 소리 엔진(Tone.js)은 그 안에서 스템·MIDI를 처음 올릴 때 내려받는다(`demo-karaoke/toneAudio` — Tone.js는 import되는 순간 AudioContext와 Worker를 만들므로 플레이어는 타입만 정적으로 import한다. Web Audio가 없는 브라우저에서도 화면은 뜨고 이유를 알린다, P2-41 ①).
- 다른 기능은 데모를 import하지 않는다 — 참조는 app의 라우트(`app/routes.tsx`·`app/routeTable.ts`)와 dev 미리보기(`app/dev/ShellPreview.tsx`)뿐이다. 지울 때는 그 폴더, 그 참조 줄, 데모를 보는 e2e(`karaoke-screens`·`payment-stems`와 `bundle-budget`·`lazy-routes`·`contrast`·`mobile-layout`·`client-errors`의 데모 경로)를 같이 정리한다(ADR D3).
- 남은 구조 정리는 구조 점검 이슈(#308)에 있다. 끝난 일을 이 문서에 할 일로 남기지 않는다.
