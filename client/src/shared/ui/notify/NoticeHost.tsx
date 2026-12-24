import { useEffect, useState, useSyncExternalStore, type ComponentType } from 'react'
import { IconButton, Notice } from '../kit/core'
import { answerConfirm, closeCopyText, dismissNotice, getNoticeState, registerNoticeHost, showNotice, subscribeNotices, type NoticeItem, type NoticeState } from './noticeStore'
import type { NoticeDialogsProps } from './NoticeDialogs'
import styles from './NoticeHost.module.css'

/** 알림이 떠 있는 시간: 안내는 짧게, 주의·실패는 읽을 시간을 더 준다 */
const NOTICE_MS = { info: 4000, warn: 7000, bad: 7000 } as const

export const DIALOGS_LOAD_FAILED = '확인 창을 불러오지 못했습니다. 다시 시도해 주세요.'

/** 확인·복사 창(kit Dialog)은 처음 필요할 때 받는다 — 첫 화면 JS에 Dialog를 싣지 않는다(e2e/bundle-budget). 성공한 받기만 기억한다 */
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

function NoticeToast({ item }: { item: NoticeItem }) {
  useEffect(() => {
    const t = window.setTimeout(() => dismissNotice(item.id), NOTICE_MS[item.tone])
    return () => window.clearTimeout(t)
  }, [item.id, item.tone])

  return (
    <Notice
      tone={item.tone}
      // 실패는 바로 읽고, 안내는 차례가 오면 읽는다
      role={item.tone === 'bad' ? 'alert' : 'status'}
      className={styles.toast}
      actions={<IconButton size="sm" icon="close" aria-label="알림 닫기" onClick={() => dismissNotice(item.id)} />}
    >
      {item.message}
    </Notice>
  )
}

/**
 * 앱 전역 알림 줄과 확인·복사 창을 그리는 자리(noticeStore). 앱 루트에 하나 둔다 — 화면이 바뀌어도 알림은 남는다.
 * 알림은 화면 아래 가운데에 쌓이고(최대 3개) 저절로 사라진다. 확인 창은 kit Dialog라 Esc·바깥 누르기는 "취소", 닫히면 포커스가 연 자리로 돌아간다.
 */
export function NoticeHost() {
  const state: NoticeState = useSyncExternalStore(subscribeNotices, getNoticeState, getNoticeState)
  const [Dialogs, setDialogs] = useState<ComponentType<NoticeDialogsProps> | null>(null)
  const needDialogs = state.confirm != null || state.copy != null

  useEffect(() => registerNoticeHost(), [])

  useEffect(() => {
    if (!needDialogs || Dialogs) return
    let live = true
    loadDialogs().then(
      C => {
        if (live) setDialogs(() => C)
      },
      () => {
        if (!live) return
        // 창을 못 띄웠다 — 묻던 일은 하지 않는다(취소와 같다)
        answerConfirm(false)
        closeCopyText()
        showNotice(DIALOGS_LOAD_FAILED, 'bad')
      },
    )
    return () => {
      live = false
    }
  }, [needDialogs, Dialogs])

  return (
    <>
      <div className={styles.stack} data-testid="app-notices">
        {state.notices.map(item => (
          <NoticeToast key={item.id} item={item} />
        ))}
      </div>
      {Dialogs && <Dialogs confirm={state.confirm} copy={state.copy} />}
    </>
  )
}
