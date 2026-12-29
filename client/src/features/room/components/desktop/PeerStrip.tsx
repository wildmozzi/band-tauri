import { useRef, useState } from 'react'
import { Avatar, LevelRing, StatusDot } from '../../../../shared/ui/kit'
import type { PeerState } from '../../../../native/engineApi'
import { EchoMeasureDialog } from '../../../settings'
import { useRoomMixer, useRoomPeerStats, type PeerInstrument } from '../../state/roomHooks'
import { DEFAULT_MIX, instrumentInfo, performerName } from '../../roomDetailModel'
import { ChannelStrip } from './ChannelStrip'
import { PEER_STATE_LABEL } from './engineText'
import { PerformerMenu, PerformerMenuDetails } from '../PerformerMenu'
import { PerformerMarks } from './PerformerMarks'
import { StripFader, StripPan, StripToggle } from './StripParts'
import { formatGainDb } from './mixerModel'
import { pickEchoMeasure, pickPeerConnection, pickPeerDetails, pickPeerLink } from './peerLinkModel'
import styles from './PeerStrip.module.css'

const STATE_TONE = { connecting: styles.warn, connected: undefined, reconnecting: styles.warn, failed: styles.bad } satisfies Record<PeerState, string | undefined>
const EAR_TONE = { good: undefined, fair: styles.warn, poor: styles.bad } satisfies Record<'good' | 'fair' | 'poor', string | undefined>

/**
 * 다른 연주자의 채널. 내가 연주 중이면(mixable) 엔진의 그 연주자 음량·패닝·음소거와 입→귀 추정 지연을 보이고,
 * 관람 중이면 누가 연주하는지만 보인다(소리는 방송 믹스 하나로 온다).
 *
 * 엔진 통계(500ms 틱)는 쓰는 조각이 저마다 구독한다(`useRoomPeerStats`): 이 틀은 연결 상태·경로 안내만(연결이 바뀔 때만 다시 그린다),
 * 틱마다 바뀌는 지연 글자·도움말은 맨 아래 줄(PeerLink)이, 연결 자세히는 메뉴가 열려 있을 때의 PeerDetails가 갖는다.
 */
export function PeerStrip({
  peerId,
  info,
  mixable,
  isBroadcaster,
  onDemote,
}: {
  peerId: string
  info: PeerInstrument
  /** 내가 연주 중이라 이 연주자의 소리를 따로 조절할 수 있다(엔진 피어 통계도 이때만 쓴다) */
  mixable: boolean
  /** 이 연주자가 관람자에게 믹스를 보내는 방송 담당인가 */
  isBroadcaster: boolean
  /** 방장 화면에서만: 이 연주자를 관람자로 내린다(P2-9) */
  onDemote?: () => void
}) {
  const { mixSettingsMap, setMixVolume, setMixPan, setMixMuted } = useRoomMixer()
  const statsPeerId = mixable ? peerId : null
  const { state, pathHint } = useRoomPeerStats(statsPeerId, pickPeerConnection)
  const [echoOpen, setEchoOpen] = useState(false)
  // 이 연주자의 레벨로 밝아지는 사진 고리 — 레벨 막대가 그릴 때 같이 쓴다(관람 중에는 막대가 없어 꺼진 채다)
  const ring = useRef<HTMLSpanElement>(null)
  const name = performerName(info.nickname, peerId)
  const mix = mixSettingsMap[peerId] ?? DEFAULT_MIX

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
              details={<PeerDetails peerId={statsPeerId} />}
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
        footer={mixable && <PeerLink peerId={peerId} />}
      />
      {echoOpen && <PeerEchoMeasure peerId={peerId} peerName={name} onClose={() => setEchoOpen(false)} />}
    </>
  )
}

/** 채널 메뉴의 연결 자세히(입→귀 추정식·RTT·경로·손실) — 메뉴가 열려 있는 동안만 그려지고 그동안만 통계를 구독한다 */
function PeerDetails({ peerId }: { peerId: string | null }) {
  const details = useRoomPeerStats(peerId, pickPeerDetails)
  return details ? <PerformerMenuDetails>{details}</PerformerMenuDetails> : null
}

/** 에코 측정 대화상자 — 열려 있는 동안만 그 연주자의 연결 상태를 구독한다 */
function PeerEchoMeasure({ peerId, peerName, onClose }: { peerId: string; peerName: string; onClose: () => void }) {
  const stats = useRoomPeerStats(peerId, pickEchoMeasure)
  return <EchoMeasureDialog peerId={peerId} peerName={peerName} stats={stats} onClose={onClose} />
}

/**
 * 스트립 맨 아래 한 줄: 연결됐으면 상대 입력 → 내 귀 추정 지연(P2-8, GOAL 구간별 색), 아니면 연결 상태.
 * 손실이 있거나 서버 경유(릴레이)면 앞에 점을 찍는다. 계산식·RTT·경로 같은 자세한 값은 도움말과 채널 메뉴에 있다.
 * 통계 틱마다 바뀌는 것은 여기뿐이라 이 한 줄만 다시 그린다(보이는 글자·도움말이 같으면 그리지 않는다).
 */
function PeerLink({ peerId }: { peerId: string }) {
  const { state, pathHint, details, earText, earLevel, caution, cautionText } = useRoomPeerStats(peerId, pickPeerLink)
  if (earText === null) {
    return (
      <span className={STATE_TONE[state]} data-state={state} title={pathHint ?? details ?? undefined}>
        {PEER_STATE_LABEL[state]}
      </span>
    )
  }
  return (
    <span className={styles.link} title={details ?? undefined}>
      {caution && <StatusDot status={caution} label={cautionText} />}
      <span className={earLevel ? EAR_TONE[earLevel] : undefined} data-testid="ear-latency" data-level={earLevel ?? 'unknown'}>
        {earText}
      </span>
    </span>
  )
}
