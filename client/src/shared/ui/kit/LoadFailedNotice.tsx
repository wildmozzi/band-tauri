import type { ReactNode } from 'react'
import { Notice } from './Notice'
import { UiButton } from './UiButton'

export interface LoadFailedNoticeProps {
  /** 무엇을 받지 못했는지 */
  children: ReactNode
  onRetry: () => void
  /** 다시 시도로 안 될 때의 새로고침 — 주면 버튼이 생긴다 */
  onReload?: () => void
  /** 닫을 수 있는 것(대화상자)이면 닫기 버튼을 둔다 */
  onClose?: () => void
  /** 놓는 자리 */
  className?: string
}

/** 지연 조각을 받지 못했을 때의 안내와 다시 시도·새로고침(shared/lib/preloadable의 renderError 자리) */
export function LoadFailedNotice({ children, onRetry, onReload, onClose, className }: LoadFailedNoticeProps) {
  return (
    <Notice
      tone="bad"
      role="alert"
      className={className}
      actions={
        <>
          <UiButton touch size="sm" variant="primary" onClick={onRetry}>
            다시 시도
          </UiButton>
          {onReload && (
            <UiButton touch size="sm" onClick={onReload}>
              새로고침
            </UiButton>
          )}
          {onClose && (
            <UiButton touch size="sm" onClick={onClose}>
              닫기
            </UiButton>
          )}
        </>
      }
    >
      {children}
    </Notice>
  )
}
