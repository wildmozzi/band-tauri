// 데스크톱 앱 합주실 믹서의 표시용 순수 함수: 자리 배치, 음량·패닝 글자, 한 줄 오디오 상태.
import type { PeerState } from '../../../../native/engineApi'
import type { PeerInstrument, PeerNetworkStats, RtcStatus } from '../../state/roomHooks'

/** 믹서의 한 자리: 나, 다른 연주자, 빈자리 */
export type Seat =
  | { kind: 'me'; info: PeerInstrument }
  | { kind: 'peer'; peerId: string; info: PeerInstrument }
  | { kind: 'empty'; key: string }

/** 자리를 정원만큼 채운다: 내가 연주 중이면 맨 앞, 다른 연주자는 들어온 순서, 남는 자리는 빈자리 */
export function buildSeats(peerInstruments: Record<string, PeerInstrument>, clientId: string | null, capacity: number): Seat[] {
  const seats: Seat[] = []
  const me = clientId ? peerInstruments[clientId] : undefined
  if (me) seats.push({ kind: 'me', info: me })
  for (const [peerId, info] of Object.entries(peerInstruments)) {
    if (peerId !== clientId) seats.push({ kind: 'peer', peerId, info })
  }
  for (let i = seats.length; i < capacity; i++) seats.push({ kind: 'empty', key: `empty-${i}` })
  return seats
}

/** 음량(0~1, 선형 배율)을 dB로: 1 → "0 dB", 0.5 → "−6 dB", 0 → "−∞ dB" */
export function formatGainDb(volume: number): string {
  if (!(volume > 0)) return '−∞ dB'
  const db = Math.round(20 * Math.log10(volume))
  return db === 0 ? '0 dB' : `${db < 0 ? '−' : '+'}${Math.abs(db)} dB`
}

/** 패닝(−1~1): "가운데" / "왼 20" / "오 30" */
export function formatPanSide(pan: number): string {
  const amount = Math.round(Math.abs(pan) * 100)
  if (amount === 0) return '가운데'
  return `${pan < 0 ? '왼' : '오'} ${amount}`
}

/** 손실률 → 표시 단계(1% 이상 주의, 5% 이상 나쁨). 그 아래는 표시하지 않는다 */
export function lossLevel(lossPct: number): 'warn' | 'bad' | null {
  return lossPct >= 5 ? 'bad' : lossPct >= 1 ? 'warn' : null
}

export interface AudioStatus {
  /** null = 아직 들을 소리가 없음(점 없이 글자만) */
  status: 'ok' | 'warn' | 'bad' | null
  text: string
}

/**
 * 화면 아래 한 줄 오디오 상태. 연주 중이면 엔진·연주자 연결, 관람 중이면 합주 방송 수신 상태를 가장 나쁜 것 하나로 줄인다.
 * 자세한 값은 "자세히"(엔진 진단)에서 본다.
 */
export function audioStatus(input: {
  isPerforming: boolean
  rtcStatus: RtcStatus
  /** 연주 시작·방송 수신 실패 안내 */
  rtcError: string | null
  relayError: string | null
  /** 다른 연주자들의 엔진 연결 상태 */
  peerStates: PeerState[]
  hasAnyPerformer: boolean
}): AudioStatus {
  const { isPerforming, rtcStatus, rtcError, relayError, peerStates, hasAnyPerformer } = input
  if (isPerforming) {
    if (rtcError) return { status: 'bad', text: rtcError }
    if (rtcStatus === 'connecting') return { status: 'warn', text: '오디오 엔진을 다시 시작하는 중' }
    if (peerStates.includes('failed')) return { status: 'bad', text: '연결되지 않은 연주자가 있어요' }
    if (peerStates.includes('reconnecting')) return { status: 'warn', text: '연주자와 다시 연결하는 중' }
    if (peerStates.includes('connecting')) return { status: 'warn', text: '연주자와 연결하는 중' }
    if (relayError) return { status: 'warn', text: relayError }
    return { status: 'ok', text: '오디오 정상' }
  }
  if (!hasAnyPerformer) return { status: null, text: '연주가 시작되면 소리가 들려요' }
  if (rtcStatus === 'live') return { status: 'ok', text: '합주 방송 수신 중' }
  if (rtcStatus === 'error') return { status: 'bad', text: rtcError ?? '합주 방송을 받지 못했습니다' }
  return { status: 'warn', text: rtcError ?? '합주 방송에 연결하는 중' }
}

/** 방장 머리글의 요청 버튼 이름: 참여 요청만 있으면 "참여 요청 n", 악기 변경만 있으면 "악기 변경 요청 n", 둘 다면 "요청 n" */
export function requestsLabel(performRequests: number, instrumentChanges: number): string {
  if (instrumentChanges === 0) return `참여 요청 ${performRequests}`
  if (performRequests === 0) return `악기 변경 요청 ${instrumentChanges}`
  return `요청 ${performRequests + instrumentChanges}`
}

/** 관람 수신 회선 품질 → 표시(양호하면 점 없이 지연만, 보통·불량이면 점) */
export function networkQuality(quality: PeerNetworkStats['quality']): { status: 'warn' | 'bad' | null; label: string } {
  switch (quality) {
    case 'excellent':
      return { status: null, label: '최상' }
    case 'good':
      return { status: null, label: '양호' }
    case 'fair':
      return { status: 'warn', label: '보통' }
    case 'poor':
      return { status: 'bad', label: '불량' }
    default:
      return { status: null, label: '측정 중' }
  }
}

/** 긴 폴더 경로를 끝의 두 마디만 남겨 줄인다: "C:\\Users\\me\\Music\\Band Recordings" → "…\\Music\\Band Recordings" (전체 경로는 도움말에) */
export function tailPath(path: string): string {
  const separator = path.includes('\\') ? '\\' : '/'
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length <= 2 ? path : `…${separator}${parts.slice(-2).join(separator)}`
}
