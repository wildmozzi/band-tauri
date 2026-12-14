import { useState } from 'react'
import { Dialog, UiButton } from '../../../../shared/ui/kit'
import { useRoomRecordings } from '../../state/roomHooks'
import { RecordingsModal } from '../RecordingsModal'
import styles from './SignOutConfirm.module.css'

export interface SignOutConfirmProps {
  /** 그래도 로그아웃 */
  onConfirm: () => void
  /** 로그아웃하지 않는다 */
  onCancel: () => void
}

/**
 * 로그아웃 전 확인 (P2-34 ③): 이 페이지 메모리에만 있는 녹음(관람 방송 녹음 등)은 로그아웃으로 방을 나가면 사라진다.
 * 아직 내려받지 않은 녹음이 있을 때만 머리글의 로그아웃이 이 창을 연다. "녹음 목록 보기"는 같은 자리에서 목록을 열고,
 * 목록을 닫으면 남은 수를 다시 세어 이 창으로 돌아온다. 강제 로그아웃(만료·다른 탭)은 물을 수 없다 — 세션 종료 안내(⑤)가 알린다
 */
export function SignOutConfirm({ onConfirm, onCancel }: SignOutConfirmProps) {
  const { recordings, deleteRecording, markRecordingDownloaded } = useRoomRecordings()
  const [showList, setShowList] = useState(false)
  const left = recordings.filter((r) => !r.downloaded).length

  if (showList) {
    return (
      <RecordingsModal
        recordings={recordings}
        onDelete={deleteRecording}
        onDownloaded={markRecordingDownloaded}
        onClose={() => setShowList(false)}
      />
    )
  }

  return (
    <Dialog
      size="sm"
      title="로그아웃할까요?"
      onClose={onCancel}
      footer={
        <>
          <UiButton touch variant="ghost" onClick={onCancel}>
            취소
          </UiButton>
          <UiButton touch variant={left > 0 ? 'danger' : 'primary'} onClick={onConfirm}>
            로그아웃
          </UiButton>
        </>
      }
    >
      <p className={styles.text}>
        {left > 0
          ? `내려받지 않은 녹음 ${left}개가 있습니다. 로그아웃하면 합주실에서 나가고 이 녹음은 사라집니다.`
          : '녹음을 모두 내려받았습니다. 로그아웃하면 합주실에서 나갑니다.'}
      </p>
      {recordings.length > 0 && (
        <UiButton touch size="sm" className={styles.list} onClick={() => setShowList(true)}>
          녹음 목록 보기
        </UiButton>
      )}
    </Dialog>
  )
}
