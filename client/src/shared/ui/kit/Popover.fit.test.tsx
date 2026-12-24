// @vitest-environment jsdom
// 팝업을 버튼의 어느 쪽에 띄울지(#348 재리뷰 Low 1~3): 순수 판단 fitSide와, 잰 값으로 실제로 뒤집히는지(data-side)
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { Popover } from './Popover'
import { fitSide } from './popoverFit'
import { UiButton } from './UiButton'

/** 버튼과 팝업 사이 틈(Popover의 ANCHOR_GAP) */
const GAP = 6
const SCREEN = { top: 0, bottom: 600 }

describe('fitSide', () => {
  it.each([
    // [이름, 고른 쪽, 팝업 높이, 버튼, 자리, 결과]
    ['아래에 자리가 있으면 아래', 'bottom', 100, { top: 100, bottom: 130 }, SCREEN, 'bottom'],
    ['위에 자리가 있으면 위', 'top', 100, { top: 300, bottom: 330 }, SCREEN, 'top'],
    ['아래가 모자라고 위에 들어가면 위로 뒤집는다', 'bottom', 100, { top: 500, bottom: 530 }, SCREEN, 'top'],
    ['위가 모자라고 아래에 들어가면 아래로 뒤집는다', 'top', 100, { top: 40, bottom: 70 }, SCREEN, 'bottom'],
    ['양쪽 다 안 들어가면 고른 쪽 그대로(위)', 'top', 400, { top: 280, bottom: 310 }, SCREEN, 'top'],
    ['양쪽 다 안 들어가면 고른 쪽 그대로(아래)', 'bottom', 400, { top: 280, bottom: 310 }, SCREEN, 'bottom'],
    ['틈까지 딱 맞으면 들어간 것이다', 'top', 100, { top: 100 + GAP, bottom: 136 }, SCREEN, 'top'],
    ['틈 때문에 1px 모자라면 뒤집는다', 'top', 100, { top: 99 + GAP, bottom: 135 }, SCREEN, 'bottom'],
    ['화면에는 자리가 있어도 조상 스크롤 칸이 위를 자르면 아래로', 'top', 100, { top: 140, bottom: 170 }, { top: 60, bottom: 600 }, 'bottom'],
    ['조상 스크롤 칸이 아래를 자르면 위로', 'bottom', 100, { top: 300, bottom: 330 }, { top: 0, bottom: 400 }, 'top'],
    ['높이를 잴 수 없으면(0) 고른 쪽 그대로 — 위쪽 자리가 음수여도', 'top', 0, { top: 0, bottom: 0 }, { top: 0, bottom: 768 }, 'top'],
    ['높이를 잴 수 없으면(0) 고른 쪽 그대로 — 아래', 'bottom', 0, { top: 0, bottom: 0 }, { top: 0, bottom: 0 }, 'bottom'],
  ] as const)('%s', (_name, side, height, anchor, bounds, expected) => {
    expect(fitSide(side, height, anchor, bounds)).toBe(expected)
  })
})

describe('Popover — 띄우는 쪽', () => {
  const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 20, right: 220, width: 200, x: 20, y: top, toJSON: () => ({}) }) as DOMRect
  /** 요소마다 잰 값을 준다: 팝업(role=dialog) 높이 100, 버튼 자리(팝업의 부모)는 anchorTop, 스크롤 칸(data-clip)은 clip */
  const layout = { anchorTop: 300, clip: null as { top: number; height: number } | null }
  const mockLayout = () =>
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.getAttribute('role') === 'dialog') return rect(0, 100)
      if (this.hasAttribute('data-clip')) return rect(layout.clip?.top ?? 0, layout.clip?.height ?? 0)
      if (this.querySelector(':scope > [role="dialog"]')) return rect(layout.anchorTop, 30)
      // 그 밖의 조상(jsdom은 overflow를 계산하지 않아 자르는 조상으로 센다)은 화면 전체
      return rect(0, window.innerHeight)
    })

  // 실제 쓰임처럼 닫힌 채 그린 뒤에 연다(버튼 자리의 ref가 붙어 있다)
  const show = (side: 'top' | 'bottom', clipped = false) => {
    const tree = (open: boolean) => (
      <div data-clip={clipped ? '' : undefined}>
        <Popover open={open} onOpenChange={() => {}} label="클릭 소리" side={side} trigger={(p) => <UiButton {...p}>소리</UiButton>}>
          내용
        </Popover>
      </div>
    )
    const view = render(tree(false))
    view.rerender(tree(true))
    return view
  }
  const placed = () => screen.getByRole('dialog', { name: '클릭 소리' }).getAttribute('data-side')

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    Object.assign(layout, { anchorTop: 300, clip: null })
  })

  it('jsdom(잰 값이 모두 0)에서도 side="top"은 위에 뜬다 — 뒤집히지 않는다', () => {
    show('top')
    expect(placed()).toBe('top')
  })

  it('위에 자리가 없으면 아래로, 아래에 자리가 없으면 위로 연다', () => {
    mockLayout()
    layout.anchorTop = 40
    show('top')
    expect(placed()).toBe('bottom')
    cleanup()
    layout.anchorTop = window.innerHeight - 60
    show('bottom')
    expect(placed()).toBe('top')
  })

  it('화면에는 자리가 있어도 조상 스크롤 칸이 자르면 뒤집는다', () => {
    mockLayout()
    layout.anchorTop = 150
    layout.clip = { top: 100, height: 500 }
    show('top', true)
    expect(placed()).toBe('bottom')
  })

  it('열린 채 스크롤되어 버튼이 움직이면 다시 잰다 — 자리가 생기면 고른 쪽으로 돌아온다', () => {
    mockLayout()
    // 스크롤은 프레임마다 한 번만 다시 잰다 — 프레임을 손으로 넘긴다
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    vi.stubGlobal('cancelAnimationFrame', () => {})
    const flush = () => act(() => frames.splice(0).forEach((cb) => cb(0)))
    layout.anchorTop = 300
    const { container } = show('top')
    expect(placed()).toBe('top')

    // 조상 칸이 스크롤되어 버튼이 위로 올라갔다(scroll은 퍼지지 않는다 — capture로 듣는다)
    layout.anchorTop = 40
    act(() => {
      container.firstElementChild!.dispatchEvent(new Event('scroll'))
      container.firstElementChild!.dispatchEvent(new Event('scroll'))
    })
    expect(frames).toHaveLength(1)
    flush()
    expect(placed()).toBe('bottom')

    layout.anchorTop = 300
    act(() => void window.dispatchEvent(new Event('scroll')))
    flush()
    expect(placed()).toBe('top')
  })
})
