/**
 * 데스크톱 앱 합주실 화면 지연 로드(웹 관람 첫 묶음 분리). 연주는 데스크톱 앱에서만 하므로 이 화면은 웹에서 그려지지 않는다.
 * 데스크톱 앱은 첫 그리기 전에 preloadDesktopRoom()을 기다려(main.tsx) 화면과 연주자 전용 UI를 처음부터 바로 그린다.
 * (설정 기능의 에코 측정·진단 내보내기는 features/settings의 preloadSettingsPerformerUi — main.tsx가 같이 부른다.
 * 여기서 settings를 import하지 않는다: 그러면 settings 공개 API 모듈이 앞당겨 평가돼 첫 묶음 CSS 순서가 바뀐다)
 */
import { preloadableModule } from '../../../../shared/lib/preloadable'
import { preloadPerformerUi } from './performerUiLoader'

const desktopRoom = preloadableModule(() => import('./DesktopRoom'))

// 합주실 화면 하나 크기 — 실행 오류는 화면 자리의 앱 오류 경계로("홈으로"). 안쪽 패널(performerUiLoader)은 그 자리에서 잡는다
export const DesktopRoom = desktopRoom.component('DesktopRoom', { runtimeErrors: 'propagate' })

export async function preloadDesktopRoom(): Promise<void> {
  await Promise.all([desktopRoom.preload(), preloadPerformerUi()])
}
