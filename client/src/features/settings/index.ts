// features/settings 공개 API — 오디오 설정·측정·진단·앱 업데이트. 다른 기능·app은 이 파일로만 import한다(docs/frontend-architecture.md).
import { lazy } from 'react'
import { preloadableModule } from '../../shared/lib/preloadable'

/**
 * 오디오 설정 화면(모달·설정 페이지)은 지연 로딩한다(perf/d-web-load): 첫 화면(웹 관람·홈·방 목록)에는 필요 없고, 장치 목록·지연 측정·
 * 진단 내보내기·앱 업데이트까지 딸려 있다. 쓰는 쪽은 <Suspense>로 감싼다(App 라우트, Navigation 모달).
 * 컨텍스트(AudioSettingsProvider·useAudioSettings)는 그대로 즉시 로드.
 */
export const AudioSettings = lazy(() => import('./AudioSettings').then(m => ({ default: m.AudioSettings })))
export const AudioSettingsPage = lazy(() => import('./AudioSettingsPage').then(m => ({ default: m.AudioSettingsPage })))
export { AudioSettingsProvider, useAudioSettings } from './AudioSettingsContext'
// 진단 내보내기·피어 에코 측정 CSS는 첫 묶음 예전 자리에 둔다(JS만 지연 — 아래, 지연 CSS로 옮기면 cascade 순서가 바뀐다)
import './DiagnosticsExport.css'
import './LatencyMeasure.css'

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
 * 설정 화면(AudioSettings)은 절(DiagnosticsExport)을 직접 import한다.
 */
const diagnosticsExportButton = preloadableModule(() => import('./DiagnosticsExportButton'))
export const DiagnosticsExportButton = diagnosticsExportButton.component('DiagnosticsExportButton')

export async function preloadSettingsPerformerUi(): Promise<void> {
  await Promise.all([echoMeasure.preload(), diagnosticsExportButton.preload()])
}
// 앱 업데이트 배너: 웹에서는 받지 않고 데스크톱에서만 지연 로드(UpdateNoticeGate)
export { UpdateNotice } from './UpdateNoticeGate'
