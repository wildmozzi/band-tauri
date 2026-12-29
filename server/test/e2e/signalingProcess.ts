/**
 * 웹 관람 끝에서 끝 시험(client/e2e/real-viewer.e2e.ts)이 띄우는 **실제 시그널링 서버 프로세스**.
 *
 * 실제인 것: `http.Server` + `initializeWebSocket`(조립부) + `signaling/*` 전부 — 운영 서버(`src/index.ts`)가 쓰는 것과 같은 코드다.
 * 가짜인 것(서버 통합 시험 `test/wsHarness.ts`와 같은 자리): 토큰 검증(Supabase `getUser` 대신 아래 `verifyToken`), 방 정보(DB 대신 설정으로 받은 표),
 * 참가자 수 쓰기(없음). 관객 PA·음원 저장소는 넘기지 않는다(메모리로만 돈다). HTTP API는 띄우지 않는다. 운영 서비스·비밀값을 쓰지 않는다.
 *
 * 실행: `node --import tsx test/e2e/signalingProcess.ts`, 설정은 환경변수 `E2E_SIGNALING_CONFIG`(JSON):
 *   { port, rooms: { <방 id>: RoomMeta }, userIds: [<받아 줄 사용자 id>] }
 * 127.0.0.1:port에 뜨면 표준 출력에 `READY <port>` 한 줄을 쓴다. 부모가 죽이면(SIGKILL) 그대로 끝난다 — 서버 재시작 시험이 그렇게 한다.
 * 듣기에 실패하면 표준 오류에 `LISTEN-ERROR <코드>`(예: `EADDRINUSE`)를 쓰고 1로 끝난다.
 * 표준 입력이 닫히면(= 띄운 시험 프로세스가 사라졌다 — 강제 종료 포함) 스스로 끝난다: 남아서 포트를 쥐고 있지 않게.
 *
 * 토큰: 클라이언트 e2e의 가짜 Supabase가 주는 서명 없는 JWT 꼴(`<머리>.<내용>.e2e-signature`, client/e2e/mocks/supabase.ts)만 받는다.
 * 신원은 그 토큰의 `sub`이고 설정의 `userIds`에 있어야 한다 — 메시지에 실린 `userId`·`isHost`는 서버가 읽지 않는다(이 시험이 보는 것).
 */
import { createServer } from 'http'
import type { VerifiedUser } from '../../src/lib/auth'
import { initializeWebSocket, type RoomMeta } from '../../src/services/wsService'

interface Config {
  port: number
  rooms: Record<string, RoomMeta>
  userIds: string[]
}

const E2E_SIGNATURE = 'e2e-signature'

function readConfig(): Config {
  const raw = process.env.E2E_SIGNALING_CONFIG
  if (!raw) throw new Error('E2E_SIGNALING_CONFIG가 없습니다')
  const cfg = JSON.parse(raw) as Config
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) throw new Error(`port가 틀렸습니다: ${String(cfg.port)}`)
  return cfg
}

/** 가짜 Supabase의 토큰 → 검증된 계정. 꼴이 틀리거나 모르는 사용자·만료면 null(익명) */
export function verifyE2eToken(token: string, userIds: readonly string[], nowSec = Date.now() / 1000): VerifiedUser | null {
  const parts = token.split('.')
  if (parts.length !== 3 || parts[2] !== E2E_SIGNATURE) return null
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { sub?: unknown; exp?: unknown }
    if (typeof payload.sub !== 'string' || !userIds.includes(payload.sub)) return null
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null
    return { userId: payload.sub, photoUrl: null }
  } catch {
    return null
  }
}

function main() {
  const cfg = readConfig()
  const server = createServer((_req, res) => {
    res.writeHead(404).end()
  })
  initializeWebSocket(server, null, {
    env: { NODE_ENV: 'test' },
    deps: {
      hasBackend: true,
      verifyToken: async (token) => verifyE2eToken(token, cfg.userIds),
      fetchRoomMeta: async (roomId) => cfg.rooms[roomId] ?? null,
      updateParticipants: async () => {},
    },
    writeParticipantCounts: false,
  })
  server.on('error', (err: NodeJS.ErrnoException) => {
    process.stderr.write(`LISTEN-ERROR ${err.code ?? 'UNKNOWN'} ${err.message}\n`)
    process.exit(1)
  })
  // 부모가 준 파이프가 닫히면 끝난다(터미널에서 직접 띄웠을 때는 끝내지 않는다)
  if (!process.stdin.isTTY) {
    process.stdin.on('end', () => process.exit(0))
    process.stdin.on('error', () => process.exit(0))
    process.stdin.resume()
  }
  server.listen(cfg.port, '127.0.0.1', () => {
    process.stdout.write(`READY ${cfg.port}\n`)
  })
}

if (require.main === module) main()
