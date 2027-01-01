// 합주실 미리보기(/dev/room)의 가짜 상태. 엔진·서버 없이 화면을 채우는 고정 값이다(시안의 예시 방을 따른다).
import type { EngineStats, PeerStats } from '../../../native/engineApi'
import { EMPTY_PA, type PaView } from '../../../native/paView'
import type { DetailRoom } from '../roomDetailModel'
import { initialRoomState, type RoomState } from '../state/roomSessionStore'
import type { PeerInstrument } from '../state/roomState'
import type { Recording } from '../state/roomHooks'
import { engineStatsFixture, metronomeStatsFixture, peerStatsFixture } from '../../../native/testing/engineStats'

/**
 * 데스크톱 앱: performer = 연주 중인 방장(참여 요청이 온 모습), member = 연주 중인 일반 연주자, viewer = 앱에서 관람 중.
 * 웹 관람: web = 관람자, web-host = 웹으로 들어온 방장(참여 요청이 온 모습)
 * 미니 플레이어: mini = 웹에서 관람하다 다른 화면으로 나간 모습, mini-performer = 앱에서 연주하다 나갔고 서버에 다시 연결하는 중인 모습
 */
export type PreviewView = 'performer' | 'member' | 'viewer' | 'web' | 'web-host' | 'mini' | 'mini-performer'

export const PREVIEW_VIEWS: readonly PreviewView[] = ['performer', 'member', 'viewer', 'web', 'web-host', 'mini', 'mini-performer']

/** 웹 관람 화면으로 그리는 보기 */
export const isWebView = (view: PreviewView) => view === 'web' || view === 'web-host'
export const isMiniView = (view: PreviewView) => view === 'mini' || view === 'mini-performer'

const ME = 'me'

export const PREVIEW_ROOM: DetailRoom = {
  id: 'preview-room',
  title: '금요일 밤 블루스 잼',
  description: '매주 금요일 10시, 셔플 위주로 편하게 연주해요.',
  host_id: 'preview-host',
  max_participants: 20,
  current_participants: 17,
  status: 'open',
  genre: '블루스',
  tags: [],
  free_join: false,
  instrument_slots: [
    { instrument: 'vocal', count: 1 },
    { instrument: 'guitar', count: 2 },
    { instrument: 'bass', count: 1 },
    { instrument: 'keyboard', count: 1 },
    { instrument: 'drums', count: 1 },
  ],
}

const performer = (peerId: string, nickname: string, instrument: string, isHost = false): PeerInstrument => ({ peerId, nickname, instrument, isHost })

const HOST = performer('doyun', '도윤', 'guitar', true)
const OTHERS: PeerInstrument[] = [performer('seoyeon', '서연', 'bass'), performer('minjae', '민재', 'drums'), performer('harin', '하린', 'keyboard'), performer('yuna', '유나', 'guitar')]

const peerStats = (peerId: string, rttMs: number, level: number, over: Partial<PeerStats> = {}): PeerStats =>
  peerStatsFixture({
  peerId,
  state: 'connected',
  path: 'public',
  rttMs,
  jitterMs: 0.6,
  bufferMs: 6,
  targetMs: 6,
  concealPct: 0,
  corrTimePct: 0,
  maxCorrCents: 0,
  lossPct: 0,
  late: 0,
  concealed: 0,
  level,
  playoutMs: 9,
  remoteInputBufferMs: 2.7,
  remoteFrameMs: 2.5,
  remoteInputIncludesResampler: true,
  remoteCodecDelayMs: 0, // 프레임 2.5 ms = 초저지연 프리셋(PCM16 — 코덱 지연 없음)
  ...over,
  })

const ENGINE_STATS: EngineStats = engineStatsFixture({
  running: true,
  sampleRate: 48000,
  deviceBuffer: 128,
  inputLevel: 0.64,
  outputLevel: 0.6,
  paLevel: 0.58,
  paMonitor: false,
  mixTap: null,
  xruns: 0,
  estLatencyMs: 2.1,
  txFrameMs: 2.5,
  devicePeriodMs: 2.7,
  backend: 'wasapi',
  // 실제 엔진처럼 메트로놈 통계를 늘 보낸다(출력 지연 보정 출처 포함) — 미리보기가 실제 앱 배치와 같게
  metronome: metronomeStatsFixture({ outputLatencyMs: 8.4, outputLatencySource: 'driver' }),
  peers: [
    peerStats('doyun', 18, 0.5),
    peerStats('seoyeon', 16, 0.48),
    peerStats('minjae', 32, 0.72),
    peerStats('harin', 84, 0.3, { lossPct: 1.4 }),
    peerStats('yuna', 20, 0.4),
  ],
})

