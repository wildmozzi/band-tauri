import type { Rollup } from 'vite'
import { describe, expect, it } from 'vitest'
import { firstLoadFiles, slimPreloadDeps } from './preloadDeps'

const chunk = (fileName: string, imports: string[], isEntry = false) => ({ type: 'chunk', fileName, imports, isEntry }) as unknown as Rollup.OutputChunk
const bundleOf = (...chunks: Rollup.OutputChunk[]) =>
  Object.fromEntries([...chunks.map((c) => [c.fileName, c]), ['a.css', { type: 'asset', fileName: 'a.css' }]]) as Rollup.OutputBundle

describe('firstLoadFiles — 엔트리가 정적으로 받는 묶음', () => {
  it('엔트리와 그 정적 import를 끝까지 따라간다(돌아오는 import가 있어도). 동적으로만 받는 조각은 아니다', () => {
    const bundle = bundleOf(
      chunk('index.js', ['vendor.js', 'runtime.js'], true),
      chunk('vendor.js', ['runtime.js', 'index.js']),
      chunk('runtime.js', []),
      chunk('lazy.js', ['index.js', 'lazy-dep.js']),
      chunk('lazy-dep.js', []),
    )
    expect([...firstLoadFiles(bundle)].sort()).toEqual(['index.js', 'runtime.js', 'vendor.js'])
  })

  it('엔트리가 여럿이면 모두가 받는 것만이다', () => {
    const bundle = bundleOf(chunk('a.js', ['shared.js', 'only-a.js'], true), chunk('b.js', ['shared.js'], true), chunk('shared.js', []), chunk('only-a.js', []))
    expect([...firstLoadFiles(bundle)]).toEqual(['shared.js'])
  })

  it('엔트리가 없으면 비어 있다', () => {
    expect(firstLoadFiles(bundleOf(chunk('x.js', []))).size).toBe(0)
  })
})

describe('slimPreloadDeps — 미리 받을 목록에서 첫 화면 묶음 빼기', () => {
  const setup = () => {
    const plugin = slimPreloadDeps()
    const config = (plugin.config as () => { build: { modulePreload: { resolveDependencies: (file: string, deps: string[], ctx: { hostType: 'html' | 'js' }) => string[] } } })()
    const generate = plugin.generateBundle as { order: string; handler: (options: unknown, bundle: Rollup.OutputBundle) => void }
    generate.handler({}, bundleOf(chunk('index.js', ['vendor.js'], true), chunk('vendor.js', []), chunk('lazy.js', ['index.js', 'lazy-dep.js']), chunk('lazy-dep.js', [])))
    return { resolve: config.build.modulePreload.resolveDependencies, order: generate.order }
  }

  it('JS 안의 목록에서는 첫 화면 묶음을 빼고, 그 조각과 조각만의 안쪽 묶음은 남긴다', () => {
    const { resolve, order } = setup()
    expect(order).toBe('pre') // vite가 목록을 적기 전에 돈다
    expect(resolve('lazy.js', ['lazy.js', 'index.js', 'vendor.js', 'lazy-dep.js'], { hostType: 'js' })).toEqual(['lazy.js', 'lazy-dep.js'])
    // 첫 화면 묶음을 동적으로도 부르는 자리: 가리키는 조각 자신은 남긴다
    expect(resolve('vendor.js', ['vendor.js', 'index.js'], { hostType: 'js' })).toEqual(['vendor.js'])
  })

  it('index.html의 modulepreload는 건드리지 않는다 — 첫 화면이 받을 묶음 자체다', () => {
    const { resolve } = setup()
    expect(resolve('index.js', ['vendor.js'], { hostType: 'html' })).toEqual(['vendor.js'])
  })
})
