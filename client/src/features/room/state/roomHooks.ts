/**
 * 합주실 상태를 읽는 얇은 선택자 훅들 (docs/frontend-architecture.md 4절, ADR D3).
 * 각 훅은 스토어에서 자기 조각만 구독하고(useRoomSelector), 명령은 RoomProvider가 한 번 만든 안정 객체에서 꺼낸다.
 * 조각이 그대로면 그 훅을 쓰는 컴포넌트는 다시 그리지 않는다.
 */
import { createContext, useCallback, useContext, useEffect, useMemo } from 'react'
import { isNativeApp } from '../../../native/engineEnv'
import type { EngineStats, MetronomeBeatUnit, MetronomeClickSound, PeerStats, RelayStats } from '../../../native/engineApi'
import type { BackingCommands } from '../../../native/backingSession'
import type { PaCommands } from '../../../native/paSession'
import type { FirstAudioSummary } from '../../../native/firstAudio'
import type { HostMetronomeTicket } from '../../../native/performSession'
import { dropLevelPaint, queueLevelPaint } from '../../../shared/ui/kit/levelPaint'
import type { RoomSessionStore, RoomSnapshot } from './roomSessionStore'
import { selectReconnectBanner } from './reconnectBanner'
import { useRoomSelector } from './useRoomSelector'
import type { PeerNetworkStats } from './useViewerAudio'

export type { JoinError } from '../../rooms'
export type { ChatMessage } from './chatModel'
export type { InstrumentChangeRequest, MyRequestStatus, PerformRequest } from './performRequestState'
export type { PeerInstrument } from './roomState'
export type { ReconnectBanner, ReconnectBannerKind } from './reconnectBanner'
export type { Recording } from './useRecording'
export type { SignalStatus } from './useSignaling'
export type { PeerNetworkStats, RtcStatus } from './useViewerAudio'
export type { MixSettings } from './useWebAudioMixer'

/** RoomProvider가 한 번 만들어 끝까지 쓰는 명령들 (참조가 바뀌지 않는다) */
export interface RoomActions {
  /** password: 비밀번호 방이면 입력값(세션 동안 기억) */
  joinRoom: (roomId: string, isHost?: boolean, password?: string | null) => void
  /** 비밀번호를 입력해 다시 입장 시도 */
  submitRoomPassword: (password: string) => void
  /** 거부된 입장(정원 초과 등)을 다시 시도 */
  retryJoin: () => void
  leaveRoom: () => void
  /** 방 조회가 이 방이 없다고 했다: join을 다시 보내 서버가 없다고 하면 떠난다(방이 있으면 세션 유지 — P2-34 ①) */
  confirmRoomGone: (roomId: string) => void
  /** 재연결 포기(gave-up)·다른 창에 밀려남(replaced) 뒤 새로고침 없이 시그널링을 다시 열고 같은 방에 새로 입장 */
  reenterRoom: () => void
  /** 방 밖에서 시그널링 연결이 없으면 다시 연다 (방에 들어가려는데 끊겨 있을 때) */
  ensureSignaling: () => void

  /** 엔진 시작 성공 후에만 악기를 설정하고 start-performing을 보낸다. 실패하면 false */
  startPerforming: (instrument: string) => Promise<boolean>
  stopPerforming: () => Promise<void>
  setMonitor: (enabled: boolean, gain: number) => void
  /** 내 입력 뮤트 (engine_set_input_muted) */
  toggleInputMuted: () => void

  /** 방장: 시작(또는 BPM·박자 변경)·정지. 엔진이 돌 때만 */
  /** `bars`(P2-29)를 주면 그 마디만 울리고 멈춘다(없으면 계속) */
  /** `beatUnit`(P2-31) = 박자표 분모(4·8). BPM은 클릭 하나의 빠르기 그대로다 */
  setHostMetronome: (running: boolean, bpm: number, beatsPerBar: number, bars?: number | null, beatUnit?: MetronomeBeatUnit) => Promise<boolean>
  /** setHostMetronome과 같고 켠 계획의 번호·명령 뒤 지난 시간을 돌려준다(실패면 null) — 녹음 카운트인이 쓴다 */
  setHostMetronomePlan: (
    running: boolean,
    bpm: number,
    beatsPerBar: number,
    bars?: number | null,
    beatUnit?: MetronomeBeatUnit,
  ) => Promise<HostMetronomeTicket | null>
  /** 내 클릭 볼륨(0..1)·뮤트 — 내 귀에만, 방송·녹음에는 클릭이 없다 */
  setMetronomeVolume: (volume: number, muted: boolean) => void
  /** 내 클릭 소리·첫 박 강조(P2-31) — 내 귀에만. 사용자별로 저장한다 */
  setMetronomeSound: (sound: MetronomeClickSound, accent: boolean) => void

