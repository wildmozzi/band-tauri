import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Icon, Panel, UiButton, uiButtonClass, uiText } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import styles from './ResultLayout.module.css'

/** ok = 완료, bad = 실패, wait = 기다리는 중(돌아가는 표시), info = 안내 */
export type ResultTone = 'ok' | 'bad' | 'wait' | 'info'

const MARK = { ok: styles.ok, bad: styles.bad, wait: undefined, info: undefined } satisfies Record<ResultTone, string | undefined>

export interface ResultLayoutProps {
  tone: ResultTone
  title: string
  /** 기다리는 화면은 status(바뀌면 읽어 준다) */
  role?: 'status'
  /** 제목 아래 글·내역·기능 목록 */
  children?: ReactNode
  /** 아래 버튼 줄(ResultLink·ResultButton) */
  actions?: ReactNode
  /** 버튼 줄 아래(문의 안내) */
  footer?: ReactNode
}

/**
 * 결제 결과 화면(완료·실패·확인 중·안내)의 공통 틀: 가운데 카드 하나에 표시 · 제목(h1) · 내용 · 버튼 줄 · 문의.
 * 색만으로 뜻을 전하지 않는다 — 표시 아이콘 모양(체크·경고·안내·돌아가는 표시)과 제목이 같이 바뀐다
 */
export function ResultLayout({ tone, title, role, children, actions, footer }: ResultLayoutProps) {
  return (
    <div className={cx(uiText, styles.page)}>
      <Panel className={styles.card} role={role} aria-live={role ? 'polite' : undefined}>
        <span className={cx(styles.mark, MARK[tone])} data-part="result-mark" aria-hidden="true">
          {tone === 'wait' ? <span className={styles.spinner} /> : <Icon name={tone === 'ok' ? 'check' : tone === 'bad' ? 'warning' : 'info'} size={20} />}
        </span>
        <h1 className={styles.title}>{title}</h1>
        {children != null && <div className={styles.body}>{children}</div>}
        {actions != null && <div className={styles.actions}>{actions}</div>}
        {footer}
      </Panel>
    </div>
  )
}

/** 결과 카드의 글 한 단락 */
export function ResultText({ children, tone }: { children: ReactNode; tone?: 'sub' }) {
  return <p className={cx(styles.text, tone === 'sub' && styles.sub)}>{children}</p>
}

/** 결과 글 안에서 강조하는 말(요금제 이름 등) */
export function ResultEmphasis({ children }: { children: ReactNode }) {
  return <strong className={styles.emphasis}>{children}</strong>
}

/** 결과 카드에서 다른 화면으로 가는 버튼 모양 링크 — 첫 것(primary)이 다음 할 일 */
export function ResultLink({ to, state, primary, children }: { to: string; state?: unknown; primary?: boolean; children: ReactNode }) {
  return (
    <Link to={to} state={state} className={uiButtonClass({ variant: primary ? 'primary' : 'secondary', touch: true }, styles.action)}>
      {children}
    </Link>
  )
}

/** 결과 카드의 이름·값 줄(구독 내역 등) */
export function ResultRows({ label, rows }: { label: string; rows: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl className={styles.rows} aria-label={label}>
      {rows.map((row) => (
        <div key={row.label} className={styles.row}>
          <dt className={styles.rowLabel}>{row.label}</dt>
          <dd className={styles.rowValue}>{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** 결과 카드 안의 소제목 + 목록(해결 방법 등) */
export function ResultList({ title, items }: { title: string; items: readonly string[] }) {
  return (
    <div className={styles.listGroup}>
      <h2 className={styles.listTitle}>{title}</h2>
      <ul className={styles.list}>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  )
}

/** 결과 카드의 버튼(이 화면에서 할 일 — 다시 확인하기) */
export function ResultButton({ onClick, primary, children }: { onClick: () => void; primary?: boolean; children: ReactNode }) {
  return (
    <UiButton touch variant={primary ? 'primary' : 'secondary'} className={styles.action} onClick={onClick}>
      {children}
    </UiButton>
  )
}
