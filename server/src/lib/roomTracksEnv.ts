import { createHash, randomBytes } from 'crypto'
import { hostname as osHostname } from 'os'

type Env = Record<string, string | undefined>

/** `ROOM_TRACKS_ENV` 형식: 저장소 key의 한 세그먼트로 쓴다 */
const ROOM_TRACKS_ENV_PATTERN = /^[a-z0-9-]{1,32}$/

export interface RoomTracksEnv {
  /** 환경 접두사. null이면 합주실 음원 **올리기를 끈다**(서버는 그대로 뜬다) */
  env: string | null
  /** 시작 로그에 한 번 남길 경고(없으면 null) */
  warning: string | null
}

/**
 * 합주실 음원(`room-tracks`) 객체의 환경 접두사 (P2-38, 설계 docs/overhaul/backing-track-design.md 1.3절).
 *
 * 서버는 시작할 때와 매시 "자기 환경 접두사 안"의 객체만 지운다. 데모 단계라 개발·로컬 서버가 운영과 같은 저장소를 볼 수 있어서,
 * 환경 이름이 겹치면 다른 서버의 곡을 지운다 — 그래서:
 * - `ROOM_TRACKS_ENV`가 있고 형식(`[a-z0-9-]{1,32}`)이 맞으면 그 값
 * - 형식이 틀리면 **접두사 없음**(올리기 끔) + 경고 — 조용히 다른 접두사로 돌지 않는다
 * - 없고 운영(NODE_ENV=production)이면 **접두사 없음**(올리기 끔) + 경고. 운영이 개발 접두사로 조용히 도는 일을 막되,
 *   **서버 시작은 막지 않는다**(코디네이터 결정 2026-12-15: 배포가 버킷·환경변수 승인에 묶이지 않게). 올리기만 503이고
 *   음원분리 기록의 곡과 시그널링은 그대로 된다
 * - 없고 그 밖이면 `dev-<호스트 이름 + 포트 해시 8자>` — 한 PC에서 서버를 둘 이상 띄워도(워크트리마다) 포트가 달라 겹치지 않는다
 * 이 함수는 throw하지 않는다.
 */
export function resolveRoomTracksEnv(env: Env = process.env, hostname: string = osHostname()): RoomTracksEnv {
  const raw = (env.ROOM_TRACKS_ENV ?? '').trim()
  const hint = 'Room backing-track uploads are disabled (503 backing-storage-unavailable); history tracks still work. '
    + 'Set it to a name unique to this deployment, e.g. `ROOM_TRACKS_ENV = "prod"` in fly.toml [env] (see server/.env.example, docs/overhaul/storage.md).'
  if (raw) {
    if (ROOM_TRACKS_ENV_PATTERN.test(raw)) return { env: raw, warning: null }
    return { env: null, warning: `[CONFIG] ROOM_TRACKS_ENV must match [a-z0-9-]{1,32}. ${hint}` }
  }
  if (env.NODE_ENV === 'production') return { env: null, warning: `[CONFIG] ROOM_TRACKS_ENV is not set. ${hint}` }
  const port = (env.PORT ?? '').trim() || '8080'
  return { env: `dev-${createHash('sha256').update(`${hostname}:${port}`).digest('hex').slice(0, 8)}`, warning: null }
}

/** 프로세스마다 다른 값(저장소 key의 한 세그먼트). 재시작하면 바뀌어 옛 프로세스의 곡을 구분한다 */
export function newRoomTracksBootId(): string {
  return randomBytes(8).toString('hex')
}
