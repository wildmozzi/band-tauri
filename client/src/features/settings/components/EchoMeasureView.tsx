import { echoRows } from '../../../native/measureFormat'
import { Dialog, UiButton } from '../../../shared/ui/kit'
import type { EchoMeasure } from '../hooks/useEchoMeasure'
import { Hint } from './Hint'
import { MeasureOutcome } from './MeasureOutcome'
import styles from './EchoMeasureView.module.css'

export interface EchoMeasureViewProps {
  peerName: string
  /** 상대와 연결돼 있는지(아니면 시작할 수 없다) */
  connected: boolean
  /** 상대가 허용해 되돌리는 중인지(측정 중 글이 바뀐다) */
  peerEchoing: boolean
  measure: EchoMeasure
  onClose: () => void
}

/** 에코 측정 대화상자의 모양: 설명, 시작·취소, 진행·결과 */
export function EchoMeasureView({ peerName, connected, peerEchoing, measure, onClose }: EchoMeasureViewProps) {
  const { result } = measure
  const progress = measure.busy ? (peerEchoing ? '측정 중…' : '상대 확인 대기 중…') : null
  return (
    <Dialog title={<>에코 측정 — {peerName}</>} onClose={onClose} className={styles.body} footer={<UiButton onClick={onClose}>닫기</UiButton>}>
      <Hint>
        {peerName}님의 앱이 내 소리를 그대로 되돌려 보내고, 나는 클릭 8개를 보내 돌아온 시각으로 <b>네트워크 포함 왕복</b>을 잽니다. 상대 화면에 허용 버튼이 뜨며,
        상대가 허용해야 시작됩니다(최대 30초 대기). 측정 동안 {peerName}님에게는 내 소리 대신 클릭이 가고, 나는 되돌아온 클릭을 듣습니다. 다른 연주자에게는 평소대로
        내 소리가 갑니다.
      </Hint>
      <MeasureOutcome
        progress={progress}
        error={measure.error}
        result={result && { verdict: result.report.verdict, message: result.report.message, rows: echoRows(result.report), text: result.text, fileName: result.fileName }}
      >
        <div className={styles.controls}>
          <UiButton variant="primary" disabled={measure.busy || !connected} onClick={measure.run}>
            측정 시작
          </UiButton>
          {measure.busy && <UiButton onClick={measure.cancel}>취소</UiButton>}
        </div>
      </MeasureOutcome>
    </Dialog>
  )
}