  /** 음원 함께 재생(P2-38) 명령. 데스크톱 앱이 아니면 null */
  backing: () => BackingCommands | null
  /** 관객 PA 조작(P2-30 — 채널·전체 음량·초기화·관객 소리 듣기). 데스크톱 앱에만 있다(웹은 null). 값은 스토어의 `pa` 슬라이스 */
  pa: () => PaCommands | null

  setMixVolume: (peerId: string, volume: number) => void
  setMixPan: (peerId: string, pan: number) => void
  setMixMuted: (peerId: string, muted: boolean) => void
  setMasterVolume: (volume: number) => void
  toggleMasterMute: () => void
  setMasterPan: (pan: number) => void
  resumeAllAudioContexts: () => void

  sendChatMessage: (message: string) => void

  dismissRequestNotice: () => void
  approveRequest: (oderId: string) => void
  rejectRequest: (oderId: string, reason?: string) => void
  requestPerform: (instrument: string) => void
  cancelRequest: () => void
  /** 거절 확인 후 기본 상태로 */
  dismissRejection: () => void
  /** 방장: 연주 중인 참가자를 관람자로 내린다 (P2-9, 서버가 DB로 방장 확인) */
  demotePerformer: (oderId: string) => void
  /** 방장: 내리기 거절 안내 닫기 */
  dismissHostActionError: () => void
  approveInstrumentChange: (oderId: string) => void
  rejectInstrumentChange: (oderId: string, reason?: string) => void
  requestInstrumentChange: (newInstrument: string) => void
  cancelInstrumentChangeRequest: () => void

  startRecording: () => void
  stopRecording: () => void
  deleteRecording: (id: string) => void
  /** 녹음 목록의 내려받기를 눌렀다 (로그아웃 확인이 셀 때 뺀다, P2-34 ③) */
  markRecordingDownloaded: (id: string) => void

  enterMiniPlayerMode: () => void
  exitMiniPlayerMode: () => void
  returnToRoom: () => string | null
  clearMiniPlayerMode: () => void
}

export interface RoomRuntime {
  store: RoomSessionStore
  actions: RoomActions
}

/** 값(store·actions)은 Provider 수명 동안 바뀌지 않는다 — 이 컨텍스트로는 리렌더가 퍼지지 않는다 */
export const RoomRuntimeContext = createContext<RoomRuntime | null>(null)

function useRoomRuntime(): RoomRuntime {
  const runtime = useContext(RoomRuntimeContext)
  if (!runtime) throw new Error('합주실 상태 훅은 RoomProvider 안에서만 쓸 수 있습니다')
  return runtime
}

// --- 선택자 (모듈 수준 순수 함수) ---

const selectConnection = (s: RoomSnapshot) => s.connection

const selectPerform = (s: RoomSnapshot) => ({
  canPerform: isNativeApp(),
  isPerforming: s.derived.isPerforming,
  performStarting: s.derived.starting,
  myInstrument: s.derived.myInstrument,
  peerInstruments: s.derived.peerInstruments,
  /** 마지막 engine_set_relay 실패 사유(없으면 null) */
  relayError: s.derived.relayError,
  isMonitoringEnabled: s.local.isMonitoringEnabled,
  monitorGain: s.local.monitorGain,
  inputMuted: s.perform.inputMuted,
  /** 관람자에게 믹스를 보내는 연주자 */
  broadcasterId: s.derived.broadcasterId,
  isBroadcaster: s.derived.isBroadcaster,
  broadcastViewerCount: s.local.broadcastViewerCount,
})

