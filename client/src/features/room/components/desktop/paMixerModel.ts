// 관객 PA 탭(P2-30)의 표시용 순수 함수: 채널 자리, 방송 담당 표시, 안내 한 줄, "듣기 전 안내"를 다시 보지 않기.
import { PA_RATE_LIMITED_NOTICE, type PaChannel, type PaView } from '../../../../native/paView'
import type { PeerInstrument } from '../../state/roomHooks'
import { buildSeats } from './mixerModel'

/** 믹서 머리줄의 탭 */
export type MixerTab = 'monitor' | 'pa'

/** 탭 묶음(kit Tabs)의 idBase와, 탭이 가리키는 믹서 영역의 id(Tabs의 aria-controls와 같은 모양) */
export const MIXER_TABS_ID = 'mixer'
export const mixerPanelId = (tab: MixerTab) => `${MIXER_TABS_ID}-panel-${tab}`
/** 그 영역을 여는 탭의 id(영역의 aria-labelledby — kit Tabs의 탭 id와 같은 모양) */
export const mixerTabId = (tab: MixerTab) => `${MIXER_TABS_ID}-tab-${tab}`

/** 전체 음량의 조작 대상(`pa-mix-set`의 `target: 'master'` — native/paLogic `PA_MASTER`와 같은 값. 그 모듈은 지연 묶음 전용이라 값으로 import하지 않는다) */
export const PA_MASTER_TARGET = 'master'

/** 관객 PA 믹서의 한 자리: 연주자(나 포함) 또는 빈자리. `channel`이 null이면 서버가 아직 그 연주자의 채널을 주지 않았다 */
export type PaSeat =
  | { kind: 'channel'; peerId: string; info: PeerInstrument; isMe: boolean; channel: PaChannel | null }
  | { kind: 'empty'; key: string }

/** 개인 믹서와 같은 순서(나 → 들어온 순서 → 빈자리)로 관객 PA 자리를 만든다 */
export function buildPaSeats(peerInstruments: Record<string, PeerInstrument>, clientId: string | null, channels: PaView['channels'], capacity: number): PaSeat[] {
  return buildSeats(peerInstruments, clientId, capacity).map((seat) => {
    if (seat.kind === 'empty') return seat
    const peerId = seat.kind === 'me' ? clientId! : seat.peerId
    return { kind: 'channel', peerId, info: seat.info, isMe: seat.kind === 'me', channel: channels[peerId] ?? null }
  })
}

/**
 * 방송 담당이 어긋났는가(설계 5절 "방송 담당 표시"):
 * - `missing` = 연주자가 있는데 아무도 값을 받지 않는다(방송 담당의 앱이 옛 버전이거나 구독이 거부되는 중)
 * - `other` = 값을 받는 앱이 내가 계산한 방송 담당과 다르다
 * 교체 순간에는 잠깐 어긋나므로 화면은 5초 넘게 이어질 때만 알린다(`PA_MISMATCH_NOTICE_MS`)
 */
export type PaMismatch = 'none' | 'missing' | 'other'

export const PA_MISMATCH_NOTICE_MS = 5000

export function paMismatch(input: { performerCount: number; broadcaster: string | null; expected: string | null }): PaMismatch {
  if (input.performerCount === 0) return 'none'
  if (!input.broadcaster) return 'missing'
  return input.expected && input.expected !== input.broadcaster ? 'other' : 'none'
}

export interface PaNotice {
  tone: 'warn' | 'bad'
  text: string
  /** 닫을 수 있는 안내(세션이 낸 것)인가 */
  dismissable: boolean
  /** 도움말로 보이는 덧붙임(좁은 창에서 안내가 한 줄에 들어가게 본문에는 넣지 않는다) */
  detail?: string
}

