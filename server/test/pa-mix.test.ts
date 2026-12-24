/**
 * 관객 PA — 관람 방송 전용 믹스 (P2-30 S1). 설계 docs/overhaul/audience-pa-design.md 8절의 서버 시험.
 * 실제 WS 서버에 가짜 방 정보·가짜 저장소를 주입한다. 신원은 토큰('tok:<userId>'), 권한은 가짜 DB(rooms 표)다.
 *
 * - 권한 없는 사람의 조회·조절·구독 거부(값 없음), 클라이언트가 보낸 isHost·userId 무시
 * - 구독은 서버가 보기에 방송 담당인 한 명만, 방송 담당 교체 뒤 같은 epoch·rev·값
 * - epoch·rev·ackOp, 권한 캐시(pa-mix-access), 저장(방 비움·서버 재시작·늦은 쓰기·종료·테이블 없음·읽기 실패)
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { WebSocket } from 'ws'
import { wsFlushPaMix, type RoomMeta, type WsDeps } from '../src/services/wsService'
import { createPaMix, expectedBroadcasterOf, parseStoredPaMix } from '../src/signaling/paMix'
import { paMixDeps } from '../src/signaling/roomDeps'
import { createRegistry } from '../src/signaling/registry'
import { createRoomMeta } from '../src/signaling/roomMeta'
import { DEFAULT_LIMITS, type Client, type WsLimits } from '../src/signaling/types'
import { TokenBucket } from '../src/signaling/rateLimit'
import { StoreUnavailableError, RepositoryError } from '../src/repositories/errors'
import type { StoredPaMix } from '../src/repositories/paMixRepository'
import { authJoin, engineKey, sleep, waitFor, type TestClient } from './helpers'
import { settle, settleAll } from './wsSettle'
import { wsHarness, type StartWsOptions } from './wsHarness'

const h = wsHarness()

const LIMITS: Partial<WsLimits> = { joinBurst: 10_000, joinPerSec: 10_000, msgBurst: 10_000, msgPerSec: 10_000, paSaveDebounceMs: 15 }
const rooms = (): Record<string, RoomMeta> => ({ jam: { hostId: 'host', freeJoin: true }, other: { hostId: 'host2', freeJoin: true } })

/** 가짜 room_pa_mix: 읽기·쓰기 실패, 테이블 없음, 쓰기 붙잡기를 켤 수 있다 */
function fakeStore(initial: Record<string, StoredPaMix> = {}) {
  const s = {
    rows: new Map<string, StoredPaMix>(Object.entries(initial)),
    updatedBy: new Map<string, string | null>(),
    reads: 0,
    writes: 0,
    failReads: 0,
    failWrites: 0,
    noTable: false,
    /** 걸려 있으면 쓰기가 이 Promise가 풀릴 때까지 끝나지 않는다 */
    gate: null as Promise<void> | null,
    /** true면 쓰기가 실패하는 순간 gate를 건다: 다시 쓰기를 붙잡아 두고 release()로 푼다(시간 창 없이 순서를 정한다) */
    holdRetry: false,
    release: () => {},
    deps: {} as Pick<WsDeps, 'fetchPaMix' | 'savePaMix'>,
  }
  s.deps = {
    fetchPaMix: async (roomId) => {
      s.reads++
      if (s.noTable) return { status: 'no-table' }
      if (s.failReads > 0) {
        s.failReads--
        throw new Error('read down')
      }
      return { status: 'ok', mix: s.rows.has(roomId) ? structuredClone(s.rows.get(roomId)) : null }
    },
    savePaMix: async (roomId, mix, userId) => {
      s.writes++
      if (s.gate) await s.gate
      if (s.noTable) return 'no-table'
      if (s.failWrites > 0) {
        s.failWrites--
        if (s.holdRetry) {
          s.holdRetry = false
          s.gate = new Promise<void>(r => { s.release = () => { s.gate = null; r() } })
        }
        throw new Error('write down')
      }
      s.rows.set(roomId, structuredClone(mix))
      s.updatedBy.set(roomId, userId)
      return 'ok'
    },
  }
  return s
}

const start = (opts: StartWsOptions = {}) => h.startWs({ rooms: rooms(), ...opts, limits: { ...LIMITS, ...opts.limits } })

async function enter(url: string, token: string | null, roomId = 'jam', extra: Record<string, unknown> = {}): Promise<TestClient> {
  const c = await h.client(url)
  await authJoin(c, token, roomId, extra)
  await settle(c)
  return c
}

const desc = (seed: number) => ({ ssrc: seed, key: engineKey(seed), candidates: [] })
let seedCounter = 100

/** 연주 시작 + 엔진 켬(native-descriptor) — 앱이 구독 전에 보내는 순서 그대로 */
async function perform(c: TestClient, seed = ++seedCounter) {
  c.send({ type: 'start-performing', instrument: 'guitar' })
  c.send({ type: 'native-descriptor', descriptor: desc(seed) })
  await settle(c)
}

async function performer(url: string, user: string, roomId = 'jam'): Promise<TestClient> {
  const c = await enter(url, `tok:${user}`, roomId)
  await perform(c)
  return c
}

const isPa = (m: any) => typeof m.type === 'string' && m.type.startsWith('pa-mix-')
const states = (c: TestClient) => c.inbox.filter(m => m.type === 'pa-mix-state')
const last = (c: TestClient) => states(c).at(-1)
const errors = (c: TestClient, code?: string) => c.inbox.filter(m => m.type === 'error' && (code ? m.code === code : String(m.code).startsWith('pa-')))
const clear = (...cs: TestClient[]) => { for (const c of cs) c.inbox.length = 0 }
const channel = (state: any, peerId: string) => state.channels.find((ch: any) => ch.peerId === peerId)
const DEFAULT = { gain: 1, pan: 0, muted: false }

/** 권한 없는 사람이 받은 상태에는 broadcaster·by가 아예 없어야 한다 */
function assertPlainState(state: any) {
  assert.equal(state.canControl, false)
  assert.ok(!('broadcaster' in state), 'broadcaster must not be sent to someone without the capability')
  assert.ok(!('by' in state), 'by must not be sent to someone without the capability')
}

describe('pa-mix: shared broadcaster rule (fixtures/broadcaster-rule)', () => {
  const cases: { name: string; performers: { id: string; isHost: boolean }[]; expected: string | null }[] =
    JSON.parse(readFileSync(join(__dirname, '..', '..', 'fixtures', 'broadcaster-rule', 'cases.json'), 'utf8'))

  it('the server rule gives the fixture answer for every case, in any order', () => {
    assert.ok(cases.length >= 10)
    for (const c of cases) {
      assert.equal(expectedBroadcasterOf(c.performers), c.expected, c.name)
      assert.equal(expectedBroadcasterOf([...c.performers].reverse()), c.expected, `${c.name} (reversed)`)
    }
  })
})

