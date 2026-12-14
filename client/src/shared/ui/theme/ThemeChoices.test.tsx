// @vitest-environment jsdom
// 테마 고르기(라디오 묶음): 역할·이름·고른 상태, Tab이 들어오는 자리(roving tabindex), 화살표·Home·End, 누르기, 팝업 안의 첫 포커스, 모양별 표시
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ThemePreference } from '../../lib/theme'
import { ThemeChoices, type ThemeChoicesProps } from './ThemeChoices'

afterEach(cleanup)

const onChange = vi.fn()
function Chooser({ initial = 'system', ...props }: Partial<ThemeChoicesProps> & { initial?: ThemePreference }) {
  const [value, setValue] = useState<ThemePreference>(initial)
  return (
    <ThemeChoices
      layout="list"
      aria-label="화면 테마"
      value={value}
      onChange={(next) => {
        onChange(next)
        setValue(next)
      }}
      {...props}
    />
  )
}
function show(props: Partial<ThemeChoicesProps> & { initial?: ThemePreference } = {}) {
  onChange.mockClear()
  render(<Chooser {...props} />)
  return screen.getByRole('radiogroup', { name: '화면 테마' })
}
const radio = (name: string) => screen.getByRole('radio', { name })
const checkedNames = () => screen.getAllByRole('radio').filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent)
const tabStops = () => screen.getAllByRole('radio').filter((r) => r.tabIndex === 0).map((r) => r.textContent)

describe('ThemeChoices', () => {
  it('라디오 묶음 하나에 시스템 설정·다크·라이트, 고른 것 하나만 aria-checked이고 Tab이 들어오는 자리다', () => {
    const group = show({ initial: 'dark' })
    expect(within(group).getAllByRole('radio').map((r) => r.textContent)).toEqual(['시스템 설정', '다크', '라이트'])
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false'])
    expect(tabStops()).toEqual(['다크'])
    // 눌린 버튼(aria-pressed)이 아니다
    expect(screen.queryAllByRole('button')).toEqual([])
    for (const r of screen.getAllByRole('radio')) expect(r.getAttribute('type')).toBe('button')
  })

  it('누르면 그 값으로 바꾸고, 고른 표시와 Tab 자리가 따라온다', () => {
    show()
    fireEvent.click(radio('라이트'))
    expect(onChange).toHaveBeenLastCalledWith('light')
    expect(checkedNames()).toEqual(['라이트'])
    expect(tabStops()).toEqual(['라이트'])
  })

  it.each([
    ['ArrowDown', 'system', 'dark'],
    ['ArrowRight', 'system', 'dark'],
    ['ArrowUp', 'dark', 'system'],
    ['ArrowLeft', 'dark', 'system'],
    ['ArrowDown', 'light', 'system'],
    ['ArrowUp', 'system', 'light'],
    ['Home', 'light', 'system'],
    ['End', 'system', 'light'],
  ] as const)('%s: %s → %s (끝에서는 처음으로 돈다) — 포커스도 옮기고 바로 고른다', (key, from, to) => {
    show({ initial: from })
    const names = { system: '시스템 설정', dark: '다크', light: '라이트' }
    radio(names[from]).focus()
    fireEvent.keyDown(radio(names[from]), { key })
    expect(onChange).toHaveBeenLastCalledWith(to)
    expect(document.activeElement).toBe(radio(names[to]))
    expect(checkedNames()).toEqual([names[to]])
  })

  it('다른 키와 조합 키는 듣지 않는다(브라우저·화면 낭독기 단축키)', () => {
    show()
    radio('시스템 설정').focus()
    for (const init of [{ key: 'a' }, { key: 'Tab' }, { key: 'ArrowDown', altKey: true }, { key: 'ArrowDown', ctrlKey: true }, { key: 'ArrowDown', metaKey: true }]) {
      expect(fireEvent.keyDown(radio('시스템 설정'), init)).toBe(true)
    }
    expect(onChange).not.toHaveBeenCalled()
  })

  it('autoFocus면 그려질 때 고른 항목에 포커스가 간다(없으면 가지 않는다)', () => {
    show({ initial: 'light', autoFocus: true })
    expect(document.activeElement).toBe(radio('라이트'))
    cleanup()
    show({ initial: 'light' })
    expect(document.activeElement).toBe(document.body)
  })

  it('보이는 이름을 aria-labelledby로, 설명을 aria-describedby로 잇는다', () => {
    render(
      <>
        <span id="l">테마</span>
        <p id="h">설명</p>
        <ThemeChoices layout="segments" value="system" onChange={onChange} aria-labelledby="l" aria-describedby="h" />
      </>,
    )
    const group = screen.getByRole('radiogroup', { name: '테마' })
    expect(group.getAttribute('aria-describedby')).toBe('h')
  })

  it.each([
    ['list', [2, 1, 1]],
    ['buttons', [1, 0, 0]],
    ['segments', [0, 0, 0]],
  ] as const)('%s 모양의 아이콘 수(고른 것 · 나머지): 아이콘은 장식이라 이름에 들어가지 않는다', (layout, icons) => {
    render(<ThemeChoices layout={layout} value="system" onChange={onChange} aria-label="화면 테마" />)
    expect(screen.getAllByRole('radio').map((r) => r.querySelectorAll('svg[aria-hidden="true"]').length)).toEqual(icons)
    expect(screen.getAllByRole('radio').map((r) => r.textContent)).toEqual(['시스템 설정', '다크', '라이트'])
  })
})
