/**
 * supabase-js 축소(vite/supabaseSlim.ts) 안전장치.
 * - 설치된 supabase-js가 storage-js·functions-js에서 가져오는 이름이 빈 구현에 모두 있는지(올릴 때 새 이름이 생기면 실패).
 * - 패키지 안쪽에서 바꾼 모듈(supabaseSlimModules)도 같다: 바꾸는 자리가 설치된 패키지에 있고, 가져오는 이름이 빈 구현에 모두 있는지.
 * - 별칭이 걸린 createClient가 그대로 만들어지고 auth·from·rpc·channel이 있으며, storage·functions를 쓰면 바로 오류인지.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, optimizeDeps, resolveConfig, type Plugin, type Rollup, type UserConfig } from 'vite'
import { describe, expect, it, vi } from 'vitest'
import appConfig from '../vite.config'
import * as adminStub from './supabase-stubs/auth-admin'
import * as ethereumStub from './supabase-stubs/auth-ethereum'
import * as webauthnStub from './supabase-stubs/auth-webauthn'
import * as functionsStub from './supabase-stubs/functions-js'
import * as presenceStub from './supabase-stubs/realtime-presence'
import * as storageStub from './supabase-stubs/storage-js'
import * as tslibStub from './supabase-stubs/tslib-import-default'
import { SUPABASE_SLIM_ALIAS, SUPABASE_SLIM_MODULES, supabaseSlimModules } from './supabaseSlim'

const require = createRequire(import.meta.url)
const supabaseModuleDir = join(dirname(require.resolve('@supabase/supabase-js/package.json')), 'dist', 'module')
// auth-js·postgrest-js는 exports가 package.json을 막을 수 있어 진입 파일에서 찾는다(둘 다 dist/<형식>/index.js)
const authModuleDir = join(dirname(require.resolve('@supabase/auth-js')), '..', 'module')
const postgrestCjsDir = dirname(require.resolve('@supabase/postgrest-js'))
const realtimeModuleDir = join(dirname(require.resolve('@supabase/realtime-js')), '..', 'module')

function jsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? jsFiles(join(dir, e.name)) : e.name.endsWith('.js') ? [join(dir, e.name)] : [],
  )
}

/** 파일이 from '…' · require('…') · import '…' 로 가져오는 모듈 이름 */
const importsOf = (file: string): string[] =>
  Array.from(readFileSync(file, 'utf8').matchAll(/(?:from|require\(|import)\s*['"]([^'"]+)['"]/g), (m) => m[1])

/** supabase-js 소스가 pkg에서 값으로 가져오거나 다시 내보내는 이름 */
function namesTakenFrom(pkg: string): string[] {
  const names = new Set<string>()
  const re = new RegExp(`(?:import|export)\\s*(?!type\\b)\\{([^}]*)\\}\\s*from\\s*['"]${pkg.replace('/', '\\/')}['"]`, 'g')
  for (const file of jsFiles(supabaseModuleDir)) {
    const text = readFileSync(file, 'utf8')
    expect(text, `${file}: ${pkg} 전체 가져오기(* as)는 빈 구현으로 확인할 수 없다`).not.toMatch(new RegExp(`\\*\\s*as\\s+\\w+\\s*from\\s*['"]${pkg}`))
    for (const m of Array.from(text.matchAll(re))) {
      for (const spec of m[1].split(',')) {
        const name = spec.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]
        if (name && !spec.trim().startsWith('type ')) names.add(name)
      }
    }
  }
  return Array.from(names).sort()
}

