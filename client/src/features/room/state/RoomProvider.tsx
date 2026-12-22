/**
 * 합주실 디스패처·조립자 (docs/frontend-architecture.md 4절, ADR D3).
 *
 * 상태는 RoomSessionStore(React 밖)에 있고 화면은 roomHooks의 선택자 훅으로 필요한 조각만 구독한다.
 * 이 컴포넌트가 하는 일:
 * - 시그널링 WS(useSignaling), 엔진 세션(native/PerformSession ← useNativeSession, 스토어에 미러),
 *   브라우저 미디어(useViewerAudio 관람 수신·useWebAudioMixer 웹 믹서·useRecording 녹음), 관람자 방송(native/mixBridge)을 소유
 * - 입장·재입장·재연결의 상태와 명령은 JoinLifecycle(React 밖, state/joinLifecycle)이 갖는다 — 여기서는 만들어 host를 잇기만 한다
 * - 메시지: 내 메아리 무시 → 방 사라짐 확인의 답(JoinLifecycle) → 엔진 세션 → reduceRoomSignal(순수) → store.update + effects 실행
 * - 명령(입장·퇴장·연주·요청·믹서…)을 한 번 만들어 컨텍스트로 내보낸다(참조가 바뀌지 않아 리렌더를 퍼뜨리지 않는다)
 * - 연주 상태에 따른 엔진 적용(웹 믹서 → 엔진 게인, 모니터, 메트로놈 볼륨)과 방송 시작·정지
 *
 * 결정사항(docs/overhaul/native-engine-design.md): 연주자는 앱 전용, 웹은 관람만. 앱 연주자끼리는 WebRTC를 쓰지 않는다.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isSigningOutHere, useAuth } from '../../auth'
import { useAudioSettings } from '../../settings'
import { forgetAllRoomPasswords, forgetRoomPassword } from '../../rooms'
import { useNativeSession } from '../../../native/useNativeSession'
import { metronomeErrorFromCode } from '../../../native/metronomeLogic'
import type { MixBroadcasterApi, PerformSessionApi } from '../../../native/idleSession'
import { createMixBridge } from '../../../native/runtimeLoader'
import { isBackingSignal, isEngineDescriptorErrorCode } from '../../../native/performSignals'
import {
  MAX_PERFORMERS,
  engineErrorMessage,
  engineSetMasterGain,
  engineSetMonitor,
  isNativeApp,
} from '../../../native/engineApi'
import { setUpdaterInRoom } from '../../../native/updaterGate'
import { appendChat, makeChatId } from './chatModel'
import { createJoinLifecycle } from './joinLifecycle'
import { performRequestReducer, rejectReasonPayload, type PerformRequestAction } from './performRequestState'
import { RoomRuntimeContext, type RoomActions, type RoomRuntime } from './roomHooks'
import { initialRoomState, RoomSessionStore, type RoomSnapshot } from './roomSessionStore'
import { reduceRoomSignal, type RoomEffect } from './signalReducer'
import { useRecording, type RecordingSource } from './useRecording'
import { useRoomSelector } from './useRoomSelector'
import { useSignaling, type Signaling, type SignalPayload } from './useSignaling'
import { useViewerAudio } from './useViewerAudio'
import { useWebAudioMixer } from './useWebAudioMixer'

const BROADCAST_RESYNC_MS = 5000

/**
 * 내 클릭 설정 저장값(볼륨·뮤트·소리·첫 박 강조, 데스크톱 전용 지연 모듈) — 웹 첫 화면 묶음에 싣지 않으려고 데스크톱 앱에서만
 * 동적 import한다(PR #296 리뷰 M-1). 클릭을 고르는 칸은 연주자 화면(지연 묶음)에만 있다
 */
const loadMetronomePrefs = () => import('../../../native/metronomePrefs')

