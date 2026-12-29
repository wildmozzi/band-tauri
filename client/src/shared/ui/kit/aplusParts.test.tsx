// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef, useState } from 'react'
import { Avatar, Checkbox, IconButton, KeyLed, Knob, LevelRing, RuleLabel, Select, Switch, Tabs, UiButton, paintLevelRing } from './index'
import buttonStyles from './UiButton.module.css'
import ringStyles from './LevelRing.module.css'

afterEach(cleanup)

/** UI A+ 2단계에서 생긴 부품(손잡이·사진 고리·단추 표시등·구획 이름)과, 모양을 바꾼 부품이 지켜야 하는 것 */

function PanKnob({ onChange = () => {}, start = 0, disabled = false }: { onChange?: (v: number) => void; start?: number; disabled?: boolean }) {
  const [pan, setPan] = useState(start)
  return (
    <Knob
      label="서연 패닝"
      min={-1}
      max={1}
      value={pan}
      valueText={`값 ${pan}`}
      disabled={disabled}
      onChange={(v) => {
        setPan(v)
        onChange(v)
      }}
    />
  )
}
const knob = () => screen.getByRole('slider', { name: '서연 패닝' }) as HTMLInputElement
const body = () => knob().parentElement as HTMLElement
const turn = () => body().style.getPropertyValue('--ui-knob-turn')
/** jsdom의 PointerEvent에는 좌표·단추가 실리지 않는다 — 같은 이름의 MouseEvent로 보낸다(React는 이벤트 이름으로 받는다) */
const pointer = (type: 'pointerdown' | 'pointermove' | 'pointerup', el: HTMLElement, init: MouseEventInit & { pointerId?: number }) =>
  fireEvent(el, new MouseEvent(type, { bubbles: true, cancelable: true, ...init }))

