import { createHash, randomBytes } from 'crypto'
import { hostname as osHostname } from 'os'

type Env = Record<string, string | undefined>

/** `ROOM_TRACKS_ENV` 형식: 저장소 key의 한 세그먼트로 쓴다 */
const ROOM_TRACKS_ENV_PATTERN = /^[a-z0-9-]{1,32}$/

/**
 * 합주실 음원(`room-tracks`) 객체의 환경 접두사 (P2-38, 설계 docs/overhaul/backing-track-design.md 1.3절).
 *
 * 서버는 시작할 때와 매시 "자기 환경 접두사 안"의 객체만 지운다. 데모 단계라 개발·로컬 서버가 운영과 같은 저장소를 볼 수 있어서,
 * 환경 이름이 겹치면 다른 서버의 곡을 지운다 — 그래서:
 * - `ROOM_TRACKS_ENV`가 있으면 그 값(`[a-z0-9-]{1,32}`). 형식이 틀리면 어디서든 throw(조용히 다른 접두사로 돌지 않게)
 * - 없고 운영(NODE_ENV=production)이면 throw → 서버 시작 실패(운영이 개발 접두사로 조용히 도는 일을 막는다. `requirePublicApiUrl`과 같은 방식)
 * - 없고 그 밖이면 `dev-<호스트 이름 해시 8자>`
 */
export function resolveRoomTracksEnv(env: Env = process.env, hostname: string = osHostname()): string {
  const raw = (env.ROOM_TRACKS_ENV ?? '').trim()
  const hint = 'Set it to a name unique to this deployment, e.g. `ROOM_TRACKS_ENV = "prod"` in fly.toml [env] (see server/.env.example, docs/overhaul/storage.md).'
  if (raw) {
    if (!ROOM_TRACKS_ENV_PATTERN.test(raw)) throw new Error(`[CONFIG] ROOM_TRACKS_ENV must match [a-z0-9-]{1,32}. ${hint}`)
    return raw
  }
  if (env.NODE_ENV === 'production') throw new Error(`[CONFIG] ROOM_TRACKS_ENV is not set. ${hint}`)
  return `dev-${createHash('sha256').update(hostname).digest('hex').slice(0, 8)}`
}

/** 프로세스마다 다른 값(저장소 key의 한 세그먼트). 재시작하면 바뀌어 옛 프로세스의 곡을 구분한다 */
export function newRoomTracksBootId(): string {
  return randomBytes(8).toString('hex')
}
