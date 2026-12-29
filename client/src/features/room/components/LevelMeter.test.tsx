// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { createRef, useEffect, type RefObject } from 'react'

/** 레벨 구독이 넘겨받은 그리기 함수(스토어가 레벨이 바뀔 때 부른다) */
const h = vi.hoisted(() => ({ paints: [] as ((level: number) => void)[], subscriptions: 0 }))
vi.mock('../state/roomHooks', () => ({
  useRoomLevel: (_peerId: string | null, paint: (level: number) => void) => {
    h.paints.push(paint)
  },
  useRoomPerformerLevel: (_peerId: string, paint: (level: number) => void) => {
    h.paints.push(paint)
  },
}))

import { LevelMeter, type LevelFollower } from './LevelMeter'
import { PerformerLevelMeter } from './PerformerLevelMeter'
import { useRingFollower } from './desktop/useRingFollower'

afterEach(() => {
  cleanup()
  h.paints.length = 0
})

const lastPaint = () => h.paints[h.paints.length - 1]

describe('LevelMeter — 고리·바늘은 레벨 막대와 같은 자리에서 그린다', () => {
  it('고리·따라 그리는 것이 없으면 막대만 그린다', () => {
    render(<LevelMeter peerId="p1" label="서연 레벨" />)
    lastPaint()(0.5)
    expect(screen.getByRole('meter', { name: '서연 레벨' }).getAttribute('aria-valuenow')).toBe('50')
  })

  it('레벨 하나가 오면 막대·고리·바늘이 같이 바뀐다(구독은 하나)', () => {
    const ring = { current: document.createElement('span') }
    const set = vi.fn()
    function Strip() {
      const followerRef = useRingFollower(ring)
      return <LevelMeter peerId="p1" label="서연 레벨" followerRef={followerRef} />
    }
    const follower = { current: { set } as LevelFollower }
    render(
      <>
        <Strip />
        <LevelMeter peerId={null} label="방송 소리 레벨" orientation="horizontal" followerRef={follower} />
      </>,
    )
    expect(h.paints).toHaveLength(2) // 막대마다 구독 하나 — 고리·바늘은 구독을 더하지 않는다
    h.paints[0](0.25)
    h.paints[1](0.25)
    expect(screen.getByRole('meter', { name: '방송 소리 레벨' }).getAttribute('aria-valuenow')).toBe('25')
    expect(ring.current.style.opacity).toBe('0.5')
    expect(set).toHaveBeenCalledWith(0.25)
  })

  it('막대의 첫 그리기(자식의 useEffect)에도 고리가 이어져 있다 — 첫 값부터 고리가 켜진다', () => {
    const ring = { current: document.createElement('span') }
    // 실제 useRoomLevel처럼 자식의 useEffect 안에서 첫 값을 그린다(부모의 useEffect보다 먼저 돈다)
    function FirstPaint({ followerRef }: { followerRef: RefObject<LevelFollower | null> }) {
      useEffect(() => {
        followerRef.current?.set(0.25)
      }, [followerRef])
      return null
    }
    function Strip() {
      const followerRef = useRingFollower(ring)
      return <FirstPaint followerRef={followerRef} />
    }
    render(<Strip />)
    expect(ring.current.style.opacity).toBe('0.5')
  })

  it('고리·바늘이 아직 붙지 않았어도(나중에 받는 조각) 막대는 그린다', () => {
    const follower = createRef<LevelFollower>()
    render(<LevelMeter peerId={null} label="방송 소리 레벨" followerRef={follower} />)
    expect(() => lastPaint()(0.9)).not.toThrow()
    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('90')
  })
})

describe('PerformerLevelMeter — 고리는 레벨 그대로 밝아진다(막대의 dB 눈금과 무관)', () => {
  it('연주자 카드: 레벨 0.25면 막대는 dB 눈금, 고리 밝기는 절반(앱 스트립의 고리와 같은 곡선)', () => {
    const ring = { current: document.createElement('span') }
    const { container } = render(<PerformerLevelMeter peerId="p1" ringRef={ring} />)
    lastPaint()(0.25)
    expect(ring.current.style.opacity).toBe('0.5')
    // 막대: −12 dB → 80% 켜짐(가리는 양 20%)
    expect((container.querySelector('[data-part="window"]') as HTMLElement).style.transform).toBe('translateX(-20%)')
    lastPaint()(0)
    expect(ring.current.style.opacity).toBe('')
  })

  it('고리가 없으면 막대만 그린다', () => {
    render(<PerformerLevelMeter peerId="p1" orientation="vertical" label="서연 관객 레벨" />)
    lastPaint()(0.5)
    expect(screen.getByRole('meter', { name: '서연 관객 레벨' }).getAttribute('aria-valuenow')).toBe('50')
  })
})
