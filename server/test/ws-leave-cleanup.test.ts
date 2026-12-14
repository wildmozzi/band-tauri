/**
 * 합주실 퇴장 뒷정리 (P2-34 ②·⑥).
 * ② leave는 입장/퇴장 속도 제한에 걸리지 않는다 — 버려진 leave는 유령 자리를 남긴다(클라이언트는 이미 나간 것으로 본다).
 * ⑥ 인증된 연결이 leave 처리 전에 정상 종료(1000)되면 유예하지 않고 바로 퇴장시킨다. 망 끊김(1006)·수신 없음(4000)·1001은 그대로 유예.
 */
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'http'
import type { WebSocketServer } from 'ws'
import { initializeWebSocket, wsActivity } from '../src/services/wsService'
import type { WsLimits } from '../src/signaling/types'
import { authJoin, connect, sleep, waitFor, type TestClient } from './helpers'

const servers: { server: Server; wss: WebSocketServer }[] = []
const opened: TestClient[] = []

after(() => {
  for (const c of opened) c.ws.terminate()
  for (const { server, wss } of servers) {
    wss.close()
    server.close()
  }
})

const GRACE_MS = 600

async function startWs(limits: Partial<WsLimits> = {}) {
  const server = createServer()
  const wss = initializeWebSocket(server, null, {
    env: { NODE_ENV: 'test' },
    limits: { resumeGraceMs: GRACE_MS, joinBurst: 100, joinPerSec: 100, ...limits },
    deps: {
      hasBackend: true,
      verifyToken: async (token) => token.split(':')[1] ?? null,
      fetchRoomMeta: async () => ({ hostId: 'host', freeJoin: true }),
      updateParticipants: async () => {},
    },
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  servers.push({ server, wss })
  const url = `ws://127.0.0.1:${(server.address() as { port: number }).port}`
  const client = async () => {
    const c = await connect(url)
    opened.push(c)
    return c
  }
  const inRoom = async (token: string | null, roomId = 'room') => {
    const c = await client()
    await authJoin(c, token, roomId)
    return c
  }
  return { wss, client, inRoom }
}

const left = (id: string) => (m: any) => m.type === 'participant-left' && m.oderId === id

describe('leave는 입장/퇴장 속도 제한에 걸리지 않는다 (P2-34 ②)', () => {
  it('입장 버킷을 다 쓴 뒤의 leave도 처리되어 자리가 빈다', async () => {
    // 입장 버킷 1개, 충전은 사실상 없음: join 하나로 다 쓴다. 전에는 이 leave가 rate-limited로 버려졌다
    const { inRoom } = await startWs({ joinBurst: 1, joinPerSec: 0.001 })
    const watcher = await inRoom('tok:watcher')
    const bob = await inRoom('tok:bob')
    bob.send({ type: 'leave' })
    assert.ok(await watcher.waitFor(left(bob.id)), 'leave가 버려지면 유령 자리가 남는다')
    assert.ok(!bob.has(m => m.type === 'error' && m.code === 'rate-limited' && m.rejectedType === 'leave'))
  })

  it('일반 메시지 버킷이 비어도 방 안의 leave는 처리된다', async () => {
    const { inRoom } = await startWs({ msgBurst: 3, msgPerSec: 0.001, maxDropped: 1000 })
    const watcher = await inRoom('tok:watcher')
    const bob = await inRoom('tok:bob') // auth + join = 2개
    bob.send({ type: 'ping' }) // 3개째 — 버킷이 빈다
    bob.send({ type: 'ping' }) // 버려짐
    assert.ok(await bob.waitFor(m => m.type === 'error' && m.code === 'rate-limited'))
    bob.send({ type: 'leave' })
    assert.ok(await watcher.waitFor(left(bob.id)))
  })

  it('방 밖에서 거듭 보내는 leave는 일반 버킷을 따른다(공짜 leave로 쏟아 보내지 못함)', async () => {
    const { client } = await startWs({ msgBurst: 2, msgPerSec: 0.001, maxDropped: 1000 })
    const c = await client()
    c.send({ type: 'auth', accessToken: 'tok:bob' }) // 1
    assert.ok(await c.waitFor(m => m.type === 'auth-result'))
    c.send({ type: 'leave' }) // 2
    c.send({ type: 'leave' }) // 버려짐
    assert.ok(await c.waitFor(m => m.type === 'error' && m.code === 'rate-limited' && m.rejectedType === 'leave'))
  })
})

describe('인증된 연결의 정상 종료(1000)는 leave (P2-34 ⑥)', () => {
  it('leave 없이 1000으로 닫으면 유예 없이 바로 자리가 비고, 같은 JWT로도 재개하지 못한다', async () => {
    const { client, inRoom, wss } = await startWs()
    const watcher = await inRoom('tok:watcher')
    const bob = await inRoom('tok:bob')
    bob.send({ type: 'start-performing', instrument: 'bass' })
    assert.ok(await watcher.waitFor(m => m.type === 'performer-updated' && m.oderId === bob.id))

    bob.ws.close(1000, 'page-unload')
    assert.ok(await watcher.waitFor(left(bob.id), GRACE_MS / 2), '30초 유예 자리로 남으면 안 된다')
    assert.equal(wsActivity(wss)?.performers, 0)

    const again = await client()
    again.send({ type: 'auth', accessToken: 'tok:bob', resumeClientId: bob.id })
    assert.ok(await again.waitFor(m => m.type === 'auth-result'))
    assert.ok(!again.has(m => m.resumed === true))
  })

  for (const [label, drop] of [
    ['망 끊김(1006)', (c: TestClient) => c.ws.terminate()],
    ['going away(1001)', (c: TestClient) => c.ws.close(1001)],
    ['수신 없음(4000)', (c: TestClient) => c.ws.close(4000, 'stale')],
  ] as const) {
    it(`${label}은 그대로 유예하고 같은 clientId로 재개한다`, async () => {
      const { client, inRoom } = await startWs()
      const watcher = await inRoom('tok:watcher')
      const bob = await inRoom('tok:bob')
      drop(bob)
      assert.ok(await waitFor(() => bob.closedCode !== null))
      await sleep(GRACE_MS / 3)
      assert.ok(!watcher.has(left(bob.id)), '유예 중에는 나간 것으로 알리지 않는다')

      const again = await client()
      again.send({ type: 'auth', accessToken: 'tok:bob', resumeClientId: bob.id })
      assert.ok(await again.waitFor(m => m.type === 'welcome' && m.resumed === true))
      await sleep(GRACE_MS)
      assert.ok(!watcher.has(left(bob.id)))
    })
  }
})
