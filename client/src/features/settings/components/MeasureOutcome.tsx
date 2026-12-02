import { useState, type ReactNode } from 'react'
import type { MeasureVerdict } from '../../../native/engineApi'
import { copyText, downloadText, VERDICT_LABEL, type MeasureRow } from '../../../native/measureFormat'
import { cx } from '../../../shared/ui/cx'
import { StatusDot, UiButton } from '../../../shared/ui/kit'
import { Hint } from './Hint'
import styles from './MeasureOutcome.module.css'

/** 끝난 측정 하나: 판정과 표, 복사·저장용 글 */
export interface MeasureResultView {
  verdict: MeasureVerdict
  message: string
  rows: MeasureRow[]
  text: string
  fileName: string
}

export interface MeasureOutcomeProps {
  /** 측정을 시작·취소하는 조작 줄 */
  children: ReactNode
  /** 측정하는 동안 보일 글(없으면 측정 중이 아니다) */
  progress: string | null
  error: string | null
  result: MeasureResultView | null
  /** 판정 아래에 붙는 덧글(메트로놈 보정 등) */
  note?: ReactNode
}

const VERDICT_STATUS = { ok: 'ok', unstable: 'warn', noSignal: 'bad', clipped: 'bad' } satisfies Record<MeasureVerdict, 'ok' | 'warn' | 'bad'>

/** 결과 복사·텍스트 저장. 새 측정마다 새로 그려(key) "복사됨"이 앞 결과에서 넘어오지 않는다 */
function ResultActions({ text, fileName }: Pick<MeasureResultView, 'text' | 'fileName'>) {
  const [copied, setCopied] = useState(false)
  return (
    <div className={styles.actions}>
      <UiButton size="sm" onClick={() => void copyText(text).then(setCopied)}>
        {copied ? '복사됨' : '결과 복사'}
      </UiButton>
      <UiButton size="sm" onClick={() => downloadText(fileName, text)}>
        텍스트로 저장
      </UiButton>
    </div>
  )
}

/**
 * 측정의 진행·실패·결과 — 루프백 지연 측정(오디오 설정)과 에코 측정(합주실)이 같이 쓴다.
 * 진행 글과 판정은 늘 있는 status 영역 안에 그려 바뀔 때 읽히고, 실패는 alert로 바로 읽힌다.
 * 비어 있는 status 영역이 자리를 차지하지 않게, 조작 줄 아래의 간격은 안에 든 것들이 저마다 갖는다.
 */
export function MeasureOutcome({ children, progress, error, result, note }: MeasureOutcomeProps) {
  return (
    <div className={styles.outcome}>
      {children}
      <div role="status">
        {progress && (
          <div className={styles.below}>
            <Hint>{progress}</Hint>
          </div>
        )}
        {result && (
          <div className={styles.below}>
            <p className={styles.verdict} data-testid="measure-verdict" data-verdict={result.verdict}>
              <StatusDot status={VERDICT_STATUS[result.verdict]}>
                <b>{VERDICT_LABEL[result.verdict]}</b>
              </StatusDot>
              <span>{result.message}</span>
            </p>
          </div>
        )}
      </div>
      {error && (
        <div className={styles.below}>
          <Hint tone="bad" role="alert">
            {error}
          </Hint>
        </div>
      )}
      {result && (
        <div className={cx(styles.below, styles.result)}>
          {note}
          <table className={styles.table}>
            <tbody>
              {result.rows.map((row) => (
                <tr key={row.label}>
                  <th scope="row" className={styles.name}>
                    {row.label}
                  </th>
                  <td className={styles.value}>
                    {row.value}
                    {row.hint && <small className={styles.rowHint}>{row.hint}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <ResultActions key={result.text} text={result.text} fileName={result.fileName} />
        </div>
      )}
    </div>
  )
}
