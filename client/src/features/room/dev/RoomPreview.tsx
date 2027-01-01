import type { BackingCommands } from '../../../native/backingSession'
import type { PaCommands } from '../../../native/paSession'
import type { PeerStats } from '../../../native/engineApi'
import { backingHistoryKey } from '../backingHistoryApi'
import { PREVIEW_BACKINGS, PREVIEW_BACKING_HISTORY, previewBacking, previewBackingCommands } from './previewBacking'
import { lazy, Suspense, useEffect, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { usePreviewQuery } from '../../../shared/lib/usePreviewQuery'
import { roomKeys } from '../../rooms'
// 화면은 앱과 같은 지연 묶음에서 받는다 — 여기서 정적으로 import하면 화면 코드가 웹 첫 화면과 함께 쓰는 묶음으로 올라간다(e2e/bundle-budget)
import { DesktopRoom } from '../components/desktop/desktopRoomLoader'
import { FloatingMiniPlayer } from '../components/FloatingMiniPlayer'
import { SessionEndedNotice } from '../components/SessionEndedNotice'
import { SignOutConfirm } from '../components/signOut/signOutConfirmLoader'
import { RecordingsModal, RoomInfoModal, RoomSettingsModal } from '../components/spectator/lazyParts'
import { SpectatorRoom } from '../components/spectator/SpectatorRoom'
import { useRoomSettingsForm } from '../hooks/useRoomSettingsForm'
import { DEFAULT_MIX, instrumentUsage } from '../roomDetailModel'
import { RoomRuntimeContext, useRoomPerform, type RoomActions, type RoomRuntime } from '../state/roomHooks'
import { RoomSessionStore } from '../state/roomSessionStore'
import { PREVIEW_LEVELS, PREVIEW_PA, PREVIEW_PHOTO, PREVIEW_RECORDINGS, PREVIEW_ROOM, PREVIEW_VIEWS, isMiniView, isWebView, previewPa, previewPerformerLevels, previewRoomState, type PreviewView } from './previewState'
import styles from './RoomPreview.module.css'

/**
 * 조작하면 화면이 따라 바뀌는 명령만 가짜 스토어에 잇는다(믹서·모니터링·마이크·클릭 크기·채팅).
 * 나머지 명령(입장·연주 시작·요청 처리·녹음 등)은 아무 일도 하지 않는다 — 엔진·서버가 없다.
 */
function previewActions(store: RoomSessionStore, backing: BackingCommands | null): RoomActions {
  const mix = (peerId: string, fields: Partial<{ volume: number; pan: number; muted: boolean }>) =>
    store.patch('mixer', (m) => ({ mixSettingsMap: { ...m.mixSettingsMap, [peerId]: { ...(m.mixSettingsMap[peerId] ?? DEFAULT_MIX), ...fields } } }))
  // 관객 PA: 조작하면 가짜 `pa` 슬라이스가 따라 바뀐다(서버·엔진 없음 — 권한이 없으면 실제처럼 거절한다)
  const pa: PaCommands = {
    set: (target, patch) => {
      if (!store.getSnapshot().pa.canControl) return false
      store.patch('pa', (v) => (target === 'master' ? { master: patch.gain ?? v.master } : { channels: { ...v.channels, [target]: { ...v.channels[target], ...patch } } }))
      return true
    },
    reset: () => {
      store.patch('pa', (v) => ({ master: 1, channels: Object.fromEntries(Object.keys(v.channels).map((id) => [id, { gain: 1, pan: 0, muted: false }])) }))
      return true
    },
    setListening: (listening) => store.patch('pa', { listening }),
    dismissNotice: () => store.patch('pa', { notice: null }),
  }
  const wired: Partial<RoomActions> = {
    pa: () => pa,
    backing: () => backing,
    setMixVolume: (peerId, volume) => mix(peerId, { volume }),
    setMixPan: (peerId, pan) => mix(peerId, { pan }),
    setMixMuted: (peerId, muted) => mix(peerId, { muted }),
    setMasterVolume: (masterVolume) => store.patch('mixer', { masterVolume }),
    setMasterPan: (masterPan) => store.patch('mixer', { masterPan }),
    toggleMasterMute: () => store.patch('mixer', (m) => ({ masterMuted: !m.masterMuted })),
    setMonitor: (isMonitoringEnabled, monitorGain) => store.patch('local', { isMonitoringEnabled, monitorGain }),
    toggleInputMuted: () => store.patch('perform', (p) => ({ inputMuted: !p.inputMuted })),
    setMetronomeVolume: (metronomeVolume, metronomeMuted) => store.patch('local', { metronomeVolume, metronomeMuted }),
    setMetronomeSound: (metronomeSound, metronomeAccent) => store.patch('local', { metronomeSound, metronomeAccent }),
    sendChatMessage: (message) =>
      store.update((s) => ({ chat: [...s.chat, { id: `chat-${s.chat.length}`, peerId: s.connection.clientId ?? 'me', nickname: s.connection.nickname, message, timestamp: 0 }] })),
    deleteRecording: (id) => store.patch('recording', (r) => ({ recordings: r.recordings.filter((x) => x.id !== id) })),
    markRecordingDownloaded: (id) =>
      store.patch('recording', (r) => ({ recordings: r.recordings.map((x) => (x.id === id ? { ...x, downloaded: true } : x)) })),
  }
  const nothing = () => {}
  return new Proxy(wired, { get: (target, key) => target[key as keyof RoomActions] ?? nothing }) as RoomActions
}

const THEMES = ['dark', 'light'] as const
const ENDED = ['signed-out', 'switched'] as const
const DIALOGS = ['info', 'settings', 'recordings', 'instrument', 'instrument-change', 'signout'] as const
/** 이 미리보기가 읽는 주소 이름 전부 — 여기 없는 이름이 오면 콘솔 오류(usePreviewQuery) */
/** ?recording=1 — 로그아웃 확인에서 녹음 중 */
const RECORDING_FLAG = ['1'] as const
/** ?latency=none — 지연 값이 없는 모습 */
const LATENCY_FLAG = ['none'] as const
/** ?stats=jitter — levels=move·live와 함께: 틱마다 연주자별 RTT·지터·버퍼·재생 지연도 조금씩 바뀐다(실제 엔진 통계에 가깝다) */
const STATS_FLAG = ['jitter'] as const
/** ?motion=step — 레벨 막대의 자동 낮춤(계단)을 억지로 켠다(기기가 느리지 않아도): 그 모습을 보고 비용을 잰다 */
const MOTION_FLAG = ['step'] as const
const QUERY_KEYS = ['view', 'theme', 'dialog', 'ended', 'recording', 'backing', 'latency', 'pa', 'photo', 'levels', 'stats', 'motion'] as const
type PreviewDialog = (typeof DIALOGS)[number]

// 악기 대화상자는 앱에서는 합주실 화면 묶음에 들어 있다 — 여기서 정적으로 import하면 그 묶음이 갈라지므로 따로 받는다
const InstrumentSelectModal = lazy(() => import('../components/InstrumentModals').then((m) => ({ default: m.InstrumentSelectModal })))
const InstrumentChangeModal = lazy(() => import('../components/InstrumentModals').then((m) => ({ default: m.InstrumentChangeModal })))

/** 방 화면 위에 대화상자 하나를 열어 둔 모습(닫기·저장 등은 아무 일도 하지 않는다) */
function DialogPreview({ dialog, isHost }: { dialog: PreviewDialog; isHost: boolean }) {
  const { peerInstruments } = useRoomPerform()
  const form = useRoomSettingsForm(PREVIEW_ROOM, PREVIEW_ROOM.id, undefined, isHost)
  const usage = (instrumentId: string) => instrumentUsage(peerInstruments, instrumentId)
  // 방 설정은 여는 순간 지금 방의 값으로 채워진다 — 미리보기도 한 번 열어 채운다
  const { openRoomSettings } = form
  useEffect(() => {
    if (dialog === 'settings') openRoomSettings()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 처음 한 번만(openRoomSettings는 그릴 때마다 새 함수다)
  }, [dialog])
  const nothing = () => {}
  switch (dialog) {
    case 'info':
      return (
        <RoomInfoModal
          room={PREVIEW_ROOM}
          hostNickname="도윤"
          participantCount={17}
          isHost={isHost}
          getInstrumentUsage={usage}
          onCopy={async () => {}}
          onSyncParticipants={nothing}
          onDeleteRoom={nothing}
          onClose={nothing}
        />
      )
    case 'settings':
      // 서버가 공개 여부·비밀번호를 내려 주는 방(그 칸들이 보인다)
      return <RoomSettingsModal room={{ ...PREVIEW_ROOM, is_private: false, has_password: true }} form={form} />
    case 'recordings':
      return <RecordingsModal recordings={PREVIEW_RECORDINGS} onDelete={nothing} onClose={nothing} />
    case 'instrument':
      return <InstrumentSelectModal slots={PREVIEW_ROOM.instrument_slots} getInstrumentUsage={usage} onSelect={nothing} onClose={nothing} />
    case 'instrument-change':
      return <InstrumentChangeModal slots={PREVIEW_ROOM.instrument_slots} myInstrument="vocal" getInstrumentUsage={usage} onRequest={nothing} onClose={nothing} />
    case 'signout':
      // 머리글의 로그아웃을 눌렀을 때(녹음 둘 중 하나는 내려받지 않음 — 목록 보기로 내려받으면 다시 센다)
      return <SignOutConfirm onConfirm={nothing} onCancel={nothing} />
  }
}

/**
 * 합주실 미리보기(/dev/room — 개발 서버와 e2e 빌드에만 있다). 엔진·서버 없이 가짜 상태로 화면을 그린다.
 * 데스크톱 앱 화면: ?view=performer(기본: 연주 중인 방장, 참여 요청이 온 모습) | member(연주 중인 일반 연주자) | viewer(앱에서 관람 중)
 * 웹 관람 화면: ?view=web(관람자) | web-host(웹으로 들어온 방장, 참여 요청이 온 모습) — 창을 1200×700(PC)·390×780(휴대폰)으로 본다
 * 미니 플레이어: ?view=mini(웹에서 관람하다 나간 모습) | mini-performer(앱에서 연주하다 나갔고 재연결 중) — 빈 바탕 위에 미니 플레이어만 그린다
 * 대화상자: ?dialog=info | settings | recordings | instrument | instrument-change | signout(로그아웃 전 확인, P2-34 ③ — &recording=1이면 녹음 중) — 고른 화면 위에 그 대화상자를 열어 둔다
 * 음원 함께 재생(P2-38, 연주 화면만): ?backing=empty | converting | confirm | loading | ready | playing | unsynced | error | undelivered | left | replacing — 없으면 음원 칸을 그리지 않는다
 * 로그인이 끝나 나옴 안내(P2-34 ⑤): ?ended=signed-out | switched — 빈 바탕 위에 그 안내만 그린다
 * 관객 PA(P2-30, 앱 화면만): ?pa=tab(관객 PA 탭) | listening(관객 소리 듣기 켬) | empty(연주자 없음) | undelivered(전달 안 됨 안내) | closed(권한이 없어져 탭이 닫힘)
 *   — 없으면 조절 권한이 없는 사람의 화면이다(탭 없음). view=performer는 연주 중인 권한자, view=viewer는 연주하지 않는 권한자("방송으로 듣는 중")
 * 프로필 사진(P2-32): ?photo=some — 나·서연·하린은 사진, 유나·도윤은 이름 첫 글자, 민재는 못 불러오는 주소(첫 글자) — 없으면 모두 첫 글자
 * 연주자별 레벨 막대(P2-32, 관람 화면·연주하지 않는 권한자의 관객 PA 탭): ?levels=still(고정 값) | move(움직인다) | zero(방송 담당이 바뀌는 사이 — 0) — 없으면 막대 없음
 * 레벨 막대 계단(UI A+ 3단계의 자동 낮춤): ?motion=step — 느린 기기에서 스스로 켜지는 계단 그리기를 억지로 켠다(<html data-level-motion>이 붙는다).
 *   levels=move·live와 함께 쓴다. 없으면 기기 빠르기를 살핀 결과를 따른다(평소)
 * 출력 지연 보정(P2-3c, 연주 화면만): ?latency=none이면 보정 없음(클릭 소리 단추 표시·팝업의 측정 안내) — 없으면 드라이버 보고
 * ?theme=dark(기본) | light — 테마는 이 화면의 바깥 컨테이너에만 건다(웹 화면 위아래의 사이트 머리글·바닥글은 실제 테마를 따른다).
 */
export function RoomPreview() {
  const { pick, pickOptional } = usePreviewQuery(QUERY_KEYS)
  const view = pickOptional(PREVIEW_VIEWS, 'view') ?? ('performer' satisfies PreviewView)
  const theme = pick(THEMES, 'theme')
  const dialog = pickOptional(DIALOGS, 'dialog') ?? undefined
  const isHost = view === 'performer' || view === 'web-host'
  const ended = pickOptional(ENDED, 'ended')
  const recordingNow = pickOptional(RECORDING_FLAG, 'recording') !== null
  const backing = pickOptional(PREVIEW_BACKINGS, 'backing')
  const latencyNone = pickOptional(LATENCY_FLAG, 'latency') !== null
  const pa = pickOptional(PREVIEW_PA, 'pa')
  const photos = pickOptional(PREVIEW_PHOTO, 'photo') !== null
  const levels = pickOptional(PREVIEW_LEVELS, 'levels')
  const statsJitter = pickOptional(STATS_FLAG, 'stats') !== null
  const steps = pickOptional(MOTION_FLAG, 'motion') !== null
  const qc = useQueryClient()
  const runtime = useMemo<RoomRuntime>(() => {
    // 미니 플레이어의 방 이름은 방 상세 캐시에서 온다
    qc.setQueryData(roomKeys.detail(PREVIEW_ROOM.id), PREVIEW_ROOM)
    const state = previewRoomState(view, photos)
    const store = new RoomSessionStore(ended ? { ...state, local: { ...state.local, sessionEnded: ended } } : state)
    // 로그아웃 전 확인: 녹음 둘(하나는 이미 내려받음)
    if (dialog === 'signout') store.patch('recording', { recordings: [PREVIEW_RECORDINGS[0], { ...PREVIEW_RECORDINGS[1], downloaded: true }], isRecording: recordingNow })
    // 음원 함께 재생: 가짜 상태·엔진 통계와 내 음원분리 기록(고르기 대화상자)
    let stats = state.perform.stats
    if (latencyNone && stats) {
      stats = { ...stats, metronome: { ...stats.metronome, outputLatencyMs: null, outputLatencySource: null } }
      store.patch('perform', { stats })
    }
    if (backing && stats) {
      const fake = previewBacking(backing)
      store.patch('perform', { backing: fake.view, stats: { ...stats, backing: fake.stats } })
      qc.setQueryData(backingHistoryKey(undefined), PREVIEW_BACKING_HISTORY)
    }
    if (pa) {
      // 연주자 없음: 아무도 연주하지 않는 방을 앱에서 보고 있는 권한자
      if (pa === 'empty') store.update({ roster: {}, viewer: { remoteAudioMap: {}, status: 'idle', error: null, networkStats: {} } })
      store.update({ pa: previewPa(store.getSnapshot(), pa) })
    }
    // 연주자별 레벨은 관람 연결로만 온다 — 연주 중인 화면에는 없다
    if (levels && state.perform.phase !== 'running') store.patch('levels', { performerLevels: previewPerformerLevels(levels) })
    return { store, actions: previewActions(store, backing ? previewBackingCommands(store) : null) }
  }, [view, ended, dialog, recordingNow, backing, latencyNone, pa, photos, levels, qc])

  // 다른 권한자가 관객 PA 패닝을 바꾼 것처럼: e2e가 window에 'preview-pa-remote' 이벤트({ peerId, pan })를 쏜다 — 잡고 있는 손잡이가 덮이지 않는지 본다
  useEffect(() => {
    const onRemote = (e: Event) => {
      const { peerId, pan } = (e as CustomEvent<{ peerId: string; pan: number }>).detail
      runtime.store.patch('pa', (v) => (v.channels[peerId] ? { channels: { ...v.channels, [peerId]: { ...v.channels[peerId], pan } } } : {}))
    }
    window.addEventListener('preview-pa-remote', onRemote)
    return () => window.removeEventListener('preview-pa-remote', onRemote)
  }, [runtime])

  // ?motion=step: 레벨 막대를 계단으로(자동 낮춤을 억지로 켠다). 움직임 조각은 화면과 같은 지연 조각에서 받는다 — 정적으로 import하지 않는다
  useEffect(() => {
    if (!steps) return
    let left = false
    const motion = import('../../../shared/ui/kit/levelMotion')
    void motion.then((m) => {
      if (!left) m.forceLevelSteps(true)
    })
    return () => {
      left = true
      void motion.then((m) => m.forceLevelSteps(false))
    }
  }, [steps])

  // 레벨을 정한 값으로: e2e가 window에 'preview-levels' 이벤트({ level: 0~1 })를 쏜다 — 막대·바늘이 그 값으로 가는 모습을 본다(잦아들다 0, 바늘의 방향)
  useEffect(() => {
    const { store } = runtime
    const onLevels = (e: Event) => {
      const { level } = (e as CustomEvent<{ level: number }>).detail
      if (store.getSnapshot().perform.phase === 'running') {
        store.patch('perform', (cur) =>
          cur.stats ? { stats: { ...cur.stats, inputLevel: level, outputLevel: level, paLevel: level, peers: cur.stats.peers.map((p) => ({ ...p, level })) } } : {},
        )
        return
      }
      store.patch('levels', (cur) => ({
        masterLevel: Math.round(level * 100),
        performerLevels: cur.performerLevels ? Object.fromEntries(Object.keys(cur.performerLevels).map((id) => [id, level])) : cur.performerLevels,
      }))
    }
    window.addEventListener('preview-levels', onLevels)
    return () => window.removeEventListener('preview-levels', onLevels)
  }, [runtime])

  // ?levels=move: 100 ms마다 값을 한꺼번에 바꾼다(성능 측정의 기준 — 단계마다 같은 조건으로 견준다)
  // ?levels=live: 실제 앱이 값을 받는 빠르기 — 연주 중인 화면은 엔진 통계 500 ms, 관람 화면은 전체 레벨 66 ms와 연주자별 레벨 100 ms가 따로 온다
  useEffect(() => {
    const { store } = runtime
    if (levels !== 'move' && levels !== 'live') return
    const live = levels === 'live'
    let tick = 0
    if (store.getSnapshot().perform.phase === 'running') {
      // 연주 중인 화면: 엔진 통계의 레벨(내 입력·피어·전체 출력·방송 믹스)을 바꾼다 — 채널 스트립과 관객 PA 탭의 방송 레벨 막대가 움직인다(성능 측정 e2e/tools/meter-perf)
      const step = live ? 5 : 1
      const wave = (i: number) => 0.12 + 0.86 * Math.abs(Math.sin(tick * (0.21 + i * 0.07) + i))
      // ?stats=jitter: 실제 통계처럼 회선 값도 틱마다 조금씩 다르다(처음 값 둘레로 — 화면의 지연 글자가 틱마다 바뀐다)
      const base = store.getSnapshot().perform.stats?.peers ?? []
      const sway = (i: number, k: number) => Math.sin(tick * (0.13 + k * 0.05) + i * 1.7 + k)
      const link = (p: PeerStats, i: number): Partial<PeerStats> => {
        const b = base[i]
        if (!statsJitter || !b) return {}
        return {
          rttMs: b.rttMs === null ? null : b.rttMs + 1.2 * sway(i, 0),
          jitterMs: Math.max(0, b.jitterMs + 0.3 * sway(i, 1)),
          bufferMs: b.bufferMs + 0.8 * sway(i, 2),
          playoutMs: p.playoutMs > 0 ? b.playoutMs + 0.8 * sway(i, 2) : p.playoutMs,
        }
      }
      const timer = setInterval(() => {
        tick += step
        store.patch('perform', (cur) =>
          cur.stats
            ? { stats: { ...cur.stats, inputLevel: wave(0), outputLevel: wave(6), paLevel: wave(7), peers: cur.stats.peers.map((p, i) => ({ ...p, level: wave(i + 1), ...link(p, i) })) } }
            : {},
        )
      }, 100 * step)
      return () => clearInterval(timer)
    }
    if (store.getSnapshot().levels.performerLevels === null) return
    // 관람 화면: 연주자별 레벨과 함께 방송 전체 레벨도 움직인다 — 방송 카드의 레벨 막대와 VU 바늘이 돈다(리뷰 #378 M3: 전에는 바늘이 측정에 들어가지 않았다)
    const master = (t: number) => Math.round(12 + 86 * Math.abs(Math.sin(t * 0.63 + 6)))
    const timers = [
      setInterval(() => {
        tick++
        store.patch('levels', live ? { performerLevels: previewPerformerLevels('move', tick) } : { performerLevels: previewPerformerLevels('move', tick), masterLevel: master(tick) })
      }, 100),
    ]
    if (live) {
      let masterTick = 0
      timers.push(setInterval(() => store.patch('levels', { masterLevel: master((masterTick += 0.66)) }), 66))
    }
    return () => timers.forEach(clearInterval)
  }, [runtime, levels, statsJitter])

  return (
    <div data-theme={theme} data-testid="room-preview">
      <RoomRuntimeContext.Provider value={runtime}>
        {ended ? (
          <div className={styles.stage}>
            <SessionEndedNotice />
          </div>
        ) : isMiniView(view) ? (
          <div className={styles.stage}>
            <FloatingMiniPlayer />
          </div>
        ) : isWebView(view) ? (
          <SpectatorRoom room={PREVIEW_ROOM} hostNickname="도윤" isHost={isHost} onLeave={() => {}} />
        ) : (
          <DesktopRoom room={PREVIEW_ROOM} hostNickname="도윤" isHost={isHost} onLeave={() => {}} initialMixerTab={pa && pa !== 'closed' ? 'pa' : undefined} />
        )}
        {dialog && (
          <Suspense fallback={null}>
            <DialogPreview dialog={dialog} isHost={isHost} />
          </Suspense>
        )}
      </RoomRuntimeContext.Provider>
    </div>
  )
}
