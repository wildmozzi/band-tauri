import type { ReactNode } from 'react'
import { Tabs, Tag, type TabItem } from '../../../../shared/ui/kit'
import { MAX_PERFORMERS } from '../../../../native/engineEnv'
import { EchoConsent } from '../../../settings'
import { useRoomConnection, useRoomMixer, useRoomPeerStats, useRoomPerform, useRoomRequests, useRoomTelemetry } from '../../state/roomHooks'
import { performerName } from '../../roomDetailModel'
import { MyStrip } from './performerUiLoader'
import { BroadcastStrip } from './BroadcastStrip'
import { ChannelStrip } from './ChannelStrip'
import { MasterStrip } from './MasterStrip'
import { PeerStrip } from './PeerStrip'
import { buildSeats } from './mixerModel'
import { MIXER_TABS_ID, mixerTabId, type MixerTab } from './paMixerModel'
import { pickEchoConsent } from './peerLinkModel'
import styles from './Mixer.module.css'

const MIXER_TABS: readonly TabItem<MixerTab>[] = [
  { id: 'monitor', label: '내 모니터' },
  { id: 'pa', label: '관객 PA' },
]

/**
 * 믹서 머리줄: 왼쪽은 믹서 이름과 설명, 오른쪽은 연주 참여 조작.
 * 관객 PA 조절 권한이 있으면(`tabs`) 이름 자리가 탭 둘("내 모니터" | "관객 PA")이 된다. 없으면 제목만 — 탭은 DOM에 없다(다른 연주자는 PA가 있는지도 모른다).
 */
export function MixerHead({ tabs, children }: { tabs?: { tab: MixerTab; onTab: (tab: MixerTab) => void; listening: boolean } | null; children: ReactNode }) {
  return (
    <header className={styles.head}>
      {tabs ? (
        <>
          {/* 탭이 제목 자리를 차지해도 믹서 영역의 제목은 남긴다(화면에는 보이지 않는다) */}
          <h2 className={styles.hiddenTitle}>믹서</h2>
          <Tabs idBase={MIXER_TABS_ID} label="믹서 고르기" items={MIXER_TABS} value={tabs.tab} onChange={tabs.onTab} />
        </>
      ) : (
        <h2 className={styles.title}>내 모니터</h2>
      )}
      <span className={styles.hint}>{tabs?.tab === 'pa' ? '관람자에게 들리는 소리' : '내 귀에만 들리는 소리'}</span>
      {tabs?.tab === 'pa' && tabs.listening && <Tag tone="accent">듣는 중</Tag>}
      {children}
    </header>
  )
}

/**
 * 세로 믹서: 연주자 자리 여섯(빈자리 포함) + 전체 채널.
 * 연주 중이면 내 채널과 연주자별 채널(엔진의 음량·패닝·음소거), 관람 중이면 연주자는 이름만 보이고 합주 방송 채널이 따로 있다.
 * 엔진 통계(500ms 틱)는 여기서 구독하지 않는다 — 그 값을 보이는 조각(연주자 채널의 맨 아래 줄 등)이 저마다 구독해, 틱마다 믹서 전체를 다시 그리지 않는다.
 */
export function MixerStrips({ isHost, id }: { isHost: boolean; /** 탭이 있을 때 탭이 가리키는 id */ id?: string }) {
  const { clientId } = useRoomConnection()
  const { isPerforming, peerInstruments, broadcasterId } = useRoomPerform()
  const { peerNetworkStats } = useRoomTelemetry('peerNetworkStats')
  const { remoteAudioMap } = useRoomMixer()
  const { demotePerformer } = useRoomRequests()
  const broadcaster = broadcasterId ? peerInstruments[broadcasterId] : undefined
  const broadcasterName = broadcaster ? (broadcasterId === clientId ? '나' : performerName(broadcaster.nickname, broadcaster.peerId)) : null

  return (
    <div id={id} className={styles.strips} role={id ? 'tabpanel' : 'group'} aria-label={id ? undefined : '믹서'} aria-labelledby={id ? mixerTabId('monitor') : undefined}>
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
      <MasterStrip />
    </div>
  )
}

/** 에코 측정 요청(P1-1): 다른 연주자가 요청하면 허용/거절을 묻는 안내 줄. 연주 중에만, 요청이 없으면 아무것도 그리지 않는다 */
export function EchoRequests() {
  const { clientId } = useRoomConnection()
  const { isPerforming, peerInstruments } = useRoomPerform()
  if (!isPerforming) return null
  return (
    <>
      {Object.values(peerInstruments).map(
        (p) =>
          p.peerId !== clientId && (
            <PeerEchoConsent key={p.peerId} peerId={p.peerId} peerName={performerName(p.nickname, p.peerId)} />
          ),
      )}
    </>
  )
}

/** 한 연주자의 에코 측정 요청 안내 — 요청·응답 여부만 구독한다(통계 틱마다 다시 그리지 않는다) */
function PeerEchoConsent({ peerId, peerName }: { peerId: string; peerName: string }) {
  const stats = useRoomPeerStats(peerId, pickEchoConsent)
  return <EchoConsent peerId={peerId} peerName={peerName} stats={stats} />
}
