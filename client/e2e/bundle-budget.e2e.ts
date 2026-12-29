/**
 * 웹 첫 화면 묶음 예산(P2-25, #216 리뷰 L-3·L-4, P2-25b supabase 축소). e2e 빌드(운영처럼 Supabase 포함) 산출물을 직접 읽는다.
 * - 첫 화면이 받는 JS(index.html의 엔트리 + modulepreload) gzip 크기가 상한 아래인지 — 큰 의존성이 첫 묶음에 새로 실리면 실패.
 *   상한을 올려야 하면 이유를 PR에 적고 같이 올린다.
 * - 클라이언트가 쓰지 않는 supabase-js storage·functions(vite/supabaseSlim.ts가 빈 구현으로 바꿈)가 다시 실리지 않았는지.
 * - 데스크톱 전용 엔진 런타임(연주 세션 본체·상태기계·관람 방송)의 고유 문자열이 첫 화면 JS에 없고 nativeRuntime 묶음에만
 *   있는지 — 웹 코드가 그 모듈이나 그 하위 의존을 정적으로 끌어오면 실패(nativeSplit.test는 직접 import만 본다).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { expect, test } from './test'

/**
 * 첫 화면 JS gzip 상한(kB, node zlib 기본 수준). 측정 193.45 kB(#216) → 186.89 kB(supabase storage·functions 제외)
 * → 179.36 kB(연주자 전용 UI 지연) + 약 3% 여유. UI 개편 2단계 뒤 184.77 kB → 178.30 kB(supabase 안쪽 모듈 축소, 미니 플레이어 방 이름 포함, P2-35)
 * → 184.81 kB(P2-34 앞) → 185.11 kB(P2-34 #293: 방 사라짐 확인 답 처리·로그아웃 때 녹음 비우기)
 * → 183.70 kB(결제 화면 API·paymentFlow를 첫 묶음에서 뺌 — 앱 전역은 subscriptionApi만, 합주실에서 나온 이유 안내 지연). 상한은 그대로 185
 * → 184.05 kB(develop, P2-29 뒤) → 184.03 kB(P2-31 #296: 박자 /8·클릭 소리를 더하고, 내 클릭 볼륨·소리 저장값은 데스크톱 전용 지연 모듈로)
 * → 184.75 kB(develop, #324 뒤) → 184.84 kB(#308 H3 #325: 입장·재연결을 JoinLifecycle로 — host 감싸기와 반환 객체의 속성 이름은 줄지 않는다.
 *   클래스로 두면 185.14 kB로 넘는다)
 * → 184.90 kB(develop, #323 뒤) → 178.23 kB(오디오 설정 Provider 본체·native/engineConfig를 지연 묶음으로 — 웹은 고정값, 데스크톱은
 *   첫 그리기 전에 받아 둔다, AudioSettingsGate). 상한은 그대로 185 — 첫 화면에 실리는 코드(RoomProvider 등)에 더할 때는 먼저 잰다
 * → 178.60 kB(develop, #335 뒤) → 178.98 kB(#308 L3: 서버 API 호출 공통 shared/lib/apiRequest — 첫 화면의 subscriptionApi·roomApi가 쓰므로
 *   따로 나온 공용 묶음 gzip 467 B가 첫 화면에 실린다. API 모듈 다섯이 한 모양을 쓰는 쪽을 골랐다(코디네이터 결정). 상한은 그대로 185)
 * → 180.46 kB(develop, #349 뒤) → 181.00 kB(P2-30 C1: 관객 PA 연결 — 스토어 `pa` 슬라이스·리듀서 분기·RoomProvider가 PA 세션에 일을
 *   알리는 자리·미러 훅. 규칙과 세션(paLogic·paSession)은 nativeRuntime 묶음에만 있다. 상한은 그대로 185)
 * → 181.02 kB(develop, #350 뒤) → 181.12 kB(P2-30 C2: 관객 PA 화면 — 첫 화면에는 선택자 훅 useRoomPa와 안내 문구 하나(paView)만. 탭·믹서·안내는 DesktopRoom 묶음)
 * → 182.94 kB(P2-42 ⑦: alert·confirm 대신 앱 전역 알림 줄 — shared/ui/notify의 store·NoticeHost. 확인·복사 창(kit Dialog)은 처음 물을 때 받는 지연 묶음)
 * → 184.61 kB(#353 리뷰: 창 묶음을 못 받을 때의 대신 확인 창(첫 화면 부품만, useModalFocus 없이), 실패 알림 멈춤·포커스 되돌리기, 합주실 채팅 칸 자리)
 * → 181.33 kB(#353 재리뷰: 첫 화면 코드의 엔진 이름을 engineEnv로 — engineApi 커맨드 래퍼·@tauri-apps/api/core가 지연 묶음으로(-1.98),
 *   미니 플레이어 본체 지연(방에 들어가면 미리 받음, -0.82), 요금제 화면 문구 planFeatures를 payment/account 입구로(-0.48)).
 * → 181.46 kB(#353 재리뷰 2: 대신 확인 창이 키를 먼저 받기·창 묶음이 멈추면 3초 뒤 대신 창·실패 알림을 밀어내지 않기)
 *   알림 그리기는 지연 묶음으로 보내지 않는다 — 연결이 끊겼을 때가 알림이 가장 필요한 때다. 남은 여유 3.5 kB
 * → 181.52 kB(develop, #344 뒤) → 182.25 kB(UI 후속 묶음: 조각 오류 경계 shared/lib/PieceBoundary와 앱 틀 오류 안내의 세션 조작 SessionRescue —
 *   둘 다 화면이 멈췄을 때 쓰는 것이라 지연 묶음으로 보내지 않는다). 남은 여유 2.7 kB
 * → 182.50 kB(P2-41 ①: 노래방의 Tone.js를 따로 받는 묶음으로 — 첫 화면 코드는 그대로지만 묶음 나누기가 달라져 첫 화면이 0.25 kB 늘었다.
 *   이 e2e 빌드(Supabase 포함)에서는 Tone과 supabase가 같이 쓰는 tslib 도우미(__rest·__decorate 등)가 제 묶음 `tslib.es6-*.js`
 *   (gzip 0.56 kB)로 나와 첫 화면에 실린다. Supabase 값 없이 만든 `npm run build`에서는 tslib 묶음이 없고 번들러 런타임
 *   `rolldown-runtime-*.js`(CJS/ESM 맞춤 도우미, gzip 0.54 kB)가 첫 화면의 modulepreload에 새로 나온다(#358 리뷰 L3) — 어느 쪽이든
 *   요청 1개·0.5 kB 안팎이고 해롭지 않다. 지연 묶음이 shared/lib/preloadable을 import하면 그것도 쪼개져 0.45 kB 더 는다 —
 *   노래방 탭 경계는 그래서 제 것을 쓴다). 남은 여유 2.5 kB
 * → 182.86 kB(develop, #373 뒤) → 183.11 kB(P2-32 C1: 연주자 프로필 사진 — 리듀서의 `participant-updated` 분기·주소 거르기·사진 필드,
 *   RoomProvider가 내 사진을 로그인 정보에서 읽는 자리, Avatar의 `<img>` 속성)
 * → 183.19 kB(#375 리뷰: 사진을 받는 동안 첫 글자 깔기, 나에게 온 `participant-updated` 반영). 남은 여유 1.8 kB
 * → 183.62 kB(P2-32 C2: 연주자별 레벨 — 첫 묶음에는 `levels` 채널을 받아 넘기는 자리(useViewerAudio)·읽는 훅 둘(roomHooks)·
 *   카드의 막대 자리만. 틀·순서·지연·그리기(levelFrame·viewerLevels·PerformerLevelMeter)는 레벨이 올 때 받는 조각이다). 남은 여유 1.4 kB
 * → 183.64 kB(#376 리뷰: 레벨 조각을 못 받으면 3초 뒤 한 번 더, 닫힌 연결에는 붙이지 않기, Meter의 0은 -101%)
 * → 183.81 kB(P2-44 UI A+ 1단계: Meter의 칸·빛 구조와 내릴 때 움직임 표시. 움직임 자체는 CSS라 JS가 없다). 남은 여유 1.2 kB
 * → 184.95 kB(P2-44 UI A+ 2단계: KeyLed·LevelRing 틀·방송 카드의 표시창 자리와 따라 그리기 자리. 고리 그리기·VU 바늘·노브는 지연 조각.
 *   리뷰 #378: 바늘이 붙을 때 지금 레벨을 읽는 것은 조각 안에서, 낮은 휴대폰에서 바늘을 그리지 않는 판정은 구독 없이 한 줄로 —
 *   훅·이어 주는 모듈을 첫 화면에 두면 185.10 kB로 넘는다). 남은 여유 0.05 kB — 3단계에서 첫 화면에 더하려면 먼저 덜어야 한다
 * → 168.05 kB(P2-44 UI A+ 3단계). 같은 e2e 빌드에서 차례로 잰 값:
 *   186.47(3단계의 레벨 그리기 모으기·내려오는 움직임을 첫 화면에 둔 채) → 185.61(supabase 관리자 API를 로그아웃이 쓰는 signOut만 남기고 뺌)
 *   → 183.67(지연 조각의 "미리 받을 목록"에서 첫 화면 묶음 이름을 뺌 — vite/preloadDeps.ts) → 182.97(Realtime presence 뺌)
 *   → 182.49(내려오는 움직임·느린 기기 살피기를 레벨이 올 때 받는 조각 levelMotion으로) → 167.98(첫 화면 모듈을 묶음 둘로 모음 —
 *   FIRST_LOAD_CHUNKS: 흩어진 작은 묶음 33개가 3개로. 코드는 같고 압축이 잘 될 뿐이다) → 168.05(화면 새 모양의 표시창·숫자 칸).
 *   **상한을 185 → 172로 내렸다**(잰 값 + 약 2.3%) — 묶음이 다시 흩어지거나 큰 것이 실리면 바로 걸린다. 남은 여유 3.9 kB
 */
