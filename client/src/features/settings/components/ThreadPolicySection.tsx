import type { EngineStats, PCoreMode } from '../../../native/engineApi'
import { DEFAULT_THREAD_POLICY, withPCoreMode } from '../../../native/engineConfig'
import { FormField, Select, Switch, Tag, type SelectOption } from '../../../shared/ui/kit'
import type { AudioSettingsContextType } from '../AudioSettingsContext'
import { P_CORE_MODE_OPTIONS, isWindowsUserAgent, threadPolicyRows, type ThreadPolicyRow, type ThreadPolicyStatus } from '../audioSettingsView'
import { Hint, type HintProps } from './Hint'
import { SettingsSection } from './SettingsSection'
import styles from './ThreadPolicySection.module.css'

type Props = Pick<AudioSettingsContextType, 'config' | 'updateConfig' | 'engineThreadPolicy'> & {
  /** 엔진이 돌고 있으면 그 엔진의 통계(테스트 모니터 또는 합주, 첫 응답 전이면 `stats: null`), 꺼져 있으면 null */
  live: { stats: Pick<EngineStats, 'threadPolicy'> | null } | null
}

/** 이 PC가 Windows인지(적용 결과 안내용). 앱 수명 동안 바뀌지 않는다 */
const IS_WINDOWS = isWindowsUserAgent(typeof navigator === 'undefined' ? undefined : navigator.userAgent)

const MODE_SELECT: SelectOption<PCoreMode>[] = P_CORE_MODE_OPTIONS.map((m) => ({ value: m.id, label: m.label }))
const STATUS_TONE = { ok: 'ok', warn: 'warn', info: 'sub' } satisfies Record<ThreadPolicyStatus['tone'], HintProps['tone']>

/** 지금 엔진에 적용된 결과 한 줄. 바뀌면 읽어 준다 — 내용이 없을 때도 자리(id)는 남겨 입력의 설명으로 이어 둔다 */
function PolicyStatus({ row }: { row: ThreadPolicyRow }) {
  return (
    <Hint id={`${row.id}-status`} tone={row.status ? STATUS_TONE[row.status.tone] : 'sub'} data-testid={`${row.id}-status`} aria-live="polite">
      {row.status?.text ?? ''}
    </Hint>
  )
}

/**
 * 고급 절: 엔진 스레드 코어 배치 정책(P1-21). 절전 끄기는 기본 켬인 스위치, P 코어 정책은 실험 옵션(기본 끔)인 선택 상자다.
 * 값은 이 PC에만 저장되고, 엔진을 다시 시작해야 적용된다 — 줄마다 지금 엔진에 실제로 적용됐는지를 보인다.
 */
export function ThreadPolicySection({ config, updateConfig, engineThreadPolicy, live }: Props) {
  const policy = config.threadPolicy ?? DEFAULT_THREAD_POLICY
  const [highQos, pCores] = threadPolicyRows(policy, IS_WINDOWS, live, engineThreadPolicy)
  return (
    <SettingsSection title="고급" data-testid="thread-policy-section">
      <Hint>
        Windows 전용입니다. 바꾼 뒤 연주(또는 테스트 모니터)를 다시 시작해야 적용됩니다. CPU 구성에 따른 설정이라 계정으로 다른 PC에 따라가지 않고 이 PC에만
        저장됩니다.
      </Hint>

      <div className={styles.option}>
        <Switch
          checked={policy.highQos}
          onChange={(on) => updateConfig({ threadPolicy: { ...policy, highQos: on } })}
          aria-describedby={`${highQos.id}-status`}
          description={
            <>
              <span className={styles.line}>{highQos.option.effect}</span>
              <span className={styles.line}>{highQos.option.caution}</span>
            </>
          }
        >
          {highQos.option.label}
        </Switch>
        <PolicyStatus row={highQos} />
      </div>

      <div className={styles.option}>
        <FormField
          id={pCores.id}
          label={
            <span className={styles.label}>
              {pCores.option.label}
              <Tag>실험적</Tag>
            </span>
          }
          hint={
            <>
              <span className={styles.line} data-testid={`${pCores.id}-mode`}>
                {P_CORE_MODE_OPTIONS.find((m) => m.id === pCores.mode)?.desc}
              </span>
              <span className={styles.line}>{pCores.option.effect}</span>
              <span className={styles.line}>{pCores.option.caution}</span>
            </>
          }
        >
          {(control) => (
            <Select
              id={control.id}
              aria-describedby={`${pCores.id}-status ${control['aria-describedby']}`}
              label={pCores.option.label}
              value={pCores.mode}
              options={MODE_SELECT}
              onChange={(mode) => updateConfig({ threadPolicy: withPCoreMode(policy, mode) })}
            />
          )}
        </FormField>
        <PolicyStatus row={pCores} />
      </div>
    </SettingsSection>
  )
}
