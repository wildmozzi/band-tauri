import { useSyncExternalStore } from 'react'
import { getThemeController, type ThemeController, type ThemePreference, type ThemeSnapshot } from './theme'

export interface ThemeState extends ThemeSnapshot {
  /** 고른 값을 이 기기에 저장하고 바로 적용한다(다른 탭·창도 따라온다) */
  setPreference: (preference: ThemePreference) => void
}

/** 지금 테마(고른 값·적용된 값)를 구독한다. 시스템 설정이나 다른 탭에서 바뀌어도 다시 그린다 */
export function useTheme(controller: ThemeController = getThemeController()): ThemeState {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  return { ...snapshot, setPreference: controller.setPreference }
}
