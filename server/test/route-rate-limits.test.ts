/**
 * #307 4번: 앱의 rateLimits: false가 방(/api/rooms)·음악(/api/music) 라우트에도 먹는다.
 * 예전엔 두 라우터가 이 옵션을 무시해 테스트에서 IP 제한을 끌 수 없었다.
 * 두 제한 모두 requireAuth보다 앞이라, 토큰 없는 요청은 제한이 켜져 있으면 한도 뒤 429, 꺼져 있으면 계속 401이다.
 * uploadLimiter는 프로세스 전역 하나라, 꺼진 경우를 먼저 본다.
 */
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import type { Server } from 'http'
import { createApp } from '../src/app'
import { limiter, passthrough, sendServiceError } from '../src/lib/http'
import { RepositoryError, StoreUnavailableError } from '../src/repositories/errors'

const servers: Server[] = []
after(() => { for (const s of servers) s.close() })

async function start(rateLimits?: boolean): Promise<string> {
  const server = createApp({ supabase: null, rateLimits }).listen(0)
  servers.push(server)
  await new Promise(r => server.once('listening', r))
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`
}

async function statuses(url: string, n: number): Promise<number[]> {
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    await r.arrayBuffer()
    out.push(r.status)
  }
  return out
}

describe('rateLimits: false reaches rooms and music routes', () => {
  it('off: POST /api/rooms past 30/min stays 401 (no 429)', async () => {
    const base = await start(false)
    const got = await statuses(`${base}/api/rooms`, 32)
    assert.deepEqual(new Set(got), new Set([401]))
  })

  it('off: music upload routes past 10/min stay 401 (no 429)', async () => {
    const base = await start(false)
    for (const p of ['/api/music/upload-score', '/api/music/separate-stems']) {
      const got = await statuses(`${base}${p}`, 12)
      assert.deepEqual(new Set(got), new Set([401]), p)
    }
  })

  it('on (default): POST /api/rooms hits 429 after 30', async () => {
    const base = await start()
    const got = await statuses(`${base}/api/rooms`, 31)
    assert.deepEqual(new Set(got.slice(0, 30)), new Set([401]))
    assert.equal(got[30], 429)
  })

  it('on (default): music upload hits 429 after 10', async () => {
    const base = await start()
    const got = await statuses(`${base}/api/music/upload-score`, 11)
    assert.deepEqual(new Set(got.slice(0, 10)), new Set([401]))
    assert.equal(got[10], 429)
  })
})

describe('lib/http helpers', () => {
  it('limiter({ enabled: false }) is passthrough', () => {
    assert.equal(limiter({ enabled: false, windowMs: 1000, limit: 1 }), passthrough)
    assert.notEqual(limiter({ windowMs: 1000, limit: 1 }), passthrough)
  })

  function fakeRes() {
    const r = { code: 0, body: undefined as unknown, status(c: number) { r.code = c; return r }, json(b: unknown) { r.body = b; return r } }
    return r
  }

  it('sendServiceError: store unavailable → 503 with the given body; RepositoryError only when asked', () => {
    const res = fakeRes()
    assert.equal(sendServiceError(res as never, new StoreUnavailableError('x'), 'down'), true)
    assert.equal(res.code, 503)
    assert.deepEqual(res.body, { success: false, error: 'down' })

    const repo = new RepositoryError('transient', 'x')
    assert.equal(sendServiceError(fakeRes() as never, repo, 'down'), false)
    const res2 = fakeRes()
    assert.equal(sendServiceError(res2 as never, repo, { success: false, code: 'c' }, { repositoryErrorUnavailable: true }), true)
    assert.equal(res2.code, 503)
    assert.deepEqual(res2.body, { success: false, code: 'c' })

    assert.equal(sendServiceError(fakeRes() as never, new Error('boom'), 'down'), false)
  })
})
