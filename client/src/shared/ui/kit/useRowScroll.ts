import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'

/** 가장자리 흐림의 폭(ScrollRow.module.css와 같은 값). 들여온 항목은 이만큼 안쪽에 놓여 흐림에 덮이지 않는다 */
export const SCROLL_ROW_FADE = 28

/** 손을 뗀 뒤 미뤄 둔 이동까지의 시간: 터치의 누름(click)은 손을 뗀 뒤에 온다 */
export const PRESS_SETTLE_MS = 350

const CURRENT = "[aria-current='page'], [aria-pressed='true'], [aria-selected='true']"
const currentOf = (row: HTMLElement) => row.querySelector<HTMLElement>(CURRENT)

interface Hand {
  /** 줄을 누르고 있다 */
  pressed: boolean
  /** 고른 항목·키보드 포커스로 자리를 잡은 뒤에 사용자가 누르거나 밀었다 */
  touched: boolean
  /** 누르는 동안 고른 항목이 바뀌어, 손을 뗀 뒤로 미뤄 두었다 */
  deferred: boolean
  /** 우리가 둔 자리. 스크롤이 이 자리와 다르면 사용자가 민 것이다 */
  left: number
  /** 고른 항목·키보드 포커스로 자리를 잡기(1·2) 직전의 자리. 폭이 바뀌면(3) 여기서부터 다시 잡는다 */
  origin: number
}

/**
 * 옆으로 미는 줄(ScrollRow)의 자리를 정한다. 우리가 줄을 움직이는 때는 셋뿐이다:
 *  1. 고른 항목이 바뀌었을 때(current) — 새로 고른 항목을 들여온다
 *  2. 키보드로 포커스가 왔을 때(reveal) — 그 항목을 들여온다
 *  3. 줄이나 항목의 폭이 바뀌었을 때(창 크기·회전·늦게 온 글꼴) — 1·2 뒤로 사용자가 건드리지 않은 줄만 다시 맞춘다.
 *     누르거나 민 줄은 사용자가 둔 자리에 둔다. 다시 맞출 때는 지금 자리가 아니라 1·2가 자리를 잡기 시작한 자리(origin)에서
 *     새 폭으로 다시 잡는다 — 잠깐 좁아졌다 돌아오면(회전했다 되돌림, 전체 화면 캡처의 임시 배치) 1·2를 지금 폭에서 한 것과 같은 자리.
 *     예전에는 지금 자리에서 맞춰 좁을 때 민 만큼 줄이 끝 쪽에 남았다(auth-profile 휴대폰 시각 비교가 CI에서 가끔 탭 줄이 끝까지 밀린 채 찍혔다)
 * 누르고 있는 동안에는 어느 경우에도 움직이지 않는다: mousedown과 mouseup 사이에 줄이 움직이면 누름이 사라진다.
 */
export function useRowScroll(ref: RefObject<HTMLElement>, current: string | undefined, onSettle: () => void) {
  const hand = useRef<Hand>({ pressed: false, touched: false, deferred: false, left: 0, origin: 0 })

  /**
   * 항목이 흐림에 덮이지 않는 자리까지 들어오게 민다. 줄의 맨 끝 항목은 끝까지 민다(그쪽에는 흐림이 없다).
   * 1·2는 지금 자리에서 시작한다(그 자리를 origin으로 남긴다). refit(3)은 origin에서 다시 시작한다
   * scrollLeft를 쓴 값이 바로 읽힌다고 본다 — 이 줄에 부드러운 스크롤(scroll-behavior: smooth)을 넣으면 origin으로 되돌린 값이
   * 바로 읽히지 않아 자리 계산이 틀어진다(넣으려면 계산을 scrollLeft 대신 origin 값으로 해야 한다)
   */
  const place = useCallback(
    (item: HTMLElement | null, refit = false) => {
      const row = ref.current
      if (!row) return
      if (refit) row.scrollLeft = hand.current.origin
      else hand.current.origin = row.scrollLeft
      if (item && item !== row) {
        const left = item.offsetLeft - SCROLL_ROW_FADE
        const right = item.offsetLeft + item.offsetWidth + SCROLL_ROW_FADE
        if (left < row.scrollLeft) row.scrollLeft = Math.max(0, left)
        else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth
      }
      hand.current.left = row.scrollLeft
    },
    [ref],
  )

  /** 1: 고른 항목을 들여온다. 누르는 중이면 뗀 뒤로 미룬다 */
  const settle = useCallback(() => {
    hand.current.deferred = hand.current.pressed
    if (hand.current.pressed) return
    hand.current.touched = false
    place(ref.current && currentOf(ref.current))
    onSettle()
  }, [onSettle, place, ref])

  /** 2: 키보드로 포커스가 간 항목을 들여온다 */
  const reveal = useCallback(
    (item: HTMLElement) => {
      if (hand.current.pressed) return
      hand.current.touched = false
      place(item)
    },
    [place],
  )

  useLayoutEffect(settle, [current, settle])

  // 3: 폭이 바뀌었다
  useLayoutEffect(() => {
    const row = ref.current
    if (!row || typeof ResizeObserver === 'undefined') return
    // 일은 다음 프레임에 한다: 관찰 콜백 안에서 화면을 다시 그리게 하면 브라우저가 "ResizeObserver loop" 오류를 낸다(WebKit에서 드물게)
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        // 포커스가 줄 안에 있으면 그 항목을 지킨다 — 고른 항목으로 되돌리면 방금 들여온 포커스 항목이 다시 가려진다
        const focused = document.activeElement instanceof HTMLElement && row.contains(document.activeElement) ? document.activeElement : null
        if (!hand.current.pressed && !hand.current.touched) place(focused ?? currentOf(row), true)
        onSettle()
      })
    })
    observer.observe(row)
    // 항목의 폭도 본다: 글꼴이 늦게 오면 줄의 폭은 그대로인데 항목만 넓어져 들여놓은 것이 다시 가려진다
    for (const item of row.children) observer.observe(item)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [current, onSettle, place, ref])

  // 누름과 뗌. 뗀 것은 줄 밖에서도 일어난다. 터치로 밀면 손가락이 닿아 있어도 pointercancel이 오므로 터치는 touchend까지 본다
  useLayoutEffect(() => {
    const row = ref.current
    if (!row) return
    const state = hand.current
    let timer: ReturnType<typeof setTimeout> | undefined
    const down = () => {
      clearTimeout(timer)
      state.pressed = true
      state.touched = true
    }
    const up = () => {
      if (!state.pressed) return
      state.pressed = false
      if (state.deferred) timer = setTimeout(settle, PRESS_SETTLE_MS)
    }
    const cancel = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') up()
    }
    row.addEventListener('pointerdown', down)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('touchend', up)
    window.addEventListener('touchcancel', up)
    return () => {
      clearTimeout(timer)
      row.removeEventListener('pointerdown', down)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('touchend', up)
      window.removeEventListener('touchcancel', up)
    }
  }, [ref, settle])

  /** 줄이 스크롤됐다: 우리가 둔 자리와 다르면 사용자가 민 것이다. 내용이 좁아져 브라우저가 끝에 맞춘 것은 아니다 */
  const scrolled = useCallback(() => {
    const row = ref.current
    if (!row) return
    const state = hand.current
    const clamped = row.scrollLeft < state.left && row.scrollLeft >= row.scrollWidth - row.clientWidth - 1
    if (clamped) state.left = row.scrollLeft
    else if (Math.abs(row.scrollLeft - state.left) > 1) state.touched = true
  }, [ref])

  return { reveal, scrolled }
}
