// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { createRef, StrictMode, useRef, useState } from 'react'
import { PRESS_SETTLE_MS } from './useRowScroll'
import { resetReducedMotion } from './glide'
import { forceLevelSteps, installLevelMotion, resetLevelMotion } from './levelMotion'
import { setMeterStill } from './meterState'
import {
  Avatar,
  Checkbox,
  Dialog,
  FormField,
  FormGroup,
  Icon,
  ICON_NAMES,
  IconButton,
  LoadFailedNotice,
  Meter,
  Notice,
  NumberField,
  Panel,
  Popover,
  ScrollRow,
  Select,
  Slider,
  StatusDot,
  Switch,
  TabPanel,
  Tabs,
  Tag,
  TextArea,
  TextInput,
  UiButton,
  uiButtonClass,
  useFocusInvalid,
  type MeterHandle,
} from './index'
import avatarStyles from './Avatar.module.css'
import checkboxStyles from './Checkbox.module.css'
import panelStyles from './Panel.module.css'
import fieldStyles from './field.module.css'
import sliderStyles from './Slider.module.css'
import switchStyles from './Switch.module.css'
import tagStyles from './Tag.module.css'
import textInputStyles from './TextInput.module.css'
import tabsStyles from './Tabs.module.css'
import buttonStyles from './UiButton.module.css'

afterEach(cleanup)

