// 합주실 미리보기(/dev/room?backing=…)의 음원 함께 재생(P2-38) 가짜 상태와 명령. 엔진·서버가 없으므로 누르면 가짜 스토어만 바뀐다.
import { BACKING_RATE, type BackingServerState, type BackingView } from '../../../native/backingLogic'
import { backingErrorText } from '../../../native/backingMessages'
import type { BackingCommands } from '../../../native/backingSession'
import type { BackingStats } from '../../../native/engineApi'
import type { BackingHistoryItem } from '../backingHistoryApi'
import type { RoomSessionStore } from '../state/roomSessionStore'

/**
 * empty = 곡 없음, converting = 내 파일 변환 중, confirm = 품질 경고(HE-AAC)에 답을 기다림, loading = 받는 중,
 * ready = 준비(한 명은 받는 중, 한 명은 옛 앱), playing = 재생 중, unsynced = 시계를 맞추는 중,
 * error = 받지 못함, undelivered = 조작이 전달되지 않음, left = 기준 연주자가 나가 멈춤,
 * replacing = 재생 중에 바꿀 파일을 변환하는 중(고르기 대화상자를 닫은 모습)
 */
export const PREVIEW_BACKINGS = ['empty', 'converting', 'confirm', 'loading', 'ready', 'playing', 'unsynced', 'error', 'undelivered', 'left', 'replacing'] as const
export type PreviewBacking = (typeof PREVIEW_BACKINGS)[number]

const TRACK_ID = 'preview-track'
const DURATION = 245 * BACKING_RATE
const sec = (s: number) => s * BACKING_RATE

export const PREVIEW_BACKING_HISTORY: BackingHistoryItem[] = [
  { id: 'sep-1', title: 'Sweet Home Chicago', createdAt: new Date(2026, 11, 20).toISOString(), stems: 6, usable: true },
  { id: 'sep-2', title: '금요일 셔플 데모', createdAt: new Date(2026, 11, 14).toISOString(), stems: 6, usable: true },
  { id: 'sep-3', title: '옛날 녹음 (WAV)', createdAt: new Date(2026, 9, 2).toISOString(), stems: 6, usable: false },
]

const server = (over: Partial<BackingServerState> = {}): BackingServerState => ({
  seq: 3,
  track: { trackId: TRACK_ID, title: 'Sweet Home Chicago', source: 'stems', stems: ['vocals', 'drums', 'bass', 'piano', 'guitar', 'other'], durationFrames: DURATION },
  transport: { playing: false, posFrames: 0, startUs: null, refPeerId: null },
  stemsOn: { vocals: false },
  by: { clientId: 'seoyeon', nickname: '서연', action: 'load', at: 0 },
  // 나·서연·민재는 준비, 하린은 받는 중, 나머지 한 명은 준비를 알리지 않는다(옛 앱)
  ready: { me: 'ready', seoyeon: 'ready', minjae: 'ready', harin: 'loading' },
  ...over,
})

const stats = (state: BackingStats['state'], posSec: number, synced = true): BackingStats => ({
  trackId: TRACK_ID,
  playing: state === 'playing',
  posFrames: sec(posSec),
  startUs: state === 'playing' ? 1 : null,
  refPeerId: state === 'playing' ? 'seoyeon' : null,
  state,
  playPosFrames: sec(posSec),
  durationFrames: DURATION,
  synced,
  refClockUnsupported: false,
  syncErrorMs: synced && state === 'playing' ? 0.2 : null,
  speedPpm: synced && state === 'playing' ? 3 : null,
  speedLimited: 0,
  resyncs: 0,
  underrunFrames: 0,
  lateFrames: 0,
  memoryBytes: 12_000_000,
})

const BASE: BackingView = { server: null, load: { status: 'none', progress: 0, durationFrames: null }, pending: null, upload: null, gain: { gain: 1, muted: false, stems: {} }, error: null }
const LOADED = { status: 'ready', progress: 1, durationFrames: DURATION } as const
const error = (code: string) => ({ code, message: backingErrorText(code) })
// 재생 중인 모습들은 모두 준비된 방이다(준비 표시가 5초 뒤 바뀌지 않는다)
const ALL_READY = { me: 'ready', seoyeon: 'ready', minjae: 'ready', harin: 'ready', yuna: 'ready' } as const
const played = (posSec: number) => server({ ready: ALL_READY, transport: { playing: true, posFrames: sec(posSec), startUs: 1, refPeerId: 'seoyeon' }, by: { clientId: 'seoyeon', nickname: '서연', action: 'play', at: 0 } })