const FIRST_LOAD_JS_GZIP_KB = 172

/** 데스크톱 앱 합주실 화면(DesktopRoom)과 연주자 전용 UI(performerUi·EchoMeasure 지연 묶음)의 고유 문자열 — 첫 화면 JS에 없어야 한다 */
const PERFORMER_UI_MARKERS: [chunk: RegExp, marker: string][] = [
  [/^DesktopRoom-.*\.js$/, '메트로놈과 녹음'],
  [/^DesktopRoom-.*\.js$/, '내 귀에만 들리는 소리'],
  // 관객 PA 탭(P2-30 C2): 탭·도구 줄·듣기 전 안내
  [/^DesktopRoom-.*\.js$/, '관람자에게 들리는 소리'],
  [/^DesktopRoom-.*\.js$/, '하울링이 날 수 있어요'],
  [/^performerUi-.*\.js$/, '공유 메트로놈'],
  [/^performerUi-.*\.js$/, '저장 폴더 확인 중'],
  [/^performerUi-.*\.js$/, '마이크 끄기'],
  // 음원 함께 재생 화면(P2-38 C2): 음원 칸·고르기 대화상자
  [/^performerUi-.*\.js$/, '음원 고르기'],
  [/^performerUi-.*\.js$/, '헤드폰으로 들으세요'],
  [/^EchoMeasure-.*\.js$/, '에코 측정을 요청했습니다'],
  // 엔진 진단 줄 문구(engineDiagFormat — 송신 큐·릴레이, #250): engineDiagLines와 함께 지연 묶음에만
  [/^performerUi-.*\.js$/, '송신 큐 p99'],
  [/^performerUi-.*\.js$/, '토큰 만료'],
  // 설정 화면 테스트 모니터의 드라이버 리셋 문구(testMonitorReset — 설정의 testMonitorController가 동적 import, #263 리뷰 M-1)
  [/^testMonitorReset-.*\.js$/, '테스트를 다시 시작했습니다'],
]

