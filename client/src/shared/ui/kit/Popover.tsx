import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { cx } from '../cx'
import { fitSide, verticalBounds } from './popoverFit'
import base from './base.module.css'
import styles from './Popover.module.css'

/** 열린 팝업 스택 — 포커스가 body로 빠진 때의 Esc는 가장 나중에 열린 것만 처리한다 */
const openStack: symbol[] = []

/** 화면 끝과 팝업 사이에 남기는 틈(px) */
const EDGE_GAP = 8

/** 포커스를 잃은 상태(아무것도 포커스되지 않음) */
const focusLost = () => document.activeElement === null || document.activeElement === document.body

export interface PopoverTriggerProps {
  ref: RefObject<HTMLButtonElement>
  onClick: () => void
  'aria-haspopup': 'dialog'
  'aria-expanded': boolean
  'aria-controls': string | undefined
}

export interface PopoverProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 팝업 이름(aria-label) */
  label: string
  /** 여는 버튼. 받은 props를 UiButton·IconButton에 그대로 펼친다 */
  trigger: (props: PopoverTriggerProps) => ReactNode
  /** 버튼의 어느 쪽 끝에 맞출지 */
  align?: 'start' | 'end'
  /** 버튼 아래(기본)·위 어느 쪽에 띄울지. 화면 아래쪽에 있는 버튼은 top. 그쪽에 자리가 없고 반대쪽에 있으면 반대로 연다 */
  side?: 'bottom' | 'top'
  children: ReactNode
  className?: string
}

const ALIGN = { start: styles.start, end: styles.end } satisfies Record<NonNullable<PopoverProps['align']>, string>
const SIDE = { bottom: styles.below, top: styles.above } satisfies Record<NonNullable<PopoverProps['side']>, string>

/**
 * 버튼 아래(또는 위)에 뜨는 작은 대화상자(뒤 화면을 막지 않음).
 * 열리면 팝업으로 포커스가 가고, Esc·바깥 누르기·Tab으로 나가기·버튼 다시 누르기로 닫힌다.
 * 닫힐 때 포커스가 팝업 안에 있었거나 갈 곳을 잃었으면(안쪽 버튼이 꺼지거나 사라짐) 버튼으로 돌아간다.
 * 가로로 화면 끝을 넘으면 안쪽으로 민다. 세로로는 고른 쪽(side)에 자리가 없으면 반대쪽으로 연다 — 자리는 화면과
 * overflow를 자르는 조상(스크롤 칸 등) 안에서 잰다. 가로로는 그런 조상 안에서 잘리므로 좁은 칸 안의 팝업은 내용 폭을 줄인다.
 */
export function Popover({ open, onOpenChange, label, trigger, align = 'start', side = 'bottom', children, className }: PopoverProps) {
  const id = useId()
  const rootRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  // Tab으로 나가 닫을 때 포커스가 가는 곳. blur 중에는 브라우저가 포커스를 아직 옮기지 않아(body) 갈 곳을 잃은 것처럼 보인다 —
  // 그때 닫히며 버튼으로 되돌리면 Tab이 팝업 밖으로 나가지 못한다
  const leavingRef = useRef<Node | null>(null)

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open || e.key !== 'Escape' || e.nativeEvent.isComposing) return
    e.stopPropagation() // 바깥 모달까지 같이 닫히지 않게
    onOpenChange(false)
  }
  const onBlur = (e: FocusEvent) => {
    const to = e.relatedTarget as Node | null
    if (open && to && !rootRef.current?.contains(to)) {
      leavingRef.current = to
      onOpenChange(false)
      // 쓰는 쪽이 닫기를 거절하면(열린 채로 둠) 팝업이 닫히지 않아 이 표시를 읽을 곳이 없다 — 남겨 두면 나중에 Esc 등으로 닫을 때
      // Tab으로 나간 것으로 보고 포커스를 버튼으로 돌려주지 않는다(P2-40 ③). 닫혔다면 패널 정리가 이미 읽었다(같은 이벤트의 커밋)
      setTimeout(() => {
        if (leavingRef.current === to) leavingRef.current = null
      })
    }
  }

  // 열린 채 여는 버튼을 누를 때 포커스를 팝업에 둔다. Safari는 버튼을 눌러도 버튼이 아니라 포커스 가능한 조상에 포커스를 줘서,
  // 그대로 두면 onBlur가 먼저 닫고 이어지는 click이 다시 연다
  const onMouseDown = (e: MouseEvent) => {
    if (open && triggerRef.current?.contains(e.target as Node)) e.preventDefault()
  }

  return (
    <span ref={rootRef} className={styles.popover} onKeyDown={onKeyDown} onBlur={onBlur} onMouseDown={onMouseDown}>
      {trigger({
        ref: triggerRef,
        onClick: () => onOpenChange(!open),
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        'aria-controls': open ? id : undefined,
      })}
      {open && (
        <PopoverPanel
          id={id}
          label={label}
          align={align}
          side={side}
          className={className}
          rootRef={rootRef}
          triggerRef={triggerRef}
          leavingRef={leavingRef}
          onClose={() => onOpenChange(false)}
        >
          {children}
        </PopoverPanel>
      )}
    </span>
  )
}

