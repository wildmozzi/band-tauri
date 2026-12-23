/**
 * 연주자 전용 UI 지연 로드(웹 관람 첫 묶음 분리, #216 후속). 연주 중(데스크톱 앱)에만 그리는 조각이라 합주실 화면(DesktopRoom)과
 * 따로 받는다 — 이 묶음을 못 받아도 화면은 돌고 그 자리에만 "다시 시도" 안내가 뜬다(shared/lib/preloadable).
 * 데스크톱 앱은 첫 그리기 전에 받아 둔다(desktopRoomLoader의 preloadDesktopRoom) — 연주 시작 뒤 깜빡임 없음.
 */
import { preloadableModule } from '../../../../shared/lib/preloadable'

const performerUi = preloadableModule(() => import('./performerUi'))

export const BackingSection = performerUi.component('BackingSection')
export const EngineDiagnostics = performerUi.component('EngineDiagnostics')
export const EngineRecording = performerUi.component('EngineRecording')
export const MetronomeSection = performerUi.component('MetronomeSection')
export const MyStrip = performerUi.component('MyStrip')

export async function preloadPerformerUi(): Promise<void> {
  await performerUi.preload()
}