describe('pa-mix: who gets the mix', () => {
  it('sends pa-mix-access + pa-mix-state to the DB host on join, and nothing to anyone else', async () => {
    const url = await start()
    const host = await enter(url, 'tok:host')
    const member = await enter(url, 'tok:ua')
    const anon = await enter(url, null)
    const p = await performer(url, 'ub')
    await settleAll(null, [host, member, anon, p])

    const pa = host.inbox.filter(isPa)
    assert.deepEqual(pa[0], { type: 'pa-mix-access', canControl: true })
    assert.equal(pa[1].type, 'pa-mix-state')
    assert.equal(typeof pa[1].epoch, 'string')
    assert.ok(pa[1].epoch.length >= 8)
    assert.deepEqual({ ...pa[1], epoch: '' }, { type: 'pa-mix-state', epoch: '', rev: 1, canControl: true, ackOp: 0, master: { gain: 1 }, channels: [], broadcaster: null })
    // room-state 뒤에 온다
    assert.ok(host.inbox.findIndex(m => m.type === 'room-state') < host.inbox.findIndex(isPa))
    // 연주자가 생기면 channels에 들어온다(rev는 그대로). 옛 앱 방송 담당: 연주자가 있는데 broadcaster는 null
    assert.deepEqual(last(host).channels, [{ peerId: p.id, ...DEFAULT }])
    assert.equal(last(host).rev, 1)
    assert.equal(last(host).broadcaster, null)
    for (const c of [member, anon, p]) assert.deepEqual(c.inbox.filter(isPa), [], 'only the host may hear about the PA')
  })

  it('rejects get/set/reset from non-host performers, viewers, anonymous viewers and other rooms — no values, state unchanged', async () => {
    const url = await start()
    const host = await enter(url, 'tok:host')
    const p = await performer(url, 'ua')
    const viewer = await enter(url, 'tok:ub')
    const anon = await enter(url, null)
    const otherRoomMember = await performer(url, 'uc', 'other')
    const otherRoomHost = await enter(url, 'tok:host2', 'other')
    const lobby = await h.client(url)
    lobby.send({ type: 'auth', accessToken: 'tok:ud' })
    await lobby.waitFor(m => m.type === 'auth-result')
    host.send({ type: 'pa-mix-set', op: 1, target: { peerId: p.id }, gain: 0.5 })
    await settle(host)
    const before = last(host)
    clear(host, p, viewer, anon, otherRoomMember, otherRoomHost, lobby)

    const attempts = [
      { type: 'pa-mix-get' },
      { type: 'pa-mix-set', op: 1, target: { peerId: p.id }, gain: 2 },
      { type: 'pa-mix-set', op: 2, target: 'master', gain: 0 },
      { type: 'pa-mix-reset', op: 3 },
      // 거짓 신원을 실어 보내도 무시한다
      { type: 'pa-mix-set', op: 4, target: { peerId: p.id }, gain: 3, isHost: true, userId: 'host', from: host.id },
      { type: 'pa-mix-get', isHost: true, userId: 'host' },
    ]
    for (const c of [p, viewer, anon, otherRoomMember]) {
      for (const m of attempts) c.send(m)
      await settle(c)
      assert.deepEqual(errors(c).map(e => e.code), attempts.map(() => 'pa-not-allowed'))
      assert.deepEqual(c.inbox.filter(isPa), [], 'a rejected connection receives no value')
      for (const e of errors(c)) assert.deepEqual(Object.keys(e).sort(), ['code', 'message', 'type'])
    }
    // 다른 방의 방장은 자기 방 권한자일 뿐이다: 이 방의 연주자는 그에게 없는 채널이고, 그가 받는 것은 자기 방의 값이다
    otherRoomHost.send({ type: 'pa-mix-set', op: 1, target: { peerId: p.id }, gain: 2 })
    await settle(otherRoomHost)
    assert.deepEqual(errors(otherRoomHost).map(e => e.code), ['pa-unknown-channel'])
    // 방 밖(로비)은 조용히 무시
    for (const m of attempts) lobby.send(m)
    await sleep(50)
    assert.deepEqual(lobby.inbox, [])

    await settleAll(null, [host])
    assert.deepEqual(host.inbox.filter(isPa), [], 'rejected attempts must not notify the host')
    host.send({ type: 'pa-mix-get' })
    await settle(host)
    assert.deepEqual(last(host), before)
  })

  it('does not trust isHost / userId sent on join either', async () => {
    const url = await start()
    const host = await enter(url, 'tok:host')
    const liar = await enter(url, 'tok:ua', 'jam', { isHost: true, userId: 'host' })
    liar.send({ type: 'pa-mix-get' })
    liar.send({ type: 'pa-mix-reset', op: 1 })
    await settle(liar)
    assert.deepEqual(liar.inbox.filter(isPa), [])
    assert.deepEqual(errors(liar).map(e => e.code), ['pa-not-allowed', 'pa-not-allowed'])
    await settle(host)
    assert.equal(last(host).rev, 1)
  })
})

describe('pa-mix: operations', () => {
  it('applies set/reset, bumps rev only when a value changes, and reports ackOp per connection', async () => {
    const url = await start()
    const host = await enter(url, 'tok:host')
    const a = await performer(url, 'ua')
    const b = await performer(url, 'ub')
    await settle(host)
    const epoch = last(host).epoch
    clear(host)

    host.send({ type: 'pa-mix-set', op: 1, target: { peerId: a.id }, gain: 0.5 })
    host.send({ type: 'pa-mix-set', op: 2, target: { peerId: a.id }, muted: true })
    host.send({ type: 'pa-mix-set', op: 3, target: { peerId: b.id }, pan: -0.5, gain: 2, junk: 'dropped' })
    host.send({ type: 'pa-mix-set', op: 4, target: 'master', gain: 0.25 })
    await settle(host)
    assert.deepEqual(states(host).map(s => [s.rev, s.ackOp]), [[2, 1], [3, 2], [4, 3], [5, 4]])
    const s = last(host)
    assert.equal(s.epoch, epoch)
    assert.deepEqual(s.master, { gain: 0.25 })
    assert.deepEqual(channel(s, a.id), { peerId: a.id, gain: 0.5, pan: 0, muted: true })
    assert.deepEqual(channel(s, b.id), { peerId: b.id, gain: 2, pan: -0.5, muted: false })
    assert.deepEqual(s.by, { clientId: host.id, nickname: last(host).by.nickname })
    assert.deepEqual(Object.keys(s).sort(), ['ackOp', 'broadcaster', 'by', 'canControl', 'channels', 'epoch', 'master', 'rev', 'type'])

    // 같은 값: rev는 그대로, ackOp만 오른다
    clear(host)
    host.send({ type: 'pa-mix-set', op: 5, target: 'master', gain: 0.25 })
    await settle(host)
    assert.deepEqual(states(host).map(x => [x.rev, x.ackOp]), [[5, 5]])

    // get은 rev를 올리지 않고 보낸 사람에게만 답한다
    clear(host, a, b)
    host.send({ type: 'pa-mix-get' })
    await settleAll(host, [a, b])
    assert.deepEqual(states(host).map(x => [x.rev, x.ackOp]), [[5, 5]])
    assert.deepEqual([...a.inbox, ...b.inbox].filter(isPa), [])

    // 초기화: 전원 0 dB·가운데, 전체 0 dB
    clear(host)
    host.send({ type: 'pa-mix-reset', op: 6 })
    await settle(host)
    assert.deepEqual(last(host).master, { gain: 1 })
    assert.deepEqual(last(host).channels, [{ peerId: a.id, ...DEFAULT }, { peerId: b.id, ...DEFAULT }])
    assert.deepEqual([last(host).rev, last(host).ackOp], [6, 6])
    // 이미 기본값이면 rev는 그대로
    host.send({ type: 'pa-mix-reset', op: 7 })
    await settle(host)
    assert.deepEqual([last(host).rev, last(host).ackOp], [6, 7])
  })

  it('rejects bad values and unknown channels without changing anything', async () => {
    const url = await start()
    const host = await enter(url, 'tok:host')
    const a = await performer(url, 'ua')
    const viewer = await enter(url, 'tok:ub')
    const elsewhere = await performer(url, 'uc', 'other')
    await settle(host)
    clear(host)

    const invalid = [
      { op: 1, target: { peerId: a.id }, gain: 4.01 },
      { op: 1, target: { peerId: a.id }, gain: -0.1 },
      { op: 1, target: { peerId: a.id }, gain: '1' },
      { op: 1, target: { peerId: a.id }, gain: null },
      { op: 1, target: { peerId: a.id }, pan: 1.5 },
      { op: 1, target: { peerId: a.id }, pan: -2 },
      { op: 1, target: { peerId: a.id }, muted: 'yes' },
      { op: 1, target: { peerId: a.id } },
      { op: 0, target: { peerId: a.id }, gain: 1 },
      { op: 1.5, target: { peerId: a.id }, gain: 1 },
      { op: -3, target: { peerId: a.id }, gain: 1 },
      { target: { peerId: a.id }, gain: 1 },
      { op: 1, gain: 1 },
      { op: 1, target: 'everyone', gain: 1 },
      { op: 1, target: { peerId: 7 }, gain: 1 },
      { op: 1, target: [a.id], gain: 1 },
      { op: 1, target: 'master' },
      { op: 1, target: 'master', gain: 9 },
    ]
    for (const m of invalid) host.send({ type: 'pa-mix-set', ...m })
    host.send({ type: 'pa-mix-reset' })
    host.send({ type: 'pa-mix-reset', op: 'x' })
    await settle(host)
    assert.deepEqual(errors(host).map(e => e.code), [...invalid.map(() => 'pa-invalid'), 'pa-invalid', 'pa-invalid'])
    assert.deepEqual(states(host), [])

    // 채널은 "지금 연주 중인 사람"뿐이다: 관람자, 연주하지 않는 방장 자신, 다른 방 연주자, 없는 id
    clear(host)
    for (const peerId of [viewer.id, host.id, elsewhere.id, 'nobody']) host.send({ type: 'pa-mix-set', op: 9, target: { peerId }, gain: 0.5 })
    await settle(host)
    assert.deepEqual(errors(host).map(e => e.code), ['pa-unknown-channel', 'pa-unknown-channel', 'pa-unknown-channel', 'pa-unknown-channel'])
    host.send({ type: 'pa-mix-get' })
    await settle(host)
    assert.deepEqual([last(host).rev, last(host).ackOp], [1, 0])
    assert.deepEqual(last(host).channels, [{ peerId: a.id, ...DEFAULT }], 'a host who is not performing has no channel')
  })

  it('rate-limits pa-mix-set on its own bucket (pa-rate-limited), leaving the general bucket alone', async () => {
    // 일반 버킷은 30개뿐이고 다시 차지 않는다: pa-mix-set 40개가 일반 버킷을 썼다면 중간에 rate-limited가 난다
    const url = await start({ limits: { paSetBurst: 40, paSetPerSec: 0.001, msgBurst: 30, msgPerSec: 0.001 } })
    const host = await enter(url, 'tok:host')
    const a = await performer(url, 'ua')
    await settle(host)
    clear(host)
    for (let op = 1; op <= 45; op++) host.send({ type: 'pa-mix-set', op, target: { peerId: a.id }, gain: op / 100 })
    await settle(host)
    assert.deepEqual(states(host).map(s => s.ackOp), Array.from({ length: 40 }, (_, i) => i + 1))
    assert.equal(last(host).rev, 41)
    assert.equal(channel(last(host), a.id).gain, 0.4)
    // 넘친 5개: 알림은 묶어서 한 번(1초에 한 번)
    assert.equal(errors(host, 'pa-rate-limited').length, 1)
    assert.deepEqual(host.inbox.filter(m => m.type === 'error' && m.code === 'rate-limited'), [], 'pa-mix-set does not use the general bucket')
  })
})

