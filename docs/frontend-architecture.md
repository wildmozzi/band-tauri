# 프런트엔드 구조 (client/src)

실시간 합주 앱의 프런트(React 18 + Vite, 데스크톱은 Tauri WebView, 웹은 Vercel) 목표 구조와 규칙.
목표는 **바뀌는 이유가 같은 코드는 한곳에, 의존은 한 방향으로** — 기능을 고치거나 지울 때 그 기능 폴더만 보면 되게 한다.

**대상 브라우저**(빌드 하한, `client/vite/browserTargets.ts`): `es2020, edge88, firefox78, chrome87, safari14` — vite 5 기본값을 vite 8에서도 명시해 유지한다(웹 관람은 링크로 들어오므로 구형 iPhone 포함). JS·CSS(`cssTarget`) 모두 이 값이고, 빌드된 CSS에 미디어 쿼리 범위 문법(`width<=`)이 없는지 `e2e/bundle-budget`이 검사한다. 하한을 올리면(예: vite 8 기본 safari16.4) 첫 화면 JS gzip 약 −2.9 kB지만 iOS 16.4 미만에서 미디어 쿼리가 무시된다 — 올릴지는 사용자 결정.

- 구조 **결정**의 기준은 [ARCHITECTURE-DECISIONS.md](ARCHITECTURE-DECISIONS.md)(D0·D3). 이 문서는 그 결정의 프런트 상세이며, 다르면 ADR이 맞고 이 문서를 고친다.
- 엔진(Rust) 계약은 [overhaul/native-engine-design.md](overhaul/native-engine-design.md). 이 문서는 그 위의 TS 계층만 다룬다.
- 규칙은 ESLint로 강제한다(6절). 문서와 lint가 다르면 lint가 맞고 문서를 고친다.
- 서버(`server/`, 시그널링 `server/src/signaling/*`)는 이 문서 범위 밖이다. 구조는 [server-architecture.md](server-architecture.md)에서 다룬다.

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
| `native/` | 엔진 Tauri 커맨드 래퍼(`engineApi`), 연주 세션 컨트롤러(`performSession`)와 그 React 어댑터(`useNativeSession`), 관람자 방송(`mixBridge`), 엔진 설정·측정·업데이터 | 자기 폴더, shared |
| `shared/` | 기능과 무관한 재사용 코드. 두 기능 이상이 쓰고 어느 기능의 규칙도 담지 않는 것만 | 자기 폴더 |

왜 이 방향인가:
- **native는 기능 아래에 있다.** 엔진 브릿지는 "합주실" 화면이 없어도 성립해야 하고(측정 도구·설정 화면·테스트에서도 쓴다), 엔진 계약이 바뀔 때 고칠 곳이 한 폴더로 모인다. 그래서 native는 React 없이 테스트 가능한 컨트롤러(클래스·순수 함수)를 중심에 두고, React 연결은 얇은 훅 하나(`useNativeSession`)로 끝낸다.
- **데스크톱 전용 엔진 런타임은 지연 묶음(웹 관람 묶음 분리).** 연주 세션 본체(`performSession`·상태기계 `sessionLogic`)와 관람 방송(`mixBridge`)은 `native/nativeRuntime` 묶음에만 있고, `native/runtimeLoader`가 데스크톱 앱에서만 동적 import한다. 데스크톱 앱은 `main.tsx`에서 이 묶음을 받은 뒤 첫 그리기를 해 합주실이 처음부터 진짜 세션을 갖는다(연주 시작 경로·타이밍 불변). 웹은 받지 않고 시작한 적 없는 세션과 똑같이 동작하는 `idleSession`을 쓴다(같은지 `idleSession.test.ts`가 비교). 데스크톱에서 불러오기에 실패하면 엔진 없는 세션으로 시작하되 연주 시작 때 다시 불러와 성공하면 진짜 세션·방송으로 넘어간다(`DeferredPerformSession`), 다시 실패하면 앱 재시작 안내. 그래서 이 네 모듈은 그 묶음 밖에서 **값으로 정적 import하지 않는다**(`import type`은 괜찮다, `nativeSplit.test.ts`가 검사). 하위 의존까지 첫 화면 JS에 없는지와 첫 화면 JS gzip 상한은 e2e `bundle-budget.e2e.ts`가 빌드 산출물로 검사한다. 데스크톱 앱 합주실 화면(`features/room/components/desktop/DesktopRoom` — `desktopRoomLoader`)과 연주 중에만 그리는 조각(내 채널·공유 메트로놈·엔진 녹음·엔진 진단 `desktop/performerUi` — `performerUiLoader`, 에코 측정 `EchoMeasure`)도 같은 방식이다: `shared/lib/preloadable`로 지연 묶음에 두고 데스크톱 앱은 `main.tsx`에서 받아 둔 뒤 그린다(폴백 없이 바로 그림). 화면과 연주자 조각은 따로 받는다 — 조각 묶음을 못 받아도 화면은 돌고 그 자리에만 "다시 시도"가 뜬다. 스타일은 CSS Modules라 지연 CSS로 같이 가고(옛 CSS처럼 묶음 순서에 기대지 않는다), 데스크톱 앱만 쓰는 순수 함수(엔진·피어 진단 글 `desktop/engineText`·`engineDiagLines`, 믹서 표시 `mixerModel`)도 `desktop/`에 둔다 — 웹과 같이 쓰는 모듈(`roomDetailModel`)에 두면 웹 첫 묶음에 실린다. 지연 화면을 정적으로 import하는 곳이 하나라도 생기면(예: 미리보기) 그 코드가 첫 화면과 함께 쓰는 묶음으로 올라가므로 항상 로더로 받는다. 웹·데스크톱이 같이 쓰는 신호 해석·문구는 `performSignals`, 방송 담당 선정은 `broadcastLogic`에 둔다. `performSignals`는 웹 첫 묶음에 통째로 실리므로(다른 묶음이 쓰는 export는 지워지지 않는다) **웹에서도 필요한 것만** 둔다: 데스크톱 연주 중에만 나오는 문구(키 충돌, 장치 분실·드라이버 리셋 재시작 결과)는 `native/performMessages`(`performSession`만 import — nativeRuntime 묶음), 설정 화면 테스트 모니터의 리셋 문구·대기·반복 상한은 `native/testMonitorReset`(`AudioSettingsContext`가 리셋 요청을 볼 때 동적 import)에 둔다. 루프백 보정값 저장소 `native/loopbackOffsetStore`도 데스크톱 전용이라 지연 묶음만 값으로 import한다 — 첫 화면 코드(`Navigation`)가 쓰는 이벤트 이름은 `native/audioSettingsEvents`에 있고 `AudioSettingsContext`는 동적 import한다(상수 두 개 때문에 모듈 전체가 웹 첫 묶음에 실려 있었다). 앱 업데이트 본체 `native/updater`(+ `@tauri-apps/plugin-updater`)도 데스크톱 전용이라 지연 묶음(배너 `UpdateNotice`·설정 화면)만 값으로 import한다 — 앱 루트는 `features/settings/UpdateNoticeGate`가 데스크톱에서만 배너를 동적 import하고(불러오기 실패면 null), 합주실의 방 참여 여부(연주 중 설치 보류)는 첫 화면용 `native/updaterGate`가 들고 있다가 본체가 로드될 때 넘긴다. 합주실 엔진 진단의 진단 내보내기 버튼 `DiagnosticsExportButton`은 `EchoMeasure`처럼 preloadable(설정 화면의 절 `components/DiagnosticsSection`은 설정 지연 묶음에 있다). 모두 #263·#266, `nativeSplit.test.ts`·e2e `bundle-budget`이 검사한다.
- **음원 함께 재생(P2-38)도 같은 지연 묶음이다.** 컨트롤러 `native/backingSession`은 `PerformSession`이 갖고(`session.backing`, 웹은 null), 상태는 `perform.backing`으로 스토어에 미러된다. 서버 HTTP는 `features/room/backingApi`에 있고 native가 features를 import하지 못하므로 `RoomProvider`가 세션 환경(`SessionEnv.backing.http`)에 동적 import로 넣어 준다. 화면은 `hooks/useBackingControls`만 쓴다. 계약: [backing-track-design.md](overhaul/backing-track-design.md) 3.8절.
- **shared는 맨 아래.** shared가 기능을 알면 "공용"이 아니다. 기능 하나만 쓰는 코드는 shared로 올리지 않는다(쓰는 곳이 둘이 된 뒤에 올린다).
- **기능끼리는 공개 API(`index.ts`)로만.** 내부 파일 이름·구조를 바꿔도 다른 기능이 깨지지 않는다. 기능 간 의존은 **비순환**이어야 한다(순환이면 둘 중 하나의 책임이 잘못 나뉜 것).

## 2. 폴더 지도