/** 엔진에 붙은 피어 id 목록(문자열) — 통계 틱마다 바뀌는 레벨 값이 아니라 피어 구성이 바뀔 때만 달라진다 */
const enginePeerIdsOf = (s: RoomSnapshot) => (s.perform.stats?.peers ?? []).map((p) => p.peerId).join(',')

const selectProviderView = (s: RoomSnapshot) => ({
  /** 엔진 세션 단계 (스토어 미러가 유일한 원천) */
  phase: s.perform.phase,
  enginePeerIds: enginePeerIdsOf(s),
  currentRoomId: s.connection.currentRoomId,
  isBroadcaster: s.derived.isBroadcaster,
  viewers: s.derived.viewers,
  mixSettingsMap: s.mixer.mixSettingsMap,
  masterVolume: s.mixer.masterVolume,
  masterMuted: s.mixer.masterMuted,
})

/** 명령·부수효과·JoinLifecycle이 부를 때 읽는 최신 의존성 (매 렌더 채운다) */
interface ProviderDeps extends Pick<Signaling, 'send' | 'isOpen' | 'clientIdRef' | 'hasAnonResume'> {
  restartSignaling: Signaling['restart']
  session: PerformSessionApi
  viewer: ReturnType<typeof useViewerAudio>
  mixer: ReturnType<typeof useWebAudioMixer>
  recording: ReturnType<typeof useRecording>
  broadcaster: MixBroadcasterApi
  /** 화면에 마지막으로 그려진 방송 담당 여부 */
  isBroadcaster: boolean
}