describe('pa-mix: rate limit of connections without the capability', () => {
  it('pa-mix-set from a non-capable connection spends the general bucket, not the dedicated one', async () => {
    const url = await start({ limits: { paSetBurst: 1000, paSetPerSec: 1000, msgBurst: 30, msgPerSec: 0.001 } })
    const host = await enter(url, 'tok:host')
    const member = await enter(url, 'tok:ua')
    clear(host, member)
    for (let op = 1; op <= 60; op++) member.send({ type: 'pa-mix-set', op, target: 'master', gain: 0.5 })
    assert.ok(await member.waitFor(m => m.type === 'error' && m.code === 'rate-limited'), 'the general limit applies')
    await sleep(50)
    const denied = errors(member, 'pa-not-allowed').length
    assert.ok(denied > 0 && denied < 30, `only what the general bucket lets through is answered (${denied})`)
    assert.deepEqual(errors(member, 'pa-rate-limited'), [])
    assert.deepEqual(member.inbox.filter(isPa), [])
    // 권한자는 그대로 전용 버킷을 쓴다(일반 버킷 30개보다 많이 보내도 통한다)
    for (let op = 1; op <= 45; op++) host.send({ type: 'pa-mix-set', op, target: 'master', gain: op / 100 })
    assert.ok(await host.waitFor(m => m.type === 'pa-mix-state' && m.ackOp === 45))
    assert.deepEqual(host.inbox.filter(m => m.type === 'error'), [])
  })
})

