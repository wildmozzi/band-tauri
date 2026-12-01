import { Suspense } from 'react'
import { Avatar, Icon } from '../../../../shared/ui/kit/core'
import { useRoomPerform, useRoomRequests, type PeerInstrument } from '../../state/roomHooks'
import { instrumentInfo, performerName } from '../../roomDetailModel'
import { PerformerMenu } from './lazyParts'
import styles from './PerformerCards.module.css'

/**
 * 연주자 카드 목록(PC는 격자, 휴대폰은 한 줄). 방장에게는 다른 연주자를 관람자로 내리는 메뉴가 붙는다(P2-9).
 * 카드 색은 테마 안에서 하나다. 사진 주소(photoUrl)와 연주자별 레벨 막대는 방 시그널링에 실리면 여기에 넣는다(P2-32).
 */
export function PerformerCards({ isHost }: { isHost: boolean }) {
  const { peerInstruments, broadcasterId } = useRoomPerform()
  const { demotePerformer } = useRoomRequests()
  const performers = Object.values(peerInstruments)

  return (
    <section className={styles.performers} aria-label="연주자">
      <h2 className={styles.count}>연주자 {performers.length}명</h2>
      {performers.length === 0 ? (
        <p className={styles.empty}>아직 연주자가 없어요. 연주가 시작되면 여기에 보여요.</p>
      ) : (
        <ul className={styles.list}>
          {performers.map((p) => (
            <PerformerCard
              key={p.peerId}
              performer={p}
              isBroadcaster={broadcasterId === p.peerId}
              onDemote={isHost && !p.isHost ? () => demotePerformer(p.peerId) : undefined}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

function PerformerCard({
  performer,
  isBroadcaster,
  photoUrl,
  onDemote,
}: {
  performer: PeerInstrument
  /** 관람자에게 믹스를 보내는 방송 담당인가 */
  isBroadcaster: boolean
  /** 프로필 사진(아직 넘기는 곳이 없다 — 없으면 이름 첫 글자) */
  photoUrl?: string | null
  /** 방장 화면에서만: 이 연주자를 관람자로 내린다 */
  onDemote?: () => void
}) {
  const name = performerName(performer.nickname, performer.peerId)
  return (
    <li className={styles.card}>
      <Avatar name={name} src={photoUrl} />
      <div className={styles.who}>
        <span className={styles.name}>
          <span className={styles.nameText}>{name}</span>
          {performer.isHost && <Icon name="crown" label="방장" className={styles.mark} />}
          {isBroadcaster && <Icon name="broadcast" label="관람자에게 믹스를 송출하는 연주자" className={styles.mark} />}
        </span>
        <span className={styles.instrument}>{instrumentInfo(performer.instrument).name}</span>
      </div>
      {onDemote && (
        <span className={styles.menu}>
          <Suspense fallback={null}>
            <PerformerMenu name={name} onDemote={onDemote} touch />
          </Suspense>
        </span>
      )}
    </li>
  )
}
