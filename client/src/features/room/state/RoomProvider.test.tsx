// @vitest-environment jsdom
// RoomProvider 조립 확인: 선택 구독(리렌더 범위), 디스패처 → 스토어, 합주실 입장 중 앱 업데이트 보류(setUpdaterInRoom)
import { act, cleanup, render } from '@testing-library/react'
import { Profiler, useContext } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SignalPayload } from './useSignaling'

const h = await vi.hoisted(async () => {
  const { createFakePerformSession } = await import('../../../native/testing/fakePerformSession')
  const session = createFakePerformSession()
  return {
    session,
    signaling: { handlers: null as null | { onMessage: (p: SignalPayload) => void }, send: vi.fn() },
    setInRoom: vi.fn(),
    /** RoomProvider 본문이 실행된 횟수 (useAudioSettings는 Provider만 부른다) */
    providerRenders: 0,
    /** 로그인 사용자(기본은 게스트) */
    user: null as null | { id: string; app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown> },
  }
})

vi.mock('../../auth', () => ({
  useAuth: () => ({ user: h.user }),
  isSigningOutHere: () => false,
  // 진짜 함수처럼 app_metadata만 읽는다(걸러 내는 규칙은 auth/profilePhoto.test.ts)
  profilePhotoOf: (user: typeof h.user) => (typeof user?.app_metadata?.profile_photo_url === 'string' ? user.app_metadata.profile_photo_url : ''),
}))
vi.mock('../../settings', () => {
  const settings = { setEngineInUse: () => {}, issues: [], stopTest: async () => {}, config: {} }
  return {
    useAudioSettings: () => {
      h.providerRenders++
      return settings
    },
  }
})
vi.mock('../../../native/updaterGate', () => ({ setUpdaterInRoom: h.setInRoom }))
vi.mock('../../../native/useNativeSession', () => ({
  // 실제 훅처럼 세션 상태는 돌려주지 않는다(Provider는 스토어 미러에서 읽는다)
  useNativeSession: () => ({ session: h.session }),
}))
// 엔진 믹스 소스·관람 방송 (Provider는 runtimeLoader.createMixBridge로 만든다)
vi.mock('../../../native/runtimeLoader', () => ({
  createMixBridge: () => ({
    mixSource: { invalidate() {}, resume() {} },
    broadcaster: { stop() {}, start: async () => {}, syncViewers() {}, hasPeer: () => false },
  }),
  // 관객 PA 세션(P2-30)은 데스크톱 앱에만 있다 — 여기서는 웹처럼 없다(Provider에 붙었을 때는 paWiring.test.tsx)
  createPaSession: () => () => null,
}))
vi.mock('./useSignaling', async (importOriginal) => {
  const { useRef } = await import('react')
  return {
    ...(await importOriginal<object>()),
    useSignaling: (handlers: { onMessage: (p: SignalPayload) => void }) => {
      h.signaling.handlers = handlers
      const clientIdRef = useRef<string | null>('me')
      return { clientIdRef, send: h.signaling.send, isOpen: () => true, authenticated: null, restart: () => {} }
    },
  }
})

import { createQueryWrapper } from '../../../shared/test/queryWrapper'
import { FloatingMiniPlayer } from '../components/FloatingMiniPlayer'
import { pickMetronomeSync, pickRecordStats } from './engineStatsPicks'
import { ReconnectBanner } from '../components/ReconnectBanner'
import { RoomProvider } from './RoomProvider'
import {
  RoomRuntimeContext,
  useRoomChat,
  useRoomConnection,
  useRoomEngineStats,
  useRoomMixer,
  useRoomPerform,
  useRoomRecordings,
  useRoomRequests,
  useRoomTelemetry,
  type RoomActions,
} from './roomHooks'
import type { RoomSessionStore } from './roomSessionStore'
import { DEMOTED_MESSAGE } from './signalReducer'

const renders = { chat: 0, mini: 0, detail: 0, stats: 0, levels: 0, connection: 0, banner: 0, metro: 0, rec: 0, peerStats: 0 }
let joinRoom: RoomActions['joinRoom'] = () => {}
let leaveRoom: RoomActions['leaveRoom'] = () => {}
let peers: string[] = []
let store: RoomSessionStore
let actions: RoomActions

