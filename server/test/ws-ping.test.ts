/**
 * 앱 수준 ping → pong (P1-15): 클라이언트의 수신 없음 감지용. 신원·인증 상태와 무관하게 답한다.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { authJoin, connect, sleep } from './helpers'
import { wsHarness } from './wsHarness'

const h = wsHarness()

const startWs = () => h.startWs()

describe('ping → pong', async () => {
  const url = await startWs()

  it('인증 전에도 pong으로 답하고 auth-required 오류를 보내지 않는다', async () => {
    const c = await connect(url)
    h.track(c)
    c.send({ type: 'ping' })
    assert.ok(await c.waitFor(m => m.type === 'pong'))
    await sleep(50)
    assert.ok(!c.has(m => m.type === 'error'))
  })

  it('방 안의 인증된 연결도 pong을 받고, 다른 참가자에게는 아무것도 가지 않는다', async () => {
    const a = await connect(url)
    const b = await connect(url)
    h.track(a, b)
    await authJoin(a, 'tok:a', 'r1')
    await authJoin(b, 'tok:b', 'r1')
    const before = b.inbox.length
    a.send({ type: 'ping' })
    assert.ok(await a.waitFor(m => m.type === 'pong'))
    await sleep(50)
    assert.equal(b.inbox.length, before)
  })
})
