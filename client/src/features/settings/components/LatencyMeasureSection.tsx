import { LATENCY_MEASURE_SECTION_ID } from '../../../native/audioSettingsEvents'
import { loopbackRows } from '../../../native/measureFormat'
import { Select, UiButton, type SelectOption } from '../../../shared/ui/kit'
import type { AudioSettingsContextType } from '../AudioSettingsContext'
import { LOOPBACK_RUN_OPTIONS, type LoopbackMeasure, type LoopbackResult } from '../hooks/useLoopbackMeasure'
import { Hint } from './Hint'
import { MeasureOutcome } from './MeasureOutcome'
import { SettingsSection } from './SettingsSection'
import styles from './LatencyMeasureSection.module.css'

type Props = Pick<AudioSettingsContextType, 'config' | 'engineInUse' | 'issues'> & { measure: LoopbackMeasure }

const RUN_SELECT: SelectOption<string>[] = LOOPBACK_RUN_OPTIONS.map((n) => ({ value: String(n), label: `${n}회` }))

/** 연결 그림: 인터페이스의 출력을 케이블로 입력에 잇는다 */
function ConnectionDiagram() {
  return (
    <svg className={styles.diagram} viewBox="0 0 320 90" role="img" aria-label="인터페이스 출력에서 입력으로 케이블 연결">
      <rect x="8" y="20" width="304" height="50" rx="6" className={styles.device} />
      <text x="160" y="49" textAnchor="middle" className={styles.caption}>
        오디오 인터페이스
      </text>
      <circle cx="70" cy="45" r="11" className={styles.jack} />
      <text x="70" y="84" textAnchor="middle" className={styles.caption}>
        라인/악기 입력 (Solo: 입력 2)
      </text>
      <circle cx="250" cy="45" r="11" className={styles.jack} />
      <text x="250" y="84" textAnchor="middle" className={styles.caption}>
        출력 L (Line Out)
      </text>
      <path d="M250 34 C250 -6 70 -6 70 34" className={styles.cable} />
    </svg>
  )
}

/** 이 결과가 메트로놈 클릭 보정에 쓰였는지와 해제 */
function MetronomeNote({ result, onClear }: { result: LoopbackResult; onClear: () => void }) {
  return (
    <p className={styles.metronome} data-testid="measure-metronome">
      {result.cleared ? (
        '메트로놈 출력 지연 보정을 해제했습니다.'
      ) : result.usedOffset !== null ? (
        <>
          <span>
            메트로놈 클릭 보정에 적용됨(보정값 {result.usedOffset.toFixed(1)}ms
            {result.stored ? ' · 이 장치 구성에 저장, 앱을 다시 켜도 적용' : ''}).
          </span>
          <UiButton size="xs" onClick={onClear}>
            보정 해제
          </UiButton>
        </>
      ) : (
        '이 결과는 메트로놈 클릭 보정에 쓰지 않습니다(정상 판정·−50~200ms일 때만). 이전 보정값이 있으면 그대로 씁니다.'
      )}
    </p>
  )
}

/**
 * 지연 측정 절(P1-1): 하드웨어 루프백 왕복 지연을 재고 드라이버 보고·예상 지연과 견준다. 측정 흐름은 useLoopbackMeasure.
 * 합주실 메트로놈의 "지연 측정 열기"가 이 절(id)로 스크롤한다.
 */
export function LatencyMeasureSection({ config, engineInUse, issues, measure }: Props) {
  const { result } = measure
  return (
    <SettingsSection title="지연 측정 (하드웨어 루프백)" id={LATENCY_MEASURE_SECTION_ID}>
      <ConnectionDiagram />
      <ol className={styles.steps}>
        <li>
          인터페이스 <b>출력(Line Out L 또는 헤드폰)</b>을 케이블로 <b>라인/악기 입력</b>에 연결하세요(위 그림). Scarlett Solo는 앞면 <b>입력 2</b>(6.35mm, INST
          끔)입니다. 케이블이 없으면 스피커 앞에 마이크를 두어도 됩니다.
        </li>
        <li>
          위 <b>입력 채널</b>을 연결한 단자로 맞추세요(Solo 입력 2 = <b>Ch2</b>). 측정은 첫 번째 입력 채널만 녹음합니다 — 지금은{' '}
          <b>Ch{(config.inputChannels[0] ?? 0) + 1}</b>입니다.
        </li>
        <li>
          <b>직접 모니터(Direct Monitor)를 끄세요.</b> 켜져 있으면 입력이 출력으로 바로 돌아가 결과가 틀어집니다.
        </li>
        <li>입력 게인은 낮게, 출력 볼륨은 중간쯤에서 시작하세요. 측정 중 출력에서 짧은 "삑" 소리가 납니다.</li>
        <li>측정 동안 모니터·합주 소리는 나가지 않습니다(되먹임 방지).</li>
      </ol>
      {engineInUse && <Hint>합주 중에는 측정할 수 없습니다. 연주를 멈춘 뒤 다시 시도하세요.</Hint>}
      <MeasureOutcome
        progress={measure.busy ? '측정하고 있습니다. 출력에서 짧은 소리가 납니다.' : null}
        error={measure.error}
        result={result && { verdict: result.report.verdict, message: result.report.message, rows: loopbackRows(result.report), text: result.text, fileName: result.fileName }}
        note={result && <MetronomeNote result={result} onClear={measure.clearOffset} />}
      >
        <div className={styles.controls}>
          <label className={styles.runs}>
            반복
            <Select label="반복" size="sm" value={String(measure.runs)} options={RUN_SELECT} disabled={measure.busy} onChange={(v) => measure.setRuns(Number(v))} />
          </label>
          <UiButton variant="primary" disabled={measure.busy || engineInUse || issues.length > 0} onClick={measure.run}>
            {measure.busy ? '측정 중…' : '측정 실행'}
          </UiButton>
          {measure.busy && <UiButton onClick={measure.cancel}>취소</UiButton>}
        </div>
      </MeasureOutcome>
    </SettingsSection>
  )
}
