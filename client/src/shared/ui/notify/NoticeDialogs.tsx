import { useEffect, useRef } from 'react'
import { Dialog, TextInput, UiButton } from '../kit'
import { answerConfirm, closeCopyText, type ConfirmRequest, type CopyRequest } from './noticeStore'
import styles from './NoticeDialogs.module.css'

export interface NoticeDialogsProps {
  confirm: ConfirmRequest | null
  copy: CopyRequest | null
}

/**
 * 확인 창(askConfirm). 처음 포커스는 "취소" — Enter를 잘못 눌러도 되돌릴 수 없는 일이 일어나지 않는다.
 * autoFocus가 아니라 effect로 옮긴다: Dialog(useModalFocus)가 닫을 때 돌아갈 자리를 먼저 기억한 뒤여야 연 자리로 돌아간다.
 */
function ConfirmDialog({ request }: { request: ConfirmRequest }) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => cancelRef.current?.focus({ preventScroll: true }), [])
  const cancel = () => answerConfirm(false)
  return (
    <Dialog
      size="sm"
      title={request.title}
      onClose={cancel}
      footer={
        <>
          <UiButton ref={cancelRef} touch variant="ghost" onClick={cancel}>
            {request.cancelLabel ?? '취소'}
          </UiButton>
          <UiButton touch variant={request.danger ? 'danger' : 'primary'} onClick={() => answerConfirm(true)}>
            {request.confirmLabel}
          </UiButton>
        </>
      }
    >
      {request.message && <p className={styles.message}>{request.message}</p>}
    </Dialog>
  )
}

/** 클립보드를 못 쓸 때: 글을 고른 채 보여 주어 직접 복사하게 한다 */
function CopyDialog({ request }: { request: CopyRequest }) {
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [request.id])
  return (
    <Dialog
      size="md"
      title={`${request.label} 복사`}
      description="자동으로 복사하지 못했습니다. 아래 글을 직접 복사하세요."
      onClose={closeCopyText}
      footer={
        <UiButton touch variant="primary" onClick={closeCopyText}>
          닫기
        </UiButton>
      }
    >
      <TextInput touch ref={inputRef} readOnly value={request.text} aria-label={request.label} className={styles.copyInput} onFocus={e => e.currentTarget.select()} />
    </Dialog>
  )
}

/** NoticeHost가 처음 필요할 때 받는 창들(지연 묶음) */
export function NoticeDialogs({ confirm, copy }: NoticeDialogsProps) {
  return (
    <>
      {copy && <CopyDialog key={copy.id} request={copy} />}
      {confirm && <ConfirmDialog key={confirm.id} request={confirm} />}
    </>
  )
}
