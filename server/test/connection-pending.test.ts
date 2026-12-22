/**
 * 처리 대기 카운터 admit/release 짝 (#307 2번, signaling/connection). 소켓 없이 상한과 짝 맞춤을 본다.
 * 연결 전체 동작(1008 종료·중계 버림)은 ws-abuse.test.ts가 그물이다.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { admit, release, type PendingCounters } from '../src/signaling/connection'
import { MAX_PENDING_MESSAGES, MAX_PENDING_RELAY_BYTES, MAX_PENDING_RELAY_MESSAGES } from '../src/signaling/protocol'

const fresh = (): PendingCounters => ({ pending: 0, pendingRelay: 0, pendingRelayBytes: 0 })

describe('connection pending counters (admit/release)', () => {
  it('a normal message counts only pending and the pair returns to zero', () => {
    const c = fresh()
    assert.equal(admit(c, false, 500), 'ok')
    assert.deepEqual(c, { pending: 1, pendingRelay: 0, pendingRelayBytes: 0 })
    release(c, false, 500)
    assert.deepEqual(c, fresh())
  })

  it('a relay message counts relay messages and bytes and the pair returns to zero', () => {
    const c = fresh()
    assert.equal(admit(c, true, 700), 'ok')
    assert.deepEqual(c, { pending: 0, pendingRelay: 1, pendingRelayBytes: 700 })
    release(c, true, 700)
    assert.deepEqual(c, fresh())
  })

  it('normal messages are full at MAX_PENDING_MESSAGES without touching the counters', () => {
    const c = { ...fresh(), pending: MAX_PENDING_MESSAGES }
    assert.equal(admit(c, false, 1), 'full')
    assert.equal(c.pending, MAX_PENDING_MESSAGES)
  })

  it('relay is full by count or by bytes, and does not use the normal limit', () => {
    const byCount = { ...fresh(), pendingRelay: MAX_PENDING_RELAY_MESSAGES }
    assert.equal(admit(byCount, true, 1), 'relay-full')
    assert.equal(byCount.pendingRelay, MAX_PENDING_RELAY_MESSAGES)

    const byBytes = { ...fresh(), pendingRelayBytes: MAX_PENDING_RELAY_BYTES - 10 }
    assert.equal(admit(byBytes, true, 11), 'relay-full')
    assert.equal(admit(byBytes, true, 10), 'ok') // 상한과 같은 바이트까지는 받는다

    const normalFull = { ...fresh(), pending: MAX_PENDING_MESSAGES }
    assert.equal(admit(normalFull, true, 1), 'ok')
  })
})
