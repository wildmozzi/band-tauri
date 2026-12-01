import { useCallback, useLayoutEffect, useRef, useState, type FocusEvent, type HTMLAttributes } from 'react'
import { cx } from '../cx'
import { lastInputWasKeyboard, watchInputModality } from './inputModality'
import styles from './ScrollRow.module.css'

export interface ScrollRowProps extends HTMLAttributes<HTMLElement> {
  as?: 'div' | 'ul'
  /**
   * 지금 고른 항목이 무엇인지(경로, 고른 값 등). 바뀌면 그 항목(aria-current='page'나 aria-pressed='true')이 가려져 있을 때 보이는 곳으로 민다.
   * 줄의 폭이 바뀔 때(창 크기·화면 회전)도 다시 맞춘다 — 포커스가 줄 안에 있으면 고른 항목 대신 포커스가 있는 항목을
   */
  current?: string
}

/** 가장자리 흐림의 폭(ScrollRow.module.css와 같은 값). 들여온 항목은 이만큼 안쪽에 놓여 흐림에 덮이지 않는다 */
export const SCROLL_ROW_FADE = 28

const CURRENT = "[aria-current='page'], [aria-pressed='true']"

/**
 * 폭이 모자라면 옆으로 미는 한 줄(메뉴·고르기 버튼). 스크롤바 대신 가려진 쪽 가장자리를 흐려 더 있음을 알리고,
 * 키보드로 포커스가 간 항목과 지금 고른 항목은 보이는 곳으로 민다 — 가로로만 움직이고 페이지는 움직이지 않는다.
 * 마우스·터치로 누른 항목은 그때 밀지 않는다: 누르는 사이(mousedown과 mouseup 사이)에 줄이 움직이면 누름이 사라진다.
 * 누른 결과로 고른 항목이 바뀌면(current) 그때 들여온다.
 * 폭이 넉넉하면 여느 줄과 같다. className은 배치(간격·줄바꿈)만 정한다.
 */
export function ScrollRow({ as: Tag = 'div', current, className, onFocus, onScroll, ...rest }: ScrollRowProps) {
  const ref = useRef<HTMLDivElement & HTMLUListElement>(null)
  const [more, setMore] = useState({ start: false, end: false })

  /** 양쪽에 가려진 것이 있는지 */
  const measure = useCallback(() => {
    const row = ref.current
    if (!row) return
    const start = row.scrollLeft > 1
    const end = row.scrollLeft + row.clientWidth < row.scrollWidth - 1
    setMore((prev) => (prev.start === start && prev.end === end ? prev : { start, end }))
  }, [])

  /** 항목이 흐림에 덮이지 않는 자리까지 들어오게 민다. 줄의 맨 끝 항목은 끝까지 민다(그쪽에는 흐림이 없다) */
  const reveal = useCallback((item: HTMLElement | null) => {
    const row = ref.current
    if (!row || !item || item === row) return
    const left = item.offsetLeft - SCROLL_ROW_FADE
    const right = item.offsetLeft + item.offsetWidth + SCROLL_ROW_FADE
    if (left < row.scrollLeft) row.scrollLeft = Math.max(0, left)
    else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth
  }, [])

  useLayoutEffect(() => {
    watchInputModality()
    const row = ref.current
    if (!row) return
    const current = () => row.querySelector<HTMLElement>(CURRENT)
    reveal(current())
    measure()
    if (typeof ResizeObserver === 'undefined') return
    // 폭이 바뀌면 다시 맞춘다. 포커스가 줄 안에 있으면 그 항목을 지킨다 — 고른 항목으로 되돌리면 방금 들여온 포커스 항목이 다시 가려진다.
    // 일은 다음 프레임에 한다: 관찰 콜백 안에서 화면을 다시 그리게 하면 브라우저가 "ResizeObserver loop" 오류를 낸다(WebKit에서 드물게)
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const focused = document.activeElement instanceof HTMLElement && row.contains(document.activeElement) ? document.activeElement : null
        reveal(focused ?? current())
        measure()
      })
    })
    observer.observe(row)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [current, measure, reveal])

  return (
    <Tag
      ref={ref}
      className={cx(styles.row, className)}
      data-more-start={more.start || undefined}
      data-more-end={more.end || undefined}
      onScroll={(e) => {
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
