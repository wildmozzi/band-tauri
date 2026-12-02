import { useId } from 'react'
import { Icon, Panel, Tag, uiText } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import type { RecordingStudio } from '../useRecordingStudio'
import { RecorderPanel } from './RecorderPanel'
import { TakeBoard } from './TakeBoard'
import styles from './RecordingView.module.css'

const RECORDING_TIPS = ['마이크 입력을 -12 dBFS 안쪽으로 유지', '녹음 전 메트로놈 · 토크백 체크', '테이크 메모를 남겨 협업자에게 공유']

/**
 * 녹음 데모 화면의 모양: 제목과 상태 표시, 녹음 면(버튼·레벨·파형·미리듣기), 녹음 팁, 옆 칸의 테이크 보관함.
 * 좁으면 한 칸으로 녹음 면 → 테이크 보관함 → 녹음 팁 순서다(녹음한 것을 바로 아래에서 본다).
 * 그리기만 한다 — 녹음·테이크는 useRecordingStudio가 준다.
 */
export function RecordingView({ studio }: { studio: RecordingStudio }) {
  const recording = studio.recordingState === 'recording'
  const tipsId = useId()
  return (
    <div className={cx(uiText, styles.page)}>
      <header className={styles.head}>
        <div className={styles.heading}>
          <h1 className={styles.title}>개인 레코딩 스튜디오</h1>
          <p className={styles.sub}>브라우저에서 곧바로 스케치 녹음</p>
        </div>
        <Tag tone={recording ? 'accent' : 'neutral'}>{recording ? 'REC · 실시간 입력 중' : '대기'}</Tag>
      </header>

      <div className={styles.layout}>
        <RecorderPanel className={styles.recorder} studio={studio} />
        <TakeBoard className={styles.side} takes={studio.takes} onShare={studio.shareTake} />
        <Panel as="section" className={styles.tipsPanel} aria-labelledby={tipsId}>
          <h2 id={tipsId} className={styles.sectionTitle}>
            녹음 팁
          </h2>
          <ul className={styles.tips}>
            {RECORDING_TIPS.map((tip) => (
              <li key={tip} className={styles.tip}>
                <Icon name="info" className={styles.tipIcon} />
                {tip}
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  )
}