const selectMetronome = (s: RoomSnapshot) => ({
  /** 공유 메트로놈(P2-3). 꺼져 있으면 null. leaderId=null이면 내가 기준(방장) */
  metronome: s.derived.metronome,
  metronomeVolume: s.local.metronomeVolume,
  metronomeMuted: s.local.metronomeMuted,
  metronomeSound: s.local.metronomeSound,
  metronomeAccent: s.local.metronomeAccent,
  /** 방장이 메트로놈 칸에서 고른 빠르기·박자(아직 없으면 null) */
  metronomeDraft: s.local.metronomeDraft,
  /** 정한 마디를 다 울리고 정상으로 끝난 마지막 내(방장) 계획 번호(P2-29) */
  metronomeFinishedPlanId: s.perform.metronomeFinishedPlanId ?? null,
  /** 엔진만 다시 여는 중(장치 분실 등) — 내 메트로놈 계획(카운트인)은 이어지지 않는다 */
  engineRestarting: s.derived.restarting,
})

export interface RoomTelemetry {
  engineStats: EngineStats | null
  /** 엔진 피어 통계 (peerId → PeerStats) */
  peerEngineStats: Record<string, PeerStats>
  audioLevels: Record<string, number>
  masterLevel: number
  /** 관람 수신 회선 통계 */
  peerNetworkStats: Record<string, PeerNetworkStats>
  /** 연주 시작 → 첫 피어 소리(P1-20). 연주 중이 아니거나 피어가 없으면 null */
  firstAudio: FirstAudioSummary | null
}

const telemetryOf = (s: RoomSnapshot): RoomTelemetry => ({
  engineStats: s.perform.stats,
  peerEngineStats: s.derived.peerEngineStats,
  audioLevels: s.derived.audioLevels,
  masterLevel: s.derived.masterLevel,
  peerNetworkStats: s.viewer.networkStats,
  firstAudio: s.perform.firstAudio ?? null,
})

const selectMixer = (s: RoomSnapshot) => ({
  rtcStatus: s.derived.rtcStatus,
  rtcError: s.derived.rtcError,
  remoteAudioMap: s.viewer.remoteAudioMap,
  mixSettingsMap: s.mixer.mixSettingsMap,
  masterVolume: s.mixer.masterVolume,
  masterMuted: s.mixer.masterMuted,
  masterPan: s.mixer.masterPan,
})

const selectChat = (s: RoomSnapshot) => ({ chatMessages: s.chat, chatLoginRequired: s.local.chatLoginRequired })

const selectRequests = (s: RoomSnapshot) => {
  const r = s.requests
  return {
    pendingRequests: r.perform.pendingRequests,
    /** 방장: 새로 들어온 요청 알림 */
    requestNotice: r.perform.notice,
    myRequestStatus: r.perform.myStatus,
    myRequestInstrument: r.perform.myInstrument,
    /** 거절 사유 */
    myRejectReason: r.perform.myRejectReason,
    /** 요청 당시 방장 접속 여부 (모르면 null) */
    hostOnline: r.perform.hostOnline,
    pendingInstrumentChanges: r.pendingInstrumentChanges,
    myInstrumentChangeStatus: r.myInstrumentChangeStatus,
    myNewInstrument: r.myNewInstrument,
    hostActionError: r.hostActionError,
  }
}

const selectRecording = (s: RoomSnapshot) => s.recording

const selectRecordings = (s: RoomSnapshot) => s.recording.recordings

const selectMiniPlayer = (s: RoomSnapshot) => s.miniPlayer.active

// --- 훅 ---

/** 시그널링·입장: 연결 상태, clientId, 피어, 현재 방, 입장 결과, 방장 여부, 닉네임 */
export function useRoomConnection() {
  const { store, actions } = useRoomRuntime()
  const c = useRoomSelector(store, selectConnection)
  return {
    ...c,
    joinRoom: actions.joinRoom,
    submitRoomPassword: actions.submitRoomPassword,
    retryJoin: actions.retryJoin,
    leaveRoom: actions.leaveRoom,
    confirmRoomGone: actions.confirmRoomGone,
    ensureSignaling: actions.ensureSignaling,
  }
}

/** 연주(데스크톱 앱 전용): 연주 상태, 연주자 목록, 모니터·입력 뮤트, 방송 담당 */
export function useRoomPerform() {
  const { store, actions } = useRoomRuntime()
  const p = useRoomSelector(store, selectPerform)
  return {
    ...p,
    startPerforming: actions.startPerforming,
    stopPerforming: actions.stopPerforming,
    setMonitor: actions.setMonitor,
    toggleInputMuted: actions.toggleInputMuted,
  }
}

