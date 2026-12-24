# 프런트엔드 구조 — 결정 이력 (client/src)

[frontend-architecture.md](frontend-architecture.md)의 규칙이 **왜** 그렇게 정해졌는지의 기록이다: 측정·조사 결과, 옛 저장값 옮기기, 고른 도구의 근거.
지킬 규칙은 그 문서에 있고, 두 문서가 다르면 그 문서가 맞다. 이 문서는 #308 L8에서 규칙 문서와 나눴다(화면별 상세는 [frontend-screens.md](frontend-screens.md)).
새 결정을 기록할 때는 맨 아래에 절을 더한다. 여기 적힌 옛 경로·옛 값은 그때 기준이다.

## 대상 브라우저 하한

하한을 올리면(예: vite 8 기본 safari16.4) 첫 화면 JS gzip 약 −2.9 kB지만 iOS 16.4 미만에서 미디어 쿼리가 무시된다 — 올릴지는 사용자 결정.

## 첫 화면 묶음 분리의 경위 (#263·#266, perf/client-first-load-diet)

1절 "데스크톱 전용 코드는 지연 묶음" 규칙이 생긴 경위. 옮기기 전 원문 그대로다.

- **데스크톱 전용 엔진 런타임은 지연 묶음(웹 관람 묶음 분리).** 연주 세션 본체(`performSession`·상태기계 `sessionLogic`)와 관람 방송(`mixBridge`)은 `native/nativeRuntime` 묶음에만 있고, `native/runtimeLoader`가 데스크톱 앱에서만 동적 import한다. 데스크톱 앱은 `main.tsx`에서 이 묶음을 받은 뒤 첫 그리기를 해 합주실이 처음부터 진짜 세션을 갖는다(연주 시작 경로·타이밍 불변). 웹은 받지 않고 시작한 적 없는 세션과 똑같이 동작하는 `idleSession`을 쓴다(같은지 `idleSession.test.ts`가 비교). 데스크톱에서 불러오기에 실패하면 엔진 없는 세션으로 시작하되 연주 시작 때 다시 불러와 성공하면 진짜 세션·방송으로 넘어간다(`DeferredPerformSession`), 다시 실패하면 앱 재시작 안내. 그래서 이 네 모듈은 그 묶음 밖에서 **값으로 정적 import하지 않는다**(`import type`은 괜찮다, `nativeSplit.test.ts`가 검사). 하위 의존까지 첫 화면 JS에 없는지와 첫 화면 JS gzip 상한은 e2e `bundle-budget.e2e.ts`가 빌드 산출물로 검사한다. 데스크톱 앱 합주실 화면(`features/room/components/desktop/DesktopRoom` — `desktopRoomLoader`)과 연주 중에만 그리는 조각(내 채널·공유 메트로놈·엔진 녹음·엔진 진단 `desktop/performerUi` — `performerUiLoader`, 에코 측정 `EchoMeasure`)도 같은 방식이다: `shared/lib/preloadable`로 지연 묶음에 두고 데스크톱 앱은 `main.tsx`에서 받아 둔 뒤 그린다(폴백 없이 바로 그림). 화면과 연주자 조각은 따로 받는다 — 조각 묶음을 못 받아도 화면은 돌고 그 자리에만 "다시 시도"가 뜬다. 스타일은 CSS Modules라 지연 CSS로 같이 가고(옛 CSS처럼 묶음 순서에 기대지 않는다), 데스크톱 앱만 쓰는 순수 함수(엔진·피어 진단 글 `desktop/engineText`·`engineDiagLines`, 믹서 표시 `mixerModel`)도 `desktop/`에 둔다 — 웹과 같이 쓰는 모듈(`roomDetailModel`)에 두면 웹 첫 묶음에 실린다. 지연 화면을 정적으로 import하는 곳이 하나라도 생기면(예: 미리보기) 그 코드가 첫 화면과 함께 쓰는 묶음으로 올라가므로 항상 로더로 받는다. 웹·데스크톱이 같이 쓰는 신호 해석·문구는 `performSignals`, 방송 담당 선정은 `broadcastLogic`에 둔다. `performSignals`는 웹 첫 묶음에 통째로 실리므로(다른 묶음이 쓰는 export는 지워지지 않는다) **웹에서도 필요한 것만** 둔다: 데스크톱 연주 중에만 나오는 문구(키 충돌, 장치 분실·드라이버 리셋 재시작 결과)는 `native/performMessages`(`performSession`만 import — nativeRuntime 묶음), 설정 화면 테스트 모니터의 리셋 문구·대기·반복 상한은 `native/testMonitorReset`(`AudioSettingsContext`가 리셋 요청을 볼 때 동적 import)에 둔다. 루프백 보정값 저장소 `native/loopbackOffsetStore`도 데스크톱 전용이라 지연 묶음만 값으로 import한다 — 첫 화면 코드(`Navigation`)가 쓰는 이벤트 이름은 `native/audioSettingsEvents`에 있고 `AudioSettingsContext`는 동적 import한다(상수 두 개 때문에 모듈 전체가 웹 첫 묶음에 실려 있었다). 앱 업데이트 본체 `native/updater`(+ `@tauri-apps/plugin-updater`)도 데스크톱 전용이라 지연 묶음(배너 `UpdateNotice`·설정 화면)만 값으로 import한다 — 앱 루트는 `features/settings/UpdateNoticeGate`가 데스크톱에서만 배너를 동적 import하고(불러오기 실패면 null), 합주실의 방 참여 여부(연주 중 설치 보류)는 첫 화면용 `native/updaterGate`가 들고 있다가 본체가 로드될 때 넘긴다. 합주실 엔진 진단의 진단 내보내기 버튼 `DiagnosticsExportButton`은 `EchoMeasure`처럼 preloadable(설정 화면의 절 `components/DiagnosticsSection`은 설정 지연 묶음에 있다). 앱 루트의 오디오 설정 Provider도 같은 방식이다(perf/client-first-load-diet): 컨텍스트·훅·모양은 첫 묶음의 `features/settings/audioSettingsHook`에 있고(쓰는 쪽은 `useAudioSettings`를 여기서 받는다), 본체 `AudioSettingsContext`(계정 설정 읽기·저장, 장치, 테스트 모니터)와 엔진 설정 규칙 `native/engineConfig`는 지연 묶음이다. 입구 `AudioSettingsGate`가 데스크톱 앱에서는 `main.tsx`가 받아 둔 본체를 그리고(받지 못하면 앱 대신 안내와 다시 시도), 웹에서는 본체 없이 고정값 `webAudioSettings`(앱 아님 — 설정 화면은 "데스크톱 앱 전용" 안내만)를 넣는다. 첫 화면 코드가 기본값이 필요하면 `native/engineConfigDefaults`에서 가져간다(engineConfig를 값으로 import하면 그 묶음째 첫 화면에 실린다). 모두 #263·#266, `nativeSplit.test.ts`·e2e `bundle-budget`이 검사한다.

