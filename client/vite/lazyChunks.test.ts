import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { Plugin } from 'vite'
import { describe, expect, it, vi } from 'vitest'
import { LEAVE_GRACE_MS, patchPreloadHelper, recoverableLazyChunks } from './lazyChunks'

// 설치된 vite의 도우미 원본 — vite를 올려 모양이 바뀌면 여기서 먼저 걸린다(빌드도 실패한다)
const vite = readFileSync(path.join(path.dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'dist/node/chunks/node.js'), 'utf8')
const helper = vite.slice(vite.indexOf('function preloadOnce('), vite.indexOf('function getPreloadCode('))
/** vite가 만드는 도우미 모듈의 모양(getPreloadCode): 상태(scriptRel·assetsURL·seen) 뒤에 함수들. 패치가 상태 옆에도 붙는다 */
const generated = `const scriptRel = 'modulepreload'; const assetsURL = (d) => 'https://band.test/' + d; const seen = {};
const isCssPreloadUrl = (u) => u.pathname.endsWith('.css');
${helper}`

const UA = {
  webview2: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  chrome: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  chromium: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chromium/131.0.0.0 Safari/537.36',
  headless: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
  safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  // iOS의 Chrome도 WebKit이다
  iosChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1',
  firefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
}
const CHROMIUM = [UA.webview2, UA.chrome, UA.chromium, UA.headless]
const OTHERS = [UA.safari, UA.iosChrome, UA.firefox]

/** fetch(HEAD)의 응답 — 본문은 읽지 않는다(P2-39 ①) */
const response = (status: number, contentType: string) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (h: string) => (h.toLowerCase() === 'content-type' ? contentType : null) },
  arrayBuffer: async () => {
    throw new Error('HEAD 응답의 본문을 읽었다')
  },
})

/**
 * 고친 도우미를 그대로 돌린다(브라우저 대신 가짜 document·fetch). preload(baseModule, deps)는 빌드가 동적 import마다 부르는 것.
 * link는 load/error를 테스트가 낸다
 */
function runHelper(userAgent: string, fetchOk: (url: string) => boolean) {
  const links: { rel: string; href: string; fire: (type: 'load' | 'error') => void; removed: boolean }[] = []
  const head: unknown[] = []
  const document = {
    querySelector: () => null,
    getElementsByTagName: () => [],
    head: { appendChild: (el: unknown) => head.push(el) },
    createElement: () => {
      const listeners: Record<string, ((e: { type: string }) => void)[]> = {}
      const link = {
        rel: '',
        href: '',
        as: '',
        removed: false,
        addEventListener: (t: string, f: (e: { type: string }) => void) => void (listeners[t] ??= []).push(f),
        removeEventListener: () => {},
        remove: () => void (link.removed = true),
        fire: (type: 'load' | 'error') => listeners[type]?.forEach((f) => f({ type })),
      }
      links.push(link)
      return link
    },
  }
  const fetch = vi.fn(async (url: string) => (fetchOk(url) ? response(200, 'text/javascript; charset=utf-8') : Promise.reject(new TypeError('Load failed'))))
  const events = new EventTarget()
  const window = {
    dispatchEvent: () => true,
    addEventListener: (t: string, f: () => void) => events.addEventListener(t, f),
    removeEventListener: (t: string, f: () => void) => events.removeEventListener(t, f),
  }
  const preload = new Function(
    'document', 'window', 'navigator', 'fetch', '__meta',
    `const __VITE_IS_MODERN__ = true;
     ${patchPreloadHelper(generated).split('import.meta').join('__meta')}
     return preload;`,
  )(document, window, { userAgent }, fetch, { url: 'https://band.test/assets/index.js' }) as (base: () => Promise<unknown>, deps: string[]) => Promise<unknown>
  /** 페이지 수명 이벤트(beforeunload — 떠나기 시작, pageshow — bfcache에서 돌아옴) */
  const fire = (type: 'beforeunload' | 'pageshow') => events.dispatchEvent(new Event(type))
  return { preload, links, fetch, fire }
}

