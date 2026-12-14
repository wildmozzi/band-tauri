import { AudioSettings } from './AudioSettings'
import { DevServerSettingsSection } from './DevServerSettings'
import { UpdateSettingsSection } from './UpdateSettingsSection'

/** 설정 화면(/settings/audio): 오디오 설정 아래에 앱 업데이트(데스크톱 앱)와 개발 서버(개발 실행)가 이어진다 */
export function AudioSettingsPage() {
  return (
    <AudioSettings>
      <UpdateSettingsSection />
      {/* 개발 실행 전용 — 운영 빌드에서는 컴포넌트째 빠진다(PR #56 L1) */}
      {import.meta.env.DEV && <DevServerSettingsSection />}
    </AudioSettings>
  )
}
