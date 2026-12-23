/**
 * RoomProvider 전용 배선: 내 소리 조절 값 → 연주 세션·엔진 (#308 M2). 새 로직 없이 Provider에서 옮겨 왔다.
 * - 피어 볼륨: 엔진에 붙은 피어마다, 값이 바뀌거나 피어가 (다시) 붙을 때 세션에 보낸다
 * - 마스터 볼륨·모니터링: 값이 바뀌면 세션에 알리기만 한다(엔진 적용·재시작 뒤 다시 맞춤은 세션, #308 M1)
 * - 내 클릭 설정 저장값: 시작할 때(로그인 사용자가 바뀌면 다시) 화면·엔진에 맞춘다
 */
import { useEffect, useRef } from 'react'
import { isNativeApp } from '../../../native/engineApi'
import type { PerformSessionApi } from '../../../native/idleSession'
import type { RoomSessionStore, RoomSnapshot } from './roomSessionStore'

/**
 * 내 클릭 설정 저장값(볼륨·뮤트·소리·첫 박 강조, 데스크톱 전용 지연 모듈) — 웹 첫 화면 묶음에 싣지 않으려고 데스크톱 앱에서만
 * 동적 import한다(PR #296 리뷰 M-1). 클릭을 고르는 칸은 연주자 화면(지연 묶음)에만 있다
 */
export const loadMetronomePrefs = () => import('../../../native/metronomePrefs')

export interface MixerWiringView {
  running: boolean
  /** 엔진에 붙은 피어 id 목록(쉼표로 이음) */
  enginePeerIds: string
  mixSettingsMap: RoomSnapshot['mixer']['mixSettingsMap']
  masterVolume: number
  masterMuted: boolean
  isMonitoringEnabled: boolean
  monitorGain: number
}

export function useMixerWiring(
  store: RoomSessionStore,
  session: PerformSessionApi,
  userId: string | undefined,
  { running, enginePeerIds, mixSettingsMap, masterVolume, masterMuted, isMonitoringEnabled, monitorGain }: MixerWiringView,
) {
  const appliedGainRef = useRef<Record<string, string>>({})
  useEffect(() => {
    if (!running) {
      appliedGainRef.current = {}
      return
    }
    const enginePeers = new Set(enginePeerIds.split(',').filter(Boolean))
    for (const [peerId, s] of Object.entries(mixSettingsMap)) {
      if (!enginePeers.has(peerId)) continue
      const key = `${s.volume}:${s.muted}:${s.pan}`
      if (appliedGainRef.current[peerId] === key) continue
      appliedGainRef.current[peerId] = key
      session.setPeerGain(peerId, s.volume, s.muted, s.pan)
    }
    // 엔진에서 빠진 피어는 다시 들어오면 재적용
    for (const peerId of Object.keys(appliedGainRef.current)) {
      if (!enginePeers.has(peerId)) delete appliedGainRef.current[peerId]
    }
  }, [running, session, mixSettingsMap, enginePeerIds])

  // 마스터 볼륨·모니터링은 값이 바뀌면 세션에 알리기만 한다 — 연주 중이면 세션이 엔진 큐로 보내고, 엔진이 (재)시작될 때 다시 맞춘다(#308 M1)
  useEffect(() => {
    session.setMasterGain(masterMuted ? 0 : masterVolume)
  }, [session, masterVolume, masterMuted])

  useEffect(() => {
    session.setMonitor(isMonitoringEnabled, monitorGain)
  }, [session, isMonitoringEnabled, monitorGain])

  // 시작할 때(그리고 로그인 사용자가 바뀌면) 저장값을 화면·엔진에 한 번 맞춘다. 앱을 다시 띄워도 엔진(MixControls)과
  // 화면이 어긋나지 않게 한다(PR #36 L5, P2-31). 데스크톱 앱에서만(웹 관람자는 클릭을 듣지 않는다)
  useEffect(() => {
    if (!isNativeApp()) return
    let cancelled = false
    void loadMetronomePrefs().then((m) => {
      if (!cancelled) m.restoreMetronomePrefs(userId, (patch) => store.patch('local', patch))
    })
    return () => {
      cancelled = true
    }
  }, [userId, store])
}