/**
 * 오디오 설정 Provider 본체(AudioSettingsContext — 계정 설정 읽기·저장, 장치, 테스트 모니터)와 엔진 설정 규칙(native/engineConfig —
 * 드라이버 선택지·프리셋·검증)의 고유 문자열. 웹은 본체 없이 고정값을 쓰고 데스크톱은 첫 그리기 전에 받는다(AudioSettingsGate) — 첫 화면 JS에 없어야 한다
 */
const LAZY_AUDIO_SETTINGS_MARKERS = ['[AudioSettings] DB 설정 로드 실패', '합주 중에는 테스트할 수 없습니다', '오디오 인터페이스 전용 드라이버']

test('오디오 설정 Provider 본체와 엔진 설정 규칙은 첫 화면 JS에 없다', () => {
  const firstLoad = firstLoadScripts().map(read).join('\n')
  const all = readdirSync(dist + 'assets').filter(f => f.endsWith('.js')).map(f => read('assets/' + f)).join('\n')
  for (const marker of LAZY_AUDIO_SETTINGS_MARKERS) {
    expect(all.includes(marker), `양성 대조: ${marker}가 어느 묶음엔가 있어야 함`).toBe(true)
    expect(firstLoad.includes(marker), `${marker}가 첫 화면 JS에 실림`).toBe(false)
  }
})

