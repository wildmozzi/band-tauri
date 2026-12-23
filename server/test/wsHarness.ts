/**
 * 통합 테스트용 WS 서버 띄우기·정리 (구조 점검 #307-11).
 * 파일마다 복사돼 있던 startWs()·client()·servers/openClients 배열·after() 정리를 한 곳에 둔다.
 *
 *   const h = wsHarness()                       // 파일 맨 위에서 한 번: after()로 자동 정리가 걸린다
 *   const url = await h.startWs({ rooms: ROOMS, limits: { joinBurst: 100 } })
 *   const c = await h.client(url)               // 정리 대상으로 기록되는 연결
 *
 * startWs의 기본값(테스트 환경, 백엔드 있음, 'tok:<userId>' 토큰, 참가자 수 기록 없음)은 deps·env로 덮어쓴다.
 * 기본값 없이 옵션을 그대로 넘기려면 listen(options)을 쓴다. WS 없이 HTTP 앱만 띄우려면 listenHttp(app).
 * 상태는 wsHarness()를 부른 파일 안에만 있다 — 테스트 파일이 동시에 돌아도 서로의 서버·연결을 건드리지 않는다.
 */
import { after } from 'node:test'
import { createServer, type RequestListener, type Server } from 'http'
import type { WebSocket, WebSocketServer } from 'ws'
import { initializeWebSocket, type RoomMeta, type WsDeps, type WsOptions } from '../src/services/wsService'
import { connect, testVerifier, type TestClient } from './helpers'

export interface StartWsOptions extends Omit<WsOptions, 'deps' | 'env'> {
  /** NODE_ENV=test 위에 덮어쓴다 */
  env?: Record<string, string>
  /** 기본 deps 위에 덮어쓴다 */
  deps?: Partial<WsDeps>
  /** 방 id → 메타. 없으면 모든 방이 { hostId: 'host', freeJoin: true } (deps.fetchRoomMeta가 우선) */
  rooms?: Record<string, RoomMeta>
}

export interface Listening {
  url: string
  server: Server
  wss: WebSocketServer
}

const FREE_ROOM: RoomMeta = { hostId: 'host', freeJoin: true }

export function wsHarness() {
  const servers: { server: Server; wss: WebSocketServer | null }[] = []
  const clients: TestClient[] = []
  const sockets: WebSocket[] = []

  after(() => {
    for (const c of clients) c.ws.terminate()
    for (const ws of sockets) ws.terminate()
    for (const { server, wss } of servers) {
      wss?.close()
      server.close()
    }
  })

  /** WS 없이 HTTP 앱만 127.0.0.1 빈 포트에 띄우고 http:// 주소를 돌려준다. after()에서 닫는다 */
  async function listenHttp(app: RequestListener): Promise<string> {
    const server = createServer(app)
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
    servers.push({ server, wss: null })
    return `http://127.0.0.1:${(server.address() as { port: number }).port}`
  }

  /** 옵션을 그대로 initializeWebSocket에 넘겨 127.0.0.1 빈 포트에 띄운다. app을 주면 같은 포트에서 HTTP도 받는다 */
  async function listen(options: WsOptions, app?: RequestListener): Promise<Listening> {
    const server = app ? createServer(app) : createServer()
    const wss = initializeWebSocket(server, null, options)
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
    servers.push({ server, wss })
    return { url: `ws://127.0.0.1:${(server.address() as { port: number }).port}`, server, wss }
  }

  /** 기본 테스트 deps로 띄우고 ws:// 주소를 돌려준다 */
  async function startWs(opts: StartWsOptions = {}): Promise<string> {
    return (await startWsServer(opts)).url
  }

  /** startWs와 같고, wss·server도 돌려준다 */
  function startWsServer({ env, deps, rooms, ...rest }: StartWsOptions = {}, app?: RequestListener): Promise<Listening> {
    return listen({
      ...rest,
      env: { NODE_ENV: 'test', ...env },
      deps: {
        hasBackend: true,
        verifyToken: testVerifier,
        fetchRoomMeta: async (roomId) => (rooms ? rooms[roomId] ?? null : { ...FREE_ROOM }),
        updateParticipants: async () => {},
        ...deps,
      },
    }, app)
  }

  /** 연결하고 welcome까지 기다린다. after()에서 끊는다 */
  async function client(url: string, headers?: Record<string, string>): Promise<TestClient> {
    const c = await connect(url, headers)
    clients.push(c)
    return c
  }

  /** 다른 방법으로 만든 연결을 정리 대상에 넣는다 */
  function track(...items: (TestClient | WebSocket)[]): void {
    for (const it of items) {
      if ('inbox' in it) clients.push(it)
      else sockets.push(it)
    }
  }

  return { listen, listenHttp, startWs, startWsServer, client, track, clients: clients as readonly TestClient[] }
}
