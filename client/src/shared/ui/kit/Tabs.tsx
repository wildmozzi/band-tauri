import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { cx } from '../cx'
import base from './base.module.css'
import styles from './Tabs.module.css'

export interface TabItem<Id extends string = string> {
  id: Id
  label: ReactNode
  disabled?: boolean
}

export interface TabsProps<Id extends string> {
  /** 탭·패널 id의 앞부분. 같은 화면의 TabPanel과 맞춘다 */
  idBase: string
  /** 탭 묶음 이름(aria-label) */
  label: string
  items: readonly TabItem<Id>[]
  value: Id
  onChange: (id: Id) => void
  /** 좁은 화면(폭 768px 이하, 가로로 든 휴대폰은 높이 540px 이하)에서 탭의 누르는 자리를 44px로 키운다. 폭이 모자라면 ScrollRow로 감싼다 */
  touch?: boolean
  className?: string
}

const tabId = (prefix: string, id: string) => `${prefix}-tab-${id}`
const panelId = (prefix: string, id: string) => `${prefix}-panel-${id}`

/** 탭 묶음. Tab 키로는 고른 탭 하나만 들르고, ←/→·Home/End로 옮기면 바로 고른다 */
export function Tabs<Id extends string>({ idBase, label, items, value, onChange, touch, className }: TabsProps<Id>) {
  const listRef = useRef<HTMLDivElement>(null)
  // 고른 탭이 목록에 없거나 꺼져 있으면 첫 번째 쓸 수 있는 탭으로 들어올 수 있게 한다
  const entry = (items.find((t) => t.id === value && !t.disabled) ?? items.find((t) => !t.disabled))?.id

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return // Alt+←/→(브라우저 이동) 등은 그대로
    const enabled = items.filter((t) => !t.disabled)
    const focused = (e.target as HTMLElement).closest('[role="tab"]')?.id
    const i = enabled.findIndex((t) => tabId(idBase, t.id) === focused)
    if (i < 0) return
    let next: number
    if (e.key === 'ArrowRight') next = (i + 1) % enabled.length
    else if (e.key === 'ArrowLeft') next = (i - 1 + enabled.length) % enabled.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = enabled.length - 1
    else return
    e.preventDefault()
    const id = enabled[next].id
    Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])
      .find((el) => el.id === tabId(idBase, id))
      ?.focus()
    if (id !== value) onChange(id)
  }

  return (
    <div ref={listRef} role="tablist" aria-label={label} className={cx(styles.list, className)} onKeyDown={onKeyDown}>
      {items.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          id={tabId(idBase, t.id)}
          aria-selected={t.id === value}
          aria-controls={t.id === value ? panelId(idBase, t.id) : undefined}
          tabIndex={t.id === entry ? 0 : -1}
          disabled={t.disabled}
          className={cx(base.text, base.focusRing, base.disableable, base.pressable, styles.tab, touch && styles.touch)}
          onClick={() => {
            if (t.id !== value) onChange(t.id)
          }}
        >
          {t.label}
        </button>
      ))}
    </div>
  )
}

export interface TabPanelProps {
  idBase: string
  /** 이 패널을 여는 탭의 id. 고른 탭의 패널만 그린다 */
  tab: string
  /** 안에 조작 요소가 없을 때(글만) 켠다 — Tab 키로 패널에 들어올 수 있게 */
  focusable?: boolean
  children: ReactNode
  className?: string
}

export function TabPanel({ idBase, tab, focusable = false, children, className }: TabPanelProps) {
  return (
    <div
      role="tabpanel"
      id={panelId(idBase, tab)}
      aria-labelledby={tabId(idBase, tab)}
      tabIndex={focusable ? 0 : undefined}
      className={cx(base.text, base.focusRing, className)}
    >
      {children}
    </div>
  )
}
