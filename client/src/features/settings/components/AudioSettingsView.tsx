import type { ReactNode } from 'react'
import type { EngineStats } from '../../../native/engineApi'
import { AppDownloadButton } from '../../../shared/ui/AppDownloadButton'
import { Dialog, UiButton } from '../../../shared/ui/kit'
import type { AudioSettingsContextType } from '../AudioSettingsContext'
import type { LoopbackMeasure } from '../hooks/useLoopbackMeasure'
import { useTestStat } from '../hooks/useTestStat'
import { sameJson, selectThreadPolicy } from '../testStatsStore'
import type { DiagnosticsExportControl } from '../useDiagnosticsExport'
import { DeviceSections } from './DeviceSections'
import { DiagnosticsSection } from './DiagnosticsSection'
import { EngineSection } from './EngineSection'
import { JitterSection, type JitterPeer } from './JitterSection'
import { LatencyMeasureSection } from './LatencyMeasureSection'
import { PresetSection } from './PresetSection'
import { SettingsLayoutContext, type SettingsLayout } from './settingsLayout'
import { SettingsNotice } from './SettingsNotice'
import { SettingsSection } from './SettingsSection'
import { TestMonitorSection } from './TestMonitorSection'
import { ThreadPolicySection } from './ThreadPolicySection'
import styles from './AudioSettingsView.module.css'

/** 합주 중인 엔진의 통계 중 설정 화면이 보이는 것 */
export type LiveEngineView = Pick<EngineStats, 'threadPolicy'> & { peers: readonly JitterPeer[] }

export interface AudioSettingsViewProps {
  /** 설정 상태와 동작(AudioSettingsContext) */
  settings: AudioSettingsContextType
  /** 머리글의 창(dialog)으로 그릴지 설정 화면(page)으로 그릴지 */
  layout: SettingsLayout
  onClose?: () => void
  /** 합주 중인 엔진의 통계(합주 중이 아니거나 첫 응답 전이면 null) */
  liveStats: LiveEngineView | null
  applyJitterProfile: (profile: number) => void
  measure: LoopbackMeasure
  diagnostics: DiagnosticsExportControl
  /** 맨 아래에 덧붙는 절(앱 업데이트·개발 서버). 설정 화면에서는 오디오 설정이 어떤 상태든(웹·검색 중·검색 실패) 보인다 */
  children?: ReactNode
}

const NO_PEERS: JitterPeer[] = []

/** 틀: 창이면 kit Dialog(본문만 스크롤, 아래 줄은 늘 보임), 화면이면 제목 아래로 이어지는 한 단 */
function Frame({ layout, onClose, footer, children }: { layout: SettingsLayout; onClose?: () => void; footer?: ReactNode; children: ReactNode }) {
  return (
    <SettingsLayoutContext.Provider value={layout}>
      {layout === 'dialog' && onClose ? (
        <Dialog title="오디오 설정" size="lg" onClose={onClose} footer={footer} className={styles.dialogBody}>
          {children}
        </Dialog>
      ) : (
        <div className={styles.page}>
          <h1 className={styles.pageTitle}>오디오 설정</h1>
          {children}
          {footer != null && <div className={styles.pageFooter}>{footer}</div>}
        </div>
      )}
    </SettingsLayoutContext.Provider>
  )
}

/** 고급 절에 "지금 엔진"을 잇는다 — 테스트 모니터가 돌면 그 엔진(저장소에서 스레드 정책만 구독), 아니면 합주 중인 엔진 */
function LiveThreadPolicySection({ settings, liveStats }: Pick<AudioSettingsViewProps, 'settings' | 'liveStats'>) {
  const { isTesting, engineInUse } = settings
  const testEngine = useTestStat(settings.testStats, selectThreadPolicy, sameJson)
  const live = isTesting || engineInUse ? { stats: (isTesting ? testEngine : liveStats) ?? null } : null
  return <ThreadPolicySection {...settings} live={live} />
}

