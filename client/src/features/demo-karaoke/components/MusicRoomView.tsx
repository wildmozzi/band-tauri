import type { MusicRoomState } from '../useMusicRoom'
import { StemHistory } from './StemHistory'
import { StemMixer } from './StemMixer'
import { StemTransport } from './StemTransport'
import { StemUpload } from './StemUpload'
import styles from './MusicRoomView.module.css'

/** 음악재생 방: 업로드 · 분리 기록(로그인한 사용자만) · 스템이 올라오면 세션 선택과 플레이어 */
export function MusicRoomView({ room }: { room: MusicRoomState }) {
  return (
    <div className={styles.room}>
      <StemUpload upload={room.upload} />
      {room.isLoggedIn && <StemHistory history={room.history} />}
      {room.stems.names.length > 0 && (
        <div className={styles.player}>
          <StemMixer stems={room.stems} />
          <StemTransport transport={room.transport} />
        </div>
      )}
    </div>
  )
}