describe('patchPreloadHelper', () => {
  const deps = ['assets/RoomInfoModal-a.js', 'assets/kit-b.js', 'assets/kit-c.css']

  it('Chromium 계열은 JS를 원래대로 modulepreload로 받는다(fetch 없음)', async () => {
    for (const ua of CHROMIUM) {
      const { preload, links, fetch } = runHelper(ua, () => true)
      const base = vi.fn(async () => 'module')
      const done = preload(base, deps)
      await Promise.resolve()
      expect(links.map((l) => l.rel)).toEqual(['modulepreload', 'modulepreload', 'stylesheet'])
      links[2].fire('load')
      await expect(done).resolves.toBe('module')
      expect(fetch).not.toHaveBeenCalled()
    }
  })

  it('그 밖은 JS를 fetch로 받아 보고, 하나라도 못 받으면 import()를 부르지 않는다 — 다음 시도가 다시 받아 연다', async () => {
    for (const ua of OTHERS) {
      let kitOk = false
      const { preload, links, fetch } = runHelper(ua, (url) => !url.includes('kit-') || kitOk)
      const base = vi.fn(async () => 'module')
      const first = preload(base, deps)
      await Promise.resolve()
      expect(links.map((l) => l.rel)).toEqual(['stylesheet'])
      links[0].fire('load')
      await expect(first).rejects.toThrow('Load failed')
      // 모듈 지도에 실패가 남지 않게: import()는 불리지 않았다
      expect(base).not.toHaveBeenCalled()
      kitOk = true
      const second = preload(base, deps)
      await expect(second).resolves.toBe('module')
      expect(base).toHaveBeenCalledTimes(1)
      // 못 받은 kit만 다시 받는다(받은 것은 기억)
      expect(fetch.mock.calls.map(([u]) => u)).toEqual(['https://band.test/assets/RoomInfoModal-a.js', 'https://band.test/assets/kit-b.js', 'https://band.test/assets/kit-b.js'])
      // 본문은 받지 않는다(HEAD) — WebKit이 GET으로 받은 것을 모듈 받기에 다시 쓰지 않아 두 번 받았다(P2-39 ①)
      for (const call of fetch.mock.calls) expect((call as unknown[])[1]).toMatchObject({ method: 'HEAD', credentials: 'same-origin' })
    }
  })

  // 이동(새로고침)을 시작한 문서가 새로 보낸 fetch를 WebKit은 "due to access control checks" 스크립트 오류로 남긴다 — 떠나는 동안은 보내지 않는다
  it('떠나기 시작한 뒤에는 HEAD를 미뤘다가, 머물면(LEAVE_GRACE_MS) 보낸다', async () => {
    vi.useFakeTimers()
    try {
      const { preload, fetch, fire } = runHelper(UA.safari, () => true)
      const base = vi.fn(async () => 'module')
      fire('beforeunload')
      const pending = preload(base, ['assets/A-a.js'])
      await vi.advanceTimersByTimeAsync(LEAVE_GRACE_MS - 1)
      expect(fetch).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await expect(pending).resolves.toBe('module')
      expect(fetch).toHaveBeenCalledTimes(1)
      // 다시 머무는 중: 바로 보낸다
      await expect(preload(base, ['assets/B-b.js'])).resolves.toBe('module')
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('bfcache에서 돌아오면(pageshow) 미뤄 둔 HEAD를 바로 보낸다. Chromium은 미루지 않는다', async () => {
    vi.useFakeTimers()
    try {
      const safari = runHelper(UA.safari, () => true)
      safari.fire('beforeunload')
      const pending = safari.preload(async () => 'module', ['assets/A-a.js'])
      await vi.advanceTimersByTimeAsync(0)
      expect(safari.fetch).not.toHaveBeenCalled()
      safari.fire('pageshow')
      await expect(pending).resolves.toBe('module')
      expect(safari.fetch).toHaveBeenCalledTimes(1)

      const chrome = runHelper(UA.chrome, () => true)
      chrome.fire('beforeunload')
      const done = chrome.preload(async () => 'module', ['assets/A-a.js'])
      await vi.advanceTimersByTimeAsync(0)
      expect(chrome.links).toHaveLength(1)
      await expect(done).resolves.toBe('module')
    } finally {
      vi.useRealTimers()
    }
  })

  it('HEAD를 받지 않는 서버(405·501)면 물어보지 못한 채 import()한다', async () => {
    for (const status of [405, 501]) {
      const { preload, fetch } = runHelper(UA.safari, () => true)
      fetch.mockImplementation(async () => response(status, 'text/plain'))
      const base = vi.fn(async () => 'module')
      await expect(preload(base, ['assets/Here-a.js'])).resolves.toBe('module')
      expect(base).toHaveBeenCalledTimes(1)
    }
  })

  it('서버가 오류로 답해도(배포로 없어진 묶음 404) import() 전에 실패한다', async () => {
    const { preload } = runHelper(UA.safari, () => true)
    const failing = runHelper(UA.safari, () => true)
    failing.fetch.mockImplementation(async () => response(404, 'text/plain'))
    const base = vi.fn(async () => 'module')
    await expect(failing.preload(base, ['assets/Gone-a.js'])).rejects.toThrow('(404 text/plain)')
    expect(base).not.toHaveBeenCalled()
    await expect(preload(base, ['assets/Here-a.js'])).resolves.toBe('module')
  })

  // #278 재리뷰 N-4: 없는 묶음 주소에 index.html(200 text/html)을 주는 서버·프록시가 있다 — 그 응답은 받은 것으로 치지 않는다
  it('200이라도 JS가 아닌 응답(text/html)은 import() 전에 실패하고, 다음 시도가 다시 받는다', async () => {
    let html = true
    const { preload, fetch } = runHelper(UA.safari, () => true)
    fetch.mockImplementation(async () => (html ? response(200, 'text/html; charset=utf-8') : response(200, 'application/javascript')))
    const base = vi.fn(async () => 'module')
    await expect(preload(base, ['assets/Gone-a.js'])).rejects.toThrow('text/html')
    expect(base).not.toHaveBeenCalled()
    html = false
    await expect(preload(base, ['assets/Gone-a.js'])).resolves.toBe('module')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('못 받은 CSS의 주소와 <link>를 지워 다음 시도가 다시 받는다', async () => {
    const { preload, links } = runHelper(UA.chrome, () => true)
    const base = vi.fn(async () => 'module')
    const first = preload(base, ['assets/kit-c.css'])
    await Promise.resolve()
    links[0].fire('error')
    await expect(first).rejects.toThrow('Unable to preload CSS')
    expect(links[0].removed).toBe(true)
    expect(base).not.toHaveBeenCalled()
    const second = preload(base, ['assets/kit-c.css'])
    await Promise.resolve()
    expect(links).toHaveLength(2)
    links[1].fire('load')
    await expect(second).resolves.toBe('module')
  })

  it('모양이 다르면 조용히 넘어가지 않는다', () => {
    expect(() => patchPreloadHelper(generated.replace('document.createElement("link")', 'makeLink()'))).toThrow('preload-helper가 바뀌었습니다')
    expect(() => patchPreloadHelper(generated.replace('throw err;', 'throw(err);'))).toThrow('preload-helper가 바뀌었습니다')
    expect(() => patchPreloadHelper(generated.replace('e.type === "error"', 'e.type !== "load"'))).toThrow('preload-helper가 바뀌었습니다')
    expect(() => patchPreloadHelper(generated.replace('const seen = {};', 'const seen = Object.create(null);'))).toThrow('preload-helper가 바뀌었습니다')
  })
})

describe('recoverableLazyChunks', () => {
  type Hooks = {
    buildStart: () => void
    transform: (this: { error: (m: string) => never }, code: string, id: string) => unknown
    buildEnd: (this: { error: (m: string) => never }, error?: Error) => void
  }
  const ctx = { error: (m: string): never => { throw new Error(m) } }
  const plugin = () => recoverableLazyChunks() as Plugin & Hooks

  it('도우미를 한 번도 고치지 않은 빌드는 실패한다', () => {
    const p = plugin()
    p.buildStart()
    p.transform.call(ctx, 'export const a = 1', '/src/a.ts')
    expect(() => p.buildEnd.call(ctx)).toThrow('고치지 못했습니다')
    // 다른 이유로 실패한 빌드에는 덧붙이지 않는다
    expect(() => p.buildEnd.call(ctx, new Error('x'))).not.toThrow()
  })

  it('도우미의 id가 바뀌면 실패한다', () => {
    const p = plugin()
    p.buildStart()
    expect(() => p.transform.call(ctx, helper, '\0vite/preload-helper-v2.js')).toThrow('id가 바뀌었습니다')
  })

  it('도우미를 고친 빌드는 통과한다', () => {
    const p = plugin()
    p.buildStart()
    expect(p.transform.call(ctx, generated, '\0vite/preload-helper.js')).toMatchObject({ code: patchPreloadHelper(generated) })
    expect(() => p.buildEnd.call(ctx)).not.toThrow()
  })
})