```
client/src/
├─ main.tsx                 진입점(index.html이 가리킴). 전역 CSS 순서: tokens → (앱) → index
├─ app/                     App.tsx, routes.tsx, routeTable.ts, pageTitle.ts, queryClient.ts, NotFound.tsx,
│                           shell/(앱 틀: AppFrame·SiteHeader·Navigation — 아래 "앱 틀"), index.css(전역 스타일 — 모든 화면의 바탕),
│                           dev/(부품 미리보기 UiPreview, 앱 틀 미리보기 ShellPreview — 개발·e2e 빌드만)
├─ features/
│  ├─ room/                 합주실 안(라이브 세션): 입구(RoomDetail — 방 정보·입장·화면 고르기)·데스크톱 앱 화면·웹 관람 화면·채팅·미니 플레이어
│  │  ├─ state/             RoomSessionStore·signalReducer·RoomProvider(디스패처)·선택자 훅(roomHooks)·미디어 훅(시그널링·관람 수신·웹 믹서·녹음)
│  │  ├─ components/        두 화면이 함께 쓰는 조각(채팅 RoomChat, 참여 요청 팝업 RequestsPopover, 연주자 메뉴 PerformerMenu, LevelMeter, 모달, 안내 띠)
│  │  │  ├─ desktop/        데스크톱 앱 합주실 화면(아래 "데스크톱 앱 합주실 화면") — 지연 묶음
│  │  │  └─ spectator/      웹 관람 화면(아래 "웹 관람 화면") — 웹 첫 화면 묶음
│  │  ├─ hooks/             화면 전용 훅(입장/퇴장·방장 동작·설정 폼·메트로놈 조작·엔진 녹음 등)
│  │  └─ dev/               합주실 미리보기(/dev/room — 개발·e2e 빌드만)
│  ├─ rooms/                방 카탈로그: 목록·만들기·내 방 관리, 방 모델·서버 상태(조회/수정/삭제), 입장 규칙(비밀번호·코드·초대 링크)
│  │  ├─ components/        그리기만 하는 조각(목록 RoomListView·RoomRow·RoomCodeJoin·GenreFilter, 만들기 CreateRoomView, 내 합주실 MyRoomsDialog, 방 설정 RoomEditDialog, 같이 쓰는 RoomExtras)
│  │  ├─ form/              방 입력 폼의 모양 — 만들기·내 합주실 설정·합주실 안의 방 설정(room)이 같이 쓴다. 지연 묶음에서만 import하는 두 번째 공개 입구(아래 "방 만들기·내 합주실")
│  │  └─ dev/               합주실 화면 미리보기와 가짜 방(/dev/shell — 개발·e2e 빌드만)
│  ├─ auth/                 로그인 세션(AuthProvider·useAuth·useRequireAuth)·로그인 화면(지연 묶음), 사용자 프로필 데이터(profiles 테이블 query·프로필 사진 URL `profilePhotoOf`)
│  ├─ settings/             오디오 장치 설정(AudioSettingsProvider)·지연/에코 측정·진단 내보내기·개발 서버 대상·앱 업데이트 알림·설정 화면
│  ├─ payment/              요금제·결제(Toss)·구독 상태(PremiumProvider·usePremium)·플랜 안내
│  ├─ profile/              프로필 화면
│  ├─ community/            게시판(목록·상세·작성·수정·댓글·이미지 업로드) — 모양은 components/, 미리보기는 dev/
│  ├─ home/                 홈 화면
│  ├─ demo-karaoke/         노래방·음원 분리(stems)·악보 재생 데모 (합주 목표 밖)
│  ├─ demo-recording/       브라우저 녹음 데모
│  └─ demo-mixlab/          믹스 연습 데모
├─ native/                  엔진 브릿지(위 1절)
└─ shared/
   ├─ ui/                   cx, 디자인 토큰(tokens.css), 앱 내려받기 버튼(AppDownloadButton), kit/(부품)
   │  └─ kit/               새 디자인 부품(UI 개편, 5절)
   ├─ lib/                  supabaseClient, apiUrl·authHeaders, brand, devServerTarget, theme·useTheme(테마 전환), appChrome(앱 틀 숨김 요청), preloadable, webrtcAudio, database.types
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

데모(`demo-*`)는 다른 기능이 import하지 않는다(app의 라우트만 참조). 지울 때는 폴더와 `app/routes.tsx`·`app/routeTable.ts`의 해당 줄만 지우면 된다(ADR D3).

`room`과 `rooms`를 나눈 이유: 방 **카탈로그**(DB의 rooms 행을 만들고 고치는 일)와 방 **안의 실시간 세션**(WS·엔진·WebRTC)은 바뀌는 이유와 속도가 전혀 다르다. 세션 쪽이 카탈로그를 쓰고(방 상세 조회, 정원 표시), 반대 방향은 없다.

오디오 설정 저장 위치(`settings/AudioSettingsContext`·`deviceLocalSettings`): 계정(`profiles.audio_settings`, 로컬 캐시 `band_engine_config_v2`)에는 코덱·프레임·모노/스테레오·지터·리샘플러만 올린다. PC마다 다른 값 — 드라이버·장치 id·입력 채널·장치 버퍼(`DEVICE_LOCAL_KEYS`, `band_device_settings_v1`, P2-27 후속)와 스레드 정책(`band_thread_policy_v2` — HighQoS 기본이 켬으로 바뀌며(#257) 키를 올렸다. v2가 없으면 옛 v1(#249)을 한 번 읽되, v1의 `highQos: false`는 사용자가 고른 값과 옛 기본값을 가릴 수 없어 켬으로 옮긴다) — 은 그 PC의 localStorage에만 두고 계정 값으로 덮어쓰지 않는다. 같은 PC에서 계정을 바꿔 로그인해도 장치 설정은 그대로다. 이 PC에 장치 저장값이 없을 때만(이 변경 전 설정·새 PC) 한 번 초기값을 정한다 — 옛 로컬 캐시의 장치 값(이 PC에서 마지막으로 쓴 값)이 먼저, 캐시도 없으면(새로 설치) 계정에 남은 옛 장치 값을 가져오고, 그 장치가 이 PC에 없으면 엔진 시작 때 이번 실행만 기본 장치로 넘어간다(`native/deviceFallback`, #251). 설정 화면은 입력 절 맨 위에 "이 PC에만 저장" 한 줄을 보인다.

`auth`가 프로필 데이터(profiles 테이블)를 갖는 이유: 회원가입이 프로필 행을 만들고, 설정(오디오 설정 저장)·합주실(방장 닉네임)·프로필 화면이 모두 그 행을 읽는다. 프로필 **화면**만 `profile`에 둔다. 첫 화면(내비게이션)이 쓰는 프로필 사진 URL도 `auth`에 둔다 — 첫 화면이 지연 라우트 기능(`profile`)의 index.ts를 정적으로 import하면 Vite 8(Rolldown)은 그 화면 전체를 첫 묶음에 싣는다(P3-20b, `e2e/bundle-budget`이 검사). 데이터까지 `profile`에 두면 auth ↔ profile 순환이 생긴다(프로필 화면은 로그인 가드를 쓴다).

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
1. **로직은 React 밖에.** 상태기계·재시도·직렬화는 순수 함수나 클래스로 두고 단위 테스트한다(`sessionLogic`, `performSession`, `relayLogic`, `performRequestState`, `roomAccess`). 훅은 그 결과를 React 상태로 옮기기만 한다.
2. **선택 구독.** 엔진 통계(500ms)·레벨 미터(수십 ms)·녹음 시간(1s)처럼 자주 바뀌는 값을 입장 상태·채팅과 한 객체(컨텍스트)로 내보내면 미니 플레이어·업데이트 알림까지 매 틱 다시 그린다. 상태는 외부 스토어에 두고 컴포넌트는 필요한 조각만 `useSyncExternalStore`로 구독한다(4절). 컨텍스트에는 바뀌지 않는 것(스토어·명령 객체)만 둔다.
3. **명령은 안정 참조.** `joinRoom`·`sendChatMessage` 같은 함수는 `useCallback`/ref로 고정해 소비자의 effect·memo가 쓸데없이 다시 돌지 않게 한다.
4. **신원은 서버가 붙인 값만.** 시그널링 메시지의 `from`/`oderId`는 서버가 붙인 값만 쓰고, 다른 클라이언트가 보낸 `isHost`/`userId`를 권한 근거로 쓰지 않는다(CLAUDE.md 서버 규칙의 클라이언트 쪽 짝).

## 4. 합주실 데이터 흐름

```
                     ┌──────────────────────── features/room/state ────────────────────────────┐
