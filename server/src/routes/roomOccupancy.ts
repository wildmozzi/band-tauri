import { Router } from 'express'
import { roomOccupancyQuery } from './schemas'

/** 방들의 악기별 연주자 수. 모르는 방·사람이 없는 방은 빠진다. WS 서버가 아직 없으면 null */
export type InstrumentCountsFn = (roomIds: readonly string[]) => Record<string, Record<string, number>> | null

/**
 * 합주실 목록의 악기 자리 표시 (P2-36 ⑦) — 로그인 없이 읽는다(목록이 공개이므로).
 *
 * GET /api/rooms/occupancy?ids=<uuid>,<uuid> → { rooms: { [roomId]: { [instrument]: 연주 중인 수 } } }
 * - 방 정원·자리는 DB(rooms.instrument_slots), 누가 어떤 악기를 연주 중인지는 시그널링 서버 메모리에만 있다 — 그 숫자만 내준다.
 *   사용자 id·닉네임은 없고, 키는 서버가 아는 악기 id(registry.ROOM_INSTRUMENTS)뿐이다(연주자가 보낸 다른 글자는 세지 않는다).
 *   방 전체 인원(rooms.current_participants)은 이미 목록에 공개돼 있고, 이것은 그 악기별 내역이다.
 * - 묻는 쪽이 id를 알아야 한다(비공개 방은 목록에 안 나오고, id를 알면 get_room으로 이미 인원 수를 볼 수 있다). 새로 드러나는 것은
 *   악기별 내역과, DB 인원 수보다 실시간인 "지금 누가 연주 중인지"다 — 예전에 id를 알았던 사람(나간 멤버)도 계속 볼 수 있다(#343 리뷰 L-1).
 * - 서버는 악기 자리 수를 강제하지 않으므로 "기타 3/2"처럼 정원을 넘는 수가 나올 수 있다 — 사실대로 보인다(#343 리뷰 L-5).
 * - 형식이 틀린 id·101개 이상 → 400. WS 서버 없음 → 503. 짧게 캐시(5초) — 목록이 15초마다 다시 묻는다.
 * - 한계: 서버 인스턴스 1대 가정(ops/activity와 같다, fly min_machines_running=1).
 */
export function createRoomOccupancyRouter(instrumentCounts: InstrumentCountsFn) {
  const router = Router()

  router.get('/occupancy', (req, res) => {
    const parsed = roomOccupancyQuery.safeParse(req.query)
    if (!parsed.success) {
      res.status(400).json({ error: '입력값이 올바르지 않습니다.' })
      return
    }
    const rooms = instrumentCounts(parsed.data.ids)
    if (!rooms) {
      res.status(503).json({ error: 'Signaling server not ready' })
      return
    }
    res.setHeader('Cache-Control', 'public, max-age=5')
    res.json({ rooms })
  })

  return router
}