## 오디오 설정 저장 위치: 옛 값 옮기기

2절 "오디오 설정 저장 위치"의 원문(P2-27 후속, #249·#251·#257). 지금 규칙은 2절에 있다.

오디오 설정 저장 위치(`settings/AudioSettingsContext`·`deviceLocalSettings` — 데스크톱 앱에서만 돈다. 웹은 계정 설정을 읽지도 저장하지도 않는다, `AudioSettingsGate`): 계정(`profiles.audio_settings`, 로컬 캐시 `band_engine_config_v2`)에는 코덱·프레임·모노/스테레오·지터·리샘플러만 올린다. PC마다 다른 값 — 드라이버·장치 id·입력 채널·장치 버퍼(`DEVICE_LOCAL_KEYS`, `band_device_settings_v1`, P2-27 후속)와 스레드 정책(`band_thread_policy_v2` — HighQoS 기본이 켬으로 바뀌며(#257) 키를 올렸다. v2가 없으면 옛 v1(#249)을 한 번 읽되, v1의 `highQos: false`는 사용자가 고른 값과 옛 기본값을 가릴 수 없어 켬으로 옮긴다) — 은 그 PC의 localStorage에만 두고 계정 값으로 덮어쓰지 않는다. 같은 PC에서 계정을 바꿔 로그인해도 장치 설정은 그대로다. 이 PC에 장치 저장값이 없을 때만(이 변경 전 설정·새 PC) 한 번 초기값을 정한다 — 옛 로컬 캐시의 장치 값(이 PC에서 마지막으로 쓴 값)이 먼저, 캐시도 없으면(새로 설치) 계정에 남은 옛 장치 값을 가져오고, 그 장치가 이 PC에 없으면 엔진 시작 때 이번 실행만 기본 장치로 넘어간다(`native/deviceFallback`, #251). 설정 화면은 입력 절 맨 위에 "이 PC에만 저장" 한 줄을 보인다.

## 지연 조각 받기 실패: WebKit 조사

5절 "지연 조각 받기 실패"의 JS 항목 원문(#278). 지금 규칙은 5절에 있다.

- **JS**: 도우미는 조각과 그 안쪽 묶음 전부를 `<link rel="modulepreload">`로 미리 받은 뒤 `import()`한다. WebKit은 받지 못한 모듈을 기억해 같은 주소의 `import()`를 요청도 하지 않고 거절한다 — 실패한 link 미리 받기든 `import()`가 받다 실패한 안쪽 묶음이든 같고, 새로고침 전까지 풀리지 않는다(Playwright WebKit, `rel="preload"`도 같다 — 실기기 Safari는 확인 전). 안쪽 묶음(kit·form)은 여러 조각이 같이 쓰므로 한 번의 끊김(조용한 미리 받기 포함)이 그 조각들을 모두 막았다. 그래서 Chromium 계열(데스크톱 WebView2·Chrome·Edge·헤드리스 Chrome — 실패를 기억하지 않는다)은 원래대로 modulepreload, 그 밖에서는 `fetch()`로 deps를 모두 받아 보고 하나라도 못 받으면 `import()`를 부르지 않고 실패한다 — 모듈 지도에 실패가 남지 않아 다시 시도가 듣는다. 값: WebKit은 fetch로 받은 것을 모듈 받기에 다시 쓰지 않아(Playwright WebKit) 같은 묶음을 두 번 받는다(측정은 #278 본문). fetch는 됐는데 바로 뒤 `import()`가 받다 끊기는 짧은 틈은 남는다 — 그때는 거듭 실패로 새로고침을 준다. 첫 화면 HTML의 modulepreload는 그대로다. 도우미를 한 번도 고치지 못했거나 도우미의 id가 바뀌면 빌드가 실패한다.

## 테마 (UI 개편 5단계, P2-42)

- 테마 절은 UI 개편 5단계에서 생겼다.
- 고르기를 라디오 묶음으로 한 것은 P2-42 ⑨에서 정했다(그 전에는 눌린 버튼 셋 `aria-pressed`).
- 주소창 색을 첫 그리기 스크립트가 같이 정하게 한 것은 P2-42 ④다. 그 전에는 라이트 사용자가 앱 묶음이 돌 때까지 어두운 주소창을 봤다.

## 경계 lint 플러그인

- 새 의존성 근거: `eslint-plugin-import-x`(eslint 10을 지원하지 않는 `eslint-plugin-import`의 포크, 같은 규칙·옵션. P3-20b에서 교체). ESLint 기본 `no-restricted-imports`는 import **문자열**만 보므로 상대 경로(`../../rooms/x`)로 같은 위치를 가리키는 경우를 일반적으로 막을 수 없다. 이 플러그인은 경로를 실제 파일로 해석해 "어느 폴더가 어느 폴더를 쓰는가"로 판정하고, 순환 검사(`no-cycle`)도 함께 준다. 별도 경로 별칭이나 커스텀 규칙 패키지가 필요 없다.

## 9절 "후속 정리 제안" (지움)

9절은 남은 정리 표였다. 마지막 남은 줄(데모 오디오 코드 지연 로딩, P3-2 ③-2)은 끝났으므로 지우고, 데모 규칙만 9절에 남겼다. 원문:

**(원래 제목: 9. 후속 정리 제안 — ③ 이후, 동작 변경 포함이라 별도 PR)**

남은 구조 정리(연주 세션·합주실 조립부 분리 등)는 구조 점검 이슈 #308에 순서와 함께 있다. 끝난 항목은 이 표에서 지운다.

| 항목 | 내용 |
|---|---|
| 데모 오디오 코드 | **지연 로딩(P3-2 ③-2)** — 데모 단계라 유지. Tone.js·악보(OSMD)는 `/karaoke` 진입 때만 내려받는다(메인 청크에서 빠짐) |

## 테마: 시험이 보는 것

5절 "테마"의 시험 목록 원문(경우별). 지금 5절에는 파일 이름만 남겼다.

- 시험: `shared/lib/theme.test.ts`(해석·저장·구독·시스템 변경·다른 탭·저장소 막힘), `vite/themeBoot.test.ts`(첫 그리기 스크립트 = 컨트롤러 규칙, 주소창 색, 넣는 자리), `shared/ui/theme/ThemeChoices.test.tsx`(라디오 역할·Tab 자리·화살표·Home·End·autoFocus), `app/shell/SiteHeader.test.tsx`(테마 팝업 여닫기·포커스, 메뉴 패널의 한 줄, 좁아질 때), `features/profile/Profile.test.tsx`(고르기), `e2e/theme`(앱 묶음을 붙잡아 둔 채의 첫 그리기와 주소창 색 — 웹·가짜 Tauri·저장소 막힘, 시스템 변경, 새로고침 뒤의 고른 표시, 다른 탭 — chromium·webkit), `e2e/shell`(로그인 전 마우스로 고르기·새로고침, 키보드, Esc·바깥 누르기, 머리글·메뉴·프로필이 같은 값, 320~900px 메뉴 한 줄·901~1280px 긴 이메일 한 줄, 팝업 기준 이미지), `e2e/mobile-layout`(메뉴 한 줄 손가락 누르기 — webkit-iphone), `e2e/contrast`(미리보기 화면 전부의 글자·아이콘·막대 대비, 다크·라이트). e2e는 색 구성을 다크로 못 박는다(`playwright.config.ts` `colorScheme`) — 실행 기계의 기본값에 기대지 않는다.

## 지연 조각 받기 실패: 시험 목록

5절 "지연 조각 받기 실패"의 시험 줄 원문.

- 시험: e2e `lazy-recovery`(chromium·webkit — JS·CSS·안쪽 묶음 실패를 누를 때와 조용한 미리 받기 때, 두 엔진 모두 다시 시도로 회복, 키보드 포커스, 새로고침과 묻기, 받는 동안 안내의 0.3초(애니메이션 시계로), 라우트 화면), `vite/lazyChunks.test.ts`(고친 도우미를 가짜 document·fetch로 직접 돌린다), `shared/lib/preloadable.test.tsx`.