서버(ws, JWT 인증) ◄──┤ useSignaling ─ 메시지 ─► RoomProvider(디스패처)                           │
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
방송 담당 연주자 앱: engine_subscribe_mix → native/mixBridge(MixSource → MixBroadcaster) → 관람자별 WebRTC sendonly
```

- **시그널링**: 한 WS 연결(`useSignaling`)이 모든 방 메시지를 받는다. 디스패처는 엔진 세션(`session.handleSignal`)에 먼저 주고, 거기서 처리하지 않은 메시지를 순수 함수 `reduceRoomSignal`이 채팅 → 참여·악기 변경 요청 → 입장 오류 → 참가자/WebRTC 순으로 처리한다. 핸들러는 ref로 넘겨 WS 재연결 없이 최신 클로저를 쓴다.
- **엔진 세션**(앱 연주자): `PerformSession`이 엔진 시작·descriptor 교환·피어 추가/제거·릴레이 토큰·재연결을 소유한다. 연주자끼리는 WebRTC를 쓰지 않는다.
- **관람 방송**: 연주자 중 한 명(`selectBroadcaster`)의 앱이 엔진 믹스를 관람자에게 WebRTC로 보낸다. 관람자(웹·앱)는 offer에 answer만 한다(`useViewerAudio`).
- **녹음**: 연주 중이면 엔진 믹스(`MixSource` lease), 관람 중이면 웹 믹서 출력. 엔진 파일 녹음(멀티트랙)은 `hooks/useEngineRecording`(화면 `desktop/EngineRecording`)이 엔진 커맨드로 직접.

### 방 상태: React 밖 스토어 + 선택 구독 (P3-2 ②)

엔진 세션(`PerformSession` + `useNativeSession`)과 같은 모양으로 맞춘다 — **상태와 로직은 React 밖, React는 구독만.** 패턴이 하나라 엔진·방 상태를 같은 방식으로 읽고 테스트한다.

| 파일 | 역할 |
|---|---|
| `state/roomSessionStore.ts` | `RoomSessionStore` — React 없는 순수 클래스. `getSnapshot()`·`subscribe()`·`update(patch)`. 스냅샷은 불변이고 바뀐 슬라이스만 새 참조가 된다. 파생 값(나를 합친 연주자 목록, 방송 담당, 관람자 목록, 표시용 연결 상태 등)은 입력 슬라이스가 바뀔 때만 다시 계산해 스냅샷에 둔다 → 선택자는 고르기만 한다 |
| `state/signalReducer.ts` | `reduceRoomSignal(state, msg, ctx) → { patch, effects }` 순수 함수. 상태 변경과 부수효과 기술(엔진 세션 호출·관람 수신 닫기·방송 응답·재시도 예약 등)을 돌려준다. React·WS 없이 단위 테스트 |
| `state/RoomProvider.tsx` | 디스패처·조립자. 시그널링 WS·엔진 세션·브라우저 미디어 훅을 소유하고, 메시지 → 리듀서 → `store.update` + effects 실행. 명령(입장·퇴장·요청 등)은 한 번 만든 안정 객체 하나로 컨텍스트에 둔다(값이 바뀌지 않으므로 리렌더를 퍼뜨리지 않는다) |
| `state/useRoomSelector.ts` | `useSyncExternalStore`(React 18 내장, 의존 추가 없음) + 얕은 비교. 선택 결과가 그대로면 그 컴포넌트는 다시 그리지 않는다 |
| `state/roomHooks.ts` | 아래 얇은 선택자 훅들 |

스냅샷 슬라이스: `connection`(시그널링 상태·clientId·피어·현재 방·입장 결과·방장 여부·닉네임) · `roster`(원격 연주자) · `perform`(엔진 세션 스냅샷 미러) · `chat` · `requests` · `viewer`(관람 수신) · `mixer`(개인 믹서 설정) · `levels`(레벨 미터) · `recording` · `local`(모니터·메트로놈 볼륨·방송 관람자 수·안내 오류) · `miniPlayer`.

| 선택자 훅 | 고르는 것 | 다시 그리는 때 |
|---|---|---|
| `useRoomConnection` | 시그널링 상태, clientId, 피어 목록, 현재 방, 입장 결과·오류, 방장 여부, 닉네임 + 입장/퇴장/비밀번호/재시도 | 입장·퇴장·재연결 |
| `useRoomPerform` | 연주 가능/중/시작 중, 내 악기, 연주자 목록, 릴레이 오류, 모니터, 입력 뮤트, 방송 담당·관람자 수 + 시작·정지 | 연주 시작/정지, 연주자 변동, 설정 조작 |
| `useRoomMetronome` | 공유 메트로놈, 내 클릭 볼륨·뮤트 + 방장 시작/정지 | 메트로놈 변경 |
| `useRoomTelemetry(...keys)` | 엔진 통계·피어 통계, 레벨 미터, 관람 회선 통계. 쓰는 키만 넘기면 그 값이 바뀔 때만 다시 그린다 | 주기적(수십 ms~2s) — 표시하는 컴포넌트만 |
| `useRoomMixer` | 표시용 연결 상태·오류, 수신 스트림, 개인 믹서 설정·마스터 + 오디오 컨텍스트 재개 | 사용자 조작, 수신 연결 변화 |
| `useRoomChat` | 채팅 메시지 + 보내기 | 메시지 |
| `useRoomRequests` | 연주 참여·악기 변경 요청 + 승인/거절/요청/취소 | 요청 |
| `useRoomRecording` | 브라우저 녹음 상태·목록·시간 + 시작/정지/삭제 | 녹음 상태, 녹음 중 1초 |
| `useMiniPlayer` | 미니 플레이어 모드 + 진입/복귀/종료 | 화면 이동 |
| `useRoomLevel(peerId, paint)` | 그 연주자(null이면 전체 출력)의 레벨이 바뀔 때마다 `paint`를 부른다 — 구독만 하고 React 상태를 거치지 않는다(kit `Meter`의 `ref.set`에 잇는다) | 다시 그리지 않는다 |
| `useReconnectBanner` | 재연결 안내 띠 종류(`none`·`reconnecting`·`gave-up`·`replaced`, 순수 선택자 `selectReconnectBanner`)와 엔진 오디오 유지 여부 + 다시 입장 | 방 안에서 끊김·복구·포기 |

`useRoom()`(전부 한 객체)은 없앤다 — 다시 생기면 전체 리렌더가 돌아온다.

미디어 훅(`useViewerAudio`·`useWebAudioMixer`·`useRecording`)과 `useSignaling`은 브라우저 객체(RTCPeerConnection·AudioContext·MediaRecorder·WebSocket)를 ref로 갖고, 화면에 보일 값만 스토어 슬라이스에 쓴다. 테스트: `signalReducer.test.ts`(메시지별 상태 변경·효과·처리 순서), `roomSessionStore.test.ts`(바뀐 슬라이스만 교체·파생 값 참조 유지), `RoomProvider.test.tsx`(엔진 통계·채팅이 바뀔 때 그 조각을 구독한 컴포넌트만 다시 그리는지, 입장 중 앱 업데이트 보류).

## 5. 기능 폴더 안 규칙

- **공개 API는 `index.ts` 하나.** 다른 기능·app이 쓰는 것만 다시 내보낸다(화면 컴포넌트, Provider, 훅, 다른 기능이 쓰는 타입·순수 함수). 내부 전용은 내보내지 않는다.
- **평평하게 시작한다.** 파일이 15~20개를 넘으면 `components/`·`hooks/`·`state/`로 나눈다(지금은 `room`만). 한 곳에서만 쓰는 래퍼·팩토리·추상 계층을 만들지 않는다.
- **서버 호출은 기능 안에.** HTTP/Supabase 호출 모듈(`roomApi`, `communityApi`, `paymentApi` …)과 그 query 훅(`queries.ts`)은 그 기능 폴더에 둔다. 모든 기능이 쓰는 클라이언트(`supabaseClient`, `apiUrl`, `authHeaders`)만 shared. 클라이언트는 Supabase의 auth·postgrest·realtime만 쓴다 — storage·functions는 빌드에서 빈 구현으로 바꿔 첫 묶음에서 뺐다(`client/vite/supabaseSlim.ts`; 쓰면 바로 오류, 파일 업로드는 서버 서명 URL). 쓰게 되면 그 경로만 원래 패키지를 동적 import하고 별칭을 정리한다. 같은 파일의 `supabaseSlimModules` 플러그인이 패키지 안쪽 모듈도 바꾼다(앱·e2e 빌드와 개발 서버 사전 묶음): postgrest-js의 `tslib`은 `__importDefault`만, auth-js의 패스키 MFA·지갑 로그인은 쓰면 바로 오류인 빈 구현 — 쓰게 되면 그 항목부터 뺀다. supabase-js를 올릴 때 `vite/supabaseSlim.test.ts`·`e2e/bundle-budget`이 어긋남을 잡는다.
- **디자인 부품과 토큰.** 모든 화면은 `shared/ui/kit`(부품)과 `--ui-*` 토큰(`tokens.css`)만 쓴다. 규칙:
  - kit은 `shared/ui/kit`에서 import한다. **웹 첫 화면 묶음에 실리는 코드(웹 관람 화면과 그 조각)는 `shared/ui/kit/core`에서 import한다** — 전체 입구를 거치면 첫 화면이 쓰지 않는 부품(Popover·Tabs·NumberField·Select·Checkbox)까지 첫 화면 JS에 실린다(`e2e/bundle-budget` 185 kB). `core`는 글꼴을 스스로 받지 않으므로 그 화면이 뜰 때 `loadUiFonts()`를 부른다.
  - 손가락으로 누르는 화면(웹 관람·합주실 대화상자)은 부품의 `touch`를 켠다(UiButton·IconButton·TextInput·TextArea·Select·Checkbox·Tabs·가로 Slider): 폭 768px 이하에서 누르는 자리가 44px(`--ui-control-touch`)이 된다. (`Switch`도.) 새 부품: `Dialog`(모달 대화상자), `TextArea`(여러 줄 입력) — 둘 다 전체 입구(`shared/ui/kit`)에만 있다. CSS 쓰는 법은 아래 "스타일 규칙". 토큰 값·글자 대비(AA)는 `tokens.test.ts`가, 실제 화면에 그려진 글자·아이콘·막대의 대비는 `e2e/contrast`가 검사한다.
  - 테마는 아래 "테마" 절. 다른 `--ui-*`에서 파생되는 토큰은 다크·라이트 두 블록에 다시 적는다.
  - 자주 바뀌는 레벨은 `Meter`의 `ref.set()`으로 그린다(리렌더 없음). 세로 `Slider`는 Chromium 119+·Firefox 120+·Safari 17.4+라 데스크톱 앱 믹서에만 쓴다.
  - 글꼴(IBM Plex Sans KR)은 자체 호스팅이다 — 선언은 지연 CSS 묶음(`loadUiFonts`), 파일은 쓰인 글자 조각만 받는다(`vite/uiFonts.ts`). 외부 글꼴 요청 금지(CSP).
  - 모양 확인은 개발 서버의 `/dev/ui`(`app/dev/UiPreview`, e2e 빌드에도 있고 운영 빌드에는 없다). 부품을 바꾸면 여기에 상태를 더하고 `e2e/ui-preview` 기준 이미지를 갱신한다. 옮긴 화면은 엔진·서버 없이 가짜 상태로 그리는 미리보기를 둔다 — 데스크톱 앱 합주실은 `/dev/room?view=performer|member|viewer&theme=dark|light`(`features/room/dev/RoomPreview`, 기준 이미지 `e2e/desktop-room`), 웹 관람 화면은 `/dev/room?view=web|web-host&theme=dark|light`(창을 1200×700·390×780으로, 기준 이미지 `e2e/spectator-room`), 앱 틀·홈·합주실 목록은 `/dev/shell`(아래 "앱 틀").
  - 폼: 입력 하나는 `FormField`(이름·도움말·오류 — 받은 속성을 입력에 펼치면 `aria-describedby`·`aria-invalid`가 이어지고 오류는 `role="alert"`로 읽힌다), 조작 여럿은 `FormGroup`(`role="group"`), 켜고 끄는 설정은 `Switch`. 둘 다 `layout="row"`면 이름 옆에 조작이 놓이는 설정 줄이 된다(이름 칸 폭은 `--ui-field-label`, 폭 480px 이하에서는 쌓인다) — 기본(`stack`)의 DOM은 그대로다. `FormField id`로 입력의 id를 정할 수 있다. `Select` 선택지의 `disabled`, `Meter clipAt`(그 값을 넘는 동안 막대가 경고색 — `ref.set` 경로에서 속성만 바꾼다), `NumberField step·wide`, `Slider`·`Switch`의 `aria-describedby`도 설정 화면 때문에 더했다. 제출이 검사에 걸리면 `useFocusInvalid`로 첫 잘못된 입력에 포커스를 옮긴다(`<form noValidate>`). 오류는 제출로 걸린 칸에만, 지금 값으로 계산해 보인다 — 고치면 사라지고, 아직 걸리지 않은 칸은 조용하다. 스크롤되는 대화상자 안의 여러 줄 입력은 `TextArea grow`(내용만큼 자람 — `field-sizing`이 없는 브라우저는 고정 높이). 지연 조각을 받지 못한 자리의 안내는 `LoadFailedNotice`(core).
  - 화면을 옮기는 것은 링크다: `<a>`·라우터 `<Link>`에 `uiButtonClass()`(버튼과 같은 모양)를 건다 — 버튼(`UiButton`)에 `navigate`를 달지 않는다. 짧은 꼬리표(태그·분류·요금제 이름)는 `Tag`. 폭이 모자라면 옆으로 미는 한 줄(메뉴·고르기 버튼)은 `ScrollRow` — 스크롤바 대신 가려진 쪽 가장자리를 흐리고, 키보드로 포커스가 간 항목과 고른 항목(`current`가 바뀔 때·폭이 바뀔 때)을 보이는 곳으로 민다. 줄을 움직이는 규칙은 `kit/useRowScroll` 한곳에 있다: 누르는 동안에는 절대 움직이지 않고(누름이 사라진다), 폭이 바뀌어 다시 맞추는 것(회전·늦게 온 글꼴)은 사용자가 누르거나 밀지 않은 줄만 한다. 키보드 입력인지는 `kit/inputModality`가 가린다.
- **CSS는 그 화면 옆에.** 디자인 토큰(`shared/ui/tokens.css`)과 모든 화면의 바탕(`app/index.css`)만 전역이다. 나머지는 컴포넌트 옆의 `*.module.css`(아래 "스타일 규칙").

### 데스크톱 앱 합주실 화면 (`features/room/components/desktop`, UI 개편 2단계)

창 하나에 다 들어가는 화면이다(설계 크기 960×600, 창 최소 800×600). 창 전체를 쓰므로 사이트 머리글·바닥글은 숨긴다(`shared/lib/appChrome` — 화면이 요청하고 `app/App`이 구독한다. 다른 화면으로는 머리글의 "합주실 목록으로"로 나가고 세션은 미니 플레이어로 이어진다).

```
RoomHeader      방 이름 · "연주자 n/6, 관람 m명" · (방장) RequestsPopover · 방 정보 · 방 설정 · 오디오 설정 · 나가기
├ 왼쪽 188px    MetronomeSection(연주 중) · EngineRecording(연주 중) / BroadcastRecording(관람 중)
├ 가운데        MixerHead(믹서 이름 + ParticipationControl) · 안내 줄(ParticipationNotices·EchoRequests)
│               · MixerStrips(MyStrip · PeerStrip×n · 빈자리 · [관람 중: BroadcastStrip] · MasterStrip) · 방 소개 · AudioStatusBar("자세히" → EngineDiagnostics)
└ 오른쪽 240px  RoomChat
```

- **모양과 동작을 나눈다.** 컴포넌트는 `state/roomHooks`의 선택 구독 훅으로 읽고 그리기만 한다. 조작 흐름·지역 상태는 `hooks/`(연주 참여 `usePerformControls`, 메트로놈 `useMetronomeControls`, 엔진 녹음 `useEngineRecording`, 거절 사유 `useRejectPicker`), 표시용 계산은 순수 함수(`mixerModel`·`engineText`·`engineDiagLines`·`earLatency`)에 둔다.
- **채널 스트립은 틀 하나**(`ChannelStrip`: 아바타·이름·보조 글·페이더·음량·패닝·버튼·맨 아래 줄)에 종류별 내용만 끼운다. 줄마다 높이가 정해져 있어 내용이 빠져도 옆 스트립과 맞고, 남는 높이는 페이더 줄만 갖는다. 나중에 탭(관객 PA)은 `MixerHead`의 제목 자리에, 사진·레벨은 스트립의 아바타·페이더 자리에 들어간다.
- **높이 배분은 가운데 칸의 grid 한 줄**(`DesktopRoom.module.css`): 믹서 `minmax(258px, 428px)`, 방 소개 `minmax(0, 1fr)`. 창이 낮아지면 방 소개가 먼저 사라지고 그다음 페이더가 줄어든다. 높이 420px·폭 780px 아래에서만 페이지가 스크롤된다(`e2e/desktop-room`이 검사).
- **레벨 막대는 다시 그리지 않는다**: `LevelMeter`가 `useRoomLevel`로 스토어를 직접 구독해 `Meter.set()`을 부른다.
- **연주 중에만 그리는 조각**(MyStrip·MetronomeSection·EngineRecording·EngineDiagnostics)은 `performerUi` 묶음, 나머지는 `DesktopRoom` 묶음이다(1절).
- 에코 측정 대화상자·오디오 설정(features/settings)도 새 디자인이다(아래 "오디오 설정"). 합주실의 대화상자·안내 띠·입장 전 화면·미니 플레이어는 아래 "합주실 둘레".
- **업데이트 알림**(화면 아래 가운데, `settings/UpdateNotice`)이 떠 있으면 그 높이(`--ui-bottom-notice`)만큼 화면 아래를 비운다 — 상태 줄과 믹서가 가리지 않는다.

### 웹 관람 화면 (`features/room/components/spectator`, UI 개편 2단계 B)

웹(브라우저)은 관람 전용이라 `RoomDetail`이 `isNativeApp()`이 아니면 이 화면을 그린다. 사이트 머리글·바닥글은 앱 틀이 그린다(아래 "앱 틀").

- **조각**: `SpectatorRoom`(배치·머리글·대화상자 여닫기) → `BroadcastCard`(듣는 상태·레벨·음소거·음량·녹음) · `PerformerCards`(연주자 카드, 방장에게는 내리기 메뉴) · `RoomChat`. 글과 상태 판정은 `spectatorModel`(순수 함수).
- **배치**(`SpectatorRoom.module.css`): 폭 769px 이상은 사이트 머리글 아래 남은 높이(`100dvh - var(--ui-nav-height)`, 머리글이 실제 높이로 채운다)에 맞춘 두 칸 — 왼쪽 내용(길면 그 칸만 스크롤), 오른쪽 채팅 360px(1024px 이하 300px). 폭 768px 이하와 높이 540px 이하(가로로 든 휴대폰)는 세로로 쌓고 페이지가 스크롤된다: 채팅 칸은 남은 높이를 쓰되 300px~화면 높이의 70% 안에 묶여 글이 많아도 칸 안에서 스크롤된다(새 글과 입력창이 한 화면). 연주자 한 줄은 폭 768px 이하에서만.
- **소리 조절은 전체 음량·음소거 하나**(`useRoomMixer`의 master — 미니 플레이어와 같은 값). 방송은 방송 담당 연주자의 믹스 하나라 연주자별 조절이 없다.
- **듣는 상태**는 `data-testid="broadcast-status"`의 `data-status`(idle·connecting·live·error)로도 드러난다(e2e가 본다).
- **첫 화면 묶음**: 이 화면은 웹 첫 화면 JS에 실린다. 누를 때만 필요한 것(방 정보·방 설정·녹음 목록 대화상자)과 방장만 쓰는 것(참여 요청 팝업, 연주자 메뉴)은 `spectator/lazyParts`로 쓸 때 받는다(대화상자는 입장 2초 뒤 미리 받는다). **받기 실패는 그 조각에서 끝난다**: `shared/lib/preloadable`의 경계가 잡고 `renderError`로 정한 안내(대화상자는 화면 아래 "불러오지 못했습니다 · 다시 시도 · 닫기", 방장 도구는 그 자리의 다시 시도 버튼, 거듭 실패하면 옆에 새로고침 버튼)를 보인다 — 방 화면과 세션은 그대로다. `React.lazy`를 경계 없이 쓰지 않는다(조각 하나가 앱 전체를 내린다). `import()`는 `lazyImports.ts`에 모아 시험이 실패를 일으킬 수 있게 했다. 데스크톱 앱 화면 코드(`components/desktop`)를 여기서 import하지 않는다(`e2e/native-split`).
- **대화상자**(RoomInfoModal·RoomSettingsModal·RecordingsModal)는 쓸 때 받는 조각이고 화면 루트 바깥에 그린다(화면의 배치에 끼지 않게).
- **방장의 새 참여 요청 알림**: 쌓는 배치에서는 머리글(요청 버튼)이 스크롤돼 안 보일 수 있어 화면 위에 고정 알림(`요청 보기`·`알림 닫기`)을 띄운다. 두 칸 배치는 머리글이 늘 보여 띄우지 않는다(CSS). 화면 낭독기 알림은 `RequestsPopover`가 한다.
- 시안에 있지만 아직 없는 기능(카운트인, 연주자별 레벨 막대·사진)은 넣지 않았다 — `PerformerCard`의 `photoUrl`이 사진 자리다.

### 합주실 둘레: 대화상자·안내 띠·입장 전 화면·미니 플레이어 (UI 개편 2단계 C)

`features/room` 아래에는 옛 CSS가 없다(모두 CSS Modules + `--ui-*`).

- **대화상자**(`components/RoomInfoModal`·`RoomSettingsModal`·`RecordingsModal`·`InstrumentModals`)는 kit `Dialog`를 쓴다: 머리글(제목·닫기), 스크롤되는 본문, 늘 보이는 버튼 줄. 포커스·Esc·Tab 동작은 `shared/ui/useModalFocus`(옛 `Modal`과 같은 훅, 같은 스택 — 둘이 겹쳐도 맨 위 것만 반응). 층은 옛 모달과 같은 1000(미니 플레이어 990 < 대화상자 1000 < 업데이트 알림 1100). 화면 위에 떠 있는 다른 것(웹 방장의 요청 알림)은 대화상자보다 아래에 둔다.
- **안내 띠**(`ReconnectBanner`·`DeviceNoticeBanner`·`AudioFallbackBanner`)는 kit `Notice` 한 줄이다. 종류는 `data-testid`·`data-kind`·`data-tone`으로 드러난다(e2e가 본다).
- **입장 전 화면**(`components/RoomEntry`): `EntryState`(불러오는 중·연결 중·실패)와 `RoomPasswordGate`(비밀번호·정원 초과·방 종료). 웹 첫 화면 묶음이라 `kit/core`만 쓴다.
- **미니 플레이어**(`components/FloatingMiniPlayer`): 화면 오른쪽 아래(휴대폰은 아래에 가로로), 버튼은 좁은 화면에서 44px. 방 이름은 세션 저장소가 아니라 방 상세 query 캐시에서 읽는다(`features/rooms`의 `useRoomTitle` — 보이는 동안만). 이름 변경은 설정 저장의 캐시 패치와 목록 화면의 실시간 알림에 실린 값으로 따라간다 — 알림마다 방 상세를 다시 읽지 않는다(목록 밖 화면에 있으면 다른 기기의 변경은 돌아오거나 목록을 열 때까지 모를 수 있다). 긴 이름은 한 줄 말줄임, 전체 이름은 도움말과 돌아가기 버튼의 설명. 빈 곳 누르기·"합주실로 돌아가기"(마우스를 올리거나 포커스가 오면 보임)로 돌아간다. 웹 첫 화면 묶음이라 `kit/core`만 쓰고, 처음 보일 때 글꼴을 받는다.
- **화면 아래에 뜨는 알림과 겹치지 않기**: `settings/UpdateNotice`가 떠 있는 동안 차지한 높이(배너 높이 + 아래 여백 24 + 간격 8)를 `<html>`의 `--ui-bottom-notice`에 적는다. 미니 플레이어는 `bottom: max(24px, var(--ui-bottom-notice))`로 그 위에 놓이고, 데스크톱 앱 합주실은 그만큼 `padding-bottom`을 준다. 화면 아래에 새로 띄우는 것은 이 값을 읽는다.
- **미리보기**: `/dev/room?dialog=info|settings|recordings|instrument|instrument-change`(고른 `view` 위에 그 대화상자), `?view=mini|mini-performer`(미니 플레이어만). 기준 이미지 `e2e/room-dialogs`.

### 앱 틀·홈·합주실 목록 (UI 개편 3단계 a)

`app/shell`이 앱 틀이다. 모양과 연결을 나눈다: 그리기만 하는 조각(`AppFrame`·`SiteHeader`·`HomeView`·`RoomListView`)과 데이터·화면 이동을 잇는 조각(`Navigation`·`Home`·`Rooms`).

```
AppFrame        머리글 자리 · <main>(화면) · 바닥글. 바탕색만 정한다 — 화면은 자기 맨 바깥에서 uiText와 글자색을 건다
└ Navigation    로그인 상태·로그아웃·오디오 설정 창(합주실이 보내는 이벤트 포함)·좁은 폭 판정 → SiteHeader
  └ SiteHeader  <header> 안의 <nav> 한 줄(52px): 서비스 이름 · 주 메뉴(navLinks.ts) · 테마 · 오디오 설정 · 로그인 | 계정
    └ headerParts  지연 조각 하나: SiteMenu(좁은 머리글의 메뉴 버튼과 패널 — kit Popover) · ThemeMenu(넓은 머리글의 테마 버튼과 팝업 — kit Popover) · ThemeChoices(메뉴 패널 안)
