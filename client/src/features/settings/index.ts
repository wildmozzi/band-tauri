// features/settings 공개 API — 오디오 설정·측정·진단·앱 업데이트. 다른 기능·app은 이 파일로만 import한다(docs/frontend-architecture.md).
import { preloadableModule } from '../../shared/lib/preloadable'

/**
 * 오디오 설정 화면(모달·설정 페이지)은 지연 로딩한다(perf/d-web-load): 첫 화면(웹 관람·홈·방 목록)에는 필요 없고, 장치 목록·지연 측정·
 * 진단 내보내기·앱 업데이트까지 딸려 있다. 받는 함수만 내보내고, 쓰는 쪽(App 라우트, Navigation 모달)이 받기 실패 안내와 경계를 붙인다(app/routeScreen).
 * 컨텍스트를 읽는 훅(useAudioSettings)과 Provider 입구(AudioSettingsGate)는 즉시 로드, Provider 본체는 데스크톱 앱만 첫 그리기 전에 받는다
 * (preloadAudioSettingsProvider — main.tsx). 웹은 본체 없이 고정값(webAudioSettings)을 쓴다.
 */
export const loadAudioSettings = () => import('./AudioSettings')
export const loadAudioSettingsPage = () => import('./AudioSettingsPage')
/** 엔진 없이 그리는 미리보기(/dev/shell 전용 — 운영 빌드에는 이 묶음이 없다) */
export const loadSettingsPreview = () => import('./dev/SettingsPreview')
export { useAudioSettings } from './audioSettingsHook'
export { AudioSettingsProvider, preloadAudioSettingsProvider } from './AudioSettingsGate'

/**
 * 피어 에코 측정(합주실 연주자 채널: 요청에 답하는 안내 줄 EchoConsent, 채널 메뉴의 측정 대화상자 EchoMeasureDialog)은 데스크톱 앱
 * 합주실에서만 그린다 — 웹 첫 묶음에서 빼고, 데스크톱 앱은 첫 그리기 전에 preloadSettingsPerformerUi()로 받아 둔다
 * (main.tsx가 features/room의 preloadPerformerUi와 같이 부른다).
 */
const echoMeasure = preloadableModule(() => import('./EchoMeasure'))
export const EchoConsent = echoMeasure.component('EchoConsent')
export const EchoMeasureDialog = echoMeasure.component('EchoMeasureDialog')

/**
 * 진단 내보내기 버튼(합주실 엔진 진단)도 데스크톱 앱 합주실에서만 그린다 — 같은 방식으로 웹 첫 묶음에서 뺀다.
 * 설정 화면(AudioSettings)은 절(components/DiagnosticsSection)을 그린다.
 */
const diagnosticsExportButton = preloadableModule(() => import('./DiagnosticsExportButton'))
export const DiagnosticsExportButton = diagnosticsExportButton.component('DiagnosticsExportButton')

export async function preloadSettingsPerformerUi(): Promise<void> {
  await Promise.all([echoMeasure.preload(), diagnosticsExportButton.preload()])
}
// 앱 업데이트 배너: 웹에서는 받지 않고 데스크톱에서만 지연 로드(UpdateNoticeGate)
export { UpdateNotice } from './UpdateNoticeGate'
