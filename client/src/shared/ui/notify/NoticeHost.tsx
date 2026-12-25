import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentType, type CSSProperties, type FocusEvent } from 'react'
import { IconButton, Notice, UiButton } from '../kit/core'
import { ANCHORED_MAX, answerConfirm, closeCopyText, dismissNotice, getNoticeState, NOTICE_MS, registerNoticeHost, showNotice, subscribeNotices, type ConfirmRequest, type NoticeItem, type NoticeState } from './noticeStore'
import type { NoticeDialogsProps } from './NoticeDialogs'
import styles from './NoticeHost.module.css'

/** 자리를 받은 영역 안쪽 여백 */
const ANCHOR_INSET_PX = 8

/** 확인·복사 창(kit Dialog)은 처음 필요할 때 받는다 — 첫 화면 JS에 Dialog를 싣지 않는다(e2e/bundle-budget). 성공한 받기만 기억한다 */
/** 창 묶음이 이만큼 안에 오지 않으면 그 요청은 대신 창으로 묻는다 */
const DIALOGS_SLOW_MS = 3000
let dialogsModule: Promise<ComponentType<NoticeDialogsProps>> | null = null
function loadDialogs(): Promise<ComponentType<NoticeDialogsProps>> {
  dialogsModule ??= import('./NoticeDialogs').then(
    m => m.NoticeDialogs,
    (err: unknown) => {
      dialogsModule = null
      throw err
    },
  )
  return dialogsModule
}

function NoticeToast({ item, paused }: { item: NoticeItem; paused: boolean }) {
  const ms = NOTICE_MS[item.tone]
  useEffect(() => {
    if (ms == null || paused) return
    // 멈췄다 풀리면 처음부터 다시 센다(읽던 글이 바로 사라지지 않게)
    const t = window.setTimeout(() => dismissNotice(item.id), ms)
    return () => window.clearTimeout(t)
  }, [item.id, ms, paused])

  return (
    <Notice
      tone={item.tone}
      className={styles.toast}
      actions={<IconButton size="sm" icon="close" aria-label="알림 닫기" onClick={() => dismissNotice(item.id)} />}
    >
      {item.message}
    </Notice>
  )
}

/**
 * 창 묶음(NoticeDialogs)을 받지 못했을 때의 대신 확인 창 — 첫 화면 묶음의 부품(Notice·버튼)만 쓴다.
 * 지연 조각을 못 받는 상황(배포 뒤 옛 묶음, 연결 끊김)에서 나오는 "새로고침"도 이 창으로 물을 수 있다(#353 리뷰 H-1).
 * 키보드는 모달과 같다: 처음 포커스는 취소, Tab은 두 버튼 사이에서 돈다, Esc는 취소, 닫으면 연 자리로.
 * (kit useModalFocus를 쓰지 않는다 — 첫 화면 JS에 싣지 않으려고. 이 창이 떠 있는 동안 다른 모달이 열리지 않는다)
 */
function FallbackConfirm({ request }: { request: ConfirmRequest }) {
  const panelRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const cancel = () => answerConfirm(false)
  // 그리는 것과 한 번에(useLayoutEffect) 포커스·키 듣기를 건다 — 이 창은 조각 받기 실패(약속 거절) 뒤에 뜨므로 useEffect는 화면에 나온 뒤
  // 따로 돈다. 그 사이에는 창이 보이는데 포커스는 연 자리에 남고 Esc·Tab은 아래 대화상자가 받는다(Enter는 연 버튼을 다시 누른다)
  useLayoutEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    cancelRef.current?.focus({ preventScroll: true })
    // Esc·Tab은 이 창이 먼저(window capture) 받고 더 보내지 않는다 — 아래에 이미 열린 kit 대화상자(useModalFocus)가
    // 키를 가져가 포커스를 데려가거나 Esc로 같이 닫히지 않게(#353 재리뷰 N-2). Esc는 포커스가 어디 있든 취소
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        answerConfirm(false)
        return
      }
      if (e.key !== 'Tab' || !panelRef.current) return
      e.preventDefault()
      e.stopImmediatePropagation()
      const buttons = Array.from(panelRef.current.querySelectorAll('button'))
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
      const next = at < 0 ? (e.shiftKey ? buttons.length - 1 : 0) : (at + (e.shiftKey ? buttons.length - 1 : 1)) % buttons.length
      buttons[next]?.focus()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])

  return (
    <div className={styles.fallback}>
      <div className={styles.backdrop} onClick={cancel} />
      <div ref={panelRef} className={styles.fallbackPanel} role="alertdialog" aria-modal="true" aria-label={request.title} tabIndex={-1}>
        <Notice
          tone={request.danger ? 'warn' : 'info'}
          className={styles.fallbackNotice}
          actions={
            <>
              <UiButton ref={cancelRef} touch size="sm" variant="ghost" onClick={cancel}>
                {request.cancelLabel ?? '취소'}
              </UiButton>
              <UiButton touch size="sm" variant={request.danger ? 'danger' : 'primary'} onClick={() => answerConfirm(true)}>
                {request.confirmLabel}
              </UiButton>
            </>
          }
        >
          <strong className={styles.fallbackTitle}>{request.title}</strong>
          {request.message && <span className={styles.fallbackMessage}>{request.message}</span>}
        </Notice>
      </div>
    </div>
  )
}

