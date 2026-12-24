import { describe, expect, it, vi } from 'vitest'
import { engineStatsFixture } from '../../native/testing/engineStats'
import type { EngineStats } from '../../native/engineApi'
import { TestStatsStore, sameJson, selectReadout, selectResamplerQuality, selectThreadPolicy } from './testStatsStore'

const stats = (over: Partial<EngineStats> = {}): EngineStats =>
  engineStatsFixture({ inputLevel: 0.2, outputLevel: 0.1, xruns: 0, estLatencyMs: 8, devicePeriodMs: 2.7, ...over })

describe('TestStatsStore', () => {
  it('통계가 올 때마다 구독자를 깨우고 레벨 구독자에게 레벨을 넘긴다', () => {
    const store = new TestStatsStore()
    const notify = vi.fn()
    const paint = vi.fn()
    store.subscribe(notify)
    store.subscribeLevels(paint)
    expect(paint.mock.calls).toEqual([[0, 0]]) // 구독하는 순간 지금 값
    expect(store.get()).toBeNull()

    const first = stats()
    store.set(first)
    expect(store.get()).toBe(first)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(paint).toHaveBeenLastCalledWith(0.2, 0.1)

    store.set(stats({ inputLevel: 0.9, outputLevel: 0.5, xruns: 3 }))
    expect(store.get()?.xruns).toBe(3)
    expect(notify).toHaveBeenCalledTimes(2)
    expect(paint).toHaveBeenLastCalledWith(0.9, 0.5)
  })

  it('null(테스트 꺼짐)이면 통계가 비고 레벨은 0이 된다. 구독을 끊으면 더 부르지 않는다', () => {
    const store = new TestStatsStore()
    const notify = vi.fn()
    const paint = vi.fn()
    const offStats = store.subscribe(notify)
    const offLevels = store.subscribeLevels(paint)
    store.set(stats())
    store.set(null)
    expect(store.get()).toBeNull()
    expect(paint).toHaveBeenLastCalledWith(0, 0)
    expect(notify).toHaveBeenCalledTimes(2)

    offStats()
    offLevels()
    store.set(stats())
    expect(notify).toHaveBeenCalledTimes(2)
    expect(paint).toHaveBeenCalledTimes(3)
  })

  it('늦게 구독해도 마지막 레벨을 바로 받는다', () => {
    const store = new TestStatsStore()
    store.set(stats({ inputLevel: 0.7, outputLevel: 0.4 }))
    const paint = vi.fn()
    store.subscribeLevels(paint)
    expect(paint.mock.calls).toEqual([[0.7, 0.4]])
  })
})

describe('고르는 함수', () => {
  const resampler = { quality: 'lowLatency', inDelayMs: 0.3, outDelayMs: 0 } as const

  it('화면이 쓰는 값만 고른다 — 통계가 없으면 null/undefined', () => {
    const full = stats({ resampler, xruns: 2, threadPolicy: null })
    expect(selectReadout(full)).toEqual({ estLatencyMs: 8, sampleRate: 48000, deviceBuffer: 128, resampler, xruns: 2 })
    expect(selectResamplerQuality(full)).toBe('lowLatency')
    expect(selectThreadPolicy(full)).toEqual({ threadPolicy: null })
    expect(selectReadout(null)).toBeNull()
    expect(selectResamplerQuality(null)).toBeUndefined()
    expect(selectResamplerQuality(stats({ resampler: null }))).toBeUndefined()
    expect(selectThreadPolicy(null)).toBeNull()
  })

  it('sameJson은 내용으로 비교한다', () => {
    expect(sameJson(selectReadout(stats({ inputLevel: 0.1 })), selectReadout(stats({ inputLevel: 0.9 })))).toBe(true)
    expect(sameJson(selectReadout(stats()), selectReadout(stats({ xruns: 1 })))).toBe(false)
    expect(sameJson(null, selectReadout(stats()))).toBe(false)
  })
})