const selectDeviceNotice = (s: RoomSnapshot) => ({ deviceNotice: s.perform.deviceNotice ?? null })

/** 오디오 장치 분실 뒤 자동 재시작 안내(없으면 null) — DeviceNoticeBanner */
export function useDeviceNotice(): string | null {
  const { store } = useRoomRuntime()
  return useRoomSelector(store, selectDeviceNotice).deviceNotice
}

const selectAudioFallback = (s: RoomSnapshot) => ({ notice: s.derived.isPerforming ? s.local.audioFallbackNotice : null })

/** 저장된 장치가 없어 기본 장치로 시작했다는 알림(연주 중일 때만, 없으면 null)과 닫기 — AudioFallbackBanner (P2-27) */
export function useAudioFallbackNotice(): { notice: string | null; dismiss: () => void } {
  const { store } = useRoomRuntime()
  const { notice } = useRoomSelector(store, selectAudioFallback)
  return { notice, dismiss: () => store.patch('local', { audioFallbackNotice: null }) }
}

const selectSessionEnded = (s: RoomSnapshot) => ({ cause: s.local.sessionEnded })

/** 로그인이 없어지거나 바뀌어 방에서 나왔다는 안내(없으면 null)와 닫기 — SessionEndedNotice (P2-34 ⑤) */
export function useSessionEndedNotice(): { cause: 'signed-out' | 'switched' | null; dismiss: () => void } {
  const { store } = useRoomRuntime()
  const { cause } = useRoomSelector(store, selectSessionEnded)
  return { cause, dismiss: () => store.patch('local', { sessionEnded: null }) }
}

/** 공유 메트로놈과 내 클릭 볼륨 */
export function useRoomMetronome() {
  const { store, actions } = useRoomRuntime()
  const m = useRoomSelector(store, selectMetronome)
  // 같은 값이면 저장소를 건드리지 않는다(다시 그리지 않게). 효과에서 부르므로 참조를 고정한다
  const setMetronomeDraft = useCallback(
    (bpm: number, beats: number, beatUnit: MetronomeBeatUnit = 4) =>
      store.patch('local', (l) =>
        l.metronomeDraft?.bpm === bpm && l.metronomeDraft.beats === beats && (l.metronomeDraft.beatUnit ?? 4) === beatUnit
          ? {}
          : { metronomeDraft: { bpm, beats, beatUnit } },
      ),
    [store],
  )
  return {
    ...m,
    setHostMetronome: actions.setHostMetronome,
    setHostMetronomePlan: actions.setHostMetronomePlan,
    setMetronomeVolume: actions.setMetronomeVolume,
    setMetronomeSound: actions.setMetronomeSound,
    setMetronomeDraft,
  }
}

const selectBacking = (s: RoomSnapshot) => ({
  view: s.perform.backing ?? null,
  performerIds: Object.keys(s.derived.peerInstruments).join(','),
  /** 연주자(나 포함) — 준비 표시의 이름에 쓴다. 연주자가 바뀔 때만 새 참조 */
  performers: s.derived.peerInstruments,
  selfId: s.connection.clientId,
})

/**
 * 음원 함께 재생(P2-38)의 서버 상태·적재·오류와 명령. 화면은 파생값까지 주는 `hooks/useBackingControls`를 쓴다.
 * 재생 위치·동기(500ms마다 바뀜)는 `useRoomEngineStats`로 따로 구독한다
 */
export function useRoomBacking() {
  const { store, actions } = useRoomRuntime()
  return { ...useRoomSelector(store, selectBacking), commands: actions.backing }
}

const selectPa = (s: RoomSnapshot) => s.pa

/** 관객 PA(P2-30)의 값(`pa` 슬라이스)과 조작 — 데스크톱 앱 합주실의 관객 PA 탭. 웹은 조작이 null이고 권한(`canControl`)도 늘 false다 */
export function useRoomPa() {
  const { store, actions } = useRoomRuntime()
  return { pa: useRoomSelector(store, selectPa), commands: actions.pa }
}

/**
 * 주기적으로 바뀌는 측정값(엔진 통계 500ms, 레벨 미터 수십 ms, 회선 통계 2s).
 * 필요한 키만 넘기면 그 값이 바뀔 때만 다시 그린다. 키를 안 넘기면 전부.
 */