describe('pa-mix: subscribe — only the one the server sees as the broadcaster', () => {
  it('rejects viewers, engine-off performers and non-broadcaster performers with no values', async () => {
    const url = await start()
    const host = await enter(url, 'tok:host')
    const viewer = await enter(url, 'tok:uv')
    const anon = await enter(url, null)
    const engineOff = await enter(url, 'tok:ue')
    engineOff.send({ type: 'start-performing', instrument: 'bass' })
    await settle(engineOff)
    const p = await performer(url, 'up')
    // 방장이 연주 중이면 방장이 방송 담당이다: 다른 연주자는 값을 받지 못한다
    await perform(host)
    host.send({ type: 'pa-mix-set', op: 1, target: { peerId: p.id }, gain: 0.5 })
    await settle(host)
    clear(host, viewer, anon, engineOff, p)

    const expected: [TestClient, string][] = [[viewer, 'not-performing'], [anon, 'not-performing'], [engineOff, 'engine-off'], [p, 'not-broadcaster']]
    for (const [c, reason] of expected) {
      c.send({ type: 'pa-mix-subscribe' })
      c.send({ type: 'pa-mix-subscribe', isHost: true, userId: 'host' })
      await settle(c)
      assert.deepEqual(errors(c).map(e => [e.code, e.reason]), [['pa-subscribe-rejected', reason], ['pa-subscribe-rejected', reason]])
      assert.deepEqual(c.inbox.filter(isPa), [], 'a rejected subscriber receives no value')
      for (const e of errors(c)) assert.deepEqual(Object.keys(e).sort(), ['code', 'message', 'reason', 'type'])
    }
    await settle(host)
    assert.deepEqual(host.inbox.filter(isPa), [])

    // 방장(권한자이자 방송 담당)의 구독은 통한다
    host.send({ type: 'pa-mix-subscribe' })
    await settle(host)
    assert.equal(last(host).broadcaster, host.id)
    assert.equal(last(host).canControl, true)
    assert.equal(channel(last(host), p.id).gain, 0.5)
  })

  it('with no performing host, accepts the smallest clientId only; the subscriber gets values but may not read or change them', async () => {
    const url = await start()
    const host = await enter(url, 'tok:host')
    const [a, b] = [await performer(url, 'ua'), await performer(url, 'ub')].sort((x, y) => (x.id < y.id ? -1 : 1))
    host.send({ type: 'pa-mix-set', op: 1, target: { peerId: a.id }, gain: 0.5 })
    host.send({ type: 'pa-mix-set', op: 2, target: 'master', gain: 0.75 })
    await settle(host)
    clear(host, a, b)

    b.send({ type: 'pa-mix-subscribe' })
    await settle(b)
    assert.deepEqual(errors(b).map(e => [e.code, e.reason]), [['pa-subscribe-rejected', 'not-broadcaster']])
    assert.deepEqual(b.inbox.filter(isPa), [])

    a.send({ type: 'pa-mix-subscribe' })
    await settleAll(a, [host, b])
    const sa = last(a)
    assertPlainState(sa)
    assert.deepEqual([sa.epoch, sa.rev, sa.ackOp], [last(host).epoch, 3, 0])
    assert.deepEqual(sa.master, { gain: 0.75 })
    assert.equal(channel(sa, a.id).gain, 0.5)
    assert.equal(last(host).broadcaster, a.id, 'the host learns who is applying the mix')
    assert.equal(last(host).rev, 3, 'subscribing does not bump rev')
    assert.deepEqual(a.inbox.filter(m => m.type === 'pa-mix-access'), [], 'the subscriber is not told about a capability it never had')

    // 구독자는 받기만 한다
    clear(a)
    a.send({ type: 'pa-mix-get' })
    a.send({ type: 'pa-mix-set', op: 1, target: { peerId: a.id }, gain: 4 })
    a.send({ type: 'pa-mix-reset', op: 2 })
    await settle(a)
    assert.deepEqual(errors(a).map(e => e.code), ['pa-not-allowed', 'pa-not-allowed', 'pa-not-allowed'])
    assert.deepEqual(a.inbox.filter(isPa), [])

    // 값이 바뀌면 구독자도 받는다(ackOp는 자기 연결 기준 0). 다시 구독하면 현재 상태를 다시 받는다
    host.send({ type: 'pa-mix-set', op: 3, target: { peerId: b.id }, muted: true })
    await settleAll(host, [a, b])
    assert.deepEqual([last(a).rev, last(a).ackOp, channel(last(a), b.id).muted], [4, 0, true])
    assertPlainState(last(a))
    assert.equal(last(host).ackOp, 3)
    clear(a, host)
    a.send({ type: 'pa-mix-subscribe' })
    await settleAll(a, [host])
    assert.equal(states(a).length, 1)
    assert.equal(last(a).rev, 4)
    assert.deepEqual(host.inbox.filter(isPa), [], 'a repeated subscribe changes nothing for the host')
    assert.deepEqual(b.inbox.filter(isPa), [], 'the other performer never receives anything')

    // 구독 해제 뒤에는 아무것도 받지 않는다. 구독이 없어도 해제는 오류가 아니다
    clear(a, b, host)
    a.send({ type: 'pa-mix-unsubscribe' })
    a.send({ type: 'pa-mix-unsubscribe' })
    b.send({ type: 'pa-mix-unsubscribe' })
    await settleAll(a, [host, b])
    assert.equal(last(host).broadcaster, null)
    assert.deepEqual([...a.inbox, ...b.inbox], [])
    host.send({ type: 'pa-mix-set', op: 4, target: 'master', gain: 1 })
    await settleAll(host, [a])
    assert.deepEqual(a.inbox.filter(isPa), [])
  })

  it('same rev: performer list changes reach the host and the subscriber, and a returning performer gets the stored values back', async () => {
    const url = await start()
    const host = await enter(url, 'tok:host')
    const sorted = [await performer(url, 'ua'), await performer(url, 'ub'), await performer(url, 'uc')].sort((x, y) => (x.id < y.id ? -1 : 1))
    const [a, , c] = sorted
    a.send({ type: 'pa-mix-subscribe' })
    host.send({ type: 'pa-mix-set', op: 1, target: { peerId: c.id }, gain: 0.5, muted: true })
    await settleAll(host, [a])
    const rev = last(host).rev
    clear(host, a)

    c.send({ type: 'stop-performing' })
    await settleAll(c, [host, a])
    for (const r of [host, a]) {
      assert.equal(last(r).rev, rev, 'only channels changed')
      assert.equal(channel(last(r), c.id), undefined)
    }
    await perform(c)
    await settleAll(c, [host, a])
    for (const r of [host, a]) {
      assert.equal(last(r).rev, rev)
      assert.deepEqual(channel(last(r), c.id), { peerId: c.id, gain: 0.5, pan: 0, muted: true }, 'the saved mute and gain come back with the performer')
    }
    assertPlainState(last(a))
  })

  for (const how of ['leave', 'stop-performing', 'demote', 'grace-expiry', 'duplicate', 'move'] as const) {
    it(`handover (${how}): the old subscription ends, and the next broadcaster gets the same epoch, rev and values`, async () => {
      const url = await start({ limits: { resumeGraceMs: 60 } })
      const host = await enter(url, 'tok:host')
      const first = await performer(url, 'ua')
      const second = await performer(url, 'ub')
      const [a, b] = [first, second].sort((x, y) => (x.id < y.id ? -1 : 1))
      a.send({ type: 'pa-mix-subscribe' })
      await settle(a)
      host.send({ type: 'pa-mix-set', op: 1, target: { peerId: b.id }, gain: 0.5, pan: 0.25 })
      host.send({ type: 'pa-mix-set', op: 2, target: 'master', gain: 1.5 })
      await settleAll(host, [a, b])
      assert.equal(last(host).broadcaster, a.id)
      const { epoch, rev } = last(host)
      assert.deepEqual([last(a).epoch, last(a).rev], [epoch, rev])
      clear(host, a, b)

      if (how === 'leave') a.send({ type: 'leave' })
      else if (how === 'stop-performing') a.send({ type: 'stop-performing' })
      else if (how === 'demote') host.send({ type: 'demote-performer', targetId: a.id })
      else if (how === 'grace-expiry') a.ws.terminate()
      else if (how === 'duplicate') await enter(url, a === first ? 'tok:ua' : 'tok:ub')
      else await authJoin(a, null, 'other') // 이미 인증된 연결: join만 다시 보낸다(방 이동)
      assert.ok(await host.waitFor(m => m.type === 'pa-mix-state' && m.broadcaster === null), 'the host sees the broadcaster go away')
      await settleAll(null, [host, b])
      assert.equal(channel(last(host), a.id), undefined)
      assert.equal(last(host).rev, rev)

      // 옛 구독자는 더 받지 않는다
      const aCount = states(a).length
      host.send({ type: 'pa-mix-get' })
      b.send({ type: 'pa-mix-subscribe' })
      await settleAll(b, [host])
      const sb = last(b)
      assertPlainState(sb)
      assert.deepEqual([sb.epoch, sb.rev], [epoch, rev], 'same epoch and rev for the next broadcaster')
      assert.deepEqual(sb.master, { gain: 1.5 })
      assert.deepEqual(channel(sb, b.id), { peerId: b.id, gain: 0.5, pan: 0.25, muted: false })
      assert.equal(last(host).broadcaster, b.id)
      host.send({ type: 'pa-mix-set', op: 3, target: 'master', gain: 1 })
      await settleAll(host, [b])
      assert.equal(last(b).rev, rev + 1)
      if (a.ws.readyState === a.ws.OPEN) {
        await settle(a)
        assert.equal(states(a).length, aCount, 'the former subscriber receives nothing more')
      }
    })
  }

  it('a host who starts performing takes over: the non-host subscriber is dropped and its next subscribe is rejected', async () => {
    const url = await start()
    const host = await enter(url, 'tok:host')
    const a = await performer(url, 'ua')
    a.send({ type: 'pa-mix-subscribe' })
    host.send({ type: 'pa-mix-set', op: 1, target: { peerId: a.id }, gain: 0.5 })
    await settleAll(host, [a])
    assert.equal(last(host).broadcaster, a.id)
    const { epoch, rev } = last(host)
    clear(host, a)

    // 방장이 연주를 시작한다: 이제 방송 담당은 방장이다(앱 규칙과 같다) — 서버가 a의 구독을 푼다
    await perform(host)
    await settleAll(host, [a])
    assert.equal(last(host).broadcaster, null)
    assert.deepEqual(last(host).channels.map((c: any) => c.peerId).sort(), [a.id, host.id].sort())
    assert.deepEqual(a.inbox.filter(isPa), [], 'the dropped subscriber is not sent the new state')
    host.send({ type: 'pa-mix-set', op: 2, target: 'master', gain: 2 })
    a.send({ type: 'pa-mix-subscribe' })
    await settleAll(host, [a])
    assert.deepEqual(a.inbox.filter(isPa), [], 'and receives no later value')
    assert.deepEqual(errors(a).map(e => [e.code, e.reason]), [['pa-subscribe-rejected', 'not-broadcaster']])

    host.send({ type: 'pa-mix-subscribe' })
    await settle(host)
    assert.equal(last(host).broadcaster, host.id)
    assert.deepEqual([last(host).epoch, last(host).rev], [epoch, rev + 1])
    assert.equal(channel(last(host), a.id).gain, 0.5)
  })

  it('native-leave ends the subscription (the app subscribes again after its next descriptor)', async () => {
    const url = await start()
    const host = await enter(url, 'tok:host')
    const a = await performer(url, 'ua')
    a.send({ type: 'pa-mix-subscribe' })
    await settleAll(a, [host])
    assert.equal(last(host).broadcaster, a.id)
    clear(host, a)
    a.send({ type: 'native-leave' })
    await settleAll(a, [host])
    assert.equal(last(host).broadcaster, null)
    host.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 2 })
    a.send({ type: 'pa-mix-subscribe' })
    await settleAll(host, [a])
    assert.deepEqual(a.inbox.filter(isPa), [])
    assert.deepEqual(errors(a).map(e => e.reason), ['engine-off'])
    // 엔진을 다시 켜고(descriptor) 구독하면 그 사이 바뀐 값을 받는다
    a.send({ type: 'native-descriptor', descriptor: desc(++seedCounter) })
    a.send({ type: 'pa-mix-subscribe' })
    await settle(a)
    assert.deepEqual(last(a).master, { gain: 2 })
  })

  it('session resume: the subscription survives the grace period and a re-subscribe catches up; ackOp continues', async () => {
    const url = await start({ limits: { resumeGraceMs: 5000 } })
    const host = await enter(url, 'tok:host')
    const a = await performer(url, 'ua')
    a.send({ type: 'pa-mix-subscribe' })
    host.send({ type: 'pa-mix-set', op: 1, target: { peerId: a.id }, gain: 0.5 })
    await settleAll(host, [a])
    a.ws.terminate()
    await sleep(50)
    // 유예 중: 구독은 유지되고(값은 죽은 소켓으로 간다) 방장에게는 그대로 방송 담당이다
    host.send({ type: 'pa-mix-set', op: 2, target: { peerId: a.id }, gain: 0.25 })
    await settle(host)
    assert.equal(last(host).broadcaster, a.id)

    const a2 = await h.client(url)
    a2.send({ type: 'auth', accessToken: 'tok:ua', resumeClientId: a.id })
    assert.ok(await a2.waitFor(m => m.type === 'room-state'))
    await settle(a2)
    assert.deepEqual(a2.inbox.filter(isPa), [], 'nothing is pushed to a non-capable subscriber on resume - the app subscribes again')
    a2.send({ type: 'pa-mix-subscribe' })
    await settle(a2)
    assert.equal(channel(last(a2), a.id).gain, 0.25)
    assert.deepEqual([last(a2).epoch, last(a2).rev], [last(host).epoch, last(host).rev])

    // 권한자의 재개: pa-mix-access + 상태를 다시 받고, ackOp는 이어진다(연결 상태가 옮겨 간다)
    host.ws.terminate()
    await sleep(50)
    const host2 = await h.client(url)
    host2.send({ type: 'auth', accessToken: 'tok:host', resumeClientId: host.id })
    assert.ok(await host2.waitFor(m => m.type === 'pa-mix-state'))
    await settle(host2)
    assert.deepEqual(host2.inbox.filter(m => m.type === 'pa-mix-access'), [{ type: 'pa-mix-access', canControl: true }])
    assert.equal(last(host2).ackOp, 2)
    assert.equal(last(host2).broadcaster, a.id)
  })
})