interface PopoverPanelProps {
  id: string
  label: string
  align: 'start' | 'end'
  side: 'bottom' | 'top'
  className?: string
  rootRef: RefObject<HTMLElement>
  triggerRef: RefObject<HTMLButtonElement>
  leavingRef: { current: Node | null }
  onClose: () => void
  children: ReactNode
}

function PopoverPanel({ id, label, align, side, className, rootRef, triggerRef, leavingRef, onClose, children }: PopoverPanelProps) {
  const ref = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  const lastInnerFocusRef = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    const triggerEl = triggerRef.current
    if (!el) return
    leavingRef.current = null
    if (!el.contains(document.activeElement)) {
      // 안쪽 요소가 autoFocus로 이미 포커스를 가져갔으면 그대로 둔다. StrictMode(개발)는 effect를 한 번 더 돌려
      // 아래 cleanup이 포커스를 버튼으로 옮긴 뒤 다시 들어오므로, 그때 안에 있던 요소로 되돌린다
      const inner = lastInnerFocusRef.current
      ;(inner && el.contains(inner) ? inner : el).focus({ preventScroll: true })
    }
    return () => {
      const active = document.activeElement
      const inside = el.contains(active)
      lastInnerFocusRef.current = inside ? (active as HTMLElement) : null
      const leaving = leavingRef.current
      leavingRef.current = null
      // 다른 조작 요소로 간(또는 Tab으로 가는 중인) 포커스는 빼앗지 않는다
      if (!inside && (!focusLost() || leaving?.isConnected)) return
      triggerEl?.focus({ preventScroll: true })
      // 바깥의 빈 곳을 누르면 이어지는 mousedown이 포커스를 body로 옮긴다 — 다른 조작 요소로 간 게 아니면 되돌린다
      setTimeout(() => {
        if (focusLost()) triggerEl?.focus({ preventScroll: true })
      })
    }
  }, [triggerRef, leavingRef])

  // 실제로 띄운 쪽: 고른 쪽에 자리가 없고 반대쪽에 있으면 뒤집는다
  const [placed, setPlaced] = useState(side)

  // 가로로 화면 밖이면 안쪽으로 밀고, 세로로 자리가 없으면 뒤집는다(열 때·창 크기·내용 크기가 바뀔 때, 그리고 열린 채 페이지나 조상 칸이 스크롤될 때 —
  // 버튼이 움직이면 남는 자리가 달라진다). 뒤집은 결과는 다음 판단에 들어가지 않아(고른 쪽과 잰 값만 본다) 스크롤 중에 떨리지 않는다
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const keepInView = () => {
      el.style.transform = ''
      const { left, right, height } = el.getBoundingClientRect()
      const max = document.documentElement.clientWidth - EDGE_GAP
      const shift = Math.max(Math.min(0, max - right), EDGE_GAP - left)
      if (shift !== 0) el.style.transform = `translateX(${shift}px)`
      const anchor = rootRef.current?.getBoundingClientRect()
      if (anchor) setPlaced(fitSide(side, height, anchor, verticalBounds(rootRef.current!)))
    }
    keepInView()
    window.addEventListener('resize', keepInView)
    // 스크롤과 내용 크기 변화는 프레임마다 한 번만, 다음 프레임에 다시 잰다. scroll은 위로 퍼지지 않으므로 capture로 조상 스크롤 칸의 것까지 듣는다.
    // 관찰 콜백 안에서 바로 밀거나 뒤집지 않는다(P2-36 ①): transform이 바뀌면 문서의 넘침이 달라져 스크롤 막대가 생기거나 사라지고, 그러면
    // 더 얕은 곳에서 관찰하는 머리글(app/shell/SiteHeader)의 폭이 같은 프레임에 바뀌어 WebKit이 "ResizeObserver loop completed with
    // undelivered notifications" 오류를 낸다(mobile-layout 웹 방장 시험이 WebKit에서 40번 중 6번 실패). 처음 열 때의 자리는 위에서 바로 정한다
    let frame = 0
    const later = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0
        keepInView()
      })
    }
    window.addEventListener('scroll', later, { capture: true, passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later)
    observer?.observe(el)
    return () => {
      window.removeEventListener('resize', keepInView)
      window.removeEventListener('scroll', later, { capture: true })
      cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [align, side, rootRef])

  useEffect(() => {
    const me = Symbol('popover')
    openStack.push(me)
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) onCloseRef.current()
    }
    // 안쪽 버튼이 꺼지거나 사라져 포커스가 body로 빠지면 root의 keydown이 못 듣는다. 바깥 모달보다 먼저 듣게 capture로
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || !focusLost() || openStack[openStack.length - 1] !== me) return
      // 팝업 위에 열린 모달이 있으면 Esc는 그 모달 것
      const modals = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]'))
      if (modals.some((m) => !m.contains(rootRef.current))) return
      e.stopImmediatePropagation()
      onCloseRef.current()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      openStack.splice(openStack.indexOf(me), 1)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [rootRef])

  return (
    <div
      ref={ref}
      id={id}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      className={cx(base.text, styles.panel, ALIGN[align], SIDE[placed], className)}
      data-side={placed}
    >
      {children}
    </div>
  )
}
