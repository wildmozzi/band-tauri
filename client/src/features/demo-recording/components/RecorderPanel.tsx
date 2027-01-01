import { useId, type CSSProperties } from 'react'
import { Icon, Meter, Notice, Panel, UiButton, uiButtonClass, type IconName } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import { levelFill, levelText, STATUS_COPY, type RecordingState } from '../recordingLogic'
import type { RecordingStudio } from '../useRecordingStudio'
import styles from './RecorderPanel.module.css'

const STATUS_ICON = { idle: 'mic', recording: 'record', preview: 'play' } satisfies Record<RecordingState, IconName>

/** 녹음 면: 지금 상태, 녹음 시작·정지·다시 녹음, 오류, 입력 레벨, 파형(장식), 마지막 녹음의 미리듣기와 저장 */
export function RecorderPanel({ studio, className }: { studio: RecordingStudio; className?: string }) {
  const { recordingState, recordingUrl } = studio
  const status = STATUS_COPY[recordingState]
  const recording = recordingState === 'recording'
  const previewId = useId()
  return (
    <Panel as="section" className={cx(styles.panel, className)} aria-label="녹음">
      <div className={styles.status} role="status">
        <h2 className={cx(styles.statusTitle, recording && styles.live)}>
          <Icon name={STATUS_ICON[recordingState]} className={cx(recording && styles.blink)} />
          {status.title}
        </h2>
        <p className={styles.statusText}>{status.description}</p>
      </div>

      <div className={styles.actions}>
        <UiButton touch className={styles.action} variant="primary" icon={<Icon name="mic" />} onClick={studio.startRecording} disabled={recording}>
          녹음 시작
        </UiButton>
        <UiButton touch className={styles.action} icon={<Icon name="stop" />} onClick={studio.stopRecording} disabled={!recording}>
          정지
        </UiButton>
        <UiButton touch className={styles.action} variant="ghost" icon={<Icon name="refresh" />} onClick={studio.resetRecording} disabled={!recordingUrl}>
          다시 녹음
        </UiButton>
      </div>

      {studio.recordingError && (
        <Notice tone="bad" role="alert">
          {studio.recordingError}
        </Notice>
      )}

      <div className={styles.level}>
        <span className={styles.levelLabel} aria-hidden="true">
          입력 레벨
        </span>
        {/* 녹음 중에만 실제 마이크에서 잰다(Web Audio) — 그 밖에는 바닥과 줄표 */}
        <Meter className={styles.meter} value={levelFill(studio.inputLevel)} label="입력 레벨" valueText={levelText(studio.inputLevel)} />
        <span className={styles.levelValue}>{levelText(studio.inputLevel)}</span>
      </div>

      <div className={styles.waveform} data-part="waveform" aria-hidden="true">
        {studio.waveform.map((height, index) => (
          <span key={index} className={styles.bar} style={{ '--ui-wave-height': height } as CSSProperties} />
        ))}
      </div>

      {recordingUrl && (
        <section className={styles.preview} aria-labelledby={previewId}>
          <h3 id={previewId} className={styles.previewTitle}>
            녹음 미리듣기
          </h3>
          <audio className={styles.audio} controls src={recordingUrl} aria-label="녹음 미리듣기" />
          <div className={styles.previewActions}>
            <a download="indigomuse-sketch.webm" href={recordingUrl} className={uiButtonClass({ touch: true })}>
              <Icon name="download" />
              로컬 저장
            </a>
            <UiButton touch variant="ghost" onClick={studio.saveToCloud}>
              클라우드 저장
            </UiButton>
          </div>
        </section>
      )}
    </Panel>
  )
}