export function useRoomTelemetry<K extends keyof RoomTelemetry>(...keys: K[]): Pick<RoomTelemetry, K> {
  const { store } = useRoomRuntime()
  // 키 목록이 같으면 같은 선택자를 쓴다(useRoomSelector의 캐시 키). 키가 바뀌면 새 선택자로 다시 고른다
  const keyList = keys.join(',')
  const selector = useMemo(() => {
    const picked = keyList ? (keyList.split(',') as K[]) : []
    return (s: RoomSnapshot): Pick<RoomTelemetry, K> => {
      const all = telemetryOf(s)
      if (picked.length === 0) return all
      const out = {} as Pick<RoomTelemetry, K>
      for (const k of picked) out[k] = all[k]
      return out
    }
  }, [keyList])
  return useRoomSelector(store, selector)
}

/**
 * 스토어의 레벨 값 하나(read — 0~1, 없으면 null)가 바뀔 때마다 paint를 부른다. React 상태를 거치지 않으므로 레벨이 바뀌어도
 * 아무것도 다시 그리지 않는다. 값이 null인 동안은 그리지 않는다. read·paint는 참조가 고정된 함수여야 한다.
 */
function useLevelPaint(read: (s: RoomSnapshot) => number | null, paint: (level: number) => void): void {
  const { store } = useRoomRuntime()
  useEffect(() => {
    let last: number | null = null
    const apply = () => {
      const level = read(store.getSnapshot())
      if (level === null || level === last) return
      const rise = last !== null && level > last // 오른 값은 모으지 않고 바로 그린다
      last = level
      queueLevelPaint(apply, () => paint(level), rise)
    }
    apply()
    const unsubscribe = store.subscribe(apply)
    return () => {
      unsubscribe()
      dropLevelPaint(apply)
    }
  }, [store, read, paint])
}

/**
 * 레벨 미터용: 그 연주자(peerId — null이면 전체 출력)의 레벨(0~1)이 바뀔 때마다 paint를 부른다. React 상태를 거치지 않으므로
 * 레벨이 바뀌어도 아무것도 다시 그리지 않는다(kit Meter의 ref.set에 잇는다). paint는 useCallback 등으로 고정한 함수를 넘긴다.
 */
export function useRoomLevel(peerId: string | null, paint: (level: number) => void): void {
  const read = useCallback(
    ({ derived }: RoomSnapshot) => (peerId === null ? derived.masterLevel : (derived.audioLevels[peerId] ?? 0)) / 100,
    [peerId],
  )
  useLevelPaint(read, paint)
}

const selectHasPaLevel = (s: RoomSnapshot) => s.perform.stats != null
const readPaLevel = (s: RoomSnapshot) => (s.perform.stats ? Math.min(1, s.perform.stats.paLevel) : null)

/** 엔진이 방송 믹스 레벨(`EngineStats.paLevel`)을 주고 있는가(연주 중) — 값이 바뀌어도 다시 그리지 않는다 */
export function useHasRoomPaLevel(): boolean {
  return useRoomSelector(useRoomRuntime().store, selectHasPaLevel)
}

/** 관객 PA 탭의 방송 레벨 막대용: 엔진의 방송 믹스 레벨(0~1)이 바뀔 때마다 paint를 부른다(`useRoomLevel`과 같은 방식 — 리렌더 없음) */
export function useRoomPaLevel(paint: (level: number) => void): void {
  useLevelPaint(readPaLevel, paint)
}

const selectHasPerformerLevels = (s: RoomSnapshot) => s.levels.performerLevels !== null

/** 관람 연결로 연주자별 레벨(P2-32)이 오고 있는가 — 아니면 막대 자리를 그리지 않는다 */
export function useHasPerformerLevels(): boolean {
  return useRoomSelector(useRoomRuntime().store, selectHasPerformerLevels)
}

/**
 * 연주자별 레벨 막대용(P2-32): 관람 연결로 받은 그 연주자의 레벨(0~1, 관객에게 들리는 크기)이 바뀔 때마다 paint를 부른다.
 * `useRoomLevel`과 같은 방식이다(리렌더 없음). 값이 없으면 0
 */