function ChatProbe() {
  renders.chat++
  useRoomChat()
  return null
}
/** RoomDetail(화면 본체)이 구독하는 훅 다섯 개와 같다 */
function DetailProbe() {
  renders.detail++
  useRoomConnection()
  useRoomPerform()
  useRoomMixer()
  useRoomRequests()
  useRoomRecordings()
  return null
}
function StatsProbe() {
  renders.stats++
  useRoomTelemetry('engineStats')
  return null
}
function LevelsProbe() {
  renders.levels++
  useRoomTelemetry('audioLevels')
  return null
}
/** MetronomePanel·NativeRecordingControl과 같은 조각, 연주자 패널의 피어 통계 */
function MetroProbe() {
  renders.metro++
  useRoomEngineStats(pickMetronomeSync)
  return null
}
function RecProbe() {
  renders.rec++
  useRoomEngineStats(pickRecordStats)
  return null
}
function PeerStatsProbe() {
  renders.peerStats++
  useRoomTelemetry('peerEngineStats')
  return null
}
function ConnectionProbe() {
  renders.connection++
  const c = useRoomConnection()
  joinRoom = c.joinRoom
  leaveRoom = c.leaveRoom
  peers = c.peers
  return null
}
function StoreGrab() {
  store = useContext(RoomRuntimeContext)!.store
  actions = useContext(RoomRuntimeContext)!.actions
  return null
}

const message = (p: SignalPayload) => act(() => h.signaling.handlers!.onMessage(p))

beforeEach(() => {
  Object.assign(renders, { chat: 0, mini: 0, detail: 0, stats: 0, levels: 0, connection: 0, banner: 0, metro: 0, rec: 0, peerStats: 0 })
  h.providerRenders = 0
  h.user = null
  h.signaling.send.mockClear()
  h.setInRoom.mockClear()
  h.session.set({ phase: 'idle', instrument: null, stats: null })
  render(
    <MemoryRouter>
      <RoomProvider>
        <StoreGrab />
        <ChatProbe />
        {/* 실제 미니 플레이어(훅 네 개 구독)를 그대로 그려 렌더 횟수를 센다 */}
        <Profiler id="mini" onRender={() => renders.mini++}>
          <FloatingMiniPlayer />
        </Profiler>
        <DetailProbe />
        {/* 재연결 안내 띠 (P1-15b) */}
        <Profiler id="banner" onRender={() => renders.banner++}>
          <ReconnectBanner />
        </Profiler>
        <StatsProbe />
        <LevelsProbe />
        <MetroProbe />
        <RecProbe />
        <PeerStatsProbe />
        <ConnectionProbe />
      </RoomProvider>
    </MemoryRouter>,
    { wrapper: createQueryWrapper().wrapper },
  )
})
afterEach(() => cleanup())

const enginePeer = (level: number) => ({ peerId: 'a', level }) as never

