// 테스트 모니터 컨트롤러(#308 L4): React 없이 시작·정지·폴링·폴백 알림. 드라이버 리셋 경로는 AudioSettingsContext.test가 Provider로 본다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ENGINE_CONFIG } from '../../native/engineConfig'
import type { EngineStats } from '../../native/engineApi'
import type { PreparedRun } from './audioSettingsHook'

const eng = vi.hoisted(() => ({ starts: 0, stops: 0, stats: null as unknown, failStart: false }))
vi.mock('../../native/engineApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../native/engineApi')>()),
  engineTestStart: async () => {
    eng.starts += 1
    if (eng.failStart) throw new Error('장치를 열 수 없습니다')
    return null
  },
  engineTestStop: async () => {
    eng.stops += 1
    return null
  },
  engineStats: async () => eng.stats,
}))
vi.mock('../../native/loopbackOffsetStore', () => ({ reapplyLoopbackOffsetInBackground: () => {} }))

import { ENGINE_IN_USE_MESSAGE, TestMonitorController } from './testMonitorController'

const ready = (over: Partial<PreparedRun> = {}): PreparedRun => ({ config: DEFAULT_ENGINE_CONFIG, notice: null, issues: [], ...over })

function make(opts: { inUse?: boolean; run?: () => PreparedRun } = {}) {
  return new TestMonitorController({
    isNativeMode: true,
    isEngineInUse: () => opts.inUse ?? false,
    prepareRunConfig: async () => (opts.run ?? ready)(),
    savedConfig: () => DEFAULT_ENGINE_CONFIG,
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(eng, { starts: 0, stops: 0, stats: null, failStart: false })
})
afterEach(() => vi.useRealTimers())

describe('TestMonitorController', () => {
  it('켜면 0.1초마다 통계를 읽어 stats에 넣고, 끄면 멈추고 비운다', async () => {
    const c = make()
    await c.start()
    expect(c.getState().isTesting).toBe(true)
    eng.stats = { inputLevel: 0.5, outputLevel: 0.25 } as EngineStats
    await vi.advanceTimersByTimeAsync(100)
    expect(c.stats.get()).toBe(eng.stats)
    await c.stop()
    expect(c.getState().isTesting).toBe(false)
    expect(c.stats.get()).toBeNull()
    expect(eng.stops).toBe(1)
    eng.stats = { inputLevel: 1 } as EngineStats
    await vi.advanceTimersByTimeAsync(300)
    expect(c.stats.get()).toBeNull()
  })

  it('합주 중이면 시작하지 않고 안내, 설정 문제가 있으면 첫 문제를 알린다', async () => {
    const busy = make({ inUse: true })
    await busy.start()
    expect(busy.getState()).toMatchObject({ isTesting: false, testError: ENGINE_IN_USE_MESSAGE })
    const bad = make({ run: () => ready({ issues: [{ field: 'inputDevice', message: '입력 장치 없음' }] }) })
    await bad.start()
    expect(bad.getState().testError).toBe('입력 장치 없음')
    expect(eng.starts).toBe(0)
  })

  it('시작 실패는 엔진 오류 문구로, 폴백 알림은 같은 문구를 한 번만', async () => {
    eng.failStart = true
    const failing = make()
    await failing.start()
    expect(failing.getState()).toMatchObject({ isTesting: false, testError: '장치를 열 수 없습니다' })

    eng.failStart = false
    const c = make({ run: () => ready({ notice: '기본 장치로 시작했습니다' }) })
    await c.start()
    expect(c.getState().testNotice).toBe('기본 장치로 시작했습니다')
    await c.stop()
    expect(c.getState().testNotice).toBe('기본 장치로 시작했습니다') // 그대로 남는다(설정 화면은 isTesting일 때만 보인다)
    const listener = vi.fn()
    c.subscribe(listener)
    await c.start()
    expect(listener.mock.calls.length).toBeGreaterThan(0)
    expect(c.getState().testNotice).toBe('기본 장치로 시작했습니다')
  })

  it('설정이 바뀌면 켜져 있을 때만 끈다', async () => {
    const c = make()
    c.configChanged()
    expect(eng.stops).toBe(0)
    await c.start()
    c.configChanged()
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getState().isTesting).toBe(false)
    expect(eng.stops).toBe(1)
  })
})
