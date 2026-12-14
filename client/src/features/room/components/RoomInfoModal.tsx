import { inviteLink, effectiveRoomCapacity } from '../../rooms'
import { Dialog, Icon, UiButton } from '../../../shared/ui/kit'
import { PUBLIC_WEB_URL, instrumentInfo, type DetailRoom } from '../roomDetailModel'
import styles from './RoomInfoModal.module.css'

/** "방 정보" 대화상자: 방 소개, 기본 정보, 초대(링크·방 코드 복사), 태그, 악기 구성, 방장 버튼(참여자 수 새로고침·합주실 삭제) */
export function RoomInfoModal({
  room,
  hostNickname,
  participantCount,
  isHost,
  getInstrumentUsage,
  onCopy,
  onSyncParticipants,
  onDeleteRoom,
  onClose,
}: {
  room: DetailRoom
  hostNickname: string | null
  participantCount: number
  isHost: boolean
  getInstrumentUsage: (instrumentId: string) => number
  onCopy: (text: string, label: string) => Promise<void>
  onSyncParticipants: () => void
  onDeleteRoom: () => void
  onClose: () => void
}) {
  const facts: [label: string, value: string][] = [
    ['방장', hostNickname || '…'],
    ['장르', room.genre || '기타'],
    ['참여 방식', room.free_join ? '자유 참여' : '승인 필요'],
    ['현재 인원', `${participantCount} / ${effectiveRoomCapacity(room.max_participants)}명`],
    ['공개 여부', room.is_private ? '비공개 (초대 링크로만 입장)' : '공개'],
  ]
  if (room.has_password) facts.push(['비밀번호', '설정됨'])

  return (
    <Dialog title="방 정보" onClose={onClose} className={styles.body}>
      <div>
        <h3 className={styles.name}>{room.title}</h3>
        {room.description && <p className={styles.description}>{room.description}</p>}
      </div>

      <dl className={styles.facts}>
        {facts.map(([label, value]) => (
          <div key={label} className={styles.fact}>
            <dt className={styles.factLabel}>{label}</dt>
            <dd className={styles.factValue}>{value}</dd>
          </div>
        ))}
      </dl>

      <section className={styles.section} aria-labelledby="room-info-invite">
        <h3 id="room-info-invite" className={styles.heading}>
          초대
        </h3>
        <div className={styles.buttons}>
          <UiButton touch icon={<Icon name="link" />} onClick={() => void onCopy(inviteLink(room.id, PUBLIC_WEB_URL, window.location.origin), '초대 링크')}>
            초대 링크 복사
          </UiButton>
          <UiButton touch icon={<Icon name="copy" />} onClick={() => void onCopy(room.id, '방 코드')}>
            방 코드 복사
          </UiButton>
        </div>
        {room.has_password && <p className={styles.hint}>비밀번호는 링크에 포함되지 않습니다. 따로 알려주세요.</p>}
      </section>

      {room.tags && room.tags.length > 0 && (
        <section className={styles.section} aria-labelledby="room-info-tags">
          <h3 id="room-info-tags" className={styles.heading}>
            태그
          </h3>
          <ul className={styles.tags}>
            {room.tags.map((tag) => (
              <li key={tag} className={styles.tag}>
                #{tag}
              </li>
            ))}
          </ul>
        </section>
      )}

      {room.instrument_slots && room.instrument_slots.length > 0 && (
        <section className={styles.section} aria-labelledby="room-info-instruments">
          <h3 id="room-info-instruments" className={styles.heading}>
            악기 구성
          </h3>
          <ul className={styles.instruments}>
            {room.instrument_slots.map((slot) => {
              const used = getInstrumentUsage(slot.instrument)
              const full = used >= slot.count
              return (
                <li key={slot.instrument} className={styles.instrument}>
                  <span>{instrumentInfo(slot.instrument).name}</span>
                  {/* 자리가 다 찼으면 색과 글로 알린다 */}
                  <span className={full ? styles.full : styles.count}>
                    {used}/{slot.count}
                    {full && ' 참'}
                  </span>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {isHost && (
        <div className={styles.host}>
          <UiButton touch onClick={onSyncParticipants}>
            참여자 수 새로고침
          </UiButton>
          <UiButton touch variant="danger" onClick={onDeleteRoom}>
            합주실 삭제
          </UiButton>
        </div>
      )}
    </Dialog>
  )
}
