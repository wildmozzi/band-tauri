/**
 * #307 8번: HTTP 토큰 검증기는 앱마다 주입한다(전역 setTokenVerifier 없음).
 * 두 앱이 동시에 떠 있어도 서로의 검증기를 쓰지 않는다 — 테스트가 병렬로 돌아도 간섭이 없다는 근거.
 */
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { Server } from 'http'
import { createApp } from '../src/app'
import { supabaseTokenVerifier, type TokenVerifier } from '../src/lib/auth'

const servers: Server[] = []
after(() => { for (const s of servers) s.close() })

async function listen(verifyToken: TokenVerifier) {
  const server = createApp({ supabase: null, verifyToken, rateLimits: false }).listen(0)
  servers.push(server)
  await new Promise(r => server.once('listening', r))
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`
}

/** 인증 뒤 바로 답하는 경로: 구독 조회(인증 실패 401, 토큰 userId와 경로가 다르면 403) */
const subscription = (url: string, user: string) =>
  fetch(`${url}/api/payment/subscription/${user}`, { headers: { Authorization: 'Bearer tok' } })

describe('HTTP 인증 검증기 주입 (#307 8번)', () => {
  it('앱마다 자기 검증기를 쓴다', async () => {
    const a = await listen(async () => ({ userId: 'alice', photoUrl: null }))
    const b = await listen(async () => null)
    assert.equal((await subscription(b, 'alice')).status, 401)
    assert.notEqual((await subscription(a, 'alice')).status, 401)
    assert.equal((await subscription(a, 'bob')).status, 403)
  })

  it('supabaseTokenVerifier(null)은 항상 미인증', async () => {
    assert.equal(await supabaseTokenVerifier(null)('any'), null)
  })
})