describe('pa-mix: capability cache (pa-mix-access)', () => {
  it('a former host is refused at once; the heartbeat tells both sides, and the one who lost it receives nothing more', async () => {
    const meta = rooms()
    const url = await start({ deps: { fetchRoomMeta: async (id) => (meta[id] ? { ...meta[id] } : null) }, limits: { heartbeatMs: 40, metronomeHostCheckMs: 0 } })
    const oldHost = await enter(url, 'tok:host')
    const next = await enter(url, 'tok:ua')
    const a = await performer(url, 'ub')
    oldHost.send({ type: 'pa-mix-set', op: 1, target: { peerId: a.id }, gain: 0.5 })
    await settleAll(oldHost, [next])
    assert.deepEqual(next.inbox.filter(isPa), [])
    clear(oldHost, next)

    meta.jam = { hostId: 'ua', freeJoin: true } // 방장이 바뀌었다(DB)
    // 얻은 사람: pa-mix-access + 현재 상태(스스로 물을 탭이 없다). 잃은 사람: pa-mix-access false
    assert.ok(await next.waitFor(m => m.type === 'pa-mix-state'))
    assert.ok(await oldHost.waitFor(m => m.type === 'pa-mix-access'))
    assert.deepEqual(next.inbox.filter(m => m.type === 'pa-mix-access'), [{ type: 'pa-mix-access', canControl: true }])
    assert.deepEqual([last(next).canControl, channel(last(next), a.id).gain], [true, 0.5])
    assert.deepEqual(oldHost.inbox.filter(m => m.type === 'pa-mix-access'), [{ type: 'pa-mix-access', canControl: false }])

    clear(oldHost, next)
    oldHost.send({ type: 'pa-mix-set', op: 2, target: 'master', gain: 3 })
    oldHost.send({ type: 'pa-mix-get' })
    await settle(oldHost)
    assert.deepEqual(errors(oldHost).map(e => e.code), ['pa-not-allowed', 'pa-not-allowed'])
    next.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 2 })
    await settleAll(next, [oldHost])
    assert.deepEqual(last(next).master, { gain: 2 })
    assert.deepEqual(oldHost.inbox.filter(isPa), [], 'the former host no longer receives the mix')
  })

  it('the very next operation of a former host is refused even before any heartbeat', async () => {
    const meta = rooms()
    const url = await start({ deps: { fetchRoomMeta: async (id) => (meta[id] ? { ...meta[id] } : null) }, limits: { metronomeHostCheckMs: 0 } })
    const oldHost = await enter(url, 'tok:host')
    clear(oldHost)
    meta.jam = { hostId: 'ua', freeJoin: true }
    oldHost.send({ type: 'pa-mix-reset', op: 1 })
    await settle(oldHost)
    assert.deepEqual(oldHost.inbox.map(m => m.type === 'error' ? m.code : m.type), ['pa-mix-access', 'pa-not-allowed'])
    assert.equal(oldHost.inbox[0].canControl, false)
  })

  it('stale rule: when the DB lookup fails, the last value read decides — the host stays allowed, others stay refused', async () => {
    const meta = rooms()
    let down = false
    const url = await start({
      deps: { fetchRoomMeta: async (id) => { if (down && id !== '__probe__') throw new Error('db down'); return meta[id] ? { ...meta[id] } : null } },
      limits: { metronomeHostCheckMs: 0 },
    })
    const host = await enter(url, 'tok:host')
    const member = await enter(url, 'tok:ua')
    down = true
    clear(host, member)
    host.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 0.5 })
    member.send({ type: 'pa-mix-get' })
    await settleAll(host, [member])
    assert.deepEqual(last(host).master, { gain: 0.5 })
    assert.deepEqual(errors(member).map(e => e.code), ['pa-not-allowed'])
    assert.deepEqual(member.inbox.filter(isPa), [])
  })
})