/**
 * 오디오 설정의 모양 — 상태를 모두 인자로 받아 그리기만 한다(엔진과 말하는 것은 AudioSettings.tsx와 hooks).
 * 절들이 한 단으로 이어지고, 스크롤은 한 곳(창이면 본문, 화면이면 화면)에서만 일어난다.
 */
export function AudioSettingsView({ settings, layout, onClose, liveStats, applyJitterProfile, measure, diagnostics, children }: AudioSettingsViewProps) {
  const frame = { layout, onClose }
  // 설정 화면의 덧붙는 절은 장치를 못 찾아도 남아야 한다(앱 업데이트 확인이 거기 있다). 창은 준비된 뒤에만 보인다(전과 같다)
  const pageSections = layout === 'page' ? children : null
  const StateTitle = layout === 'page' ? 'h2' : 'h3'

  // 웹: 연주는 앱 전용
  if (!settings.isNativeMode) {
    return (
      <Frame {...frame}>
        <div className={styles.state}>
          <StateTitle className={styles.stateTitle}>데스크톱 앱 전용 기능</StateTitle>
          <p className={styles.stateText}>
            연주와 오디오 장치 설정은 데스크톱 앱에서만 할 수 있습니다.
            <br />
            웹에서는 합주를 관람(청취)할 수 있습니다.
          </p>
          <AppDownloadButton />
        </div>
        {pageSections}
      </Frame>
    )
  }

  if (settings.isLoading) {
    return (
      <Frame {...frame}>
        <div className={styles.state} role="status">
          <span className={styles.spinner} aria-hidden="true" />
          <p className={styles.stateText}>오디오 장치를 검색하는 중...</p>
        </div>
        {pageSections}
      </Frame>
    )
  }

  if (settings.error) {
    return (
      <Frame {...frame}>
        <SettingsNotice
          tone="bad"
          role="alert"
          actions={
            <UiButton size="sm" variant="primary" onClick={() => void settings.refreshDevices()}>
              다시 시도
            </UiButton>
          }
        >
          <b>오디오 장치 검색 실패</b> — {settings.error}
        </SettingsNotice>
        {pageSections}
      </Frame>
    )
  }

  const { issues } = settings

  return (
    <Frame
      {...frame}
      footer={
        <>
          <p className={styles.saveNote}>
            <span role="status">{settings.isSaving ? '저장 중...' : '설정은 자동으로 저장됩니다'}</span>
            <span>※ 합주 중 바꾼 설정은 연주를 다시 시작하면 적용됩니다</span>
          </p>
          {onClose && (
            <UiButton variant="primary" onClick={onClose}>
              완료
            </UiButton>
          )}
        </>
      }
    >
      {(settings.migrated || settings.fallbackNotice) && (
        <div className={styles.notices}>
          {settings.migrated && <SettingsNotice>이전 버전의 오디오 설정을 새 엔진 형식으로 변환했습니다. 장치 선택을 확인해주세요.</SettingsNotice>}
          {/* 저장된 드라이버·장치를 이 PC에서 쓸 수 없음 → 이번 실행만 기본 장치(P2-27). 저장값은 그대로 */}
          {settings.fallbackNotice && (
            <SettingsNotice tone="warn" role="status" data-testid="driver-notice">
              {settings.fallbackNotice}
            </SettingsNotice>
          )}
        </div>
      )}
      <PresetSection selectedPreset={settings.selectedPreset} applyPreset={settings.applyPreset} />
      <DeviceSections {...settings} />
      <EngineSection {...settings} />
      <JitterSection {...settings} livePeers={liveStats?.peers ?? NO_PEERS} applyJitterProfile={applyJitterProfile} />
      <LiveThreadPolicySection settings={settings} liveStats={liveStats} />
      <TestMonitorSection {...settings} />
      <LatencyMeasureSection {...settings} measure={measure} />
      <DiagnosticsSection diagnostics={diagnostics} />
      {children}
      {issues.length > 0 && (
        <SettingsSection title="설정 확인 필요">
          <ul className={styles.issues}>
            {issues.map((issue) => (
              <li key={`${issue.field}-${issue.message}`}>{issue.message}</li>
            ))}
          </ul>
        </SettingsSection>
      )}
    </Frame>
  )
}