export function useRoomPerformerLevel(peerId: string, paint: (level: number) => void): void {
  const read = useCallback((s: RoomSnapshot) => s.levels.performerLevels?.[peerId] ?? 0, [peerId])
  useLevelPaint(read, paint)
}

/**
 * 엔진 통계(500ms)에서 필요한 조각만 구독한다. 고른 값이 얕은 비교로 같으면(예: 녹음 안 할 때 recording=null,
 * 메트로놈 동기·지연 보정값) 통계 틱이 와도 다시 그리지 않는다. pick은 모듈 수준 함수처럼 고정된 참조를 넘긴다.
 */
export function useRoomEngineStats<T>(pick: (stats: EngineStats | null) => T): T {
  const { store } = useRoomRuntime()
  const selector = useMemo(() => (s: RoomSnapshot) => pick(s.perform.stats), [pick])
  return useRoomSelector(store, selector)
}

/** 한 연주자의 통계를 고를 때 같이 보는 내 엔진 값(그 연주자와의 연결 표시에 드는 것만) */
export interface PeerEngineContext {
  /** 릴레이 등록 상태(서버 경유 안내) */
  relay: RelayStats | null
  /** 마지막 engine_set_relay 실패 사유(없으면 null) */
  relayError: string | null
  /** 내 송신 프레임(ms). 통계가 아직 없으면 null */
  txFrameMs: number | null
  /** 내 출력 리샘플러 지연(ms, 입→귀 추정의 한 항). 출력 장치가 48kHz면 0 */
  outResampleDelayMs: number
}

const peerEngineContextOf = (s: RoomSnapshot): PeerEngineContext => ({
  relay: s.perform.stats?.relay ?? null,
  relayError: s.derived.relayError,
  txFrameMs: s.perform.stats?.txFrameMs ?? null,
  outResampleDelayMs: s.perform.stats?.resampler?.outDelayMs ?? 0,
})

const sameEngineContext = (a: PeerEngineContext, b: PeerEngineContext) =>
  a.relay === b.relay && a.relayError === b.relayError && a.txFrameMs === b.txFrameMs && a.outResampleDelayMs === b.outResampleDelayMs

/**
 * 한 연주자의 엔진 통계(500ms)에서 필요한 조각만 구독한다. 고른 값이 얕은 비교로 같으면 통계 틱이 와도 다시 그리지 않는다 —
 * 화면에 보이는 글자처럼 표시 그대로의 값을 고르면 그 글자가 바뀔 때만 다시 그린다. pick은 모듈 수준 함수처럼 고정된 참조를 넘긴다.
 * peerId가 null이면(연주 중이 아니라 그 연주자의 통계를 쓰지 않을 때) 통계 없이(undefined) 고른다.
 *
 * 스토어는 통계와 무관한 일(채팅·메트로놈 등)로도 바뀐다. 그 연주자의 통계와 내 엔진 값이 앞과 같으면 pick을 다시 부르지 않고
 * 앞 결과를 돌려준다(한 칸 메모 — 리뷰 #384 L3).
 */
export function useRoomPeerStats<T>(peerId: string | null, pick: (stats: PeerStats | undefined, engine: PeerEngineContext) => T): T {
  const { store } = useRoomRuntime()
  const selector = useMemo(() => peerStatsSelector(peerId, pick), [peerId, pick])
  return useRoomSelector(store, selector)
}

/** `useRoomPeerStats`의 선택자: 그 연주자의 통계·내 엔진 값이 앞과 같으면 앞 결과를 돌려준다(한 칸 메모) */
function peerStatsSelector<T>(peerId: string | null, pick: (stats: PeerStats | undefined, engine: PeerEngineContext) => T) {
  let last: { stats: PeerStats | undefined; engine: PeerEngineContext; picked: T } | null = null
  return (s: RoomSnapshot): T => {
    const stats = peerId === null ? undefined : s.derived.peerEngineStats[peerId]
    const engine = peerEngineContextOf(s)
    if (last === null || last.stats !== stats || !sameEngineContext(last.engine, engine)) last = { stats, engine, picked: pick(stats, engine) }
    return last.picked
  }
}