```

- **머리글은 어느 폭에서나 한 줄**이다(예전에는 휴대폰에서 두세 줄 158~227px). 넓은 머리글(901px~)은 서비스 이름 · 주 메뉴 · 오디오 설정 · 계정 항목(요금제·프로필·이메일·로그아웃) 또는 로그인을 한 줄에 놓는다.
- **좁은 머리글(900px 이하)은 서비스 이름 · 메뉴 버튼**이다(사용자 결정 2026-12-02 — 예전에는 주 메뉴를 옆으로 밀고 계정 항목만 "계정 메뉴"로 접었는데 끝의 메뉴가 가려졌다). 버튼 아래 패널 하나에 주 메뉴 여섯 곳(지금 화면 표시) · 오디오 설정 · 계정 항목(이메일·프로필·요금제·로그아웃) 또는 로그인을 모은다 — 메뉴 둘(주 메뉴·계정)을 따로 두지 않는다: 900px 이하에서는 계정 항목도 줄에 못 들어가 어차피 버튼이 하나 필요하고, 두 버튼은 무엇이 어디 있는지 고르게 만든다. 패널은 kit `Popover`(`role=dialog`, 이름 "메뉴")다: 열면 포커스가 패널로 가고, 버튼 다시 누르기·Esc·바깥 누르기·Tab으로 나가기·항목 고르기·화면 옮기기로 닫힌다(그 화면에 돌아와도 닫혀 있다). 항목을 고르거나 Esc로 닫으면 포커스는 메뉴 버튼으로 돌아온다. 패널은 `<nav>` 안이라 메뉴 링크·로그인 링크는 여전히 "주요 메뉴" 내비게이션 안에 있다. 본문 위에 떠서 페이지를 밀지 않고, 높이는 화면 안에서 끝나며(넘치면 패널 안에서 스크롤) 아래쪽은 미니 플레이어·업데이트 알림 자리를 비운다(둘이 머리글보다 위 층이라 겹치면 패널이 가려진다).
- 메뉴 버튼과 패널(`SiteMenu`), 테마 버튼과 팝업(`ThemeMenu`), 메뉴 안의 테마 고르기(`ThemeChoices`)는 **지연 조각 하나**(`headerParts`)다: 머리글이 처음 그려질 때(넓든 좁든) 받는다 — 첫 화면 JS에 Popover·고르기 부품을 싣지 않는다. 받기 전(또는 받기 실패 동안)에는 같은 모양의 버튼(`data-placeholder`)이 서 있고 누른 것을 기억했다가 받는 대로 연다(실패면 다시 누를 때 다시 받는다). 누르고 있는 동안에는 바꾸지 않는다(누름이 사라진다). 첫 화면 JS에 Popover를 실으면 +0.95 kB, 지연이면 +0.28 kB였다.
- **테마는 로그인하지 않아도 머리글에서 고른다**(사용자 결정 2026-12-03). 넓은 머리글은 오디오 설정 앞의 테마 버튼(지금 고른 값의 선 아이콘 — 시스템 설정 모니터·다크 달·라이트 해, 이름 "테마")이 작은 팝업(kit Popover, 이름 "테마")을 연다: 세 줄(아이콘·이름·고른 것에 체크), 고른 항목에 포커스를 두고 열려 키보드로는 바로 화살표로 고른다. 고르면 바로 적용되고 팝업은 열린 채다(바뀐 화면을 보고 Esc·바깥 누르기·버튼으로 닫는다 — 포커스는 버튼으로). 좁은 머리글은 메뉴 패널 **맨 아래**(계정 항목·로그인 뒤 — 로그인·로그아웃이 먼저 보이고 테마는 드물게 쓴다)에 테마 한 줄(이름 "테마" 아래 셋이 바로 보이는 44px 칸, 글자만)이 있고, 골라도 메뉴는 닫히지 않는다(다른 항목은 고르면 닫힌다). 값은 `Navigation`이 `useTheme()`으로 넘긴다 — 프로필의 테마 탭과 같은 컨트롤러라 세 곳이 함께 바뀐다. 데스크톱 앱 안에서도 같다. 합주실: 웹(관람)은 같은 머리글이라 있고, 데스크톱 앱 합주실은 앱 틀을 숨기고 자기 머리글을 쓰므로 거기에는 두지 않는다(합주 중에는 바꿀 일이 드물다 — 다른 화면의 머리글에서 고른다).
- **메뉴 패널이 화면보다 길면**(낮은 화면 — 320×568에서 로그인한 사용자) 패널 안쪽이 스크롤되고, 아래에 가려진 항목이 있는 동안 패널 바닥을 흐리고 아래 화살표를 둔다(`data-testid="menu-more"`, 끝까지 내리면 사라짐 — 항목 경계에서 딱 끝나면 더 있는 줄 모른다).
- **머리글 버튼이 바뀌거나 사라져도 포커스를 잃지 않는다**(`useKeepHeaderFocus`): 지연 조각이 와서 대신 선 버튼이 진짜 버튼으로 바뀌거나, 900px을 넘나들어 열린 팝업·메뉴와 그 버튼이 사라지면, 머리글 안에 있던 포커스가 갈 곳 없이 빠진 때만 그 폭의 버튼(좁으면 메뉴, 넓으면 테마)으로 돌려준다. 다른 곳으로 간 포커스나 사용자가 바깥 빈 곳을 눌러 놓은 포커스는 건드리지 않는다(사라지거나 숨겨진 요소에서 나간 것인지로 가린다 — 900px 이하에서는 CSS가 JS보다 먼저 넓은 줄을 숨긴다).
- 넓은·좁은 머리글은 구조가 달라 JS(`useCompactHeader`)로 고른다 — 두 구조를 다 그리고 CSS로 숨기면 같은 링크가 문서에 두 번 생긴다. 휴대폰(480px 이하)은 머리글을 화면 위에 고정하지 않는다. 서비스 이름 옆 "Web" 표시는 데스크톱 앱 안(`isNativeApp()`)에서는 뺀다.
- 머리글 높이는 `--ui-nav-height`로 알린다(웹 관람 화면이 남은 높이에 맞춘다). 본문 폭은 `--ui-page-width`(1040px) 하나로 머리글·바닥글·홈·목록·웹 관람 화면이 맞춘다.
- **틀은 바탕색(`--ui-bg`)만 정한다.** 화면은 자기 맨 바깥에서 `uiText`와 글자색을 건다. 틀 밖의 바탕(문서 뿌리)·기본 글자색·글꼴은 `index.css`가 같은 토큰으로 정한다.
- **합주실 목록**(`features/rooms/components`): `RoomListView`(제목 줄·방 코드 입장 `RoomCodeJoin`·장르 `GenreFilter`·목록과 그 상태) → `RoomRow`. 줄 어디를 눌러도 들어간다 — 방 이름 링크 하나가 줄 전체를 덮고(`::after`), 끝의 "입장"은 눈에 보이는 표시일 뿐이다(화면 낭독기·키보드에는 줄마다 링크 하나). 들어가는 곳은 `roomAccess.roomEntryTarget`(잠긴 방 + 로그인 전이면 로그인 화면으로, 돌아올 방을 넘긴다). 값의 이름(장르·상태·인원·참여)은 화면 낭독기에만 읽힌다 — 눈에는 넓은 화면은 머리줄이, 좁은 화면은 값 뒤의 단위("명", "참여")가 알린다. 줄을 덮은 링크 위에 놓는 작은 버튼("+N")은 휴대폰에서 보이는 크기는 두고 누르는 자리만 44px로 넓힌다(빗나가면 방에 들어간다).
- **글꼴 비용**: 틀이 새 글꼴을 쓰므로 모든 화면이 woff2 조각을 받는다(1280px 첫 방문 실측: 홈 26개 372 kB, 합주실 목록 28개 407 kB, 당시 옛 화면이던 커뮤니티도 머리글·바닥글 때문에 15개 216 kB). 그리기를 막지는 않는다(선언은 지연 CSS, `font-display: swap`). 조각 수는 "쓰인 한글 조각 × 굵기(400·500·600)"라, 줄이려면 굵기를 줄이는 것이 가장 크다(500을 빼면 홈 −5개 73 kB, 목록 −10개 153 kB) — kit 전체의 모양이 바뀌므로 따로 정한다.
- **미리보기** `/dev/shell?screen=home|rooms|create-room|not-found&user=guest|member&list=ready|empty|loading|error&dialog=my-rooms|room-edit&create=waiting|fails&theme=dark|light`(`app/dev/ShellPreview`, 로그인·프로필은 아래 "로그인·프로필", 오디오 설정은 아래 "오디오 설정"): 실제 틀을 숨기고(appChrome) 테마를 건 컨테이너 안에 같은 틀과 화면을 가짜 값으로 그린다(미리보기의 테마는 주소의 `?theme=`이 정하고, 실제 틀의 테마와 따로다 — 머리글의 테마 고르기는 미리보기 안의 고른 표시만 바꾼다). 기준 이미지 `e2e/shell`(PC 1200×700·휴대폰 390×780, 다크·라이트, 넓은 머리글의 테마 팝업).
- **미리보기 묶음과 첫 화면 JS**: 미리보기는 지연 묶음이지만 e2e 빌드에는 들어 있고, 첫 화면 예산(`e2e/bundle-budget`)은 그 빌드로 잰다. 지연 묶음이 첫 묶음에만 있던 기능을 직접 import하면 번들러(Rolldown)가 그 기능을 첫 묶음에서 따로 떼어 내 첫 화면 JS가 커진다(home·payment를 import했을 때 약 2.3 kB). 그래서 그런 조각은 라우트 표(`routes.tsx`)가 만들어 props로 넘기고, 합주실 쪽은 미리보기 화면과 가짜 방을 기능 안의 지연 묶음(`rooms/dev/RoomsPreview`)에 두고 `loadRoomsPreview`로 받는다(방 만들기·내 합주실이 지연 묶음이 되면서 rooms 묶음은 어차피 나뉜다 — 합쳐서 재면 줄었다).

### 방 만들기·내 합주실·방 설정 (UI 개편 3단계 b)

`features/rooms` 아래에는 옛 CSS가 없다.

```
Rooms ─(지연)→ MyRooms            내 방 목록·삭제(useMyRooms) · 편집 중인 방
               ├ MyRoomsDialog     목록의 모양(불러오는 중·실패·빈 목록)
               └ RoomEditDialog    방 설정(useRoomEditor — 저장·캐시)     ┐
