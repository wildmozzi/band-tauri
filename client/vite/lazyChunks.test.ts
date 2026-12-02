import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { patchPreloadHelper } from './lazyChunks'

describe('patchPreloadHelper', () => {
  // 설치된 vite의 도우미 원본 — vite를 올려 모양이 바뀌면 여기서 먼저 걸린다(빌드도 실패한다)
  const vite = readFileSync(path.join(path.dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'dist/node/chunks/node.js'), 'utf8')
  const helper = vite.slice(vite.indexOf('function preloadOnce('), vite.indexOf('function getPreloadCode('))

  it('JS의 modulepreload는 Chromium 계열에서만 만든다. CSS는 어디서나 link다', () => {
    const patched = patchPreloadHelper(helper)
    const guard = /^(.*) return; const link = document\.createElement\("link"\);$/m.exec(patched)?.[1].trim()
    expect(guard).toBeDefined()
    // 고친 조건을 그대로 돌려 본다 — 참이면 link를 만들지 않는다
    const skips = (isCss: boolean, userAgent: string) =>
      new Function('isCss', 'navigator', `${guard!.replace(/^if /, 'return ')}`)(isCss, { userAgent }) as boolean
    const UA = {
      webview2: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      chrome: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      chromium: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chromium/131.0.0.0 Safari/537.36',
      safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      // iOS의 Chrome도 WebKit이다
      iosChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1',
      firefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
    }
    for (const ua of [UA.webview2, UA.chrome, UA.chromium]) expect(skips(false, ua)).toBe(false)
    for (const ua of [UA.safari, UA.iosChrome, UA.firefox]) expect(skips(false, ua)).toBe(true)
    for (const ua of Object.values(UA)) expect(skips(true, ua)).toBe(false)
  })

  it('못 받은 CSS의 주소와 <link>를 지운다', () => {
    const patched = patchPreloadHelper(helper)
    expect(patched).toMatch(/delete seen\[href\];\s*throw err;/)
    expect(patched).toMatch(/if \(e\.type === "error"\) link\.remove\(\), rej\(/)
    // 성공한 것은 예전처럼 기억한다
    expect(patched.match(/seen\[href\] = void 0/g)).toHaveLength(helper.match(/seen\[href\] = void 0/g)!.length - 1)
  })

  it('모양이 다르면 조용히 넘어가지 않는다', () => {
    expect(() => patchPreloadHelper(helper.replace('document.createElement("link")', 'makeLink()'))).toThrow('preload-helper가 바뀌었습니다')
    expect(() => patchPreloadHelper(helper.replace('throw err;', 'throw(err);'))).toThrow('preload-helper가 바뀌었습니다')
    expect(() => patchPreloadHelper(helper.replace('e.type === "error"', 'e.type !== "load"'))).toThrow('preload-helper가 바뀌었습니다')
  })
})
