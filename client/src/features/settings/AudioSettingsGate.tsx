/**
 * 앱 루트의 오디오 설정 Provider 입구(첫 화면 JS 예산, e2e/bundle-budget).
 * - 데스크톱 앱: 본체(AudioSettingsContext.tsx의 AudioSettingsProvider — 계정 설정 읽기·저장, 장치, 테스트 모니터)를 그린다.
 *   본체는 지연 묶음이지만 main.tsx가 첫 그리기 전에 preloadAudioSettingsProvider()로 받아 두므로 처음부터 그대로 그린다
 *   (Suspense 폴백·깜빡임 없음, 설정은 합주실·설정 화면보다 먼저 있다). 받아 두지 못했으면(설치본 손상 등) 그릴 때 받는다 — 받는 동안은
 *   앱이 비고, 실패하면 "불러오지 못했습니다 + 다시 시도"가 보인다(preloadableModule).
 * - 웹: 본체를 그리지 않고 고정값(webAudioSettings — 연주·장치 설정은 앱 전용)을 넣는다. 본체와 native/engineConfig는 첫 묶음에서 빠진다.
 * 앱 실행 중 isNativeApp()은 바뀌지 않으므로 두 갈래가 도중에 바뀌어 하위 트리가 리마운트되지 않는다.
 */
import type { ReactNode } from 'react'
import { isNativeApp } from '../../native/engineApi'
import { preloadableModule } from '../../shared/lib/preloadable'
import { AudioSettingsContext } from './audioSettingsHook'
import { WEB_AUDIO_SETTINGS } from './webAudioSettings'

const provider = preloadableModule(() => import('./AudioSettingsContext'))
const NativeAudioSettingsProvider = provider.component('AudioSettingsProvider')

/** 데스크톱 앱은 첫 그리기 전에 부른다(main.tsx) */
// eslint-disable-next-line react-refresh/only-export-components
export const preloadAudioSettingsProvider = (): Promise<unknown> => provider.preload()

export function AudioSettingsProvider({ children }: { children: ReactNode }) {
  if (!isNativeApp()) return <AudioSettingsContext.Provider value={WEB_AUDIO_SETTINGS}>{children}</AudioSettingsContext.Provider>
  return <NativeAudioSettingsProvider>{children}</NativeAudioSettingsProvider>
}
