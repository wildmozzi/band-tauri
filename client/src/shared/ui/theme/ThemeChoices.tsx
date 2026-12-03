import { useRef, type KeyboardEvent } from 'react'
import { THEME_PREFERENCES, type ThemePreference } from '../../lib/theme'
import { cx } from '../cx'
import { Icon, uiFocusRing } from '../kit/core'
import { THEME_CHOICE_INFO } from './themeChoiceInfo'
import styles from './ThemeChoices.module.css'

export interface ThemeChoicesProps {
  /** 지금 고른 값 */
  value: ThemePreference
  onChange: (preference: ThemePreference) => void
  /**
   * 모양. buttons = 같은 폭 버튼 셋(휴대폰 폭에서는 세로로 쌓는다 — 프로필), segments = 한 줄에 셋(글자만 — 좁은 머리글의 메뉴 패널),
   * list = 세로 줄(아이콘·이름·고른 표시 — 넓은 머리글의 테마 팝업). 누르는 자리는 폭 768px 이하에서 44px(segments는 늘 44px)
   */
  layout: 'buttons' | 'segments' | 'list'
  /** 묶음 이름. 보이는 이름이 있으면 그 id를 aria-labelledby로 */
  'aria-label'?: string
  'aria-labelledby'?: string
  'aria-describedby'?: string
  /** 그려질 때 고른 항목에 포커스(팝업 안 — 키보드로 열면 바로 화살표로 고른다) */
  autoFocus?: boolean
  /** 배치(여백·폭)만 */
  className?: string
}

const LAYOUT = { buttons: styles.buttons, segments: styles.segments, list: styles.list } satisfies Record<ThemeChoicesProps['layout'], string>

/** 화살표·Home·End가 옮겨 가는 자리 */
const STEP: Record<string, (i: number, n: number) => number> = {
  ArrowRight: (i, n) => (i + 1) % n,
  ArrowDown: (i, n) => (i + 1) % n,
  ArrowLeft: (i, n) => (i - 1 + n) % n,
  ArrowUp: (i, n) => (i - 1 + n) % n,
  Home: () => 0,
  End: (_, n) => n - 1,
}

/**
 * 테마 고르기: 시스템 설정 · 다크 · 라이트 중 하나(라디오 묶음 — role="radiogroup", 각 항목 role="radio" + aria-checked).
 * 셋 중 하나만 고르는 것이라 눌린 버튼 셋(aria-pressed)이 아니라 라디오다: 화면 낭독기가 "3개 중 2번째, 선택됨"으로 읽고,
 * 키보드는 Tab 한 번으로 묶음에 들어가(고른 항목) 화살표로 옮기며 고른다(옮기면 바로 적용 — 라디오의 규칙). Home·End도 듣는다.
 * 고른 것은 색만이 아니라 굵은 글자와 체크 표시(segments는 테두리)로도 보인다. 그리기만 한다 — 값은 쓰는 쪽(useTheme)이 준다.
 */
export function ThemeChoices({ value, onChange, layout, autoFocus = false, className, ...names }: ThemeChoicesProps) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = STEP[e.key]
    if (!step || e.altKey || e.ctrlKey || e.metaKey) return
    const focused = refs.current.findIndex((el) => el === e.target)
    const from = focused >= 0 ? focused : THEME_PREFERENCES.indexOf(value)
    const next = step(from, THEME_PREFERENCES.length)
    e.preventDefault()
    refs.current[next]?.focus()
    onChange(THEME_PREFERENCES[next])
  }

  return (
    <div role="radiogroup" {...names} className={cx(styles.group, LAYOUT[layout], className)} onKeyDown={onKeyDown}>
      {THEME_PREFERENCES.map((id, i) => {
        const checked = id === value
        const { label, icon } = THEME_CHOICE_INFO[id]
        return (
          <button
            key={id}
            ref={(el) => {
              refs.current[i] = el
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            // 묶음에 Tab으로 들어오는 자리는 고른 항목 하나(roving tabindex)
            tabIndex={checked ? 0 : -1}
            // 팝업을 연 사람이 바로 화살표로 고를 수 있게(팝업 안에서만 켠다)
            autoFocus={autoFocus && checked}
            className={cx(uiFocusRing, styles.choice)}
            onClick={() => onChange(id)}
          >
            {layout === 'list' && <Icon name={icon} />}
            {layout === 'buttons' && checked && <Icon name="check" />}
            <span className={styles.label}>{label}</span>
            {layout === 'list' && checked && <Icon name="check" className={styles.mark} />}
          </button>
        )
      })}
    </div>
  )
}
