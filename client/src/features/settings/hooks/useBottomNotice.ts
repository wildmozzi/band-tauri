import { useEffect, type RefObject } from 'react'

const BOTTOM_NOTICE_VAR = '--ui-bottom-notice'
/** 알림의 아래 여백(UpdateNotice.module.css의 bottom)과, 그 위에 놓이는 것과의 간격 */
const BOTTOM_OFFSET_PX = 24
const GAP_PX = 8

/**
 * 화면 아래에 떠 있는 알림이 차지한 높이(아래 여백 포함)를 <html>의 --ui-bottom-notice에 적어 둔다 — 미니 플레이어는 그 위로
 * 올라가고, 창 하나를 꽉 쓰는 데스크톱 앱 합주실은 그만큼 아래를 비운다(docs/frontend-architecture.md "합주실 둘레").
 */
export function useBottomNotice(ref: RefObject<HTMLElement | null>, visible: boolean): void {
  useEffect(() => {
    const el = ref.current
    if (!visible || !el) return
    const root = document.documentElement
    const publish = () => root.style.setProperty(BOTTOM_NOTICE_VAR, `${el.offsetHeight + BOTTOM_OFFSET_PX + GAP_PX}px`)
    publish()
    // 글이 바뀌거나(내려받는 중…) 창 폭이 줄어 줄이 바뀌면 높이가 달라진다
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish)
    observer?.observe(el)
    return () => {
      observer?.disconnect()
      root.style.removeProperty(BOTTOM_NOTICE_VAR)
    }
  }, [ref, visible])
}
