// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { createRef, useState } from 'react'
import { Modal } from '../index'
import {
  Avatar,
  Checkbox,
  Icon,
  ICON_NAMES,
  IconButton,
  Meter,
  NumberField,
  Panel,
  Popover,
  Slider,
  StatusDot,
  TabPanel,
  Tabs,
  TextInput,
  UiButton,
  type MeterHandle,
} from './index'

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
    expect(btn.className).toBe('ui-btn ui-btn--secondary ui-btn--md mine')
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
      fireEvent.keyDown(document.activeElement!, { key })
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

  it('옆에 이름이 있으면 장식, label을 주면 이름 있는 그림', () => {
    const { container, rerender } = render(<Avatar name="서연" />)
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
    rerender(<Avatar name="서연" label="서연" src="/a.png" />)
    expect(screen.getAllByRole('img', { name: '서연' })).toHaveLength(1)
  })
})

describe('Meter', () => {
  const fills = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.ui-meter__fill')].map((el) => el.style.transform)

  it('ref.set()은 리렌더 없이 그리고, 값이 그대로인 리렌더는 그 레벨을 지우지 않는다', () => {
    const ref = createRef<MeterHandle>()
    let renders = 0
    function Host({ n }: { n: number }) {
      renders++
      return <Meter ref={ref} label={`레벨`} value={0.25} className={`n${n}`} />
    }
    const { container, rerender } = render(<Host n={1} />)
    expect(fills(container)).toEqual(['translateX(-75.00%)'])
    ref.current!.set(0.9)
    expect(renders).toBe(1)
    expect(fills(container)).toEqual(['translateX(-10.00%)'])
    expect(screen.getByRole('meter', { name: '레벨' }).getAttribute('aria-valuenow')).toBe('90')
    rerender(<Host n={2} />)
    expect(fills(container)).toEqual(['translateX(-10.00%)'])
    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('90')
  })

  it('0~1 밖과 NaN을 자른다', () => {
    const ref = createRef<MeterHandle>()
    const { container } = render(<Meter ref={ref} />)
    for (const [v, expected] of [[2, '0.00'], [-1, '100.00'], [NaN, '100.00']] as const) {
      ref.current!.set(v)
      expect(fills(container)).toEqual([`translateX(-${expected}%)`])
    }
  })

  it('스테레오는 두 줄(오른쪽을 안 주면 같은 값), 세로는 아래에서 위로', () => {
    const ref = createRef<MeterHandle>()
    const { container } = render(<Meter ref={ref} stereo orientation="vertical" value={0.5} right={0.25} />)
    expect(fills(container)).toEqual(['translateY(50.00%)', 'translateY(75.00%)'])
    ref.current!.set(1)
    expect(fills(container)).toEqual(['translateY(0.00%)', 'translateY(0.00%)'])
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
    expect(container.firstElementChild?.tagName).toBe('ASIDE')
    expect(container.firstElementChild?.className).toBe('ui-panel ui-panel--raised ui-panel--pad-sm ui-panel--square')
  })

  it('StatusDot은 글자나 이름으로 뜻을 전한다', () => {
    render(
      <>
        <StatusDot status="ok">오디오 정상</StatusDot>
        <StatusDot status="bad" label="끊김" />
      </>,
    )
    expect(screen.getByText('오디오 정상').querySelector('.ui-status__dot--ok')).toBeTruthy()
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

  it('모달 안에서는 Esc가 팝업만 닫는다', () => {
    const onClose = vi.fn()
    render(
      <Modal className="m" title="모달" onClose={onClose}>
        <Harness />
      </Modal>,
    )
    open()
    fireEvent.keyDown(dialog()!, { key: 'Escape' })
    expect(dialog()).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })
})