/** 엔진 오류 코드 목록과 화면 안내(native/engineErrors, #309 H1) — 데스크톱 지연 묶음에만 있어야 한다(웹 첫 묶음은 engineErrorMessage만) */
const LAZY_ENGINE_ERROR_MARKERS = ['engine-worker-unresponsive', '진단을 내보내 알려 주세요']

test('엔진 오류 코드 목록·안내는 첫 화면 JS에 없다', () => {
  const firstLoad = firstLoadScripts().map(read).join('\n')
  const all = readdirSync(dist + 'assets').filter(f => f.endsWith('.js')).map(f => read('assets/' + f)).join('\n')
  for (const marker of LAZY_ENGINE_ERROR_MARKERS) {
    expect(all.includes(marker), `양성 대조: ${marker}가 어느 묶음엔가 있어야 함`).toBe(true)
    expect(firstLoad.includes(marker), `${marker}가 첫 화면 JS에 실림`).toBe(false)
  }
})

/** 런타임 묶음 모듈의 고유 문자열(mixBridge 워클릿 이름, sessionLogic 액션, performSession 문구·신호) */
const RUNTIME_MARKERS = [
  // 관객 PA(P2-30 C1): 세션(paSession)과 규칙(paLogic) — 첫 화면에는 형식·빈 값(paView)과 리듀서 분기만 실린다
  'pa-mix-subscribe',
  'pa-unknown-channel',
  '관객 PA 변경이 전달되지 않았습니다',
  'mix-ring-processor',
  'rejectPeer',
  'addPeerFailed',
  'relay-token-request',
  '시그널링 서버 연결이 끊겨 연주를 중단했습니다',
  // 데스크톱 연주 중에만 나오는 문구(performMessages — 키 충돌, 장치 분실·드라이버 리셋 재시작 결과, #263 리뷰 M-1)
  '엔진 키 충돌이 반복',
  '쓰던 장치를 다시 열지 못해 연주를 중단',
]

const dist = fileURLToPath(new URL('./.dist/', import.meta.url))
const read = (rel: string) => readFileSync(dist + rel, 'utf8')

function firstLoadScripts(): string[] {
  const html = read('index.html')
  const entry = [...html.matchAll(/<script[^>]+src="\/([^"]+\.js)"/g)].map(m => m[1])
  const preload = [...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="\/([^"]+\.js)"/g)].map(m => m[1])
  return [...entry, ...preload]
}