describe('pa-mix: persistence', () => {
  it('survives the room emptying (new epoch, same values) and is keyed by userId', async () => {
    const store = fakeStore()
    const url = await start({ deps: store.deps })
    const host = await enter(url, 'tok:host')
    const a = await performer(url, 'ua')
    host.send({ type: 'pa-mix-set', op: 1, target: { peerId: a.id }, gain: 0.5, muted: true })
    host.send({ type: 'pa-mix-set', op: 2, target: 'master', gain: 2 })
    await settle(host)
    const first = last(host)
    assert.ok(await waitFor(() => store.rows.has('jam')), 'written after the debounce')
    assert.deepEqual(store.rows.get('jam'), { v: 1, master: { gain: 2 }, channels: { ua: { gain: 0.5, pan: 0, muted: true } } })
    assert.equal(store.updatedBy.get('jam'), 'host')

    a.send({ type: 'leave' })
    host.send({ type: 'leave' })
    await settleAll(null, [a, host])
    await sleep(30)
    const readsBefore = store.reads
    const host2 = await enter(url, 'tok:host')
    const a2 = await performer(url, 'ua') // 같은 계정이 새 연결(새 clientId)로 돌아온다
    await settle(host2)
    assert.equal(store.reads, readsBefore + 1, 'read once when the state is brought up again')
    const again = last(host2)
    assert.notEqual(again.epoch, first.epoch, 'a new epoch after the room emptied')
    assert.equal(again.rev, 1, 'rev starts over — the epoch tells the app to take it anyway')
    assert.deepEqual(again.master, { gain: 2 })
    assert.deepEqual(channel(again, a2.id), { peerId: a2.id, gain: 0.5, pan: 0, muted: true })
  })

  it('survives a server restart: a new server reads the same values; subscribing before the descriptor is rejected, after it works', async () => {
    const store = fakeStore({ jam: { v: 1, master: { gain: 0.5 }, channels: { host: { gain: 2, pan: 1, muted: false } } } })
    const urlA = await start({ deps: store.deps })
    const hostA = await enter(urlA, 'tok:host')
    await perform(hostA)
    hostA.send({ type: 'pa-mix-subscribe' })
    for (let op = 1; op <= 39; op++) hostA.send({ type: 'pa-mix-set', op, target: 'master', gain: op / 10 })
    await settle(hostA)
    assert.equal(last(hostA).rev, 40)
    assert.ok(await waitFor(() => store.rows.get('jam')?.master.gain === 3.9))

    // "재시작": 같은 저장소를 보는 새 서버. 새 clientId, 새 epoch, rev 1 — 옛 rev 40을 든 앱은 epoch가 달라 적용한다
    const urlB = await start({ deps: store.deps })
    const hostB = await enter(urlB, 'tok:host')
    assert.notEqual(hostB.id, hostA.id)
    const s = last(hostB)
    assert.notEqual(s.epoch, last(hostA).epoch)
    assert.deepEqual([s.rev, s.ackOp], [1, 0])
    assert.deepEqual(s.master, { gain: 3.9 })

    // 새 연결은 서버에서 아직 연주자가 아니고 엔진도 없다: 먼저 보낸 구독은 거부(값 없음) — 탭을 닫는 pa-not-allowed가 아니다
    clear(hostB)
    hostB.send({ type: 'pa-mix-subscribe' })
    await settle(hostB)
    assert.deepEqual(errors(hostB).map(e => [e.code, e.reason]), [['pa-subscribe-rejected', 'not-performing']])
    hostB.send({ type: 'start-performing', instrument: 'guitar' })
    hostB.send({ type: 'pa-mix-subscribe' })
    await settle(hostB)
    assert.deepEqual(errors(hostB).map(e => e.reason), ['not-performing', 'engine-off'])
    assert.ok(!errors(hostB).some(e => e.code === 'pa-not-allowed'))
    assert.ok(states(hostB).every(x => x.broadcaster === null))
    hostB.send({ type: 'native-descriptor', descriptor: desc(++seedCounter) })
    hostB.send({ type: 'pa-mix-subscribe' })
    await settle(hostB)
    assert.equal(last(hostB).broadcaster, hostB.id)
    assert.deepEqual(channel(last(hostB), hostB.id), { peerId: hostB.id, gain: 2, pan: 1, muted: false })
  })

  it('a host who comes back before the room-empty write finishes keeps the last operation (same epoch, no stale read)', async () => {
    const store = fakeStore({ jam: { v: 1, master: { gain: 0.5 }, channels: {} } })
    const url = await start({ deps: store.deps, limits: { paSaveDebounceMs: 60_000 } })
    const host = await enter(url, 'tok:host')
    host.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 3 })
    await settle(host)
    const { epoch, rev } = last(host)
    let release!: () => void
    store.gate = new Promise<void>(r => { release = r })
    host.send({ type: 'leave' }) // 방이 빈다 → 바로 쓰기 시작(붙잡혀 있다)
    await settle(host)
    assert.ok(await waitFor(() => store.writes === 1))
    assert.deepEqual(store.rows.get('jam')?.master, { gain: 0.5 }, 'the write has not landed yet')
    const reads = store.reads

    clear(host)
    await authJoin(host, null, 'jam')
    await settle(host)
    assert.deepEqual([last(host).epoch, last(host).rev], [epoch, rev])
    assert.deepEqual(last(host).master, { gain: 3 }, 'memory wins over the old DB row')
    assert.equal(store.reads, reads, 'no read while the entry is still in memory')

    release()
    store.gate = null
    assert.ok(await waitFor(() => store.rows.get('jam')?.master.gain === 3))
    // 쓰기가 끝난 뒤에도 방에 사람이 있으므로 항목은 남는다
    host.send({ type: 'pa-mix-get' })
    await settle(host)
    assert.equal(last(host).epoch, epoch)
  })

  it('writes changed rooms once on shutdown, within the time limit', async () => {
    const store = fakeStore()
    const { url, wss } = await h.startWsServer({ rooms: rooms(), deps: store.deps, limits: { ...LIMITS, paSaveDebounceMs: 60_000 } })
    assert.deepEqual(await wsFlushPaMix(wss, 2000), { rooms: 0, failed: 0, timedOut: false })
    const host = await enter(url, 'tok:host')
    const other = await enter(url, 'tok:host2', 'other')
    host.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 3 })
    await settleAll(host, [other])
    assert.equal(store.writes, 0, 'still inside the debounce')
    assert.deepEqual(await wsFlushPaMix(wss, 2000), { rooms: 1, failed: 0, timedOut: false }) // 바뀐 방만
    assert.deepEqual(store.rows.get('jam')?.master, { gain: 3 })
    assert.equal(store.rows.has('other'), false)
    assert.deepEqual(await wsFlushPaMix(wss, 2000), { rooms: 0, failed: 0, timedOut: false })

    // 쓰기가 상한을 넘으면 기다리지 않는다
    host.send({ type: 'pa-mix-set', op: 2, target: 'master', gain: 1 })
    await settle(host)
    let release!: () => void
    store.gate = new Promise<void>(r => { release = r })
    const t0 = Date.now()
    assert.deepEqual(await wsFlushPaMix(wss, 40), { rooms: 1, failed: 0, timedOut: true })
    assert.ok(Date.now() - t0 < 1000)
    release()
  })

  it('shutdown waits for a write that is already in flight, and writes again if that one failed (review M1)', async () => {
    const store = fakeStore()
    const { url, wss } = await h.startWsServer({ rooms: rooms(), deps: store.deps, limits: { ...LIMITS, paSaveDebounceMs: 10, paSaveRetryMs: 60_000 } })
    const host = await enter(url, 'tok:host')
    let release!: () => void
    store.gate = new Promise<void>(r => { release = r })
    host.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 3 })
    await settle(host)
    assert.ok(await waitFor(() => store.writes === 1), 'the debounced write is at the DB')
    let result: unknown
    const flushing = wsFlushPaMix(wss, 2000).then(r => { result = r })
    await sleep(40)
    assert.equal(result, undefined, 'must not return while the write is in flight')
    assert.equal(store.rows.has('jam'), false)
    release()
    store.gate = null
    await flushing
    assert.deepEqual(result, { rooms: 1, failed: 0, timedOut: false })
    assert.deepEqual(store.rows.get('jam')?.master, { gain: 3 })
    assert.equal(store.writes, 1, 'nothing left to write after it landed')

    // 진행 중이던 쓰기가 실패하면 종료 쓰기가 한 번 더 쓴다
    store.gate = new Promise<void>(r => { release = r })
    store.failWrites = 1
    host.send({ type: 'pa-mix-set', op: 2, target: 'master', gain: 1.5 })
    await settle(host)
    assert.ok(await waitFor(() => store.writes === 2))
    const second = wsFlushPaMix(wss, 2000)
    release()
    store.gate = null
    assert.deepEqual(await second, { rooms: 1, failed: 0, timedOut: false })
    assert.equal(store.writes, 3)
    assert.deepEqual(store.rows.get('jam')?.master, { gain: 1.5 })
  })

  it('shutdown reports a failed write as failed, not as saved (review L1)', async () => {
    const store = fakeStore()
    const { url, wss } = await h.startWsServer({ rooms: rooms(), deps: store.deps, limits: { ...LIMITS, paSaveDebounceMs: 60_000 } })
    const host = await enter(url, 'tok:host')
    const other = await enter(url, 'tok:host2', 'other')
    host.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 3 })
    other.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 2 })
    await settleAll(host, [other])
    store.failWrites = 1
    assert.deepEqual(await wsFlushPaMix(wss, 2000), { rooms: 2, failed: 1, timedOut: false })
    assert.equal(store.rows.size, 1)
    // 실패한 방은 dirty로 남아 다음 쓰기에서 나간다
    assert.deepEqual(await wsFlushPaMix(wss, 2000), { rooms: 1, failed: 0, timedOut: false })
    assert.equal(store.rows.size, 2)
  })

  it('a failed room-empty write keeps the mix in memory and retries until it is saved (review M2)', async () => {
    const store = fakeStore()
    const url = await start({ deps: store.deps, limits: { paSaveDebounceMs: 60_000, paSaveRetryMs: 40 } })
    const host = await enter(url, 'tok:host')
    host.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 3 })
    await settle(host)
    const { epoch } = last(host)
    store.failWrites = 1
    store.holdRetry = true
    host.send({ type: 'leave' })
    await settle(host)
    assert.ok(await waitFor(() => store.writes >= 1))
    assert.equal(store.rows.has('jam'), false, 'the first write failed')
    // 다시 쓰기는 첫 쓰기가 실패하는 순간 걸린 문(holdRetry)에서 기다린다: 재입장이 그보다 먼저인 것을 벽시계(예전 40 ms 창)에
    // 맡기지 않는다(PR #357 리뷰)
    // 다시 쓰기 전에 돌아오면 메모리 값 그대로(같은 epoch)이고, 더 조작하지 않아도 다시 쓰기가 나간다
    clear(host)
    await authJoin(host, null, 'jam')
    await settle(host)
    assert.deepEqual([last(host).epoch, last(host).master], [epoch, { gain: 3 }])
    store.release()
    assert.ok(await waitFor(() => store.rows.get('jam')?.master.gain === 3), 'retried without another operation')

    // 빈 채로 남아도 다시 쓴 뒤에야 항목을 지운다: 다음 입장은 DB에서 같은 값을 읽는다(새 epoch)
    host.send({ type: 'pa-mix-set', op: 2, target: 'master', gain: 0.25 })
    await settle(host)
    store.failWrites = 2
    host.send({ type: 'leave' })
    await settle(host)
    assert.ok(await waitFor(() => store.rows.get('jam')?.master.gain === 0.25), 'saved by a retry while the room stayed empty')
    await sleep(30)
    clear(host)
    await authJoin(host, null, 'jam')
    await settle(host)
    assert.notEqual(last(host).epoch, epoch)
    assert.deepEqual(last(host).master, { gain: 0.25 })
  })

  it('an empty room whose write keeps failing is dropped after a bounded number of attempts (review M2)', async () => {
    const store = fakeStore()
    const warned: string[] = []
    const realWarn = console.warn
    console.warn = (...args: unknown[]) => { warned.push(args.map(String).join(' ')) }
    try {
      const url = await start({ deps: store.deps, limits: { paSaveDebounceMs: 60_000, paSaveRetryMs: 10 } })
      const host = await enter(url, 'tok:host')
      host.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 3 })
      await settle(host)
      const { epoch } = last(host)
      store.failWrites = Infinity
      host.send({ type: 'leave' })
      await settle(host)
      assert.ok(await waitFor(() => warned.some(l => l.includes('giving up'))))
      assert.equal(store.writes, 5)
      await sleep(60)
      assert.equal(store.writes, 5, 'no more attempts after giving up')
      store.failWrites = 0
      clear(host)
      await authJoin(host, null, 'jam')
      await settle(host)
      assert.notEqual(last(host).epoch, epoch, 'the entry was dropped')
      assert.deepEqual(last(host).master, { gain: 1 })
    } finally {
      console.warn = realWarn
    }
  })

  it('a debounced write that is in flight when the room empties and then fails still honours the attempt cap and drops the entry (re-review N1)', async () => {
    const store = fakeStore()
    const warned: string[] = []
    const realWarn = console.warn
    console.warn = (...args: unknown[]) => { warned.push(args.map(String).join(' ')) }
    try {
      const url = await start({ deps: store.deps, limits: { paSaveDebounceMs: 10, paSaveRetryMs: 20 } })
      const host = await enter(url, 'tok:host')
      let release!: () => void
      store.gate = new Promise<void>(r => { release = r })
      host.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 3 })
      await settle(host)
      const { epoch } = last(host)
      assert.ok(await waitFor(() => store.writes === 1), 'the debounced write is at the DB')
      store.failWrites = Infinity
      host.send({ type: 'leave' }) // 쓰기가 DB에 가 있는 동안 방이 빈다
      await settle(host)
      release()
      store.gate = null
      assert.ok(await waitFor(() => warned.some(l => l.includes('giving up'))), 'gives up instead of retrying forever')
      const writes = store.writes
      assert.ok(writes <= 5, `at most 5 attempts in total (${writes})`)
      await sleep(150)
      assert.equal(store.writes, writes, 'no write after giving up')
      store.failWrites = 0
      clear(host)
      await authJoin(host, null, 'jam')
      await settle(host)
      assert.notEqual(last(host).epoch, epoch, 'the empty-room entry was dropped')
    } finally {
      console.warn = realWarn
    }
  })

  it('…and when the DB comes back, the retry saves the mix and the empty-room entry is dropped (re-review N1)', async () => {
    const store = fakeStore()
    const url = await start({ deps: store.deps, limits: { paSaveDebounceMs: 10, paSaveRetryMs: 20 } })
    const host = await enter(url, 'tok:host')
    let release!: () => void
    store.gate = new Promise<void>(r => { release = r })
    host.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 3 })
    await settle(host)
    const { epoch } = last(host)
    assert.ok(await waitFor(() => store.writes === 1))
    store.failWrites = 3 // 진행 중이던 쓰기, 방 비움 쓰기, 첫 다시 쓰기가 실패한다
    host.send({ type: 'leave' })
    await settle(host)
    release()
    store.gate = null
    assert.ok(await waitFor(() => store.rows.get('jam')?.master.gain === 3), 'saved by a later retry')
    const writes = store.writes
    await sleep(100)
    assert.equal(store.writes, writes, 'nothing more is written for the empty room')
    clear(host)
    await authJoin(host, null, 'jam')
    await settle(host)
    assert.notEqual(last(host).epoch, epoch, 'the entry was dropped once saved (the mix is read from the DB again)')
    assert.deepEqual(last(host).master, { gain: 3 })
  })

  it('after a failed write, later operations wait for the retry interval instead of writing each time (re-review N2)', async () => {
    const store = fakeStore()
    const { url, wss } = await h.startWsServer({ rooms: rooms(), deps: store.deps, limits: { ...LIMITS, paSaveDebounceMs: 100, paSaveMaxWaitMs: 200, paSaveRetryMs: 60_000 } })
    const host = await enter(url, 'tok:host')
    store.failWrites = Infinity
    const t0 = Date.now()
    let op = 0
    while (Date.now() - t0 < 1000) {
      host.send({ type: 'pa-mix-set', op: ++op, target: 'master', gain: (op % 40) / 10 + 0.01 })
      await sleep(25) // 디바운스보다 촘촘하다: 최대 대기(200 ms)에서 한 번 쓰고 실패한다
    }
    await settle(host)
    assert.ok(op >= 15)
    assert.equal(store.writes, 1, 'one failed attempt, then nothing until the retry interval')
    // 손을 떼도 다시 쓰기 간격 전에는 쓰지 않는다
    await sleep(250)
    assert.equal(store.writes, 1)
    // 종료 쓰기는 간격을 기다리지 않는다
    store.failWrites = 0
    assert.deepEqual(await wsFlushPaMix(wss, 2000), { rooms: 1, failed: 0, timedOut: false })
    assert.equal(store.rows.get('jam')?.master.gain, last(host).master.gain)
  })

  it('operations that never pause are still written within the maximum wait (review L2)', async () => {
    const store = fakeStore()
    const url = await start({ deps: store.deps, limits: { paSaveDebounceMs: 150, paSaveMaxWaitMs: 300 } })
    const host = await enter(url, 'tok:host')
    const t0 = Date.now()
    let op = 0
    while (Date.now() - t0 < 700 && store.writes === 0) {
      host.send({ type: 'pa-mix-set', op: ++op, target: 'master', gain: (op % 40) / 10 + 0.01 })
      await sleep(30) // 디바운스(150 ms)보다 촘촘하다: 디바운스만으로는 한 번도 쓰지 않는다
    }
    assert.ok(store.writes >= 1, 'written while the operations were still coming')
    assert.ok(op >= 5)
  })

  it('a write answered with "table missing" stays unsaved and goes out once the table is back (review L5)', async () => {
    const store = fakeStore()
    const { url, wss } = await h.startWsServer({ rooms: rooms(), deps: store.deps, limits: { ...LIMITS, paSaveDebounceMs: 10, paTableRecheckMs: 30 } })
    const realWarn = console.warn
    console.warn = () => {}
    try {
      const host = await enter(url, 'tok:host') // 읽기는 성공(테이블 있음)
      store.noTable = true // 실행 중에 테이블이 사라졌다
      host.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 3 })
      await settle(host)
      assert.ok(await waitFor(() => store.writes === 1))
      await sleep(20)
      store.noTable = false
      await sleep(40) // 다시 확인하는 간격
      await enter(url, 'tok:host2', 'other') // 새 방을 올리며 테이블이 돌아온 것을 안다
      assert.deepEqual(await wsFlushPaMix(wss, 2000), { rooms: 1, failed: 0, timedOut: false })
      assert.deepEqual(store.rows.get('jam')?.master, { gain: 3 })
    } finally {
      console.warn = realWarn
    }
  })

  it('a missing table (before migration 017) only turns saving off, with one log line; saving comes back once the table exists', async () => {
    const store = fakeStore()
    store.noTable = true
    const warned: string[] = []
    const realWarn = console.warn
    console.warn = (...args: unknown[]) => { warned.push(args.map(String).join(' ')) }
    try {
      // 재확인 간격은 주입한 시계로 잰다: 두 번째 방이 올라오는 데 걸린 벽시계 시간과 상관없이 간격 안이다(예전 80 ms 창은
      // 전체 실행의 부하에서 넘쳐 읽기가 2번이 됐다 — PR #357 리뷰)
      const clock = { t: 0 }
      const url = await start({ deps: store.deps, limits: { paTableRecheckMs: 1000 }, paMixClock: () => clock.t })
      const host = await enter(url, 'tok:host')
      const host2 = await enter(url, 'tok:host2', 'other')
      for (let op = 1; op <= 5; op++) {
        host.send({ type: 'pa-mix-set', op, target: 'master', gain: op / 10 })
        host2.send({ type: 'pa-mix-set', op, target: 'master', gain: op / 10 })
      }
      await settleAll(host, [host2])
      assert.deepEqual(last(host).master, { gain: 0.5 }, 'works in memory')
      clock.t = 999
      await sleep(60)
      assert.equal(store.writes, 0, 'never writes while the table is missing')
      assert.equal(store.reads, 1, 'the second room does not ask again within the recheck interval')
      assert.equal(warned.filter(l => l.includes('room_pa_mix')).length, 1, 'one log line, not one per operation')

      // 테이블이 생겼다: 다시 확인하는 간격 뒤 새로 올리는 방부터 저장한다. 읽지 못한 채 올린 방은 쓰지 않는다(저장 값을 덮지 않게)
      store.noTable = false
      clock.t = 1000 // 다시 확인하는 간격이 지났다
      host2.send({ type: 'leave' })
      await settle(host2)
      await sleep(20)
      await authJoin(host2, null, 'other')
      host2.send({ type: 'pa-mix-set', op: 9, target: 'master', gain: 2 })
      host.send({ type: 'pa-mix-set', op: 9, target: 'master', gain: 2 })
      await settleAll(host, [host2])
      assert.ok(await waitFor(() => store.rows.has('other')))
      assert.deepEqual(store.rows.get('other')?.master, { gain: 2 })
      await sleep(40)
      assert.equal(store.rows.has('jam'), false)
    } finally {
      console.warn = realWarn
    }
  })

  it('a failed write is retried, and never blocks the session', async () => {
    const store = fakeStore()
    store.failWrites = 2
    const url = await start({ deps: store.deps, limits: { paSaveRetryMs: 30 } })
    const host = await enter(url, 'tok:host')
    host.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 3 })
    await settle(host)
    assert.deepEqual(last(host).master, { gain: 3 })
    assert.ok(await waitFor(() => store.rows.get('jam')?.master.gain === 3), 'written after the retries')
    assert.equal(store.writes, 3)
  })

  it('a failed read keeps the stored mix: nothing is written until it can be read, then only the touched channels are laid over it', async () => {
    const stored: StoredPaMix = { v: 1, master: { gain: 0.5 }, channels: { ua: { gain: 0.25, pan: 0, muted: false }, ub: { gain: 1, pan: 0, muted: true }, gone: { gain: 3, pan: -1, muted: false } } }
    const store = fakeStore({ jam: structuredClone(stored) })
    store.failReads = Infinity
    const url = await start({ deps: store.deps, limits: { paLoadRetryMinMs: 30, paLoadRetryMaxMs: 30 } })
    const host = await enter(url, 'tok:host')
    const a = await performer(url, 'ua')
    const b = await performer(url, 'ub')
    await settle(host)
    // 읽기 실패: 기본값으로 돈다
    assert.deepEqual(last(host).channels, [{ peerId: a.id, ...DEFAULT }, { peerId: b.id, ...DEFAULT }])
    const epoch = last(host).epoch
    host.send({ type: 'pa-mix-set', op: 1, target: { peerId: a.id }, gain: 2 })
    await settle(host)
    const revBefore = last(host).rev
    await sleep(80) // 디바운스가 지나고 다시 읽기가 몇 번 실패해도
    assert.ok(store.reads >= 2, 'the read is retried')
    assert.equal(store.writes, 0, 'not written while unread')
    assert.deepEqual(store.rows.get('jam'), stored, 'the stored mix is untouched')

    store.failReads = 0
    // 다시 읽기에 성공: 저장 값 위에 만진 채널만 덮여 수신자에게 가고, 그 뒤 쓴다
    assert.ok(await host.waitFor(m => m.type === 'pa-mix-state' && m.rev > revBefore, 3000))
    const merged = last(host)
    assert.equal(merged.epoch, epoch)
    assert.deepEqual(merged.master, { gain: 0.5 })
    assert.deepEqual(channel(merged, a.id), { peerId: a.id, gain: 2, pan: 0, muted: false })
    assert.deepEqual(channel(merged, b.id), { peerId: b.id, gain: 1, pan: 0, muted: true })
    assert.ok(await waitFor(() => store.writes === 1))
    assert.deepEqual(store.rows.get('jam'), { v: 1, master: { gain: 0.5 }, channels: { ub: stored.channels.ub, gone: stored.channels.gone, ua: { gain: 2, pan: 0, muted: false } } })
  })

  it('a room that empties while its mix is unread is dropped without writing', async () => {
    const stored: StoredPaMix = { v: 1, master: { gain: 0.5 }, channels: {} }
    const store = fakeStore({ jam: structuredClone(stored) })
    store.failReads = 1000
    const url = await start({ deps: store.deps, limits: { paLoadRetryMinMs: 60_000 } })
    const host = await enter(url, 'tok:host')
    host.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 4 })
    host.send({ type: 'leave' })
    await settle(host)
    await sleep(60)
    assert.equal(store.writes, 0)
    assert.deepEqual(store.rows.get('jam'), stored)
  })

  it('a server that is not the primary reads but never writes', async () => {
    const calls: string[] = []
    const repo = {
      find: async () => { calls.push('find'); return { v: 1, master: { gain: 0.5 }, channels: {} } },
      upsert: async () => { calls.push('upsert') },
    }
    const readOnly = paMixDeps(repo, { write: false })
    assert.equal(readOnly.savePaMix, undefined)
    const url = await start({ deps: readOnly })
    const host = await enter(url, 'tok:host')
    assert.deepEqual(last(host).master, { gain: 0.5 })
    host.send({ type: 'pa-mix-set', op: 1, target: 'master', gain: 3 })
    host.send({ type: 'leave' })
    await settle(host)
    await sleep(60)
    assert.deepEqual(calls, ['find'])
  })
})

