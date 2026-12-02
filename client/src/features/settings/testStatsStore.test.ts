import { describe, expect, it, vi } from 'vitest'
import type { EngineStats } from '../../native/engineApi'
import { TestStatsStore } from './testStatsStore'

const stats = (over: Partial<EngineStats> = {}): EngineStats => ({
  running: true, sampleRate: 48000, deviceBuffer: 128, inputLevel: 0.2, outputLevel: 0.1, xruns: 0, estLatencyMs: 8, devicePeriodMs: 2.7, peers: [], ...over,
})

describe('TestStatsStore', () => {
  it('레벨만 달라지면 스냅샷은 같은 참조로 남고 구독자를 깨우지 않는다 — 레벨 구독자만 부른다', () => {
    const store = new TestStatsStore()
    const notify = vi.fn()
    const paint = vi.fn()
    store.subscribe(notify)
    store.subscribeLevels(paint)
    expect(paint.mock.calls).toEqual([[0, 0]]) // 구독하는 순간 지금 값

    store.set(stats())
    const first = store.getSnapshot()
    expect(first).toEqual({ running: true, sampleRate: 48000, deviceBuffer: 128, xruns: 0, estLatencyMs: 8, devicePeriodMs: 2.7, peers: [] })
    expect(notify).toHaveBeenCalledTimes(1)
    expect(paint).toHaveBeenLastCalledWith(0.2, 0.1)

    store.set(stats({ inputLevel: 0.9, outputLevel: 0.5 }))
    expect(store.getSnapshot()).toBe(first)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(paint).toHaveBeenLastCalledWith(0.9, 0.5)
  })

  it('레벨이 아닌 값이 달라지면 새 스냅샷으로 알린다', () => {
    const store = new TestStatsStore()
    const notify = vi.fn()
    store.subscribe(notify)
    store.set(stats())
    const first = store.getSnapshot()
    store.set(stats({ xruns: 3 }))
    expect(store.getSnapshot()).not.toBe(first)
    expect(store.getSnapshot()?.xruns).toBe(3)
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('null(테스트 꺼짐)이면 스냅샷이 비고 레벨은 0이 된다. 구독을 끊으면 더 부르지 않는다', () => {
    const store = new TestStatsStore()
    const notify = vi.fn()
    const paint = vi.fn()
    const offStats = store.subscribe(notify)
    const offLevels = store.subscribeLevels(paint)
    store.set(stats())
    store.set(null)
    expect(store.getSnapshot()).toBeNull()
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
