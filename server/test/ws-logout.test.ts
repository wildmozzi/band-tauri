/**
 * 로그아웃(PR #268, 사용자 결정 2026-12-01): 클라이언트는 leave를 보내고 연결을 1000으로 닫은 뒤 익명으로 새 연결을 연다.
 * - 닫힌 뒤 서버에 앞사람의 자리·재개 가능한 세션이 남지 않는다
 * - 토큰 검증을 기다리는 사이 닫힌 연결에 세션을 재개하지 않는다(유예 타이머가 사라져 유령으로 남던 것)
 * - 입장 처리(DB 조회)를 기다리는 사이 온 leave는 입장 뒤에 처리된다(#268 리뷰 M-1: 유령 참가자 없음)
 */
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'http'
import type { WebSocketServer } from 'ws'
import { initializeWebSocket, wsActivity } from '../src/services/wsService'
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

const GRACE_MS = 400

async function startWs() {
  const gate = { verify: [] as (() => void)[], meta: [] as (() => void)[], holdMeta: false }
  const server = createServer()
  const wss = initializeWebSocket(server, null, {
    env: { NODE_ENV: 'test' },
    limits: { resumeGraceMs: GRACE_MS, joinBurst: 100, joinPerSec: 100 },
    deps: {
      hasBackend: true,
      // 'tok:<user>' 또는 검증을 붙잡는 'slow:<user>'
      verifyToken: async (token) => {
        if (token.startsWith('slow:')) await new Promise<void>(r => gate.verify.push(r))
        return token.split(':')[1] ?? null
      },
      fetchRoomMeta: async () => {
        if (gate.holdMeta) {
          gate.holdMeta = false
          await new Promise<void>(r => gate.meta.push(r))
        }
        return { hostId: 'host', freeJoin: true }
      },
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
  const inRoom = async (token: string | null) => {
    const c = await client()
    await authJoin(c, token, 'room')
    return c
  }
  return { gate, wss, client, inRoom }
}

const left = (id: string) => (m: any) => m.type === 'participant-left' && m.oderId === id

describe('로그아웃', () => {
  it('leave 뒤 바로 닫으면 자리가 즉시 비고, 같은 JWT로도 그 세션을 재개하지 못한다', async () => {
    const { client, inRoom, wss } = await startWs()
    const watcher = await inRoom('tok:watcher')
    const bob = await inRoom('tok:bob')
    bob.send({ type: 'start-performing', instrument: 'bass' })
    assert.ok(await watcher.waitFor(m => m.type === 'performer-updated' && m.oderId === bob.id))

    bob.send({ type: 'leave' })
    bob.ws.close(1000, 'signed-out')
    assert.ok(await watcher.waitFor(left(bob.id), GRACE_MS / 2), '유예를 기다리지 않고 나가야 한다')
    assert.equal(wsActivity(wss)?.performers, 0)

    const again = await client()
    again.send({ type: 'auth', accessToken: 'tok:bob', resumeClientId: bob.id })
    assert.ok(await again.waitFor(m => m.type === 'auth-result'))
    assert.ok(!again.has(m => m.resumed === true))

    // 로그아웃 뒤의 새 연결은 익명이라 채팅·연주를 못 한다
    const anon = await inRoom(null)
    anon.send({ type: 'chat', message: 'x' })
    assert.ok(await anon.waitFor(m => m.type === 'error' && m.code === 'chat-login-required'))
  })

  it('재개 검증을 기다리는 사이 닫으면 재개하지 않고, 옛 자리는 유예가 끝나면 비워진다', async () => {
    const { gate, client, inRoom } = await startWs()
    const watcher = await inRoom('tok:watcher')
    const bob = await inRoom('tok:bob')
    bob.ws.terminate() // 망 끊김 → 유예
    const retry = await client()
    retry.send({ type: 'auth', accessToken: 'slow:bob', resumeClientId: bob.id })
    assert.ok(await waitFor(() => gate.verify.length === 1))
    retry.ws.close(1000, 'signed-out')
    assert.ok(await waitFor(() => retry.closedCode !== null))
    await sleep(30) // 서버의 close 처리
    gate.verify[0]()
    assert.ok(await watcher.waitFor(left(bob.id), GRACE_MS * 4), '유령으로 남으면 안 된다')
  })
})

describe('입장 대기 중 나가기 (#268 리뷰 M-1)', () => {
  it('DB 조회를 기다리는 사이 온 leave는 입장 뒤에 처리되어 참가자로 남지 않는다', async () => {
    const { gate, client, inRoom } = await startWs()
    const watcher = await inRoom('tok:watcher')
    const bob = await client()
    bob.send({ type: 'auth', accessToken: 'tok:bob' })
    assert.ok(await bob.waitFor(m => m.type === 'auth-result'))
    gate.holdMeta = true
    bob.send({ type: 'join', roomId: 'room' })
    assert.ok(await waitFor(() => gate.meta.length === 1))
    bob.send({ type: 'leave' })
    await sleep(50)
    gate.meta[0]()
    assert.ok(await bob.waitFor(m => m.type === 'room-state'))
    assert.ok(await watcher.waitFor(left(bob.id)))

    const late = await inRoom('tok:late')
    const state = late.inbox.find(m => m.type === 'room-state')
    assert.deepEqual(state.peerIds, [watcher.id])
  })
})