describe('pa-mix: store adapter and stored values', () => {
  it('paMixDeps turns "table missing" into a value and lets other errors through', async () => {
    const missing = { find: async () => { throw new StoreUnavailableError('no table', 'PGRST205') }, upsert: async () => { throw new StoreUnavailableError('no table', '42P01') } }
    const d = paMixDeps(missing)
    assert.deepEqual(await d.fetchPaMix!('r'), { status: 'no-table' })
    assert.equal(await d.savePaMix!('r', { v: 1, master: { gain: 1 }, channels: {} }, null), 'no-table')
    const broken = { find: async () => { throw new RepositoryError('timeout', '57014') }, upsert: async () => { throw new RepositoryError('timeout', '57014') } }
    const e = paMixDeps(broken)
    await assert.rejects(e.fetchPaMix!('r'), /timeout/)
    await assert.rejects(e.savePaMix!('r', { v: 1, master: { gain: 1 }, channels: {} }, null), /timeout/)
    const ok = paMixDeps({ find: async () => null, upsert: async () => {} })
    assert.deepEqual(await ok.fetchPaMix!('r'), { status: 'ok', mix: null })
    assert.equal(await ok.savePaMix!('r', { v: 1, master: { gain: 1 }, channels: {} }, 'u'), 'ok')
    assert.deepEqual(paMixDeps(null), {})
  })

  it('parseStoredPaMix does not trust the stored JSON', () => {
    assert.deepEqual(parseStoredPaMix(null), { master: 1, channels: new Map() })
    assert.deepEqual(parseStoredPaMix('x'), { master: 1, channels: new Map() })
    assert.deepEqual(parseStoredPaMix([]), { master: 1, channels: new Map() })
    const parsed = parseStoredPaMix({
      v: 1, master: { gain: 99 },
      channels: { a: { gain: 0.5, pan: 5, muted: 'yes' }, b: { gain: -1, pan: -1, muted: true }, c: null, d: { gain: 1, pan: 0, muted: false } },
    })
    assert.equal(parsed.master, 1)
    assert.deepEqual([...parsed.channels], [['a', { gain: 0.5, pan: 0, muted: false }], ['b', { gain: 1, pan: -1, muted: true }]])
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`u${i}`, { gain: 0.5, pan: 0, muted: false }]))
    assert.equal(parseStoredPaMix({ master: { gain: 2 }, channels: many }).channels.size, 32)
  })

  const fakeWs = (sent: any[]) => ({ readyState: 1, OPEN: 1, bufferedAmount: 0, send: (d: string) => sent.push(JSON.parse(d)) }) as unknown as WebSocket
  const bucket = () => new TokenBucket(100, 100)
  const makeClient = (ws: WebSocket, id: string, userId: string, isPerforming: boolean): Client => ({
    id,
    conn: { ws, ip: '127.0.0.1', chain: Promise.resolve(), pending: 0, pendingRelay: 0, pendingRelayBytes: 0, isAlive: true, msgBucket: bucket(), relayBucket: bucket(), chatBucket: bucket(), joinBucket: bucket(), authBucket: bucket(), leaveOwed: false, dropped: 0, lastRateLimitNotice: 0 },
    auth: { state: 'authenticated', userId, tokenExp: null },
    resume: {},
    member: { roomId: 'r', nickname: id, isHost: userId === 'host' },
    perform: { isPerforming },
    native: { active: isPerforming },
  })
  const tick = () => new Promise<void>(r => setImmediate(r))

  it('keeps at most 32 channels: the oldest values of people who are not in the room go first', async () => {
    const registry = createRegistry()
    const deps: WsDeps = { hasBackend: true, verifyToken: async () => null, fetchRoomMeta: async () => ({ hostId: 'host', freeJoin: true }), updateParticipants: async () => {} }
    const stored: StoredPaMix = { v: 1, master: { gain: 1 }, channels: Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`old${i}`, { gain: 0.5, pan: 0, muted: false }])) }
    const saved: StoredPaMix[] = []
    const paMix = createPaMix(registry, createRoomMeta(deps, false), {
      fetchPaMix: async () => ({ status: 'ok', mix: stored }),
      savePaMix: async (_r, mix) => { saved.push(structuredClone(mix)); return 'ok' },
    }, { ...DEFAULT_LIMITS, paSaveDebounceMs: 60_000 }, false)
    const sent: any[] = []
    const ws = fakeWs(sent)
    const host = makeClient(ws, 'h', 'host', false)
    // old0은 지금 방에 있는 사람이다: 가장 오래됐어도 버리지 않는다
    const present = makeClient(ws, 'p0', 'old0', true)
    const fresh = makeClient(ws, 'p1', 'new', true)
    for (const c of [host, present, fresh]) {
      registry.addClient(c)
      registry.addToRoom('r', c.id)
    }
    await paMix.set(ws, host, 'r', { type: 'pa-mix-set', op: 1, target: { peerId: 'p1' }, gain: 2 })
    assert.deepEqual(await paMix.flush(1000), { rooms: 1, failed: 0, timedOut: false })
    const keys = Object.keys(saved[0].channels)
    assert.equal(keys.length, 32)
    assert.ok(keys.includes('old0') && keys.includes('new'))
    assert.ok(!keys.includes('old1'), 'the oldest absent channel is dropped')
    assert.equal(sent.at(-1).type, 'pa-mix-state')
    paMix.clearTimers()
  })

  it('heartbeat asks again for a connection whose capability check hit a DB error, even in a room with no PA state (review L6)', async () => {
    const registry = createRegistry()
    const answers = new Map<string, { allowed: boolean; stale: boolean }[]>()
    const asked: string[] = []
    const roomMeta = {
      checkCapability: async (c: Client) => {
        asked.push(c.id)
        const queue = answers.get(c.id)!
        return queue.length > 1 ? queue.shift()! : queue[0]
      },
    } as unknown as ReturnType<typeof createRoomMeta>
    const paMix = createPaMix(registry, roomMeta, {}, DEFAULT_LIMITS, false)
    const hostSent: any[] = []
    const memberSent: any[] = []
    const host = makeClient(fakeWs(hostSent), 'h', 'host', false)
    const member = makeClient(fakeWs(memberSent), 'm', 'ua', false)
    for (const c of [host, member]) {
      registry.addClient(c)
      registry.addToRoom('r', c.id)
    }
    // 입장 때: 방장의 확인은 DB 오류(읽은 값 없음 → 거부, stale), 관람자의 확인은 정상 거부
    answers.set('h', [{ allowed: false, stale: true }, { allowed: true, stale: false }])
    answers.set('m', [{ allowed: false, stale: false }])
    paMix.onMemberJoined(host)
    paMix.onMemberJoined(member)
    await tick()
    assert.deepEqual(hostSent, [], 'no tab yet')
    assert.equal(paMix.size(), 0, 'no PA state was brought up')

    // 반 주기가 지나기 전에는 다시 묻지 않는다
    paMix.sweep(Date.now(), () => false)
    await tick()
    assert.deepEqual(asked, ['h', 'm'])
    // 하트비트: DB 오류였던 방장만 다시 묻는다(정상으로 거부된 관람자는 묻지 않는다 — 방마다 조회하지 않는다)
    paMix.sweep(Date.now() + DEFAULT_LIMITS.heartbeatMs, () => false)
    await tick()
    await tick()
    assert.deepEqual(asked, ['h', 'm', 'h'])
    assert.deepEqual(hostSent.map(m => m.type), ['pa-mix-access', 'pa-mix-state'])
    assert.equal(hostSent[0].canControl, true)
    assert.deepEqual(memberSent, [])
    paMix.clearTimers()
  })
})
