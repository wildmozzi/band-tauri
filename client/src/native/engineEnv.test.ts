// @vitest-environment jsdom
/**
 * engineEnv.isNativeApp은 `@tauri-apps/api/core`를 첫 화면 묶음에 싣지 않으려고 같은 판정을 직접 한다(#353).
 * 패키지를 올려 isTauri()의 판정이 바뀌면 여기서 드러난다(#353 재리뷰 L-d).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isTauri } from '@tauri-apps/api/core'
import { isNativeApp } from './engineEnv'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('isNativeApp은 @tauri-apps/api의 isTauri()와 같은 답을 낸다', () => {
  it.each([undefined, true, false, 1, 0, '', 'yes', null, {}])('globalThis.isTauri = %o', (value) => {
    vi.stubGlobal('isTauri', value)
    expect(isNativeApp()).toBe(isTauri())
  })
})