const CHAT = [
  ['seoyeon', '서연', '브릿지 한 번 더 갈까요?'],
  ['minjae', '민재', '좋아요, 템포 92 그대로'],
  ['viewer-1', '수아', '소리 잘 들려요!'],
  [ME, '도윤', '카운트 넣을게요'],
] as const

/** ?photo=some — 프로필 사진(P2-32): 나·서연·하린에게 사진이 있고 나머지는 이름 첫 글자, 민재는 못 불러오는 주소(첫 글자로 돌아간다) */
export const PREVIEW_PHOTO = ['some'] as const

const photo = (fill: string) =>
  'data:image/svg+xml,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="${fill}"/><circle cx="20" cy="16" r="7" fill="#fff"/><path d="M6 40a14 14 0 0 1 28 0" fill="#fff"/></svg>`,
  )
const MY_PHOTO = photo('#c66')
const PHOTOS: Record<string, string> = { seoyeon: photo('#7a8'), harin: photo('#68b'), minjae: 'data:image/png;base64,AAAA' }

/**
 * ?levels= — 연주자별 레벨 막대(P2-32, 관람 화면과 연주하지 않는 권한자의 관객 PA 탭): still = 고정 값(기준 이미지), move = 움직인다(눈으로 볼 때),
 * zero = 방송 담당이 바뀌는 사이(0으로 내려가 자리만 남은 모습). 없으면 레벨이 오지 않는 모습(막대 없음)
 */
export const PREVIEW_LEVELS = ['still', 'move', 'live', 'zero'] as const
export type PreviewLevels = (typeof PREVIEW_LEVELS)[number]

/** 고정 값: 민재는 관객 PA에서 음소거된 연주자(막대가 멈춰 있다 — 관객 PA 탭 미리보기의 음소거 채널과 같은 사람) */
const STILL_LEVELS: Record<string, number> = { doyun: 0.2, seoyeon: 0.06, minjae: 0, harin: 0.4, yuna: 0.02 }

/** 미리보기의 연주자별 레벨. `tick`은 move·live에서 100 ms마다 1씩 느는 수 — 사람마다 다른 빠르기로 오르내린다 */
export function previewPerformerLevels(mode: PreviewLevels, tick = 0): Record<string, number> {
  if (mode === 'zero') return {}
  if (mode === 'still') return STILL_LEVELS
  return Object.fromEntries(
    Object.entries(STILL_LEVELS).map(([id, base], i) => [id, base === 0 ? 0 : Math.min(1, base * (0.15 + 1.6 * Math.abs(Math.sin(tick * (0.21 + i * 0.07) + i))))]),
  )
}

/** 미리보기 상태. 연주자 다섯(나 포함)과 관람자 열둘이 있는 방 */
const REQUEST = { oderId: 'viewer-2', nickname: '지호', instrument: 'vocal', timestamp: 0 }

