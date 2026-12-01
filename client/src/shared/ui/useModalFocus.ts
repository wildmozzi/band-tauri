import { useEffect, useRef, type RefObject } from 'react'

/** 열린 모달 스택 — Esc·Tab은 맨 위 모달만 처리한다 (모달 위에 모달이 뜨는 경우) */
const openStack: symbol[] = []

const FOCUSABLE =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]'

function focusablesIn(el: HTMLElement): HTMLElement[] {
  return Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(n => !n.closest('[hidden], [inert]'))
}

/**
 * 모달 대화상자의 포커스·키보드 동작(옛 Modal과 새 kit Dialog가 같이 쓴다 — 둘이 겹쳐 떠도 한 스택으로 맨 위 것만 반응한다).
 * 열면 대화상자로 포커스(안쪽이 autoFocus로 이미 가져갔으면 그대로), Tab/Shift+Tab은 안에서 돈다, Esc로 닫는다,
 * 닫으면 열기 전 포커스로 돌아간다. 대화상자 요소에는 role="dialog" aria-modal="true" tabIndex={-1}을 준다.
 */
export function useModalFocus(contentRef: RefObject<HTMLElement | null>, onClose: () => void): void {
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    const me = Symbol('modal')
    openStack.push(me)
    const el = contentRef.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // 안쪽 요소가 autoFocus로 이미 포커스를 가져갔으면 그대로 둔다
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true })

    const onKeyDown = (e: KeyboardEvent) => {
      if (!el) return
      // 포커스가 든 대화상자가 처리한다. 포커스가 대화상자 밖이면 가장 나중에 열린 모달이 처리한다
      const owner = document.activeElement?.closest('[role="dialog"][aria-modal="true"]')
      if (owner ? owner !== el : openStack[openStack.length - 1] !== me) return
      if (e.key === 'Escape') {
        e.stopPropagation()
        onCloseRef.current()
        return
      }
      if (e.key !== 'Tab') return
      const items = focusablesIn(el)
      if (items.length === 0) {
        e.preventDefault()
        el.focus()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (e.shiftKey && (active === first || active === el || !el.contains(active))) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && (active === last || !el.contains(active))) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      const i = openStack.indexOf(me)
      if (i >= 0) openStack.splice(i, 1)
      if (previous && previous.isConnected) previous.focus({ preventScroll: true })
    }
    // 열릴 때 한 번 건다(대화상자 요소는 바뀌지 않는다)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}
