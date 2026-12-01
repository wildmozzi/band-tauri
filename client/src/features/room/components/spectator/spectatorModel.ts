// 웹 관람 화면의 표시용 순수 함수.
import type { PeerNetworkStats, RtcStatus } from '../../state/roomHooks'

export interface BroadcastStatus {
  /** 방송 수신 상태(화면의 data-status): idle = 연주자 없음, connecting = 연결 중, live = 듣는 중, error = 받지 못함 */
  state: RtcStatus
  /** 상태 점. null이면 점 없이 글자만(아직 들을 소리가 없음) */
  dot: 'ok' | 'warn' | 'bad' | null
  text: string
  /** 글 옆 보조 설명(없으면 null) */
  hint: string | null
}

/**
 * 방송 카드의 상태 한 줄. 연주자가 없으면 수신 상태와 상관없이 '대기'로 본다(연주가 시작돼야 방송이 온다).
 * 듣는 중에 회선이 나쁘면(보통·불량) 점 색과 설명으로 알린다.
 */
export function broadcastStatus(input: {
  rtcStatus: RtcStatus
  /** 방송을 받지 못한 이유·기다리는 이유 */
  rtcError: string | null
  hasAnyPerformer: boolean
  /** 수신 회선 통계(방송 스트림 하나). 아직 없으면 undefined */
  network: PeerNetworkStats | undefined
}): BroadcastStatus {
  const { rtcStatus, rtcError, hasAnyPerformer, network } = input
  if (!hasAnyPerformer) return { state: 'idle', dot: null, text: '연주가 시작되면 소리가 들려요', hint: null }
  if (rtcStatus === 'live') {
    const delay = network?.audioLatency != null ? `약 ${network.audioLatency}ms 늦게 들려요` : '연주보다 조금 늦게 들려요'
    if (network?.quality === 'poor') return { state: 'live', dot: 'bad', text: '합주를 듣고 있어요', hint: `연결이 불안정해요 · ${delay}` }
    if (network?.quality === 'fair') return { state: 'live', dot: 'warn', text: '합주를 듣고 있어요', hint: `연결이 고르지 않아요 · ${delay}` }
    return { state: 'live', dot: 'ok', text: '합주를 듣고 있어요', hint: delay }
  }
  if (rtcStatus === 'error') return { state: 'error', dot: 'bad', text: '합주 방송을 받지 못했어요', hint: rtcError }
  if (rtcStatus === 'connecting') return { state: 'connecting', dot: 'warn', text: '합주 방송에 연결하는 중…', hint: rtcError }
  return { state: 'idle', dot: 'warn', text: '합주 방송을 기다리는 중…', hint: rtcError ?? '방송 담당 연주자의 믹스를 기다리고 있어요' }
}

/** 방 제목 아래 한 줄: "블루스, 방장 도윤, 관람 12명" */
export function roomMetaLine(genre: string | null, hostNickname: string | null, viewerCount: number): string {
  return `${genre || '기타'}, 방장 ${hostNickname || '…'}, 관람 ${viewerCount}명`
}
