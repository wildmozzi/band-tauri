/**
 * 네이티브 엔진 오디오 설정 (EngineConfig / DeviceInfo, 설계 4절) — 머리글의 창과 설정 화면이 같이 쓴다. 지연 조각의 입구다.
 * 상태와 저장은 AudioSettingsContext, 엔진과 말하는 흐름은 hooks가 맡고, 여기서는 그것들을 모아 모양(components/AudioSettingsView)에 넘긴다.
 */
import { useEffect, type ReactNode } from 'react'
import { diagExport } from '../../native/engineApi'
import { useAudioSettings } from './AudioSettingsContext'
import { AudioSettingsView } from './components/AudioSettingsView'
import { DevServerSettingsSection } from './DevServerSettings'
import { useDebouncedJitterProfile } from './hooks/useDebouncedJitterProfile'
import { useLiveEngineStats } from './hooks/useLivePeerStats'
import { useLoopbackMeasure } from './hooks/useLoopbackMeasure'
import { useTestStats } from './hooks/useTestStats'
import { useDiagnosticsExport } from './useDiagnosticsExport'

interface AudioSettingsProps {
  onClose?: () => void
  /** 머리글의 창으로 띄운다(onClose와 같이) */
  isModal?: boolean
  /** 맨 아래에 덧붙는 절(설정 화면의 앱 업데이트 등) */
  children?: ReactNode
}

export function AudioSettings({ onClose, isModal = false, children }: AudioSettingsProps) {
  const settings = useAudioSettings()
  const { isNativeMode, engineInUse, stopTest } = settings
  const testStats = useTestStats(settings.testStats)
  const liveStats = useLiveEngineStats(isNativeMode && engineInUse)
  // 슬라이더 드래그 중에는 표시만 바꾸고, 엔진 적용(IPC)은 마지막 값으로 200ms 뒤 한 번만(PR #20 M3).
  const applyJitterProfile = useDebouncedJitterProfile()
  const measure = useLoopbackMeasure(settings)
  const diagnostics = useDiagnosticsExport(diagExport)

  // 설정 화면을 닫으면 테스트 종료
  useEffect(
    () => () => {
      void stopTest()
    },
    [stopTest],
  )

  return (
    <AudioSettingsView
      settings={settings}
      layout={isModal && onClose ? 'dialog' : 'page'}
      onClose={onClose}
      testStats={testStats}
      liveStats={liveStats}
      applyJitterProfile={applyJitterProfile}
      measure={measure}
      diagnostics={diagnostics}
    >
      {children}
      {/* 개발 실행 전용(P1-12d): 창에서 바로 개발 서버를 바꾼다(설정 화면은 AudioSettingsPage가 넣는다).
          운영 빌드에서는 import.meta.env.DEV가 false로 접혀 컴포넌트째 빠진다(PR #56 L1) */}
      {import.meta.env.DEV && isModal && <DevServerSettingsSection />}
    </AudioSettingsView>
  )
}
