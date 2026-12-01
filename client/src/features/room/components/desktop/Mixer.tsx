import type { ReactNode } from 'react'
import { MAX_PERFORMERS } from '../../../../native/engineApi'
import { EchoConsent } from '../../../settings'
import { useRoomConnection, useRoomMixer, useRoomPerform, useRoomRequests, useRoomTelemetry } from '../../state/roomHooks'
import { performerName } from '../../roomDetailModel'
import { MyStrip } from './performerUiLoader'
import { BroadcastStrip } from './BroadcastStrip'
import { ChannelStrip } from './ChannelStrip'
import { MasterStrip } from './MasterStrip'
import { PeerStrip } from './PeerStrip'
import { buildSeats } from './mixerModel'
import styles from './Mixer.module.css'

/** 믹서 머리줄: 왼쪽은 믹서 이름(나중에 탭을 놓을 자리)과 설명, 오른쪽은 연주 참여 조작 */
export function MixerHead({ children }: { children: ReactNode }) {
  return (
    <header className={styles.head}>
      <h2 className={styles.title}>내 모니터</h2>
      <span className={styles.hint}>내 귀에만 들리는 소리</span>
      {children}
    </header>
  )
}

/**
 * 세로 믹서: 연주자 자리 여섯(빈자리 포함) + 전체 채널.
 * 연주 중이면 내 채널과 연주자별 채널(엔진의 음량·패닝·음소거), 관람 중이면 연주자는 이름만 보이고 합주 방송 채널이 따로 있다.
 */
export function MixerStrips({ isHost }: { isHost: boolean }) {
  const { clientId } = useRoomConnection()
  const { isPerforming, peerInstruments, broadcasterId, relayError } = useRoomPerform()
  const { peerEngineStats, engineStats, peerNetworkStats } = useRoomTelemetry('peerEngineStats', 'engineStats', 'peerNetworkStats')
  const { remoteAudioMap } = useRoomMixer()
  const { demotePerformer } = useRoomRequests()
  const broadcaster = broadcasterId ? peerInstruments[broadcasterId] : undefined
  const broadcasterName = broadcaster ? (broadcasterId === clientId ? '나' : performerName(broadcaster.nickname, broadcaster.peerId)) : null

  return (
    <div className={styles.strips} role="group" aria-label="믹서">
      {buildSeats(peerInstruments, clientId, MAX_PERFORMERS).map((seat) =>
        seat.kind === 'me' ? (
          <MyStrip key="me" info={seat.info} />
        ) : seat.kind === 'peer' ? (
          <PeerStrip
            key={seat.peerId}
            peerId={seat.peerId}
            info={seat.info}
            mixable={isPerforming}
            isBroadcaster={broadcasterId === seat.peerId}
            stats={isPerforming ? peerEngineStats[seat.peerId] : undefined}
            engine={engineStats}
            relayError={relayError}
            onDemote={isHost && !seat.info.isHost ? () => demotePerformer(seat.peerId) : undefined}
          />
        ) : (
          <ChannelStrip key={seat.key} label="빈자리" sub="빈자리" />
        ),
      )}
      {/* 관람 중: 방송 담당 연주자가 보내는 합주 믹스(스트림 하나) */}
      {!isPerforming &&
        Object.keys(remoteAudioMap).map((senderId) => (
          <BroadcastStrip key={senderId} senderId={senderId} broadcasterName={broadcasterName} network={peerNetworkStats[senderId]} />
        ))}
      <MasterStrip withPan={!isPerforming} />
    </div>
  )
}

/** 에코 측정 요청(P1-1): 다른 연주자가 요청하면 허용/거절을 묻는 안내 줄. 연주 중에만, 요청이 없으면 아무것도 그리지 않는다 */
export function EchoRequests() {
  const { clientId } = useRoomConnection()
  const { isPerforming, peerInstruments } = useRoomPerform()
  const { peerEngineStats } = useRoomTelemetry('peerEngineStats')
  if (!isPerforming) return null
  return (
    <>
      {Object.values(peerInstruments).map(
        (p) =>
          p.peerId !== clientId && (
            <EchoConsent key={p.peerId} peerId={p.peerId} peerName={performerName(p.nickname, p.peerId)} stats={peerEngineStats[p.peerId]} />
          ),
      )}
    </>
  )
}
