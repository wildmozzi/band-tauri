import { useEffect, type ReactNode } from 'react'
import { loadUiFonts, uiText } from '../../shared/ui/kit/core'
import { cx } from '../../shared/ui/cx'
import { SERVICE_NAME } from '../../shared/lib/brand'
import styles from './AppFrame.module.css'

export interface AppFrameProps {
  /** 맨 위 머리글 자리(Navigation). 숨길 때도 넘긴다 — 숨긴 머리글이 여는 창이 남는다 */
  header: ReactNode
  /** 바닥글을 그린다. 창 전체를 쓰는 화면에서는 끈다 */
  footer?: boolean
  /** 다른 틀의 본문 안에 다시 그릴 때(미리보기): 본문을 main이 아닌 div로 그린다 — 문서에 main은 하나다 */
  nested?: boolean
  children: ReactNode
}

/** 앱 틀: 머리글 · 본문(화면) · 바닥글을 화면 높이에 맞춰 세로로 놓는다 */
export function AppFrame({ header, footer = true, nested = false, children }: AppFrameProps) {
  // 머리글·바닥글이 새 부품 글꼴을 쓴다(kit/core는 스스로 받지 않는다)
  useEffect(() => void loadUiFonts(), [])
  const Content = nested ? 'div' : 'main'
  return (
    <div className={styles.frame}>
      {header}
      <Content className={styles.content}>{children}</Content>
      {footer && (
        <footer className={cx(uiText, styles.footer)} data-testid="app-footer">
          <p className={styles.footerText}>{SERVICE_NAME} · 연주는 데스크톱 앱에서, 관람은 웹에서.</p>
        </footer>
      )}
    </div>
  )
}