라우트 ─(지연)→ CreateRoom         로그인 가드 · useCreateRoomForm          ├ form/RoomFields + useRoomFields
               └ CreateRoomView    방 만들기의 모양                         │
room ───(지연)→ RoomSettingsModal  합주실 안의 방 설정(useRoomSettingsForm) ┘
```

- **입력 하나에 구현 하나**: 세 폼이 같이 고치는 값(제목·설명·장르·인원·태그·악기 구성·참여 방식)의 상태는 `useRoomFields`, 모양은 `form/RoomFields`다. 폼마다 다른 것(검사 시점·저장·비밀번호 방식)만 각자의 훅에 둔다.
- **두 번째 공개 입구 `form/index.ts`**: `rooms/index.ts`는 첫 화면 묶음이라 폼을 거기서 내보내면 첫 화면 JS에 실린다. 그래서 지연 묶음끼리만 쓰는 입구를 따로 두고 `eslint.config.js`의 `LAZY_ENTRIES`로만 허용한다(첫 화면 묶음 코드에서 import하지 않는다 — `e2e/bundle-budget`이 고유 문자열로 검사).
- **지연 묶음**(`lazyScreens`): 로그인한 사용자가 목록에 있으면 2초 뒤 미리 받는다. 받는 동안 0.3초가 넘으면 조용한 안내(그 전에는 첫 프레임부터 숨는다), 받지 못하면 그 자리에 안내와 다시 시도(앱은 그대로), 거듭 실패하면 새로고침도 준다. 빌드 쪽 처리는 아래 "지연 조각 받기 실패".
- **저장하는 동안 그 방의 설정을 다시 열지 않는다**: 열면 저장 전 값으로 시작해, 다시 저장하면 앞의 저장을 되돌린다. 합주실 안 방 설정은 저장이 끝날 때까지 값을 다시 채우지 않고, 내 합주실은 그 방의 설정 버튼을 "저장 중..."으로 막는다(`useSavingRoomIds`). 저장이 끝날 때 목록을 읽고 있었으면 한 번 더 읽는다(옛 값이 덮지 않게).
- **설명 칸**(`TextArea grow`)은 내용만큼 자라되 화면 절반까지만, 더 길면 칸 안에서 스크롤한다.
- **내 합주실**은 열 때마다 서버에서 다시 읽는다(`refetchOnMount: 'always'`). 닫으면 구독이 끝난다.
- **저장하는 동안 닫아도** 저장은 이어진다. 열려 있으면 실패를 대화상자 안에, 닫혔으면 알림창으로 알린다.
- 기준 이미지·배치·동작: `e2e/room-forms`(PC 1200×700·휴대폰 390×780, 다크·라이트).

### 오디오 설정 (`features/settings`, UI 개편 3단계 d)

`features/settings` 아래에는 옛 CSS가 없다(모두 CSS Modules + `--ui-*`). 머리글의 오디오 설정 창과 설정 화면(/settings/audio)은 같은 내용을 틀만 바꿔 그린다.

```
AudioSettings.tsx        지연 조각의 입구: 컨텍스트와 hooks를 모아 모양에 넘긴다(엔진과 말하는 곳)
├ hooks/                 useTestStat · useLivePeerStats · useDebouncedJitterProfile · useLoopbackMeasure · useEchoMeasure(+ useEchoConsent)
│                        · useAppVersion · useBottomNotice · useDevServerSetting, useDiagnosticsExport
└ components/AudioSettingsView   모양만 — 상태를 모두 인자로 받는다(미리보기와 테스트가 가짜 값으로 그린다)
   ├ 틀: 창이면 kit Dialog(lg, 본문만 스크롤 · 아래 줄에 저장 상태와 "완료"), 화면이면 h1 아래 한 단(폭 720px, 화면이 스크롤)
   ├ 상태: 웹(앱 전용 안내) · 장치 찾는 중(status) · 장치 검색 실패(alert + 다시 시도)
   └ 절(SettingsSection — 제목으로 이름 붙은 region, 창은 줄로 가르고 화면은 면):
      PresetSection · DeviceSections(입력·출력) · EngineSection · JitterSection · ThreadPolicySection(고급)
      · TestMonitorSection · LatencyMeasureSection(id="latency-measure") · DiagnosticsSection · (children: UpdateSection · DevServerSection) · 설정 확인 필요
