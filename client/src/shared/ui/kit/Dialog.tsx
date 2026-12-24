import { useId, useRef, type ReactNode } from 'react'
import { cx } from '../cx'
import { useModalFocus } from './useModalFocus'
import { IconButton } from './IconButton'
import base from './base.module.css'
import styles from './Dialog.module.css'

export interface DialogProps {
  /** 머리글 제목 — 대화상자 이름이 된다(aria-labelledby) */
  title: ReactNode
  onClose: () => void
  children: ReactNode
  /** 제목 아래 설명 한 줄(aria-describedby) */
  description?: ReactNode
  /** 아래에 붙는 버튼 줄(취소·저장 등). 내용이 길어도 늘 보인다 */
  footer?: ReactNode
  /** 폭: sm 360 · md 480 · lg 560 px(화면이 좁으면 화면 폭) */
  size?: 'sm' | 'md' | 'lg'
  /** 본문 배치만(간격·그리드) */
  className?: string
}

const SIZE = { sm: styles.sm, md: styles.md, lg: styles.lg } satisfies Record<NonNullable<DialogProps['size']>, string>

/**
 * 모달 대화상자. 화면을 가리고 가운데에 뜬다 — 머리글(제목·닫기), 스크롤되는 본문, 버튼 줄.
 * 열면 포커스가 안으로 들어가고 Tab은 안에서 돌며, Esc·닫기·바깥 누르기로 닫히고, 닫으면 열기 전 자리로 포커스가 돌아간다(useModalFocus).
 * 좁은 화면(폭 768px 이하, 가로로 든 휴대폰은 높이 540px 이하)에서는 닫기 버튼이 44px이다 — 안쪽 버튼·입력칸에는 쓰는 쪽이 touch를 준다.
 */
export function Dialog({ title, onClose, children, description, footer, size = 'md', className }: DialogProps) {
  const titleId = useId()
  const descriptionId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  useModalFocus(panelRef, onClose)

  return (
    <div className={cx(base.text, styles.overlay)}>
      <div className={styles.backdrop} onClick={onClose} />
      <div
        ref={panelRef}
        className={cx(styles.panel, SIZE[size])}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description != null ? descriptionId : undefined}
        tabIndex={-1}
      >
        <header className={styles.header}>
          <div className={styles.heading}>
            <h2 id={titleId} className={styles.title}>
              {title}
            </h2>
            {description != null && (
              <p id={descriptionId} className={styles.description}>
                {description}
              </p>
            )}
          </div>
          <IconButton touch icon="close" aria-label="닫기" onClick={onClose} />
        </header>
        <div className={cx(styles.body, className)}>{children}</div>
        {footer != null && <footer className={styles.footer}>{footer}</footer>}
      </div>
    </div>
  )
}
