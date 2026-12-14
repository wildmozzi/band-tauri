// @vitest-environment jsdom
// 통계에서 고른 값이 달라진 컴포넌트만 다시 그린다 — 실제 엔진 통계에는 읽을 때마다 달라지는 값이 섞여 있다(PR #279 리뷰 M-2)
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TestStatsStore, sameJson, selectReadout, selectResamplerQuality } from '../testStatsStore'
import { enginePoll as poll } from '../testing/enginePoll'
import { useTestStat } from './useTestStat'

afterEach(cleanup)

describe('useTestStat', () => {
  it('고른 값이 같으면 통계가 아무리 와도 다시 그리지 않고, 달라진 값을 고른 컴포넌트만 다시 그린다', () => {
    const store = new TestStatsStore()
    const renders = { quality: 0, readout: 0 }
    function Quality() {
      renders.quality += 1
      return <p data-testid="quality">{useTestStat(store, selectResamplerQuality) ?? '없음'}</p>
    }
    function Xruns() {
      renders.readout += 1
      return <p data-testid="xruns">{useTestStat(store, selectReadout, sameJson)?.xruns ?? '없음'}</p>
    }
    render(
      <>
        <Quality />
        <Xruns />
      </>,
    )
    expect(screen.getByTestId('quality').textContent).toBe('없음')

    act(() => store.set(poll(0)))
    expect(screen.getByTestId('quality').textContent).toBe('lowLatency')
    expect(screen.getByTestId('xruns').textContent).toBe('0')
    const after = { ...renders }

    for (let n = 1; n <= 30; n += 1) act(() => store.set(poll(n)))
    expect(renders).toEqual(after)

    act(() => store.set(poll(31, { xruns: 2 })))
    expect(screen.getByTestId('xruns').textContent).toBe('2')
    expect(renders).toEqual({ quality: after.quality, readout: after.readout + 1 })

    act(() => store.set(null))
    expect(screen.getByTestId('quality').textContent).toBe('없음')
    expect(screen.getByTestId('xruns').textContent).toBe('없음')
  })

  it('객체를 골라도 내용이 같으면 같은 참조를 돌려준다', () => {
    const store = new TestStatsStore()
    const seen: unknown[] = []
    function Probe() {
      seen.push(useTestStat(store, selectReadout, sameJson))
      return null
    }
    const { rerender } = render(<Probe />)
    act(() => store.set(poll(0)))
    rerender(<Probe />)
    act(() => store.set(poll(1)))
    rerender(<Probe />)
    expect(seen[seen.length - 1]).toBe(seen[1])
    expect(seen[1]).not.toBeNull()
  })
})