/** 자리를 받은 요소의 화면 위치(위쪽 안) — 크기가 바뀌거나 창이 바뀌면 다시 잰다 */
function useAnchorStyle(anchor: HTMLElement | null): CSSProperties | undefined {
  const [measured, setMeasured] = useState<{ el: HTMLElement; style: CSSProperties } | null>(null)
  useLayoutEffect(() => {
    if (!anchor) return
    const measure = () => {
      const r = anchor.getBoundingClientRect()
      setMeasured({ el: anchor, style: { top: r.top + ANCHOR_INSET_PX, left: r.left + ANCHOR_INSET_PX, width: Math.max(0, r.width - ANCHOR_INSET_PX * 2) } })
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(anchor)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [anchor])
  // 자리가 바뀌었거나 없어졌으면 지난 값은 쓰지 않는다
  return anchor && measured?.el === anchor ? measured.style : undefined
}

/**
 * 앱 전역 알림 줄과 확인·복사 창을 그리는 자리(noticeStore). 앱 루트에 하나 둔다 — 화면이 바뀌어도 알림은 남는다. 이 부분은 지연 묶음이 아니다:
 * 연결이 끊겨 조각을 못 받을 때가 알림이 가장 필요한 때다.
 * - 알림은 화면 아래 가운데(업데이트 알림 --ui-bottom-notice 위, 휴대폰 홈 막대 위)에 쌓인다. 화면이 자리를 주면(useNoticeAnchor — 데스크톱 합주실의 채팅 칸)
 *   그 위쪽 안에 놓여 믹서·마이크 끄기 같은 조작을 덮지 않는다.
 * - 읽어 주기: 늘 있는 두 aria-live 영역에 글을 넣는다 — 실패는 assertive, 나머지는 polite. 새로 끼운 요소의 역할(alert·status)보다 확실하게 읽힌다.
 *   영역에 role을 주지 않는다: 비어 있는 alert·status가 화면의 다른 안내 찾기(getByRole)와 섞이지 않게.
 * - 확인 창은 kit Dialog(지연 묶음). 받지 못하면 첫 화면 부품으로 만든 대신 창(FallbackPrompt)으로 같은 것을 묻는다.
 */
export function NoticeHost() {
  const state: NoticeState = useSyncExternalStore(subscribeNotices, getNoticeState, getNoticeState)
  const [Dialogs, setDialogs] = useState<ComponentType<NoticeDialogsProps> | null>(null)
  /** 창 묶음을 받지 못한 요청(확인·복사의 id) — 그 요청은 대신 창으로 묻는다. 새 요청은 다시 받아 본다(연결이 돌아왔을 수 있다) */
  const [failedFor, setFailedFor] = useState<number | null>(null)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const stackRef = useRef<HTMLDivElement>(null)
  /** 알림 안으로 포커스가 들어오기 전 자리 — 알림이 닫혀 포커스를 잃으면 그리로 돌려 body로 빠지지 않게 */
  const returnFocus = useRef<HTMLElement | null>(null)
  /** 포커스가 알림 안에 있다(그리는 중 멈춤을 푸는 것과 따로 — 마지막 알림이 닫혀도 돌려보낼 수 있게) */
  const focusInside = useRef(false)
  const requestId = state.confirm?.id ?? state.copy?.id ?? null
  const fallbackConfirm = state.confirm && failedFor === state.confirm.id ? state.confirm : null
  const anchorStyle = useAnchorStyle(state.anchor)
  const visible = state.anchor ? state.notices.slice(-ANCHORED_MAX) : state.notices

  useEffect(() => registerNoticeHost(), [])

  // 알림이 다 내려가면 멈춤도 푼다(빈 자리에서는 mouseleave가 오지 않을 수 있다) — 그리는 중에 앞 값과 비교해 맞춘다
  const empty = visible.length === 0
  const [wasEmpty, setWasEmpty] = useState(empty)
  if (empty !== wasEmpty) {
    setWasEmpty(empty)
    if (empty) {
      setHovered(false)
      setFocused(false)
    }
  }

  useEffect(() => {
    if (requestId == null || Dialogs) return
    let live = true
    // 받기가 실패하거나 DIALOGS_SLOW_MS 안에 끝나지 않으면(멈춘 연결) 이 요청은 첫 화면 부품으로 대신한다 — 묻는 쪽이 끝없이 기다리지 않게(#353 재리뷰 L-b).
    // 늦게라도 받으면 다음 요청부터 창을 쓴다(지금 요청은 대신 창 그대로 — 묻는 도중에 바뀌지 않게)
    const fallBack = () => {
      if (!live) return
      live = false
      clearTimeout(slow)
      // 복사 창 대신: 글을 실패 알림으로 보여 준다(닫을 때까지 남고 고를 수 있다). 확인은 아래 대신 창으로 묻는다
      const { copy } = getNoticeState()
      if (copy && copy.id === requestId) {
        closeCopyText()
        showNotice(`${copy.label}를 직접 복사하세요: ${copy.text}`, 'bad')
        return
      }
      setFailedFor(requestId)
    }
    const slow = setTimeout(fallBack, DIALOGS_SLOW_MS)
    loadDialogs().then(
      C => {
        clearTimeout(slow)
        setDialogs(() => C)
      },
      fallBack,
    )
    return () => {
      live = false
      clearTimeout(slow)
    }
  }, [requestId, Dialogs])

  // 포커스가 든 알림이 닫혀 사라지면 들어오기 전 자리(없으면 남은 알림의 닫기)로
  useLayoutEffect(() => {
    const stack = stackRef.current
    if (!focusInside.current || !stack || stack.contains(document.activeElement)) return
    const next = stack.querySelector<HTMLElement>('button')
    const back = returnFocus.current?.isConnected ? returnFocus.current : null
    ;(next ?? back)?.focus({ preventScroll: true })
    if (!next) focusInside.current = false
  }, [visible])

  const onFocusIn = (e: FocusEvent<HTMLDivElement>) => {
    const from = e.relatedTarget
    if (from instanceof HTMLElement && !e.currentTarget.contains(from)) returnFocus.current = from
    focusInside.current = true
    setFocused(true)
  }
  const onFocusOut = (e: FocusEvent<HTMLDivElement>) => {
    const to = e.relatedTarget
    if (to instanceof Node && e.currentTarget.contains(to)) return
    if (to) {
      focusInside.current = false
      setFocused(false)
      return
    }
    // 다음 자리가 없다: 바깥 빈 곳을 눌렀거나(요소는 남아 있다) 닫기를 눌러 그 버튼이 사라졌다(위 효과가 포커스를 옮긴다)
    const left = e.target
    queueMicrotask(() => {
      if (!left.isConnected) return
      focusInside.current = false
      setFocused(false)
    })
  }

  const paused = hovered || focused
  const bad = visible.filter(n => n.tone === 'bad')
  const calm = visible.filter(n => n.tone !== 'bad')

  return (
    <>
      <div
        ref={stackRef}
        className={anchorStyle ? styles.anchored : styles.stack}
        style={anchorStyle}
        data-testid="app-notices"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={onFocusIn}
        onBlur={onFocusOut}
      >
        <div aria-live="assertive" className={styles.region} data-tone-group="bad">
          {bad.map(item => (
            <NoticeToast key={item.id} item={item} paused={paused} />
          ))}
        </div>
        <div aria-live="polite" className={styles.region} data-tone-group="calm">
          {calm.map(item => (
            <NoticeToast key={item.id} item={item} paused={paused} />
          ))}
        </div>
      </div>
      {fallbackConfirm && <FallbackConfirm key={fallbackConfirm.id} request={fallbackConfirm} />}
      {Dialogs && <Dialogs confirm={fallbackConfirm ? null : state.confirm} copy={state.copy} />}
    </>
  )
}
