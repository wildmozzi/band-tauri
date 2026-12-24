/**
 * 종료 신호 처리 (P2-30 S1, 설계 audience-pa-design 1.2절): SIGTERM·SIGINT를 받으면 바뀐 관객 PA 믹스를 한 번 쓰고 끝낸다.
 * 가짜 process로 본다 — 실제 신호를 보내지 않는다.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { installShutdown, type ShutdownProcess } from '../src/lib/shutdown'
import { sleep, waitFor } from './helpers'

function fakeProc() {
  const listeners = new Map<string, () => void>()
  const exits: (number | undefined)[] = []
  const proc: ShutdownProcess = {
    on: (signal, listener) => { listeners.set(signal, listener) },
    exit: (code) => { exits.push(code) },
  }
  return { proc, exits, signal: (s: string) => listeners.get(s)?.(), signals: () => [...listeners.keys()] }
}

describe('installShutdown', () => {
  it('listens for SIGTERM and SIGINT by default', () => {
    const p = fakeProc()
    installShutdown({ flush: async () => ({ rooms: 0, failed: 0, timedOut: false }), hardLimitMs: 1000, proc: p.proc, log: () => {} })
    assert.deepEqual(p.signals().sort(), ['SIGINT', 'SIGTERM'])
  })

  for (const signal of ['SIGTERM', 'SIGINT']) {
    it(`${signal}: flushes once, then exits 0 — not before the flush is done`, async () => {
      const p = fakeProc()
      const lines: string[] = []
      let flushes = 0
      let release!: (v: { rooms: number; failed: number; timedOut: boolean }) => void
      installShutdown({
        flush: () => { flushes++; return new Promise(r => { release = r }) },
        hardLimitMs: 5000, proc: p.proc, log: l => lines.push(l),
      })
      p.signal(signal)
      await sleep(20)
      assert.equal(flushes, 1)
      assert.deepEqual(p.exits, [], 'must wait for the write')
      release({ rooms: 2, failed: 0, timedOut: false })
      assert.ok(await waitFor(() => p.exits.length === 1))
      assert.deepEqual(p.exits, [0])
      assert.ok(lines.some(l => l.includes('saved 2')))
    })
  }

  it('exits anyway when the flush fails, times out, or never returns', async () => {
    const failing = fakeProc()
    const lines: string[] = []
    installShutdown({ flush: async () => { throw new Error('db down') }, hardLimitMs: 5000, proc: failing.proc, log: l => lines.push(l) })
    failing.signal('SIGTERM')
    assert.ok(await waitFor(() => failing.exits.length === 1))
    assert.ok(lines.some(l => l.includes('db down')))

    const slow = fakeProc()
    installShutdown({ flush: async () => ({ rooms: 1, failed: 0, timedOut: true }), hardLimitMs: 5000, proc: slow.proc, log: l => lines.push(l) })
    slow.signal('SIGTERM')
    assert.ok(await waitFor(() => slow.exits.length === 1))
    assert.ok(lines.some(l => l.includes('timed out')))

    // 쓰기가 끝났지만 저장되지 않은 방은 "saved"로 적지 않는다(review L1)
    const partial = fakeProc()
    const partialLines: string[] = []
    installShutdown({ flush: async () => ({ rooms: 3, failed: 1, timedOut: false }), hardLimitMs: 5000, proc: partial.proc, log: l => partialLines.push(l) })
    partial.signal('SIGTERM')
    assert.ok(await waitFor(() => partial.exits.length === 1))
    assert.ok(partialLines.some(l => l.includes('saved 2 of 3') && l.includes('1 FAILED')), partialLines.join(' | '))
    assert.ok(!partialLines.some(l => l.includes('saved 3 audience')))

    const stuck = fakeProc()
    const t0 = Date.now()
    installShutdown({ flush: () => new Promise(() => {}), hardLimitMs: 40, proc: stuck.proc, log: () => {} })
    stuck.signal('SIGINT')
    assert.ok(await waitFor(() => stuck.exits.length === 1))
    assert.ok(Date.now() - t0 < 2000, 'the hard limit ends the wait')
  })

  it('a second signal exits at once and does not flush again', async () => {
    const p = fakeProc()
    let flushes = 0
    installShutdown({ flush: () => { flushes++; return new Promise(() => {}) }, hardLimitMs: 60_000, proc: p.proc, log: () => {} })
    p.signal('SIGINT')
    p.signal('SIGTERM')
    assert.deepEqual(p.exits, [0])
    assert.equal(flushes, 1)
  })
})
