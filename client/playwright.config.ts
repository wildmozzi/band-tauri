import { defineConfig, devices } from '@playwright/test'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { E2E_PORT_ENV } from './e2e/port'
import { E2E_BASE_URL, E2E_PORT } from './e2e/server'

// 빌드는 playwright 밖에서 먼저 한다(npm run e2e = e2e:build → playwright test). 포트를 고른 뒤 빌드하면
// 빌드 시간 내내 고른 포트가 비어 있어 같은 PC의 다른 프로세스(CI runner·다른 워크트리)가 가져갈 수 있다 (P3-10f 리뷰 L1)
if (!existsSync(fileURLToPath(new URL('./e2e/.dist/index.html', import.meta.url)))) {
  throw new Error("e2e 빌드가 없습니다 — 'npm run e2e'(빌드 포함) 또는 'npm run e2e:build' 후 playwright를 실행하세요")
}

/**
 * 웹(비 Tauri) E2E. 앱을 가짜 엔드포인트로 빌드해(e2e/vite.config.ts) vite preview로 띄우고,
 * Supabase·서버 API·시그널링·결제 SDK는 전부 브라우저 안에서 가로챈다(e2e/mocks). 운영 DB에 닿지 않는다.
 * 파일 이름은 *.e2e.ts — vitest(*.test.ts / *.spec.ts)가 집어 가지 않게.
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  outputDir: './e2e/.results',
  // 시각 회귀 기준 이미지(visual.e2e.ts). 폰트 렌더링이 OS마다 달라 플랫폼별 파일(CI=linux, 로컬=win32)
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFilePath}/{arg}-{platform}{ext}',
  timeout: 30_000,
  expect: { timeout: 7_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI
    ? // CI는 두 조각으로 나눠 돈다(ci.yml e2e-shard) — 조각마다 보고서 조각(blob)을 남기고 `e2e` 잡이 HTML 하나로 합친다
      [['list'], ['blob', { outputDir: './e2e/.blob' }], ['github']]
    : [['list'], ['html', { outputFolder: './e2e/.report', open: 'never' }]],
  use: {
    baseURL: E2E_BASE_URL,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
    // 테마는 시스템 설정을 따른다(shared/lib/theme) — 실행 기계·Playwright 기본값에 기대지 않게 다크로 못 박는다.
    // 라이트·시스템 변경을 보는 시험은 그 안에서 emulateMedia로 바꾼다(e2e/theme), 미리보기는 주소의 ?theme=이 정한다
    colorScheme: 'dark',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    /*
     * 사파리 엔진(P3-24): 관람자는 iPhone(=WebKit)일 가능성이 높다. 관람 경로 스펙만 돌린다 — 익명 입장·관람 화면·
     * 가짜 방송 신호(WebRTC) 수신·재연결·좁은 화면. 나머지(데스크톱 앱 mock·결제·시각 회귀 기준 이미지)는 chromium만.
     * 노래방(데모)은 화면이 뜨는지·소리 엔진을 필요할 때만 받는지·재생이 되는지만 본다(karaoke-audio, P2-41 ①).
     * ui-modal은 키보드로 열어 포커스 복귀를 본다(Safari는 클릭으로 버튼에 포커스를 주지 않음).
     * 실제 iOS Safari의 자동재생·오디오 잠금 해제는 여기서 보지 못한다 — docs/HUMAN-CHECKS.md [사람]
     */
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
      testMatch: [
        '**/web-viewer.e2e.ts',
        '**/performer-levels.e2e.ts',
        '**/mobile-layout.e2e.ts',
        '**/web-followup.e2e.ts',
        '**/rooms.e2e.ts',
        '**/room-forms.e2e.ts',
        '**/lazy-recovery.e2e.ts',
        '**/room-entry.e2e.ts',
        '**/reconnect.e2e.ts',
        '**/mini-player.e2e.ts',
        '**/community.e2e.ts',
        '**/home-auth.e2e.ts',
        '**/auth-profile.e2e.ts',
        '**/web-polish.e2e.ts',
        '**/ui-modal.e2e.ts',
        '**/ui-preview.e2e.ts',
        '**/theme.e2e.ts',
        '**/karaoke-audio.e2e.ts',
      ],
    },
    // iPhone 흉내(WebKit + isMobile·hasTouch·viewport meta 적용): 좁은 화면 검사와 노래방의 소리 엔진 받기(P2-41 ①) (#244 리뷰 L-3). 실기기 대체 아님
    { name: 'webkit-iphone', use: { ...devices['iPhone 13'] }, testMatch: ['**/mobile-layout.e2e.ts', '**/karaoke-audio.e2e.ts'] },
  ],
  webServer: {
    // 미리보기만 띄운다(빌드는 위 주석). 포트를 고른 직후 바인딩하므로 틈은 vite preview 기동 시간뿐
    command: 'npx vite preview --config e2e/vite.config.ts',
    url: E2E_BASE_URL,
    // 포트는 실행마다 빈 포트(e2e/port.ts·server.ts). e2e/vite.config.ts의 preview가 이 env로 같은 포트를 읽는다
    env: { [E2E_PORT_ENV]: String(E2E_PORT) },
    // 재사용 금지: 같은 포트의 다른 서버(다른 워크트리의 실제 env 빌드 등)에 붙으면 안 된다. 포트가 차 있으면 바로 실패한다
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
})
