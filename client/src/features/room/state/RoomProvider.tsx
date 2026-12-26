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
 * - 기능별 배선은 Provider 전용 훅으로 뗐다(#308 M2, 옮기기만): 연주 세션 미러·요청 상태 정리(usePerformWiring),
 *   방송 시작·정지(useBroadcastWiring), 믹서 값(피어 게인·모니터·마스터 볼륨)을 세션에 알림·클릭 저장값 복원(useMixerWiring),
 *   관객 PA 세션 → 스토어 미러·엔진 피어 알림(usePaWiring)
 * - 관객 PA(P2-30, native/paSession — 데스크톱 앱에만 있다): 이 컴포넌트는 일어난 일만 알린다 — 연결(ready), 연주 세션이 보낸
 *   descriptor, room-state, 연주자 변경, PA 메시지, 실제 방송 시작·정지(관람 방송의 onStart·onStop), 퇴장
 *
 * 결정사항(docs/overhaul/native-engine-design.md): 연주자는 앱 전용, 웹은 관람만. 앱 연주자끼리는 WebRTC를 쓰지 않는다.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isSigningOutHere, profilePhotoOf, useAuth } from '../../auth'
import { useAudioSettings } from '../../settings'
import { forgetAllRoomPasswords, forgetRoomPassword } from '../../rooms'
import { useNativeSession } from '../../../native/useNativeSession'
import { metronomeErrorFromCode } from '../../../native/metronomeLogic'
import type { MixBroadcasterApi, PerformSessionApi } from '../../../native/idleSession'
import { createMixBridge, createPaSession } from '../../../native/runtimeLoader'
import { isBackingSignal, isEngineDescriptorErrorCode } from '../../../native/performSignals'
import { MAX_PERFORMERS, isNativeApp } from '../../../native/engineEnv'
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
import { useBroadcastWiring } from './useBroadcastWiring'
import { loadMetronomePrefs, useMixerWiring } from './useMixerWiring'
import { usePaWiring } from './usePaWiring'
import { usePerformWiring } from './usePerformWiring'
import { useViewerAudio } from './useViewerAudio'
import { useWebAudioMixer } from './useWebAudioMixer'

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
  isMonitoringEnabled: s.local.isMonitoringEnabled,
  monitorGain: s.local.monitorGain,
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
  // 내 프로필 사진(P2-32): 서버 값을 기다리지 않고 로그인 정보에서 바로 읽는다. 연주 중에 서버가 내 사진이 바뀌었다고 알리면 그 값이 앞선다(signalReducer)
  const avatarUrl = profilePhotoOf(user)

  // 클릭 볼륨·뮤트·소리·첫 박 강조는 사용자별로 로컬에 저장해 방을 다시 들어와도 유지한다(PR #36 L5, P2-31). 기본값으로 시작하고
  // 데스크톱 앱에서만 아래 시작 효과가 저장값을 지연 모듈(metronomePrefs)로 읽어 맞춘다(첫 화면 JS, PR #296 리뷰 M-1)
  const [store] = useState(() => {
    const base = initialRoomState()
    return new RoomSessionStore({ ...base, connection: { ...base.connection, nickname, avatarUrl } })
  })
  useLayoutEffect(() => {
    store.patch('connection', { nickname })
  }, [store, nickname])
  // 따로 둔다: 연주 중에 서버가 알려 준 내 사진(participant-updated)을 닉네임 변경이 옛 로그인 값으로 되돌리지 않게
  useLayoutEffect(() => {
    store.patch('connection', { avatarUrl })
  }, [store, avatarUrl])

  /** 녹음이 엔진 믹스를 쓰는 중인지 (엔진 정지 시 녹음도 멈춘다: M4) */
  const recordingFromEngineRef = useRef(false)

  // 명령·부수효과·JoinLifecycle이 쓰는 최신 의존성 — 아래에서 만든 뒤 매 렌더 채운다(부르는 때는 모두 그 뒤다)
  const depsRef = useRef<ProviderDeps | null>(null)
  const deps = () => depsRef.current!

  // 관객 PA 세션(P2-30)을 주는 함수 — 데스크톱 앱에서만 세션이 있다(웹은 null). 방 밖에서는 서버에 보내지 않는다
  const [pa] = useState(() => createPaSession({
    send: (p) => deps().send(p),
    isOpen: () => deps().isOpen() && store.getSnapshot().connection.currentRoomId !== null,
    selfId: () => store.getSnapshot().connection.clientId,
  }))

  // 입장·재입장·재연결 (state/joinLifecycle, #308 H3). host는 부를 때의 최신 의존성을 읽는다
  const [lifecycle] = useState(() => createJoinLifecycle(store, {
    send: (p) => deps().send(p),
    isOpen: () => deps().isOpen(),
    restartSignaling: () => deps().restartSignaling(),
    canResume: () => !!userIdRef.current || deps().hasAnonResume(),
    wasBroadcaster: () => deps().isBroadcaster,
    session: () => deps().session,
    stopBroadcast: () => deps().broadcaster.stop(),
    closeViewers: () => deps().viewer.closeAll(),
    hasViewer: () => deps().viewer.hasAny(),
    resetRoomMedia: () => {
      deps().mixer.reset()
      deps().recording.stopRecording()
      pa()?.leftRoom()
    },
  }))

  // 메시지 핸들러는 ref로 넘겨 WS 재연결 없이 최신 클로저를 쓴다
  const onMessageRef = useRef<(p: SignalPayload) => void>(() => {})

  const { send, clientIdRef, isOpen, restart: restartSignaling, hasAnonResume } = useSignaling({
    onReady: (id, resumed) => {
      // 새 연결이면 PA 조작 기록을 비우고, 엔진이 descriptor를 다시 보낼 때까지 구독하지 않는다(재개면 그대로)
      pa()?.connected(id, resumed)
      lifecycle.ready(id, resumed)
    },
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
    send: (p) => {
      send(p)
      // 관객 PA 구독은 그 연결에서 descriptor를 보낸 뒤에만 한다(서버가 연주자·엔진을 알아야 받아 준다)
      pa()?.sessionSent(p.type, p.to)
    },
    // 방송 중 피어를 붙일 때(엔진 재시작 뒤 다시 붙일 때 포함) 그 연주자의 PA 값을 같이 넘긴다
    peerPa: (peerId) => pa()?.peerPa(peerId) ?? null,
    getSelfId: () => clientIdRef.current,
    getRoomId: () => store.getSnapshot().connection.currentRoomId,
    getOtherPerformers: () => Object.keys(store.getSnapshot().roster).filter((id) => id !== clientIdRef.current),
    backing: {
      getUserId: () => userIdRef.current ?? null,
      http: () => import('../backingApi').then((m) => m.backingApi),
    },
  })
  // Provider가 쓰는 조각. 엔진 통계 틱(레벨만 바뀜)에는 값이 그대로라 Provider도 다시 그리지 않는다
  const view = useRoomSelector(store, selectProviderView)
  const { phase } = view
  const running = phase === 'running'

  // 세션 상태 미러·설정 화면 테스트 막기·끝난 요청 상태 비우기 (state/usePerformWiring)
  usePerformWiring(store, session, phase, audioSettings.setEngineInUse)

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
    outputLatency: () => deps().mixer.outputLatency(),
  })
  const mixer = useWebAudioMixer(store)

  // 엔진 믹스 소스·관람 방송: 데스크톱 앱만 진짜(지연 로드된 엔진 런타임), 웹은 열리지 않는 빈 것 (native/runtimeLoader)
  const [{ mixSource, broadcaster }] = useState(() =>
    // 관객 PA의 구독·해제는 isBroadcaster 값이 아니라 실제 방송의 시작·정지에 건다(끊겨 방송을 유지하는 동안 PA를 건드리지 않는다)
    createMixBridge(send, (n) => store.patch('local', { broadcastViewerCount: n }), {
      onStart: () => pa()?.broadcastStarted(),
      onStop: () => pa()?.broadcastStopped(),
      selfId: () => store.getSnapshot().connection.clientId,
    }),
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
      pa,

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
      case 'performer-appeared':
        session.performerAppeared(e.peerId)
        pa()?.performersChanged()
        return
      case 'peer-gone':
        session.peerGone(e.peerId)
        pa()?.performersChanged()
        return
      case 'pa-signal': pa()?.handleSignal(e.payload); return
      case 'pa-room-state': pa()?.roomState(); return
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

  // --- 방송 담당 (관람자 브릿지, state/useBroadcastWiring) ---
  useBroadcastWiring(store, broadcaster, lifecycle, view.isBroadcaster, view.viewers)

  // --- 엔진 믹서 적용·클릭 저장값 복원 (state/useMixerWiring) ---
  useMixerWiring(store, session, user?.id, { ...view, running })

  // --- 관객 PA 세션 미러·엔진 피어 알림 (state/usePaWiring) ---
  usePaWiring(store, pa, running, view.enginePeerIds)

  const runtime = useMemo<RoomRuntime>(() => ({ store, actions }), [store, actions])
  return <RoomRuntimeContext.Provider value={runtime}>{children}</RoomRuntimeContext.Provider>
}
