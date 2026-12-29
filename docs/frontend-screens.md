# 프런트엔드 화면별 상세 (client/src)

화면마다의 배치·부품·접근성·미리보기·시험 기록이다. 지켜야 할 **규칙**(계층, 상태 관리, 기능 폴더 규칙, 스타일·테마, 경계 lint, 시험 배치)은
[frontend-architecture.md](frontend-architecture.md)에 있고, 두 문서가 다르면 그 문서가 맞다. 이 문서는 [frontend-architecture.md](frontend-architecture.md)
5절에서 나눈 것이다(#308 L8). 화면을 바꾸면 그 화면의 절을 같이 고친다.

### 데스크톱 앱 합주실 화면 (`features/room/components/desktop`, UI 개편 2단계)

창 하나에 다 들어가는 화면이다(설계 크기 960×600, 창 최소 800×600). 창 전체를 쓰므로 사이트 머리글·바닥글은 숨긴다(`shared/lib/appChrome` — 화면이 요청하고 `app/App`이 구독한다. 다른 화면으로는 머리글의 "합주실 목록으로"로 나가고 세션은 미니 플레이어로 이어진다).

```
RoomHeader      방 이름 · "연주자 n/6, 관람 m명" · (방장) RequestsPopover · 방 정보 · 방 설정 · 오디오 설정 · 나가기
├ 왼쪽 188px    MetronomeSection(연주 중) · EngineRecording(연주 중) / BroadcastRecording(관람 중)
├ 가운데        MixerHead(믹서 이름 + ParticipationControl) · 안내 줄(ParticipationNotices·EchoRequests)
│               · MixerStrips(MyStrip · PeerStrip×n · 빈자리 · [관람 중: BroadcastStrip] · MasterStrip) · 방 소개 · AudioStatusBar("자세히" → EngineDiagnostics)
│               (관객 PA 탭이면 안내 줄에 PaBar, 믹서 자리에 PaStrips — 아래 "관객 PA 탭")
└ 오른쪽 240px  RoomChat
```

- **모양과 동작을 나눈다.** 컴포넌트는 `state/roomHooks`의 선택 구독 훅으로 읽고 그리기만 한다. 조작 흐름·지역 상태는 `hooks/`(연주 참여 `usePerformControls`, 메트로놈 `useMetronomeControls`, 엔진 녹음 `useEngineRecording`, 거절 사유 `useRejectPicker`), 표시용 계산은 순수 함수(`mixerModel`·`engineText`·`engineDiagLines`·`earLatency`)에 둔다.
- **채널 스트립은 틀 하나**(`ChannelStrip`: 아바타·이름·보조 글·페이더·음량·패닝·버튼·맨 아래 줄)에 종류별 내용만 끼운다. 줄마다 높이가 정해져 있어 내용이 빠져도 옆 스트립과 맞고, 남는 높이는 페이더 줄만 갖는다. 관객 PA 탭도 같은 틀을 쓴다. 나중에 사진·레벨은 스트립의 아바타·페이더 자리에 들어간다.
- **높이 배분은 가운데 칸의 grid 한 줄**(`DesktopRoom.module.css`): 믹서 `minmax(258px, 428px)`, 방 소개 `minmax(0, 1fr)`. 창이 낮아지면 방 소개가 먼저 사라지고 그다음 페이더가 줄어든다. 높이 420px·폭 780px 아래에서만 페이지가 스크롤된다(`e2e/desktop-room`이 검사).
- **레벨 막대는 다시 그리지 않는다**: `LevelMeter`가 `useRoomLevel`로 스토어를 직접 구독해 `Meter.set()`을 부른다.
- **연주 중에만 그리는 조각**(MyStrip·MetronomeSection·EngineRecording·EngineDiagnostics)은 `performerUi` 묶음, 나머지는 `DesktopRoom` 묶음이다([구조 문서](frontend-architecture.md) 1절).
- 에코 측정 대화상자·오디오 설정(features/settings)도 새 디자인이다(아래 "오디오 설정"). 합주실의 대화상자·안내 띠·입장 전 화면·미니 플레이어는 아래 "합주실 둘레".
- **관객 PA 탭**(P2-30, `PaMixer.tsx`·`paMixerModel.ts`·`usePaMixer.ts` — 설계 [audience-pa-design](overhaul/audience-pa-design.md) 5절):
  - **탭은 서버가 준 조절 권한(`pa.canControl`)이 있을 때만 생긴다**(`isHost`가 아니다). 권한이 없으면 `MixerHead`는 지금까지의 제목(`<h2>내 모니터`)만 그리고 탭·`관객 PA`라는 글자·`mixer-panel-*` id 모두 DOM에 없다. 권한이 있으면 제목 자리가 kit `Tabs`(`내 모니터` | `관객 PA`)가 되고 설명이 `관람자에게 들리는 소리`로 바뀐다. 고른 탭은 `useMixerTab`(DesktopRoom)이 갖는다 — 권한을 잃으면 내 모니터로 돌아가고 닫힌 이유가 안내 줄에 뜬다(`PaAwayNotice` — 조작 직후 내 모니터로 옮긴 권한자에게 온 세션 안내도 여기 뜬다). 탭이 있을 때 두 믹서 영역은 `role="tabpanel"`(이름은 탭)이고, 보이지 않는 제목 `믹서`가 남는다.
  - **`PaBar`**(안내 줄 자리 한 줄, 왼쪽 강조색 띠): `방송 담당: ○○`(서버가 준 `broadcaster` — 연주자가 없으면 "연주자가 없습니다"), `관객 소리 듣기` 스위치(연주 중이 아니면 `방송으로 듣는 중`), `기본값으로`(대화상자로 한 번 확인). 그 아래 안내는 **가장 급한 것 하나만**(`paNotice`: 끊김 > 세션 안내(전달 안 됨·늦게 전달됨) > 방송 담당 어긋남) — 800×450에서도 창 하나에 들어가야 해서다. 방송 담당 어긋남(아무도 받지 않음·내가 계산한 담당과 다른 앱)은 5초 넘게 이어질 때만 알린다(`useSustainedMismatch` — 풀렸다 다시 생기면 처음부터 다시 센다). 세션 안내 가운데 "늦게 전달됩니다"는 오류가 아니라 알림(`warn`·`status`)이다.
  - **`PaStrips`**: 개인 믹서와 같은 `ChannelStrip` 틀(자리 여섯 + `방송 전체`)에 위쪽 강조색 한 줄. 채널은 현재 연주자(나 포함 — 내 입력도 채널 하나)의 음량·좌우·음소거이고 값은 스토어 `pa` 슬라이스, 조작은 `RoomActions.pa().set`만 부른다(개인 믹서 명령과 섞이지 않는다 — `PaMixer.test.tsx`). 이름표는 `○○ 관객 음량`·`○○ 관객 패닝`으로 개인 믹서와 다르다. 채널 레벨은 소스 레벨 × PA 게인, 방송 레벨은 `engine_stats.paLevel`(관람 중이면 받는 방송의 레벨). 페이더 범위는 개인 믹서와 같은 0~1(−∞ dB ~ 0 dB — 줄이기만 되고 키우기는 안 된다)이다. 서버·엔진은 4(+12 dB)까지 받지만 화면에서는 올리지 않는다(1보다 큰 값이 와 있으면 그 값까지만 범위를 넓혀 그린다 — `paFaderMax`). 연주하지 않는 권한자에게는 채널 레벨 막대를 그리지 않는다(관람 중에는 방송 스트림 하나의 레벨뿐이다). 방송 레벨 막대는 500 ms마다 오는 엔진 값 사이를 이어 그린다.
  - **끄는 동안 덮어쓰지 않는다**: 손잡이를 잡고 있는 동안(`useHeldValue` — pointerdown부터 창의 pointerup까지, 아직 움직이지 않았어도. 슬라이더의 range와 패닝 노브의 몸통 `data-held-control` 둘 다 잡는다) 그 페이더·패닝은 밖에서 온 값(다른 권한자의 조작)으로 움직이지 않고, 놓으면 지금 값을 따른다. 내 조작의 메아리는 세션이 막는다(`paLogic`의 `pending`).
  - **듣는 중**: 켜면 머리줄과 `방송 전체` 채널에 `듣는 중` 꼬리표. **관객 PA 탭을 떠나면 꺼진다**(탭 전환·권한 잃음·화면 나감 — `useMixerTab`). 모니터링을 꺼 둔 사람이 켜면 먼저 하울링 안내 대화상자(확인/취소, `다시 보지 않기`는 이 기기 `band_pa_listen_notice_v1`).
  - **끊긴 동안**(`signalStatus`가 `connected`가 아님): 페이더·좌우·음소거·기본값으로를 끄고 "연결이 끊겨 조절할 수 없습니다." — `관객 소리 듣기`는 그대로 쓴다.
  - 미리보기 `/dev/room?view=performer|viewer&pa=tab|listening|empty|undelivered|closed`(`pa`가 없으면 권한 없는 사람의 화면), 기준 이미지·동작 `e2e/audience-pa`.
  - 연주자별 레벨(P2-32): 미리보기에 `&levels=still|move|zero`를 붙이면 연주하지 않는 화면(`view=web|web-host|viewer`)에 관람 연결의 연주자별 레벨이 온 것처럼 그린다(`still` 고정 값 — 기준 이미지용, `move` 100 ms마다 움직임 — 눈으로 볼 때, `zero` 인계 중). 연주하지 않는 권한자의 관객 PA 채널 막대는 이 값으로 그린다(`PaMixer`의 `meters: 'viewer'`) — 연주 중 권한자는 지금처럼 엔진 통계(`'engine'`), 레벨이 오지 않으면 막대 없음(`null`).
- **업데이트 알림**(화면 아래 가운데, `settings/UpdateNotice`)이 떠 있으면 그 높이(`--ui-bottom-notice`)만큼 화면 아래를 비운다 — 상태 줄과 믹서가 가리지 않는다.

### 웹 관람 화면 (`features/room/components/spectator`, UI 개편 2단계 B)

웹(브라우저)은 관람 전용이라 `RoomDetail`이 `isNativeApp()`이 아니면 이 화면을 그린다. 사이트 머리글·바닥글은 앱 틀이 그린다(아래 "앱 틀").

- **조각**: `SpectatorRoom`(배치·머리글·대화상자 여닫기) → `BroadcastCard`(듣는 상태·레벨·음소거·음량·녹음. 왼쪽 표시창의 VU 바늘 `VuMeter`는 방송 레벨 막대가 그려질 때 같이 움직이는 장식(`aria-hidden`)이고 지연 조각이라 첫 화면 JS에 들지 않는다 — 못 받으면 빈 표시창. 붙는 순간 지금 전체 레벨을 한 번 읽어 그 자리에 선다. 표시창을 숨기는 낮은 휴대폰에서는 그리지 않아 조각도 받지 않는다 — 들어올 때 한 번만 본다) · 연주자 카드의 사진 고리(`LevelRing`)는 그 연주자의 레벨 막대가 그려질 때 같이 밝아진다 · `PerformerCards`(연주자 카드, 방장에게는 내리기 메뉴. 관람 연결로 연주자별 레벨이 오면 이름 아래에 가로 막대 `PerformerLevelMeter` — 장식(`aria-hidden`), 레벨이 오지 않으면 자리 없음, 방송 담당이 바뀌는 2초 동안은 0으로 자리만. P2-32) · `RoomChat`. 글과 상태 판정은 `spectatorModel`(순수 함수).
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
- **글꼴 비용**: 틀이 새 글꼴을 쓰므로 모든 화면이 woff2 조각을 받는다(1280px 첫 방문 실측: 홈 26개 372 kB, 합주실 목록 28개 407 kB, 당시 옛 화면이던 커뮤니티도 머리글·바닥글 때문에 15개 216 kB). 그리기를 막지는 않는다(선언은 지연 CSS, `font-display: swap`). 조각 수는 "쓰인 한글 조각 × 굵기(400·500·600)"라, 줄이려면 굵기를 줄이는 것이 가장 크다(500을 빼면 홈 −5개 73 kB, 목록 −10개 153 kB) — kit 전체의 모양이 바뀌므로 따로 정한다. (이 숫자는 IBM Plex Sans KR 때의 것이다. 굵기는 그 뒤 400·600 둘로 줄였고, UI A+ 1단계에서 한글 글꼴을 Gothic A1로 바꿨다 — 홈 19개 184 kB, 합주실 목록 25개 245 kB: [ui-aplus-design](overhaul/ui-aplus-design.md) "글꼴")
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
- **지연 묶음**(`lazyScreens`): 로그인한 사용자가 목록에 있으면 2초 뒤 미리 받는다. 받는 동안 0.3초가 넘으면 조용한 안내(그 전에는 첫 프레임부터 숨는다), 받지 못하면 그 자리에 안내와 다시 시도(앱은 그대로), 거듭 실패하면 새로고침도 준다. 빌드 쪽 처리는 [구조 문서](frontend-architecture.md) 5절 "지연 조각 받기 실패".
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
- **로그인 화면은 지연 묶음**: 새 화면을 첫 묶음에 넣으면 첫 화면 JS가 184.80 kB(상한 185)가 된다 — 지연으로 약 4.3 kB, CSS 1.4 kB를 뺀다. 받는 때는 셋이다: 처음 주소가 `/auth`면 모듈을 읽자마자(`lazyScreen`), 로그인 전이면 머리글(`Navigation`)이 2초 뒤 미리(`useAuthScreenPreload`), 그 밖에는 화면을 열 때. 모듈(`authScreen`)은 기능이 갖고(미리 받기가 같은 모듈이라 조용한 실패도 거듭 실패로 센다), 그리기는 다른 라우트 화면과 같은 경계다(`app/routeScreen`의 `routeScreenOf` — 못 받으면 앱 틀 안에 안내·다시 시도, 거듭 실패하면 새로고침, [구조 문서](frontend-architecture.md) 5절 "지연 조각 받기 실패"). **이미 로그인한 사용자를 돌려보내는 판단은 첫 묶음(`AuthRoute`)에 있다** — 조각을 기다리거나 조각 실패에 걸리지 않는다. 로그인 확인 중 표시(`AuthChecking`)와 가드도 첫 화면 묶음에 남는다.
- **프로필은 고치기 전에는 글**(`ProfileValues`의 `dl` — 골라 복사할 수 있고 Tab 순서에 없다)이고, 수정하기를 누르면 입력칸이 된다(이메일은 늘 글). 사진은 `Avatar size="xl"`과 글자가 한 버튼이다.
- 미리보기 `/dev/shell?screen=auth&auth=ready|loading|error|success|info|unconfigured|checking`, `?screen=profile&user=member&tab=info|follow|plan|theme|support&plan=free|standard|pro&busy=none|saving|uploading`(`&theme=light`). 기준 이미지·배치·동작: `e2e/auth-profile`.