describe('RoomProvider', () => {
  it('입장하면 join을 보내고 앱 업데이트 설치를 보류, 퇴장하면 해제한다', () => {
    expect(h.setInRoom).toHaveBeenLastCalledWith(false)
    act(() => joinRoom('r1'))
    expect(h.signaling.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'join', roomId: 'r1' }))
    expect(h.setInRoom).toHaveBeenLastCalledWith(true)
    act(() => leaveRoom())
    expect(h.signaling.send).toHaveBeenLastCalledWith({ type: 'leave' })
    expect(h.setInRoom).toHaveBeenLastCalledWith(false)
  })

  it('나가기를 겹쳐 불러도 leave는 한 번이다 (연타, 나가기 뒤 화면이 내려갈 때의 정리)', () => {
    act(() => joinRoom('r1'))
    h.signaling.send.mockClear()
    act(() => {
      leaveRoom()
      actions.exitMiniPlayerMode()
      leaveRoom()
    })
    expect(h.signaling.send.mock.calls).toEqual([[{ type: 'leave' }]])
  })

  it('미니 플레이어: 돌아가기는 방 id만 주고 합주실 화면이 뜰 때(clear) 꺼진다. 다시 나가면 매번 켜진다', () => {
    act(() => joinRoom('r1'))
    for (let i = 0; i < 2; i++) {
      act(() => actions.enterMiniPlayerMode())
      expect(store.getSnapshot().miniPlayer.active).toBe(true)
      let target: string | null = null
      act(() => { target = actions.returnToRoom() })
      expect(target).toBe('r1')
      expect(store.getSnapshot().miniPlayer.active).toBe(true)
      act(() => actions.clearMiniPlayerMode())
      expect(store.getSnapshot().miniPlayer.active).toBe(false)
    }
    act(() => leaveRoom())
    act(() => actions.enterMiniPlayerMode())
    expect(store.getSnapshot().miniPlayer.active).toBe(false)
    expect(actions.returnToRoom()).toBeNull()
  })

  it('엔진 시작 중에는 연주자 수에 나를 세지 않는다 (합주실 화면과 같다, #268 결함 13)', () => {
    act(() => joinRoom('r1'))
    act(() => actions.enterMiniPlayerMode())
    // 미니 플레이어의 연주자 수(마이크 아이콘 옆 숫자)
    const count = () => document.querySelector('[aria-label="미니 플레이어"] [title^="연주자 "]')!.textContent!
    act(() => h.session.set({ phase: 'starting', instrument: 'drums' }))
    expect(count()).toBe('0')
    act(() => h.session.set({ phase: 'running', instrument: 'drums' }))
    expect(Number(count())).toBeGreaterThan(0)
  })

  it('음소거(마스터·내 입력)는 다음 방으로 이어지지 않고, 같은 세션의 미니 플레이어 왕복에는 유지된다. 볼륨은 그대로', () => {
    const setInputMuted = vi.fn()
    h.session.setInputMuted = setInputMuted
    act(() => joinRoom('r1'))
    act(() => {
      actions.setMasterVolume(0.4)
      actions.toggleMasterMute()
      h.session.set({ inputMuted: true })
    })
    act(() => actions.enterMiniPlayerMode())
    act(() => { actions.returnToRoom() })
    act(() => actions.clearMiniPlayerMode())
    expect(store.getSnapshot().mixer.masterMuted).toBe(true)
    expect(store.getSnapshot().perform.inputMuted).toBe(true)
    expect(setInputMuted).not.toHaveBeenCalled()

    act(() => leaveRoom())
    act(() => joinRoom('r2'))
    expect(store.getSnapshot().mixer).toMatchObject({ masterMuted: false, masterVolume: 0.4 })
    expect(setInputMuted.mock.calls).toEqual([[false]])
    act(() => h.session.set({ inputMuted: false }))
  })

  it('나간 뒤 늦게 온 room-state는 참가자·입장 완료 상태를 남기지 않는다', () => {
    act(() => joinRoom('r1'))
    act(() => leaveRoom())
    message({ type: 'room-state', peerIds: ['a'], participants: [{ oderId: 'a', isPerforming: true, instrument: 'bass' }], isHost: false })
    expect(store.getSnapshot().connection).toMatchObject({ roomJoined: false, peers: [] })
    expect(store.getSnapshot().roster).toEqual({})
  })

  it('관람자로 내려지면(P2-9) 엔진을 알림 없이 멈추고 안내한다 — native-leave·stop-performing은 보내지 않는다', () => {
    const stop = vi.spyOn(h.session, 'stop')
    act(() => joinRoom('r1'))
    act(() => h.session.set({ phase: 'running', instrument: 'bass' }))
    h.signaling.send.mockClear()
    message({ type: 'demoted-to-viewer' })
    expect(stop).toHaveBeenCalledWith({ notify: false, error: DEMOTED_MESSAGE })
    expect(h.signaling.send).not.toHaveBeenCalled()
    stop.mockRestore()
  })

  it('내려진 뒤(엔진 정지 안내)·관람 연결 실패 뒤 퇴장하면 다음 방에 옛 안내가 남지 않는다', () => {
    const clear = vi.spyOn(h.session, 'clearError').mockImplementation(() => h.session.set({ error: null }))
    act(() => joinRoom('r1'))
    // 내려짐: 세션은 이미 idle이고 안내만 남아 있다(stop은 idle이면 error를 지우지 않는다)
    act(() => h.session.set({ phase: 'idle', error: DEMOTED_MESSAGE }))
    act(() => store.patch('viewer', { error: '방송 연결에 실패했습니다. 잠시 후 다시 연결됩니다.' }))
    expect(store.getSnapshot().derived.rtcError).toBe(DEMOTED_MESSAGE)
    act(() => leaveRoom())
    act(() => joinRoom('r2'))
    expect(store.getSnapshot().derived.rtcError).toBeNull()
    expect(store.getSnapshot().derived.rtcStatus).toBe('idle')
    clear.mockRestore()
  })

  it('연주가 끝나면 내 악기 변경 요청 상태(변경 요청 중)를 비운다 — 서버도 stop-performing에서 요청을 지운다', () => {
    act(() => joinRoom('r1'))
    act(() => h.session.set({ phase: 'running', instrument: 'bass' }))
    message({ type: 'instrument-change-request-sent', newInstrument: 'guitar' })
    expect(store.getSnapshot().requests.myInstrumentChangeStatus).toBe('pending')
    act(() => h.session.set({ phase: 'idle', instrument: null }))
    expect(store.getSnapshot().requests.myInstrumentChangeStatus).toBe('none')
  })

  it('연주가 시작되면 내 참여 요청 상태(승인 대기 중)를 비운다 — 서버도 start-performing 성공 때 요청을 지운다 (#199 L-1)', () => {
    act(() => joinRoom('r1'))
    act(() => store.patch('requests', (r) => ({ perform: { ...r.perform, myStatus: 'pending' as const, myInstrument: 'bass', requestOutstanding: true } })))
    act(() => h.session.set({ phase: 'running', instrument: 'bass' }))
    expect(store.getSnapshot().requests.perform).toMatchObject({ myStatus: 'none', requestOutstanding: false })
    // 연주를 멈춰도 "승인 대기 중"이 다시 보이지 않는다
    act(() => h.session.set({ phase: 'idle', instrument: null }))
    expect(store.getSnapshot().requests.perform.myStatus).toBe('none')
  })

  it('방장 명령 demotePerformer는 demote-performer {targetId}를 보낸다', () => {
    act(() => joinRoom('r1'))
    act(() => actions.demotePerformer('a'))
    expect(h.signaling.send).toHaveBeenLastCalledWith({ type: 'demote-performer', targetId: 'a' })
  })

  it('내 프로필 사진(P2-32)은 내 로그인 정보(app_metadata)에서 읽어 내 연주자 항목에 붙인다(profilePhotoOf) — room-state에 실린 내 값은 쓰지 않고, participant-updated로 알린 값은 앞선다', () => {
    const mine = 'https://api.example/api/storage/avatars/u1/1-x.webp'
    cleanup()
    h.user = { id: 'u1', app_metadata: { profile_photo_url: mine }, user_metadata: { nickname: '도윤', profile_photo_url: 'https://evil.example/x.png' } }
    render(
      <MemoryRouter>
        <RoomProvider>
          <StoreGrab />
        </RoomProvider>
      </MemoryRouter>,
      { wrapper: createQueryWrapper().wrapper },
    )
    expect(store.getSnapshot().connection.avatarUrl).toBe(mine)
    act(() => actions.joinRoom('r1'))
    act(() => store.patch('connection', { clientId: 'me' }))
    act(() => h.session.set({ phase: 'running', instrument: 'drums' }))
    message({ type: 'room-state', peerIds: ['me'], participants: [{ oderId: 'me', instrument: 'drums', isPerforming: true, avatarUrl: 'https://cdn.example/avatars/other/9-z.webp' }] })
    expect(store.getSnapshot().derived.peerInstruments.me).toEqual({ peerId: 'me', instrument: 'drums', nickname: '도윤', isHost: false, avatarUrl: mine })
    // 연주 중에 서버가 내 사진이 바뀌었다고 알리면(다른 기기에서 바꿈) 그 값이 앞선다 — 남이 보는 것과 같게
    const next = 'https://api.example/api/storage/avatars/u1/2-y.webp'
    message({ type: 'participant-updated', oderId: 'me', avatarUrl: next })
    expect(store.getSnapshot().derived.peerInstruments.me.avatarUrl).toBe(next)
    message({ type: 'participant-updated', oderId: 'me', avatarUrl: null })
    expect('avatarUrl' in store.getSnapshot().derived.peerInstruments.me).toBe(false)
  })

  it('게스트는 사진이 없다(내 연주자 항목에 avatarUrl 필드가 없다)', () => {
    expect(store.getSnapshot().connection.avatarUrl).toBe('')
    act(() => joinRoom('r1'))
    act(() => store.patch('connection', { clientId: 'me' }))
    act(() => h.session.set({ phase: 'running', instrument: 'drums' }))
    expect('avatarUrl' in store.getSnapshot().derived.peerInstruments.me).toBe(false)
  })

  it('room-state 메시지가 스토어를 거쳐 화면에 반영된다', () => {
    act(() => joinRoom('r1'))
    message({ type: 'room-state', peerIds: ['me', 'a'], participants: [] })
    expect(peers).toEqual(['a'])
  })

  it('엔진 통계(500ms)가 바뀌면 통계를 구독한 컴포넌트만 다시 그린다 — 미니 플레이어·화면 본체·Provider는 0', () => {
    act(() => joinRoom('r1'))
    act(() => store.patch('miniPlayer', { active: true }))
    act(() => h.session.set({ phase: 'running', instrument: 'guitar', stats: { peers: [enginePeer(0)], inputLevel: 0, outputLevel: 0 } }))
    const before = { ...renders }
    const providerBefore = h.providerRenders
    for (let i = 1; i <= 5; i++) {
      act(() => h.session.set({ stats: { peers: [enginePeer(i / 10)], inputLevel: i / 10, outputLevel: 0 } }))
    }
    expect(renders.stats - before.stats).toBe(5)
    expect(renders.levels - before.levels).toBe(5) // 연주 중 레벨 미터는 엔진 피어 레벨
    expect(renders.mini).toBe(before.mini)
    expect(renders.detail).toBe(before.detail)
    expect(renders.chat).toBe(before.chat)
    expect(renders.connection).toBe(before.connection)
    expect(renders.banner).toBe(before.banner)
    expect(h.providerRenders).toBe(providerBefore)
  })

  it('통계 틱마다 박·클릭 수만 바뀌면 메트로놈·녹음 조각 구독자는 다시 그리지 않고, 동기·녹음 시간이 바뀌면 그린다', () => {
    const metro = (beat: number, synced = true) => ({
      synced, beat, clicks: beat, outputLatencyMs: 3.5, outputLatencySource: 'driver', running: true, bpm: 120, beatsPerBar: 4, startUs: 0,
    })
    const rec = (durationSec: number) => ({ folder: 'f', format: 'wav24', sampleRate: 48000, durationSec, bytes: 1, tracks: 1, droppedFrames: 0, error: null })
    act(() => joinRoom('r1'))
    act(() => h.session.set({ phase: 'running', instrument: 'guitar', stats: { peers: [], inputLevel: 0, outputLevel: 0, metronome: metro(0), recording: null } }))
    const before = { ...renders }
    for (let i = 1; i <= 5; i++) {
      act(() => h.session.set({ stats: { peers: [], inputLevel: i / 10, outputLevel: 0, metronome: metro(i), recording: null } }))
    }
    expect(renders.stats - before.stats).toBe(5) // engineStats 전체 구독자는 매번
    expect(renders.metro).toBe(before.metro)
    expect(renders.rec).toBe(before.rec)
    act(() => h.session.set({ stats: { peers: [], inputLevel: 0, outputLevel: 0, metronome: metro(6, false), recording: rec(1) } }))
    expect(renders.metro - before.metro).toBe(1)
    expect(renders.rec - before.rec).toBe(1)
    // 같은 녹음 상태가 새 객체로 다시 와도 그대로
    act(() => h.session.set({ stats: { peers: [], inputLevel: 0, outputLevel: 0, metronome: metro(7, false), recording: rec(1) } }))
    expect(renders.rec - before.rec).toBe(1)
    act(() => h.session.set({ stats: { peers: [], inputLevel: 0, outputLevel: 0, metronome: metro(8, false), recording: rec(2) } }))
    expect(renders.rec - before.rec).toBe(2)
  })

  it('엔진 통계가 새 객체로 와도 피어 통계·레벨 값이 그대로면 그 구독자는 다시 그리지 않는다', () => {
    const peer = (level: number) => ({ peerId: 'a', state: 'connected', path: 'lan', rttMs: 5, jitterMs: 1, bufferMs: 10, level }) as never
    act(() => joinRoom('r1'))
    act(() => h.session.set({ phase: 'running', instrument: 'guitar', stats: { peers: [peer(0)], inputLevel: 0, outputLevel: 0 } }))
    const before = { ...renders }
    const peerStatsBefore = store.getSnapshot().derived.peerEngineStats
    for (let i = 0; i < 5; i++) {
      act(() => h.session.set({ stats: { peers: [peer(0)], inputLevel: 0, outputLevel: 0 } }))
    }
    expect(renders.stats - before.stats).toBe(5)
    expect(renders.peerStats).toBe(before.peerStats)
    expect(renders.levels).toBe(before.levels)
    expect(store.getSnapshot().derived.peerEngineStats).toBe(peerStatsBefore)
    act(() => h.session.set({ stats: { peers: [peer(0.5)], inputLevel: 0, outputLevel: 0 } }))
    expect(renders.peerStats - before.peerStats).toBe(1)
    expect(renders.levels - before.levels).toBe(1)
    expect(store.getSnapshot().derived.audioLevels).toEqual({ a: 50 })
  })

  it('password-busy 재입장 예약은 Provider가 내려가면 취소된다(언마운트 뒤 join을 보내지 않는다)', () => {
    vi.useFakeTimers()
    try {
      act(() => joinRoom('r1'))
      message({ type: 'error', code: 'password-busy', retryAfterMs: 1000 })
      h.signaling.send.mockClear()
      cleanup()
      vi.advanceTimersByTime(10_000)
      expect(h.signaling.send).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('웹 믹서 레벨(66ms)이 바뀌면 레벨을 구독한 컴포넌트만 다시 그린다 — 미니 플레이어·화면 본체·Provider는 0', () => {
    act(() => joinRoom('r1'))
    act(() => store.patch('miniPlayer', { active: true }))
    const before = { ...renders }
    const providerBefore = h.providerRenders
    for (let i = 1; i <= 5; i++) {
      act(() => store.patch('levels', { audioLevels: { a: i / 10 }, masterLevel: i / 10 }))
    }
    expect(renders.levels - before.levels).toBe(5)
    expect(renders.stats).toBe(before.stats)
    expect(renders.mini).toBe(before.mini)
    expect(renders.detail).toBe(before.detail)
    expect(renders.chat).toBe(before.chat)
    expect(h.providerRenders).toBe(providerBefore)
  })

  it('녹음 시간(1s)이 바뀌어도 화면 본체(목록만 구독)는 다시 그리지 않는다', () => {
    act(() => store.patch('recording', { isRecording: true }))
    const before = { ...renders }
    for (let i = 1; i <= 3; i++) {
      act(() => store.patch('recording', { recordingDuration: i }))
    }
    expect(renders.detail).toBe(before.detail)
    expect(renders.mini).toBe(before.mini)
  })

  it('대기 요청이 없던 참가자가 나가도 요청 구독자는 그대로, 연결 구독자만 다시 그린다', () => {
    act(() => joinRoom('r1'))
    message({ type: 'room-state', peerIds: ['me', 'a'], participants: [] })
    const requestsBefore = store.getSnapshot().requests
    const before = { ...renders }
    message({ type: 'participant-left', oderId: 'a' })
    expect(peers).toEqual([])
    expect(store.getSnapshot().requests).toBe(requestsBefore)
    expect(renders.connection - before.connection).toBe(1)
  })

  it('채팅이 오면 채팅을 구독한 컴포넌트만 다시 그린다', () => {
    const before = { ...renders }
    message({ type: 'chat', oderId: 'a', message: 'hi', nickname: 'A', timestamp: 1 })
    expect(renders.chat - before.chat).toBe(1)
    expect(renders.stats).toBe(before.stats)
    expect(renders.mini).toBe(before.mini)
    expect(renders.detail).toBe(before.detail)
  })
})
