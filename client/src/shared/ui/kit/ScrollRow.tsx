import { useCallback, useLayoutEffect, useRef, useState, type FocusEvent, type HTMLAttributes } from 'react'
import { cx } from '../cx'
import { lastInputWasKeyboard, watchInputModality } from './inputModality'
import { useRowScroll } from './useRowScroll'
import styles from './ScrollRow.module.css'

export interface ScrollRowProps extends HTMLAttributes<HTMLElement> {
  as?: 'div' | 'ul'
  /** 지금 고른 항목이 무엇인지(경로, 고른 값 등). 바뀌면 그 항목(aria-current='page'·aria-pressed='true'·aria-selected='true')이 가려져 있을 때 보이는 곳으로 민다 */
  current?: string
}

/**
 * 폭이 모자라면 옆으로 미는 한 줄(메뉴·고르기 버튼). 스크롤바 대신 가려진 쪽 가장자리를 흐려 더 있음을 알리고,
 * 키보드로 포커스가 간 항목과 지금 고른 항목은 보이는 곳으로 민다 — 가로로만 움직이고 페이지는 움직이지 않는다.
 * 누르는 동안과 사용자가 민 뒤에는 줄을 움직이지 않는다(규칙은 useRowScroll).
 * 폭이 넉넉하면 여느 줄과 같다. className은 배치(간격·줄바꿈)만 정한다.
 */
export function ScrollRow({ as: Tag = 'div', current, className, onFocus, onScroll, ...rest }: ScrollRowProps) {
  const ref = useRef<HTMLDivElement & HTMLUListElement>(null)
  const [more, setMore] = useState({ start: false, end: false })
  useLayoutEffect(watchInputModality, [])

  /** 양쪽에 가려진 것이 있는지 */
  const measure = useCallback(() => {
    const row = ref.current
    if (!row) return
    const start = row.scrollLeft > 1
    const end = row.scrollLeft + row.clientWidth < row.scrollWidth - 1
    setMore((prev) => (prev.start === start && prev.end === end ? prev : { start, end }))
  }, [])
  const { reveal, scrolled } = useRowScroll(ref, current, measure)

  return (
    <Tag
      ref={ref}
      className={cx(styles.row, className)}
      data-more-start={more.start || undefined}
      data-more-end={more.end || undefined}
      onScroll={(e) => {
        scrolled()
        measure()
        onScroll?.(e)
      }}
      onFocus={(e: FocusEvent<HTMLElement>) => {
        if (lastInputWasKeyboard()) reveal(e.target)
        onFocus?.(e)
      }}
      {...rest}
    />
  )
}
