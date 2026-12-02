import { useEffect, useRef } from 'react'
import { FormGroup, Icon, Meter, UiButton, type MeterHandle } from '../../../shared/ui/kit'
import type { AudioSettingsContextType } from '../AudioSettingsContext'
import { LEVEL_CLIP_AT, formatTestDevice, formatTestLatency, formatTestResampler } from '../audioSettingsView'
import { useTestStat } from '../hooks/useTestStat'
import { sameJson, selectReadout, type TestStatsStore } from '../testStatsStore'
import { Hint } from './Hint'
import { Readout, ReadoutItem } from './Readout'
import { SettingsSection } from './SettingsSection'
import styles from './TestMonitorSection.module.css'

type Props = Pick<AudioSettingsContextType, 'isTesting' | 'startTest' | 'stopTest' | 'testError' | 'engineInUse' | 'issues' | 'testStats'>

/**
 * 입력·출력 레벨 막대. 레벨은 0.1초마다 오므로 React 상태를 거치지 않고 저장소를 구독해 막대에 직접 그린다.
 * 테스트가 꺼져 있으면 0 — 꺼진 뒤 늦게 도착한 통계가 막대를 다시 올리지 않게 구독도 끊는다.
 */
function LevelMeters({ levels, active }: { levels: TestStatsStore; active: boolean }) {
  const input = useRef<MeterHandle>(null)
  const output = useRef<MeterHandle>(null)
  useEffect(() => {
    const paint = (inputLevel: number, outputLevel: number) => {
      input.current?.set(inputLevel)
      output.current?.set(outputLevel)
    }
    if (active) return levels.subscribeLevels(paint)
    paint(0, 0)
    return undefined
  }, [levels, active])
  return (
    <div className={styles.meters}>
      <span className={styles.meterLabel}>입력 레벨</span>
      <Meter ref={input} label="입력 레벨" clipAt={LEVEL_CLIP_AT} />
      <span className={styles.meterLabel}>출력 레벨</span>
      <Meter ref={output} label="출력 레벨" clipAt={LEVEL_CLIP_AT} />
    </div>
  )
}

/** 테스트 엔진이 보고한 숫자들(지연·장치·리샘플러·xrun). 이 값들이 달라질 때만 여기만 다시 그린다 */
function TestReadout({ stats }: { stats: TestStatsStore }) {
  const readout = useTestStat(stats, selectReadout, sameJson)
  if (!readout) return null
  return (
    <Readout>
      <ReadoutItem label="로컬 처리 지연">{formatTestLatency(readout.estLatencyMs)}</ReadoutItem>
      <ReadoutItem label="장치">{formatTestDevice(readout.sampleRate, readout.deviceBuffer)}</ReadoutItem>
      <ReadoutItem label="리샘플러">{formatTestResampler(readout.resampler)}</ReadoutItem>
      <ReadoutItem label="xrun" tone={readout.xruns > 0 ? 'bad' : 'ok'}>
        {readout.xruns}
      </ReadoutItem>
    </Readout>
  )
}

/** 테스트 모니터 절: 네트워크 없이 내 입력을 듣고 레벨·지연·장치 상태를 본다(`engine_test_start/stop`) */
export function TestMonitorSection({ isTesting, startTest, stopTest, testError, engineInUse, issues, testStats }: Props) {
  return (
    <SettingsSection title="테스트 모니터">
      <FormGroup layout="row" label="내 입력 소리 듣기 (네트워크 없이)" hint={engineInUse ? '합주 중에는 테스트할 수 없습니다.' : undefined}>
        <div>
          <UiButton
            variant={isTesting ? 'secondary' : 'primary'}
            icon={<Icon name={isTesting ? 'stop' : 'play'} />}
            disabled={engineInUse || (!isTesting && issues.length > 0)}
            onClick={() => void (isTesting ? stopTest() : startTest())}
          >
            {isTesting ? '테스트 중 (끄기)' : '테스트 시작'}
          </UiButton>
        </div>
      </FormGroup>
      {testError && (
        <Hint tone="bad" role="alert">
          {testError}
        </Hint>
      )}
      <LevelMeters levels={testStats} active={isTesting} />
      {isTesting && <TestReadout stats={testStats} />}
      <Hint>※ 설정을 바꾸거나 이 화면을 닫으면 테스트가 종료됩니다.</Hint>
    </SettingsSection>
  )
}