/** 관람 수신·개인 믹서: 표시용 연결 상태, 수신 스트림, 믹서 설정·마스터 */
export function useRoomMixer() {
  const { store, actions } = useRoomRuntime()
  const m = useRoomSelector(store, selectMixer)
  return {
    ...m,
    setMixVolume: actions.setMixVolume,
    setMixPan: actions.setMixPan,
    setMixMuted: actions.setMixMuted,
    setMasterVolume: actions.setMasterVolume,
    toggleMasterMute: actions.toggleMasterMute,
    setMasterPan: actions.setMasterPan,
    resumeAllAudioContexts: actions.resumeAllAudioContexts,
  }
}

export function useRoomChat() {
  const { store, actions } = useRoomRuntime()
  const c = useRoomSelector(store, selectChat)
  return { ...c, sendChatMessage: actions.sendChatMessage }
}

/** 연주 참여·악기 변경 요청 (방장 승인 흐름) */
export function useRoomRequests() {
  const { store, actions } = useRoomRuntime()
  const r = useRoomSelector(store, selectRequests)
  return {
    ...r,
    dismissRequestNotice: actions.dismissRequestNotice,
    approveRequest: actions.approveRequest,
    rejectRequest: actions.rejectRequest,
    requestPerform: actions.requestPerform,
    cancelRequest: actions.cancelRequest,
    dismissRejection: actions.dismissRejection,
    demotePerformer: actions.demotePerformer,
    dismissHostActionError: actions.dismissHostActionError,
    approveInstrumentChange: actions.approveInstrumentChange,
    rejectInstrumentChange: actions.rejectInstrumentChange,
    requestInstrumentChange: actions.requestInstrumentChange,
    cancelInstrumentChangeRequest: actions.cancelInstrumentChangeRequest,
  }
}

/** 브라우저 녹음 목록과 삭제만. 녹음 시간(1s 틱)이 바뀌어도 다시 그리지 않는다 */
export function useRoomRecordings() {
  const { store, actions } = useRoomRuntime()
  const recordings = useRoomSelector(store, selectRecordings)
  return { recordings, deleteRecording: actions.deleteRecording, markRecordingDownloaded: actions.markRecordingDownloaded }
}

const selectUndownloadedCount = (s: RoomSnapshot) =>
  s.recording.recordings.filter((r) => !r.downloaded).length + (s.recording.isRecording ? 1 : 0)

/**
 * 이 페이지 메모리에만 있고 아직 내려받지 않은 녹음 수 — 녹음 중인 것도 1개로 센다(로그아웃 확인, P2-34 ③·#293 리뷰 L-1).
 * 로그아웃하면 이 녹음은 지워진다(RoomProvider onIdentityLost). 엔진 녹음은 디스크에 바로 저장되므로 셀 것이 없다
 */
export function useUndownloadedRecordingCount(): number {
  const { store } = useRoomRuntime()
  return useRoomSelector(store, selectUndownloadedCount)
}

/** 브라우저 녹음(MediaRecorder): 상태·목록·시간. 녹음 중에는 1초마다 다시 그린다 — 목록만 필요하면 useRoomRecordings */
export function useRoomRecording() {
  const { store, actions } = useRoomRuntime()
  const r = useRoomSelector(store, selectRecording)
  return { ...r, startRecording: actions.startRecording, stopRecording: actions.stopRecording, deleteRecording: actions.deleteRecording }
}

/**
 * 시그널링 재연결 안내 띠 (P1-15b). 연결 상태·방 id·엔진 단계에서 고른 값 두 개만 구독하므로 통계·레벨 틱에는 다시 그리지 않고,
 * 띠 상태가 바뀔 때만 다시 그린다.
 */
export function useReconnectBanner() {
  const { store, actions } = useRoomRuntime()
  const banner = useRoomSelector(store, selectReconnectBanner)
  return { ...banner, reenterRoom: actions.reenterRoom }
}

/** 미니 플레이어 (합주실에서 다른 화면으로 이동했을 때) */
export function useMiniPlayer() {
  const { store, actions } = useRoomRuntime()
  const isMiniPlayerMode = useRoomSelector(store, selectMiniPlayer)
  return {
    isMiniPlayerMode,
    enterMiniPlayerMode: actions.enterMiniPlayerMode,
    exitMiniPlayerMode: actions.exitMiniPlayerMode,
    returnToRoom: actions.returnToRoom,
    clearMiniPlayerMode: actions.clearMiniPlayerMode,
  }
}