describe('UiButton · IconButton', () => {
  it('기본은 type=button의 secondary md, 클래스·ref·나머지 속성을 넘긴다', () => {
    const ref = createRef<HTMLButtonElement>()
    render(
      <UiButton ref={ref} className="mine" data-x="1">
        확인
      </UiButton>,
    )
    const btn = screen.getByRole('button', { name: '확인' })
    expect(ref.current).toBe(btn)
    expect(btn.getAttribute('type')).toBe('button')
    expect([...btn.classList]).toEqual(expect.arrayContaining([buttonStyles.button, buttonStyles.secondary, 'mine']))
    expect(btn.classList.contains(buttonStyles.sm)).toBe(false)
    expect(btn.dataset.x).toBe('1')
    expect(btn.hasAttribute('aria-pressed')).toBe(false)
  })

  it('pressed는 aria-pressed로 나간다', () => {
    const { rerender } = render(<UiButton pressed={false}>음소거</UiButton>)
    expect(screen.getByRole('button', { pressed: false })).toBeTruthy()
    rerender(<UiButton pressed>음소거</UiButton>)
    expect(screen.getByRole('button', { pressed: true })).toBeTruthy()
  })

  it('꺼지면 눌리지 않는다', () => {
    const onClick = vi.fn()
    render(
      <UiButton disabled onClick={onClick}>
        시작
      </UiButton>,
    )
    fireEvent.click(screen.getByRole('button'))
    expect(onClick).not.toHaveBeenCalled()
  })

  it('IconButton은 aria-label이 이름이고 아이콘은 장식이다', () => {
    render(<IconButton icon="settings" aria-label="오디오 설정" />)
    const btn = screen.getByRole('button', { name: '오디오 설정' })
    expect(btn.title).toBe('오디오 설정')
    expect(btn.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  })

  it('IconButton은 onClick·disabled·pressed·나머지 속성·ref를 넘긴다', () => {
    const onClick = vi.fn()
    const ref = createRef<HTMLButtonElement>()
    const { rerender } = render(<IconButton ref={ref} icon="mic" aria-label="마이크" pressed onClick={onClick} data-x="1" />)
    const btn = screen.getByRole<HTMLButtonElement>('button', { name: '마이크', pressed: true })
    expect(ref.current).toBe(btn)
    expect(btn.dataset.x).toBe('1')
    fireEvent.click(btn)
    expect(onClick).toHaveBeenCalledTimes(1)
    rerender(<IconButton icon="mic" aria-label="마이크" disabled onClick={onClick} />)
    expect(btn.disabled).toBe(true)
    fireEvent.click(btn)
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

describe('Icon', () => {
  it('모든 아이콘이 그려지고 선은 어느 크기에서나 1.5px', () => {
    for (const name of ICON_NAMES) {
      const { container, unmount } = render(<Icon name={name} />)
      expect(container.querySelector('svg')!.childElementCount, name).toBeGreaterThan(0)
      unmount()
    }
    for (const size of [16, 20] as const) {
      const { container, unmount } = render(<Icon name="check" size={size} />)
      const svg = container.querySelector('svg')!
      expect((Number(svg.getAttribute('stroke-width')) * size) / 20).toBeCloseTo(1.5)
      unmount()
    }
  })

  it('label을 주면 이름 있는 그림', () => {
    render(<Icon name="warning" label="경고" />)
    expect(screen.getByRole('img', { name: '경고' }).hasAttribute('aria-hidden')).toBe(false)
  })
})

describe('Tabs', () => {
  type Id = 'a' | 'b' | 'c'
  function Harness({ onChange = () => {}, disabled }: { onChange?: (id: Id) => void; disabled?: Id }) {
    const [value, setValue] = useState<Id>('a')
    return (
      <>
        <Tabs<Id>
          idBase="t"
          label="소리"
          items={(['a', 'b', 'c'] as const).map((id) => ({ id, label: id.toUpperCase(), disabled: id === disabled }))}
          value={value}
          onChange={(id) => {
            onChange(id)
            setValue(id)
          }}
        />
        <TabPanel idBase="t" tab={value}>
          본문 {value}
        </TabPanel>
      </>
    )
  }
  const tab = (name: string) => screen.getByRole('tab', { name })

  it('탭과 패널이 aria로 이어지고 고른 탭만 Tab 순서에 있다', () => {
    render(<Harness />)
    expect(screen.getByRole('tablist', { name: '소리' })).toBeTruthy()
    expect(tab('A').getAttribute('aria-selected')).toBe('true')
    expect([tab('A').tabIndex, tab('B').tabIndex]).toEqual([0, -1])
    const panel = screen.getByRole('tabpanel', { name: 'A' })
    expect(tab('A').getAttribute('aria-controls')).toBe(panel.id)
    expect(tab('B').hasAttribute('aria-controls')).toBe(false)
    expect(panel.hasAttribute('tabindex')).toBe(false)
  })

  it('화살표(끝에서 돈다)·Home·End로 옮기면 포커스와 선택이 같이 간다', () => {
    render(<Harness />)
    tab('A').focus()
    const steps: [key: string, expected: string][] = [
      ['ArrowRight', 'B'],
      ['End', 'C'],
      ['ArrowRight', 'A'],
      ['ArrowLeft', 'C'],
      ['Home', 'A'],
    ]
    for (const [key, expected] of steps) {
      const down = createEvent.keyDown(document.activeElement!, { key })
      fireEvent(document.activeElement!, down)
      expect(down.defaultPrevented, `${key}: 스크롤하지 않게`).toBe(true)
      expect(document.activeElement, key).toBe(tab(expected))
      expect(tab(expected).getAttribute('aria-selected')).toBe('true')
    }
    expect(screen.getByRole('tabpanel').textContent).toBe('본문 a')
  })

  it('꺼진 탭은 건너뛰고, 다른 키는 건드리지 않는다', () => {
    render(<Harness disabled="b" />)
    tab('A').focus()
    fireEvent.keyDown(tab('A'), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(tab('C'))
    const down = createEvent.keyDown(tab('C'), { key: 'ArrowDown' })
    fireEvent(tab('C'), down)
    expect(down.defaultPrevented).toBe(false)
  })

  it('꺼진 탭은 눌러도 고르지 않는다', () => {
    const onChange = vi.fn()
    render(<Harness disabled="b" onChange={onChange} />)
    expect((tab('B') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(tab('B'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it.each(['altKey', 'ctrlKey', 'metaKey', 'shiftKey'])('%s를 누른 화살표는 브라우저에 맡긴다', (modifier) => {
    render(<Harness />)
    tab('A').focus()
    const down = createEvent.keyDown(tab('A'), { key: 'ArrowRight', [modifier]: true })
    fireEvent(tab('A'), down)
    expect(down.defaultPrevented).toBe(false)
    expect(tab('A').getAttribute('aria-selected')).toBe('true')
  })

  it('고른 탭을 다시 눌러도 알리지 않는다', () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    fireEvent.click(tab('A'))
    fireEvent.click(tab('B'))
    expect(onChange.mock.calls).toEqual([['b']])
  })

  it('고른 값이 꺼져 있거나 없으면 첫 번째 쓸 수 있는 탭으로 들어온다', () => {
    render(
      <Tabs
        idBase="x"
        label="x"
        items={[
          { id: 'a', label: 'A', disabled: true },
          { id: 'b', label: 'B' },
        ]}
        value="a"
        onChange={() => {}}
      />,
    )
    expect([tab('A').tabIndex, tab('B').tabIndex]).toEqual([-1, 0])
  })
})

describe('Avatar', () => {
  it('사진이 없으면 첫 글자(대문자, 앞 공백 무시, 이모지도 한 글자, 빈 이름은 ?)', () => {
    for (const [name, expected] of [['도윤', '도'], [' amy', 'A'], ['🎸기타', '🎸'], ['  ', '?']]) {
      const { container, unmount } = render(<Avatar name={name} />)
      expect(container.textContent).toBe(expected)
      unmount()
    }
  })

  it('사진을 불러오지 못하면 글자로, 주소가 바뀌면 다시 시도한다', () => {
    const { container, rerender } = render(<Avatar name="서연" src="/a.png" />)
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toBe('서')
    rerender(<Avatar name="서연" src="/b.png" />)
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/b.png')
  })

  it('사진을 받는 동안에는 첫 글자가 깔려 있고, 다 받으면 글자를 뺀다. 주소가 바뀌면 다시 첫 글자부터', () => {
    const { container, rerender } = render(<Avatar name="서연" src="/a.png" />)
    expect(container.textContent).toBe('서')
    expect(container.querySelector('img')).toBeTruthy()
    fireEvent.load(container.querySelector('img')!)
    expect(container.textContent).toBe('')
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/a.png')
    rerender(<Avatar name="서연" src="/b.png" />)
    expect(container.textContent).toBe('서')
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/b.png')
  })

  it('사진은 늦게 받고(lazy) 따로 디코드하며(async) 보던 화면 주소를 보내지 않는다(no-referrer)', () => {
    const { container } = render(<Avatar name="서연" src="https://cdn.example/avatars/u/1-x.webp" />)
    const img = container.querySelector('img')!
    expect([img.getAttribute('loading'), img.getAttribute('decoding'), img.getAttribute('referrerpolicy')]).toEqual(['lazy', 'async', 'no-referrer'])
    expect(img.getAttribute('alt')).toBe('')
    // src보다 먼저 들어가야 한다 — WebKit은 src가 들어가는 순간 요청을 시작한다
    const order = img.getAttributeNames()
    for (const name of ['loading', 'decoding', 'referrerpolicy']) expect(order.indexOf(name)).toBeLessThan(order.indexOf('src'))
  })

  it('크기마다 제 변형 클래스가 붙는다(md는 기본)', () => {
    const sizeOf = (size?: 'sm' | 'md' | 'lg' | 'xl') => {
      const { container, unmount } = render(<Avatar name="도윤" size={size} />)
      const classes = [avatarStyles.sm, avatarStyles.lg, avatarStyles.xl].map((c) => container.firstElementChild!.classList.contains(c))
      unmount()
      return classes
    }
    expect([sizeOf('sm'), sizeOf('lg'), sizeOf('xl'), sizeOf()]).toEqual([
      [true, false, false],
      [false, true, false],
      [false, false, true],
      [false, false, false],
    ])
  })

  it('옆에 이름이 있으면 장식, label을 주면 이름 있는 그림', () => {
    const { container, rerender } = render(<Avatar name="서연" />)
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
    rerender(<Avatar name="서연" label="서연" src="/a.png" />)
    expect(screen.getAllByRole('img', { name: '서연' })).toHaveLength(1)
  })
})

describe('Meter', () => {
  // 막대마다 켜진 칸을 가리는 양(%) — 0이면 다 켜짐, 102면 다 꺼짐. 창과 그 안의 그림 둘의 transform만 바뀐다(Meter.module.css)
  const shiftOf = (el: HTMLElement) => {
    const n = Math.abs(Number(/translate[XY]\((-?[\d.]+)%\)/.exec(el.style.transform)?.[1]))
    return n === 102 ? '102' : n.toFixed(2)
  }
  const windows = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('[data-part="window"]')]
  const fills = (c: HTMLElement) => windows(c).map(shiftOf)

  it('ref.set()은 리렌더 없이 그리고, 값이 그대로인 리렌더는 그 레벨을 지우지 않는다', () => {
    const ref = createRef<MeterHandle>()
    let renders = 0
    function Host({ n }: { n: number }) {
      renders++
      return <Meter ref={ref} label={`레벨`} value={0.25} className={`n${n}`} />
    }
    const { container, rerender } = render(<Host n={1} />)
    expect(fills(container)).toEqual(['75.00'])
    ref.current!.set(0.9)
    expect(renders).toBe(1)
    expect(fills(container)).toEqual(['10.00'])
    expect(screen.getByRole('meter', { name: '레벨' }).getAttribute('aria-valuenow')).toBe('90')
    rerender(<Host n={2} />)
    expect(fills(container)).toEqual(['10.00'])
    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('90')
  })

  it('0~1 밖과 NaN을 자른다', () => {
    const ref = createRef<MeterHandle>()
    const { container } = render(<Meter ref={ref} />)
    // 0은 조금 더 민다(102% — 소수 px 자리에서 끝에 1px이 남지 않게)
    for (const [v, expected] of [[2, '0.00'], [-1, '102'], [NaN, '102']] as const) {
      ref.current!.set(v)
      expect(fills(container)).toEqual([expected])
    }
  })

  describe('내려오는 움직임 (Web Animations — jsdom에는 없어 가짜를 건다)', () => {
    interface Fake {
      el: HTMLElement
      frames: Keyframe[]
      timing: KeyframeAnimationOptions
      cancel: ReturnType<typeof vi.fn>
      onfinish: (() => void) | null
    }
    let started: Fake[] = []
    let clock: { mockReturnValue(value: number): unknown; mockRestore(): void }
    beforeEach(() => {
      started = []
      vi.useFakeTimers()
      clock = vi.spyOn(performance, 'now').mockReturnValue(1000)
      installLevelMotion() // 앱에서는 레벨이 처음 올 때 받는 조각이다
      HTMLElement.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
        const fake: Fake = { el: this, frames, timing, cancel: vi.fn(), onfinish: null }
        started.push(fake)
        return fake as unknown as Animation
      } as unknown as HTMLElement['animate']
    })
    afterEach(() => {
      delete (HTMLElement.prototype as { animate?: unknown }).animate
      resetLevelMotion()
      clock.mockRestore()
      vi.useRealTimers()
    })
    const setup = (value: number) => {
      const ref = createRef<MeterHandle>()
      const view = render(<Meter ref={ref} value={value} />)
      const bar = view.container.querySelector<HTMLElement>('[data-part="bar"]')!
      return { set: (level: number) => ref.current!.set(level), bar, ...view }
    }
    /** 마지막으로 건 움직임 한 쌍(창, 그 안의 그림)의 창 쪽 */
    const lastFall = () => started[started.length - 2]

    it('오를 때와 value 속성은 바로 그린다. 내릴 때만 창과 그림 둘에 같은 움직임을 건다', () => {
      const { set, container, rerender, bar } = setup(0.5)
      set(0.8)
      expect(started).toEqual([])
      expect(fills(container)).toEqual(['20.00'])
      clock.mockReturnValue(1100)
      set(0.75) // 가까운 값: 그 값에서 멈춘다(다음 값이 오기 전에 끝나지 않게 0.22초에 걸쳐)
      expect(started.map((a) => a.frames.map((f) => f.transform))).toEqual([
        ['translateX(-20%)', 'translateX(-25%)'],
        ['translateX(20%)', 'translateX(25%)'],
      ])
      expect(lastFall().timing).toMatchObject({ easing: 'linear', fill: 'none' })
      expect(lastFall().timing.duration).toBeCloseTo(220)
      expect(fills(container)).toEqual(['25.00'])
      set(0.95) // 보이는 값보다 높다: 움직임을 거두고 바로 오른다
      expect(started.every((a) => a.cancel.mock.calls.length === 1)).toBe(true)
      expect(started).toHaveLength(2)
      expect(fills(container)).toEqual(['5.00'])
      rerender(<Meter value={0} />)
      expect(started).toHaveLength(2)
      expect(fills(container)).toEqual(['102'])
      expect(bar.hasAttribute('data-off')).toBe(true) // 다 꺼지면 창을 숨긴다
    })

    it('계단을 억지로 켜면(미리보기 ?motion=step) 내릴 때도 움직임을 걸지 않고 바로 그린다. 끄면 다시 건다', () => {
      const { set, container } = setup(0.5)
      set(0.8)
      forceLevelSteps(true)
      clock.mockReturnValue(1100)
      set(0.6)
      expect(started).toEqual([])
      expect(fills(container)).toEqual(['40.00'])
      clock.mockReturnValue(1200)
      set(0.2)
      expect(started).toEqual([])
      expect(fills(container)).toEqual(['80.00'])
      forceLevelSteps(false)
      set(0.8)
      clock.mockReturnValue(1300)
      set(0.75)
      expect(started).toHaveLength(2)
    })

    it('그리기를 쉬었다 다시 그리는 첫 번(meterStill)은 내려가는 값도 움직임 없이 바로 그린다 — 가던 움직임은 거둔다', () => {
      const { set, container } = setup(0.5)
      set(0.8)
      clock.mockReturnValue(1100)
      set(0.75)
      expect(started).toHaveLength(2)
      clock.mockReturnValue(61_000) // 창을 최소화해 둔 1분 뒤
      setMeterStill(true)
      set(0.1)
      setMeterStill(false)
      expect(started).toHaveLength(2)
      expect(started.every((a) => a.cancel.mock.calls.length === 1)).toBe(true)
      expect(fills(container)).toEqual(['90.00'])
      clock.mockReturnValue(61_100)
      set(0.05) // 그 뒤로는 전처럼 내려온다
      expect(started).toHaveLength(4)
      expect(lastFall().frames.map((f) => f.transform)).toEqual(['translateX(-90%)', 'translateX(-95%)'])
    })

    it('많이 내려가야 하면 바닥까지 가는 움직임을 한 번만 건다 — 그 뒤의 더 낮은 값은 아무것도 쓰지 않고, 닿을 때가 되면 그 값에서 멈춘다', () => {
      const { set, container } = setup(0.5)
      clock.mockReturnValue(900)
      set(1)
      clock.mockReturnValue(1000) // 값이 0.1초마다 온다
      set(0.2) // 80% 아래: 초당 80%로 1초 — 값이 오는 간격보다 훨씬 멀다
      expect(started).toHaveLength(2)
      expect(lastFall().frames.map((f) => f.transform)).toEqual(['translateX(0%)', 'translateX(-102%)'])
      expect(lastFall().timing).toEqual({ duration: 1275, easing: 'linear', fill: 'forwards' })
      const writes: string[] = []
      const observer = new MutationObserver((records) => writes.push(...records.map((r) => `${r.attributeName}`)))
      observer.observe(container, { attributes: true, subtree: true })
      clock.mockReturnValue(1100) // 보이는 값 8%
      set(0.3)
      clock.mockReturnValue(1200) // 16%
      set(0.25)
      expect(observer.takeRecords()).toEqual([])
      expect(started).toHaveLength(2)
      clock.mockReturnValue(1300) // 24%: 0.7(30%)까지 75 ms — 다음 값이 오기 전에 닿는다
      set(0.7)
      observer.disconnect()
      expect(started).toHaveLength(4)
      expect(started[0].cancel).toHaveBeenCalledTimes(1)
      expect(lastFall().frames.map((f) => f.transform)).toEqual(['translateX(-24%)', 'translateX(-30%)'])
      expect(fills(container)).toEqual(['30.00'])
    })

    it('오르내림은 지금 보이는 값과 견준다 — 내려오는 도중에 온 값이 보이는 값보다 낮으면 계속 내려오고, 높을 때만 바로 오른다', () => {
      const { set, container } = setup(1)
      set(0.2)
      clock.mockReturnValue(1500) // 보이는 값 40%(레벨 0.6)
      set(0.5) // 전 값(0.2)보다 높지만 보이는 값보다 낮다: 뚝 떨어지지도 튀어 오르지도 않는다
      expect(lastFall().frames[0].transform).toBe('translateX(-40%)')
      clock.mockReturnValue(1550)
      set(0.9)
      expect(fills(container)).toEqual(['10.00'])
      expect(started.every((a) => a.cancel.mock.calls.length === 1)).toBe(true)
    })

    it('바닥까지 내려가는 중에 값이 끊기면 마지막 값에 닿을 때 멈춘다', () => {
      const { set, container } = setup(0.5)
      clock.mockReturnValue(900)
      set(1)
      clock.mockReturnValue(1000)
      set(0.4) // 60%까지 750 ms
      expect(lastFall().timing.fill).toBe('forwards')
      expect(fills(container)).toEqual(['60.00'])
      clock.mockReturnValue(1750)
      vi.advanceTimersByTime(750)
      expect(started.every((a) => a.cancel.mock.calls.length === 1)).toBe(true)
      expect(fills(container)).toEqual(['60.00'])
      set(0.4) // 멈춰 있다: 같은 값은 아무것도 하지 않는다
      expect(started).toHaveLength(2)
    })

    it('0으로 내려갈 때는 다 내려온 뒤에 창을 숨기고, 다시 소리가 나면 보인다', () => {
      const { set, bar } = setup(0.4)
      set(0)
      expect(bar.hasAttribute('data-off')).toBe(false)
      lastFall().onfinish!()
      expect(bar.hasAttribute('data-off')).toBe(true)
      set(0.4)
      expect(bar.hasAttribute('data-off')).toBe(false)
    })

    it('값이 드물게 와도(초당 2번) 가까운 값에는 0.26초 안에 닿는다', () => {
      const { set } = setup(0.5)
      set(0.8)
      clock.mockReturnValue(1500)
      set(0.75)
      expect(lastFall().timing.duration).toBe(260)
      clock.mockReturnValue(2000)
      set(0.5) // 25% 아래: 제 빠르기로 0.31초
      expect(lastFall().timing.duration).toBeCloseTo(312.5)
    })

    /** 값을 gap ms 간격으로 차례로 넣고, 3초 뒤(타이머가 다 돌고 살아 있는 움직임이 끝난 뒤)의 모습을 본다 */
    const play = (levels: number[], gap: number) => {
      const view = setup(levels[0])
      let at = 1000
      for (const level of levels.slice(1)) {
        at += gap
        clock.mockReturnValue(at)
        vi.advanceTimersByTime(gap)
        view.set(level)
      }
      clock.mockReturnValue(at + 3000)
      vi.advanceTimersByTime(3000)
      for (const a of [...started]) if (a.cancel.mock.calls.length === 0) a.onfinish?.()
      return view
    }

    // 이 둘은 고치기 전 코드(가던 목표와 같은 값이 오면 아무것도 적지 않고 돌아감)로 돌리면 실패한다(확인함 — #382 재리뷰 N3)
    it.each([
      ['웹 관람: 0.1초마다 0.9 → 0.5 → 0.2 → 0.05 → 0', [0.9, 0.5, 0.2, 0.05, 0], 100],
      ['바닥으로 가던 중에 0이 두 번', [1, 0.9, 0.1, 0.05, 0, 0], 100],
    ] as const)('바닥으로 가던 중에 0이 오면 막대가 앞 값에 멈추지 않고 꺼진다 — %s (#382 리뷰 H1)', (_name, levels, gap) => {
      const { container, bar } = play([...levels], gap)
      expect(fills(container)).toEqual(['102'])
      expect(bar.hasAttribute('data-off')).toBe(true)
    })

    // 아래 여섯은 고치기 전에도 통과하던 순서다 — H1을 잡는 시험이 아니라, 고친 것이 다른 순서를 망가뜨리지 않는지 본다
    it.each([
      ['앱 합주실: 0.5초마다 1.0 → 0.3 → 0', [1, 0.3, 0], 500],
      ['웹 관람: 0.1초마다 0.9 → 0.4 → 0', [0.9, 0.4, 0], 100],
      ['한 번에 0.9 → 0', [0.9, 0], 100],
    ] as const)('0으로 끝나는 다른 순서에서도 막대가 꺼진다 — %s', (_name, levels, gap) => {
      const { container, bar } = play([...levels], gap)
      expect(fills(container)).toEqual(['102'])
      expect(bar.hasAttribute('data-off')).toBe(true)
    })

    it.each([
      ['멈추려던 값보다 높은 값으로 갈아탄 뒤 그 값이 다시 온다', [1, 0.95, 0.2, 0.6, 0.2], 100, '80.00'],
      ['가까운 값 → 더 높은 값 → 다시 그 값', [1, 0.9, 0.8, 0.85, 0.8], 100, '20.00'],
      ['내려오다 조금 오른 값에서 끝난다', [1, 0.2, 0.1, 0.4], 100, '60.00'],
    ] as const)('끝난 뒤에는 마지막 값이 보인다 — %s', (_name, levels, gap, shown) => {
      const { container, bar } = play([...levels], gap)
      expect(fills(container)).toEqual([shown])
      expect(bar.hasAttribute('data-off')).toBe(false)
    })

    it('가던 목표와 같은 값이 다시 오면(0이 아니어도) 움직임을 새로 걸지 않고 그 값에서 끝난다 (#382 재리뷰 N3)', () => {
      const { set, container, bar } = setup(1)
      const at = (ms: number) => {
        clock.mockReturnValue(1000 + ms)
        vi.advanceTimersByTime(60)
      }
      at(100)
      set(0.88) // 가까운 값: 그 값(12%)에서 멈추는 움직임
      const running = started.length
      at(160)
      set(0.89) // 조금 높은 값: 가던 움직임을 그대로 두고 11%에서 멈출 타이머만 건다
      at(220)
      set(0.88) // 가던 목표와 같은 값: 새로 걸지 않고, 11%에서 멈추려던 타이머를 푼다
      expect(started).toHaveLength(running)
      clock.mockReturnValue(5000)
      vi.advanceTimersByTime(3000)
      for (const a of [...started]) if (a.cancel.mock.calls.length === 0) a.onfinish?.()
      expect(fills(container)).toEqual(['12.00'])
      expect(bar.hasAttribute('data-off')).toBe(false)
    })

    it('"움직임 줄이기" 설정이면 내릴 때도 움직임을 걸지 않고 바로 그린다 (#382 리뷰 L5)', () => {
      vi.stubGlobal('matchMedia', () => ({ matches: true }))
      resetReducedMotion()
      try {
        const { set, container } = setup(1)
        clock.mockReturnValue(1100)
        set(0.2)
        expect(started).toEqual([])
        expect(fills(container)).toEqual(['80.00'])
      } finally {
        vi.unstubAllGlobals()
        resetReducedMotion()
      }
    })
  })

  it('움직임 조각을 받기 전에는 내릴 때도 바로 그린다 — 받은 뒤라도 Web Animations가 없으면(jsdom) 같다', () => {
    const before = createRef<MeterHandle>()
    const first = render(<Meter ref={before} value={0.9} />)
    before.current!.set(0.2)
    expect(fills(first.container)).toEqual(['80.00'])
    first.unmount()
    installLevelMotion()
    try {
      const after = createRef<MeterHandle>()
      const second = render(<Meter ref={after} value={0.9} />)
      after.current!.set(0.2)
      expect(fills(second.container)).toEqual(['80.00'])
      second.unmount()
    } finally {
      resetLevelMotion()
    }
  })

  it('0이 되면 창을 숨긴다(움직임 없이 바로 그릴 때)', () => {
    const ref = createRef<MeterHandle>()
    const { container } = render(<Meter ref={ref} value={0.9} />)
    ref.current!.set(0.2)
    expect(fills(container)).toEqual(['80.00'])
    ref.current!.set(0)
    expect(container.querySelector('[data-part="bar"]')!.hasAttribute('data-off')).toBe(true)
  })

  it('가리는 양을 0.5% 단위로 맞추고, 그 값이 전과 같으면 DOM에 아무것도 쓰지 않는다', () => {
    const ref = createRef<MeterHandle>()
    const { container } = render(<Meter ref={ref} stereo />)
    const [left, right] = windows(container)
    ref.current!.set(0.5, 0.25)
    const writes: string[] = []
    const observer = new MutationObserver((records) => writes.push(...records.map((r) => `${r.attributeName}`)))
    observer.observe(container, { attributes: true, subtree: true })
    ref.current!.set(0.501, 0.2512) // 49.9% → 50%, 74.88% → 75%: 그대로
    ref.current!.set(0.5, 0.25)
    expect(observer.takeRecords()).toEqual([])
    expect(writes).toEqual([])
    ref.current!.set(0.5, 0.26) // 오른쪽만 바뀐다
    const changed = new Set(observer.takeRecords().map((r) => r.target))
    observer.disconnect()
    expect(changed.has(left)).toBe(false)
    expect(changed.has(right)).toBe(true)
    expect([shiftOf(left), shiftOf(right)]).toEqual(['50.00', '74.00'])
    // 창과 그 안의 그림은 같은 양만큼 반대로 움직인다(그림은 제자리)
    expect(left.style.transform).toBe('translateX(-50%)')
    expect((left.firstElementChild as HTMLElement).style.transform).toBe('translateX(50%)')
  })

  it('스테레오는 두 줄(오른쪽을 안 주면 같은 값), 세로는 아래에서 위로', () => {
    const ref = createRef<MeterHandle>()
    const { container } = render(<Meter ref={ref} stereo orientation="vertical" value={0.5} right={0.25} />)
    expect(fills(container)).toEqual(['50.00', '75.00'])
    ref.current!.set(1)
    expect(fills(container)).toEqual(['0.00', '0.00'])
  })

  it('이름이 없으면 장식, unmount 뒤 set은 조용히 무시', () => {
    const ref = createRef<MeterHandle>()
    const { container, unmount } = render(<Meter ref={ref} />)
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
    const handle = ref.current!
    unmount()
    expect(() => handle.set(0.5)).not.toThrow()
  })
})

describe('Slider', () => {
  // onCommit(#327 리뷰 H1): 재생 위치처럼 놓을 때만 보내는 조작 — 값이 바뀐 끌기·키에서만
  it('onCommit: 끌어서 값이 바뀐 뒤 놓을 때, 값을 바꾸는 키를 뗄 때만 한 번 부른다', () => {
    const onCommit = vi.fn()
    function Seek() {
      const [v, setV] = useState(10)
      return <Slider label="위치" value={v} min={0} max={100} onChange={setV} onCommit={onCommit} />
    }
    render(<Seek />)
    const input = screen.getByRole('slider', { name: '위치' })
    // Tab으로 들어온 keyup, 수식키, 다른 키: 보내지 않는다
    for (const key of ['Tab', 'Shift', 'Control', 'a', 'Enter']) {
      fireEvent.keyDown(input, { key })
      fireEvent.keyUp(input, { key })
    }
    // 제자리를 누르고 놓음(값 그대로), 누름 없이 온 pointerup: 보내지 않는다
    fireEvent.pointerDown(input)
    fireEvent.pointerUp(input)
    fireEvent.pointerUp(input)
    // 방향키를 눌렀지만 값이 그대로(끝에 닿음 등)
    fireEvent.keyDown(input, { key: 'ArrowLeft' })
    fireEvent.keyUp(input, { key: 'ArrowLeft' })
    expect(onCommit).not.toHaveBeenCalled()

    // 끄는 동안에는 보내지 않고, 놓을 때 한 번
    fireEvent.pointerDown(input)
    fireEvent.change(input, { target: { value: '30' } })
    fireEvent.change(input, { target: { value: '40' } })
    expect(onCommit).not.toHaveBeenCalled()
    fireEvent.pointerUp(input)
    expect(onCommit.mock.calls).toEqual([[40]])

    // 방향키를 누르고 있는 동안(반복)에는 보내지 않고, 뗄 때 한 번
    fireEvent.keyDown(input, { key: 'ArrowRight' })
    fireEvent.change(input, { target: { value: '41' } })
    fireEvent.keyDown(input, { key: 'ArrowRight', repeat: true })
    fireEvent.change(input, { target: { value: '42' } })
    fireEvent.keyUp(input, { key: 'ArrowRight' })
    expect(onCommit.mock.calls).toEqual([[40], [42]])
  })

  it('네이티브 range — 이름·범위·값 글자·방향, 숫자로 알린다', () => {
    const onChange = vi.fn()
    const { container } = render(
      <Slider label="서연 음량" value={-3} min={-60} max={6} step={1} orientation="vertical" valueText="−3 dB" onChange={onChange} />,
    )
    const input = screen.getByRole<HTMLInputElement>('slider', { name: '서연 음량' })
    expect([input.min, input.max, input.step, input.value]).toEqual(['-60', '6', '1', '-3'])
    expect(input.getAttribute('aria-valuetext')).toBe('−3 dB')
    expect(input.getAttribute('aria-orientation')).toBe('vertical')
    expect(Number((container.firstElementChild as HTMLElement).style.getPropertyValue('--ui-slider-ratio'))).toBeCloseTo(57 / 66)
    fireEvent.change(input, { target: { value: '-10' } })
    expect(onChange).toHaveBeenCalledWith(-10)
  })

  it('그림 위치는 0~1로 자르고 범위가 뒤집혀도 깨지지 않는다', () => {
    const ratio = (el: JSX.Element) => {
      const { container, unmount } = render(el)
      const r = (container.firstElementChild as HTMLElement).style.getPropertyValue('--ui-slider-ratio')
      unmount()
      return r
    }
    expect(ratio(<Slider label="a" value={5} onChange={() => {}} />)).toBe('1')
    expect(ratio(<Slider label="a" value={-5} onChange={() => {}} />)).toBe('0')
    expect(ratio(<Slider label="a" value={1} min={1} max={1} onChange={() => {}} />)).toBe('0')
    expect(ratio(<Slider label="a" value={Infinity} onChange={() => {}} />)).toBe('1')
  })

  it('값을 모를 때(NaN)는 최소로 그린다', () => {
    const { container } = render(<Slider label="a" value={NaN} min={-60} max={6} onChange={() => {}} />)
    expect((container.firstElementChild as HTMLElement).style.getPropertyValue('--ui-slider-ratio')).toBe('0')
    expect(screen.getByRole<HTMLInputElement>('slider').value).toBe('-60')
  })

  it('disabled를 넘긴다', () => {
    const { rerender } = render(<Slider label="a" value={0} onChange={() => {}} disabled />)
    expect(screen.getByRole<HTMLInputElement>('slider').disabled).toBe(true)
    rerender(<Slider label="a" value={0} onChange={() => {}} />)
    expect(screen.getByRole<HTMLInputElement>('slider').disabled).toBe(false)
  })
})

describe('NumberField', () => {
  function Harness({ onChange }: { onChange: (n: number) => void }) {
    const [value, setValue] = useState(4)
    return (
      <NumberField
        label="마디 수"
        value={value}
        min={2}
        max={16}
        unit="마디"
        onChange={(n) => {
          onChange(n)
          setValue(n)
        }}
      />
    )
  }
  const setup = () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    const input = screen.getByRole<HTMLInputElement>('spinbutton', { name: '마디 수' })
    const type = (value: string) => fireEvent.change(input, { target: { value } })
    return { onChange, input, type }
  }

  it('범위 안의 정수만 알리고, 쓰는 동안의 글자는 그대로 둔다', () => {
    const { onChange, input, type } = setup()
    type('1') // 범위 밖이지만 12를 쓰는 중일 수 있다
    expect(input.value).toBe('1')
    expect(onChange).not.toHaveBeenCalled()
    type('12')
    expect(onChange.mock.calls).toEqual([[12]])
    expect(screen.getByText('마디')).toBeTruthy()
  })

  it('나가면 범위로 맞추고, 빈칸은 마지막 값으로, 소수는 반올림', () => {
    const { onChange, input, type } = setup()
    type('99')
    fireEvent.blur(input)
    expect([input.value, onChange.mock.calls.length]).toEqual(['16', 1])
    type('')
    fireEvent.blur(input)
    expect([input.value, onChange.mock.calls.length]).toEqual(['16', 1])
    type('3.6')
    fireEvent.blur(input)
    expect(onChange).toHaveBeenLastCalledWith(4)
  })

  it('disabled를 넘긴다', () => {
    render(<NumberField label="꺼짐" value={1} min={1} max={8} onChange={() => {}} disabled />)
    expect(screen.getByRole<HTMLInputElement>('spinbutton', { name: '꺼짐' }).disabled).toBe(true)
  })

  describe('고치는 동안 밖에서 값이 바뀔 때', () => {
    const onChange = vi.fn()
    beforeEach(() => onChange.mockReset())
    const field = (value: number) => <NumberField label="n" value={value} min={2} max={16} onChange={onChange} />
    const start = (value: number) => {
      const { rerender } = render(field(value))
      const input = screen.getByRole<HTMLInputElement>('spinbutton')
      return { input, type: (v: string) => fireEvent.change(input, { target: { value: v } }), external: (v: number) => rerender(field(v)) }
    }

    it('알린 뒤 되돌아오면 그 값을 보이고, 나가도 다시 알리지 않는다', () => {
      const { input, type, external } = start(4)
      type('7')
      external(7) // 부모가 받아들임
      external(4) // 서버가 거절
      expect(input.value).toBe('4')
      fireEvent.blur(input)
      expect(onChange.mock.calls).toEqual([[7]])
      expect(input.value).toBe('4')
    })

    it('부모가 끝내 받아들이지 않아도 나갈 때 같은 값을 다시 알리지 않고 원래 값으로 돌아간다', () => {
      const { input, type } = start(4)
      type('7')
      fireEvent.blur(input)
      expect(onChange.mock.calls).toEqual([[7]])
      expect(input.value).toBe('4')
    })

    it('늦게 돌아온 내 값은 쓰던 글자를 지우지 않는다', () => {
      const { input, type, external } = start(4)
      type('2')
      type('12')
      external(2)
      expect(input.value).toBe('12')
      external(12)
      fireEvent.blur(input)
      expect(onChange.mock.calls).toEqual([[2], [12]])
    })

    it('아직 쓰는 중(빈칸·범위 밖)이면 글자를 남기고, 빈칸으로 나가면 바뀐 값을 보인다', () => {
      const { input, type, external } = start(4)
      type('')
      external(9)
      expect(input.value).toBe('')
      fireEvent.blur(input)
      expect(input.value).toBe('9')
      expect(onChange).not.toHaveBeenCalled()
    })

    it('밖에서 바뀐 뒤 예전에 알린 값을 다시 써도 알린다', () => {
      const { type, external } = start(4)
      type('7')
      external(5)
      type('7')
      expect(onChange.mock.calls).toEqual([[7], [7]])
    })
  })

  it('Enter로도 확정한다', () => {
    const { onChange, input, type } = setup()
    type('0')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange.mock.calls).toEqual([[2]])
    expect(input.value).toBe('2')
  })
})

describe('Checkbox · TextInput', () => {
  it('글자를 눌러도 켜고 끄며 boolean으로 알린다', () => {
    const onChange = vi.fn()
    render(
      <Checkbox checked={false} onChange={onChange}>
        카운트인
      </Checkbox>,
    )
    expect(screen.getByRole('checkbox', { name: '카운트인' })).toBeTruthy()
    fireEvent.click(screen.getByText('카운트인'))
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('Checkbox는 꺼지면 눌러도 바뀌지 않는다', () => {
    const onChange = vi.fn()
    render(
      <Checkbox checked={false} onChange={onChange} disabled>
        카운트인
      </Checkbox>,
    )
    expect(screen.getByRole<HTMLInputElement>('checkbox').disabled).toBe(true)
    fireEvent.click(screen.getByText('카운트인'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('TextInput은 값·입력 이벤트·disabled·설명 연결 등 나머지 속성을 모두 넘긴다', () => {
    const onChange = vi.fn()
    const onKeyDown = vi.fn()
    render(
      <TextInput
        type="search"
        aria-label="검색"
        aria-describedby="why"
        id="q"
        name="q"
        maxLength={5}
        value="가"
        onChange={onChange}
        onKeyDown={onKeyDown}
        disabled
        className="mine"
      />,
    )
    const input = screen.getByRole<HTMLInputElement>('searchbox', { name: '검색' })
    expect([input.id, input.name, input.maxLength, input.value, input.disabled]).toEqual(['q', 'q', 5, '가', true])
    expect(input.getAttribute('aria-describedby')).toBe('why')
    expect(input.classList.contains('mine')).toBe(true)
    fireEvent.change(input, { target: { value: '나' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect([onChange.mock.calls.length, onKeyDown.mock.calls.length]).toEqual([1, 1])
  })

  it('TextInput은 ref·속성을 넘기고 invalid를 aria-invalid로', () => {
    const ref = createRef<HTMLInputElement>()
    const { rerender } = render(<TextInput ref={ref} aria-label="제목" placeholder="방 제목" />)
    const input = screen.getByRole('textbox', { name: '제목' })
    expect(ref.current).toBe(input)
    expect(input.hasAttribute('aria-invalid')).toBe(false)
    rerender(<TextInput ref={ref} aria-label="제목" invalid />)
    expect(input.getAttribute('aria-invalid')).toBe('true')
  })
})

describe('Panel · StatusDot', () => {
  it('Panel은 태그·면·여백을 고른다', () => {
    const { container } = render(<Panel as="aside" tone="raised" padding="sm" shape="square" />)
    const panel = container.firstElementChild!
    expect(panel.tagName).toBe('ASIDE')
    expect([...panel.classList]).toEqual(expect.arrayContaining([panelStyles.panel, panelStyles.raised, panelStyles.padSm]))
    expect(panel.classList.contains(panelStyles.rounded)).toBe(false)
  })

  it('Panel tone="glass"는 표시창(어두운 유리) 면이다 — 다른 면 클래스와 같이 붙지 않는다', () => {
    const { container } = render(<Panel tone="glass" padding="none" />)
    const panel = container.firstElementChild!
    expect(panel.classList.contains(panelStyles.glass)).toBe(true)
    expect(panel.classList.contains(panelStyles.raised)).toBe(false)
    expect(panel.classList.contains(panelStyles.bg)).toBe(false)
  })

  it('StatusDot은 글자나 이름으로 뜻을 전한다', () => {
    render(
      <>
        <StatusDot status="ok">오디오 정상</StatusDot>
        <StatusDot status="bad" label="끊김" />
      </>,
    )
    expect(screen.getByText('오디오 정상').querySelector('[data-status="ok"]')).toBeTruthy()
    expect(screen.getByRole('img', { name: '끊김' })).toBeTruthy()
  })
})

describe('Popover', () => {
  function Harness({ onOpenChange = () => {} }: { onOpenChange?: (open: boolean) => void }) {
    const [open, setOpen] = useState(false)
    const change = (next: boolean) => {
      onOpenChange(next)
      setOpen(next)
    }
    return (
      <>
        <Popover open={open} onOpenChange={change} label="참여 요청" trigger={(p) => <UiButton {...p}>요청 1</UiButton>}>
          <button onClick={() => change(false)}>받기</button>
        </Popover>
        <p>바깥 글</p>
        <button>바깥 버튼</button>
      </>
    )
  }
  const trigger = () => screen.getByRole('button', { name: '요청 1' })
  const dialog = () => screen.queryByRole('dialog', { name: '참여 요청' })
  const open = () => {
    trigger().focus()
    fireEvent.click(trigger())
  }

  it('열면 aria가 이어지고 팝업으로 포커스가 간다', () => {
    render(<Harness />)
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(trigger().getAttribute('aria-haspopup')).toBe('dialog')
    open()
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    expect(trigger().getAttribute('aria-controls')).toBe(dialog()!.id)
    expect(document.activeElement).toBe(dialog())
  })

  it('Esc로 닫고 버튼으로 포커스가 돌아간다', () => {
    render(<Harness />)
    open()
    screen.getByRole('button', { name: '받기' }).focus()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('한글 조합 중의 Esc는 닫지 않는다', () => {
    render(<Harness />)
    open()
    fireEvent.keyDown(dialog()!, { key: 'Escape', isComposing: true })
    expect(dialog()).not.toBeNull()
  })

  it('안의 버튼으로 닫아도, 여는 버튼을 다시 눌러도 닫히고 포커스가 돌아간다', () => {
    render(<Harness />)
    open()
    const accept = screen.getByRole('button', { name: '받기' })
    accept.focus()
    fireEvent.click(accept)
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(trigger())
    open()
    fireEvent.pointerDown(trigger())
    fireEvent.click(trigger())
    expect(dialog()).toBeNull()
  })

  it('바깥을 누르면 닫힌다, 안을 누르면 그대로', () => {
    render(<Harness />)
    open()
    fireEvent.pointerDown(screen.getByRole('button', { name: '받기' }))
    expect(dialog()).not.toBeNull()
    fireEvent.pointerDown(screen.getByText('바깥 글'))
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('바깥 빈 곳을 눌러 포커스가 body로 빠지면 버튼으로 되돌린다', () => {
    vi.useFakeTimers()
    try {
      render(<Harness />)
      open()
      fireEvent.pointerDown(screen.getByText('바깥 글'))
      ;(document.activeElement as HTMLElement).blur() // 브라우저의 mousedown 기본 동작
      expect(document.activeElement).toBe(document.body)
      act(() => void vi.runAllTimers())
      expect(document.activeElement).toBe(trigger())
    } finally {
      vi.useRealTimers()
    }
  })

  it('Tab으로 나가면 닫히고, 옮겨 간 포커스를 빼앗지 않는다', () => {
    render(<Harness />)
    open()
    act(() => screen.getByRole('button', { name: '바깥 버튼' }).focus())
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '바깥 버튼' }))
  })

  it('Tab으로 나가는 blur(브라우저는 그 사이 포커스를 body에 둔다)에 닫혀도 버튼으로 되돌리지 않는다', () => {
    vi.useFakeTimers()
    try {
      render(<Harness />)
      open()
      const inner = screen.getByRole('button', { name: '받기' })
      const outside = screen.getByRole('button', { name: '바깥 버튼' })
      inner.focus()
      // 실제 브라우저의 순서: 포커스가 빠진 뒤(body) 옮겨 갈 곳을 relatedTarget으로 알리는 blur, 그다음에 새 자리의 focus
      act(() => {
        inner.blur()
        fireEvent.blur(inner, { relatedTarget: outside })
      })
      expect(dialog()).toBeNull()
      expect(document.activeElement).toBe(document.body)
      act(() => {
        outside.focus()
        vi.runAllTimers()
      })
      expect(document.activeElement).toBe(outside)
    } finally {
      vi.useRealTimers()
    }
  })

  it('Tab으로 나가는 닫기를 거절하면 그 표시가 남지 않는다 — 나중에 닫을 때 포커스를 잃었으면 버튼으로 돌아간다(P2-40 ③)', () => {
    vi.useFakeTimers()
    try {
      const view = (isOpen: boolean) => (
        <>
          <Popover open={isOpen} onOpenChange={() => {}} label="참여 요청" trigger={(p) => <UiButton {...p}>요청 1</UiButton>}>
            <button>받기</button>
          </Popover>
          <button>바깥 버튼</button>
        </>
      )
      const { rerender } = render(view(true))
      const outside = screen.getByRole('button', { name: '바깥 버튼' })
      // Tab으로 나감 → 닫기 요청을 쓰는 쪽이 거절해 열린 채로 남는다
      act(() => {
        outside.focus()
        vi.runAllTimers()
      })
      expect(dialog()).not.toBeNull()
      // 그 뒤 포커스가 갈 곳을 잃은 채로 밖에서 닫으면 버튼으로 돌아간다(남은 표시가 있으면 Tab으로 나간 것으로 보고 그대로 둔다)
      act(() => outside.blur())
      rerender(view(false))
      expect(document.activeElement).toBe(trigger())
    } finally {
      vi.useRealTimers()
    }
  })

  it('내용 크기 변화(ResizeObserver)는 콜백 안에서 재지 않고 다음 프레임에 잰다, 닫으면 예약한 프레임을 취소한다(P2-36 ①)', () => {
    // 콜백 안에서 밀거나 뒤집으면 넘침이 바뀌어 WebKit이 "ResizeObserver loop" 오류를 낸다
    const frames = new Map<number, () => void>()
    let frameId = 0
    const callbacks: (() => void)[] = []
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => (frames.set(++frameId, run), frameId))
    vi.stubGlobal('cancelAnimationFrame', (id: number) => void frames.delete(id))
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly run: () => void) {}
        observe() {
          callbacks.push(this.run)
        }
        disconnect() {}
      },
    )
    const measured: Element[] = []
    const rect = Element.prototype.getBoundingClientRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      measured.push(this)
      return rect.call(this)
    })
    try {
      const view = (isOpen: boolean) => (
        <Popover open={isOpen} onOpenChange={() => {}} label="참여 요청" trigger={(p) => <UiButton {...p}>요청 1</UiButton>}>
          <button>받기</button>
        </Popover>
      )
      const { rerender } = render(view(true))
      const panel = dialog()!
      const panelMeasures = () => measured.filter((el) => el === panel).length
      // 열 때는 바로 잰다(첫 그리기에 자리가 맞다)
      expect(panelMeasures()).toBe(1)
      expect(callbacks).toHaveLength(1)
      act(() => callbacks[0]())
      expect(panelMeasures(), '콜백 안에서는 재지 않는다').toBe(1)
      expect(frames.size).toBe(1)
      act(() => {
        const due = [...frames.values()]
        frames.clear()
        due.forEach((run) => run())
      })
      expect(panelMeasures(), '다음 프레임에 잰다').toBe(2)
      // 프레임을 예약한 채 닫으면 취소된다
      act(() => callbacks[0]())
      expect(frames.size).toBe(1)
      rerender(view(false))
      expect(frames.size).toBe(0)
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('여는 버튼의 mousedown은 열린 동안만 막는다(포커스를 팝업에 둔다)', () => {
    render(<Harness />)
    const press = (el: Element) => {
      const e = createEvent.mouseDown(el)
      fireEvent(el, e)
      return e.defaultPrevented
    }
    expect(press(trigger())).toBe(false)
    open()
    expect(press(trigger())).toBe(true)
    expect(press(screen.getByRole('button', { name: '받기' }))).toBe(false)
  })

  describe('안쪽 버튼이 꺼지거나 사라져 포커스가 body로 빠졌을 때', () => {
    const lose = () => {
      open()
      screen.getByRole('button', { name: '받기' }).focus()
      act(() => (document.activeElement as HTMLElement).blur())
      expect(document.activeElement).toBe(document.body)
    }

    it('Esc로 닫히고 버튼으로 돌아간다(조합 중 Esc는 제외)', () => {
      render(<Harness />)
      lose()
      fireEvent.keyDown(document.body, { key: 'Escape', isComposing: true })
      expect(dialog()).not.toBeNull()
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(dialog()).toBeNull()
      expect(document.activeElement).toBe(trigger())
    })

    it('밖에서 닫아도 버튼으로 돌아간다', () => {
      const view = (isOpen: boolean) => (
        <Popover open={isOpen} onOpenChange={() => {}} label="참여 요청" trigger={(p) => <UiButton {...p}>요청 1</UiButton>}>
          <button>받기</button>
        </Popover>
      )
      const { rerender } = render(view(true))
      act(() => (document.activeElement as HTMLElement).blur())
      rerender(view(false))
      expect(document.activeElement).toBe(trigger())
    })

    it('바깥 모달보다 먼저 팝업만 닫고, 팝업 위에 뜬 모달이 있으면 모달 것이다', () => {
      const onOuter = vi.fn()
      const { rerender } = render(
        <Dialog title="바깥" onClose={onOuter}>
          <Harness />
        </Dialog>,
      )
      lose()
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(dialog()).toBeNull()
      expect(onOuter).not.toHaveBeenCalled()
      fireEvent.keyDown(document.body, { key: 'Escape' }) // 닫힌 뒤에는 모달 것
      expect(onOuter).toHaveBeenCalledTimes(1)

      const onTop = vi.fn()
      rerender(
        <>
          <Harness />
          <div />
        </>,
      )
      open()
      rerender(
        <>
          <Harness />
          <Dialog title="위" onClose={onTop}>
            x
          </Dialog>
        </>,
      )
      // 모달이 포커스를 가져가며 팝업은 이미 닫혔다(포커스가 나감)
      expect(dialog()).toBeNull()
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(onTop).toHaveBeenCalledTimes(1)
    })

    it('팝업이 열린 채 위에 모달이 있으면 Esc를 가로채지 않는다', () => {
      const onClose = vi.fn()
      const onOpenChange = vi.fn()
      const view = (modal: boolean) => (
        <>
          <Popover open onOpenChange={onOpenChange} label="참여 요청" trigger={(p) => <UiButton {...p}>요청 1</UiButton>}>
            x
          </Popover>
          {modal && (
            <Dialog title="위" onClose={onClose}>
              y
            </Dialog>
          )}
        </>
      )
      const { rerender } = render(view(false))
      rerender(view(true))
      onOpenChange.mockReset()
      act(() => (document.activeElement as HTMLElement).blur())
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(onOpenChange).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('나중에 열린 팝업이 닫히면 먼저 열린 것이 Esc를 받는다', () => {
      const first = vi.fn()
      const view = (second: boolean) => (
        <>
          <Popover open onOpenChange={first} label="하나" trigger={(p) => <UiButton {...p}>1</UiButton>}>
            x
          </Popover>
          <Popover open={second} onOpenChange={() => {}} label="둘" trigger={(p) => <UiButton {...p}>2</UiButton>}>
            y
          </Popover>
        </>
      )
      const { rerender } = render(view(true))
      rerender(view(false))
      act(() => (document.activeElement as HTMLElement).blur())
      first.mockReset()
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(first.mock.calls).toEqual([[false]])
    })

    it('팝업이 둘이면 나중에 열린 것만 닫는다', () => {
      const first = vi.fn()
      const second = vi.fn()
      render(
        <>
          <Popover open onOpenChange={first} label="하나" trigger={(p) => <UiButton {...p}>1</UiButton>}>
            x
          </Popover>
          <Popover open onOpenChange={second} label="둘" trigger={(p) => <UiButton {...p}>2</UiButton>}>
            y
          </Popover>
        </>,
      )
      act(() => (document.activeElement as HTMLElement).blur())
      first.mockReset()
      second.mockReset()
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect([first.mock.calls.length, second.mock.calls]).toEqual([0, [[false]]])
    })
  })

  it('포커스가 다른 조작 요소에 있을 때의 Esc는 건드리지 않는다', () => {
    const onOpenChange = vi.fn()
    render(
      <>
        <Popover open onOpenChange={onOpenChange} label="p" trigger={(p) => <UiButton {...p}>t</UiButton>}>
          x
        </Popover>
        <button>밖</button>
      </>,
    )
    act(() => screen.getByRole('button', { name: '밖' }).focus())
    onOpenChange.mockReset()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('포커스가 다른 조작 요소에 있으면 닫혀도 빼앗지 않는다', () => {
    const view = (isOpen: boolean) => (
      <>
        <Popover open={isOpen} onOpenChange={() => {}} label="p" trigger={(p) => <UiButton {...p}>t</UiButton>}>
          x
        </Popover>
        <button>밖</button>
      </>
    )
    const { rerender } = render(view(true))
    const outside = screen.getByRole('button', { name: '밖' })
    act(() => outside.focus())
    // React가 커밋 뒤 포커스를 되살려 결과만으로는 모른다 — 버튼에 포커스를 준 적이 있는지 본다
    const steal = vi.spyOn(screen.getByRole('button', { name: 't' }), 'focus')
    rerender(view(false))
    expect(document.activeElement).toBe(outside)
    expect(steal).not.toHaveBeenCalled()
  })

  it.each([
    ['StrictMode', StrictMode],
    ['일반', ({ children }: { children: React.ReactNode }) => <>{children}</>],
  ] as const)('안쪽 autoFocus를 지킨다 (%s)', (_, Wrapper) => {
    const view = (isOpen: boolean) => (
      <Wrapper>
        <Popover open={isOpen} onOpenChange={() => {}} label="p" trigger={(p) => <UiButton {...p}>t</UiButton>}>
          <TextInput aria-label="이름" autoFocus />
        </Popover>
      </Wrapper>
    )
    const { rerender } = render(view(false))
    rerender(view(true))
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '이름' }))
  })

  it('바깥이 이벤트 전파를 막아도 누르면 닫힌다', () => {
    render(
      <>
        <Harness />
        <div ref={(el) => el?.addEventListener('pointerdown', (e) => e.stopPropagation())}>
          막는 곳
        </div>
      </>,
    )
    open()
    fireEvent.pointerDown(screen.getByText('막는 곳'))
    expect(dialog()).toBeNull()
  })

  it('닫히거나 사라지면 document·window 리스너를 모두 푼다', () => {
    const targets = [document, window]
    const spies = targets.map((t) => ({ add: vi.spyOn(t, 'addEventListener'), remove: vi.spyOn(t, 'removeEventListener') }))
    /** 달려 있는 리스너 수(같은 종류·함수·옵션으로 푼 것만 뺀다) */
    const live = (i: number, type: string) =>
      spies[i].add.mock.calls.filter(
        (add) => add[0] === type && !spies[i].remove.mock.calls.some((r) => r[0] === type && r[1] === add[1] && r[2] === add[2]),
      ).length
    const counts = () => [live(0, 'pointerdown'), live(0, 'keydown'), live(1, 'resize')]
    try {
      const view = (isOpen: boolean) => (
        <Popover open={isOpen} onOpenChange={() => {}} label="p" trigger={(p) => <UiButton {...p}>t</UiButton>}>
          x
        </Popover>
      )
      const { rerender, unmount } = render(view(false))
      expect(counts()).toEqual([0, 0, 0])
      rerender(view(true))
      expect(counts()).toEqual([1, 1, 1])
      rerender(view(false))
      expect(counts()).toEqual([0, 0, 0])
      rerender(view(true))
      unmount()
      expect(counts()).toEqual([0, 0, 0])
    } finally {
      spies.forEach(({ add, remove }) => {
        add.mockRestore()
        remove.mockRestore()
      })
    }
  })

  it('가로로 화면 밖이면 안쪽으로 밀고, 창이 넓어지면 되돌린다', () => {
    let rect = { left: 900, right: 1120 }
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => rect as DOMRect)
    const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1024)
    try {
      render(<Harness />)
      open()
      expect(dialog()!.style.transform).toBe('translateX(-104px)')
      width.mockReturnValue(1280)
      fireEvent(window, new Event('resize'))
      expect(dialog()!.style.transform).toBe('')
      rect = { left: -50, right: 170 }
      fireEvent(window, new Event('resize'))
      expect(dialog()!.style.transform).toBe('translateX(58px)')
    } finally {
      spy.mockRestore()
      width.mockRestore()
    }
  })

  it('모달 안에서는 Esc가 팝업만 닫는다', () => {
    const onClose = vi.fn()
    render(
      <Dialog title="모달" onClose={onClose}>
        <Harness />
      </Dialog>,
    )
    open()
    fireEvent.keyDown(dialog()!, { key: 'Escape' })
    expect(dialog()).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('UiButton 크기·강조', () => {
  it('xs 크기와 accent 모양을 고른다, IconButton은 md만 큰 아이콘', () => {
    render(
      <>
        <UiButton size="xs" variant="accent">
          음소거
        </UiButton>
        <IconButton size="xs" icon="more" aria-label="메뉴" />
        <IconButton icon="settings" aria-label="설정" />
      </>,
    )
    const small = screen.getByRole('button', { name: '음소거' })
    expect(small.classList.contains(buttonStyles.xs)).toBe(true)
    expect(small.classList.contains(buttonStyles.accent)).toBe(true)
    expect(screen.getByRole('button', { name: '메뉴' }).querySelector('svg')!.getAttribute('width')).toBe('16')
    expect(screen.getByRole('button', { name: '설정' }).querySelector('svg')!.getAttribute('width')).toBe('20')
  })
})

describe('uiButtonClass (버튼 모양 링크)', () => {
  it('링크에 걸면 UiButton과 같은 클래스가 붙고 링크는 링크로 남는다', () => {
    render(
      <>
        <UiButton variant="primary" size="sm" touch className="mine">
          버튼
        </UiButton>
        <a href="/rooms" className={uiButtonClass({ variant: 'primary', size: 'sm', touch: true }, 'mine')}>
          링크
        </a>
        <a href="/auth" className={uiButtonClass()}>
          기본
        </a>
      </>,
    )
    const link = screen.getByRole('link', { name: '링크' })
    expect(link.className).toBe(screen.getByRole('button', { name: '버튼' }).className)
    expect([...link.classList]).toEqual(expect.arrayContaining([buttonStyles.button, buttonStyles.primary, buttonStyles.sm, buttonStyles.touch, 'mine']))
    expect(link.getAttribute('href')).toBe('/rooms')
    // 기본값은 UiButton과 같은 secondary md
    const plain = screen.getByRole('link', { name: '기본' })
    expect(plain.classList.contains(buttonStyles.secondary)).toBe(true)
    expect([buttonStyles.sm, buttonStyles.xs, buttonStyles.touch].some((c) => plain.classList.contains(c))).toBe(false)
  })
})

describe('ScrollRow', () => {
  /** jsdom은 배치를 계산하지 않는다 — 줄의 보이는 폭 100, 내용 폭 300, 항목은 60씩 */
  let width = 100
  const observers: Array<() => void> = []
  /** 폭을 보고 있는 요소 */
  const observed: Element[] = []
  /** 예약된 다음 프레임 일 */
  const frames = new Map<number, () => void>()
  let frameId = 0
  /** 폭이 바뀌었다고 알리고 다음 프레임까지 돌린다 */
  const resize = () =>
    act(() => {
      observers.forEach((run) => run())
      const due = [...frames.values()]
      frames.clear()
      due.forEach((run) => run())
    })
  let disconnected = 0
  beforeEach(() => {
    width = 100
    observers.length = 0
    observed.length = 0
    disconnected = 0
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(300)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(60)
    vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
      return Number(this.dataset.index ?? 0) * 60
    })
    frames.clear()
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => {
      frames.set(++frameId, run)
      return frameId
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => void frames.delete(id))
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly run: () => void) {}
        observe(el: Element) {
          observed.push(el)
          if (!observers.includes(this.run)) observers.push(this.run)
        }
        disconnect() {
          disconnected++
        }
      },
    )
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const items = (pressed: number) =>
    [0, 1, 2, 3, 4].map((i) => (
      <button key={i} data-index={i} aria-pressed={i === pressed}>
        항목 {i}
      </button>
    ))
  const row = () => screen.getByRole('group', { name: '줄' })
  const scrollTo = (left: number) => {
    row().scrollLeft = left
    fireEvent.scroll(row())
  }
  const more = () => [row().hasAttribute('data-more-start'), row().hasAttribute('data-more-end')]

  it('가려진 것이 있는 쪽에만 표시를 단다 — 밀면 따라 바뀐다', () => {
    render(
      <ScrollRow role="group" aria-label="줄" current="0">
        {items(0)}
      </ScrollRow>,
    )
    expect(more()).toEqual([false, true])
    scrollTo(80)
    expect(more()).toEqual([true, true])
    scrollTo(200)
    expect(more()).toEqual([true, false])
  })

  it('폭이 넉넉하면 표시가 없다', () => {
    width = 300
    render(
      <ScrollRow role="group" aria-label="줄">
        {items(0)}
      </ScrollRow>,
    )
    expect(more()).toEqual([false, false])
  })

  it('고른 항목이 바뀌면 흐림(28px) 안쪽까지 들여온다 — 오른쪽·왼쪽, 보이는 항목은 그대로', () => {
    const { rerender } = render(
      <ScrollRow role="group" aria-label="줄" current="0">
        {items(0)}
      </ScrollRow>,
    )
    expect(row().scrollLeft).toBe(0)
    // 항목 3(180~240): 오른쪽 끝 + 28이 보이는 폭 끝에
    rerender(
      <ScrollRow role="group" aria-label="줄" current="3">
        {items(3)}
      </ScrollRow>,
    )
    expect(row().scrollLeft).toBe(240 + 28 - 100)
    expect(more()).toEqual([true, true])
    // 항목 1(60~120): 왼쪽 끝 − 28까지
    rerender(
      <ScrollRow role="group" aria-label="줄" current="1">
        {items(1)}
      </ScrollRow>,
    )
    expect(row().scrollLeft).toBe(60 - 28)
  })

  it.each(['aria-current', 'aria-selected'] as const)('%s로 고른 항목도 들여온다(메뉴·탭)', (attr) => {
    const value = attr === 'aria-current' ? 'page' : 'true'
    render(
      <ScrollRow role="group" aria-label="줄" current="3">
        <button data-index={0}>항목 0</button>
        <button data-index={3} {...{ [attr]: value }}>
          항목 3
        </button>
      </ScrollRow>,
    )
    expect(row().scrollLeft).toBe(240 + 28 - 100)
  })

  it('마우스·터치로 누르며 옮겨 간 포커스에는 밀지 않는다 — 누르는 사이에 줄이 움직이면 누름이 사라진다', () => {
    render(
      <ScrollRow role="group" aria-label="줄" current="0">
        {items(0)}
      </ScrollRow>,
    )
    const partly = screen.getByRole('button', { name: '항목 1' }) // 60~120, 보이는 폭 100
    fireEvent.pointerDown(partly)
    fireEvent.focus(partly)
    expect(row().scrollLeft).toBe(0)
    fireEvent.pointerUp(partly)
    // 그 뒤 키보드로 옮긴 포커스는 다시 들여온다
    fireEvent.keyDown(partly, { key: 'Tab' })
    fireEvent.focus(screen.getByRole('button', { name: '항목 2' }))
    expect(row().scrollLeft).toBe(180 + 28 - 100)
  })

  it('줄과 항목의 폭을 모두 본다(글꼴이 늦게 와 항목만 넓어져도 고른 항목을 다시 들여온다)', () => {
    render(
      <ScrollRow role="group" aria-label="줄" current="0">
        {items(0)}
      </ScrollRow>,
    )
    expect(observed).toEqual([row(), ...row().children])
  })

  describe('사용자가 건드린 줄은 폭이 바뀌어도 움직이지 않는다 (#277 리뷰 M-1)', () => {
    const show = (pressed: number) => (
      <ScrollRow role="group" aria-label="줄" current={String(pressed)}>
        {items(pressed)}
      </ScrollRow>
    )
    const press = (pointerType = 'mouse') => fireEvent.pointerDown(screen.getByRole('button', { name: '항목 4' }), { pointerType })
    const AT_3 = 240 + 28 - 100
    afterEach(() => {
      vi.useRealTimers()
    })

    it('민 뒤에는 그 자리에 둔다. 고른 항목이 바뀌면 다시 들여온다', () => {
      width = 150 // 항목(60)과 양쪽 흐림(28×2)이 함께 들어가는 폭
      const { rerender } = render(show(0))
      scrollTo(120)
      resize()
      expect(row().scrollLeft).toBe(120)
      rerender(show(3))
      scrollTo(120) // 우리가 민 자리의 scroll 이벤트는 사용자가 민 것이 아니다
      width = 100
      resize()
      expect(row().scrollLeft, '다시 건드리기 전에는 폭 변화를 따라간다').toBe(240 + 28 - 100)
    })

    // 전체 화면 캡처의 임시 배치·회전했다 되돌리기 — 예전에는 좁을 때 민 만큼 끝 쪽에 남았다(auth-profile 휴대폰 시각 비교)
    it('잠깐 좁아졌다 돌아오면 고른 항목을 지금 폭에서 고른 것과 같은 자리로 돌아온다', () => {
      width = 300
      render(show(2)) // 항목 2(120~180)는 다 보인다
      expect(row().scrollLeft).toBe(0)
      width = 100
      resize()
      expect(row().scrollLeft).toBe(180 + 28 - 100)
      scrollTo(180 + 28 - 100) // 우리가 민 자리의 scroll 이벤트
      width = 300
      resize()
      expect(row().scrollLeft).toBe(0)
    })

    it('1px 차이(반올림)는 민 것이 아니다', () => {
      render(show(3))
      scrollTo(AT_3 - 1)
      row().scrollLeft = 0
      resize()
      expect(row().scrollLeft).toBe(AT_3)
    })

    it('내용이 좁아져 브라우저가 끝에 맞춘 것은 민 것이 아니다', () => {
      render(show(3))
      vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(230)
      scrollTo(130) // 새 끝(230 − 100)
      vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(300)
      resize()
      expect(row().scrollLeft).toBe(AT_3)
    })

    it('누르는 동안과 누른 뒤에는 폭 변화를 따라가지 않고, 키보드 포커스가 오면 다시 따라간다', () => {
      render(show(3))
      press()
      row().scrollLeft = 0
      resize()
      expect(row().scrollLeft).toBe(0)
      fireEvent.pointerUp(window)
      resize()
      expect(row().scrollLeft).toBe(0)
      fireEvent.keyDown(document.body, { key: 'Tab' })
      fireEvent.focus(screen.getByRole('button', { name: '항목 2' }))
      expect(row().scrollLeft).toBe(180 + 28 - 100)
      resize()
      expect(row().scrollLeft).toBe(AT_3)
    })

    it('누르는 동안에는 키보드 포커스에도 움직이지 않는다', () => {
      render(show(0))
      press()
      fireEvent.keyDown(document.body, { key: 'Tab' })
      fireEvent.focus(screen.getByRole('button', { name: '항목 2' }))
      expect(row().scrollLeft).toBe(0)
    })

    it('누르는 동안 고른 항목이 바뀌면 손을 떼고 누름이 끝난 뒤에 들여온다', () => {
      vi.useFakeTimers()
      const { rerender } = render(show(0))
      press()
      rerender(show(3))
      expect(row().scrollLeft).toBe(0)
      fireEvent.pointerUp(window)
      act(() => vi.advanceTimersByTime(PRESS_SETTLE_MS - 1))
      expect(row().scrollLeft).toBe(0)
      act(() => vi.advanceTimersByTime(1))
      expect(row().scrollLeft).toBe(AT_3)
    })

    it('미뤄 둔 사이에 다시 누르면 더 미루고, 바뀐 것이 없으면 떼어도 움직이지 않는다', () => {
      vi.useFakeTimers()
      const { rerender } = render(show(0))
      press()
      rerender(show(3))
      fireEvent.pointerUp(window)
      press()
      act(() => vi.advanceTimersByTime(PRESS_SETTLE_MS * 2))
      expect(row().scrollLeft).toBe(0)
      fireEvent.pointerUp(window)
      act(() => vi.advanceTimersByTime(PRESS_SETTLE_MS))
      expect(row().scrollLeft).toBe(AT_3)
      row().scrollLeft = 0
      press()
      fireEvent.pointerUp(window)
      act(() => vi.advanceTimersByTime(PRESS_SETTLE_MS * 2))
      expect(row().scrollLeft).toBe(0)
    })

    it.each([
      ['mouse', 'pointerCancel', true],
      ['touch', 'pointerCancel', false],
      ['touch', 'touchEnd', true],
      ['touch', 'touchCancel', true],
    ] as const)('%s의 %s: 뗀 것으로 봄 = %s (터치로 밀면 손가락이 닿은 채 pointercancel이 온다)', (pointerType, event, released) => {
      vi.useFakeTimers()
      const { rerender } = render(show(0))
      press(pointerType)
      // jsdom의 이벤트에는 pointerType이 없다
      fireEvent(window, Object.defineProperty(createEvent[event](window), 'pointerType', { value: pointerType }))
      rerender(show(3))
      expect(row().scrollLeft).toBe(released ? AT_3 : 0)
    })

    it('화면에서 내려가면 미뤄 둔 것도 하지 않는다', () => {
      vi.useFakeTimers()
      const { rerender, unmount } = render(show(0))
      press()
      rerender(show(3))
      fireEvent.pointerUp(window)
      unmount()
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  it('화면에서 내려가면 폭 변화를 더 보지 않는다', () => {
    const { unmount } = render(
      <ScrollRow role="group" aria-label="줄" current="0">
        {items(0)}
      </ScrollRow>,
    )
    expect(observers).toHaveLength(1)
    expect(disconnected).toBe(0)
    // 폭 변화를 알린 직후 내려가면 예약한 일도 취소한다
    observers.forEach((run) => run())
    expect(frames.size).toBe(1)
    unmount()
    expect(disconnected).toBe(1)
    expect(frames.size).toBe(0)
  })

  it('키보드로 포커스가 간 항목을 들여온다 — 맨 앞 항목은 0까지', () => {
    render(
      <ScrollRow role="group" aria-label="줄" current="0">
        {items(0)}
      </ScrollRow>,
    )
    fireEvent.keyDown(document.body, { key: 'Tab' })
    fireEvent.focus(screen.getByRole('button', { name: '항목 4' }))
    expect(row().scrollLeft).toBe(300 + 28 - 100)
    fireEvent.focus(screen.getByRole('button', { name: '항목 0' }))
    expect(row().scrollLeft).toBe(0)
  })

  it('줄의 폭이 바뀌면(화면 회전) 고른 항목을 다시 들여오고 표시를 다시 잰다', () => {
    width = 300
    render(
      <ScrollRow role="group" aria-label="줄" current="3">
        {items(3)}
      </ScrollRow>,
    )
    expect(row().scrollLeft).toBe(0)
    width = 100
    resize()
    expect(row().scrollLeft).toBe(240 + 28 - 100)
    expect(more()).toEqual([true, true])
  })

  it('포커스가 줄 안에 있으면 폭이 바뀔 때 고른 항목이 아니라 포커스가 있는 항목을 지킨다', () => {
    width = 150 // 항목(60)과 양쪽 흐림(28×2)이 함께 들어가는 폭
    render(
      <ScrollRow role="group" aria-label="줄" current="0">
        {items(0)}
      </ScrollRow>,
    )
    const focused = screen.getByRole('button', { name: '항목 3' })
    fireEvent.keyDown(document.body, { key: 'Tab' })
    act(() => focused.focus())
    expect(row().scrollLeft).toBe(240 + 28 - 150)
    resize()
    expect(row().scrollLeft).toBe(240 + 28 - 150)
    // 포커스가 줄 밖으로 나가면 다시 고른 항목(항목 0)을 들여온다
    act(() => focused.blur())
    resize()
    expect(row().scrollLeft).toBe(0)
  })

  it('as로 목록(ul)을 그리고, 쓰는 쪽의 onScroll·onFocus·클래스도 그대로 불린다', () => {
    const onScroll = vi.fn()
    const onFocus = vi.fn()
    render(
      <ScrollRow as="ul" className="mine" aria-label="목록" onScroll={onScroll} onFocus={onFocus}>
        <li>
          <a href="/x">링크</a>
        </li>
      </ScrollRow>,
    )
    const list = screen.getByRole('list', { name: '목록' })
    expect(list.tagName).toBe('UL')
    expect(list.classList.contains('mine')).toBe(true)
    fireEvent.scroll(list)
    fireEvent.focus(screen.getByRole('link', { name: '링크' }))
    expect(onScroll).toHaveBeenCalledTimes(1)
    expect(onFocus).toHaveBeenCalledTimes(1)
  })
})

describe('Tag', () => {
  it('기본은 neutral, accent만 강조 클래스가 붙고 나머지 속성을 넘긴다', () => {
    render(
      <>
        <Tag className="mine" title="태그">
          초보환영
        </Tag>
        <Tag tone="accent">Standard</Tag>
      </>,
    )
    const neutral = screen.getByText('초보환영')
    expect(neutral.tagName).toBe('SPAN')
    expect([...neutral.classList]).toEqual(expect.arrayContaining([tagStyles.tag, 'mine']))
    expect(neutral.classList.contains(tagStyles.accent)).toBe(false)
    expect(neutral.getAttribute('title')).toBe('태그')
    expect(screen.getByText('Standard').classList.contains(tagStyles.accent)).toBe(true)
  })
})

describe('Select', () => {
  const OPTIONS = [
    { value: 'wav24', label: 'WAV 24비트', title: '바로 열립니다' },
    { value: 'flac', label: 'FLAC', title: '무손실 압축' },
  ] as const

  it('네이티브 select — 이름·값·목록, 고른 값의 설명이 도움말이고 목록의 값으로 알린다', () => {
    const onChange = vi.fn()
    render(<Select label="파일 형식" value="wav24" onChange={onChange} options={OPTIONS} />)
    const select = screen.getByRole('combobox', { name: '파일 형식' }) as HTMLSelectElement
    expect(select.value).toBe('wav24')
    expect(select.title).toBe('바로 열립니다')
    expect(Array.from(select.options).map((o) => o.text)).toEqual(['WAV 24비트', 'FLAC'])
    fireEvent.change(select, { target: { value: 'flac' } })
    expect(onChange).toHaveBeenCalledWith('flac')
  })

  it('disabled를 넘긴다', () => {
    render(<Select label="파일 형식" value="flac" onChange={() => {}} options={OPTIONS} disabled />)
    expect((screen.getByRole('combobox', { name: '파일 형식' }) as HTMLSelectElement).disabled).toBe(true)
  })
})

describe('Notice', () => {
  it('글과 버튼을 그리고 역할·이름·나머지 속성을 넘긴다. 역할을 안 주면 읽어 주는 영역이 아니다', () => {
    const onClose = vi.fn()
    render(
      <>
        <Notice tone="bad" role="alert" data-testid="failed" actions={<button onClick={onClose}>닫기</button>}>
          연결하지 못했습니다
        </Notice>
        <Notice role="alertdialog" aria-label="확인">
          내릴까요?
        </Notice>
        <Notice data-testid="plain">승인이 필요합니다</Notice>
      </>,
    )
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe('연결하지 못했습니다닫기')
    expect(alert.dataset.tone).toBe('bad')
    expect(alert.dataset.testid).toBe('failed')
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('alertdialog', { name: '확인' }).textContent).toBe('내릴까요?')
    expect(screen.getByTestId('plain').getAttribute('role')).toBeNull()
    expect(screen.getByTestId('plain').dataset.tone).toBe('info')
  })

  it('아이콘은 장식이다(뜻은 글이 준다)', () => {
    render(<Notice tone="warn">주의</Notice>)
    expect(screen.queryByRole('img')).toBeNull()
  })
})

describe('touch (좁은 화면에서 누르는 자리 키우기)', () => {
  it('UiButton·IconButton·TextInput·가로 Slider에 touch 변형 클래스가 붙고, 안 주면 붙지 않는다', () => {
    render(
      <>
        <UiButton touch>음소거</UiButton>
        <UiButton>보통</UiButton>
        <IconButton touch icon="send" aria-label="전송" />
        <TextInput touch aria-label="메시지" />
        <TextInput aria-label="보통 입력" />
        <Slider touch label="음량" value={0.5} onChange={() => {}} />
        <Slider touch label="세로" orientation="vertical" value={0.5} onChange={() => {}} />
      </>,
    )
    expect(screen.getByRole('button', { name: '음소거' }).classList.contains(buttonStyles.touch)).toBe(true)
    expect(screen.getByRole('button', { name: '보통' }).classList.contains(buttonStyles.touch)).toBe(false)
    expect(screen.getByRole('button', { name: '전송' }).classList.contains(buttonStyles.touch)).toBe(true)
    expect(screen.getByRole('textbox', { name: '메시지' }).classList.contains(fieldStyles.touch)).toBe(true)
    expect(screen.getByRole('textbox', { name: '보통 입력' }).classList.contains(fieldStyles.touch)).toBe(false)
    expect(screen.getByRole('slider', { name: '음량' }).parentElement!.classList.contains(sliderStyles.touch)).toBe(true)
    // 세로 페이더는 데스크톱 앱 전용이라 키우지 않는다
    expect(screen.getByRole('slider', { name: '세로' }).parentElement!.classList.contains(sliderStyles.touch)).toBe(false)
  })

  it('Tabs에 touch를 주면 탭마다 붙고, 안 주면 붙지 않는다', () => {
    const items = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]
    const touched = (touch?: boolean) => {
      const { unmount } = render(<Tabs touch={touch} idBase="t" label="탭" items={items} value="a" onChange={() => {}} />)
      const has = screen.getAllByRole('tab').map((t) => t.classList.contains(tabsStyles.touch))
      unmount()
      return has
    }
    expect(touched(true)).toEqual([true, true])
    expect(touched()).toEqual([false, false])
  })

  it('core 입구는 전체 입구와 같은 부품을 내보낸다(첫 화면용 부분 집합)', async () => {
    const core = await import('./core')
    const all = await import('./index')
    for (const name of Object.keys(core) as (keyof typeof core)[]) expect(all[name]).toBe(core[name])
    expect('Popover' in core).toBe(false)
    expect('Tabs' in core).toBe(false)
  })
})

describe('Dialog', () => {
  function Opener({ onClose }: { onClose?: () => void }) {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          열기
        </button>
        <button type="button">바깥 버튼</button>
        {open && (
          <Dialog
            title="방 정보"
            description="이 방에 대한 설명"
            onClose={() => {
              onClose?.()
              setOpen(false)
            }}
            footer={<button type="button">저장</button>}
          >
            <button type="button">안쪽 버튼</button>
          </Dialog>
        )}
      </>
    )
  }
  const open = () => {
    const opener = screen.getByRole('button', { name: '열기' })
    opener.focus()
    fireEvent.click(opener)
    return screen.getByRole('dialog', { name: '방 정보' })
  }

  it('제목이 이름, 설명이 설명이 되고(aria), 모달이다. 설명이 없으면 aria-describedby도 없다', () => {
    render(<Opener />)
    const dialog = open()
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)!.textContent).toBe('이 방에 대한 설명')
    expect(screen.getByRole('heading', { level: 2, name: '방 정보' })).toBeTruthy()
    cleanup()
    render(
      <Dialog title="설명 없음" onClose={() => {}}>
        내용
      </Dialog>,
    )
    expect(screen.getByRole('dialog', { name: '설명 없음' }).hasAttribute('aria-describedby')).toBe(false)
    // 버튼 줄이 없으면 그 자리도 없다
    expect(screen.queryByRole('contentinfo')).toBeNull()
  })

  it('열면 포커스가 대화상자로 들어가고, Tab은 안에서 돈다(마지막 → 처음, Shift+Tab은 처음 → 마지막)', () => {
    render(<Opener />)
    const dialog = open()
    expect(document.activeElement).toBe(dialog)
    const close = screen.getByRole('button', { name: '닫기' })
    const save = screen.getByRole('button', { name: '저장' })
    // 안에서의 이동은 브라우저가 한다 — 끝에서 처음으로, 처음에서 끝으로 넘기는 것만 대화상자가 한다
    save.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(save)
  })

  it('닫기 버튼·Esc·바깥(가림막) 누르기로 닫히고, 닫으면 열기 전 자리로 포커스가 돌아간다. 안쪽을 누르는 것은 닫지 않는다', () => {
    const onClose = vi.fn()
    render(<Opener onClose={onClose} />)
    let dialog = open()
    fireEvent.click(screen.getByRole('button', { name: '안쪽 버튼' }))
    fireEvent.click(dialog)
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '열기' }))

    open()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('dialog')).toBeNull()

    dialog = open()
    // 가림막은 대화상자 바로 앞 형제다
    fireEvent.click(dialog.previousElementSibling!)
    expect(onClose).toHaveBeenCalledTimes(3)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('대화상자 위에 대화상자가 떠도 맨 위 것만 Esc에 반응한다(같은 스택)', () => {
    const onOuter = vi.fn()
    const onTop = vi.fn()
    render(
      <Dialog title="아래" onClose={onOuter}>
        <Dialog title="위" onClose={onTop}>
          내용
        </Dialog>
      </Dialog>,
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onTop).toHaveBeenCalledTimes(1)
    expect(onOuter).not.toHaveBeenCalled()
  })

  it('포커스가 대화상자 밖(body)에 있어도 맨 위에 열린 것만 Esc·Tab에 반응한다 — 아래 것은 가만히 있다', () => {
    const onOuter = vi.fn()
    const onTop = vi.fn()
    render(
      <>
        <Dialog title="아래" onClose={onOuter}>
          <button type="button">아래 버튼</button>
        </Dialog>
        <Dialog title="위" onClose={onTop}>
          <button type="button">위 버튼</button>
        </Dialog>
      </>,
    )
    // 포커스가 어느 대화상자에도 없다(안쪽 버튼이 사라졌거나 바깥을 눌렀을 때)
    ;(document.activeElement as HTMLElement).blur()
    expect(document.activeElement).toBe(document.body)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onTop).toHaveBeenCalledTimes(1)
    expect(onOuter).not.toHaveBeenCalled()
    // Tab도 맨 위 대화상자 안으로 들어간다
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(screen.getByRole('dialog', { name: '위' }).contains(document.activeElement)).toBe(true)
  })
})

describe('TextArea · touch (Select · Checkbox)', () => {
  it('TextArea: 여러 줄 입력칸 — 이름·값·바뀜·잘못된 값 표시, touch', () => {
    const onChange = vi.fn()
    render(
      <>
        <TextArea aria-label="설명" value="소개" onChange={(e) => onChange(e.target.value)} rows={3} invalid touch />
        <TextArea aria-label="보통" defaultValue="" />
      </>,
    )
    const area = screen.getByRole('textbox', { name: '설명' }) as HTMLTextAreaElement
    expect(area.tagName).toBe('TEXTAREA')
    expect(area.value).toBe('소개')
    expect(area.rows).toBe(3)
    expect(area.getAttribute('aria-invalid')).toBe('true')
    expect(area.classList.contains(fieldStyles.touch)).toBe(true)
    fireEvent.change(area, { target: { value: '새 소개' } })
    expect(onChange).toHaveBeenCalledWith('새 소개')
    const plain = screen.getByRole('textbox', { name: '보통' })
    expect(plain.hasAttribute('aria-invalid')).toBe(false)
    expect(plain.classList.contains(fieldStyles.touch)).toBe(false)
  })

  it('Select·Checkbox에 touch를 주면 좁은 화면용 변형 클래스가 붙는다(안 주면 없다)', () => {
    const options = [{ value: 'a', label: '가' }]
    render(
      <>
        <Select touch label="큰 목록" value="a" onChange={() => {}} options={options} />
        <Select label="보통 목록" value="a" onChange={() => {}} options={options} />
        <Checkbox touch checked onChange={() => {}}>
          큰 체크
        </Checkbox>
        <Checkbox checked onChange={() => {}}>
          보통 체크
        </Checkbox>
      </>,
    )
    expect(screen.getByRole('combobox', { name: '큰 목록' }).classList.contains(fieldStyles.touch)).toBe(true)
    expect(screen.getByRole('combobox', { name: '보통 목록' }).classList.contains(fieldStyles.touch)).toBe(false)
    expect(screen.getByRole('checkbox', { name: '큰 체크' }).closest('label')!.classList.contains(checkboxStyles.touch)).toBe(true)
    expect(screen.getByRole('checkbox', { name: '보통 체크' }).closest('label')!.classList.contains(checkboxStyles.touch)).toBe(false)
  })
})

describe('FormField · FormGroup', () => {
  const texts = (el: HTMLElement) => (el.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean).map((id) => document.getElementById(id)?.textContent)

  it('이름이 입력에 이어지고, 도움말·오류가 없으면 설명도 잘못 표시도 없다', () => {
    render(<FormField label="제목">{(control) => <TextInput {...control} />}</FormField>)
    const input = screen.getByLabelText('제목')
    expect(input.tagName).toBe('INPUT')
    expect(input.hasAttribute('aria-describedby')).toBe(false)
    expect(input.hasAttribute('aria-invalid')).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('도움말은 설명이 되고, 오류는 설명의 앞에 붙고 바로 읽히며 입력이 잘못됨이 된다', () => {
    const field = (error: string | null) => (
      <FormField label="제목" hint="100자까지" error={error}>
        {(control) => <TextInput {...control} />}
      </FormField>
    )
    const { rerender } = render(field(null))
    expect(texts(screen.getByLabelText('제목'))).toEqual(['100자까지'])
    rerender(field('제목을 쓰세요'))
    expect(texts(screen.getByLabelText('제목'))).toEqual(['제목을 쓰세요', '100자까지'])
    expect(screen.getByLabelText('제목').getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('alert').textContent).toBe('제목을 쓰세요')
    rerender(field(null))
    expect(screen.getByLabelText('제목').hasAttribute('aria-invalid')).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('두 칸의 id가 겹치지 않는다', () => {
    render(
      <>
        <FormField label="하나">{(control) => <TextInput {...control} />}</FormField>
        <FormField label="둘">{(control) => <TextArea {...control} />}</FormField>
      </>,
    )
    expect(screen.getByLabelText('하나').id).not.toBe(screen.getByLabelText('둘').id)
  })

  it('FormGroup은 이름·도움말이 있는 묶음이다', () => {
    const { rerender } = render(<FormGroup label="태그" hint="여럿 고를 수 있습니다"><button>록</button></FormGroup>)
    expect(texts(screen.getByRole('group', { name: '태그' }))).toEqual(['여럿 고를 수 있습니다'])
    expect(screen.getByRole('group', { name: '태그' }).contains(screen.getByRole('button', { name: '록' }))).toBe(true)
    rerender(<FormGroup label="태그">{null}</FormGroup>)
    expect(screen.getByRole('group', { name: '태그' }).hasAttribute('aria-describedby')).toBe(false)
  })

  it('FormGroup에 함수를 주면 안의 조작이 묶음이다 — 바깥은 묶음 역할 없이 이름·설명 id만 넘긴다', () => {
    const { rerender } = render(
      <FormGroup label="테마" hint="설명">
        {(names) => (
          <div role="radiogroup" {...names}>
            <button role="radio" aria-checked="true">다크</button>
          </div>
        )}
      </FormGroup>,
    )
    expect(screen.queryByRole('group')).toBeNull()
    const group = screen.getByRole('radiogroup', { name: '테마' })
    expect(document.getElementById(group.getAttribute('aria-describedby')!)!.textContent).toBe('설명')
    rerender(<FormGroup label="테마">{(names) => <div role="radiogroup" {...names} />}</FormGroup>)
    expect(screen.getByRole('radiogroup', { name: '테마' }).hasAttribute('aria-describedby')).toBe(false)
  })
})

describe('Switch', () => {
  it('이름·설명이 있는 스위치이고, 누르면 바뀐 값을 넘긴다. 설명을 눌러도 바뀌지 않는다', () => {
    const onChange = vi.fn()
    const { rerender } = render(<Switch checked={false} onChange={onChange} description="누구나 참여">자유 참여</Switch>)
    const toggle = screen.getByRole('switch', { name: '자유 참여' }) as HTMLInputElement
    expect(toggle.checked).toBe(false)
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)!.textContent).toBe('누구나 참여')
    fireEvent.click(screen.getByText('누구나 참여'))
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('자유 참여'))
    expect(onChange).toHaveBeenLastCalledWith(true)
    rerender(<Switch checked onChange={onChange}>자유 참여</Switch>)
    expect(toggle.checked).toBe(true)
    expect(toggle.hasAttribute('aria-describedby')).toBe(false)
    fireEvent.click(toggle)
    expect(onChange).toHaveBeenLastCalledWith(false)
  })

  it('꺼져 있으면 입력도 꺼지고 감싼 줄에 표시한다', () => {
    render(<Switch checked onChange={() => {}} disabled touch className="place">공개</Switch>)
    const toggle = screen.getByRole('switch') as HTMLInputElement
    expect(toggle.disabled).toBe(true)
    expect(toggle.closest('label')!.hasAttribute('data-disabled')).toBe(true)
    expect(toggle.closest('label')!.classList.contains(switchStyles.touch)).toBe(true)
    expect(toggle.closest('.place')).not.toBeNull()
  })
})

describe('useFocusInvalid', () => {
  const scrollIntoView = vi.fn()
  function Form({ attempt, invalid }: { attempt: number; invalid: string[] }) {
    const ref = useRef<HTMLFormElement>(null)
    useFocusInvalid(ref, attempt)
    return (
      <form ref={ref}>
        {['제목', '비밀번호'].map((name) => (
          <TextInput key={name} aria-label={name} invalid={invalid.includes(name)} />
        ))}
      </form>
    )
  }
  beforeEach(() => {
    scrollIntoView.mockClear()
    Element.prototype.scrollIntoView = scrollIntoView
  })

  it('걸린 제출마다 첫 번째 잘못된 입력으로 포커스를 옮기고 화면 가운데로 올린다', () => {
    const { rerender } = render(<Form attempt={0} invalid={['제목']} />)
    expect(document.activeElement).toBe(document.body)
    rerender(<Form attempt={1} invalid={['제목', '비밀번호']} />)
    expect(document.activeElement).toBe(screen.getByLabelText('제목'))
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
    // 쓰는 동안에는 옮기지 않는다
    rerender(<Form attempt={1} invalid={['비밀번호']} />)
    expect(document.activeElement).toBe(screen.getByLabelText('제목'))
    rerender(<Form attempt={2} invalid={['비밀번호']} />)
    expect(document.activeElement).toBe(screen.getByLabelText('비밀번호'))
  })

  it('잘못된 입력이 없으면 그대로 둔다', () => {
    render(<Form attempt={1} invalid={[]} />)
    expect(document.activeElement).toBe(document.body)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })
})

describe('TextArea grow', () => {
  it('내용만큼 자라는 모양을 켜고 rows를 가장 낮은 높이로 넘긴다. 켜지 않으면 그대로다', () => {
    const { rerender } = render(<TextArea aria-label="설명" rows={3} grow />)
    const area = screen.getByRole('textbox', { name: '설명' }) as HTMLTextAreaElement
    expect(area.classList.contains(textInputStyles.grow)).toBe(true)
    expect(area.style.getPropertyValue('--ui-area-rows')).toBe('3')
    expect(area.rows).toBe(3)
    rerender(<TextArea aria-label="설명" rows={3} />)
    expect(area.classList.contains(textInputStyles.grow)).toBe(false)
    expect(area.style.getPropertyValue('--ui-area-rows')).toBe('')
  })
})

describe('LoadFailedNotice', () => {
  it('실패를 바로 알리고 다시 시도·닫기를 잇는다. 닫을 것이 없으면 닫기 버튼도 없다', () => {
    const onRetry = vi.fn()
    const onClose = vi.fn()
    const { rerender } = render(<LoadFailedNotice className="place" onRetry={onRetry} onClose={onClose}>못 받았습니다.</LoadFailedNotice>)
    expect(screen.getByRole('alert').textContent).toContain('못 받았습니다.')
    expect(screen.getByRole('alert').classList.contains('place')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    rerender(<LoadFailedNotice onRetry={onRetry}>못 받았습니다.</LoadFailedNotice>)
    expect(screen.queryByRole('button', { name: '닫기' })).toBeNull()
  })

  it('새로고침은 줄 때만 있고 다시 시도와 따로 이어진다', () => {
    const onRetry = vi.fn()
    const onReload = vi.fn()
    const { rerender } = render(<LoadFailedNotice onRetry={onRetry}>못 받았습니다.</LoadFailedNotice>)
    expect(screen.queryByRole('button', { name: '새로고침' })).toBeNull()
    rerender(<LoadFailedNotice onRetry={onRetry} onReload={onReload}>못 받았습니다.</LoadFailedNotice>)
    fireEvent.click(screen.getByRole('button', { name: '새로고침' }))
    expect(onReload).toHaveBeenCalledTimes(1)
    expect(onRetry).not.toHaveBeenCalled()
  })
})

describe('설정 화면에서 쓰는 변형 (UI 개편 3단계 d)', () => {
  it('Select: 고를 수 없는 선택지는 꺼져 있다', () => {
    render(
      <Select
        label="드라이버"
        value="a"
        onChange={() => {}}
        options={[
          { value: 'a', label: '가' },
          { value: 'b', label: '나 (없음)', disabled: true },
        ]}
      />,
    )
    const options = screen.getByRole<HTMLSelectElement>('combobox', { name: '드라이버' }).options
    expect([options[0].disabled, options[1].disabled]).toEqual([false, true])
  })

  it('Meter clipAt: 그 값을 넘는 동안만 막대에 넘침 표시가 붙는다(넘지 않으면 속성을 건드리지 않는다)', () => {
    const ref = createRef<MeterHandle>()
    const { container } = render(<Meter ref={ref} label="레벨" clipAt={0.9} />)
    const fill = container.querySelector<HTMLElement>('[data-part="bar"]')!
    ref.current!.set(0.9)
    expect(fill.hasAttribute('data-clip')).toBe(false)
    ref.current!.set(0.91)
    expect(fill.hasAttribute('data-clip')).toBe(true)
    ref.current!.set(0.2)
    expect(fill.hasAttribute('data-clip')).toBe(false)
    cleanup()
    // clipAt이 없으면 가득 차도 표시하지 않는다
    const plain = render(<Meter label="레벨" value={1} />)
    expect(plain.container.querySelector('[data-clip]')).toBeNull()
  })

  it('FormField id: 입력의 id를 정하고, 이름표·도움말·오류가 그 id로 이어진다', () => {
    render(
      <FormField id="input-driver" label="드라이버" hint="도움말" error="오류">
        {(control) => <TextInput {...control} />}
      </FormField>,
    )
    const input = screen.getByLabelText('드라이버')
    expect(input.id).toBe('input-driver')
    expect(input.getAttribute('aria-describedby')).toBe('input-drivererror input-driverhint')
    expect(document.getElementById('input-driverhint')?.textContent).toBe('도움말')
    expect(screen.getByRole('alert').id).toBe('input-drivererror')
  })

  it('layout: stack(기본)은 이름과 입력이 같은 단의 형제이고, row는 입력·도움말을 이름 옆 칸 하나에 묶는다', () => {
    const field = (layout?: 'stack' | 'row') => (
      <FormField label="제목" hint="도움말" layout={layout}>
        {(control) => <TextInput {...control} />}
      </FormField>
    )
    const { rerender } = render(field())
    const input = () => screen.getByLabelText('제목')
    const label = () => screen.getByText('제목')
    expect(input().parentElement).toBe(label().parentElement)
    rerender(field('row'))
    expect(input().parentElement).not.toBe(label().parentElement)
    expect(input().parentElement!.parentElement).toBe(label().parentElement)
    expect(input().parentElement!.contains(screen.getByText('도움말'))).toBe(true)
  })

  it('FormGroup row: 도움말이 조작 아래에 놓이고 묶음의 설명으로 이어진다(stack은 조작 위)', () => {
    const group = (layout?: 'stack' | 'row') => (
      <FormGroup label="입력 채널" hint="도움말" layout={layout}>
        <button type="button">조작</button>
      </FormGroup>
    )
    const order = () => {
      const hint = screen.getByText('도움말')
      return hint.compareDocumentPosition(screen.getByRole('button', { name: '조작' })) & Node.DOCUMENT_POSITION_FOLLOWING ? '도움말 먼저' : '조작 먼저'
    }
    const { rerender } = render(group())
    expect(order()).toBe('도움말 먼저')
    rerender(group('row'))
    expect(order()).toBe('조작 먼저')
    expect(screen.getByRole('group', { name: '입력 채널' }).getAttribute('aria-describedby')).toBe(screen.getByText('도움말').id)
  })

  it('NumberField: step·id·설명 연결을 입력에 넘긴다. 직접 쓴 값은 step과 상관없이 범위 안의 정수면 알린다', () => {
    const onChange = vi.fn()
    render(<NumberField label="최대" id="jitter-max" aria-describedby="hint" value={80} min={10} max={500} step={5} wide unit="ms" onChange={onChange} />)
    const input = screen.getByRole<HTMLInputElement>('spinbutton', { name: '최대' })
    expect([input.id, input.step, input.getAttribute('aria-describedby')]).toEqual(['jitter-max', '5', 'hint'])
    fireEvent.change(input, { target: { value: '83' } })
    expect(onChange.mock.calls).toEqual([[83]])
    cleanup()
    render(<NumberField label="기본" value={1} min={1} max={8} onChange={() => {}} />)
    expect(screen.getByRole<HTMLInputElement>('spinbutton').step).toBe('1')
  })

  it('Slider · Switch: 밖에서 준 id·설명이 입력에 이어진다(Switch는 제 설명 뒤에 붙는다)', () => {
    render(
      <>
        <Slider label="프로필" id="jitter-profile" aria-describedby="profile-hint" value={0.5} onChange={() => {}} />
        <Switch checked onChange={() => {}} description="설명" aria-describedby="status">
          절전 끄기
        </Switch>
        <Switch checked={false} onChange={() => {}} aria-describedby="status">
          설명 없는 스위치
        </Switch>
      </>,
    )
    const slider = screen.getByRole('slider', { name: '프로필' })
    expect([slider.id, slider.getAttribute('aria-describedby')]).toEqual(['jitter-profile', 'profile-hint'])
    const described = screen.getByRole('switch', { name: '절전 끄기' }).getAttribute('aria-describedby')!.split(' ')
    expect(described).toHaveLength(2)
    expect(document.getElementById(described[0])?.textContent).toBe('설명')
    expect(described[1]).toBe('status')
    expect(screen.getByRole('switch', { name: '설명 없는 스위치' }).getAttribute('aria-describedby')).toBe('status')
  })
})
