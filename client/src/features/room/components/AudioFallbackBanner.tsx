import { OPEN_AUDIO_SETTINGS_EVENT } from '../../../native/audioSettingsEvents'
import { Notice, UiButton } from '../../../shared/ui/kit/core'
import { useAudioFallbackNotice } from '../state/roomHooks'

/**
 * 저장된 오디오 장치(또는 드라이버)가 이 PC에 없어 이번 연주를 기본 장치로 시작했다는 알림 띠(P2-27).
 * 같은 폴백은 합주실 입장마다 한 번 뜬다. 오디오 설정을 열거나 닫을 수 있다. 저장된 설정은 바뀌지 않았다.
 */
export function AudioFallbackBanner() {
  const { notice, dismiss } = useAudioFallbackNotice()
  if (!notice) return null
  return (
    <Notice
      role="status"
      data-testid="audio-fallback-notice"
      actions={
        <>
          <UiButton size="sm" variant="primary" onClick={() => window.dispatchEvent(new CustomEvent(OPEN_AUDIO_SETTINGS_EVENT))}>
            오디오 설정
          </UiButton>
          <UiButton size="sm" onClick={dismiss}>
            닫기
          </UiButton>
        </>
      }
    >
      {notice}
    </Notice>
  )
}
