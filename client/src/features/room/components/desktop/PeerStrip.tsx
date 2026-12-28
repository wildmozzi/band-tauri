import { useRef, useState } from 'react'
import { Avatar, LevelRing, StatusDot } from '../../../../shared/ui/kit'
import type { EngineStats, PeerState, PeerStats } from '../../../../native/engineApi'
import { peerPathHint } from '../../../../native/relayLogic'
import { EchoMeasureDialog } from '../../../settings'
import { useRoomMixer, type PeerInstrument } from '../../state/roomHooks'
import { earLatencyLevel, earLatencyTitleLines, earLatencyValueText, estimateEarLatencyMs, type EarLatencyEstimate } from '../../earLatency'
import { DEFAULT_MIX, instrumentInfo, performerName } from '../../roomDetailModel'
import { ChannelStrip } from './ChannelStrip'
import { PEER_STATE_LABEL, peerStatsTitle } from './engineText'
import { PerformerMenu } from '../PerformerMenu'
import { PerformerMarks } from './PerformerMarks'
import { StripFader, StripPan, StripToggle } from './StripParts'
import { formatGainDb, lossLevel } from './mixerModel'
import styles from './PeerStrip.module.css'

/** 내 엔진에서 이 연주자에게 영향을 주는 값(릴레이 상태, 내 송신 프레임, 출력 장치 주기) */
export type PeerEngineContext = Pick<EngineStats, 'relay' | 'txFrameMs' | 'devicePeriodMs'> | null

const STATE_TONE = { connecting: styles.warn, connected: undefined, reconnecting: styles.warn, failed: styles.bad } satisfies Record<PeerState, string | undefined>
const EAR_TONE = { good: undefined, fair: styles.warn, poor: styles.bad } satisfies Record<'good' | 'fair' | 'poor', string | undefined>

/**
 * 다른 연주자의 채널. 내가 연주 중이면(mixable) 엔진의 그 연주자 음량·패닝·음소거와 입→귀 추정 지연을 보이고,
 * 관람 중이면 누가 연주하는지만 보인다(소리는 방송 믹스 하나로 온다).
 */
export function PeerStrip({
  peerId,
  info,
  mixable,
  isBroadcaster,
  stats,
  engine,
  relayError,
  onDemote,
}: {
  peerId: string
  info: PeerInstrument
  /** 내가 연주 중이라 이 연주자의 소리를 따로 조절할 수 있다 */
  mixable: boolean
  /** 이 연주자가 관람자에게 믹스를 보내는 방송 담당인가 */
  isBroadcaster: boolean
  /** 엔진 피어 통계(내가 연주 중일 때만) */
  stats: PeerStats | undefined
  engine: PeerEngineContext
  relayError: string | null
  /** 방장 화면에서만: 이 연주자를 관람자로 내린다(P2-9) */
  onDemote?: () => void
}) {
  const { mixSettingsMap, setMixVolume, setMixPan, setMixMuted } = useRoomMixer()
  const [echoOpen, setEchoOpen] = useState(false)
  // 이 연주자의 레벨로 밝아지는 사진 고리 — 레벨 막대가 그릴 때 같이 쓴다(관람 중에는 막대가 없어 꺼진 채다)
  const ring = useRef<HTMLSpanElement>(null)
  const name = performerName(info.nickname, peerId)
  const mix = mixSettingsMap[peerId] ?? DEFAULT_MIX
  const state: PeerState = stats?.state ?? 'connecting'
  // 'failed'(릴레이까지 실패) 안내 또는 릴레이 경로 지연 안내
  const pathHint = peerPathHint(state, stats?.path, engine?.relay, relayError)
  // 상대 입력 → 내 귀 추정(P2-8). 엔진 통계만으로 계산한다
  const ear = stats ? estimateEarLatencyMs(stats) : null
  const details = stats && ear ? [...earLatencyTitleLines(ear), peerStatsTitle(stats, engine?.txFrameMs)].join('\n') : null

  return (
    <>
      <ChannelStrip
        label={`${name} 채널`}
        avatar={
          <PerformerMarks isHost={info.isHost} broadcast={isBroadcaster ? '관람자에게 믹스를 송출하는 연주자' : null}>
            <LevelRing litRef={ring}>
              <Avatar name={name} src={info.avatarUrl} size="sm" />
            </LevelRing>
          </PerformerMarks>
        }
        corner={
          (mixable || onDemote) && (
            <PerformerMenu
              name={name}
              details={details}
              pathHint={pathHint}
              onMeasureEcho={mixable ? () => setEchoOpen(true) : undefined}
              echoReady={state === 'connected'}
              onDemote={onDemote}
            />
          )
        }
        name={name}
        sub={instrumentInfo(info.instrument).name}
        fader={
          mixable && (
            <StripFader
              peerId={peerId}
              meterLabel={`${name} 레벨`}
              faderLabel={`${name} 음량`}
              volume={mix.volume}
              onVolume={(v) => setMixVolume(peerId, v)}
              disabled={mix.muted}
              ringRef={ring}
            />
          )
        }
        value={mixable && formatGainDb(mix.volume)}
        pan={mixable && <StripPan name={name} pan={mix.pan} onPan={(p) => setMixPan(peerId, p)} disabled={mix.muted} />}
        action={
          mixable && (
            <StripToggle pressed={mix.muted} onClick={() => setMixMuted(peerId, !mix.muted)}>
              음소거
            </StripToggle>
          )
        }
        footer={
          mixable && (
            <PeerLink state={state} stats={stats} ear={ear} relayOverBudget={engine?.relay?.overBudget ?? false} pathHint={pathHint} details={details} />
          )
        }
      />
      {echoOpen && <EchoMeasureDialog peerId={peerId} peerName={name} stats={stats} onClose={() => setEchoOpen(false)} />}
    </>
  )
}

/**
 * 스트립 맨 아래 한 줄: 연결됐으면 상대 입력 → 내 귀 추정 지연(P2-8, GOAL 구간별 색), 아니면 연결 상태.
 * 손실이 있거나 서버 경유(릴레이)면 앞에 점을 찍는다. 계산식·RTT·경로 같은 자세한 값은 도움말과 채널 메뉴에 있다.
 */
function PeerLink({
  state,
  stats,
  ear,
  relayOverBudget,
  pathHint,
  details,
}: {
  state: PeerState
  stats: PeerStats | undefined
  ear: EarLatencyEstimate | null
  relayOverBudget: boolean
  pathHint: string | null
  details: string | null
}) {
  if (state !== 'connected' || !stats || !ear) {
    return (
      <span className={STATE_TONE[state]} data-state={state} title={pathHint ?? details ?? undefined}>
        {PEER_STATE_LABEL[state]}
      </span>
    )
  }
  const level = earLatencyLevel(ear.totalMs)
  const loss = lossLevel(stats.lossPct)
  const caution = loss === 'bad' || (stats.path === 'relay' && relayOverBudget) ? 'bad' : loss || pathHint ? 'warn' : null
  const cautionText = [loss && `손실 ${stats.lossPct.toFixed(1)}%`, pathHint].filter(Boolean).join(' · ')
  return (
    <span className={styles.link} title={details ?? undefined}>
      {caution && <StatusDot status={caution} label={cautionText} />}
      <span className={level ? EAR_TONE[level] : undefined} data-testid="ear-latency" data-level={level ?? 'unknown'}>
        {earLatencyValueText(ear)}
      </span>
    </span>
  )
}
