/**
 * 합주실 디스패처·조립자 (docs/frontend-architecture.md 4절, ADR D3).
 *
 * 상태는 RoomSessionStore(React 밖)에 있고 화면은 roomHooks의 선택자 훅으로 필요한 조각만 구독한다.
 * 이 컴포넌트가 하는 일:
 * - 시그널링 WS(useSignaling), 엔진 세션(native/PerformSession ← useNativeSession, 스토어에 미러),
 *   브라우저 미디어(useViewerAudio 관람 수신·useWebAudioMixer 웹 믹서·useRecording 녹음), 관람자 방송(native/mixBridge)을 소유
 * - 메시지: 내 메아리 무시 → 엔진 세션 → reduceRoomSignal(순수) → store.update + effects 실행
 * - 명령(입장·퇴장·연주·요청·믹서…)을 한 번 만들어 컨텍스트로 내보낸다(참조가 바뀌지 않아 리렌더를 퍼뜨리지 않는다)
 * - 연주 상태에 따른 엔진 적용(웹 믹서 → 엔진 게인, 모니터, 메트로놈 볼륨)과 방송 시작·정지
 *
 * 결정사항(docs/overhaul/native-engine-design.md): 연주자는 앱 전용, 웹은 관람만. 앱 연주자끼리는 WebRTC를 쓰지 않는다.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isSigningOutHere, useAuth } from '../../auth'
import { useAudioSettings } from '../../settings'
import { forgetAllRoomPasswords, forgetRoomPassword, rememberRoomPassword } from '../../rooms'
import { useNativeSession } from '../../../native/useNativeSession'
import {
  browserMetronomePrefsStorage,
  clampMetronomeVolume,
  loadMetronomeGain,
  loadMetronomeSound,
  metronomeErrorFromCode,
  saveMetronomeGain,
  saveMetronomeSound,
} from '../../../native/metronomeLogic'
import { createMixBridge } from '../../../native/runtimeLoader'
import { isEngineDescriptorErrorCode } from '../../../native/performSignals'
import {
  MAX_PERFORMERS,
  engineErrorMessage,
  engineSetMasterGain,
  engineSetMetronomeGain,
  engineSetMetronomeSound,
  engineSetMonitor,
  isNativeApp,
  type MetronomeClickSound,
} from '../../../native/engineApi'
import { setUpdaterInRoom } from '../../../native/updaterGate'
import { appendChat, makeChatId } from './chatModel'
import { initialPerformRequestState, performRequestReducer, rejectReasonPayload, type PerformRequestAction } from './performRequestState'
import { RoomRuntimeContext, type RoomActions, type RoomRuntime } from './roomHooks'
import { initialRoomState, RoomSessionStore, type RoomSnapshot } from './roomSessionStore'
import { canReenter } from './reconnectBanner'
import { reduceGoneCheckReply, reduceRoomSignal, type RoomEffect } from './signalReducer'
import { useRecording, type RecordingSource } from './useRecording'
import { useRoomSelector } from './useRoomSelector'
import { useSignaling, type SignalPayload } from './useSignaling'
import { useViewerAudio } from './useViewerAudio'
import { holdBroadcastOnClose, holdViewerOnClose, keepHeldViewer } from './viewerHold'
import { useWebAudioMixer } from './useWebAudioMixer'

const BROADCAST_RESYNC_MS = 5000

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

export function RoomProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const audioSettings = useAudioSettings()
  const audioSettingsRef = useRef(audioSettings)
  audioSettingsRef.current = audioSettings
  const userIdRef = useRef(user?.id)
  userIdRef.current = user?.id
  /** 마지막으로 ready가 된 내 clientId (끊긴 뒤 handleClosed가 clientId를 비워도 남는다) */
  const selfIdRef = useRef<string | null>(null)
  /**
   * 끊길 때 방송(관람자 PC)을 유지해 둔 clientId. 끊긴 동안은 clientId가 비어 isBroadcaster가 꺼지지만 방송을 멈추지 않고,
   * 다음 ready가 같은 id의 재개면 그대로, 아니면 관람자 PC를 닫고 새 id로 다시 offer한다
   */
  const heldBroadcastIdRef = useRef<string | null>(null)
  /** 끊길 때 관람 수신을 유지해 둔 clientId — 다음 ready가 같은 id의 재개면 유지, 아니면 닫는다 */
  const heldViewerIdRef = useRef<string | null>(null)

  // 게스트 닉네임은 세션 동안 고정
  const [guestSuffix] = useState(() => Math.random().toString(36).slice(2, 6))
  const nickname: string = user?.user_metadata?.nickname || `Guest${guestSuffix}`

  // 클릭 볼륨·뮤트는 사용자별로 로컬에 저장해 방을 다시 들어와도 유지한다(PR #36 L5)
  const [store] = useState(() => {
    const base = initialRoomState()
    const gain = loadMetronomeGain(browserMetronomePrefsStorage(), user?.id)
    const sound = loadMetronomeSound(browserMetronomePrefsStorage(), user?.id)
    return new RoomSessionStore({
      ...base,
      connection: { ...base.connection, nickname },
      local: { ...base.local, metronomeVolume: gain.volume, metronomeMuted: gain.muted, metronomeSound: sound.sound, metronomeAccent: sound.accent },
    })
  })
  useLayoutEffect(() => {
    store.patch('connection', { nickname })
  }, [store, nickname])

  /** 비밀번호 방 입장용 (재연결 시 다시 보낸다). 화면 상태가 아니라 스토어에 두지 않는다 */
  const roomPasswordRef = useRef<string | null>(null)
  /** 재연결 후 보낸 rejoin의 응답(room-state 또는 입장 거부)을 기다리는 중 (PR #23 M3) */
  const rejoiningRef = useRef(false)
  /** 이 합주실 입장(세션)에서 이미 띄운 폴백 알림 — 입장·퇴장 때 비운다. 테스트 모니터와는 따로 센다(#251 리뷰 Low-5) */
  const shownFallbackNoticesRef = useRef(new Set<string>())
  /** 재개 직후 room-state 하나에서만 내 연주 상태를 서버와 맞춘다 */
  const verifySelfRef = useRef(false)
  /** password-busy 자동 재시도 */
  const busyRetryRef = useRef<{ count: number; timer: ReturnType<typeof setTimeout> | null }>({ count: 0, timer: null })
  const clearBusyRetry = () => {
    if (busyRetryRef.current.timer) clearTimeout(busyRetryRef.current.timer)
    busyRetryRef.current = { count: 0, timer: null }
  }
  /** 녹음이 엔진 믹스를 쓰는 중인지 (엔진 정지 시 녹음도 멈춘다: M4) */
  const recordingFromEngineRef = useRef(false)
  /**
   * 다음 ready(연결·인증 완료)에서 보낼 join.
   * - rejoin: 방 안에서 끊긴 뒤 재연결 (isRejoin, 서버 세션 재개 대상)
   * - fresh: 포기 뒤 "다시 입장"(reenterRoom)으로 연 연결 — 서버 세션이 없으므로 일반 입장 (P1-15b)
   * - none: 보내지 않음 (첫 연결의 입장 join은 joinRoom이 보낸다)
   */
  const joinOnReadyRef = useRef<'none' | 'rejoin' | 'fresh'>('none')
  /**
   * 방 조회가 "없음"이라고 한 방(P2-34 ①) — 세션을 끝내기 전에 보낸 join의 서버 답을 기다린다. room-not-found면 떠나고,
   * room-state면(방이 있다) 세션을 그대로 둔다. 조회의 0건만으로는 끝내지 않는다(조회와 서버가 다르게 볼 수 있다)
   */
  /** live: 끊김 없는 연결에 보낸 확인 — 끊긴 채면 재연결 rejoin이 답을 받고, 그 rejoin의 일시 오류·재시도 소진은 평소대로 다룬다 */
  const goneCheckRef = useRef<{ roomId: string; live: boolean } | null>(null)

  const buildJoinMessage = (isRejoin: boolean): SignalPayload | null => {
    const c = store.getSnapshot().connection
    if (!c.currentRoomId) return null
    // isHost/userId는 구 서버 호환용. 새 서버는 무시하고 auth 토큰과 DB로 판정한다.
    return {
      type: 'join',
      roomId: c.currentRoomId,
      nickname: c.nickname,
      isHost: c.isRoomHost,
      userId: userIdRef.current ?? null,
      ...(roomPasswordRef.current ? { password: roomPasswordRef.current } : {}),
      ...(isRejoin ? { isRejoin: true } : {}),
    }
  }

  // 핸들러는 ref로 넘겨 WS 재연결 없이 최신 클로저를 쓴다
  const onMessageRef = useRef<(p: SignalPayload) => void>(() => {})
  const onReadyRef = useRef<(id: string, resumed: boolean) => void>(() => {})
  const onClosedRef = useRef<() => void>(() => {})
  const onGaveUpRef = useRef<() => void>(() => {})
  const buildJoinMessageRef = useRef(buildJoinMessage)
  buildJoinMessageRef.current = buildJoinMessage

  const actionsRef = useRef<RoomActions | null>(null)
  const { send, clientIdRef, isOpen, restart: restartSignaling, hasAnonResume } = useSignaling({
    onReady: (id, resumed) => onReadyRef.current(id, resumed),
    onMessage: (p) => onMessageRef.current(p),
    onClosed: () => onClosedRef.current(),
    onGaveUp: () => onGaveUpRef.current(),
    onIdentityLost: (cause) => {
      const wasInRoom = store.getSnapshot().connection.currentRoomId !== null
      actionsRef.current?.leaveRoom()
      // 기억한 방 비밀번호는 그 계정의 것이다(P2-34 ③) — 어느 경로의 로그아웃·계정 전환이든 지운다(leaveRoom이 메모리 사본도 비운다)
      forgetAllRoomPasswords()
      // 메모리 녹음도 그 계정의 것이다(#293 리뷰 M-1) — 방 안이든 밖이든 비운다. 보통 퇴장(leaveRoom)은 목록을 남긴다
      depsRef.current.recording.discardAll()
      // 왜 나왔는지 알린다(P2-34 ⑤) — 로그인 만료·다른 탭의 로그아웃·계정 전환. 이 탭에서 고른 로그아웃은 사용자가 이미 안다
      if (wasInRoom && !(cause === 'signed-out' && isSigningOutHere())) store.patch('local', { sessionEnded: cause })
    },
    isInRoom: () => store.getSnapshot().connection.currentRoomId !== null,
    getJoinMessage: () => buildJoinMessageRef.current(false),
    getRoomId: () => store.getSnapshot().connection.currentRoomId,
  }, store)

  // --- 연주 세션 (엔진) ---
  const { session } = useNativeSession({
    send,
    getSelfId: () => clientIdRef.current,
    getRoomId: () => store.getSnapshot().connection.currentRoomId,
    getOtherPerformers: () => Object.keys(store.getSnapshot().roster).filter((id) => id !== clientIdRef.current),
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
    // password-busy 자동 재입장 예약도 함께 지운다(언마운트 뒤 join을 보내지 않게)
    const busyRetry = busyRetryRef
    return () => {
      timers.forEach(clearTimeout)
      if (busyRetry.current.timer) clearTimeout(busyRetry.current.timer)
      busyRetry.current = { count: 0, timer: null }
    }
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
  const deps = { session, viewer, mixer, recording, send, isOpen, clientIdRef, restartSignaling }
  const depsRef = useRef(deps)
  depsRef.current = deps

  const [actions] = useState<RoomActions>(() => {
    const d = () => depsRef.current
    const conn = () => store.getSnapshot().connection
    const setLocalError = (localError: string | null) => store.patch('local', { localError })
    const reduceRequests = (action: PerformRequestAction) =>
      store.patch('requests', (r) => ({ perform: performRequestReducer(r.perform, action) }))
    const sendJoin = () => {
      const join = buildJoinMessageRef.current(false)
      if (join) d().send(join)
    }

    const leaveRoom = () => {
      const { send: sendMsg, session: s, viewer: v, mixer: m, recording: rec, restartSignaling: restart } = d()
      // 이미 나왔다(나가기 연타, 나가기 뒤 화면이 내려갈 때의 정리): leave를 다시 보내지 않는다. 연결만 살려 둔다
      if (conn().currentRoomId === null) {
        restart()
        return
      }
      sendMsg({ type: 'leave' })
      goneCheckRef.current = null
      roomPasswordRef.current = null
      joinOnReadyRef.current = 'none'
      shownFallbackNoticesRef.current.clear()
      clearBusyRetry()
      // 방 id를 먼저 비워야 시작 중인 엔진이 완료 시 "퇴장함"을 보고 스스로 내려간다 (H2)
      store.patch('connection', { currentRoomId: null, joinError: null, roomJoined: false })
      heldBroadcastIdRef.current = null
      heldViewerIdRef.current = null
      broadcaster.stop()
      // leave가 participant-left로 전파되므로 native-leave/stop-performing은 따로 보내지 않는다
      void s.stop({ notify: false })
      // 이미 멈춘 엔진의 안내(내려짐·엔진 멈춤·시작 실패·재연결 시간 초과)를 다음 방으로 끌고 가지 않는다
      s.clearError()
      v.closeAll()
      m.reset()
      rec.stopRecording()
      store.update((st) => ({
        chat: [],
        requests: { perform: initialPerformRequestState, pendingInstrumentChanges: [], myInstrumentChangeStatus: 'none', myNewInstrument: null, hostActionError: null },
        connection: { ...st.connection, isRoomHost: false, peers: [], joinFeedback: '' },
        roster: {},
        local: { ...st.local, localError: null },
        miniPlayer: { active: false },
      }))
      // 연결이 없는 채(재연결 대기 중·포기·밀려남) 나가면 방 밖에서는 아무도 다시 연결하지 않으므로 여기서 다시 연다.
      // restart는 연결(시도)이 살아 있으면 아무것도 하지 않는다 (P1-15b 리뷰 M-2)
      restart()
    }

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
        const shown = shownFallbackNoticesRef.current
        const notice = run.notice && !shown.has(run.notice) ? run.notice : null
        if (notice) shown.add(notice)
        store.patch('local', { audioFallbackNotice: notice })
      }
      return ok
    }

    /** 클릭 볼륨을 화면 상태와 엔진에 적용한다. 엔진 제어값은 엔진 재시작 간에도 유지되므로 연주 중이 아니어도 보낸다(앱에서만) */
    const applyMetronomeGain = (volume: number, muted: boolean) => {
      store.patch('local', { metronomeVolume: volume, metronomeMuted: muted })
      if (isNativeApp()) {
        engineSetMetronomeGain(volume, muted).catch((err) => console.warn('[Native] 메트로놈 볼륨 실패:', engineErrorMessage(err)))
      }
    }

    /** 클릭 소리·첫 박 강조(P2-31)를 화면 상태와 엔진에 적용한다. 볼륨처럼 엔진 재시작 간 유지되므로 연주 중이 아니어도 보낸다 */
    const applyMetronomeSound = (sound: MetronomeClickSound, accent: boolean) => {
      store.patch('local', { metronomeSound: sound, metronomeAccent: accent })
      if (isNativeApp()) {
        engineSetMetronomeSound(sound, accent).catch((err) => console.warn('[Native] 메트로놈 소리 실패:', engineErrorMessage(err)))
      }
    }

    return {
      joinRoom: (roomId, isHost, password) => {
        if (!d().isOpen()) {
          store.patch('connection', { joinFeedback: '시그널링 서버에 연결 중입니다. 잠시 후 다시 시도해주세요.' })
          return
        }
        roomPasswordRef.current = password || null
        rejoiningRef.current = false
        goneCheckRef.current = null
        // 새로 들어가면 앞 세션이 끝난 이유(로그인 만료 등)의 안내는 내린다
        if (store.getSnapshot().local.sessionEnded) store.patch('local', { sessionEnded: null })
        // 새 입장 = 새 세션: 폴백 알림을 다시 띄운다
        shownFallbackNoticesRef.current.clear()
        // 음소거(마스터·내 입력)는 앞 방에서 이어지지 않는다(사용자 결정 2026-12-01). 볼륨·모니터·클릭 설정은 그대로.
        // 미니 플레이어 복귀·재연결·"다시 입장"은 여기를 지나지 않아 유지된다
        store.patch('mixer', { masterMuted: false })
        if (d().session.getState().inputMuted) d().session.setInputMuted(false)
        // 이 연결에서 직접 join을 보낸다 (ready 전이면 큐에 넣었다가 보낸다)
        joinOnReadyRef.current = 'none'
        clearBusyRetry()
        store.patch('connection', { currentRoomId: roomId, joinError: null, roomJoined: false, isRoomHost: isHost === true })
        sendJoin()
        store.patch('connection', { joinFeedback: '룸 입장 시도 중...' })
      },
      submitRoomPassword: (password) => {
        if (!conn().currentRoomId || !password) return
        roomPasswordRef.current = password
        store.patch('connection', { joinError: null })
        const join = buildJoinMessageRef.current(false)
        if (join && d().isOpen()) d().send(join)
        store.patch('connection', { joinFeedback: '룸 입장 시도 중...' })
      },
      /** 정원 초과 등으로 거부된 입장을 같은 조건으로 다시 시도 (PR #23 L3) */
      retryJoin: () => {
        if (!conn().currentRoomId) return
        if (!d().isOpen()) {
          store.patch('connection', { joinFeedback: '시그널링 서버에 연결 중입니다. 잠시 후 다시 시도해주세요.' })
          return
        }
        store.patch('connection', { joinError: null })
        // 수동 재시도는 자동 재시도 횟수를 처음부터 다시 쓴다 (#189 리뷰 L-6)
        clearBusyRetry()
        sendJoin()
        store.patch('connection', { joinFeedback: '룸 입장 시도 중...' })
      },
      leaveRoom,
      /**
       * 방 조회가 이 방이 없다고 했다(P2-34 ①): 바로 떠나지 않고 join을 다시 보내 서버 답으로 정한다 — room-not-found면 떠나고(onMessage),
       * room-state면 세션을 그대로 둔다. 재연결 중이면 ready 때 나가는 rejoin이 같은 답을 받는다. 연결을 포기했거나(gave-up) 밀려났으면
       * 서버에 물을 길이 없고 서버 세션도 이미 끝났으므로 바로 떠난다. 응답을 기다리는 동안은 재연결 rejoin처럼 다룬다 —
       * 방 조회 일시 실패(room-unavailable)는 화면을 바꾸지 않고 조용히 다시 묻는다
       */
      confirmRoomGone: (roomId) => {
        const c = conn()
        if (c.currentRoomId !== roomId || goneCheckRef.current?.roomId === roomId) return
        if (c.signalStatus === 'gave-up' || c.signalStatus === 'replaced') {
          leaveRoom()
          return
        }
        const live = d().isOpen()
        goneCheckRef.current = { roomId, live }
        if (!live) return
        rejoiningRef.current = true
        clearBusyRetry()
        const join = buildJoinMessageRef.current(true)
        if (join) d().send(join)
      },
      /** 방 밖에서 시그널링 연결이 없으면 다시 연다 (연결(시도)이 살아 있으면 아무것도 하지 않는다) */
      ensureSignaling: () => {
        if (conn().currentRoomId) return
        d().restartSignaling()
      },
      /**
       * 재연결 포기(gave-up)나 다른 창·기기에 밀려난(replaced) 뒤 같은 방에 새로 입장 (P1-15b).
       * replaced에서 부르면 서버가 이번엔 다른 쪽 연결을 닫는다(확인은 화면이 받는다). 서버 세션은 이미 정리됐고 엔진도 멈췄으므로
       * 방 안 상태(참가자·요청)를 비우고 시그널링을 다시 열어, ready가 되면 일반 입장 join을 한 번 보낸다.
       * 방 id·비밀번호·방장 여부·채팅·믹서 설정은 그대로 둔다.
       */
      reenterRoom: () => {
        const c = conn()
        if (!c.currentRoomId || !canReenter(c.signalStatus)) return
        const { viewer: v, restartSignaling: restart } = d()
        rejoiningRef.current = false
        goneCheckRef.current = null
        clearBusyRetry()
        heldBroadcastIdRef.current = null
        heldViewerIdRef.current = null
        broadcaster.stop()
        v.closeAll()
        joinOnReadyRef.current = 'fresh'
        store.update((st) => ({
          connection: { ...st.connection, peers: [], roomJoined: false, joinError: null, joinFeedback: '룸 입장 시도 중...' },
          roster: {},
          requests: { perform: initialPerformRequestState, pendingInstrumentChanges: [], myInstrumentChangeStatus: 'none', myNewInstrument: null, hostActionError: null },
        }))
        restart()
      },

      startPerforming,
      stopPerforming: async () => {
        heldBroadcastIdRef.current = null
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
      setMetronomeVolume: (volume, muted) => {
        const v = clampMetronomeVolume(volume)
        applyMetronomeGain(v, muted)
        saveMetronomeGain(browserMetronomePrefsStorage(), userIdRef.current, { volume: v, muted })
      },
      setMetronomeSound: (sound, accent) => {
        applyMetronomeSound(sound, accent)
        saveMetronomeSound(browserMetronomePrefsStorage(), userIdRef.current, { sound, accent })
      },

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

  actionsRef.current = actions

  // --- 시그널링 이벤트 ---
  onReadyRef.current = (id, resumed) => {
    // 재연결: 이전 방에 다시 입장 (resumed면 서버는 이미 방에 있는 것으로 보고 상태만 다시 보낸다).
    // 포기 뒤 "다시 입장"이면 일반 입장 join (서버 세션이 없으므로 rejoin이 아니다)
    // 첫 연결이면 보내지 않는다: 입장 join은 joinRoom이 이미 보냈다(ready 전이면 큐에 있다가 방금 나갔다)
    const mode = joinOnReadyRef.current
    joinOnReadyRef.current = 'none'
    const join = mode === 'none' ? null : buildJoinMessageRef.current(mode === 'rejoin')
    rejoiningRef.current = !!join && mode === 'rejoin'
    // 재개면 다음 room-state(서버가 재개 알림으로 보냄)에서 내 연주 상태를 서버 기준으로 맞춘다 (#180 리뷰 M-1)
    verifySelfRef.current = resumed
    if (join) send(join)
    // 끊길 때 유지해 둔 관람 수신(로그인 관람자): 같은 clientId로 재개됐으면 그대로 둔다 — 연주자 앱은 재개를 모르므로
    // (participant-left/joined 없음) 다시 offer하지 않고, 미디어(P2P)는 시그널링과 무관하게 이어진다. 재개가 아니면(새 clientId)
    // 연주자 앱이 새 id에 새로 offer하므로 옛 연결을 닫는다
    const held = heldViewerIdRef.current
    heldViewerIdRef.current = null
    if (held !== null && !keepHeldViewer(held, id, resumed)) viewer.closeAll()
    // 방송 담당이 끊겼다 돌아옴: 같은 id로 재개면 관람자 PC를 그대로 둔다(peers도 유지해 두었으므로 syncViewers가 아무것도 바꾸지 않고,
    // room-state가 그 사이 나간 관람자만 뺀다).
    // 참고(#195 리뷰 L-2): 서버 재개는 welcome(임시 id) → welcome(재개 id) 순이라, 임시 id 동안 broadcasterOf가 나를 담당으로 보고
    // 방송 효과가 start()(이미 active라 syncViewers no-op)를 한 번 부를 수 있다. 유지 중이라 stop()은 막혀 있어 무해하다.
    // 새 id(재개 실패)나 그 사이 연주가 멈춤·담당이 바뀜이면 방송을 멈추기만 한다. 새 id면 아래 session.welcome이 엔진을
    // 다시 시작하고(phase idle → running, start-performing), 그때 방송 효과가 start()로 새 id에서 다시 offer한다.
    // 여기서 바로 offer하면 서버가 아직 연주자가 아닌(start-performing 전) 새 id의 offer를 버린다 (#195 리뷰 L-1)
    const heldBroadcast = heldBroadcastIdRef.current
    heldBroadcastIdRef.current = null
    if (heldBroadcast !== null && (!store.getSnapshot().derived.isBroadcaster || !keepHeldViewer(heldBroadcast, id, resumed))) {
      broadcaster.stop()
    }
    selfIdRef.current = id
    // resumed && 같은 id → 엔진 유지 + descriptor 재전송, 아니면 새 id로 엔진 재시작
    void session.welcome(id, resumed)
  }

  onClosedRef.current = () => {
    // 방 안에서 끊겼으면 다음 ready에서 다시 입장한다 ("다시 입장"으로 연 연결이면 일반 입장 그대로)
    if (store.getSnapshot().connection.currentRoomId !== null && joinOnReadyRef.current === 'none') joinOnReadyRef.current = 'rejoin'
    // 보낸 사라짐 확인의 답은 이제 재연결 rejoin이 받는다 — 그 rejoin의 일시 오류는 평소대로 다룬다
    if (goneCheckRef.current) goneCheckRef.current = { ...goneCheckRef.current, live: false }
    // 방송 담당이면 재개를 기다리며 방송을 유지한다(아래 방송 효과가 isBroadcaster=false여도 멈추지 않음). 관람자 목록(peers)도
    // 비우지 않는다 — 비우면 재개 직후 room-state 전에 syncViewers([])가 관람자 PC를 모두 닫는다
    heldBroadcastIdRef.current = holdBroadcastOnClose({ isBroadcaster: isBroadcasterRef.current, selfId: selfIdRef.current })
    if (heldBroadcastIdRef.current === null) store.patch('connection', { peers: [] })
    // 로그인 관람자, 그리고 재개 토큰을 받은 익명 관람자(P2-18c)는 세션 재개(같은 clientId)를 요청하므로 관람 수신 연결을 유지해 둔다
    // (재개되면 재협상 없이 소리가 이어진다). 재개 수단이 없으면(구 서버 등) 지금 닫는다. 재개 여부는 onReady에서 판정한다
    heldViewerIdRef.current = holdViewerOnClose({ canResume: !!userIdRef.current || hasAnonResume(), selfId: selfIdRef.current, hasViewer: viewer.hasAny() })
    if (heldViewerIdRef.current === null) viewer.closeAll()
    // 엔진(UDP 메시)은 유지한다. 재연결/세션 재개 여부는 onReady에서 결정 (M6)
    session.connectionLost()
  }

  onGaveUpRef.current = () => {
    // 재연결 예산(35초, 서버 세션 유예 30초 + 여유)을 넘겼다: 서버 쪽 세션은 이미 정리됐으므로 엔진도 멈춘다.
    // 다른 창·기기에 밀려났을 때(replaced)도 같다: 서버 쪽 세션은 이미 정리됐다.
    // 화면은 signalStatus='gave-up'/'replaced'를 보고 "다시 입장" 안내를 띄운다.
    heldBroadcastIdRef.current = null
    broadcaster.stop()
    heldViewerIdRef.current = null
    viewer.closeAll()
    void session.stop({ notify: false })
    goneCheckRef.current = null
  }

  const runEffect = (e: RoomEffect) => {
    switch (e.type) {
      case 'stop-broadcast': broadcaster.stop(); return
      case 'stop-session': void session.stop({ notify: false }); return
      case 'forget-password': forgetRoomPassword(e.roomId); return
      case 'clear-password': roomPasswordRef.current = null; return
      case 'remember-password':
        if (roomPasswordRef.current) rememberRoomPassword(e.roomId, roomPasswordRef.current)
        return
      case 'set-rejoining': rejoiningRef.current = e.value; return
      case 'clear-busy-retry': clearBusyRetry(); return
      case 'schedule-busy-retry': {
        const retry = busyRetryRef.current
        retry.count++
        if (retry.timer) clearTimeout(retry.timer)
        retry.timer = setTimeout(() => {
          retry.timer = null
          if (store.getSnapshot().connection.currentRoomId !== e.roomId) return
          // 재연결 중이면 rejoin 그대로 다시 보낸다(방 조회 실패 room-unavailable 재시도)
          const join = buildJoinMessageRef.current(rejoiningRef.current)
          if (join && isOpen()) send(join)
        }, e.delayMs)
        return
      }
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

    // 방 조회가 "없음"이라고 해 보낸 join의 답(P2-34 ①): 서버가 없다고 하면 떠나고, room-state면 방이 있으니 그대로 둔다
    // 재시도를 다 쓰면(방 조회 장애) 네트워크 오류처럼 세션을 그대로 두고 "다시 입장" 화면을 띄우지 않는다(#293 리뷰 L-2).
    // 어떤 답으로 끝나든 확인 상태를 푼다 — 그래야 다음 "없음" 조회가 다시 묻는다
    const goneCheck = goneCheckRef.current
    const reply = goneCheck !== null ? reduceGoneCheckReply(p, goneCheck.roomId, busyRetryRef.current.count) : null
    if (goneCheck !== null && reply) {
      const roomId = goneCheck.roomId
      if (reply.kind === 'retry' && goneCheck.live) {
        runEffect({ type: 'schedule-busy-retry', roomId, delayMs: reply.delayMs })
        return
      }
      if (reply.kind !== 'retry') goneCheckRef.current = null
      if (reply.kind === 'leave' && store.getSnapshot().connection.currentRoomId === roomId) {
        console.log('[ROOM] 서버도 방이 없다고 함 — 퇴장:', roomId.slice(0, 8))
        actions.leaveRoom()
        return
      }
      if (reply.kind === 'keep' && p.type !== 'room-state' && goneCheck.live) {
        // 답을 못 받은 채 끝난 확인: 입장 오류 화면 없이 그대로 둔다
        clearBusyRetry()
        rejoiningRef.current = false
        return
      }
      // 끊긴 뒤의 rejoin이 받은 답(재시도·소진)과 room-state는 아래 평소 처리로 간다
    }

    // 서버가 관람 중계(offer·ice-candidate)를 속도 제한으로 버렸다: 방송을 늦춰 보내고 answer가 없는 관람자에게 다시 offer
    if (p.type === 'error' && p.code === 'rate-limited' && (p.rejectedType === 'offer' || p.rejectedType === 'ice-candidate')) {
      broadcaster.onRelayRateLimited()
    }

    // native-descriptor / native-leave / relay-token / 연주 거부 에러(perform-not-approved, room-full-performers,
    // login-required) / ssrc-conflict·key-conflict(엔진 재시작만)·descriptor-invalid(엔진 정지·안내) — 연주 거부가 아니므로 방송은 유지
    if (session.handleSignal(p)) {
      // 연주 거부 에러만 방송을 멈춘다(descriptor 거부는 엔진만, 메트로놈 에러는 메트로놈만)
      if (p.type === 'error' && !isEngineDescriptorErrorCode(p.code) && !metronomeErrorFromCode(p.code)) broadcaster.stop()
      return
    }

    const result = reduceRoomSignal(store.getSnapshot(), p, {
      selfId: self,
      rejoining: rejoiningRef.current,
      busyRetryCount: busyRetryRef.current.count,
      verifySelfPerforming: verifySelfRef.current,
      now: Date.now,
      makeChatId,
    })
    if (p.type === 'room-state') verifySelfRef.current = false
    store.update(result.patch)
    result.effects.forEach(runEffect)
  }

  // --- 방송 담당 (관람자 브릿지) ---
  const { isBroadcaster, viewers } = view
  const viewersRef = useRef(viewers)
  viewersRef.current = viewers
  const isBroadcasterRef = useRef(isBroadcaster)
  isBroadcasterRef.current = isBroadcaster

  useEffect(() => {
    if (isBroadcaster) {
      broadcaster.start(viewersRef.current).catch((err) => {
        console.error('[MixBridge] 방송 시작 실패:', err)
        store.patch('local', { localError: `관람자 방송 시작 실패: ${engineErrorMessage(err)}` })
      })
    } else if (heldBroadcastIdRef.current === null) {
      // 끊겨 재개를 기다리는 동안(clientId가 비어 isBroadcaster=false)은 멈추지 않는다 — 재개 판정은 onReady
      broadcaster.stop()
    }
  }, [isBroadcaster, broadcaster, store])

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
  // 화면이 어긋나지 않게 한다(PR #36 L5)
  useEffect(() => {
    const prefs = loadMetronomeGain(browserMetronomePrefsStorage(), user?.id)
    store.patch('local', { metronomeVolume: prefs.volume, metronomeMuted: prefs.muted })
    if (isNativeApp()) {
      engineSetMetronomeGain(prefs.volume, prefs.muted).catch((err) => console.warn('[Native] 메트로놈 볼륨 실패:', engineErrorMessage(err)))
    }
    const sound = loadMetronomeSound(browserMetronomePrefsStorage(), user?.id)
    store.patch('local', { metronomeSound: sound.sound, metronomeAccent: sound.accent })
    if (isNativeApp()) {
      engineSetMetronomeSound(sound.sound, sound.accent).catch((err) => console.warn('[Native] 메트로놈 소리 실패:', engineErrorMessage(err)))
    }
  }, [user?.id, store])

  const runtime = useMemo<RoomRuntime>(() => ({ store, actions }), [store, actions])
  return <RoomRuntimeContext.Provider value={runtime}>{children}</RoomRuntimeContext.Provider>
}