/** 미리보기 상태: 화면 상태(view)와 그때의 엔진 통계(없으면 null) */
export function previewBacking(kind: PreviewBacking): { view: BackingView; stats: BackingStats | null } {
  switch (kind) {
    case 'empty':
      return { view: BASE, stats: null }
    case 'converting':
      return { view: { ...BASE, upload: { phase: 'converting', progress: 0.42, name: 'shuffle-backing.m4a' } }, stats: null }
    case 'confirm':
      return { view: { ...BASE, upload: { phase: 'confirming', progress: null, name: 'shuffle-backing.m4a', warning: 'he-aac' } }, stats: null }
    case 'loading':
      return { view: { ...BASE, server: server({ ready: { seoyeon: 'ready', me: 'loading' } }), load: { status: 'loading', progress: 0.6, durationFrames: null } }, stats: null }
    case 'ready':
      return { view: { ...BASE, server: server(), load: LOADED }, stats: stats('ready', 0) }
    case 'playing':
      return { view: { ...BASE, server: played(83), load: LOADED }, stats: stats('playing', 83) }
    case 'unsynced':
      return { view: { ...BASE, server: played(83), load: LOADED, error: error('backing-unsynced') }, stats: stats('playing', 83, false) }
    case 'error':
      return { view: { ...BASE, server: server(), load: { status: 'error', progress: 0.3, durationFrames: null }, error: error('backing-download-failed') }, stats: null }
    case 'undelivered':
      return { view: { ...BASE, server: played(83), load: LOADED, error: error('backing-not-delivered') }, stats: stats('playing', 83) }
    case 'replacing':
      return { view: { ...BASE, server: played(83), load: LOADED, upload: { phase: 'converting', progress: 0.42, name: 'shuffle-backing.m4a' } }, stats: stats('playing', 83) }
    case 'left':
      return {
        view: {
          ...BASE,
          server: server({ ready: ALL_READY, transport: { playing: false, posFrames: sec(83), startUs: null, refPeerId: null }, by: { clientId: 'seoyeon', nickname: '서연', action: 'pause', reason: 'left', at: 0 } }),
          load: LOADED,
        },
        stats: stats('paused', 83),
      }
  }
}

/** 누르면 화면이 따라 바뀌는 가짜 명령(곡 넣기·내려받기는 아무 일도 하지 않는다) */
export function previewBackingCommands(store: RoomSessionStore): BackingCommands {
  const view = () => store.getSnapshot().perform.backing ?? BASE
  const set = (fields: Partial<BackingView>) => store.patch('perform', { backing: { ...view(), ...fields } })
  // 서버가 답한 것처럼: 순서를 올리고 내가 한 조작으로 적는다
  const act = (action: string, over: Partial<BackingServerState>) => {
    const s = view().server
    if (s) set({ server: { ...s, seq: s.seq + 1, by: { clientId: 'me', nickname: '', action, at: 0 }, ...over }, error: null })
  }
  const move = (state: BackingStats['state'], posFrames: number) =>
    store.patch('perform', (p) => (p.stats ? { stats: { ...p.stats, backing: { ...stats(state, 0), posFrames, playPosFrames: posFrames } } } : {}))
  const pos = () => store.getSnapshot().perform.stats?.backing?.playPosFrames ?? 0
  return {
    play: async (posFrames) => {
      const at = posFrames ?? pos()
      act('play', { transport: { playing: true, posFrames: at, startUs: 1, refPeerId: 'me' } })
      move('playing', at)
    },
    pause: async () => {
      act('pause', { transport: { playing: false, posFrames: pos(), startUs: null, refPeerId: null } })
      move('paused', pos())
    },
    seek: async (posFrames) => {
      const playing = view().server?.transport.playing ?? false
      act('seek', { transport: { playing, posFrames, startUs: playing ? 1 : null, refPeerId: playing ? 'me' : null } })
      move(playing ? 'playing' : 'paused', posFrames)
    },
    setStem: async (stem, on) => act('stem', { stemsOn: { ...view().server?.stemsOn, [stem]: on } }),
    unload: async () => set({ server: null, load: BASE.load, error: null }),
    uploadFile: async () => false,
    cancelUpload: () => set({ upload: null }),
    answerReduced: () => set({ upload: null }),
    chooseHistory: async () => false,
    retryLoad: () => set({ error: null, load: { status: 'loading', progress: 0, durationFrames: null } }),
    setGain: (gain) => set({ gain }),
    clearError: () => set({ error: null }),
  }
}
