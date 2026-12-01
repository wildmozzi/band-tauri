import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { LAZY_CHUNK_BUILD, patchPreloadHelper } from './lazyChunks'

describe('LAZY_CHUNK_BUILD', () => {
  it('JS가 시작하는 import()에는 modulepreload를 붙이지 않고, HTML(첫 화면)의 것은 그대로 둔다', () => {
    const { resolveDependencies } = LAZY_CHUNK_BUILD.modulePreload
    const deps = ['assets/a.js', 'assets/b.js']
    expect(resolveDependencies('assets/x.js', deps, { hostId: 'assets/index.js', hostType: 'js' })).toEqual([])
    expect(resolveDependencies('assets/x.js', deps, { hostId: 'index.html', hostType: 'html' })).toEqual(deps)
  })
})

describe('patchPreloadHelper', () => {
  // 설치된 vite의 도우미 원본 — vite를 올려 모양이 바뀌면 여기서 먼저 걸린다(빌드도 실패한다)
  const vite = readFileSync(path.join(path.dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'dist/node/chunks/node.js'), 'utf8')
  const helper = vite.slice(vite.indexOf('function preloadOnce('), vite.indexOf('function getPreloadCode('))

  it('못 받은 CSS의 주소와 <link>를 지운다', () => {
    const patched = patchPreloadHelper(helper)
    expect(patched).toMatch(/delete seen\[href\];\s*throw err;/)
    expect(patched).toMatch(/if \(e\.type === "error"\) link\.remove\(\), rej\(/)
    // 성공한 것은 예전처럼 기억한다
    expect(patched.match(/seen\[href\] = void 0/g)).toHaveLength(helper.match(/seen\[href\] = void 0/g)!.length - 1)
  })

  it('모양이 다르면 조용히 넘어가지 않는다', () => {
    expect(() => patchPreloadHelper(helper.replace('throw err;', 'throw(err);'))).toThrow('preload-helper가 바뀌었습니다')
    expect(() => patchPreloadHelper(helper.replace('e.type === "error"', 'e.type !== "load"'))).toThrow('preload-helper가 바뀌었습니다')
  })
})