describe('패키지 안쪽 모듈 바꾸기 (supabaseSlimModules)', () => {
  it('앱 빌드 설정에 걸려 있다 (e2e 빌드 쪽은 e2e/bundle-budget이 산출물로 본다)', () => {
    const plugins = (appConfig as UserConfig).plugins!.flat() as Plugin[]
    expect(plugins.map((p) => p.name)).toContain(supabaseSlimModules().name)
  })

  it('개발 서버의 의존성 사전 묶음에도 같은 빈 구현이 들어간다 (개발과 운영의 인증 경로가 같다)', { timeout: 30_000 }, async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'band-slim-'))
    try {
      const config = await resolveConfig(
        {
          configFile: false,
          root: fileURLToPath(new URL('.', import.meta.url)), // index.html이 없는 곳 — 앱 의존성까지 훑지 않고 supabase만 묶는다
          cacheDir,
          logLevel: 'error',
          resolve: { alias: SUPABASE_SLIM_ALIAS },
          plugins: [supabaseSlimModules()],
          optimizeDeps: { include: ['@supabase/supabase-js'], noDiscovery: true },
        },
        'serve',
      )
      await optimizeDeps(config, true)
      const code = jsFiles(join(cacheDir, 'deps')).map((f) => readFileSync(f, 'utf8')).join('')
      // 묶음 전체를 실패 출력에 싣지 않게 있는지만 비교한다
      const has = (text: string) => code.includes(text)
      expect(has('signInWithPassword'), '양성 대조: supabase auth가 묶였다').toBe(true)
      expect(has('지갑 로그인은 이 앱 번들에서 뺐습니다'), '빈 구현').toBe(true)
      expect(has('Browser does not support WebAuthn'), '원래 webauthn').toBe(false)
      expect(has('wants you to sign in with your Ethereum account'), '원래 ethereum').toBe(false)
      expect(has('__esDecorate'), 'tslib 전체').toBe(false)
    } finally {
      rmSync(cacheDir, { recursive: true, force: true })
    }
  })

  it('바꾸는 자리마다 그 모듈을 실제로 가져오는 파일이 설치돼 있다 (옮겨지거나 이름이 바뀌면 조용히 다시 실린다)', () => {
    const files = [...jsFiles(authModuleDir), ...jsFiles(postgrestCjsDir), ...jsFiles(realtimeModuleDir)]
    for (const m of SUPABASE_SLIM_MODULES) {
      const importing = files.filter((f) => m.importer.test(f.replace(/\\/g, '/')) && importsOf(f).includes(m.source))
      expect(importing.length, `${m.source}를 가져오는 ${m.importer}`).toBeGreaterThan(0)
    }
  })

  it('GoTrueClient가 webauthn·web3/ethereum에서 가져오는 이름이 빈 구현에 모두 있고, 다른 파일은 두 모듈을 쓰지 않는다', () => {
    const client = readFileSync(join(authModuleDir, 'GoTrueClient.js'), 'utf8')
    for (const [source, stub] of [['./lib/webauthn', webauthnStub], ['./lib/web3/ethereum', ethereumStub]] as const) {
      const names = client.match(new RegExp(`import [{]([^}]*)[}] from '${source}'`))![1].split(',').map((n) => n.trim()).filter(Boolean)
      expect(names.length).toBeGreaterThan(0)
      for (const n of names) expect(stub, `${source} 빈 구현에 ${n} 없음`).toHaveProperty(n)
    }
    for (const file of jsFiles(authModuleDir)) {
      if (/GoTrueClient\.js$|webauthn/.test(file)) continue
      expect(importsOf(file).filter((source) => /webauthn|ethereum/.test(source)), file).toEqual([])
    }
  })

  it('auth-js가 관리자 API(this.admin)에서 쓰는 것은 signOut뿐이다 — 줄인 구현에 남긴 것과 같다', () => {
    const used = new Set(
      jsFiles(authModuleDir)
        .filter((f) => !/GoTrueAdminApi\.js$/.test(f))
        .flatMap((f) => Array.from(readFileSync(f, 'utf8').matchAll(/\.admin\.(\w+)/g), (m) => m[1])),
    )
    expect(Array.from(used)).toEqual(['signOut'])
    expect(typeof adminStub.default.prototype.signOut).toBe('function')
    // 원래 signOut이 쓰는 안쪽 이름이 그대로 있다(줄인 구현이 같은 것을 가져온다)
    const real = readFileSync(join(authModuleDir, 'GoTrueAdminApi.js'), 'utf8')
    const signOut = real.slice(real.indexOf('async signOut('), real.indexOf('async inviteUserByEmail('))
    expect(signOut).toContain('`${this.url}/logout?scope=${scope}`')
    expect(signOut).toContain('noResolveJson: true')
    expect(signOut).toContain('isAuthError(error)')
  })

  it('realtime-js가 RealtimePresence에서 쓰는 것은 만들기와 state 읽기뿐이고, 내보내는 이름이 빈 구현에 모두 있다', () => {
    const others = jsFiles(realtimeModuleDir).filter((f) => !/RealtimePresence\.js$/.test(f))
    const used = new Set(others.flatMap((f) => Array.from(readFileSync(f, 'utf8').matchAll(/\.presence\.(\w+)/g), (m) => m[1])))
    expect(Array.from(used)).toEqual(['state'])
    const real = readFileSync(join(realtimeModuleDir, 'RealtimePresence.js'), 'utf8')
    const names = Array.from(real.matchAll(/^export (?:var|const|function|class) (\w+)/gm), (m) => m[1])
    expect(names).toEqual(['REALTIME_PRESENCE_LISTEN_EVENTS'])
    for (const n of [...names, 'default']) expect(presenceStub, `RealtimePresence 빈 구현에 ${n} 없음`).toHaveProperty(n)
    // 원래 것과 같은 값(다시 내보내는 이름이라 앱이 볼 수 있다)
    for (const [key, value] of Object.entries(presenceStub.REALTIME_PRESENCE_LISTEN_EVENTS)) expect(real).toContain(`["${key}"] = "${value}"`)
  })

  it('postgrest-js가 tslib에서 쓰는 것은 __importDefault뿐이고, 빈 구현은 tslib과 똑같이 동작한다', () => {
    const used = new Set(jsFiles(postgrestCjsDir).flatMap((f) => Array.from(readFileSync(f, 'utf8').matchAll(/tslib_\d+\.(\w+)/g), (m) => m[1])))
    expect(Array.from(used)).toEqual(['__importDefault'])
    const real = (require('tslib') as { __importDefault: (mod: unknown) => unknown }).__importDefault
    for (const mod of [{ __esModule: true, default: 1 }, { a: 1 }, () => 1, null, undefined]) {
      expect(tslibStub.__importDefault(mod)).toEqual(real(mod))
    }
  })

  it('실제로 묶은 supabase-js: 조회(postgrest)와 이메일 로그인이 되고, 패스키·지갑 로그인을 쓰면 바로 오류다', { timeout: 30_000 }, async () => {
    // vitest는 auth-js·postgrest-js의 노드용 파일을 쓰므로, 앱 빌드와 같은 설정으로 묶은 결과를 불러와 본다
    const entry = require.resolve('@supabase/supabase-js/package.json').replace(/package[.]json$/, 'dist/module/index.js')
    const out = (await build({
      configFile: false,
      logLevel: 'error',
      resolve: { alias: SUPABASE_SLIM_ALIAS },
      plugins: [supabaseSlimModules()],
      build: { write: false, minify: false, lib: { entry, formats: ['es'], fileName: 'supabase' } },
    })) as Rollup.RollupOutput[]
    const code = out[0].output[0].code
    expect(code).not.toContain('Browser does not support WebAuthn')
    expect(code).not.toContain('__esDecorate')
    const { createClient } = (await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)) as typeof import('@supabase/supabase-js')
    const fetch = vi.fn<(url: unknown) => Promise<Response>>(async () => new Response(JSON.stringify([{ id: 'r1' }]), { status: 200, headers: { 'content-type': 'application/json' } }))
    const client = createClient('http://127.0.0.1:54321', 'anon-placeholder', {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: fetch as unknown as typeof globalThis.fetch },
    })
    const session = { access_token: 'a.b.c', refresh_token: 'r', token_type: 'bearer', expires_in: 3600, user: { id: 'u1' } }
    fetch.mockResolvedValueOnce(new Response(JSON.stringify(session), { status: 200, headers: { 'content-type': 'application/json' } }))
    expect((await client.auth.signInWithPassword({ email: 'e2e@example.com', password: 'placeholder' })).data.user?.id).toBe('u1')
    fetch.mockClear()
    expect((await client.from('rooms').select('id').eq('id', 'r1')).data).toEqual([{ id: 'r1' }])
    expect(String(fetch.mock.calls[0][0])).toContain('/rest/v1/rooms?select=id&id=eq.r1')
    // 관리자 API는 뺐지만 로그아웃(admin.signOut)은 그대로 서버에 알린다
    expect(code).not.toContain('/admin/generate_link')
    expect(() => (client.auth.admin.listUsers as () => unknown)()).toThrow(/관리자 API.*뺐습니다/)
    fetch.mockClear()
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }))
    expect((await client.auth.signOut()).error).toBeNull()
    expect(fetch.mock.calls.map((c) => String(c[0]))).toEqual(['http://127.0.0.1:54321/auth/v1/logout?scope=global'])
    expect((await client.auth.getSession()).data.session).toBeNull()
    // DB 변경 알림 채널은 그대로 만들어지고, presence를 쓰면 바로 오류다
    const channel = client.channel('rooms-changes').on('postgres_changes' as never, { event: '*', schema: 'public', table: 'rooms' }, () => {})
    expect(typeof channel.subscribe).toBe('function')
    expect(() => channel.presenceState()).toThrow(/presence.*뺐습니다/)
    expect(() => (channel.track as (payload: object) => unknown)({})).toThrow(/presence.*뺐습니다/)
    await client.removeChannel(channel)
    expect(() => client.auth.mfa.webauthn.enroll({ friendlyName: 'x' })).toThrow(/WebAuthn.*뺐습니다/)
    const wallet = { request: async () => ['0x0000000000000000000000000000000000000000'] }
    await expect(client.auth.signInWithWeb3({ chain: 'ethereum', wallet: wallet as never, options: { url: 'http://127.0.0.1' } })).rejects.toThrow(/지갑 로그인.*뺐습니다/)
  })
})

