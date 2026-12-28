import { useRef } from 'react'
import { Avatar, Icon, LevelRing } from '../../../../shared/ui/kit/core'
import { useHasPerformerLevels, useRoomPerform, useRoomRequests, type PeerInstrument } from '../../state/roomHooks'
import { instrumentInfo, performerName } from '../../roomDetailModel'
import { PerformerLevelMeter, PerformerMenu } from './lazyParts'
import styles from './PerformerCards.module.css'

/**
 * 연주자 카드 목록(PC는 격자, 휴대폰은 한 줄). 방장에게는 다른 연주자를 관람자로 내리는 메뉴가 붙는다(P2-9).
 * 카드 색은 테마 안에서 하나다. 사진은 서버가 연주 중인 사람에게 붙인 주소다(P2-32 — 없거나 못 불러오면 이름 첫 글자).
 * 연주자별 레벨 막대(P2-32, 설계 2.5절): 방송 담당이 관람 연결로 보낸 값 — 관객에게 들리는 크기다. 레벨이 오고 있으면 움직이고,
 * 오지 않으면(옛 방송 담당 앱·연결 없음) 막대 자리를 그리지 않는다(전과 같은 모습). 방송 담당이 바뀌는 사이에는 0으로 내려가 2초까지 자리를 지킨다.
 */
export function PerformerCards({ isHost }: { isHost: boolean }) {
  const { peerInstruments, broadcasterId } = useRoomPerform()
  const { demotePerformer } = useRoomRequests()
  const performers = Object.values(peerInstruments)
  const hasLevels = useHasPerformerLevels()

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
              metered={hasLevels}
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
  metered,
  onDemote,
}: {
  performer: PeerInstrument
  /** 관람자에게 믹스를 보내는 방송 담당인가 */
  isBroadcaster: boolean
  /** 연주자별 레벨이 오고 있다 — 막대를 그린다 */
  metered: boolean
  /** 방장 화면에서만: 이 연주자를 관람자로 내린다 */
  onDemote?: () => void
}) {
  const name = performerName(performer.nickname, performer.peerId)
  // 들리는 크기로 밝아지는 사진 고리 — 레벨 막대(나중에 받는 조각)가 그릴 때 같이 쓴다. 레벨이 오지 않으면 꺼진 채다
  const ring = useRef<HTMLSpanElement>(null)
  return (
    <li className={styles.card}>
      <LevelRing size="lg" litRef={ring} className={styles.ring}>
        <Avatar name={name} src={performer.avatarUrl} />
      </LevelRing>
      <div className={styles.who}>
        <span className={styles.name}>
          <span className={styles.nameText}>{name}</span>
          {performer.isHost && <Icon name="crown" label="방장" className={styles.mark} />}
          {isBroadcaster && <Icon name="broadcast" label="관람자에게 믹스를 송출하는 연주자" className={styles.mark} />}
        </span>
        <span className={styles.instrument}>{instrumentInfo(performer.instrument).name}</span>
        {metered && <PerformerLevelMeter peerId={performer.peerId} className={styles.level} ringRef={ring} />}
      </div>
      {onDemote && (
        <span className={styles.menu}>
          <PerformerMenu name={name} onDemote={onDemote} touch />
        </span>
      )}
    </li>
  )
}
