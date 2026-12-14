import { useState } from 'react'
import { Dialog, Notice, Panel, UiButton } from '../../../shared/ui/kit'
import styles from './SecuritySection.module.css'

export type SignOutOthersResult = 'done' | 'failed'

export interface SecuritySectionProps {
  /** 다른 기기에서 모두 로그아웃(이 기기는 유지). 실패하면 reject */
  onSignOutOthers: () => Promise<void>
  /** 미리보기용: 처음부터 이 결과를 보인다 */
  initialResult?: SignOutOthersResult | null
}

/** Supabase는 다른 기기의 갱신 토큰만 폐기하고 이미 발급된 접근 토큰은 만료(최대 약 1시간)까지 쓸 수 있다 */
const LINGER_NOTE = '다른 기기는 지금 쓰고 있는 로그인이 끝날 때까지 최대 1시간쯤 로그인된 채로 남을 수 있습니다.'

const ignore = () => {}

/**
 * '내 정보' 탭의 보안 구역 (P2-34 ④): 다른 기기에서 모두 로그아웃. 보통 로그아웃(머리글·메뉴)은 이 기기만 로그아웃한다.
 * 누르면 확인 창을 띄우고, 보내는 동안은 창이 닫히지 않는다. 결과는 구역 안의 안내 줄로 알린다
 */
export function SecuritySection({ onSignOutOthers, initialResult = null }: SecuritySectionProps) {
  const [confirming, setConfirming] = useState(false)
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState<SignOutOthersResult | null>(initialResult)

  const confirm = async () => {
    setSending(true)
    try {
      await onSignOutOthers()
      setResult('done')
    } catch (err) {
      console.warn('[auth] 다른 기기 로그아웃 실패:', err)
      setResult('failed')
    } finally {
      setSending(false)
      setConfirming(false)
    }
  }

  return (
    <Panel as="section" className={styles.section} aria-labelledby="profile-security">
      <h2 id="profile-security" className={styles.title}>
        보안
      </h2>
      <div className={styles.row}>
        <div className={styles.text}>
          <p className={styles.label}>다른 기기에서 모두 로그아웃</p>
          <p className={styles.hint}>이 기기는 로그인 상태를 유지합니다. {LINGER_NOTE}</p>
        </div>
        <UiButton
          touch
          onClick={() => {
            setResult(null)
            setConfirming(true)
          }}
        >
          다른 기기에서 로그아웃
        </UiButton>
      </div>
      {result === 'done' && (
        <Notice role="status" className={styles.notice}>
          다른 기기에서 모두 로그아웃했습니다. 다른 기기는 최대 1시간 안에 로그아웃됩니다.
        </Notice>
      )}
      {result === 'failed' && (
        <Notice tone="bad" role="alert" className={styles.notice}>
          다른 기기에서 로그아웃하지 못했습니다. 잠시 후 다시 시도해 주세요.
        </Notice>
      )}
      {confirming && (
        <Dialog
          size="sm"
          title="다른 기기에서 모두 로그아웃할까요?"
          onClose={sending ? ignore : () => setConfirming(false)}
          footer={
            <>
              <UiButton touch variant="ghost" disabled={sending} onClick={() => setConfirming(false)}>
                취소
              </UiButton>
              <UiButton touch variant="primary" disabled={sending} onClick={() => void confirm()}>
                {sending ? '로그아웃하는 중...' : '모두 로그아웃'}
              </UiButton>
            </>
          }
        >
          <p className={styles.dialogText}>이 기기를 뺀 모든 기기에서 로그아웃합니다. {LINGER_NOTE}</p>
        </Dialog>
      )}
    </Panel>
  )
}
