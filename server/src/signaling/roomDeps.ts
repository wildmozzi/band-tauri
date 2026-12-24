import { StoreUnavailableError } from '../repositories/errors'
import type { PaMixRepository } from '../repositories/paMixRepository'
import type { RoomRepository } from '../repositories/roomRepository'
import type { WsDeps } from './types'

/**
 * room_pa_mix 접근 (P2-30, 설계 audience-pa-design 1.2·1.3절). "테이블 없음"(017 전 — 42P01·PGRST205)은 여기서 값으로 바꾼다:
 * 시그널링은 그 프로세스의 저장만 끄고 메모리로 돈다. 그 밖의 오류는 일시 오류라 그대로 던진다(시그널링이 다시 시도한다).
 * write=false(주 서버가 아님 — 위 writeParticipantCounts와 같은 스위치)면 읽기만 한다: savePaMix를 내놓지 않는다.
 * 저장소가 없으면(Supabase 미설정) 둘 다 내놓지 않는다 → PA는 메모리로만 돈다.
 */
export function paMixDeps(
  repo: PaMixRepository | null,
  { write = true }: { write?: boolean } = {},
): Pick<WsDeps, 'fetchPaMix' | 'savePaMix'> {
  if (!repo) return {}
  const noTable = (err: unknown) => err instanceof StoreUnavailableError
  return {
    fetchPaMix: async (roomId) => {
      try {
        return { status: 'ok', mix: await repo.find(roomId) }
      } catch (err) {
        if (noTable(err)) return { status: 'no-table' }
        throw err
      }
    },
    ...(write ? {
      savePaMix: async (roomId, mix, userId) => {
        try {
          await repo.upsert(roomId, mix, userId)
          return 'ok'
        } catch (err) {
          if (noTable(err)) return 'no-table'
          throw err
        }
      },
    } : {}),
  }
}

/**
 * rooms 테이블 접근 (repository). 방 조회 오류는 로그 후 다시 던진다: "방 없음(null)"으로 삼키면
 * 메트로놈 재전송이 DB 일시 장애를 방장 이양으로 오인한다(PR #53 H1). 참가자 수 갱신 오류는 무시 — 기존 동작
 *
 * writeParticipantCounts=false(주 서버가 아님 — lib/maintenanceMode.ts)면 rooms.current_participants를 쓰지 않는다.
 * 로컬 개발 서버도 운영 DB를 쓰므로, 쓰면 운영 방의 인원을 이 서버가 센 값으로 덮어쓰고 Ctrl+C 뒤 숫자가 남는다(PR #243 리뷰 M1).
 * 대가: 로컬 서버로 테스트하는 동안 방 목록 인원은 0(또는 운영 서버가 쓴 값)으로 보인다. 기본값 true는 기존 동작
 */
export function roomDeps(
  rooms: RoomRepository | null,
  { writeParticipantCounts = true }: { writeParticipantCounts?: boolean } = {},
): Pick<WsDeps, 'fetchRoomMeta' | 'updateParticipants'> {
  return {
    fetchRoomMeta: async (roomId) => {
      if (!rooms) return null
      try {
        return await rooms.findMeta(roomId)
      } catch (err) {
        console.error('[DB] Failed to look up room:', err instanceof Error ? err.message : err)
        throw err
      }
    },
    updateParticipants: async (roomId, count) => {
      if (!rooms || !writeParticipantCounts) return
      try {
        await rooms.updateParticipantCount(roomId, count)
      } catch (err) {
        console.error('[DB] Failed to update participants:', err instanceof Error ? err.message : err)
      }
    },
  }
}