describe('supabase-js 축소 (storage·functions 빈 구현)', () => {
  it('supabase-js가 storage-js에서 가져오는 이름이 빈 구현에 모두 있다', () => {
    const names = namesTakenFrom('@supabase/storage-js')
    expect(names).toContain('StorageClient')
    for (const n of names) expect(storageStub, `storage-js 빈 구현에 ${n} 없음`).toHaveProperty(n)
  })

  it('supabase-js가 functions-js에서 가져오는 이름이 빈 구현에 모두 있다', () => {
    const names = namesTakenFrom('@supabase/functions-js')
    expect(names).toContain('FunctionsClient')
    for (const n of names) expect(functionsStub, `functions-js 빈 구현에 ${n} 없음`).toHaveProperty(n)
  })

  it('별칭이 걸린 createClient: auth·from·rpc·channel은 그대로, storage·functions를 쓰면 바로 오류', async () => {
    const { createClient } = await import('@supabase/supabase-js')
    const client = createClient('http://127.0.0.1:54321', 'anon-placeholder', {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    expect(typeof client.auth.getSession).toBe('function')
    expect(typeof client.auth.onAuthStateChange).toBe('function')
    expect(typeof client.from('rooms').select).toBe('function')
    expect(typeof client.rpc).toBe('function')
    const channel = client.channel('slim-test')
    expect(typeof channel.on).toBe('function')
    await client.removeChannel(channel)
    expect(() => client.storage.from('x')).toThrow(/Supabase Storage\(storage\.from\)는 이 앱 번들에서 뺐습니다/)
    expect(() => client.functions).toThrow(/Edge Functions/)
  })
})
