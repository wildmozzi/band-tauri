// 다른 연주자 채널이 엔진 통계에서 고르는 조각(순수 함수 — `useRoomPeerStats`의 pick). 화면에 보이는 그대로의 글자·상태를 골라,
// 통계 틱(500ms)이 와도 보이는 것이 같으면 그 조각을 다시 그리지 않게 한다.
import type { PeerState, PeerStats } from '../../../../native/engineApi'
import { peerPathHint } from '../../../../native/relayLogic'
import { earLatencyLevel, earLatencyTitleLines, earLatencyValueText, estimateEarLatencyMs, type EarLatencyLevel } from '../../earLatency'
import type { PeerEngineContext } from '../../state/roomHooks'
import { peerStatsTitle } from './engineText'
import { lossLevel } from './mixerModel'

const stateOf = (stats: PeerStats | undefined): PeerState => stats?.state ?? 'connecting'

/** 'failed'(릴레이까지 실패) 안내 또는 릴레이 경로 지연 안내 */
const pathHintOf = (stats: PeerStats | undefined, engine: PeerEngineContext) => peerPathHint(stateOf(stats), stats?.path, engine.relay, engine.relayError)

/** 채널 틀이 쓰는 값: 연결 상태(에코 측정을 할 수 있는가)와 경로 안내 — 연결·경로가 바뀔 때만 달라진다 */
export const pickPeerConnection = (stats: PeerStats | undefined, engine: PeerEngineContext) => ({
  state: stateOf(stats),
  pathHint: pathHintOf(stats, engine),
})

/** 연결 자세히(여러 줄 — 채널 메뉴와 맨 아래 줄의 도움말): 입→귀 추정식(P2-8) + 피어 통계. 통계가 아직 없으면 null */
export const pickPeerDetails = (stats: PeerStats | undefined, engine: PeerEngineContext): string | null =>
  stats ? [...earLatencyTitleLines(estimateEarLatencyMs(stats, engine.outResampleDelayMs)), peerStatsTitle(stats, engine.txFrameMs)].join('\n') : null

export interface PeerLinkView {
  state: PeerState
  pathHint: string | null
  details: string | null
  /** 연결됐을 때만: 입→귀 추정 지연 글자("≈ 18 ms")와 GOAL 구간. 아니면 null(연결 상태를 보인다) */
  earText: string | null
  earLevel: EarLatencyLevel | null
  /** 손실이 있거나 서버 경유(릴레이)면 앞에 찍는 점과 그 설명 */
  caution: 'bad' | 'warn' | null
  cautionText: string
}

/** 스트립 맨 아래 한 줄이 쓰는 값. 모두 글자·상태라 보이는 것이 같으면 같은 값이다 */
export const pickPeerLink = (stats: PeerStats | undefined, engine: PeerEngineContext): PeerLinkView => {
  const state = stateOf(stats)
  const pathHint = pathHintOf(stats, engine)
  const details = pickPeerDetails(stats, engine)
  if (state !== 'connected' || !stats) return { state, pathHint, details, earText: null, earLevel: null, caution: null, cautionText: '' }
  const ear = estimateEarLatencyMs(stats, engine.outResampleDelayMs)
  const loss = lossLevel(stats.lossPct)
  return {
    state,
    pathHint,
    details,
    earText: earLatencyValueText(ear),
    earLevel: earLatencyLevel(ear.totalMs),
    caution: loss === 'bad' || (stats.path === 'relay' && engine.relay?.overBudget === true) ? 'bad' : loss || pathHint ? 'warn' : null,
    cautionText: [loss && `손실 ${stats.lossPct.toFixed(1)}%`, pathHint].filter(Boolean).join(' · '),
  }
}

/** 에코 측정 대화상자(측정하는 쪽)가 쓰는 칸만 */
export const pickEchoMeasure = (stats: PeerStats | undefined) => (stats ? { state: stats.state, peerEchoing: stats.peerEchoing } : undefined)

/** 에코 측정 요청 안내(에코하는 쪽)가 쓰는 칸만 */
export const pickEchoConsent = (stats: PeerStats | undefined) => (stats ? { echoRequested: stats.echoRequested, echoActive: stats.echoActive } : undefined)
