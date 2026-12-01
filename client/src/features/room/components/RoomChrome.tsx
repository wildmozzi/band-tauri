// 합주실에 들어가기 전의 안내 화면: 비밀번호 입력, 정원 초과, 방 종료.
import type { JoinError } from '../state/roomHooks'
import { describeJoinError } from '../../rooms'
import { Button } from '../../../shared/ui/Button'
import './RoomChrome.css'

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
  onSubmit: (e: React.FormEvent) => void
  onRetry: () => void
  onLeave: () => void
}) {
  const locked = joinError.code === 'password-rate-limited'
  if (joinError.code === 'room-not-found') {
    return (
      <div className="room-password-gate">
        <div className="room-password-card">
          <h2>{title}</h2>
          <p className="room-password-message error" role="alert">{describeJoinError(joinError)}</p>
          <div className="room-password-actions">
            <button type="button" className="btn-primary" onClick={onLeave}>목록으로</button>
          </div>
        </div>
      </div>
    )
  }
  // 정원 초과·방 조회 실패(일시 — 자동 재시도를 다 쓴 경우): 안내 + 목록·다시 시도
  if (joinError.code === 'room-full' || joinError.code === 'room-unavailable') {
    return (
      <div className="room-password-gate">
        <div className="room-password-card">
          <h2>{title}</h2>
          <p className="room-password-message error" role="alert">{describeJoinError(joinError)}</p>
          <div className="room-password-actions">
            <button type="button" className="btn-secondary" onClick={onLeave}>목록으로</button>
            <button type="button" className="btn-primary" onClick={onRetry}>다시 시도</button>
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="room-password-gate">
      <form className="room-password-card" onSubmit={onSubmit}>
        <h2>🔒 {title}</h2>
        <p className={`room-password-message ${joinError.code === 'password-required' ? '' : 'error'}`}>
          {describeJoinError(joinError)}
        </p>
        <input
          type="password"
          autoFocus
          autoComplete="off"
          placeholder="합주실 비밀번호"
          value={passwordInput}
          onChange={(e) => onPasswordInput(e.target.value)}
          maxLength={64}
          disabled={locked}
        />
        <div className="room-password-actions">
          <Button variant="secondary" onClick={onLeave}>목록으로</Button>
          <Button type="submit" disabled={locked || !passwordInput}>입장</Button>
        </div>
      </form>
    </div>
  )
}
