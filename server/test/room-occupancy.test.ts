/**
 * P2-36 ⑦: 합주실 목록의 악기 자리 — GET /api/rooms/occupancy(로그인 없이)
 * - 실제 WS 서버에 연주자를 넣고 악기별 수가 맞는지, 멈추면·나가면 빠지는지
 * - 숫자만(사용자 id·닉네임 없음), 형식이 틀린 id·너무 많은 id → 400, WS 서버 없음 → 503
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../src/app'
import { wsInstrumentCounts, type RoomMeta } from '../src/services/wsService'
import { OCCUPANCY_MAX_ROOMS } from '../src/routes/schemas'
import { authJoin, waitFor } from './helpers'
import { wsHarness } from './wsHarness'

const ROOM = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const EMPTY = '33333333-3333-4333-8333-333333333333'
const ROOMS: Record<string, RoomMeta> = {
  [ROOM]: { hostId: 'host-user', freeJoin: true },
  [OTHER]: { hostId: 'other-host', freeJoin: true },
}

const h = wsHarness()

function startApp(instrumentCounts?: (ids: readonly string[]) => Record<string, Record<string, number>> | null) {
  const app = createApp({ supabase: null, rateLimits: false, imageStorage: null, legacyImageStorage: null, postRepository: null, instrumentCounts })
  return h.listenHttp(app)
}

const get = (base: string, ids: string) => fetch(`${base}/api/rooms/occupancy?ids=${encodeURIComponent(ids)}`)

describe('GET /api/rooms/occupancy — 입력·응답', () => {
  it('로그인 없이 읽는다. 짧은 캐시, 숫자만', async () => {
    const base = await startApp(() => ({ [ROOM]: { guitar: 2 } }))
    const res = await get(base, `${ROOM},${EMPTY}`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'public, max-age=5')
    assert.deepEqual(await res.json(), { rooms: { [ROOM]: { guitar: 2 } } })
  })

  it('형식이 틀린 id·빈 목록·너무 많은 id → 400, 같은 id는 하나로', async () => {
    let asked: readonly string[] = []
    const base = await startApp((ids) => ((asked = ids), {}))
    for (const ids of ['', 'not-a-uuid', `${ROOM},x`, Array.from({ length: OCCUPANCY_MAX_ROOMS + 1 }, (_, i) => `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`).join(',')]) {
      assert.equal((await get(base, ids)).status, 400, `ids=${ids.slice(0, 40)}`)
    }
    assert.equal((await fetch(`${base}/api/rooms/occupancy`)).status, 400)
    assert.equal((await get(base, `${ROOM}, ${ROOM},`)).status, 200)
    assert.deepEqual(asked, [ROOM])
  })

  it('WS 서버가 아직 없으면 503', async () => {
    const base = await startApp()
    assert.equal((await get(base, ROOM)).status, 503)
  })
})

describe('실제 WS 서버의 악기별 연주자 수', () => {
  it('연주 중인 악기만 센다. 멈추거나 나가면 빠지고, 사용자 정보는 응답에 없다', async () => {
    const { url, wss } = await h.startWsServer({ rooms: ROOMS, limits: { resumeGraceMs: 200 } })
    const base = await startApp((ids) => wsInstrumentCounts(wss, ids))
    const counts = async () => ((await (await get(base, `${ROOM},${OTHER},${EMPTY}`)).json()) as { rooms: Record<string, Record<string, number>> }).rooms

    const host = await h.client(url)
    const a = await h.client(url)
    const b = await h.client(url)
    const viewer = await h.client(url)
    const other = await h.client(url)
    await authJoin(host, 'tok:host-user', ROOM)
    await authJoin(a, 'tok:player-a', ROOM)
    await authJoin(b, 'tok:player-b', ROOM)
    await authJoin(viewer, 'tok:viewer-user', ROOM)
    await authJoin(other, 'tok:other-host', OTHER)
    // 방장도 연주를 시작하기 전에는 악기 자리를 잡지 않는다. 관람자는 세지 않는다
    assert.deepEqual(await counts(), {})

    host.send({ type: 'start-performing', instrument: 'drums' })
    a.send({ type: 'start-performing', instrument: 'guitar' })
    b.send({ type: 'start-performing', instrument: 'guitar' })
    other.send({ type: 'start-performing', instrument: 'bass' })
    assert.ok(await waitFor(() => wsInstrumentCounts(wss, [ROOM])?.[ROOM]?.guitar === 2 && wsInstrumentCounts(wss, [OTHER])?.[OTHER]?.bass === 1))
    const text = JSON.stringify(await counts())
    assert.deepEqual(JSON.parse(text), { [ROOM]: { drums: 1, guitar: 2 }, [OTHER]: { bass: 1 } })
    for (const secret of ['host-user', 'player-a', 'viewer-user', host.id, a.id]) assert.ok(!text.includes(secret), `응답에 ${secret}이 있으면 안 된다`)

    // 아는 악기 id만 센다: 사용자가 넣은 글자(한글 문장·연락처)나 객체 속성 이름은 응답에 나가지 않는다(#343 리뷰 M-2)
    for (const [client, instrument] of [[viewer, '연락처 010-0000-0000'], [b, 'constructor']] as const) {
      client.send({ type: 'stop-performing' })
      client.send({ type: 'start-performing', instrument })
    }
    assert.ok(await waitFor(() => wsInstrumentCounts(wss, [ROOM])?.[ROOM]?.guitar === 1), '아는 악기 아닌 값은 세지 않는다')
    const odd = JSON.stringify(await counts())
    assert.deepEqual(JSON.parse(odd), { [ROOM]: { drums: 1, guitar: 1 }, [OTHER]: { bass: 1 } })
    for (const word of ['연락처', 'constructor', '010']) assert.ok(!odd.includes(word), `응답에 ${word}이 있으면 안 된다`)
    for (const v of Object.values(JSON.parse(odd)[ROOM])) assert.equal(typeof v, 'number')

    b.send({ type: 'stop-performing' })
    assert.ok(await waitFor(() => wsInstrumentCounts(wss, [ROOM])?.[ROOM]?.guitar === 1), '멈추면 빠진다(b는 이미 세지 않는 값)')
    a.send({ type: 'leave' })
    other.send({ type: 'leave' })
    assert.ok(await waitFor(() => !wsInstrumentCounts(wss, [ROOM])?.[ROOM]?.guitar), '나가면 빠진다')
    assert.deepEqual(await counts(), { [ROOM]: { drums: 1 } })
  })
})
