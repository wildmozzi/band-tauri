// 오디오 설정 미리보기(/dev/shell) — 엔진 없이 가짜 값으로 상태마다의 모양을 그린다. 버튼은 아무 일도 하지 않는다.
import { AudioSettingsView } from '../components/AudioSettingsView'
import { EchoMeasureView } from '../components/EchoMeasureView'
import { UpdateBanner } from '../components/UpdateBanner'
import { UpdateSection } from '../components/UpdateSection'
import type { SettingsLayout } from '../components/settingsLayout'
import { showsUpdateBanner } from '../updateStatusText'
import { audioPreview, echoPreview, updatePreview, type AudioPreviewState, type EchoPreviewState, type UpdatePreviewState } from './previewState'

const nothing = () => {}

/**
 * 오디오 설정(창 또는 화면). 화면에는 실제처럼 앱 업데이트 절이 이어진다.
 * 개발 서버 절은 넣지 않는다 — 개발 실행에만 있어야 하는 것이라 미리보기 묶음(e2e 빌드에도 들어간다)에 실리면 안 된다(e2e/build-safety).
 */
export function AudioSettingsPreview({ state, layout, update }: { state: AudioPreviewState; layout: SettingsLayout; update: UpdatePreviewState }) {
  const status = updatePreview(update)
  return (
    <AudioSettingsView {...audioPreview(state)} layout={layout} onClose={layout === 'dialog' ? nothing : undefined}>
      {layout === 'page' && status && <UpdateSection status={status} appVersion="0.8.2" onCheck={nothing} onInstall={nothing} />}
    </AudioSettingsView>
  )
}

/** 화면 아래의 앱 업데이트 알림 */
export function UpdateBannerPreview({ update }: { update: UpdatePreviewState }) {
  const status = updatePreview(update)
  return status && showsUpdateBanner(status) ? <UpdateBanner status={status} onInstall={nothing} onDismiss={nothing} /> : null
}

/** 합주실의 에코 측정 대화상자 */
export function EchoMeasurePreview({ state }: { state: EchoPreviewState }) {
  return <EchoMeasureView peerName="도윤" connected peerEchoing={false} measure={echoPreview(state)} onClose={nothing} />
}
