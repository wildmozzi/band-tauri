// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { createRef, type MutableRefObject } from 'react'
import { RoomRuntimeContext, type RoomRuntime } from '../../state/roomHooks'
import type { LevelFollower } from '../LevelMeter'
import { VuMeter } from './VuMeter'
import { VU_MARKS, VU_MAX_ANGLE, VU_REST_ANGLE, vuAngle } from './vuModel'

afterEach(cleanup)

const level = (dbfs: number) => 10 ** (dbfs / 20)

describe('vuAngle', () => {
  it('소리가 없으면(0·음수·NaN·−46 dBFS 아래) 쉬는 자리다', () => {
    for (const v of [0, -1, NaN, level(-60), level(-46)]) expect(vuAngle(v)).toBe(VU_REST_ANGLE)
  })

  it('0 VU는 −6 dBFS이고 눈금 자리는 표의 각도 그대로다', () => {
    for (const [db, angle] of VU_MARKS) expect(vuAngle(level(db - 6))).toBe(angle)
  })

  it('눈금 사이는 직선으로 잇고 0.5° 단위로 맞춘다', () => {
    // −5 VU(−3°)와 −3 VU(8°)의 가운데 −4 VU → 2.5°
    expect(vuAngle(level(-10))).toBe(2.5)
    const angle = vuAngle(0.3137)
    expect(angle * 2).toBe(Math.round(angle * 2))
  })

  it('레벨이 오르면 각도도 오르고, 가장 큰 소리(0 dBFS)에서도 오른쪽 끝을 넘지 않는다', () => {
    let last = -Infinity
    for (let db = -60; db <= 0; db += 0.5) {
      const angle = vuAngle(level(db))
      expect(angle).toBeGreaterThanOrEqual(last)
      last = angle
    }
    expect(vuAngle(1)).toBe(VU_MAX_ANGLE)
    expect(vuAngle(4)).toBe(VU_MAX_ANGLE)
  })
})

describe('VuMeter', () => {
  const setup = () => {
    const sink = createRef<LevelFollower | null>() as MutableRefObject<LevelFollower | null>
    const view = render(<VuMeter sinkRef={sink} />)
    const needle = screen.getByTestId('vu-meter').querySelector('[data-part="needle"]') as HTMLElement
    return { sink, needle, ...view }
  }

  it('눈금판은 장식이고(읽어 주지 않는다) 눈금 숫자 일곱 개와 dB가 있다', () => {
    setup()
    const svg = screen.getByTestId('vu-meter').querySelector('svg') as SVGElement
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect([...svg.querySelectorAll('text')].map((t) => t.textContent)).toEqual(['-20', '-10', '-7', '-5', '-3', '0', '+3', 'dB'])
  })

  it('붙으면 sinkRef에 set()을 넣고, 떼면 비운다', () => {
    const { sink, unmount } = setup()
    expect(typeof sink.current?.set).toBe('function')
    unmount()
    expect(sink.current).toBeNull()
  })

  it('붙는 순간 지금 전체 레벨의 자리에 선다 — 막대가 먼저 그린 값을 놓치지 않는다(리뷰 #378 M2)', () => {
    // 레벨 막대는 값이 바뀔 때만 그린다: 조각이 붙기 전에 이미 그려진 레벨(−6 dBFS ≈ 50)은 다시 오지 않는다
    const runtime = { store: { getSnapshot: () => ({ derived: { masterLevel: level(-6) * 100 } }) } } as unknown as RoomRuntime
    const sink = createRef<LevelFollower | null>() as MutableRefObject<LevelFollower | null>
    render(
      <RoomRuntimeContext.Provider value={runtime}>
        <VuMeter sinkRef={sink} />
      </RoomRuntimeContext.Provider>,
    )
    const needle = screen.getByTestId('vu-meter').querySelector('[data-part="needle"]') as HTMLElement
    expect(needle.style.transform).toBe('rotate(22deg)')
  })

  it('전체 레벨이 0이면 붙을 때 쓰지 않는다(쉬는 자리는 CSS)', () => {
    const runtime = { store: { getSnapshot: () => ({ derived: { masterLevel: 0 } }) } } as unknown as RoomRuntime
    const sink = createRef<LevelFollower | null>() as MutableRefObject<LevelFollower | null>
    render(
      <RoomRuntimeContext.Provider value={runtime}>
        <VuMeter sinkRef={sink} />
      </RoomRuntimeContext.Provider>,
    )
    expect(screen.getByTestId('vu-meter').querySelector('[data-part="needle"]')!.getAttribute('style')).toBeNull()
  })

  it('set()은 바늘의 transform 하나만 바꾼다. 같은 각도면 쓰지 않는다', () => {
    const { sink, needle } = setup()
    expect(needle.getAttribute('style')).toBeNull() // 쉬는 자리는 CSS가 그린다
    sink.current!.set(level(-6))
    expect(needle.style.transform).toBe('rotate(22deg)')
    expect(needle.getAttribute('style')).toBe('transform: rotate(22deg);')
    const set = vi.spyOn(needle.style, 'transform', 'set')
    sink.current!.set(level(-6))
    sink.current!.set(level(-6.01)) // 0.5° 안쪽
    expect(set).not.toHaveBeenCalled()
    sink.current!.set(0)
    expect(needle.style.transform).toBe(`rotate(${VU_REST_ANGLE}deg)`)
  })
})
