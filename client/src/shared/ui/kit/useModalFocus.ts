import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

/** 열린 모달 스택 — Esc·Tab은 맨 위 모달만 처리한다 (모달 위에 모달이 뜨는 경우) */
const openStack: symbol[] = []

const FOCUSABLE =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]'

function focusablesIn(el: HTMLElement): HTMLElement[] {
  return Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(n => !n.closest('[hidden], [inert]'))
}

/**
 * 모달 대화상자(Dialog)의 포커스·키보드 동작. 겹쳐 떠도 한 스택으로 맨 위 것만 반응한다.
 * 열면 대화상자로 포커스(안쪽이 autoFocus로 이미 가져갔으면 그대로), Tab/Shift+Tab은 안에서 돈다, Esc로 닫는다,
 * 닫으면 열기 전 포커스로 돌아간다. 대화상자 요소에는 role="dialog" aria-modal="true" tabIndex={-1}을 준다.
 * Tab으로 멈추는 요소는 브라우저마다 다르다(Safari는 기본 설정에서 링크에 멈추지 않는다) — 목록의 처음·끝만 보면 끝이 링크인 대화상자에서
 * 그 앞 버튼의 Tab이 대화상자 밖(뒤 화면)으로 나간다. 그래서 Tab 직후 포커스가 밖으로 나가면 안으로 되돌린다(앞으로 가던 중이면 처음, 뒤로면 끝).
 */
export function useModalFocus(contentRef: RefObject<HTMLElement | null>, onClose: () => void): void {
  const onCloseRef = useRef(onClose)
  useLayoutEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  // 그리는 것과 한 번에(useLayoutEffect) 포커스·키 듣기를 건다 — 대화상자가 이벤트 밖(약속·타이머 뒤의 갱신)에서 열리면 useEffect는
  // 화면에 나온 뒤 따로 돈다. 그 사이에는 창이 보이는데 포커스는 연 자리에 남고 Esc·Tab이 먹지 않는다(P3-flake4 ①, notify 대신 확인 창 #371과 같다)
  // 닫을 때 돌아갈 곳(연 자리). 넣기는 그리기와 한 번에 잡지만, 돌려주기는 DOM을 뗀 뒤(useEffect 정리)에 한다 — useLayoutEffect 정리는
  // DOM을 떼기 전에 돌아, 바깥 대화상자 안에서 연 안쪽 대화상자가 같이 닫히면 곧 사라질 바깥의 버튼으로 포커스를 옮겨 body로 빠진다(#397 리뷰 M1)
  const openerRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const opener = openerRef
    return () => {
      const previous = opener.current
      opener.current = null
      if (previous && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])

  useLayoutEffect(() => {
    const me = Symbol('modal')
    openStack.push(me)
    const el = contentRef.current
    // StrictMode의 다시 걸기에서는 앞 정리가 아직 돌려주지 않았을 수 있다 — 처음 잡은 연 자리를 지킨다
    if (!openerRef.current) openerRef.current = document.activeElement instanceof HTMLElement && !el?.contains(document.activeElement) ? document.activeElement : null
    // 안쪽 요소가 autoFocus로 이미 포커스를 가져갔으면 그대로 둔다
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true })

    /** 방금 누른 Tab의 방향 — 그 Tab이 옮긴 포커스가 밖으로 나갔는지 볼 때만 쓴다(마우스·코드로 옮긴 포커스는 건드리지 않는다) */
    let tabbing: 'forward' | 'back' | null = null
    let tabTimer = 0
    const onFocusIn = (e: FocusEvent) => {
      if (!el || !tabbing || openStack[openStack.length - 1] !== me) return
      const to = e.target instanceof Element ? e.target : null
      // 안에서 움직였거나 다른 모달로 간 것은 그대로 둔다
      if (!to || el.contains(to) || to.closest('[role="dialog"][aria-modal="true"]')) return
      const items = focusablesIn(el)
      const back = tabbing === 'back'
      tabbing = null
      ;((back ? items[items.length - 1] : items[0]) ?? el).focus({ preventScroll: true })
    }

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
      } else {
        // 브라우저가 옮긴다 — 옮긴 곳이 밖이면 onFocusIn이 되돌린다. 포커스는 이 키 처리 바로 뒤에 옮겨진다
        tabbing = e.shiftKey ? 'back' : 'forward'
        window.clearTimeout(tabTimer)
        tabTimer = window.setTimeout(() => (tabbing = null))
      }
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('focusin', onFocusIn)
      window.clearTimeout(tabTimer)
      const i = openStack.indexOf(me)
      if (i >= 0) openStack.splice(i, 1)
    }
    // 열릴 때 한 번 건다(대화상자 요소는 바뀌지 않는다)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}
