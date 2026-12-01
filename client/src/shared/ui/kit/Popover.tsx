import { useEffect, useId, useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { cx } from '../cx'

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
  children: ReactNode
  className?: string
}

/**
 * 버튼 아래에 뜨는 작은 대화상자(뒤 화면을 막지 않음).
 * 열리면 팝업으로 포커스가 가고, Esc·바깥 누르기·Tab으로 나가기·버튼 다시 누르기로 닫힌다.
 * 닫힐 때 포커스가 팝업 안에 있었으면 버튼으로 돌아간다.
 */
export function Popover({ open, onOpenChange, label, trigger, align = 'start', children, className }: PopoverProps) {
  const id = useId()
  const rootRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open || e.key !== 'Escape' || e.nativeEvent.isComposing) return
    e.stopPropagation() // 바깥 모달까지 같이 닫히지 않게
    onOpenChange(false)
  }
  const onBlur = (e: FocusEvent) => {
    const to = e.relatedTarget as Node | null
    if (open && to && !rootRef.current?.contains(to)) onOpenChange(false)
  }

  return (
    <span ref={rootRef} className="ui-popover" onKeyDown={onKeyDown} onBlur={onBlur}>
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
          className={className}
          rootRef={rootRef}
          triggerRef={triggerRef}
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
  className?: string
  rootRef: RefObject<HTMLElement>
  triggerRef: RefObject<HTMLButtonElement>
  onClose: () => void
  children: ReactNode
}

function PopoverPanel({ id, label, align, className, rootRef, triggerRef, onClose, children }: PopoverPanelProps) {
  const ref = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useLayoutEffect(() => {
    const el = ref.current
    const triggerEl = triggerRef.current
    // 안쪽 요소가 autoFocus로 이미 포커스를 가져갔으면 그대로 둔다
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true })
    return () => {
      if (!el?.contains(document.activeElement)) return
      triggerEl?.focus({ preventScroll: true })
      // 바깥의 빈 곳을 누르면 이어지는 mousedown이 포커스를 body로 옮긴다 — 다른 조작 요소로 간 게 아니면 되돌린다
      setTimeout(() => {
        if (document.activeElement === document.body && triggerEl?.isConnected) triggerEl.focus({ preventScroll: true })
      })
    }
  }, [triggerRef])

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) onCloseRef.current()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [rootRef])

  return (
    <div
      ref={ref}
      id={id}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      className={cx('ui-popover__panel', `ui-popover__panel--${align}`, className)}
    >
      {children}
    </div>
  )
}