export function previewRoomState(shown: PreviewView, photos = false): RoomState {
  // 미니 플레이어는 방 화면의 상태 그대로(관람 / 연주)에 "다른 화면으로 나가 있음"만 더한 것이다
  const view = shown === 'mini' ? 'web' : shown === 'mini-performer' ? 'performer' : shown
  const performing = view === 'performer' || view === 'member'
  const isHost = view === 'performer' || view === 'web-host'
  const viewers = Array.from({ length: 12 }, (_, i) => `viewer-${i + 1}`)
  // 방장 화면: 나(도윤) + 넷, 일반 연주자 화면: 나(지호) + 방장 + 셋, 관람 화면: 방장 + 넷
  const remote = view === 'performer' ? OTHERS : view === 'member' ? [HOST, ...OTHERS.slice(0, 3)] : view === 'web-host' ? OTHERS : [HOST, ...OTHERS]
  const roster = Object.fromEntries(remote.map((p) => [p.peerId, photos && PHOTOS[p.peerId] ? { ...p, avatarUrl: PHOTOS[p.peerId] } : p]))
  return initialRoomState({
    connection: {
      signalStatus: shown === 'mini-performer' ? 'connecting' : 'connected',
      clientId: ME,
      peers: [...Object.keys(roster), ...viewers.slice(performing ? 0 : 1)],
      currentRoomId: PREVIEW_ROOM.id,
      roomJoined: true,
      joinFeedback: '',
      joinError: null,
      isRoomHost: isHost,
      nickname: isHost ? '도윤' : isWebView(view) ? '수아' : '지호',
      avatarUrl: photos ? MY_PHOTO : '',
    },
    roster,
    perform: performing
      ? {
          phase: 'running',
          instrument: isHost ? 'guitar' : 'vocal',
          sessionId: ME,
          error: null,
          stats: ENGINE_STATS,
          inputMuted: false,
          relayError: null,
          metronome: { running: false, bpm: 92, beatsPerBar: 4, leaderId: isHost ? null : 'doyun' },
        }
      : initialRoomState().perform,
    chat: CHAT.map(([peerId, nickname, message], i) => ({ id: `chat-${i}`, peerId, nickname, message, timestamp: 0 })),
    requests: {
      ...initialRoomState().requests,
      perform: {
        ...initialRoomState().requests.perform,
        pendingRequests: isHost ? [REQUEST] : [],
        // 웹 방장: 방금 온 요청의 알림(휴대폰 배치에서 화면 위에 뜬다)
        notice: view === 'web-host' ? REQUEST : null,
      },
    },
    viewer: performing
      ? initialRoomState().viewer
      : {
          remoteAudioMap: { [remote[0].peerId]: new MediaStream() },
          status: 'live',
          error: null,
          networkStats: { [remote[0].peerId]: { audioLatency: 38, jitter: 4, packetsLost: 0, packetLossRate: 0, quality: 'good' } },
        },
    mixer: {
      mixSettingsMap: {
        doyun: { volume: 0.8, pan: 0, muted: false },
        seoyeon: { volume: 0.7, pan: 0, muted: false },
        minjae: { volume: 0.4, pan: -0.2, muted: false },
        harin: { volume: 0.9, pan: 0.2, muted: false },
        yuna: { volume: 0.63, pan: 0.3, muted: false },
      },
      masterVolume: isWebView(view) ? 0.7 : 0.8,
      masterMuted: false,
      masterPan: 0,
    },
    levels: performing ? initialRoomState().levels : { audioLevels: { [remote[0].peerId]: 55 }, masterLevel: 62, performerLevels: null },
    local: { ...initialRoomState().local, isMonitoringEnabled: true },
    miniPlayer: { active: isMiniView(shown) },
  })
}

/** 녹음 목록 미리보기. 시각은 보는 곳의 시간대와 상관없이 같은 글자(21:30, 21:42)가 나오게 현지 시각으로 만든다 */
export const PREVIEW_RECORDINGS: Recording[] = [
  { id: 'rec-1', blob: new Blob(), url: '', timestamp: new Date(2026, 0, 2, 21, 30).getTime(), duration: 185, mimeType: 'audio/webm' },
  { id: 'rec-2', blob: new Blob(), url: '', timestamp: new Date(2026, 0, 2, 21, 42).getTime(), duration: 64, mimeType: 'audio/mp4' },
]

/**
 * 관객 PA(P2-30) 미리보기: tab = 관객 PA 탭을 연 모습, listening = "관객 소리 듣기"를 켠 모습, empty = 연주자가 없는 방,
 * undelivered = 조작이 전달되지 않아 되돌린 안내, closed = 갖고 있던 권한이 없어져 탭이 닫힌 모습(내 모니터 탭의 안내)
 */
export const PREVIEW_PA = ['tab', 'listening', 'empty', 'undelivered', 'closed'] as const
export type PreviewPa = (typeof PREVIEW_PA)[number]

const PA_VALUES = [
  { gain: 1, pan: 0, muted: false },
  { gain: 0.7, pan: -0.3, muted: false },
  { gain: 0.5, pan: 0, muted: true },
  { gain: 0.85, pan: 0.25, muted: false },
  { gain: 0.6, pan: 0.4, muted: false },
]

/** 그 화면의 연주자들(나 포함)에게 PA 채널을 하나씩 준 `pa` 슬라이스. 방송 담당은 방장(연주 중인 방장 화면에서는 나) */
export function previewPa(state: RoomState, pa: PreviewPa): PaView {
  if (pa === 'closed') return { ...EMPTY_PA, notice: '관객 PA 조절 권한이 없어져 관객 PA 탭을 닫았습니다.' }
  const performing = state.perform.phase === 'running'
  const peerIds = pa === 'empty' ? [] : [...(performing ? [ME] : []), ...Object.keys(state.roster)]
  return {
    epoch: 'preview',
    rev: 1,
    canControl: true,
    master: 0.9,
    channels: Object.fromEntries(peerIds.map((peerId, i) => [peerId, PA_VALUES[i % PA_VALUES.length]])),
    broadcaster: peerIds[0] ?? null,
    listening: pa === 'listening',
    lastOp: {},
    notice: pa === 'undelivered' ? '관객 PA 변경이 전달되지 않았습니다.' : null,
  }
}