describe('Knob', () => {
  it('슬라이더로 읽힌다: 이름·범위·값·읽어 줄 글', () => {
    render(<PanKnob start={0.5} />)
    expect(knob().type).toBe('range')
    expect(knob().min).toBe('-1')
    expect(knob().max).toBe('1')
    expect(knob().step).toBe('0.01')
    expect(knob().value).toBe('0.5')
    expect(knob().getAttribute('aria-valuetext')).toBe('값 0.5')
  })

  it('표시 줄은 값에 따라 돈다: 가운데 0°, 양 끝 ±135°', () => {
    const { rerender } = render(<Knob label="서연 패닝" min={-1} max={1} value={0} onChange={() => {}} />)
    expect(turn()).toBe('0deg')
    rerender(<Knob label="서연 패닝" min={-1} max={1} value={-1} onChange={() => {}} />)
    expect(turn()).toBe('-135deg')
    rerender(<Knob label="서연 패닝" min={-1} max={1} value={1} onChange={() => {}} />)
    expect(turn()).toBe('135deg')
    // 범위 밖·NaN은 범위 안으로
    rerender(<Knob label="서연 패닝" min={-1} max={1} value={7} onChange={() => {}} />)
    expect(turn()).toBe('135deg')
    rerender(<Knob label="서연 패닝" min={-1} max={1} value={NaN} onChange={() => {}} />)
    expect(knob().value).toBe('-1')
  })

  it('키보드(네이티브 range의 change)로 바뀐다', () => {
    const onChange = vi.fn()
    render(<PanKnob onChange={onChange} />)
    fireEvent.change(knob(), { target: { value: '0.3' } })
    expect(onChange).toHaveBeenLastCalledWith(0.3)
    expect(knob().value).toBe('0.3')
  })

  it('끌면 바뀐다: 위·오른쪽으로 120px이 범위 전체, step에 맞춘다. 놓으면 끝난다', () => {
    const onChange = vi.fn()
    render(<PanKnob onChange={onChange} />)
    pointer('pointerdown',body(), { button: 0, clientX: 100, clientY: 100, pointerId: 1 })
    expect(document.activeElement).toBe(knob()) // 끌기 시작하면 포커스가 온다(이어서 방향키로 다듬는다)
    pointer('pointermove',body(), { clientX: 100, clientY: 70, pointerId: 1 }) // 위로 30px = 범위의 1/4 = +0.5
    expect(onChange).toHaveBeenLastCalledWith(0.5)
    pointer('pointermove',body(), { clientX: 130, clientY: 70, pointerId: 1 }) // 오른쪽 30px 더
    expect(onChange).toHaveBeenLastCalledWith(1)
    pointer('pointermove',body(), { clientX: 100, clientY: 400, pointerId: 1 }) // 범위 밖은 끝에서 멈춘다
    expect(onChange).toHaveBeenLastCalledWith(-1)
    pointer('pointerup',body(), { pointerId: 1 })
    const calls = onChange.mock.calls.length
    pointer('pointermove',body(), { clientX: 100, clientY: 0, pointerId: 1 })
    expect(onChange.mock.calls.length).toBe(calls)
  })

  it('값이 그대로면 onChange를 부르지 않는다(1px씩 움직여도 같은 단계면 조용하다)', () => {
    const onChange = vi.fn()
    render(<Knob label="서연 패닝" min={0} max={1} step={0.5} value={0} onChange={onChange} />)
    pointer('pointerdown',body(), { button: 0, clientX: 0, clientY: 100, pointerId: 1 })
    pointer('pointermove',body(), { clientX: 0, clientY: 90, pointerId: 1 })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('두 번 누르면 가운데(또는 resetValue)로 돌아간다', () => {
    const onChange = vi.fn()
    render(<PanKnob onChange={onChange} start={0.7} />)
    fireEvent.doubleClick(body())
    expect(onChange).toHaveBeenLastCalledWith(0)
    cleanup()
    const onGain = vi.fn()
    render(<Knob label="게인" min={0} max={2} value={0.2} resetValue={1} onChange={onGain} />)
    fireEvent.doubleClick(screen.getByRole('slider', { name: '게인' }).parentElement as HTMLElement)
    expect(onGain).toHaveBeenLastCalledWith(1)
  })

  it('꺼져 있으면 끌기·두 번 누르기에 반응하지 않는다', () => {
    const onChange = vi.fn()
    render(<PanKnob onChange={onChange} start={0.4} disabled />)
    expect(knob().disabled).toBe(true)
    pointer('pointerdown',body(), { button: 0, clientX: 0, clientY: 100, pointerId: 1 })
    pointer('pointermove',body(), { clientX: 0, clientY: 0, pointerId: 1 })
    fireEvent.doubleClick(body())
    expect(onChange).not.toHaveBeenCalled()
  })

  it('놓는 것을 못 봐도 끌기가 끝난다: 잡기를 잃음·포커스를 잃음·단추 없이 움직임(리뷰 #378 L1)', () => {
    const onChange = vi.fn()
    render(<PanKnob onChange={onChange} />)
    const down = () => pointer('pointerdown', body(), { button: 0, clientX: 0, clientY: 100, pointerId: 1 })
    const moveUp = (init: object = {}) => pointer('pointermove', body(), { clientX: 0, clientY: 70, pointerId: 1, ...init })

    down()
    fireEvent(body(), new Event('lostpointercapture', { bubbles: true }))
    moveUp()
    expect(onChange).not.toHaveBeenCalled()

    down()
    fireEvent.blur(knob())
    moveUp()
    expect(onChange).not.toHaveBeenCalled()

    // 마우스: 단추가 눌려 있지 않은 채 움직이면 끝낸다(그 뒤에도 따라가지 않는다)
    down()
    const hover = new MouseEvent('pointermove', { bubbles: true, clientX: 0, clientY: 70, buttons: 0 })
    Object.assign(hover, { pointerType: 'mouse' }) // pointerId는 위의 pointer()처럼 싣지 않는다(MouseEvent)
    fireEvent(body(), hover)
    moveUp()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('끌고 있는 포인터만 따른다: 둘째 손가락은 출발점을 바꾸지도, 값을 바꾸지도 않는다', () => {
    const onChange = vi.fn()
    render(<PanKnob onChange={onChange} />)
    const at = (type: 'pointerdown' | 'pointermove', id: number, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 0, clientY: y })
      Object.assign(event, { pointerId: id })
      fireEvent(body(), event)
    }
    at('pointerdown', 1, 100)
    at('pointerdown', 2, 40) // 둘째 손가락
    at('pointermove', 2, 0)
    expect(onChange).not.toHaveBeenCalled()
    at('pointermove', 1, 70) // 첫 손가락: 처음 자리(100)에서 위로 30px
    expect(onChange).toHaveBeenLastCalledWith(0.5)
  })

  it('오른쪽 단추로는 끌지 않는다', () => {
    const onChange = vi.fn()
    render(<PanKnob onChange={onChange} />)
    pointer('pointerdown',body(), { button: 2, clientX: 0, clientY: 100, pointerId: 1 })
    pointer('pointermove',body(), { clientX: 0, clientY: 0, pointerId: 1 })
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('LevelRing · paintLevelRing', () => {
  it('사진을 감싸고, 켜지는 겹은 장식이다(읽어 주지 않는다). 크기 변형은 클래스로', () => {
    const lit = createRef<HTMLSpanElement>()
    const { container, rerender } = render(
      <LevelRing litRef={lit} className="mine">
        <Avatar name="도윤" />
      </LevelRing>,
    )
    const root = container.firstElementChild as HTMLElement
    expect([...root.classList]).toEqual(expect.arrayContaining([ringStyles.ring, 'mine']))
    expect(root.classList.contains(ringStyles.lg)).toBe(false)
    expect(lit.current?.getAttribute('aria-hidden')).toBe('true')
    expect(lit.current?.dataset.part).toBe('ring')
    expect(root.textContent).toBe('도')
    rerender(
      <LevelRing litRef={lit} size="lg">
        <Avatar name="도윤" />
      </LevelRing>,
    )
    expect((container.firstElementChild as HTMLElement).classList.contains(ringStyles.lg)).toBe(true)
  })

  it('레벨은 opacity 하나만 바꾼다: 제곱근 곡선, 8단계, 0이면 인라인 값을 지운다', () => {
    const el = document.createElement('span')
    paintLevelRing(el, 1)
    expect(el.style.opacity).toBe('1')
    paintLevelRing(el, 0.25)
    expect(el.style.opacity).toBe('0.5')
    paintLevelRing(el, 0.01) // √0.01 = 0.1 → 8단계에서 1/8
    expect(el.style.opacity).toBe('0.125')
    paintLevelRing(el, 0.2) // √0.2 = 0.447 → 4/8(16단계였다면 0.4375)
    expect(el.style.opacity).toBe('0.5')
    paintLevelRing(el, 0)
    expect(el.style.opacity).toBe('')
    paintLevelRing(el, NaN)
    expect(el.style.opacity).toBe('')
    paintLevelRing(el, 5) // 1을 넘는 값은 1로
    expect(el.style.opacity).toBe('1')
    // 스타일은 opacity 말고 건드리지 않는다
    expect(el.getAttribute('style')).toBe('opacity: 1;')
  })

  it('같은 단계면 DOM에 쓰지 않는다(멈춘 소리·작은 흔들림)', () => {
    const el = document.createElement('span')
    paintLevelRing(el, 0.5)
    const set = vi.spyOn(el.style, 'opacity', 'set')
    paintLevelRing(el, 0.5)
    paintLevelRing(el, 0.505) // 같은 단계
    expect(set).not.toHaveBeenCalled()
    paintLevelRing(el, 0.9)
    expect(set).toHaveBeenCalledTimes(1)
  })

  it('요소가 없으면 아무 일도 없다', () => {
    expect(() => paintLevelRing(null, 0.5)).not.toThrow()
    expect(() => paintLevelRing(undefined, 0.5)).not.toThrow()
  })
})

describe('KeyLed · RuleLabel', () => {
  it('표시등은 장식이고, 단추의 눌림은 aria-pressed가 알린다(표시등은 CSS가 켠다)', () => {
    render(
      <UiButton icon={<KeyLed />} pressed>
        음소거
      </UiButton>,
    )
    const btn = screen.getByRole('button', { name: '음소거' })
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    const led = btn.querySelector('[data-part="led"]') as HTMLElement
    expect(led.getAttribute('aria-hidden')).toBe('true')
    expect(led.classList.contains(buttonStyles.led)).toBe(true)
    expect(led.hasAttribute('data-lit')).toBe(false)
  })

  it('lit이면 늘 켜져 있고, rec은 빨간 등이다', () => {
    const { container } = render(<KeyLed tone="rec" lit />)
    const led = container.firstElementChild as HTMLElement
    expect(led.hasAttribute('data-lit')).toBe(true)
    expect(led.classList.contains(buttonStyles.ledRec)).toBe(true)
  })

  it('구획 이름: 기본은 div, as로 제목 요소가 되고, 줄은 장식, tools와 나머지 속성을 넘긴다', () => {
    const { container, rerender } = render(<RuleLabel data-x="1">메트로놈</RuleLabel>)
    const root = container.firstElementChild as HTMLElement
    expect(root.tagName).toBe('DIV')
    expect(root.dataset.x).toBe('1')
    expect(root.textContent).toBe('메트로놈')
    expect(root.querySelector('[aria-hidden="true"]')).toBeTruthy()
    rerender(
      <RuleLabel as="h3" tools={<IconButton icon="settings" aria-label="녹음 설정" />}>
        녹음
      </RuleLabel>,
    )
    expect(screen.getByRole('heading', { level: 3, name: '녹음' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '녹음 설정' })).toBeTruthy()
  })
})

describe('모양을 바꾼 부품이 지키는 것 (UI A+ 2단계)', () => {
  it('탭: 고른 탭만 aria-selected이고 방향키로 옮긴다(표시등은 CSS — DOM에 글자·요소가 늘지 않는다)', () => {
    const onChange = vi.fn()
    render(
      <Tabs
        idBase="t"
        label="믹서 고르기"
        items={[
          { id: 'a', label: '내 모니터' },
          { id: 'b', label: '관객 PA' },
        ]}
        value="a"
        onChange={onChange}
      />,
    )
    const [a, b] = screen.getAllByRole('tab')
    expect(a.getAttribute('aria-selected')).toBe('true')
    expect(b.getAttribute('aria-selected')).toBe('false')
    expect(a.textContent).toBe('내 모니터')
    expect(a.childElementCount).toBe(0)
    fireEvent.keyDown(a, { key: 'ArrowRight' })
    expect(onChange).toHaveBeenCalledWith('b')
  })

  it('체크박스·스위치: 네이티브 입력 그대로다(체크 표시 아이콘은 고대비 모드용으로 DOM에 남는다)', () => {
    const onCheck = vi.fn()
    const onSwitch = vi.fn()
    render(
      <>
        <Checkbox checked={false} onChange={onCheck}>
          카운트인
        </Checkbox>
        <Switch checked onChange={onSwitch}>
          자유 참여
        </Switch>
      </>,
    )
    const box = screen.getByRole('checkbox', { name: '카운트인' }) as HTMLInputElement
    fireEvent.click(box)
    expect(onCheck).toHaveBeenCalledWith(true)
    expect(box.parentElement?.querySelector('svg')).toBeTruthy()
    const sw = screen.getByRole('switch', { name: '자유 참여' }) as HTMLInputElement
    expect(sw.checked).toBe(true)
    fireEvent.click(sw)
    expect(onSwitch).toHaveBeenCalledWith(false)
  })

  it('목록 고르기: 네이티브 select 그대로다(화살표는 CSS 배경)', () => {
    const onChange = vi.fn()
    render(
      <Select
        label="형식"
        value="wav"
        onChange={onChange}
        options={[
          { value: 'wav', label: 'WAV' },
          { value: 'flac', label: 'FLAC' },
        ]}
      />,
    )
    const select = screen.getByRole('combobox', { name: '형식' }) as HTMLSelectElement
    expect(select.tagName).toBe('SELECT')
    expect(select.childElementCount).toBe(2)
    fireEvent.change(select, { target: { value: 'flac' } })
    expect(onChange).toHaveBeenCalledWith('flac')
  })

  it('단추: 눌린 토글·팝업을 연 단추는 aria로만 표시한다(모양은 CSS) — 클래스는 변형·크기뿐', () => {
    render(
      <>
        <UiButton pressed>음소거</UiButton>
        <UiButton aria-expanded="true" variant="ghost" size="sm">
          방 정보
        </UiButton>
      </>,
    )
    const pressed = screen.getByRole('button', { name: '음소거' })
    expect(pressed.getAttribute('aria-pressed')).toBe('true')
    expect([...pressed.classList]).toEqual(expect.arrayContaining([buttonStyles.button, buttonStyles.secondary]))
    const open = screen.getByRole('button', { name: '방 정보' })
    expect([...open.classList]).toEqual(expect.arrayContaining([buttonStyles.ghost, buttonStyles.sm]))
  })
})
