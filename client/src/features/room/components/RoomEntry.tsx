// 합주실에 들어가기 전의 안내 화면: 불러오는 중·연결 중·실패, 비밀번호 입력, 정원 초과, 방 종료.
import { useId, type FormEvent, type ReactNode } from 'react'
import { Notice, Panel, TextInput, UiButton, uiText } from '../../../shared/ui/kit/core'
import { cx } from '../../../shared/ui/cx'
import type { JoinError } from '../state/roomHooks'
import { describeJoinError } from '../../rooms'
import styles from './RoomEntry.module.css'

/**
 * 화면 가운데에 놓는 안내 한 덩이(불러오는 중, 연결 중, 실패와 그 버튼).
 * busy면 돌아가는 표시를 앞에 둔다. alert면 바로 읽어 준다(실패).
 */
export function EntryState({ busy, alert, actions, children }: { busy?: boolean; alert?: boolean; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className={cx(uiText, styles.state)} role={alert ? 'alert' : 'status'}>
      {busy && <span className={styles.spinner} aria-hidden="true" />}
      <p className={styles.message}>{children}</p>
      {actions && <div className={styles.actions}>{actions}</div>}
    </div>
  )
}

/** 비밀번호 방 입장 (방장은 서버가 묻지 않는다). 정원 초과(room-full)는 안내와 다시 시도·목록 버튼만, 방 종료(room-not-found)는 목록 버튼만 */
export function RoomPasswordGate({
  title,
  joinError,
  passwordInput,
  onPasswordInput,
  onSubmit,
  onRetry,
  onLeave,
}: {
  title: string
  joinError: JoinError
  passwordInput: string
  onPasswordInput: (v: string) => void
  onSubmit: (e: FormEvent) => void
  onRetry: () => void
  onLeave: () => void
}) {
  const reasonId = useId()
  const toList = (
    <UiButton touch onClick={onLeave}>
      목록으로
    </UiButton>
  )
  // 방 종료: 목록으로만. 정원 초과·방 조회 실패(일시 — 자동 재시도를 다 쓴 경우): 목록·다시 시도
  const closed = joinError.code === 'room-not-found'
  if (closed || joinError.code === 'room-full' || joinError.code === 'room-unavailable') {
    return (
      <EntryCard title={title}>
        <Notice tone="bad" role="alert" className={styles.notice}>
          {describeJoinError(joinError)}
        </Notice>
        <div className={styles.actions}>
          {toList}
          {!closed && (
            <UiButton touch variant="primary" onClick={onRetry}>
              다시 시도
            </UiButton>
          )}
        </div>
      </EntryCard>
    )
  }

  const locked = joinError.code === 'password-rate-limited'
  // 처음 묻는 것은 안내, 틀렸거나 잠긴 것은 실패
  const asking = joinError.code === 'password-required'
  return (
    <EntryCard title={title} note="비밀번호가 있는 합주실입니다">
      <form className={styles.form} onSubmit={onSubmit}>
        <Notice tone={asking ? 'info' : 'bad'} role={asking ? undefined : 'alert'} id={reasonId} className={styles.notice}>
          {describeJoinError(joinError)}
        </Notice>
        <TextInput
          touch
          type="password"
          aria-label="합주실 비밀번호"
          aria-describedby={reasonId}
          invalid={joinError.code === 'password-invalid'}
          autoFocus
          autoComplete="off"
          placeholder="합주실 비밀번호"
          value={passwordInput}
          onChange={(e) => onPasswordInput(e.target.value)}
          maxLength={64}
          disabled={locked}
        />
        <div className={styles.actions}>
          {toList}
          <UiButton touch type="submit" variant="primary" disabled={locked || !passwordInput}>
            입장
          </UiButton>
        </div>
      </form>
    </EntryCard>
  )
}

function EntryCard({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <div className={cx(uiText, styles.state)}>
      <Panel as="section" className={styles.card} aria-label="합주실 입장">
        <h2 className={styles.title}>{title}</h2>
        {note && <p className={styles.note}>{note}</p>}
        {children}
      </Panel>
    </div>
  )
}
