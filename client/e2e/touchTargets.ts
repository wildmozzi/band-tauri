import type { Locator } from '@playwright/test'
import { expect } from './test'

/** 보이는 요소 모두가 44×44 이상인지 */
export async function expectTouchTargets(locator: Locator, what: string) {
  const sizes = await locator.evaluateAll((els) =>
    els
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && r.height > 0)
      .map(({ el, r }) => `${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 14)} ${Math.round(r.width)}x${Math.round(r.height)}`),
  )
  expect(sizes.length, `${what}: 보이는 요소가 있어야 한다`).toBeGreaterThan(0)
  const small = sizes.filter((s) => {
    const [w, h] = s.split(' ').at(-1)!.split('x').map(Number)
    return w < 44 || h < 44
  })
  expect(small, `${what}: 44px 미만 터치 대상`).toEqual([])
}
