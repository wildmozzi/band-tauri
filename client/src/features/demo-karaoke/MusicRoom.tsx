import { MusicRoomView } from './components/MusicRoomView'
import { useMusicRoom } from './useMusicRoom'

/** 음악재생 방 - MP3 음원을 세션별로 분리하여 연습 (동작은 useMusicRoom, 모양은 MusicRoomView) */
export function MusicRoom() {
  return <MusicRoomView room={useMusicRoom()} />
}
