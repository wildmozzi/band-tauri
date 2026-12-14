import { FormField, TextInput, UiButton } from '../../../shared/ui/kit'
import type { DevServerSetting } from '../hooks/useDevServerSetting'
import { Hint } from './Hint'
import { SettingsSection } from './SettingsSection'
import styles from './DevServerSection.module.css'

/** 개발 서버 절(개발 실행 전용, P1-12b): 지금 연결된 서버와, 다른 PC의 로컬 서버로 바꾸는 입력 */
export function DevServerSection({ setting }: { setting: DevServerSetting }) {
  return (
    <SettingsSection title="개발 서버 (개발 실행 전용)">
      <Hint>
        지금 연결: {setting.current ?? '—'} · 시그널링 {setting.signalingUrl}
      </Hint>
      <form
        className={styles.form}
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          setting.save()
        }}
      >
        <FormField
          label="개발 서버 주소"
          error={setting.error}
          hint="다른 PC의 로컬 서버에 붙으려면 그 PC의 사설 IP를 넣으세요(예: 192.168.0.10:8080). 비우면 이 PC의 localhost:8080. 이 앱의 개발 서버(Vite)가 대신 연결하므로 방화벽은 서버 PC의 TCP 8080만 열면 됩니다."
        >
          {(control) => <TextInput {...control} placeholder="localhost:8080" value={setting.input} onChange={(e) => setting.setInput(e.target.value)} />}
        </FormField>
        <div className={styles.actions}>
          <UiButton type="submit" variant="primary">
            저장 후 새로고침
          </UiButton>
          <UiButton onClick={setting.reset}>기본값</UiButton>
        </div>
      </form>
    </SettingsSection>
  )
}