AudioSettingsPage.tsx    설정 화면: AudioSettings 아래에 UpdateSettingsSection(데스크톱 앱) · DevServerSettingsSection(개발 실행)
EchoMeasure.tsx          합주실의 에코 측정: EchoConsent(kit Notice) · EchoMeasureDialog(components/EchoMeasureView — kit Dialog)
UpdateNotice.tsx         화면 아래 알림(components/UpdateBanner) — 띄울지와 --ui-bottom-notice 알리기
```

- **모양과 엔진 흐름을 가른다**: `components/*`는 엔진 API를 부르지 않는다(값과 콜백만 받는다). 엔진 호출·순서는 hooks와 입구 파일(`AudioSettings`·`EchoMeasure`·`UpdateNotice`·`UpdateSettingsSection`·`DevServerSettings`)에 있다. 절은 컨텍스트 값 가운데 쓰는 것만 `Pick`으로 받는다.
- **테스트 모니터의 통계는 컨텍스트 값이 아니다**: 0.1초마다 오는 통계는 `testStatsStore`(React 밖 저장소)에 둔다 — 레벨은 `subscribeLevels`로 받아 kit `Meter`의 `ref.set()`에 바로 그리고(리렌더 없음, 90%를 넘으면 `clipAt`으로 경고색), 나머지 값은 쓰는 컴포넌트가 `useTestStat(store, 고르는 함수)`(`useSyncExternalStore`)로 자기 값만 구독한다. 실제 통계에는 읽을 때마다 달라지는 값(`cpu`·`corePlacement`·`devicePeriodMs`)이 있어 통계 전체를 구독하면 0.1초마다 다시 그리게 된다 — 엔진 절은 리샘플러 품질, 고급 절은 스레드 정책, 테스트 모니터의 숫자 줄은 지연·장치·리샘플러·xrun만 고르고, 그 값이 달라질 때 그 자리만 다시 그린다(새 값을 보이려면 고르는 함수를 `testStatsStore.ts`에 더한다). 전에는 통계가 올 때마다 설정 화면 전체와 컨텍스트를 쓰는 합주실까지 다시 그렸다.
- **덧붙는 절**(설정 화면의 앱 업데이트·개발 서버)은 `AudioSettingsView`의 `children`이다. 설정 화면에서는 오디오 설정이 어떤 상태든(웹·장치 찾는 중·검색 실패) 그 아래에 보인다 — 장치를 못 찾을 때도 앱 업데이트를 손으로 확인할 수 있어야 한다. 창에서는 준비된 뒤에만 보인다.
- **닫기는 하나**: 창(오디오 설정의 웹 안내, 에코 측정)의 닫기는 kit `Dialog` 머리글의 ×뿐이다 — 아래 줄에 같은 이름의 버튼을 또 두지 않는다(오디오 설정 창의 "완료"는 이름이 다르다).
- **설정 줄**은 kit `FormField`/`FormGroup`의 `layout="row"`(이름 칸 148px, 좁으면 쌓임). 드라이버·장치 선택은 e2e와 다른 화면이 가리키는 id를 그대로 갖는다(`input-driver`·`input-device`·`output-driver`·`output-device`), `data-testid`도 그대로다.
- **읽어 주기**: 측정의 진행·판정은 늘 있는 `role="status"` 안에 그려 바뀔 때 읽히고 실패는 `role="alert"`(`components/MeasureOutcome` — 루프백과 에코가 같이 쓴다). 스레드 정책 적용 결과는 `aria-live="polite"`이고 입력의 설명으로 이어진다. 저장 상태·진단 결과·업데이트 상태도 status다.
- **스크롤은 한 곳**: 창은 Dialog 본문, 화면은 화면 전체 — 안쪽에 따로 스크롤되는 곳을 두지 않는다. 합주실 메트로놈의 "지연 측정 열기"는 `#latency-measure`로 스크롤한다(절에 `scroll-margin-top`).
- **미리보기**(엔진 없이, `features/settings/dev` — 개발·e2e 빌드만): `/dev/shell?screen=audio-settings`(설정 화면) 또는 `/dev/shell?dialog=audio-settings`(창)에 `&audio=ready|web|loading|error|device-missing|testing|measuring|measured|unstable|in-room`, 앱 업데이트는 `&update=up-to-date|available|ready|deferred|downloading|installing|error`(화면 아래 알림은 어느 화면에서나, 설정 화면에서는 앱 업데이트 절도), 에코 측정은 `/dev/shell?dialog=echo&echo=idle|waiting|measured|error`, 모두 `&theme=dark|light`. 개발 서버 절은 미리보기에 넣지 않는다(개발 실행에만 있어야 한다 — `e2e/build-safety`). 기준 이미지 `e2e/audio-settings`(앱 창 800×600·960×600, 휴대폰 390×780).

### 커뮤니티 (`features/community`, UI 개편 3단계 e)

`features/community` 아래에는 옛 CSS가 없다(모두 CSS Modules + `--ui-*`, 기능 전체가 지연 묶음이라 kit은 전체 입구에서 받는다).

```
Community   ─ useCommunityFeed(거르기·목록·좋아요) → components/CommunityView  인기 게시물 · 악기(ScrollRow) · 태그 필터 · 글 줄(PostRow) · TrendingTags
PostDetail  ─ usePostDetail · 삭제 확인 열림     → components/PostDetailView  PostArticle · CommentSection(CommentItem) · TrendingTags · DeletePostDialog(kit Dialog)
CreatePost  ┐                                    → components/PostFormView    제목 · 악기 · 내용 · 태그 · PostImagePicker · 취소/제출
EditPost    ┘ usePostForm(입력·검사·이미지 올리기) · 저장
```

- **모양과 동작을 나눈다**: `components/*`는 그리기만 하고 훅이 준 상태(`CommunityFeedState`·`PostDetailState`·`PostFormState`)와 함수를 받는다. 서버 호출·검사·캐시는 그대로 `queries`·`use*` 훅에 있다. 댓글 하나의 고치는 중·답글 쓰는 중·삭제를 묻는 중만 `CommentItem` 자신의 상태다.
- **글의 줄**(`PostRow`)은 합주실 목록의 줄과 같은 방식이다: 제목(제목이 없으면 본문 요약) 링크 하나가 줄 전체를 덮고(`::after`), 좋아요·태그 버튼은 그 위에 올라와 따로 눌린다. 좋아요(`LikeButton`)는 하트 + 수, 이름은 "좋아요 N", 누른 상태는 `aria-pressed`(하트가 채워진다 — 색만으로 알리지 않는다).
- **화면을 옮기는 것은 링크**: 글 작성·수정·목록으로·상세의 트렌딩 태그(목록 화면으로). 폼 아래의 "취소"는 다른 폼(방 만들기)과 같이 버튼이다.
- 악기는 이름표(`Tag`)로만 보인다(옛 화면의 그림 글자는 뺐다). 악기 고르기 줄은 좁은 화면에서 한 줄로 두고 옆으로 민다(`ScrollRow`, 합주실 목록의 장르와 같다).
- 입력 검사는 옛 화면 그대로다: 제목·내용은 `required`(브라우저 검사), 공백뿐이면 `usePostForm.validate`가 알림창으로, 이미지 형식·크기·5개 한도도 알림창이다(칸 아래에 이유를 보이는 방식으로 바꾸는 것은 후속).
- 미리보기 `/dev/shell?screen=community&list=ready|empty|loading|error`, `?screen=post&post=ready|loading|error|comments-error|missing&user=guest|member|author&dialog=delete-post`, `?screen=post-create|post-edit&busy=none|saving|uploading`(`&theme=light`). 기준 이미지·배치: `e2e/community-screens`(PC 1200×700·휴대폰 390×780, 다크·라이트), 서버와 주고받는 동작은 `e2e/community`, 손가락 누르기는 `e2e/mobile-layout`(webkit-iphone).

### 노래방 (`features/demo-karaoke`, UI 개편 4단계 b)

`features/demo-karaoke` 아래에는 옛 CSS가 없다(모두 CSS Modules + `--ui-*`, 기능 전체가 지연 묶음이라 kit은 전체 입구에서 받는다. Tone.js·악보(OSMD)도 이 묶음에만 있다).

```
Karaoke(탭 상태) → components/KaraokeView  제목 · 탭(음악재생 방 | 가상음악)
MusicRoom      ─ useMusicRoom(업로드·분리·기록·내려받기) ─ useStemPlayer(MultiTrackPlayer) · stemQueries
                 → components/MusicRoomView  StemUpload · StemHistory · StemMixer(세션 켜기·볼륨·내려받기) · StemTransport(재생·위치·템포·음정·볼륨)
KaraokeVirtual ─ useVirtualPlayer(MusicPlayer·MusicXmlToMidi) · useScoreUpload
                 → components/VirtualView    ScoreUpload · 악보(ScoreDisplay — 잇는 쪽이 넣는다) · 악기 · PlaybackButtons · 진행 · 템포
ScoreDisplay(OSMD·페이지 나누기·커서) → components/ScorePager
```

- **엔진은 그대로다**: `MultiTrackPlayer`·`MusicPlayer`·`SynthDrum`·`MusicXmlToMidi`·`stemAudio`·`useStemPlayer`·`stemQueries`·`musicApi`·`musicRoomLogic`(이름표만 `stemLabel`)·`scoreLayout`. 화면에서 뺀 것은 훅(`useMusicRoom`·`useVirtualPlayer`·`useScoreUpload`)으로 옮겼고, `components/*`는 훅이 준 상태(`MusicRoomState`·`VirtualPlayerState`·`ScoreUploadState`)를 그리기만 한다.
- **조작 → 엔진 연결은 테스트로 고정한다**: `MusicRoom.test.tsx`·`KaraokeVirtual.test.tsx`가 진짜 훅과 진짜 화면을 잇고 바깥(서버·오디오·로그인)만 가짜로 바꿔, 조작마다 어떤 함수가 어떤 값으로 불리는지 본다(예: 세션 볼륨 40 → `setStemVolume('bass', 0.4)`). 화면을 고칠 때 이 테스트의 기대값을 바꿔야 한다면 동작이 바뀐 것이다.
- 세션 켜기·끄기는 `Switch`, 볼륨·템포·음정은 `Slider`(`SliderRow`: 이름 + 값 + 슬라이더), 재생 위치는 누르고 끄는 막대(`role="progressbar"`, 마우스·손가락 두드리기. 키보드와 손가락 끌기는 후속). 진행 안내(`StatusLine`)는 종류(`KaraokeStatus.kind`: busy·done·error)를 받아 실패만 `role="alert"`로 알린다 — 글자를 보고 실패를 짐작하지 않는다.
- 분리 기록의 줄은 줄 전체를 눌러도 불러온다(옛 동작). 줄 안의 불러오기·삭제 버튼이 키보드와 화면 낭독기의 길이다. 지금 불러온 기록은 `aria-current` + "불러옴" 이름표. 목록은 300px 안에서 스크롤한다(기록이 많아도 세션 선택·플레이어를 밀어내지 않는다).
- 악보 종이는 OSMD가 스스로 흰 바탕을 칠한다(다크에서도 흰 종이 — 색 토큰을 더하지 않는다). 여러 페이지면 높이를 한 페이지로 자르고 `ScorePager`로 넘긴다.
- 알림창(`alert`·`confirm`: 분리 실패, 같은 이름 확인, 삭제 확인 등)은 옛 화면 그대로 두었다(화면 안 안내·kit 대화상자로 바꾸는 것은 후속).
- 미리보기 `/dev/shell?screen=karaoke&stems=idle|picked|separating|failed|loaded|playing&history=closed|open|long(40개)&list=ready|empty|loading|error&user=guest|member`, `?screen=karaoke-virtual&score=none|midi|sheet&busy=uploading`(`&theme=light`). 기준 이미지·배치·악보 넘기기: `e2e/karaoke-screens`, 진짜 화면의 분리·불러오기·재생·내려받기: `e2e/payment-stems`, 손가락 누르기: `e2e/mobile-layout`(webkit-iphone).

### 녹음·Mix Lab 데모 (`features/demo-recording`·`features/demo-mixlab`, UI 개편 4단계 c)

두 폴더 아래에는 옛 CSS가 없다(CSS Modules + `--ui-*`, 둘 다 라우트 지연 묶음이라 kit은 전체 입구에서 받는다).

```
Recording ─ useRecordingStudio(MediaRecorder·테이크·데모 레벨) → components/RecordingView  RecorderPanel(상태·버튼·레벨·파형·미리듣기) · TakeBoard · 녹음 팁
MixLab    ─ useMixLab(트랙 값·프리셋)                          → components/MixLabView     균형 점수 · PresetPicker · TrackCard(볼륨·팬·FX Send Slider)
```

- **모양과 동작을 나눈다**: 옛 화면 파일에 섞여 있던 상태·브라우저 녹음은 훅(`useRecordingStudio`·`useMixLab`)으로, 값과 순수 함수는 `recordingLogic`(상태 문구·상대 시간·테이크 수)·`mixLogic`(트랙·프리셋·균형 점수·팬 표시)으로 옮겼다(동작은 그대로). `components/*`는 훅이 준 상태만 그린다.
- 녹음 면의 상태 줄은 `role="status"`(대기 중 → REC 진행 중 → 미리듣기), 오류는 `Notice`(`role="alert"`), 입력 레벨은 kit `Meter`(`role="meter"`, 데모 값), 파형은 장식(`aria-hidden`). 재생 막대는 브라우저 것(`<audio controls>`)에 테마의 `color-scheme`만 준다.
- 좁으면(1024px 이하) 한 칸으로 녹음 면 → 테이크 보관함 → 녹음 팁(격자 영역).
- 프리셋 카드는 `aria-pressed` 버튼(체크 표시), 트랙 슬라이더 이름은 "트랙 이름 + 값 이름"(예: "Pocket Drums 볼륨"), 팬은 `aria-valuetext`로 "+2R"·"C"를 읽는다.
- 미리보기 `/dev/shell?screen=recording&rec=idle|recording|preview|error`(마이크 없이 정해 둔 값), `?screen=mix`(실제 화면 그대로)(`&theme=light`). 기준 이미지·배치·실제 화면의 누르기: `e2e/recording-mix-screens`(가짜 마이크 `e2e/fakeRecorder`), 손가락 누르기는 `e2e/mobile-layout`(webkit-iphone).

### 요금제·결제 (`features/payment`, UI 개편 4단계 a)

`features/payment` 아래에는 옛 CSS가 없다(`Pricing.css`·`Payment.css`·`PremiumModal.css`·전역 `paymentGlobal.css`를 지웠다).

```
Pricing        ─ 버튼마다 할 일(로그인 화면·결제 화면·무료로 내리기)   → components/PricingView        카드 셋 · 비교표 · 자주 묻는 질문 · 시작하기
                                                                        components/DowngradeConfirmDialog  무료로 내리기 전 확인(kit Dialog)
Payment        ─ 로그인 가드 · 약관 동의 · createOrder → 토스 결제창 → components/CheckoutView       고른 요금제 | 결제 정보 · Checkbox · 결제 버튼
PaymentSuccess ─ 승인·조회 흐름(paymentFlow) → 보이는 상태 하나       → components/PaymentSuccessView (ResultLayout)
PaymentFail    ─ 실패 코드 → 문구                                     → components/PaymentFailView    (ResultLayout · SupportContact)
PremiumModal   ─ 열렸는지만 본다(늘 그려짐, 첫 묶음) → PremiumDialog(열 때 받는다 — 고른 플랜 · 가격표 · 업그레이드가 가는 곳) → components/PremiumDialogView  kit Dialog
```

- **모양과 동작을 나눈다**: 결제 요청의 순서와 값(`createOrder(plan)` → `tossPaymentsService.requestPayment({...})`), 승인·조회(`paymentFlow`), 버튼이 가는 곳은 그대로 화면 컴포넌트(`Pricing`·`Payment`·`PaymentSuccess`·`PaymentFail`·`PremiumDialog`)에 있고, `components/*`는 받은 상태와 함수로 그리기만 한다. 버튼 → 요청 연결은 `Pricing.test`·`Payment.test`·`PaymentSuccess.test`·`PaymentFail.test`·`PremiumModal.test`가 고정한다(UI 개편 전 옛 화면에서 먼저 통과시킨 시험).
- **요금제의 기준은 서버(DB)다** (`useUserPlan`): 화면에는 요금제를 직접 바꾸는 함수가 없다. `usePremium()`은 `userPlan`·`planStatus`와 서버를 거치는 두 가지 — `refreshPlan()`(다시 묻기, 결제 완료 뒤·실패 뒤 다시 확인)·`downgradeToFree()`(서버에 해지 요청) — 만 준다. 로그아웃하면 무료, 사용자가 바뀌면 그 사용자의 값만 쓰고 앞 요청의 늦은 답은 버린다(로그아웃·전환에서도 요청 번호가 오른다).
- **요금제를 모르는 상태가 있다** (#288 리뷰 뒤): `planStatus`는 `ready`·`loading`(서버 답 전)·`failed`(답을 못 받음)이고, 모르면 무료로 치지 않는다. `loading` 동안 `userPlan`은 저장소(`userPlan_<id>`)의 값(없으면 `null`)이라 이름표·한도는 그 값으로 그리지만, `failed`면 `null`이다(이름표 "요금제 확인 안 됨", 한도·기능 검사는 무료 기준). 요금제 화면은 `ready`가 아니면 "현재 플랜" 표시 없이 세 버튼을 끄고 이유를 적으며(`failed`는 다시 확인), 결제 화면은 결제 버튼을 내놓지 않는다 — 저장 값이 없는 유료 사용자가 답을 기다리는 사이 같은 요금제를 또 결제하지 못하게. 요금제를 아는 상태에서도 지금 요금제와 같은 요금제의 결제 화면(`/payment?plan=<지금 요금제>` — 완료 화면에서 뒤로가기, 주소로 바로 열기)은 "이미 이용 중인 요금제입니다." 안내와 요금제로 돌아가기만 둔다(서버는 이미 구독 중인지 보지 않고 주문을 발급한다).
- **무료로 내리기는 해지 응답을 믿지 않는다**: 서버의 `POST /change-plan`은 가장 새 구독 하나만 해지하고 늘 `newPlan: 'free'`로 답한다(구독이 둘이면 여전히 유료). 그래서 요청이 성공하면 `GET /subscription`을 다시 물어 그 답으로 알린다 — `DowngradeResult`: `free` · `still-paid`(지금 요금제와 다시 시도 안내) · `unverified`(다시 읽지 못함) · `rejected`(확인 창 안에 이유, 그 자리에서 다시 시도). 결과·실패 안내는 화면 아래에 떠 있는 자리(`PricingView`의 `.floating`)에 그려 카드를 밀지 않고 휴대폰에서도 보이며, 결과 안내가 뜨면 포커스가 그리로 간다.
- **요금제 이름은 `plans.ts`에서 검사한다**: 주소(`?plan=`)·저장소·서버 응답에서 온 글자는 `isPaidPlan`·`isUserPlan`을 거친 뒤에만 객체의 키로 쓴다(`객체[값]`으로 바로 찾으면 `constructor`·`toString`이 통과한다). 화면 이름은 `PLAN_NAMES`.
- **가격은 화면에 적지 않는다** (`planPrices.ts`): 서버 가격표(`GET /api/payment/plans` = 서버 `PLAN_PRICES`)를 받아 보인다(TanStack Query, 5분). 받는 중·못 받았을 때 요금제 화면은 가격 자리에 줄표(+ 다시 시도 안내), 결제 화면은 결제 버튼을 내놓지 않고 안내·다시 시도·요금제로 돌아가기만 둔다. 오프라인에서도 요청을 멈춰 두지 않는다(`networkMode: 'always'` — 멈춰 두면 끝없이 받는 중). 유료 요금제의 0원·음수·소수는 가격으로 치지 않는다(못 받은 것). 결제 완료 화면의 금액은 서버가 승인한 금액(조회로 끝난 결제는 서버 주문의 금액, 없으면 줄을 뺀다 — 주소의 값을 쓰지 않는다)이고, 결제 뒤 요금제를 다시 받지 못하면 그 사실과 다시 시도를 보인다. 보인 금액과 주문 금액이 다르면 결제창을 열지 않는다. 고정 가격은 미리보기(`dev/PaymentPreview`)와 e2e 가짜 서버에만 있다.
- **요금제 변경은 서버 견적 그대로 보인다** (`planChange.ts`, P2-43 ⑧): `usePlanChange(userId, plan)`가 `GET /api/payment/quote`를 받아(화면에 들어올 때마다 다시 — 크레딧이 시간에 따라 줄어든다) 요금제 카드의 버튼과 한 줄(`cardOffers` — "지금 업그레이드: ₩X (남은 기간 크레딧 ₩Y 차감), 오늘부터 30일" · "30일 연장" · "Standard 예약"), 결제 화면의 금액·크레딧·이용 기간을 정한다. 화면은 금액·시작일을 계산하지 않는다. 유료 사용자는 견적을 받기 전·못 받았을 때 버튼이 꺼진다(무료 사용자는 모든 유료 요금제가 새 결제라 기본 모습). 주문 금액이 보인 금액과 다르면 결제창을 열지 않고 견적을 다시 받는다. 예약이 있으면 요금제 화면에 안내가 뜨고 연장·예약·무료로 내리기는 서버가 준 이유와 함께 꺼진다. 예약 결제의 완료 화면은 승인 응답의 `subscription`(`status: 'scheduled'`, 시작·끝 날짜)으로 "예약했습니다"를 보인다.
- **두 번째 공개 입구 `account/index.ts`**: 프로필 요금제 탭이 쓰는 이용 기한(`usePlanChange`·`formatDate`)과 예약된 이용권 구역(`ScheduledPass` — 예약 취소 = 전액 환불, 확인 창 → 서버 → 견적을 다시 받아 그 답대로 그림). `payment/index.ts`는 첫 화면 묶음이라 거기에 넣으면 대화상자와 견적 코드가 첫 화면 JS에 실린다(`e2e/bundle-budget`) — 지연 묶음(프로필)에서만 import하고 `eslint.config.js`의 `LAZY_ENTRIES`로 허용한다.
- 결제 완료 화면의 상태는 하나의 값(`PaymentSuccessViewState` — no-params·login·confirming·checking·unauthorized·timeout·failed·paid)이다. 고르는 순서는 옛 화면의 if 순서 그대로다.
- 결과 화면(완료·실패·확인 중·안내)은 `ResultLayout` 하나(표시 아이콘 · h1 · 내용 · 버튼 줄 · 문의). 화면을 옮기는 것은 링크(`ResultLink`), 이 화면에서 할 일(다시 확인하기)은 버튼(`ResultButton`).
- 프리미엄 안내는 앱 전체가 늘 그리므로 안쪽(`PremiumDialog` — 고른 플랜·가격표·kit `Dialog`)을 열 때 받는다(`shared/lib/preloadable` — 못 받으면 화면 아래 안내·다시 시도). 바로 import하면 kit 전체 입구와 가격표 코드가 첫 화면 JS에 실린다. 열릴 때마다 새로 만들어져 고른 플랜이 그때의 `requiredPlan`에서 시작한다. 지금 `showPremiumModal`을 부르는 곳은 없다(요금제로 막는 기능이 없다).
- 미리보기 `/dev/shell?screen=pricing&plan=free|standard|pro`, `?screen=payment&pay=idle|agreed|processing`, `?screen=payment-success&result=…`, 요금제 변경 `&change=upgrade|extend|downgrade`(결제·완료 화면)·`&change=scheduled`(예약이 있는 요금제 화면, 프로필 `?screen=profile&tab=plan&plan=pro&change=scheduled`), `?screen=payment-fail&fail=info|none`, `?dialog=premium`(`&theme=light`). 결제 기능의 공개 API는 첫 묶음이라 앱 틀 미리보기 묶음이 import하지 않는다 — `routes.tsx`가 미리보기 조각(`loadPaymentPreview`)의 lazy 컴포넌트를 만들어 넘긴다. 기준 이미지·배치·진짜 누르기: `e2e/payment-screens`, 결제 흐름 `e2e/payment-stems`, 무료로 내리기·요금제 값 검사·손님 무료 흐름·서버 가격표 `e2e/payment-flow`, 손가락 누르기 `e2e/mobile-layout`(webkit-iphone).

### 지연 조각 받기 실패

지연 조각(`shared/lib/preloadable`·`lazyScreens`·`lazyParts`·라우트 화면 `app/routeScreen`)은 받기에 실패해도 다음 시도에 회복해야 한다. vite의 미리 받기 도우미(preload-helper)를 그대로 두면 회복을 막아서, 빌드 플러그인 `client/vite/lazyChunks.ts`가 고친다(앱 빌드·e2e 빌드 같이 — vite를 올려 도우미 모양이 바뀌면 빌드가 실패한다).
- **JS**: 도우미는 조각과 그 안쪽 묶음 전부를 `<link rel="modulepreload">`로 미리 받은 뒤 `import()`한다. WebKit은 받지 못한 모듈을 기억해 같은 주소의 `import()`를 요청도 하지 않고 거절한다 — 실패한 link 미리 받기든 `import()`가 받다 실패한 안쪽 묶음이든 같고, 새로고침 전까지 풀리지 않는다(Playwright WebKit, `rel="preload"`도 같다 — 실기기 Safari는 확인 전). 안쪽 묶음(kit·form)은 여러 조각이 같이 쓰므로 한 번의 끊김(조용한 미리 받기 포함)이 그 조각들을 모두 막았다. 그래서 Chromium 계열(데스크톱 WebView2·Chrome·Edge·헤드리스 Chrome — 실패를 기억하지 않는다)은 원래대로 modulepreload, 그 밖에서는 `fetch()`로 deps를 모두 받아 보고 하나라도 못 받으면 `import()`를 부르지 않고 실패한다 — 모듈 지도에 실패가 남지 않아 다시 시도가 듣는다. 값: WebKit은 fetch로 받은 것을 모듈 받기에 다시 쓰지 않아(Playwright WebKit) 같은 묶음을 두 번 받는다(측정은 #278 본문). fetch는 됐는데 바로 뒤 `import()`가 받다 끊기는 짧은 틈은 남는다 — 그때는 거듭 실패로 새로고침을 준다. 첫 화면 HTML의 modulepreload는 그대로다. 도우미를 한 번도 고치지 못했거나 도우미의 id가 바뀌면 빌드가 실패한다.
- **CSS**: 도우미는 시도한 CSS 주소를 기억하고 실패한 `<link>`도 남겨, 다음 시도에서 조각이 CSS 없이 성공해 스타일 없이 그려졌다(안내도 없이). 실패한 CSS는 잊고 link를 지워 다시 받는다 — CSS 실패도 JS처럼 안내와 다시 시도가 된다.
- **새로고침**: 같은 조각이 거듭 실패하면(`PreloadErrorContext.repeated`, 조용한 미리 받기 실패도 센다) 안내에 새로고침을 함께 준다. 대화상자는 다시 시도 옆에, 좁은 방장 도구는 다시 시도 아이콘 옆에 새로고침 아이콘을 더한다 — **다시 시도를 새로고침으로 바꾸지 않는다**(연결이 돌아와도 방을 나가야만 열 수 있게 된다). 합주실 안이면 먼저 묻는다(`native/reloadApp`).
- **포커스**: 다시 시도를 누르면 조각을 연 요소로 포커스를 돌려(열린 대화상자가 닫히면 그리로 돌아간다), 또 실패하면 새 안내의 첫 버튼, 열렸는데 포커스를 잃었으면 조각의 첫 버튼으로 옮긴다 — body로 빠지지 않는다.
- **라우트 화면**: 라우트에 들어갈 때 받는 화면(커뮤니티 4개·녹음·Mix Lab·노래방·프로필·요금제·결제 3개·오디오 설정)과 머리글의 오디오 설정 창은 `app/routeScreen`이 같은 경계로 감싼다 — 못 받으면 앱 틀 안에 안내(앱 전체가 빈 화면이 되지 않는다), 합주실 세션·미니 플레이어는 라우트 밖이라 그대로다. 받는 동안은 App의 Suspense를 쓴다(`suspense: false` — 이동 중 앞 화면 유지). 결제·오디오 설정은 받는 함수(`loadPricing` 등)만 내보내고 경계는 라우트가 붙인다. **새 지연 화면에 `React.lazy`를 경계 없이 쓰지 않는다.**
- 시험: e2e `lazy-recovery`(chromium·webkit — JS·CSS·안쪽 묶음 실패를 누를 때와 조용한 미리 받기 때, 두 엔진 모두 다시 시도로 회복, 키보드 포커스, 새로고침과 묻기, 받는 동안 안내의 0.3초(애니메이션 시계로), 라우트 화면), `vite/lazyChunks.test.ts`(고친 도우미를 가짜 document·fetch로 직접 돌린다), `shared/lib/preloadable.test.tsx`.

### 로그인·프로필 (UI 개편 3단계 c)

`features/auth`·`features/profile` 아래에는 옛 CSS가 없다.

```
라우트 → AuthRoute(로그인돼 있으면 돌려보냄) ─(routeScreenOf(authScreen))→ Auth   알림 지우기·돌아갈 곳 · useAuthForm(입력·검사·제출)
                                                                  └ AuthView   탭(로그인·회원가입) · AuthFields · 알림 · AuthFeatures
라우트 ─(지연)→ Profile                 로그인 가드 · 고른 탭 · useProfileForm(입력·사진·저장) · 요금제
               └ ProfileView            탭 → ProfileInfo(ProfilePhoto) | PlanSection | ComingSoon
```

- **인증의 흐름은 그대로**다: Supabase 호출·세션·알림 문구는 `AuthContext`·`queries`, 돌아갈 곳은 `redirect`·`useRequireAuth`가 정한다. 로그인 화면은 값을 모아 `signIn`·`signUp`에 넘길 뿐이다.
- **입력 검사는 순수 함수**(`authForm.validateAuth`): 폼이 `noValidate`라 브라우저가 하던 검사(필수·이메일 형식·8자·오늘까지의 날짜)를 같은 규칙으로 직접 건다. 화면에 놓인 순서로 첫 문제 하나만 그 칸에 알린다. 칸을 벗어날 때(blur)는 검사하지 않는다 — 누르는 사이에 배치가 움직이면 누름이 사라진다.
- **비밀번호 관리자**: 칸의 `name`·`autoComplete`(이메일은 `username`, 비밀번호는 탭에 따라 `current-password`·`new-password`)를 지킨다(`AuthScreen.test`).
- **로그인 화면은 지연 묶음**: 새 화면을 첫 묶음에 넣으면 첫 화면 JS가 184.80 kB(상한 185)가 된다 — 지연으로 약 4.3 kB, CSS 1.4 kB를 뺀다. 받는 때는 셋이다: 처음 주소가 `/auth`면 모듈을 읽자마자(`lazyScreen`), 로그인 전이면 머리글(`Navigation`)이 2초 뒤 미리(`useAuthScreenPreload`), 그 밖에는 화면을 열 때. 모듈(`authScreen`)은 기능이 갖고(미리 받기가 같은 모듈이라 조용한 실패도 거듭 실패로 센다), 그리기는 다른 라우트 화면과 같은 경계다(`app/routeScreen`의 `routeScreenOf` — 못 받으면 앱 틀 안에 안내·다시 시도, 거듭 실패하면 새로고침, 아래 "지연 조각 받기 실패"). **이미 로그인한 사용자를 돌려보내는 판단은 첫 묶음(`AuthRoute`)에 있다** — 조각을 기다리거나 조각 실패에 걸리지 않는다. 로그인 확인 중 표시(`AuthChecking`)와 가드도 첫 화면 묶음에 남는다.
- **프로필은 고치기 전에는 글**(`ProfileValues`의 `dl` — 골라 복사할 수 있고 Tab 순서에 없다)이고, 수정하기를 누르면 입력칸이 된다(이메일은 늘 글). 사진은 `Avatar size="xl"`과 글자가 한 버튼이다.
- 미리보기 `/dev/shell?screen=auth&auth=ready|loading|error|success|info|unconfigured|checking`, `?screen=profile&user=member&tab=info|follow|plan|theme|support&plan=free|standard|pro&busy=none|saving|uploading`(`&theme=light`). 기준 이미지·배치·동작: `e2e/auth-profile`.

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

### 테마 (UI 개편 5단계)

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
- **고르는 곳은 셋이다**(로그인 전에도): 넓은 머리글의 테마 팝업, 좁은 머리글 메뉴 패널의 테마 한 줄, 프로필의 '테마 변경' 탭. 셋 다 `ThemeChoices` 하나를 모양만 바꿔 쓴다(위 "앱 틀").
- **고르기는 라디오 묶음이다**(P2-42 ⑨에서 정함): 셋 중 하나만 고르므로 눌린 버튼 셋(`aria-pressed`)이 아니라 `role="radiogroup"` + `role="radio"`·`aria-checked` — 화면 낭독기가 "3개 중 n번째, 선택됨"으로 읽는다. Tab은 묶음에 한 번 들어온다(고른 항목만 `tabIndex=0`), 화살표(←↑ 이전 · →↓ 다음, 끝에서 처음으로)·Home·End는 옮기며 바로 고른다(라디오의 규칙). 고른 것은 색만이 아니라 굵은 글자와 체크(buttons·list)·테두리(segments)로도 보인다.
- **주소창 색도 첫 그리기 전에**(P2-42 ④): 첫 그리기 스크립트는 index.html의 `<meta name="theme-color">` 바로 뒤에 들어가 `data-theme`와 그 meta의 색을 같이 정한다(meta가 없거나 여럿이면 빌드가 멈춘다). 전에는 라이트 사용자가 앱 묶음이 돌 때까지 어두운 주소창을 봤다.
- 시험: `shared/lib/theme.test.ts`(해석·저장·구독·시스템 변경·다른 탭·저장소 막힘), `vite/themeBoot.test.ts`(첫 그리기 스크립트 = 컨트롤러 규칙, 주소창 색, 넣는 자리), `shared/ui/theme/ThemeChoices.test.tsx`(라디오 역할·Tab 자리·화살표·Home·End·autoFocus), `app/shell/SiteHeader.test.tsx`(테마 팝업 여닫기·포커스, 메뉴 패널의 한 줄, 좁아질 때), `features/profile/Profile.test.tsx`(고르기), `e2e/theme`(앱 묶음을 붙잡아 둔 채의 첫 그리기와 주소창 색 — 웹·가짜 Tauri·저장소 막힘, 시스템 변경, 새로고침 뒤의 고른 표시, 다른 탭 — chromium·webkit), `e2e/shell`(로그인 전 마우스로 고르기·새로고침, 키보드, Esc·바깥 누르기, 머리글·메뉴·프로필이 같은 값, 320~900px 메뉴 한 줄·901~1280px 긴 이메일 한 줄, 팝업 기준 이미지), `e2e/mobile-layout`(메뉴 한 줄 손가락 누르기 — webkit-iphone), `e2e/contrast`(미리보기 화면 전부의 글자·아이콘·막대 대비, 다크·라이트). e2e는 색 구성을 다크로 못 박는다(`playwright.config.ts` `colorScheme`) — 실행 기계의 기본값에 기대지 않는다.

## 6. 경계 규칙과 강제

`client/eslint.config.js`의 `import-x/no-restricted-paths`(eslint-plugin-import-x)로 강제한다. `npm run lint`가 실패하면 CI가 막는다.

| 규칙 | 위반 예 |
|---|---|
| ① 다른 기능의 내부 파일 import 금지 — `features/<y>/index.ts`만(예외: 지연 묶음용 입구 `rooms/form/index.ts`, `LAZY_ENTRIES`) | `features/room/…`에서 `../rooms/roomModel` |
| ① app·native·shared도 기능 내부 금지 | `app/App.tsx`에서 `../features/room/state/RoomProvider` |
| ② shared → features·native·app 금지 | `shared/ui/…`에서 `../../features/auth` |
| ③ native → features·app 금지 | `native/…`에서 `../features/room` |
| ④ features → app 금지 | `features/home/…`에서 `../../app/routeTable` |
| ⑤ 기능 간 순환 금지 — `import-x/no-cycle`(features·native·shared 안의 모든 import 순환) | rooms → room → rooms |

- 기능 목록은 `src/features`의 폴더에서 lint 설정이 읽어 만든다(새 기능 폴더를 만들면 자동 적용).
- 새 의존성 근거: `eslint-plugin-import-x`(eslint 10을 지원하지 않는 `eslint-plugin-import`의 포크, 같은 규칙·옵션. P3-20b에서 교체). ESLint 기본 `no-restricted-imports`는 import **문자열**만 보므로 상대 경로(`../../rooms/x`)로 같은 위치를 가리키는 경우를 일반적으로 막을 수 없다. 이 플러그인은 경로를 실제 파일로 해석해 "어느 폴더가 어느 폴더를 쓰는가"로 판정하고, 순환 검사(`no-cycle`)도 함께 준다. 별도 경로 별칭이나 커스텀 규칙 패키지가 필요 없다.

## 7. 테스트 배치

- 단위·컴포넌트 테스트는 대상 옆에 `*.test.ts(x)`(vitest, jsdom). 순수 로직 테스트가 기본이고, 훅·컴포넌트 테스트는 경계(서버·엔진)를 `vi.mock`으로 끊는다.
- 테스트도 경계 규칙을 따른다(다른 기능은 `index.ts`로 import). `vi.mock`은 실제로 끊을 모듈 파일을 가리켜도 된다(모의 대상 지정이지 의존이 아니다).
- 테스트 도우미는 `shared/test`. 픽스처는 쓰는 테스트 옆 `__fixtures__/`.
- E2E는 `client/e2e`(Playwright, 가짜 엔드포인트, 시각 회귀 스냅샷). 소스 구조와 무관하게 화면으로만 검증한다.
- 엔진 계약은 `native/*.test.ts`가 엔진 타입 그대로의 픽스처로 검증한다.

## 8. 모범 구조와 비교한 근거

- **Feature-Sliced Design / bulletproof-react**: 기능 단위 폴더 + 공개 API + 단방향 계층(app → features → shared)을 따른다. FSD의 `pages`·`widgets`·`entities` 계층은 두지 않았다 — 화면 수가 20개 안팎이고 기능 간 공유 엔티티가 적어(방, 사용자) 계층을 더 두면 이동 비용만 커진다. 공유 엔티티가 필요한 곳은 소유 기능을 하나 정하고(방=rooms, 사용자 프로필=auth) 나머지가 그 공개 API를 쓴다. 기능이 늘어 순환이 자주 생기면 `entities/`를 도입한다.
- **실시간 협업 앱(Figma 멀티플레이·Excalidraw·Liveblocks류)의 공통점**: 전송(WS/WebRTC)·세션 상태기계를 UI 프레임워크 밖의 객체로 두고, UI는 스냅샷을 **구독**한다. 이 프로젝트의 `PerformSession`(React 비의존, 커맨드 큐 직렬화) + `useNativeSession`이 같은 형태다. 방 상태도 같은 방향으로 옮긴다(디스패처는 하나, 구독은 조각별).
- **고빈도 상태 분리**: 레벨 미터·통계처럼 초당 여러 번 바뀌는 값은 선택 구독으로 그 값을 표시하는 컴포넌트만 다시 그린다. React 컨텍스트는 선택 구독이 없어 컨텍스트를 쪼개면 Provider 중첩만 늘어난다. 그래서 외부 스토어 + `useSyncExternalStore`(React 18 내장)를 쓴다. 외부 상태 라이브러리(zustand 등)는 도입하지 않는다 — 필요한 것은 작은 스토어 클래스와 선택자 훅 하나뿐이고 의존이 늘지 않는다.

## 9. 후속 정리 제안 (③ 이후, 동작 변경 포함이라 별도 PR)

| 항목 | 내용 |
|---|---|
| 전역 CSS 정리 | **완료(P3-2 ③-3)** — App.css: 한 화면 전용 규칙을 화면 폴더 CSS로(home/Home·auth/Auth·rooms/Rooms·RoomCard·CreateRoom·MyRoomsModal·demo-recording/Recording·demo-mixlab/MixLab·settings/audioSettingsPanel·AudioSettingsPage·community/communityFeed·profile/profileDetails·shared/ui/modal), App.css(4,252 → 2136줄)에는 앱 셸·공용·미사용 의심 규칙이 남는다. RoomDetail.css: 한 컴포넌트 전용 규칙을 `room/components/<컴포넌트>.css` 15개로, 컴포넌트 공용·미사용 의심 규칙은 RoomDetail.css(3,323 → 1581줄)에 남김. 같은 선택자 중복 합침, 분리로 순서가 바뀌어 결과가 달라지던 규칙은 문맥 클래스로 고정. 증거: 계산 스타일 스냅샷 diff 0. 그 뒤 화면을 모두 CSS Modules로 옮겨 `App.css`·옛 토큰·옛 공용 `Modal`·제외 목록(`stylelint.legacy.js`)을 지웠다(UI 개편 5단계) |
| 결제 CSS 로드 위치 | **완료(P3-2 ③-2, UI 개편 4단계 a)** — 결제 화면은 CSS Modules로 옮겨 옛 `Pricing.css`·`Payment.css`·`payment/paymentGlobal.css`를 지웠다(`profile/profileGlobal.css`는 프로필을, `demo-karaoke/karaokeGlobal.css`는 노래방을 옮기며 지움). 앱 자리에서 import하는 기능 전역 CSS(`eslint.config.js` `APP_GLOBAL_CSS`)는 이제 없다 |
| 데모 오디오 코드 | **지연 로딩(P3-2 ③-2)** — 데모 단계라 유지. Tone.js·악보(OSMD)는 `/karaoke` 진입 때만 내려받는다(메인 청크에서 빠짐) |
| 지연 로딩 | **완료(P3-2 ③-2)** — `app/routes.tsx`: 데모 3종·커뮤니티·프로필, `payment/lazyScreens.ts`: 요금제·결제·결제 완료/실패(받기 실패 경계는 `app/routeScreen`, #278). 합주 경로(홈·방 목록·방 만들기·합주실·설정)는 즉시 로드. 메인 JS 2,045.67 kB → 447.31 kB. 동작 불변은 계산 스타일 스냅샷(`client/e2e/tools`)으로 확인 |
| 큰 컴포넌트 | `MusicRoom.tsx`(760줄), `ScoreDisplay.tsx`(600줄), `AudioSettings.tsx`(520줄), `Community.tsx`(470줄) — 화면 로직을 훅·순수 함수로 |
| 쓰이지 않는 코드 | **완료(P3-2 ③-1)** — `features/profile/ProfileCard.tsx`(+css), `shared/ui/icon/*.png` 삭제 |
| 공유 타입 중복 | **완료(P3-2 ③-1)** — `Room`·`RoomStatus`는 `rooms/roomModel.ts` 한 곳(`roomFilters.ts`는 import), `PaidPlan`은 `payment/planFeatures.ts` 한 곳(`paymentFlow.ts`는 import) |
| 업데이트 알림 | **완료(P3-2 ③-1)** — `settings/UpdateNotice.tsx`(앱 루트 배너)·`UpdateSettingsSection.tsx`(설정 화면)로 분리, 공용 문구 `updateStatusText.ts`·버튼 `components/UpdateInstallButton.tsx`. 배너와 업데이트 본체(`native/updater.ts`)는 데스크톱에서만 지연 로드(`UpdateNoticeGate.tsx`, 방 참여 여부는 `native/updaterGate.ts`가 보관) |