test('첫 화면 JS gzip 크기가 예산 안이다', () => {
  const scripts = firstLoadScripts()
  expect(scripts.length).toBeGreaterThan(0)
  const gzipKb = scripts.reduce((sum, f) => sum + gzipSync(readFileSync(dist + f)).length, 0) / 1000
  test.info().annotations.push({ type: 'first-load-js-gzip-kb', description: gzipKb.toFixed(2) })
  expect(gzipKb, `첫 화면 JS gzip ${gzipKb.toFixed(2)} kB`).toBeLessThanOrEqual(FIRST_LOAD_JS_GZIP_KB)
})

test('첫 화면 JS는 묶음 몇 개로 모여 있다 (작은 공용 묶음이 다시 흩어지면 그만큼 는다)', () => {
  // vite/preloadDeps.ts의 FIRST_LOAD_CHUNKS: 엔트리 + 라이브러리(vendor) + 번들러 런타임. 흩어져 있을 때는 33개였다(같은 코드가 gzip 14 kB 더 컸다)
  const scripts = firstLoadScripts()
  expect(scripts.some((f) => /^assets\/vendor-/.test(f)), 'vendor 묶음').toBe(true)
  expect(scripts.length, scripts.join(', ')).toBeLessThanOrEqual(5)
})

test('지연 조각의 미리 받을 목록에 첫 화면 묶음이 다시 적히지 않는다', () => {
  // vite/preloadDeps.ts의 slimPreloadDeps: 첫 화면이 이미 받은 묶음은 목록(__vite__mapDeps)에서 뺀다. index.html의 modulepreload는 그대로다
  const scripts = firstLoadScripts()
  expect(read('index.html')).toMatch(/rel="modulepreload"[^>]+href="\/assets\/vendor-/)
  const names = scripts.map((f) => f.replace(/^assets\//, ''))
  for (const file of readdirSync(dist + 'assets').filter((f) => f.endsWith('.js'))) {
    const list = read('assets/' + file).match(/__vite__mapDeps=\([^\]]*\]/)?.[0] ?? ''
    for (const name of names) expect(list.includes(name), `${file}의 목록에 ${name}`).toBe(false)
  }
  // 양성 대조: 목록 자체는 있다(지연 조각만의 안쪽 묶음·CSS)
  expect(read(scripts[0])).toContain('__vite__mapDeps')
})

/** 클라이언트가 쓰지 않아 뺀 supabase-js 부분(vite/supabaseSlim.ts)의 고유 문자열 — 다시 실리면(별칭 빠짐 등) 실패 */
const SUPABASE_EXCLUDED_MARKERS = ['object/upload/sign', 'object/list', 'iceberg', 'Failed to send a request to the Edge Function',
  // auth-js 안쪽 모듈(supabaseSlimModules): 패스키 MFA, 지갑 로그인
  'Browser does not support WebAuthn', 'wants you to sign in with your Ethereum account',
  // 관리자 API(로그아웃이 쓰는 signOut만 남김)와 Realtime presence(UI A+ 3단계)
  'admin/generate_link', 'presence_diff']

test('supabase-js의 storage·functions·패스키·지갑 로그인·관리자 API·presence는 어느 JS 묶음에도 없다', () => {
  const all = readdirSync(dist + 'assets').filter(f => f.endsWith('.js')).map(f => read('assets/' + f)).join('\n')
  expect(all.includes('auth/v1'), '양성 대조: supabase auth가 번들에 있어야 함').toBe(true)
  for (const marker of SUPABASE_EXCLUDED_MARKERS) expect(all.includes(marker), `${marker}가 번들에 실림`).toBe(false)
})

test('tslib은 첫 화면 JS에 쓰는 도우미만 실린다 (postgrest-js의 require가 전체를 끌어오지 않는다)', () => {
  const firstLoad = firstLoadScripts().map(read).join('\n')
  expect(firstLoad.includes('PostgrestError'), '양성 대조: postgrest가 첫 화면 JS에 있어야 함').toBe(true)
  for (const helper of ['__esDecorate', '__makeTemplateObject', '__disposeResources']) expect(firstLoad.includes(helper), `tslib ${helper}가 첫 화면 JS에 실림`).toBe(false)
})

test('데스크톱 앱 합주실 화면과 연주자 전용 UI는 첫 화면 JS에 없고 지연 묶음에만 있다', () => {
  const firstLoad = firstLoadScripts().map(read).join('\n')
  const assets = readdirSync(dist + 'assets')
  for (const [chunk, marker] of PERFORMER_UI_MARKERS) {
    const files = assets.filter(f => chunk.test(f))
    expect(files, `${chunk} 묶음`).toHaveLength(1)
    expect(read('assets/' + files[0]).includes(marker), `양성 대조: ${marker}가 ${files[0]}에 있어야 함`).toBe(true)
    expect(firstLoad.includes(marker), `${marker}가 첫 화면 JS에 실림`).toBe(false)
  }
})

/**
 * 지연 라우트 화면(routes.tsx의 lazyScreen)의 고유 문자열 — 첫 화면 JS에 없고 제 묶음에만 있어야 한다(P3-20b).
 * 첫 화면 코드가 그 기능의 공개 API(index.ts)를 정적으로 import하면 Vite 8(Rolldown)은 화면 전체를 첫 묶음에 싣는다
 * (Rollup은 쓰이는 모듈만 남겼다 — 내비게이션의 profilePhotoOf가 그 경우였다).
 */
const LAZY_SCREEN_MARKERS: [chunk: RegExp, marker: string][] = [
  [/^profile-.*\.js$/, '프로필 설정'],
  [/^community-.*\.js$/, '새 게시물 작성'],
  [/^demo-recording-.*\.js$/, '개인 레코딩 스튜디오'],
]

test('지연 라우트 화면은 첫 화면 JS에 없고 제 묶음에만 있다', () => {
  const firstLoad = firstLoadScripts().map(read).join('\n')
  const assets = readdirSync(dist + 'assets')
  for (const [chunk, marker] of LAZY_SCREEN_MARKERS) {
    const files = assets.filter(f => chunk.test(f))
    expect(files, `${chunk} 묶음`).toHaveLength(1)
    expect(read('assets/' + files[0]).includes(marker), `양성 대조: ${marker}가 ${files[0]}에 있어야 함`).toBe(true)
    expect(firstLoad.includes(marker), `${marker}가 첫 화면 JS에 실림`).toBe(false)
  }
})

/** 로그인하려고 할 때만 받는 로그인 화면의 고유 문자열(칸·검사 문구) — 미리보기 묶음과 나눠 실려 묶음 이름은 보지 않는다 */
const LAZY_AUTH_MARKERS = ['음악가들을 위한 온라인 합주 플랫폼', '멋진기타리스트', '비밀번호가 일치하지 않습니다']

/** 로그인해서 누를 때만 쓰는 합주실 조각(방 만들기 화면, 내 합주실·방 설정 대화상자, 방 입력 폼)의 고유 문자열 — 미리보기 묶음과 나눠 실려 묶음 이름은 보지 않는다 */
const LAZY_ROOMS_MARKERS = ['친구들과 함께 음악을 만들어보세요', '아직 만든 합주실이 없습니다', '방 설정 저장에 실패했습니다', '태그 직접 쓰기']

test('로그인 화면, 방 만들기·내 합주실·방 입력 폼은 첫 화면 JS에 없다', () => {
  const firstLoad = firstLoadScripts().map(read).join('\n')
  const lazy = readdirSync(dist + 'assets').filter(f => f.endsWith('.js')).map(f => read('assets/' + f)).join('\n')
  for (const marker of [...LAZY_AUTH_MARKERS, ...LAZY_ROOMS_MARKERS]) {
    expect(lazy.includes(marker), `양성 대조: ${marker}가 번들에 있어야 함`).toBe(true)
    expect(firstLoad.includes(marker), `${marker}가 첫 화면 JS에 실림`).toBe(false)
  }
})

/**
 * 첫 화면에 실릴 까닭이 없던 조각(P2-34 #293 예산): 결제 화면·결제 확인 폴링의 API(paymentApi — 앱 전역은 subscriptionApi만 쓴다),
 * 로그인 만료·계정 전환으로 합주실에서 나온 이유 안내(SessionEndedNotice — 뜰 때 받는다). 묶음 이름은 보지 않는다
 */
const LAZY_RARE_MARKERS = ['/api/payment/orders', '/api/payment/scheduled/cancel', '다른 계정으로 로그인되어 합주실에서 나왔습니다']

test('결제 화면 API와 합주실에서 나온 이유 안내는 첫 화면 JS에 없다', () => {
  const firstLoad = firstLoadScripts().map(read).join('\n')
  const lazy = readdirSync(dist + 'assets').filter(f => f.endsWith('.js')).map(f => read('assets/' + f)).join('\n')
  expect(firstLoad.includes('/api/payment/subscription'), '양성 대조: 내 구독 조회(subscriptionApi)는 첫 화면 JS에 있어야 함').toBe(true)
  for (const marker of LAZY_RARE_MARKERS) {
    expect(lazy.includes(marker), `양성 대조: ${marker}가 번들에 있어야 함`).toBe(true)
    expect(firstLoad.includes(marker), `${marker}가 첫 화면 JS에 실림`).toBe(false)
  }
})

/**
 * 브라우저 지원 하한(vite/browserTargets.ts, P3-20b 리뷰 M-1): 미디어 쿼리 범위 문법 `(width<=768px)`은 Safari/iOS 16.4·Chrome 104
 * 미만에서 블록 전체가 무시된다. CSS 변환 대상(cssTarget)이 빠지거나 올라가면 Lightning CSS가 `max-width`를 범위 문법으로 바꾼다.
 */
test('빌드된 CSS의 미디어 쿼리에 범위 문법이 없다', () => {
  const css = readdirSync(dist + 'assets').filter(f => f.endsWith('.css')).map(f => read('assets/' + f)).join('\n')
  const preludes = [...css.matchAll(/@media([^{]*)\{/g)].map(m => m[1])
  expect(preludes.some(p => p.includes('max-width')), '양성 대조: max-width 미디어 쿼리가 있어야 함').toBe(true)
  const ranged = preludes.filter(p => /[<>]/.test(p))
  expect(ranged, `범위 문법 미디어 쿼리 ${ranged.length}개`).toEqual([])
})

/**
 * 첫 화면 JS 어디에도 없어야 하는 데스크톱 전용 모듈의 고유 문자열(어느 지연 묶음에 실리는지는 묶음 나누기에 맡긴다):
 * 루프백 보정값 저장소(loopbackOffsetStore — 저장 키 접두사·표시 문구), #263 리뷰 M-1.
 * 앱 업데이트 본체(native/updater·@tauri-apps/plugin-updater — 배너는 UpdateNoticeGate가 데스크톱에서만 지연 로드)와
 * 진단 내보내기 버튼(features/settings 공개 API가 데스크톱에서만 지연 로드), perf/lazy-updater.
 * 내 클릭 볼륨·소리 저장값(native/metronomePrefs — RoomProvider가 데스크톱에서만 동적 import), PR #296 리뷰 M-1
 * 음원 함께 재생(P2-38 C1): 엔진 커맨드·내 음량 저장·오류 문구(nativeRuntime 안)와 서버 호출(features/room/backingApi)
 */
const DESKTOP_ONLY_MARKERS = [
  'band.loopbackOffset.',
  'band.metronomeGain.',
  'band.metronomeSound.',
  'band.backingGain.',
  'engine_backing_begin',
  '/backing-track/',
  '다른 곡을 올리는 중입니다',
  '출력 지연 보정: 없음',
  'plugin:updater|check',
  '업데이트 다운로드 실패',
  '진단 내보내기',
]

test('데스크톱 전용 보조 모듈은 첫 화면 JS에 없다', () => {
  const firstLoad = firstLoadScripts().map(read).join('\n')
  const all = readdirSync(dist + 'assets').filter(f => f.endsWith('.js')).map(f => read('assets/' + f)).join('\n')
  for (const marker of DESKTOP_ONLY_MARKERS) {
    expect(all.includes(marker), `양성 대조: ${marker}가 어느 묶음엔가 있어야 함`).toBe(true)
    expect(firstLoad.includes(marker), `${marker}가 첫 화면 JS에 실림`).toBe(false)
  }
})

test('데스크톱 전용 엔진 런타임은 첫 화면 JS에 없고 nativeRuntime 묶음에만 있다', () => {
  const firstLoad = firstLoadScripts().map(read).join('\n')
  const runtimeChunks = readdirSync(dist + 'assets').filter(f => /^nativeRuntime-.*\.js$/.test(f))
  expect(runtimeChunks).toHaveLength(1)
  const runtime = read('assets/' + runtimeChunks[0])
  for (const marker of RUNTIME_MARKERS) {
    expect(runtime.includes(marker), `양성 대조: ${marker}가 런타임 묶음에 있어야 함`).toBe(true)
    expect(firstLoad.includes(marker), `${marker}가 첫 화면 JS에 실림`).toBe(false)
  }
})

/** 자체 호스팅 글꼴(UI 개편 1단계, vite/uiFonts.ts): 선언은 지연 CSS 묶음에만, 조각은 woff2 파일로만 */
test('글꼴 선언은 첫 화면 CSS에 없고, 산출물은 woff2 조각뿐이다', () => {
  const firstCss = [...read('index.html').matchAll(/<link[^>]+href="\/([^"]+\.css)"/g)].map(m => read(m[1])).join('\n')
  expect(firstCss.includes('--ui-bg'), '양성 대조: 토큰이 첫 화면 CSS에 있어야 함').toBe(true)
  expect(firstCss.includes('@font-face')).toBe(false)
  const assets = readdirSync(dist + 'assets')
  const faces = assets.filter(f => /^uiFontFaces-.*\.css$/.test(f))
  expect(faces).toHaveLength(1)
  const css = read('assets/' + faces[0])
  expect(css.includes('data:'), '작은 조각이 base64로 실림').toBe(false)
  // 한글 글꼴(Gothic A1)의 굵기는 tokens.css의 --ui-weight-regular·bold 둘뿐이다(굵기마다 한글 조각을 따로 받으므로 늘리면 화면마다 받는 양이 는다).
  // 숫자 글꼴(Barlow Semi Condensed 500·600)과 표시창 숫자(Doto 900)는 라틴 한 조각씩이다
  const weights = (family: string) => new Set(assets.filter(f => f.startsWith(family) && f.endsWith('.woff2')).map(f => f.match(/-(\d{3})-normal/)?.[1]))
  expect([...new Set([...css.matchAll(/font-weight:\s*(\d+)/g)].map(m => m[1]))].sort()).toEqual(['400', '500', '600', '900'])
  const woff2 = assets.filter(f => f.endsWith('.woff2'))
  expect(woff2.length).toBeGreaterThan(150)
  expect(weights('gothic-a1-')).toEqual(new Set(['400', '600']))
  expect(weights('barlow-semi-condensed-')).toEqual(new Set(['500', '600']))
  expect(weights('doto-')).toEqual(new Set(['900']))
  expect(woff2.filter(f => !/^(gothic-a1|barlow-semi-condensed|doto)-/.test(f))).toEqual([])
  expect(assets.filter(f => f.endsWith('.woff'))).toEqual([])
})