export function RoomProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const audioSettings = useAudioSettings()
  const audioSettingsRef = useRef(audioSettings)
  audioSettingsRef.current = audioSettings
  const userIdRef = useRef(user?.id)
  userIdRef.current = user?.id

  // 게스트 닉네임은 세션 동안 고정
  const [guestSuffix] = useState(() => Math.random().toString(36).slice(2, 6))
  const nickname: string = user?.user_metadata?.nickname || `Guest${guestSuffix}`

  // 클릭 볼륨·뮤트·소리·첫 박 강조는 사용자별로 로컬에 저장해 방을 다시 들어와도 유지한다(PR #36 L5, P2-31). 기본값으로 시작하고
  // 데스크톱 앱에서만 아래 시작 효과가 저장값을 지연 모듈(metronomePrefs)로 읽어 맞춘다(첫 화면 JS, PR #296 리뷰 M-1)
  const [store] = useState(() => {
    const base = initialRoomState()
    return new RoomSessionStore({ ...base, connection: { ...base.connection, nickname } })
  })
  useLayoutEffect(() => {
    store.patch('connection', { nickname })
  }, [store, nickname])

  /** 녹음이 엔진 믹스를 쓰는 중인지 (엔진 정지 시 녹음도 멈춘다: M4) */
  const recordingFromEngineRef = useRef(false)

  // 명령·부수효과·JoinLifecycle이 쓰는 최신 의존성 — 아래에서 만든 뒤 매 렌더 채운다(부르는 때는 모두 그 뒤다)
  const depsRef = useRef<ProviderDeps | null>(null)
  const deps = () => depsRef.current!

  // 입장·재입장·재연결 (state/joinLifecycle, #308 H3). host는 부를 때의 최신 의존성을 읽는다
  const [lifecycle] = useState(() => createJoinLifecycle(store, {
    send: (p) => deps().send(p),
    isOpen: () => deps().isOpen(),
    restartSignaling: () => deps().restartSignaling(),
    userId: () => userIdRef.current ?? null,
    canResume: () => !!userIdRef.current || deps().hasAnonResume(),
    wasBroadcaster: () => deps().isBroadcaster,
    session: () => deps().session,
    stopBroadcast: () => deps().broadcaster.stop(),
    closeViewers: () => deps().viewer.closeAll(),
    hasViewer: () => deps().viewer.hasAny(),
    resetRoomMedia: () => {
      deps().mixer.reset()
      deps().recording.stopRecording()
    },
  }))

  // 메시지 핸들러는 ref로 넘겨 WS 재연결 없이 최신 클로저를 쓴다
  const onMessageRef = useRef<(p: SignalPayload) => void>(() => {})

  const { send, clientIdRef, isOpen, restart: restartSignaling, hasAnonResume } = useSignaling({
    onReady: (id, resumed) => lifecycle.ready(id, resumed),
    onMessage: (p) => onMessageRef.current(p),
    onClosed: () => lifecycle.closed(),
    onGaveUp: () => lifecycle.gaveUp(),
    onIdentityLost: (cause) => {
      const wasInRoom = store.getSnapshot().connection.currentRoomId !== null
      lifecycle.leave()
      // 기억한 방 비밀번호는 그 계정의 것이다(P2-34 ③) — 어느 경로의 로그아웃·계정 전환이든 지운다(퇴장이 메모리 사본도 비운다)
      forgetAllRoomPasswords()
      // 메모리 녹음도 그 계정의 것이다(#293 리뷰 M-1) — 방 안이든 밖이든 비운다. 보통 퇴장(leaveRoom)은 목록을 남긴다
      deps().recording.discardAll()
      // 왜 나왔는지 알린다(P2-34 ⑤) — 로그인 만료·다른 탭의 로그아웃·계정 전환. 이 탭에서 고른 로그아웃은 사용자가 이미 안다
      if (wasInRoom && !(cause === 'signed-out' && isSigningOutHere())) store.patch('local', { sessionEnded: cause })
    },
    isInRoom: () => store.getSnapshot().connection.currentRoomId !== null,
    getJoinMessage: () => lifecycle.joinMessage(false),
    getRoomId: () => store.getSnapshot().connection.currentRoomId,
  }, store)

  // --- 연주 세션 (엔진) ---
  const { session } = useNativeSession({
    send,
    getSelfId: () => clientIdRef.current,
    getRoomId: () => store.getSnapshot().connection.currentRoomId,
    getOtherPerformers: () => Object.keys(store.getSnapshot().roster).filter((id) => id !== clientIdRef.current),
    backing: {
      getUserId: () => userIdRef.current ?? null,
      http: () => import('../backingApi').then((m) => m.backingApi),
    },
  })
  // 엔진 세션 상태를 스토어에 미러 (화면과 Provider 모두 스토어에서 읽는다)
  useEffect(() => {
    store.update({ perform: session.getState() })
    return session.subscribe((p) => store.update({ perform: p }))
  }, [store, session])

  // Provider가 쓰는 조각. 엔진 통계 틱(레벨만 바뀜)에는 값이 그대로라 Provider도 다시 그리지 않는다
  const view = useRoomSelector(store, selectProviderView)
  const { phase, enginePeerIds } = view
  const running = phase === 'running'

  // 연주 세션이 돌면 설정 화면의 테스트를 막는다
  const { setEngineInUse } = audioSettings
  useEffect(() => {
    setEngineInUse(phase !== 'idle')
  }, [phase, setEngineInUse])

  // 연주가 끝나면(직접 중단·엔진 정지·포기) 내 악기 변경 요청 상태를 비운다. 서버도 stop-performing에서 그 요청을 지운다 —
  // 남겨 두면 다시 연주를 시작했을 때 이미 없는 요청이 "변경 요청 중"으로 보인다(시그널링 상태 점검)
  useEffect(() => {
    if (phase !== 'idle') return
    const r = store.getSnapshot().requests
    if (r.myInstrumentChangeStatus !== 'none' || r.myNewInstrument !== null) {
      store.patch('requests', { myInstrumentChangeStatus: 'none', myNewInstrument: null })
    }
  }, [phase, store])

  // 연주가 시작되면(어느 경로든 — 연주 참여·승인 뒤 자동 시작·엔진 재시작) 내 참여 요청 상태를 비운다. 서버도 start-performing
  // 성공 때 내 대기 중 요청을 지운다(free_join에서 요청 뒤 바로 시작). 남겨 두면 연주를 멈췄을 때 서버에 없는 요청이
  // "방장 승인 대기 중"으로 보인다 (#199 리뷰 L-1)
  useEffect(() => {
    if (phase !== 'running') return
    const perform = store.getSnapshot().requests.perform
    if (perform.myStatus !== 'none' || perform.requestOutstanding) {
      store.patch('requests', (r) => ({ perform: performRequestReducer(r.perform, { type: 'started' }) }))
    }
  }, [phase, store])

  // 악기 변경 결과 표시 타이머
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([])
  useEffect(() => {
    const timers = timersRef.current
    return () => timers.forEach(clearTimeout)
  }, [])

  // --- 브라우저 미디어 ---
  const viewer = useViewerAudio({
    send,
    isAllowedSender: (peerId) => peerId in store.getSnapshot().roster,
    store,
  })
  const mixer = useWebAudioMixer(store)

  // 엔진 믹스 소스·관람 방송: 데스크톱 앱만 진짜(지연 로드된 엔진 런타임), 웹은 열리지 않는 빈 것 (native/runtimeLoader)
  const [{ mixSource, broadcaster }] = useState(() =>
    createMixBridge(send, (n) => store.patch('local', { broadcastViewerCount: n })),
  )

  const resolveRecordingSource = async (): Promise<RecordingSource | null> => {
    if (session.getState().phase === 'running') {
      const lease = await mixSource.acquire()
      recordingFromEngineRef.current = true
      return {
        stream: lease.stream,
        release: () => {
          recordingFromEngineRef.current = false
          lease.release()
        },
      }
    }
    recordingFromEngineRef.current = false
    const stream = mixer.getRecordingStream()
    return stream ? { stream } : null
  }
  const recording = useRecording(resolveRecordingSource, store)

  // 엔진이 멈추면(정지/거부/재시작) 믹스 구독을 무효화하고 그 믹스로 녹음 중이면 녹음을 끝낸다 (M4)
  const { stopRecording } = recording
  useEffect(() => {
    if (running) return
    if (recordingFromEngineRef.current) stopRecording()
    mixSource.invalidate()
  }, [running, stopRecording, mixSource])

  // 방에 있는 동안(엔진 시작 전 대기 포함)은 앱 업데이트 설치를 보류한다 (native/updaterGate → updater)
  useEffect(() => {
    setUpdaterInRoom(view.currentRoomId !== null)
  }, [view.currentRoomId])

  // 명령과 부수효과가 쓰는 최신 의존성 (명령 객체는 한 번만 만든다)
  depsRef.current = { session, viewer, mixer, recording, send, isOpen, clientIdRef, restartSignaling, hasAnonResume, broadcaster, isBroadcaster: view.isBroadcaster }

  // password-busy 자동 재입장 예약을 지운다(언마운트 뒤 join을 보내지 않게)
  useEffect(() => () => lifecycle.dispose(), [lifecycle])

  const [actions] = useState<RoomActions>(() => {
    const d = deps
    const conn = () => store.getSnapshot().connection
    const setLocalError = (localError: string | null) => store.patch('local', { localError })
    const reduceRequests = (action: PerformRequestAction) =>
      store.patch('requests', (r) => ({ perform: performRequestReducer(r.perform, action) }))
    const leaveRoom = () => lifecycle.leave()

    const startPerforming = async (instrument: string): Promise<boolean> => {
      const { session: s, clientIdRef: idRef } = d()
      setLocalError(null)
      s.clearError()
      if (!isNativeApp()) {
        setLocalError('연주는 데스크톱 앱에서만 할 수 있습니다.')
        return false
      }
      const selfId = idRef.current
      if (!selfId || !conn().currentRoomId) {
        setLocalError('합주실에 연결되지 않았습니다.')
        return false
      }
      const others = Object.keys(store.getSnapshot().roster).filter((id) => id !== selfId)
      if (others.length >= MAX_PERFORMERS) {
        setLocalError(`연주자는 최대 ${MAX_PERFORMERS}명까지 참여할 수 있습니다.`)
        return false
      }
      const settings = audioSettingsRef.current
      // 저장된 장치·드라이버가 이 PC에 없으면 이번 실행만 기본 장치로(P2-27). 저장된 설정은 바꾸지 않는다.
      // 시작 전 검증은 이번 실행 설정으로 한다(prepareRunConfig가 폴백 적용 뒤 검증 — 저장값 검증을 먼저 하면 폴백으로 풀릴 문제에서 막힌다, #251 리뷰 Low-4)
      const run = await settings.prepareRunConfig()
      if (run.issues.length > 0) {
        setLocalError(`오디오 설정 오류: ${run.issues[0].message}`)
        return false
      }
      // 테스트 모니터가 시작 중이어도 끝난 뒤 정지된다 (L8)
      await settings.stopTest()
      const ok = await s.start({
        instrument,
        config: run.config,
        nickname: conn().nickname,
        isHost: conn().isRoomHost,
      })
      if (ok) {
        // 연주자는 관람 수신을 하지 않는다
        d().viewer.closeAll()
        reduceRequests({ type: 'started' })
        // 같은 폴백은 합주실 입장마다 한 번 알린다(연주를 멈췄다 다시 시작하면 다시 띄우지 않는다) — 알릴 것이 없으면 지난 알림도 지운다
        store.patch('local', { audioFallbackNotice: lifecycle.fallbackNoticeOnce(run.notice) })
      }
      return ok
    }

    return {
      joinRoom: (roomId, isHost, password) => lifecycle.join(roomId, isHost, password),
      submitRoomPassword: (password) => lifecycle.submitPassword(password),
      retryJoin: () => lifecycle.retryJoin(),
      leaveRoom,
      confirmRoomGone: (roomId) => lifecycle.confirmGone(roomId),
      /** 방 밖에서 시그널링 연결이 없으면 다시 연다 (연결(시도)이 살아 있으면 아무것도 하지 않는다) */
      ensureSignaling: () => {
        if (conn().currentRoomId) return
        d().restartSignaling()
      },
      reenterRoom: () => lifecycle.reenter(),

      startPerforming,
      stopPerforming: async () => {
        lifecycle.dropBroadcastHold()
        broadcaster.stop()
        await d().session.stop({ notify: true })
      },
      setMonitor: (enabled, gain) => {
        const g = Math.max(0, Math.min(1, gain))
        store.patch('local', { isMonitoringEnabled: enabled, monitorGain: g })
        if (d().session.getState().phase === 'running') {
          engineSetMonitor(enabled, g).catch((err) => console.warn('[Native] 모니터 설정 실패:', engineErrorMessage(err)))
        }
      },
      toggleInputMuted: () => {
        const s = d().session
        s.setInputMuted(!s.getState().inputMuted)
      },

      setHostMetronome: (on, bpm, beatsPerBar, bars, beatUnit) => d().session.setHostMetronome(on, bpm, beatsPerBar, bars, beatUnit),
      setHostMetronomePlan: (on, bpm, beatsPerBar, bars, beatUnit) => d().session.setHostMetronomePlan(on, bpm, beatsPerBar, bars, beatUnit),
      // 내 클릭 볼륨·소리(나만): 화면 상태는 바로(슬라이더가 끊기지 않게), 엔진 적용·저장은 데스크톱 앱에서만 지연 모듈로
      setMetronomeVolume: (volume, muted) => {
        const v = Math.max(0, Math.min(1, volume))
        store.patch('local', { metronomeVolume: v, metronomeMuted: muted })
        const userId = userIdRef.current
        if (isNativeApp()) void loadMetronomePrefs().then((m) => m.chooseMetronomeGain(userId, { volume: v, muted }))
      },
      setMetronomeSound: (sound, accent) => {
        store.patch('local', { metronomeSound: sound, metronomeAccent: accent })
        const userId = userIdRef.current
        if (isNativeApp()) void loadMetronomePrefs().then((m) => m.chooseMetronomeSound(userId, { sound, accent }))
      },

      backing: () => d().session.backing,

      setMixVolume: (peerId, volume) => d().mixer.setMixVolume(peerId, volume),
      setMixPan: (peerId, pan) => d().mixer.setMixPan(peerId, pan),
      setMixMuted: (peerId, muted) => d().mixer.setMixMuted(peerId, muted),
      setMasterVolume: (volume) => d().mixer.setMasterVolume(volume),
      toggleMasterMute: () => d().mixer.toggleMasterMute(),
      setMasterPan: (pan) => d().mixer.setMasterPan(pan),
      resumeAllAudioContexts: () => {
        d().mixer.resume()
        mixSource.resume()
      },

      sendChatMessage: (message) => {
        const text = message.trim()
        if (!text || !d().isOpen()) return
        const timestamp = Date.now()
        const name = conn().nickname
        d().send({ type: 'chat', message: text, nickname: name, timestamp })
        const me = d().clientIdRef.current ?? 'me'
        store.update((st) => ({ chat: appendChat(st.chat, { id: makeChatId(me, timestamp), peerId: me, nickname: name, message: text, timestamp }) }))
      },

      dismissRequestNotice: () => reduceRequests({ type: 'dismiss-notice' }),
      approveRequest: (targetId) => {
        if (!d().isOpen()) return
        d().send({ type: 'approve-perform', targetId })
        reduceRequests({ type: 'resolved', targetId })
      },
      rejectRequest: (targetId, reason) => {
        if (!d().isOpen()) return
        d().send({ type: 'reject-perform', targetId, ...rejectReasonPayload(reason) })
        reduceRequests({ type: 'resolved', targetId })
      },
      requestPerform: (instrument) => {
        if (!d().isOpen()) return
        d().send({ type: 'request-perform', instrument })
        reduceRequests({ type: 'requested', instrument })
      },
      cancelRequest: () => {
        if (d().isOpen()) d().send({ type: 'cancel-perform-request' })
        reduceRequests({ type: 'cancelled' })
      },
      dismissRejection: () => reduceRequests({ type: 'cancelled' }),
      /** 방장: 연주자를 관람자로 내린다(P2-9). 화면 반영은 서버의 performer-updated로 한다 */
      demotePerformer: (targetId) => {
        if (!d().isOpen()) return
        d().send({ type: 'demote-performer', targetId })
        if (store.getSnapshot().requests.hostActionError) store.patch('requests', { hostActionError: null })
      },
      dismissHostActionError: () => store.patch('requests', { hostActionError: null }),
      approveInstrumentChange: (targetId) => {
        if (!d().isOpen()) return
        d().send({ type: 'approve-instrument-change', targetId })
        store.patch('requests', (r) => ({ pendingInstrumentChanges: r.pendingInstrumentChanges.filter((x) => x.oderId !== targetId) }))
      },
      rejectInstrumentChange: (targetId, reason) => {
        if (!d().isOpen()) return
        d().send({ type: 'reject-instrument-change', targetId, ...rejectReasonPayload(reason) })
        store.patch('requests', (r) => ({ pendingInstrumentChanges: r.pendingInstrumentChanges.filter((x) => x.oderId !== targetId) }))
      },
      requestInstrumentChange: (newInstrument) => {
        if (!d().isOpen()) return
        d().send({ type: 'request-instrument-change', newInstrument })
        store.patch('requests', { myNewInstrument: newInstrument })
      },
      cancelInstrumentChangeRequest: () => {
        if (d().isOpen()) d().send({ type: 'cancel-instrument-change-request' })
        store.patch('requests', { myInstrumentChangeStatus: 'none', myNewInstrument: null })
      },

      startRecording: () => void d().recording.startRecording(),
      stopRecording: () => d().recording.stopRecording(),
      deleteRecording: (id) => d().recording.deleteRecording(id),
      markRecordingDownloaded: (id) => d().recording.markDownloaded(id),

      enterMiniPlayerMode: () => {
        if (!conn().currentRoomId) return
        store.patch('miniPlayer', { active: true })
      },
      exitMiniPlayerMode: leaveRoom,
      // 여기서 숨기지 않는다: 합주실 화면이 실제로 뜰 때 그 화면이 clearMiniPlayerMode로 숨긴다.
      // 이동이 다른 이동에 덮여 합주실이 안 떠도 세션만 남고 미니 플레이어가 사라지지 않게
      returnToRoom: () => conn().currentRoomId,
      clearMiniPlayerMode: () => store.patch('miniPlayer', { active: false }),
    }
  })

  // --- 방 메시지 --- (시그널링 이벤트 ready·closed·gaveUp은 JoinLifecycle이 바로 받는다)
  const runEffect = (e: RoomEffect) => {
    // 입장 쪽 효과(비밀번호 사본·재입장 대기·자동 재시도)는 JoinLifecycle이 실행한다
    if (lifecycle.runEffect(e)) return
    switch (e.type) {
      case 'stop-broadcast': broadcaster.stop(); return
      case 'stop-session': void session.stop({ notify: false }); return
      case 'forget-password': forgetRoomPassword(e.roomId); return
      case 'performer-appeared': session.performerAppeared(e.peerId); return
      case 'peer-gone': session.peerGone(e.peerId); return
      case 'close-viewer': viewer.closeFrom(e.peerId); return
      case 'keep-viewers': viewer.closeExcept(e.peerIds); return
      case 'viewer-offer': void viewer.handleOffer(e.from, e.offer); return
      case 'broadcast-answer': void broadcaster.handleAnswer(e.from, e.answer); return
      case 'ice-candidate':
        if (broadcaster.hasPeer(e.from)) void broadcaster.handleCandidate(e.from, e.candidate)
        else void viewer.handleCandidate(e.from, e.candidate)
        return
      case 'my-request-approved':
        // 승인되면 앱은 바로 엔진을 시작한다
        if (!e.instrument || !isNativeApp() || session.getState().phase !== 'idle') return
        void actions.startPerforming(e.instrument)
        return
      case 'my-instrument-changed': session.updateInstrument(e.instrument); return
      case 'reset-instrument-change-after':
        timersRef.current.push(setTimeout(() => store.patch('requests', { myInstrumentChangeStatus: 'none', myNewInstrument: null }), e.ms))
        return
      case 'server-error': console.warn('[WS] 서버 에러:', e.code, e.message); return
      case 'demoted': void session.stop({ notify: false, error: e.message }); return
    }
  }

  onMessageRef.current = (p: SignalPayload) => {
    const self = clientIdRef.current
    const from = typeof p.from === 'string' ? p.from : null
    if (from && from === self) return

    // 방 조회가 "없음"이라고 해 보낸 join의 답(P2-34 ①)이면 거기서 끝난다 — 끊긴 뒤의 rejoin이 받은 답과 room-state는 아래 평소 처리로 간다
    if (lifecycle.handleGoneCheckReply(p)) return

    // 서버가 관람 중계(offer·ice-candidate)를 속도 제한으로 버렸다: 방송을 늦춰 보내고 answer가 없는 관람자에게 다시 offer
    if (p.type === 'error' && p.code === 'rate-limited' && (p.rejectedType === 'offer' || p.rejectedType === 'ice-candidate')) {
      broadcaster.onRelayRateLimited()
    }

    // native-descriptor / native-leave / relay-token / 연주 거부 에러(perform-not-approved, room-full-performers,
    // login-required) / ssrc-conflict·key-conflict(엔진 재시작만)·descriptor-invalid(엔진 정지·안내) — 연주 거부가 아니므로 방송은 유지
    if (session.handleSignal(p)) {
      // 연주 거부 에러만 방송을 멈춘다(descriptor 거부는 엔진만, 메트로놈·음원 에러는 그것만)
      if (p.type === 'error' && !isEngineDescriptorErrorCode(p.code) && !metronomeErrorFromCode(p.code) && !isBackingSignal(p)) broadcaster.stop()
      return
    }

    const result = reduceRoomSignal(store.getSnapshot(), p, {
      selfId: self,
      ...lifecycle.signalContext(p),
      now: Date.now,
      makeChatId,
    })
    store.update(result.patch)
    result.effects.forEach(runEffect)
  }

  // --- 방송 담당 (관람자 브릿지) ---
  const { isBroadcaster, viewers } = view
  const viewersRef = useRef(viewers)
  viewersRef.current = viewers

  useEffect(() => {
    if (isBroadcaster) {
      broadcaster.start(viewersRef.current).catch((err) => {
        console.error('[MixBridge] 방송 시작 실패:', err)
        store.patch('local', { localError: `관람자 방송 시작 실패: ${engineErrorMessage(err)}` })
      })
    } else if (!lifecycle.holdsBroadcast()) {
      // 끊겨 재개를 기다리는 동안(clientId가 비어 isBroadcaster=false)은 멈추지 않는다 — 재개 판정은 JoinLifecycle.ready
      broadcaster.stop()
    }
  }, [isBroadcaster, broadcaster, store, lifecycle])

  useEffect(() => {
    if (isBroadcaster) broadcaster.syncViewers(viewers)
  }, [isBroadcaster, viewers, broadcaster])

  // 실패/시간 초과한 관람자 연결 재시도
  useEffect(() => {
    if (!isBroadcaster) return
    const timer = setInterval(() => broadcaster.syncViewers(viewersRef.current), BROADCAST_RESYNC_MS)
    return () => clearInterval(timer)
  }, [isBroadcaster, broadcaster])

  useEffect(() => () => {
    broadcaster.stop()
  }, [broadcaster])

  // --- 엔진 믹서 적용 (연주 중) ---
  const { mixSettingsMap, masterVolume, masterMuted } = view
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

  useEffect(() => {
    if (!running) return
    engineSetMasterGain(masterMuted ? 0 : masterVolume).catch(() => {})
  }, [running, masterVolume, masterMuted])

  // 엔진이 (재)시작되면 모니터 설정 적용
  useEffect(() => {
    if (!running) return
    const { isMonitoringEnabled, monitorGain } = store.getSnapshot().local
    engineSetMonitor(isMonitoringEnabled, monitorGain).catch(() => {})
  }, [running, store])

  // 시작할 때(그리고 로그인 사용자가 바뀌면) 저장값을 화면·엔진에 한 번 맞춘다. 앱을 다시 띄워도 엔진(MixControls)과
  // 화면이 어긋나지 않게 한다(PR #36 L5, P2-31). 데스크톱 앱에서만(웹 관람자는 클릭을 듣지 않는다)
  useEffect(() => {
    if (!isNativeApp()) return
    let cancelled = false
    void loadMetronomePrefs().then((m) => {
      if (!cancelled) m.restoreMetronomePrefs(user?.id, (patch) => store.patch('local', patch))
    })
    return () => {
      cancelled = true
    }
  }, [user?.id, store])

  const runtime = useMemo<RoomRuntime>(() => ({ store, actions }), [store, actions])
  return <RoomRuntimeContext.Provider value={runtime}>{children}</RoomRuntimeContext.Provider>
}
