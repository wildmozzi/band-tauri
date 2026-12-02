/**
 * 안전장치: 테스트 대상 빌드가 가짜 엔드포인트로 구워졌는지 확인한다.
 * 개발자 .env(운영 Supabase 등)가 섞여 들어가면 여기서 바로 실패한다(네트워크 guard와 이중 방어).
 */
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { E2E_VITE_ENV } from './env'
import { expect, test } from './test'

function bundle(ext: '.js' | '.css'): string {
  const assets = fileURLToPath(new URL('./.dist/assets/', import.meta.url))
  return readdirSync(assets)
    .filter(f => f.endsWith(ext))
    .map(f => readFileSync(assets + f, 'utf8'))
    .join('\n')
}
const bundleJs = () => bundle('.js')

test('E2E 빌드에는 가짜 env 값만 들어 있다', () => {
  const js = bundleJs()

  // 양성 대조: 앱이 읽는 VITE_* 값이 전부 가짜 값으로 들어갔다(빠지면 하드코딩 fallback으로 샐 수 있다)
  // 예외: VITE_DEMUCS_API_URL은 VITE_USE_BACKEND_DEMUCS=true면 쓰는 경로가 상수 접힘으로 사라진다(죽은 코드 — 유출 아님)
  const foldedAway = new Set(['VITE_DEMUCS_API_URL'])
  for (const [key, value] of Object.entries(E2E_VITE_ENV)) {
    if (foldedAway.has(key)) continue
    expect(js.includes(value), `${key}=${value}가 번들에 없음`).toBe(true)
  }

  // 음성 대조: 운영 흔적
  const forbidden: [string, RegExp][] = [
    ['Supabase 호스트', /https?:\/\/[a-z0-9-]+\.supabase\.(co|in)/],
    ['fly.io 서버', /[a-z0-9-]+\.fly\.dev/],
    ['Vercel 도메인', /[a-z0-9-]+\.vercel\.app/],
    // Supabase anon/service 키는 JWT(eyJhbGciOi…)다. 가짜 env에는 JWT가 없다
    ['JWT 형태 키', /eyJhbGciOi[A-Za-z0-9_-]{10,}/],
    ['토스 실키', /\b(live|test)_(ck|sk|gck|gsk)_(?!e2e_placeholder)[A-Za-z0-9]+/],
  ]
  for (const [name, re] of forbidden) {
    expect(js.match(re)?.[0] ?? null, `번들에 ${name}`).toBeNull()
  }
})

test('운영 빌드에는 개발 서버 설정(개발 실행 전용)이 빠져 있다', () => {
  const js = bundleJs()
  // 양성 대조: 같은 화면(🎛️ 오디오 설정)의 한글 문구는 번들에 그대로 남는다(문자열 이스케이프로 빠진 척하는 것 방지)
  expect(js.includes('오디오 설정')).toBe(true)
  // import.meta.env.DEV로 감싼 /settings/audio·🎛️ 모달의 개발 서버 칸(P1-12b·P1-12d)
  expect(js.includes('개발 실행 전용')).toBe(false)
  expect(js.includes('개발 서버 주소')).toBe(false)
})

test('운영 설정으로 빌드하면 미리보기 화면(부품·합주실)이 없다', () => {
  test.setTimeout(120_000)
  const out = test.info().outputPath('prod-build')
  const client = fileURLToPath(new URL('..', import.meta.url))
  // 셸의 VITE_* 값(e2e 설정이 넣은 것 포함)을 빼고, client/.env*도 읽지 않게 envDir를 빈 폴더로 돌려 앱 설정(vite.config.ts)으로 빌드한다
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production' }
  for (const key of Object.keys(env)) if (key.startsWith('VITE_')) delete env[key]
  const inline = { envDir: fileURLToPath(new URL('./no-env', import.meta.url)), logLevel: 'error', build: { outDir: out, emptyOutDir: true } }
  const script = `import { build } from 'vite'; await build(${JSON.stringify(inline)})`
  try {
    execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: client, env })

    const files = readdirSync(out + '/assets')
    const text = files.filter(f => /\.(js|css)$/.test(f)).map(f => readFileSync(`${out}/assets/${f}`, 'utf8')).join('\n')
    expect(text.includes('온라인 합주실'), '양성 대조: 앱 문구가 있어야 함').toBe(true)
    expect(text.includes('--ui-bg'), '양성 대조: 새 토큰은 있어야 함').toBe(true)
    // 가짜 상태로 그리는 미리보기(합주실 — features/room의 RoomPreview, 앱 틀·홈·합주실 목록 — app/dev/ShellPreview)도 개발 서버·e2e 빌드에만 있다
    const PREVIEW_MARKERS = ['UI 부품 미리보기', '/dev/ui', 'ui-preview', '합주실 미리보기', '/dev/room', 'room-preview', 'preview-room', '앱 틀 미리보기', '/dev/shell', 'shell-preview', '금요일 밤 블루스 잼', '블루스도윤', '미리보기에는 엔진이 없습니다']
    const e2eJs = bundleJs()
    for (const marker of PREVIEW_MARKERS) {
      expect(e2eJs.includes(marker), `양성 대조: e2e 빌드에는 ${marker}가 있어야 함`).toBe(true)
      expect(text.includes(marker), marker).toBe(false)
    }
    expect(files.filter(f => /^(UiPreview|RoomPreview|ShellPreview|RoomsPreview|AuthPreview|ProfilePreview|SettingsPreview)/.test(f))).toEqual([])
    // 새 부품을 쓰는 운영 화면(데스크톱 앱 합주실)이 있으므로 부품 CSS와 글꼴은 운영 빌드에도 실린다
    expect(files.filter(f => /^DesktopRoom-.*\.js$/.test(f))).toHaveLength(1)
    expect(files.some(f => f.endsWith('.woff2'))).toBe(true)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})