export const PA_DISCONNECTED_TEXT = '연결이 끊겨 조절할 수 없습니다.'
export const PA_MISSING_TEXT = '방송 담당의 앱이 관객 PA를 받지 못하고 있습니다.'
export const PA_MISSING_DETAIL = '방송 담당의 앱이 오래된 버전이거나 서버와 판단이 어긋나 있습니다. 그동안 관람자는 관객 PA가 적용되지 않은 소리를 듣습니다.'
export const PA_OTHER_TEXT = '방송 담당이 아닌 앱이 관객 PA 값을 받고 있습니다.'

/**
 * 내 모니터 탭에 뜨는 세션 안내: 권한을 잃어 탭이 닫힌 이유(알림), 또는 권한자가 조작 직후 탭을 옮긴 뒤 온 안내(되돌림·늦게 전달됨 —
 * 관객 PA 탭에 돌아오기 전에도 보이게). 없으면 null
 */
export function paAwayNotice(pa: Pick<PaView, 'canControl' | 'notice'>): PaNotice | null {
  if (!pa.notice) return null
  return pa.canControl ? paSessionNotice(pa.notice) : { tone: 'warn', text: pa.notice, dismissable: true }
}

/** 관객 PA 탭의 안내 한 줄 — 여럿이면 가장 급한 것 하나(끊김 > 내 조작 안내 > 방송 담당 어긋남). 없으면 null */
export function paNotice(input: { connected: boolean; notice: string | null; mismatch: PaMismatch }): PaNotice | null {
  if (!input.connected) return { tone: 'warn', text: PA_DISCONNECTED_TEXT, dismissable: false }
  if (input.notice) return paSessionNotice(input.notice)
  if (input.mismatch === 'other') return { tone: 'warn', text: PA_OTHER_TEXT, dismissable: false }
  if (input.mismatch === 'missing') return { tone: 'warn', text: PA_MISSING_TEXT, dismissable: false, detail: PA_MISSING_DETAIL }
  return null
}

/** 권한자에게 세션이 낸 안내 한 줄: 전달되지 않아 되돌린 것은 오류(bad), 늦게 전달되는 중(되돌리지 않고 다시 보낸다)은 알림(warn)이다 */
export function paSessionNotice(notice: string): PaNotice {
  return { tone: notice === PA_RATE_LIMITED_NOTICE ? 'warn' : 'bad', text: notice, dismissable: true }
}

/**
 * 페이더가 그릴 범위의 위 끝. 화면은 0~1(−∞~0 dB, 줄이기만)만 만들지만 서버·엔진은 4(+12 dB)까지 받는다 —
 * 1보다 큰 값이 와 있으면(다른 클라이언트·나중 버전) 그 값까지 넓혀 손잡이와 글자가 맞고, 살짝 끌어도 0 dB 아래로 떨어지지 않게 한다.
 */
export function paFaderMax(gain: number): number {
  return gain > 1 ? gain : 1
}

/** 채널 레벨 막대에 곱할 값: 소스 레벨(게인 전)에 PA 게인을 곱한다(설계 4.2절). 음소거면 0 */
export function paMeterScale(channel: PaChannel): number {
  return channel.muted ? 0 : channel.gain
}

// ---------------------------------------------------------------- 듣기 전 안내 (결정 11)

const LISTEN_NOTICE_KEY = 'band_pa_listen_notice_v1'
type Store = Pick<Storage, 'getItem' | 'setItem'>
const defaultStore = (): Store | null => {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/** "관객 소리 듣기" 전 안내(내 소리도 들린다 — 하울링 주의)를 다시 보지 않기로 했는가. 이 기기에만 남는다 */
export function listenNoticeHidden(store: Store | null = defaultStore()): boolean {
  try {
    return store?.getItem(LISTEN_NOTICE_KEY) === '1'
  } catch {
    return false
  }
}

export function hideListenNotice(store: Store | null = defaultStore()): void {
  try {
    store?.setItem(LISTEN_NOTICE_KEY, '1')
  } catch {
    // 저장소가 막혀 있으면 다음에도 안내한다
  }
}
