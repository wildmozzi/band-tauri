/**
 * 시그널링 모듈 단위 테스트 — docs/server-architecture.md 2.5절, S2.
 *
 * 소켓 없이 S2에서 꺼낸 createX 팩토리만 부른다. 통합 테스트(ws*.test.ts, room-*.test.ts)를 대체하지 않는다:
 * 이 파일은 꺼낸 함수가 캡처하던 상태를 인자로 받아도 같은 계산을 하는지만 본다.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { WebSocket } from 'ws'
import type { RoomMeta } from '../src/repositories/roomRepository'
import type { Client, WsDeps } from '../src/signaling/types'
import { TokenBucket } from '../src/signaling/rateLimit'
import { createRegistry, isAuthenticated, isPerformer, send } from '../src/signaling/registry'
import { createRoomMeta } from '../src/signaling/roomMeta'
import { createRequests, handleDemotePerformer, type DemoteSvc } from '../src/signaling/requests'
import { createCapacity } from '../src/signaling/capacity'
import { createPassword } from '../src/signaling/password'
import { createPerformers, handleStartPerforming, type StartPerformingSvc } from '../src/signaling/performers'
import { DEFAULT_LIMITS } from '../src/signaling/types'
import { ScryptGate, hashRoomPassword } from '../src/lib/roomPassword'
import { createMetronome, metronomeHostChanged } from '../src/signaling/metronome'
import { createBacking } from '../src/signaling/backing'
import { createPaMix } from '../src/signaling/paMix'
import { createNativeSession } from '../src/signaling/nativeSession'
import { verifyRelayRevoke, verifyRelayToken } from '../src/services/relayToken'
import { admitToRoom, handleLeave, sendRoomState, type MembershipSvc } from '../src/signaling/membership'
import type { Ctx } from '../src/signaling/ctx'
import { createResume } from '../src/signaling/resume'
import { takeRelayMessage } from '../src/signaling/viewerRelay'
import { rejectReason, truncateCodePoints } from '../src/signaling/protocol'
import { sleep } from './helpers'

const OPEN = 1
const CLOSED = 3

interface FakeWs { readyState: number; OPEN: number; sent: any[]; send: (s: string) => void }

function fakeWs(readyState = OPEN): FakeWs {
  const ws: FakeWs = { readyState, OPEN, sent: [], send: (s: string) => { ws.sent.push(JSON.parse(s)) } }
  return ws
}

/** 테스트용 평평한 덮어쓰기 (Client 소유 묶음으로 나눠 넣는다, S4-3) */
interface FakeOver {
  ip?: string
  userId?: string
  authState?: Client['auth']['state']
  roomId?: string
  isHost?: boolean
  isPerforming?: boolean
  instrument?: string
  nativeActive?: boolean
  nativeSsrc?: number
  nativeKey?: string
}

function fakeClient(id: string, over: FakeOver = {}): Client {
  return {
    id,
    conn: {
      ws: fakeWs() as unknown as WebSocket,
      ip: over.ip ?? '10.0.0.1',
      chain: Promise.resolve(),
      pending: 0,
      pendingRelay: 0,
      pendingRelayBytes: 0,
      isAlive: true,
      msgBucket: new TokenBucket(1, 1),
      relayBucket: new TokenBucket(1, 1),
      chatBucket: new TokenBucket(1, 1),
      joinBucket: new TokenBucket(1, 1),
      authBucket: new TokenBucket(1, 1),
      leaveOwed: false,
      dropped: 0,
      lastRateLimitNotice: 0,
    },
    auth: { state: over.authState ?? 'authenticated', userId: over.userId, tokenExp: null },
    resume: {},
    member: { roomId: over.roomId, nickname: `N-${id}`, isHost: over.isHost ?? false },
    perform: { isPerforming: over.isPerforming ?? false, instrument: over.instrument },
    native: { active: over.nativeActive ?? false, ssrc: over.nativeSsrc, key: over.nativeKey },
  }
}

const sentTo = (c: Client) => (c.conn.ws as unknown as FakeWs).sent

/** 같은 방(roomId)에 클라이언트들을 넣는다 */
function seat(reg: ReturnType<typeof createRegistry>, roomId: string, ...cs: Client[]) {
  for (const c of cs) {
    c.member.roomId = roomId
    reg.addClient(c)
    reg.addToRoom(roomId, c.id)
  }
}

describe('registry', () => {
  it('send skips sockets that are not open', () => {
    const open = fakeWs()
    const closed = fakeWs(CLOSED)
    send(open as unknown as WebSocket, { type: 'x' })
    send(closed as unknown as WebSocket, { type: 'x' })
    assert.deepEqual(open.sent, [{ type: 'x' }])
    assert.deepEqual(closed.sent, [])
  })

  it('isAuthenticated needs both the state and a verified userId; isPerformer = performing or host', () => {
    assert.equal(isAuthenticated(fakeClient('a', { userId: 'u' })), true)
    assert.equal(isAuthenticated(fakeClient('a')), false, 'insecure dev mode: authenticated without userId')
    assert.equal(isAuthenticated(fakeClient('a', { authState: 'anonymous', userId: 'u' })), false)
    assert.equal(isPerformer(fakeClient('a')), false)
    assert.equal(isPerformer(fakeClient('a', { isPerforming: true })), true)
    assert.equal(isPerformer(fakeClient('a', { isHost: true })), true)
  })

  it('add/remove keep clients and room members', () => {
    const reg = createRegistry()
    const a = fakeClient('a')
    seat(reg, 'r', a)
    assert.equal(reg.getClient('a'), a)
    assert.deepEqual(reg.roomMemberIds('r'), ['a'])
    assert.deepEqual(reg.roomMembers('r'), [a])
    assert.equal(reg.isInRoom('r', 'a'), true)
    reg.removeFromRoom('r', 'a')
    assert.deepEqual(reg.roomMemberIds('r'), [])
    assert.equal(reg.hasRoom('r'), true, 'the empty room entry stays until leave cleanup deletes it')
    reg.deleteRoom('r')
    assert.equal(reg.hasRoom('r'), false)
    reg.removeFromRoom('missing', 'a')
    reg.removeClient('a')
    assert.equal(reg.getClient('a'), undefined)
    assert.equal(reg.clientCount(), 0)
  })

  it('broadcastToRoom skips the sender and stamps oderId/from', () => {
    const reg = createRegistry()
    const a = fakeClient('a')
    const b = fakeClient('b')
    const outside = fakeClient('z')
    seat(reg, 'r', a, b)
    seat(reg, 'other', outside)
    reg.broadcastToRoom('r', 'a', { type: 'chat', from: 'forged', message: 'hi' })
    assert.deepEqual(sentTo(a), [])
    assert.deepEqual(sentTo(b), [{ type: 'chat', from: 'a', oderId: 'a', message: 'hi' }])
    assert.deepEqual(sentTo(outside), [])
  })

  it('getRoomPeer only returns another member of the sender room', () => {
    const reg = createRegistry()
    const a = fakeClient('a')
    const b = fakeClient('b')
    const z = fakeClient('z')
    seat(reg, 'r', a, b)
    seat(reg, 'other', z)
    assert.equal(reg.getRoomPeer(a, 'b'), b)
    assert.equal(reg.getRoomPeer(a, 'a'), null, 'self')
    assert.equal(reg.getRoomPeer(a, 'z'), null, 'other room')
    assert.equal(reg.getRoomPeer(a, 42), null, 'non-string target')
    assert.equal(reg.getRoomPeer(fakeClient('n'), 'b'), null, 'sender outside any room')
  })

  it('participants and findRoomHost read the room members', () => {
    const reg = createRegistry()
    const host = fakeClient('h', { isHost: true, instrument: 'drums', isPerforming: true })
    const viewer = fakeClient('v')
    seat(reg, 'r', viewer, host)
    assert.equal(reg.findRoomHost('r'), host)
    assert.equal(reg.findRoomHost('none'), null)
    assert.deepEqual(reg.getRoomParticipants('r'), [
      { oderId: 'v', nickname: 'N-v', instrument: undefined, isPerforming: false, isHost: false },
      { oderId: 'h', nickname: 'N-h', instrument: 'drums', isPerforming: true, isHost: true },
    ])
    assert.deepEqual(reg.getRoomParticipants('none'), [])
  })
})

describe('roomMeta', () => {
  const META: RoomMeta = { hostId: 'host', freeJoin: false }

  function deps(fetchRoomMeta: WsDeps['fetchRoomMeta']): WsDeps {
    return { hasBackend: true, verifyToken: async () => null, fetchRoomMeta, updateParticipants: async () => {} }
  }

  it('caches by age, joins an in-flight lookup, and maxAgeMs 0 always reads again', async () => {
    let calls = 0
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const meta = createRoomMeta(deps(async () => { calls++; await gate; return META }), false)
    const p1 = meta.getRoomMeta('r')
    const p2 = meta.getRoomMeta('r')
    release()
    assert.deepEqual(await Promise.all([p1, p2]), [META, META])
    assert.equal(calls, 1, 'second caller waits for the in-flight lookup')
    await meta.getRoomMeta('r')
    assert.equal(calls, 1, 'cached')
    await sleep(5) // 같은 ms면 나이 0도 캐시 적중이다(기존 동작)
    await meta.getRoomMeta('r', 0)
    assert.equal(calls, 2, 'join (maxAgeMs 0) ignores the cache')
  })

  it('does not cache a failed lookup; getRoomMetaOrLastKnown gives null when never read', async () => {
    let fail = true
    let calls = 0
    const meta = createRoomMeta(deps(async () => { calls++; if (fail) throw new Error('db down'); return META }), false)
    await assert.rejects(meta.getRoomMeta('r'), /db down/)
    assert.equal(await meta.getRoomMetaOrLastKnown('r'), null)
    fail = false
    assert.deepEqual(await meta.getRoomMeta('r'), META)
    assert.equal(calls, 3)
  })

  it('getRoomMetaOrLastKnown falls back to the last read value (any age) when the DB fails, like checkHost', async () => {
    const FREE: RoomMeta = { hostId: 'host', freeJoin: true }
    let fail = false
    const meta = createRoomMeta(deps(async () => { if (fail) throw new Error('db down'); return FREE }), false)
    assert.deepEqual(await meta.getRoomMetaOrLastKnown('r'), FREE)
    fail = true
    await sleep(5)
    assert.deepEqual(await meta.getRoomMetaOrLastKnown('r', 0), FREE, 'stale value, not "no room"')
    meta.forget('r')
    assert.equal(await meta.getRoomMetaOrLastKnown('r', 0), null, 'never read: fail-closed')
  })

  it('checkHost uses the DB host, falls back to the last read value when the DB fails (stale)', async () => {
    let fail = false
    const meta = createRoomMeta(deps(async () => { if (fail) throw new Error('db down'); return META }), false)
    const host = fakeClient('h', { userId: 'host', roomId: 'r' })
    const other = fakeClient('o', { userId: 'other', roomId: 'r', isHost: true })
    assert.deepEqual(await meta.checkHost(host), { isHost: true, hostUserId: 'host', stale: false })
    assert.equal(await meta.refreshHost(other), false, 'client-held isHost is overwritten by the DB')
    assert.equal(other.member.isHost, false)
    fail = true
    await sleep(5)
    assert.deepEqual(await meta.checkHost(host, 0), { isHost: true, hostUserId: 'host', stale: true })
    meta.forget('r')
    assert.deepEqual(await meta.checkHost(host, 0), { isHost: false, hostUserId: null, stale: true }, 'never read: no permission')
  })

  it('checkHost keeps the join-time value outside a room or in insecure dev mode', async () => {
    const meta = createRoomMeta(deps(async () => { throw new Error('must not be called') }), true)
    const c = fakeClient('c', { roomId: 'r', isHost: true })
    assert.deepEqual(await meta.checkHost(c), { isHost: true, hostUserId: null, stale: true })
    const secure = createRoomMeta(deps(async () => { throw new Error('must not be called') }), false)
    assert.deepEqual(await secure.checkHost(fakeClient('n', { isHost: true })), { isHost: true, hostUserId: null, stale: true })
  })

  it('forget drops the cache so the next read hits the DB', async () => {
    let calls = 0
    const meta = createRoomMeta(deps(async () => { calls++; return META }), false)
    await meta.getRoomMeta('r')
    meta.forget('r')
    await meta.getRoomMeta('r')
    assert.equal(calls, 2)
  })
})

describe('requests', () => {
  it('each factory owns its own request maps', () => {
    const a = createRequests()
    const b = createRequests()
    a.performList('r', true).push({ oderId: 'x', nickname: 'n', instrument: 'bass', timestamp: 0 })
    assert.equal(b.performList('r'), undefined)
    assert.equal(a.instrumentList('r'), undefined)
    assert.deepEqual(a.pendingFor('r').perform.map(r => r.oderId), ['x'])
    a.onRoomEmpty('r')
    assert.deepEqual(a.pendingFor('r'), { perform: [], instrument: [] })
  })
})

describe('capacity', () => {
  const limits = { ...DEFAULT_LIMITS, maxAnonymousPerRoom: 2, maxAnonymousPerIpPerRoom: 1 }

  it('counts seats without self and without the same user older connection', () => {
    const reg = createRegistry()
    const cap = createCapacity(reg, limits)
    const self = fakeClient('self', { userId: 'u1', ip: '10.0.0.9' })
    seat(reg, 'r', fakeClient('old', { userId: 'u1' }), fakeClient('m', { userId: 'u2' }), fakeClient('a1', { ip: '10.0.0.9' }), fakeClient('a2', { ip: '10.0.0.8' }))
    seat(reg, 'r', self)
    // 셈은 내부(countRoomSeats)라 checkCapacity의 경계로 본다: members 1(같은 사용자의 옛 연결 제외), anonymous 2, 그중 같은 IP 1
    assert.equal(cap.checkCapacity('r', self, 2), null, 'members = 1: the same user older connection is not counted')
    assert.equal(cap.checkCapacity('r', self, 1), 'room-full')
    const anon = fakeClient('anon', { ip: '10.0.0.7' })
    assert.equal(createCapacity(reg, { ...limits, maxAnonymousPerRoom: 3 }).checkCapacity('r', anon, 6), null, 'total = 5 < 6')
    assert.equal(createCapacity(reg, { ...limits, maxAnonymousPerRoom: 3 }).checkCapacity('r', anon, 5), 'room-full', 'total = 5')
  })

  it('members only count members; anonymous viewers need a free seat and stay under both anonymous caps', () => {
    const reg = createRegistry()
    const cap = createCapacity(reg, limits)
    seat(reg, 'r', fakeClient('m', { userId: 'u2' }), fakeClient('a1', { ip: '10.0.0.1' }))
    assert.equal(cap.checkCapacity('r', fakeClient('me', { userId: 'u3' }), 2), null, 'anonymous viewers do not block members')
    assert.equal(cap.checkCapacity('r', fakeClient('me', { userId: 'u3' }), 1), 'room-full')
    assert.equal(cap.checkCapacity('r', fakeClient('anon', { ip: '10.0.0.2' }), 2), 'room-full')
    assert.equal(cap.checkCapacity('r', fakeClient('anon', { ip: '10.0.0.1' }), 10), 'anonymous-limit', 'per-IP anonymous cap')
    assert.equal(cap.checkCapacity('r', fakeClient('anon', { ip: '10.0.0.2' }), 10), null)
    seat(reg, 'r', fakeClient('a2', { ip: '10.0.0.3' }))
    assert.equal(cap.checkCapacity('r', fakeClient('anon', { ip: '10.0.0.4' }), 10), 'anonymous-limit', 'per-room anonymous cap')
  })

  it('a client-held isHost does not change the count (the host exception is decided by the caller from the DB)', () => {
    const reg = createRegistry()
    const cap = createCapacity(reg, limits)
    seat(reg, 'r', fakeClient('m', { userId: 'u2' }))
    assert.equal(cap.checkCapacity('r', fakeClient('fake-host', { userId: 'u3', isHost: true }), 1), 'room-full')
  })

  it('seat holds expire on read and on sweep; rejoin records are consumed once', () => {
    const cap = createCapacity(createRegistry(), limits)
    const now = Date.now()
    cap.hold('r', 'live', now + 60_000)
    cap.hold('r', 'dead', now - 1)
    assert.equal(cap.hasSeatHold('r', 'live'), true)
    assert.equal(cap.hasSeatHold('r', 'dead'), false)
    assert.equal(cap.hasSeatHold('r', undefined), false)
    cap.hold('s', 'old', now - 1)
    cap.sweep(now)
    assert.equal(cap.hasSeatHold('s', 'old'), false)
    assert.equal(cap.hasSeatHold('r', 'live'), true, 'sweep keeps live holds')
    cap.clearSeatHold('r', 'live')
    assert.equal(cap.hasSeatHold('r', 'live'), false)

    cap.noteLeft('r', 'u', now + 60_000)
    cap.noteLeft('r', 'late', now - 1)
    assert.equal(cap.consumeRejoin('r', 'u'), true)
    assert.equal(cap.consumeRejoin('r', 'u'), false, 'consumed')
    assert.equal(cap.consumeRejoin('r', 'late'), false, 'expired record is removed and not a rejoin')
    assert.equal(cap.consumeRejoin('r', 'late'), false)
  })
})

describe('password', () => {
  const limits = { ...DEFAULT_LIMITS, passwordMaxFailures: 2 }

  it('requires a password, counts failures per user, and answers on the client socket', async () => {
    const hash = await hashRoomPassword('secret-1')
    const { checkRoomPassword } = createPassword(limits, new ScryptGate(2, 16))
    const c = fakeClient('c', { userId: 'u' })
    assert.equal(await checkRoomPassword(c.conn.ws, c,'r', hash, ''), false)
    assert.equal(await checkRoomPassword(c.conn.ws, c,'r', hash, 'wrong'), false)
    assert.equal(await checkRoomPassword(c.conn.ws, c,'r', hash, 'secret-1'), true, 'success clears the user failures')
    assert.equal(await checkRoomPassword(c.conn.ws, c,'r', hash, 'wrong'), false)
    assert.equal(await checkRoomPassword(c.conn.ws, c,'r', hash, 'wrong'), false)
    assert.equal(await checkRoomPassword(c.conn.ws, c,'r', hash, 'secret-1'), false, 'limited even with the right password')
    assert.deepEqual(sentTo(c).map(m => m.code), ['password-required', 'password-invalid', 'password-invalid', 'password-invalid', 'password-rate-limited'])
    assert.equal(sentTo(c)[1].remainingAttempts, 1)
  })

  it('a busy scrypt gate answers password-busy without spending an attempt', async () => {
    const hash = await hashRoomPassword('secret-1')
    const { checkRoomPassword } = createPassword({ ...limits, passwordMaxFailures: 1 }, new ScryptGate(0, 0))
    const c = fakeClient('c', { userId: 'u' })
    assert.equal(await checkRoomPassword(c.conn.ws, c,'r', hash, 'wrong'), false)
    assert.equal(await checkRoomPassword(c.conn.ws, c,'r', hash, 'wrong'), false)
    assert.deepEqual(sentTo(c).map(m => m.code), ['password-busy', 'password-busy'])
  })

  it('answers on the socket it was given, not client.ws (a pending join after resume must not reach the new socket)', async () => {
    const hash = await hashRoomPassword('secret-1')
    const { checkRoomPassword } = createPassword(limits, new ScryptGate(2, 16))
    const c = fakeClient('c', { userId: 'u' })
    const oldWs = c.conn.ws
    const newWs = fakeWs()
    // 연결 X(oldWs)의 join이 대기하는 사이 연결 Y가 같은 Client를 resume해 client.ws가 바뀐 상황
    c.conn.ws = newWs as unknown as WebSocket & FakeWs
    assert.equal(await checkRoomPassword(oldWs, c, 'r', hash, ''), false)
    assert.equal(await checkRoomPassword(oldWs, c, 'r', hash, 'wrong'), false)
    assert.deepEqual((oldWs as unknown as FakeWs).sent.map(m => m.code), ['password-required', 'password-invalid'])
    assert.deepEqual(newWs.sent, [], 'nothing goes to the resumed socket')
  })
})

describe('performers', () => {
  const meta = (freeJoin: boolean) =>
    createRoomMeta({ hasBackend: true, verifyToken: async () => null, fetchRoomMeta: async () => ({ hostId: 'host', freeJoin }), updateParticipants: async () => {} }, false)

  it('approvals: null = no expiry, past expiry is dropped on read, clear removes the empty room', () => {
    const p = createPerformers(meta(false), false)
    p.setApproval('r', 'a', null)
    p.setApproval('r', 'b', Date.now() + 60_000)
    p.setApproval('r', 'c', Date.now() - 1)
    assert.equal(p.hasApproval('r', 'a'), true)
    assert.equal(p.hasApproval('r', 'b'), true)
    assert.equal(p.hasApproval('r', 'c'), false)
    assert.equal(p.hasApproval('r', undefined), false)
    p.clearApproval('r', 'a')
    p.clearApproval('r', 'b')
    assert.equal(p.hasApproval('r', 'a'), false)
    assert.equal(p.hasApproval('r', 'b'), false)
  })

  it('canStartPerforming: verified login required; host, approval, or a free_join room', async () => {
    const locked = createPerformers(meta(false), false)
    const anon = fakeClient('x', { authState: 'anonymous' })
    assert.equal(await locked.canStartPerforming(anon, 'r'), false)
    assert.equal(await locked.canStartPerforming(fakeClient('m', { userId: 'm' }), 'r'), false)
    assert.equal(await locked.canStartPerforming(fakeClient('h', { userId: 'host', isHost: true }), 'r'), true)
    locked.setApproval('r', 'm', null)
    assert.equal(await locked.canStartPerforming(fakeClient('m', { userId: 'm' }), 'r'), true)
    const free = createPerformers(meta(true), false)
    assert.equal(await free.canStartPerforming(fakeClient('m', { userId: 'm' }), 'r'), true)
    assert.equal(await free.canStartPerforming(anon, 'r'), false, 'free_join still needs a verified user')
  })

  it('insecure dev mode lets an authenticated connection without userId perform', async () => {
    const dev = createPerformers(meta(false), true)
    assert.equal(await dev.canStartPerforming(fakeClient('d'), 'r'), true)
    assert.equal(await dev.canStartPerforming(fakeClient('d', { authState: 'anonymous' }), 'r'), false)
  })

  it('instrumentForStart (P2-21b): approval rooms keep the host-approved instrument; host, free_join, dev mode take the sent one', async () => {
    const locked = createPerformers(meta(false), false)
    const m = fakeClient('m', { userId: 'm' })
    locked.setApproval('r', 'm', null, 'guitar')
    assert.equal(await locked.instrumentForStart(m, 'r', 'drums'), 'guitar')
    assert.equal(await locked.instrumentForStart(m, 'r', 'guitar'), 'guitar')
    // 유예 걸기·풀기는 승인 악기를 유지한다
    locked.setApproval('r', 'm', Date.now() + 60_000)
    locked.releaseGraceOnRejoin('r', 'm')
    assert.equal(locked.approvedInstrument('r', 'm'), 'guitar')
    // 변경 승인 뒤에는 새 악기
    locked.updateApprovedInstrument('r', 'm', 'bass')
    assert.equal(await locked.instrumentForStart(m, 'r', 'guitar'), 'bass')
    // 만료된 승인·승인 기록 없는 사용자는 승인 악기가 없다(시작 자체는 canStartPerforming이 막는다)
    locked.setApproval('r', 'x', Date.now() - 1, 'keys')
    assert.equal(locked.approvedInstrument('r', 'x'), undefined)
    locked.updateApprovedInstrument('r', 'nobody', 'keys')
    assert.equal(locked.approvedInstrument('r', 'nobody'), undefined)
    assert.equal(await locked.instrumentForStart(fakeClient('h', { userId: 'host', isHost: true }), 'r', 'keys'), 'keys')

    const free = createPerformers(meta(true), false)
    free.setApproval('r', 'm', null, 'guitar')
    assert.equal(await free.instrumentForStart(m, 'r', 'synth'), 'synth')
    // free_join에서 바꾼 악기는 승인 기록에도 반영된다 — 방이 승인제로 돌아가도 옛 악기로 되돌리지 않는다 (#225 리뷰 L-2)
    assert.equal(free.approvedInstrument('r', 'm'), 'synth')
    const dev = createPerformers(meta(false), true)
    dev.setApproval('r', 'm', null, 'guitar')
    assert.equal(await dev.instrumentForStart(m, 'r', 'synth'), 'synth')
  })
})

describe('metronome', () => {
  const STATE = { running: true, bpm: 120, beatsPerBar: 4, startUs: 1000 }

  function setup(fetchRoomMeta: WsDeps['fetchRoomMeta'], hasBackend = true) {
    const reg = createRegistry()
    const deps: WsDeps = { hasBackend, verifyToken: async () => null, fetchRoomMeta, updateParticipants: async () => {} }
    const metro = createMetronome(reg, createRoomMeta(deps, false), deps, { ...DEFAULT_LIMITS, metronomeHostCheckMs: 0 })
    const host = fakeClient('h', { userId: 'host', isHost: true, nativeActive: true })
    const performer = fakeClient('p', { userId: 'p', isPerforming: true, nativeActive: true })
    const viewer = fakeClient('v', { userId: 'v' })
    seat(reg, 'r', host, performer, viewer)
    metro.update('r', 'h', 'host', STATE)
    return { reg, metro, host, performer, viewer }
  }

  it('dropMetronomeIfHostChanged keeps the metronome while the DB host is the one who started it', () => {
    const { metro } = setup(async () => null)
    assert.equal(metro.dropMetronomeIfHostChanged('r', 'host'), false)
    assert.ok(metro.isRunningBy('r', 'h'))
    metro.update('dev', 'h', undefined, STATE)
    assert.equal(metro.dropMetronomeIfHostChanged('dev', 'someone'), false, 'dev mode (no hostUserId) skips the handover check')
  })

  it('on handover: stops it for the other performers and tells the old host', () => {
    const { metro, host, performer, viewer } = setup(async () => null)
    assert.equal(metro.dropMetronomeIfHostChanged('r', 'new-host'), true)
    assert.equal(metro.isRunningBy('r', 'h'), false)
    assert.deepEqual(sentTo(performer), [{ type: 'metronome', from: 'h', state: { ...STATE, running: false } }])
    assert.deepEqual(sentTo(viewer), [], 'viewers are not engine peers')
    assert.deepEqual(sentTo(host), [metronomeHostChanged()])
  })

  it('an old host whose socket is closed (resume grace) gets the notice on resume instead', () => {
    const { metro, host } = setup(async () => null)
    ;(host.conn.ws as unknown as FakeWs).readyState = CLOSED
    assert.equal(metro.dropMetronomeIfHostChanged('r', null), true)
    assert.equal(host.resume.pendingMetronomeStop, true)
    assert.deepEqual(sentTo(host), [])
  })

  it('replayMetronome sends the running plan to a performer after checking the DB host', async () => {
    const { metro, performer } = setup(async () => ({ hostId: 'host', freeJoin: false }))
    await metro.replayMetronome(performer, 'r')
    assert.deepEqual(sentTo(performer), [{ type: 'metronome', from: 'h', state: STATE }])
  })

  it('replayMetronome drops the metronome when the DB host changed, and still sends when the DB lookup fails', async () => {
    const changed = setup(async () => ({ hostId: 'new-host', freeJoin: false }))
    await changed.metro.replayMetronome(changed.performer, 'r')
    assert.equal(changed.metro.isRunningBy('r', 'h'), false)
    assert.deepEqual(sentTo(changed.performer).map(m => m.state.running), [false], 'only the stop notice')

    const down = setup(async () => { throw new Error('db down') })
    await down.metro.replayMetronome(down.performer, 'r')
    assert.deepEqual(sentTo(down.performer), [{ type: 'metronome', from: 'h', state: STATE }])
  })

  it('replayMetronome skips the host itself and engines that are down', async () => {
    const { metro, host, performer } = setup(async () => ({ hostId: 'host', freeJoin: false }))
    await metro.replayMetronome(host, 'r')
    performer.native.active = false
    await metro.replayMetronome(performer, 'r')
    assert.deepEqual(sentTo(host), [])
    assert.deepEqual(sentTo(performer), [])
  })
})

describe('nativeSession', () => {
  const SECRET = 'x'.repeat(32)

  it('key/ssrc bindings conflict only with another user in the same room', () => {
    const reg = createRegistry()
    const ns = createNativeSession(reg, {})
    const mine = fakeClient('a', { userId: 'u1', nativeKey: 'K', nativeSsrc: 7 })
    const myOtherConn = fakeClient('a2', { userId: 'u1' })
    const other = fakeClient('b', { userId: 'u2' })
    const elsewhere = fakeClient('z', { userId: 'u3', nativeKey: 'Z', nativeSsrc: 9 })
    seat(reg, 'r', mine, myOtherConn, other)
    seat(reg, 'other', elsewhere)
    assert.equal(ns.keyTakenInRoom(other, 'K'), true)
    assert.equal(ns.ssrcTakenInRoom(other, 7), true)
    assert.equal(ns.keyTakenInRoom(myOtherConn, 'K'), false, 'same verified user (engine restart, reconnect)')
    assert.equal(ns.ssrcTakenInRoom(myOtherConn, 7), false)
    assert.equal(ns.keyTakenInRoom(other, 'Z'), false, 'other room')
    assert.equal(ns.ssrcTakenInRoom(fakeClient('n', { userId: 'u4' }), 7), false, 'not in a room')
  })

  it('clearNative drops the engine binding', () => {
    const ns = createNativeSession(createRegistry(), {})
    const c = fakeClient('a', { nativeActive: true, nativeKey: 'K', nativeSsrc: 7 })
    ns.clearNative(c)
    assert.deepEqual([c.native.active, c.native.key, c.native.ssrc], [false, undefined, undefined])
  })

  it('sendRelayToken: only with relay config, for a verified performer with an ssrc', () => {
    const off = createNativeSession(createRegistry(), {})
    const performer = fakeClient('p', { userId: 'u', roomId: 'r', isPerforming: true, nativeSsrc: 5 })
    off.sendRelayToken(performer)
    assert.deepEqual(sentTo(performer), [], 'relay not configured')

    const on = createNativeSession(createRegistry(), { RELAY_SECRET: SECRET, RELAY_ADDR: 'relay.example:5000' }, () => {})
    on.sendRelayToken(fakeClient('v', { userId: 'u', roomId: 'r', nativeSsrc: 5 }))
    on.sendRelayToken(fakeClient('n', { userId: 'u', roomId: 'r', isPerforming: true }))
    on.sendRelayToken(performer)
    assert.equal(sentTo(performer).length, 1)
    const t = sentTo(performer)[0]
    assert.equal(t.type, 'relay-token')
    assert.equal(t.addr, 'relay.example:5000')
    assert.equal(t.ssrc, 5)
    assert.equal(t.expiresAt - t.serverNow, t.expiresIn)
  })

  it('revokeRelay (P2-14c): signs a revoke for every token issued to that member, once; reissue after it outlives the cutoff', () => {
    const reg = createRegistry()
    const packets: Buffer[] = []
    const ns = createNativeSession(reg, { RELAY_SECRET: SECRET, RELAY_ADDR: 'relay.example:5000' }, p => packets.push(p))
    const p = fakeClient('p', { userId: 'u', roomId: 'r', isPerforming: true, nativeSsrc: 5 })
    const never = fakeClient('n', { userId: 'u2', roomId: 'r', isPerforming: true, nativeSsrc: 6 })
    seat(reg, 'r', p, never)
    ns.revokeRelay(never)
    assert.equal(packets.length, 0, '토큰을 받은 적 없으면 보내지 않는다')

    ns.sendRelayToken(p)
    ns.sendRelayToken(p)
    const issued = sentTo(p).filter(m => m.type === 'relay-token')
    ns.revokeRelay(p)
    ns.revokeRelay(p)
    assert.equal(packets.length, 1, '이미 회수했으면 다시 보내지 않는다')
    const rv = verifyRelayRevoke(packets[0], SECRET)
    assert.deepEqual(rv, { roomId: 'r', memberId: 'u', cutoff: Math.max(...issued.map(t => t.expiresAt)) })
    assert.equal(verifyRelayRevoke(packets[0], 'another-secret-another-secret-another'), null, '서명은 비밀값으로만')

    // 회수 뒤 새 토큰은 만료가 cutoff보다 늦다(같은 초에 다시 발급해도) — 릴레이가 받는다
    ns.sendRelayToken(p)
    const again = sentTo(p).filter(m => m.type === 'relay-token').at(-1)
    assert.ok(again.expiresAt > rv!.cutoff)
    assert.equal(again.expiresAt - again.serverNow, again.expiresIn, 'expiresIn은 실제 남은 수명')
    assert.equal(verifyRelayToken(Buffer.from(again.token, 'base64url'), SECRET, again.serverNow)?.expiresAt, again.expiresAt)
    // 다시 회수하면 새 cutoff
    ns.revokeRelay(p)
    assert.equal(packets.length, 2)
    assert.equal(verifyRelayRevoke(packets[1], SECRET)?.cutoff, again.expiresAt)
  })

  it('revokeRelay: skipped while another connection of the same user is performing in that room, and without relay config', () => {
    const reg = createRegistry()
    const packets: Buffer[] = []
    const ns = createNativeSession(reg, { RELAY_SECRET: SECRET, RELAY_ADDR: 'relay.example:5000' }, p => packets.push(p))
    const old = fakeClient('old', { userId: 'u', roomId: 'r', isPerforming: true, nativeSsrc: 5 })
    const fresh = fakeClient('new', { userId: 'u', roomId: 'r', isPerforming: true, nativeSsrc: 5 })
    seat(reg, 'r', old, fresh)
    ns.sendRelayToken(old)
    ns.revokeRelay(old)
    assert.equal(packets.length, 0)

    const off = createNativeSession(createRegistry(), {}, p => packets.push(p))
    const c = fakeClient('c', { userId: 'u', roomId: 'r', isPerforming: true, nativeSsrc: 5 })
    off.sendRelayToken(c)
    off.revokeRelay(c)
    assert.equal(packets.length, 0)
  })
})

/** membership 단계 함수용 공용 서비스 (백엔드 없음, 실제 팩토리) */
function membershipSvc(): MembershipSvc {
  const registry = createRegistry()
  const deps: WsDeps = { hasBackend: false, verifyToken: async () => null, fetchRoomMeta: async () => null, updateParticipants: async () => {} }
  const roomMeta = createRoomMeta(deps, false)
  return {
    registry,
    roomMeta,
    capacity: createCapacity(registry, DEFAULT_LIMITS),
    password: createPassword(DEFAULT_LIMITS, new ScryptGate(2, 16)),
    performers: createPerformers(roomMeta, false),
    metronome: createMetronome(registry, roomMeta, deps, DEFAULT_LIMITS),
    backing: createBacking(registry, deps),
    paMix: createPaMix(registry, roomMeta, deps, DEFAULT_LIMITS, false),
    nativeSession: createNativeSession(registry, {}),
    requests: createRequests(),
    deps,
    limits: DEFAULT_LIMITS,
    insecureDevMode: false,
    resume: { drop: () => {} },
    participantTimers: new Map(),
  }
}

const ctxOf = (svc: MembershipSvc, c: Client): Ctx<MembershipSvc> => ({ ws: c.conn.ws, ip: c.conn.ip, client: c, id: c.id, svc })
const PLAN = (capacity: number) => ({ isHost: false, passwordHash: null, capacity })

describe('membership (S4-2)', () => {
  it('admitToRoom — the join section after the last await — is synchronous: not async, returns undefined, room updated on return', () => {
    assert.notEqual(admitToRoom.constructor.name, 'AsyncFunction')
    const svc = membershipSvc()
    const host = fakeClient('h', { userId: 'uh', isHost: true })
    seat(svc.registry, 'r', host)
    const me = fakeClient('me', { userId: 'u1' })
    svc.registry.addClient(me)
    const ret: unknown = admitToRoom(ctxOf(svc, me), { type: 'join', roomId: 'r', nickname: 'Me' }, 'r', PLAN(5))
    assert.equal(ret, undefined)
    assert.equal(me.member.roomId, 'r')
    assert.deepEqual(svc.registry.getRoomParticipants('r').map(p => p.oderId).sort(), ['h', 'me'])
    assert.deepEqual(sentTo(host).map(m => m.type), ['participant-joined'])
    assert.deepEqual(sentTo(me).map(m => m.type), ['room-state'])
  })

  it('back-to-back admits see each other: the second one is rejected at capacity', () => {
    const svc = membershipSvc()
    seat(svc.registry, 'r', fakeClient('h', { userId: 'uh', isHost: true }))
    const a = fakeClient('a', { userId: 'ua' })
    const b = fakeClient('b', { userId: 'ub' })
    svc.registry.addClient(a)
    svc.registry.addClient(b)
    admitToRoom(ctxOf(svc, a), { type: 'join', roomId: 'r' }, 'r', PLAN(2))
    admitToRoom(ctxOf(svc, b), { type: 'join', roomId: 'r' }, 'r', PLAN(2))
    assert.equal(a.member.roomId, 'r')
    assert.equal(b.member.roomId, undefined)
    assert.deepEqual(sentTo(b).map(m => [m.type, m.code]), [['error', 'room-full']])
  })

  it('handleLeave runs the 2.2 steps in order: request cancels to the host, then participant-left, then empty-room cleanup', () => {
    const svc = membershipSvc()
    const host = fakeClient('h', { userId: 'uh', isHost: true })
    const p = fakeClient('p', { userId: 'up', isPerforming: true, instrument: 'bass' })
    const v = fakeClient('v')
    seat(svc.registry, 'r', host, p, v)
    svc.requests.performList('r', true).push({ oderId: 'p', nickname: 'P', instrument: 'drums', timestamp: 0 })
    svc.requests.instrumentList('r', true).push({ oderId: 'p', nickname: 'P', currentInstrument: 'bass', newInstrument: 'keys', timestamp: 0 })
    svc.performers.setApproval('r', 'up', null)

    handleLeave(svc, p, 'r', 'close')
    assert.deepEqual(sentTo(host).map(m => m.type), ['perform-request-cancelled', 'instrument-change-request-cancelled', 'participant-left'])
    assert.deepEqual(sentTo(v).map(m => m.type), ['participant-left'])
    assert.equal(svc.capacity.hasSeatHold('r', 'up'), true, 'performer dropped by close keeps a seat')
    assert.equal(svc.performers.hasApproval('r', 'up'), true, 'approval kept for the grace period')

    handleLeave(svc, host, 'r', 'leave')
    handleLeave(svc, v, 'r', 'leave')
    assert.equal(svc.registry.roomSize('r'), 0)
    assert.equal(svc.registry.hasRoom('r'), false, 'empty room removed')
    assert.equal(svc.requests.performList('r'), undefined)
  })
})

/** demote-performer용 서비스: DB 방장은 uh (백엔드 있음, 실제 팩토리) */
function demoteSvc(): DemoteSvc {
  const registry = createRegistry()
  const deps: WsDeps = { hasBackend: true, verifyToken: async () => null, fetchRoomMeta: async () => ({ hostId: 'uh', freeJoin: false }), updateParticipants: async () => {} }
  const roomMeta = createRoomMeta(deps, false)
  return {
    registry,
    roomMeta,
    requests: createRequests(),
    performers: createPerformers(roomMeta, false),
    nativeSession: createNativeSession(registry, {}),
    metronome: createMetronome(registry, roomMeta, deps, DEFAULT_LIMITS),
    backing: createBacking(registry, deps),
    paMix: createPaMix(registry, roomMeta, deps, DEFAULT_LIMITS, false),
  }
}

describe('demote-performer (P2-9)', () => {
  const ctxFor = (svc: DemoteSvc, c: Client): Ctx<DemoteSvc> => ({ ws: c.conn.ws, ip: c.conn.ip, client: c, id: c.id, svc })

  function room() {
    const svc = demoteSvc()
    const host = fakeClient('h', { userId: 'uh', isHost: true, nativeActive: true, nativeSsrc: 1 })
    const p = fakeClient('p', { userId: 'up', isPerforming: true, instrument: 'bass', nativeActive: true, nativeSsrc: 2, nativeKey: 'kp' })
    const q = fakeClient('q', { userId: 'uq', isPerforming: true, instrument: 'keys', nativeActive: true, nativeSsrc: 3 })
    const v = fakeClient('v', { userId: 'uv' })
    seat(svc.registry, 'r', host, p, q, v)
    svc.performers.setApproval('r', 'up', null)
    return { svc, host, p, q, v }
  }

  it('host: clears approval·pending requests·engine binding, tells the target, then the room, then engines', async () => {
    const { svc, host, p, q, v } = room()
    // 연주 중에도 참여 요청을 보낼 수 있다 — 남겨 두면 방장이 승인할 때 곧바로 다시 승인된다 (#180 리뷰 L-5)
    svc.requests.performList('r', true).push({ oderId: 'p', nickname: 'P', instrument: 'bass', timestamp: 0 })
    svc.requests.instrumentList('r', true).push({ oderId: 'p', nickname: 'P', currentInstrument: 'bass', newInstrument: 'drums', timestamp: 0 })
    await handleDemotePerformer(ctxFor(svc, host), { type: 'demote-performer', targetId: 'p' })

    assert.equal(p.perform.isPerforming, false)
    assert.equal(p.perform.instrument, undefined)
    assert.deepEqual(p.native, { active: false, ssrc: undefined, key: undefined })
    assert.equal(svc.performers.hasApproval('r', 'up'), false, 'needs a new request to perform again')
    assert.equal(svc.requests.instrumentList('r')?.length, 0)
    assert.equal(svc.requests.performList('r')?.length, 0)
    assert.deepEqual(sentTo(p), [{ type: 'demoted-to-viewer' }])
    assert.deepEqual(sentTo(host).map(m => m.type), ['perform-request-cancelled', 'instrument-change-request-cancelled', 'performer-updated', 'native-leave'])
    assert.deepEqual(sentTo(q).map(m => m.type), ['performer-updated', 'native-leave'])
    assert.deepEqual(sentTo(v).map(m => m.type), ['performer-updated'], 'viewers get no engine message')
    assert.deepEqual(sentTo(q)[0], { type: 'performer-updated', nickname: 'N-p', isPerforming: false, oderId: 'p', from: 'p' })
    assert.deepEqual(sentTo(q)[1], { type: 'native-leave', from: 'p' })
  })

  it('a non-host (DB) is ignored even if its client claims isHost', async () => {
    const { svc, p, q } = room()
    q.member.isHost = true // 클라이언트·이전 값 무시: DB 방장은 uh
    await handleDemotePerformer(ctxFor(svc, q), { type: 'demote-performer', targetId: 'p' })
    assert.equal(p.perform.isPerforming, true)
    assert.deepEqual(sentTo(p), [])
    assert.deepEqual(sentTo(q), [])
    assert.equal(q.member.isHost, false)
  })

  it('rejects a target that is not performing, the host itself, another room member or a missing id', async () => {
    const { svc, host, v } = room()
    const other = fakeClient('o', { userId: 'uo', isPerforming: true })
    seat(svc.registry, 'r2', other)
    for (const targetId of ['v', 'h', 'o', 'nobody']) {
      await handleDemotePerformer(ctxFor(svc, host), { type: 'demote-performer', targetId })
    }
    assert.deepEqual(sentTo(host).map(m => m.code), ['demote-not-performer', 'demote-not-performer', 'demote-not-performer', 'demote-not-performer'])
    assert.equal(other.perform.isPerforming, true)
    assert.deepEqual(sentTo(v), [])
    await handleDemotePerformer(ctxFor(svc, host), { type: 'demote-performer' })
    assert.equal(sentTo(host).length, 4, 'no targetId: ignored like other host actions')
  })

  it('demoted-to-viewer lost on an open socket: the room-state sent on resume tells the target it is not performing (#180 M-1)', async () => {
    const { svc, host, p } = room()
    await handleDemotePerformer(ctxFor(svc, host), { type: 'demote-performer', targetId: 'p' })
    assert.equal(p.resume.pendingDemoted, undefined, 'sent right away on the open socket')
    sentTo(p).length = 0 // 반쯤 열린 소켓: 보낸 알림이 클라이언트에 닿지 않았다
    // 재개(announceResumed)가 보내는 room-state — 앱은 이 isPerforming으로 엔진을 맞춘다
    sendRoomState(ctxFor(svc, p) as unknown as Ctx<MembershipSvc>, 'r')
    assert.deepEqual(sentTo(p).map(m => [m.type, m.isPerforming]), [['room-state', false]])
    sendRoomState(ctxFor(svc, host) as unknown as Ctx<MembershipSvc>, 'r')
    assert.equal(sentTo(host).at(-1).isPerforming, false, 'the host here never sent start-performing')
  })

  it('a target in resume grace (socket closed) gets the notice on resume instead', async () => {
    const { svc, host, p } = room()
    ;(p.conn.ws as unknown as FakeWs).readyState = CLOSED
    await handleDemotePerformer(ctxFor(svc, host), { type: 'demote-performer', targetId: 'p' })
    assert.equal(p.resume.pendingDemoted, true)
    assert.equal(p.perform.isPerforming, false)
  })
})

describe('state ownership (S4-3)', () => {
  it('no owner module hands out its maps — other modules go through functions (design 2.2)', () => {
    const svc = membershipSvc()
    const owners: Record<string, object> = {
      registry: svc.registry, roomMeta: svc.roomMeta, capacity: svc.capacity, password: svc.password, performers: svc.performers,
      metronome: svc.metronome, backing: svc.backing, paMix: svc.paMix, nativeSession: svc.nativeSession, requests: svc.requests, resume: createResume(svc.registry),
    }
    for (const [name, api] of Object.entries(owners)) {
      for (const [key, value] of Object.entries(api)) {
        assert.ok(typeof value === 'function', `${name}.${key} must be a function, not shared state`)
      }
    }
  })
})

describe('backing (P2-38) — reference loss and actor choice', () => {
  const track = { trackId: 't1', title: 'T', source: 'upload' as const, stems: ['mix'], durationFrames: 48_000 * 60 }
  function setup() {
    const reg = createRegistry()
    const clock = { now: 1_000_000 }
    const deleted: string[] = []
    const backing = createBacking(reg, { deleteRoomTrack: async key => { deleted.push(key) } }, () => clock.now)
    const a = fakeClient('a', { userId: 'ua', isPerforming: true, nativeActive: true, nativeSsrc: 1 })
    const b = fakeClient('b', { userId: 'ub', isPerforming: true, nativeActive: true, nativeSsrc: 2 })
    seat(reg, 'r', a, b)
    assert.equal(backing.commitLoad('r', 'ua', track, { kind: 'upload', key: 'env/boot/r/t1/mix.ogg', bytes: 10 }), true)
    return { reg, clock, backing, a, b, deleted }
  }
  const last = (c: Client) => sentTo(c).filter(m => m.type === 'backing-state').at(-1) as any
  const play = (posFrames: number, startUs: number) => ({ type: 'backing-control', trackId: 't1', op: 'transport', action: 'play', playing: true, posFrames, startUs })

  it('estimates the pause position from server time only: pos + max(0, elapsed − 1 s) × 48 frames/ms, clamped', () => {
    const cases: [number, number, number][] = [
      // [지난 시간 ms, 재생 위치, 기대 위치]
      [0, 1000, 1000],
      [999, 1000, 1000], // 시작 여유(1초) 안: 아직 소리가 나기 전
      [1000, 1000, 1000],
      [1500, 1000, 1000 + 500 * 48],
      [11_000, 0, 10_000 * 48],
      [3_600_000, 0, track.durationFrames], // 곡 길이에서 자른다
    ]
    for (const [elapsed, pos, want] of cases) {
      const { backing, a, b, clock } = setup()
      // startUs는 터무니없는 값: 서버가 위치 계산에 쓰면 결과가 달라진다
      backing.control(a.conn.ws, a, 'r', play(pos, Number.MAX_SAFE_INTEGER))
      assert.equal(last(b).transport.startUs, Number.MAX_SAFE_INTEGER, '중계는 그대로')
      clock.now += elapsed
      backing.onEngineDown('r', 'a')
      const s = last(b)
      assert.deepEqual(s.transport, { playing: false, posFrames: want, startUs: null, refPeerId: null }, `elapsed ${elapsed}`)
      assert.deepEqual([s.by.clientId, s.by.nickname, s.by.action, s.by.reason, s.by.at], ['a', 'N-a', 'ref-lost', 'left', clock.now])
      assert.equal(s.seq, 3)
      // 이미 멈췄으니 다시 불러도 그대로
      backing.onEngineDown('r', 'a')
      backing.onMemberLeft('r', 'a')
      assert.equal(last(b).seq, 3)
    }
  })

  it('a seek while playing restarts the estimate from the seek', () => {
    const { backing, a, b, clock } = setup()
    backing.control(a.conn.ws, a, 'r', play(0, 1))
    clock.now += 30_000
    backing.control(b.conn.ws, b, 'r', { ...play(96_000, 2), action: 'seek' })
    clock.now += 3000
    backing.onEngineDown('r', 'a') // 기준은 이제 b다
    assert.equal(last(a).transport.playing, true)
    backing.onDescriptor(b, 'r', true)
    assert.deepEqual(last(a).transport, { playing: false, posFrames: 96_000 + 2000 * 48, startUs: null, refPeerId: null })
    assert.equal(last(a).by.reason, 'engine-restart')
  })

  it('picks, among one user’s engine-on performer connections, the one that sent native-descriptor last', () => {
    const { reg, backing, a, b } = setup()
    // 같은 사용자의 연결 둘(실제 서버는 한 방에서 옛 연결을 내보내지만, 판정은 그 전제에 기대지 않는다)
    const a2 = fakeClient('a2', { userId: 'ua', isPerforming: true, nativeActive: true, nativeSsrc: 3 })
    const a3 = fakeClient('a3', { userId: 'ua', isPerforming: false, nativeActive: true }) // 관람 탭
    seat(reg, 'r', a2, a3)
    backing.onDescriptor(a2, 'r', false)
    backing.onDescriptor(a, 'r', false)
    const t2 = { ...track, trackId: 't2' }
    assert.equal(backing.commitLoad('r', 'ua', t2, { kind: 'stems', separationId: 's', ownerUserId: 'ua', bytes: { mix: 1 } }), true)
    assert.equal(last(b).by.clientId, 'a', '가장 최근에 descriptor를 보낸 연결')
    backing.onDescriptor(a2, 'r', false)
    assert.equal(backing.commitLoad('r', 'ua', { ...track, trackId: 't3' }, { kind: 'stems', separationId: 's', ownerUserId: 'ua', bytes: { mix: 1 } }), true)
    assert.equal(last(b).by.clientId, 'a2')
    assert.equal(sentTo(a3).filter(m => m.type === 'backing-state').length, 0, '연주자가 아닌 연결에는 보내지 않는다')
    // 엔진을 켠 연주자 연결이 없으면 걸 수 없다
    a.native.active = false
    a2.perform.isPerforming = false
    assert.equal(backing.canLoad('r', 'ua'), false)
    assert.equal(backing.isRoomPerformer('r', 'ua'), true)
    assert.equal(backing.commitLoad('r', 'ua', track, { kind: 'upload', key: 'k', bytes: 1 }), false)
    assert.equal(backing.canLoad('other-room', 'ub'), false)
  })

  it('commitLoad deletes the replaced upload through the injected function only, and survives a failing delete', async () => {
    const { backing, deleted } = setup()
    backing.commitLoad('r', 'ub', { ...track, trackId: 't2' }, { kind: 'stems', separationId: 's', ownerUserId: 'ub', bytes: { mix: 1 } })
    backing.commitLoad('r', 'ub', { ...track, trackId: 't3' }, { kind: 'upload', key: 'env/boot/r/t3/mix.ogg', bytes: 1 })
    backing.onRoomEmpty('r')
    await sleep(5)
    assert.deepEqual(deleted, ['env/boot/r/t1/mix.ogg', 'env/boot/r/t3/mix.ogg'], '기록 곡은 지우지 않는다')
    assert.equal(backing.current('r'), null)
    assert.deepEqual(backing.referencedUploadKeys(), [])

    const reg = createRegistry()
    const failing = createBacking(reg, { deleteRoomTrack: async () => { throw new Error('down') } })
    const c = fakeClient('c', { userId: 'uc', isPerforming: true, nativeActive: true })
    seat(reg, 'r', c)
    failing.commitLoad('r', 'uc', track, { kind: 'upload', key: 'k1', bytes: 1 })
    failing.commitLoad('r', 'uc', { ...track, trackId: 't2' }, { kind: 'upload', key: 'k2', bytes: 1 })
    await sleep(5)
    assert.equal(failing.current('r')!.track.trackId, 't2')
    // 삭제 함수가 없는 서버(저장소 미설정)도 그대로 돈다
    const none = createBacking(reg, {})
    none.commitLoad('r', 'uc', track, { kind: 'upload', key: 'k1', bytes: 1 })
    none.onRoomEmpty('r')
  })
})

describe('rejectReason (P2-11)', () => {
  const FALLBACK = '기본 문구'
  it('reject-perform·reject-instrument-change 공통 규칙: trim, 200자, 빈 사유는 기본 문구', () => {
    assert.equal(rejectReason(undefined, FALLBACK), FALLBACK)
    assert.equal(rejectReason(42, FALLBACK), FALLBACK)
    assert.equal(rejectReason('', FALLBACK), FALLBACK)
    assert.equal(rejectReason('   ', FALLBACK), FALLBACK)
    assert.equal(rejectReason('  다음 곡에  ', FALLBACK), '다음 곡에')
    assert.equal(rejectReason(' ' + 'a'.repeat(300), FALLBACK), 'a'.repeat(200))
  })

  it('200 경계에 걸린 이모지(서로게이트 쌍)는 반쪽을 남기지 않고 통째로 뺀다', () => {
    assert.equal(rejectReason('a'.repeat(199) + '🎸b', FALLBACK), 'a'.repeat(199))
    // 경계 안에 다 들어가면 그대로
    assert.equal(rejectReason('a'.repeat(198) + '🎸b', FALLBACK), 'a'.repeat(198) + '🎸')
  })

  it('truncateCodePoints: 짧으면 그대로, 쌍 사이를 자르지 않는다', () => {
    assert.equal(truncateCodePoints('🎸🥁', 10), '🎸🥁')
    assert.equal(truncateCodePoints('🎸🥁', 4), '🎸🥁')
    assert.equal(truncateCodePoints('🎸🥁', 3), '🎸')
    assert.equal(truncateCodePoints('🎸🥁', 2), '🎸')
    assert.equal(truncateCodePoints('🎸🥁', 1), '')
    assert.equal(truncateCodePoints('abc', 2), 'ab')
  })
})

describe('TokenBucket.resize (relay bucket sized by room)', () => {
  it('credits growth at once, trims on shrink, and keeps the rate in between', () => {
    const b = new TokenBucket(2, 0)
    assert.ok(b.take() && b.take() && !b.take())
    b.resize(5, 0) // 3명 몫이 늘었다 → 바로 3개
    assert.ok(b.take() && b.take() && b.take() && !b.take())
    b.resize(5, 0) // 같은 크기: 아무것도 안 함
    assert.ok(!b.take())
    const full = new TokenBucket(10, 0)
    full.resize(3, 0) // 줄면 남은 토큰을 새 크기로 자른다
    assert.ok(full.take() && full.take() && full.take() && !full.take())
  })
})

describe('relay bucket farming (#215 review M1)', () => {
  it('room members leaving and rejoining do not refill the broadcaster bucket; only the first growth past its peak adds tokens', () => {
    const host = fakeClient('h', { roomId: 'r', isHost: true })
    host.conn.relayBucket = new TokenBucket(DEFAULT_LIMITS.relayMsgBurst, 0)
    const limits = { ...DEFAULT_LIMITS, relayMsgPerSec: 0, relayMsgPerSecPerPeer: 0 } // 시간 충전 없이 토큰 수만 본다
    let size = 15
    const reg = { roomSize: () => size }
    const drain = () => { let n = 0; while (takeRelayMessage(host, reg, limits)) n++; return n }
    // 관람자 14명이 처음 몰림: 기본 40 + 14 × 20 = 320 버스트(새 연결 몫)
    assert.equal(drain(), DEFAULT_LIMITS.relayMsgBurst + 14 * DEFAULT_LIMITS.relayMsgBurstPerPeer)
    // 전원 퇴장 → 다시 입장: 이미 가진 적 있는 용량이라 토큰을 더 받지 못한다(리뷰 재현: 순환마다 370개)
    size = 1
    assert.equal(drain(), 0)
    size = 15
    assert.equal(drain(), 0)
    // 정원을 처음 넘게 커지면 그 몫만
    size = 17
    assert.equal(drain(), 2 * DEFAULT_LIMITS.relayMsgBurstPerPeer)
  })

  it('a viewer keeps the base budget regardless of room size', () => {
    const viewer = fakeClient('v', { roomId: 'r' })
    viewer.conn.relayBucket = new TokenBucket(DEFAULT_LIMITS.relayMsgBurst, 0)
    const limits = { ...DEFAULT_LIMITS, relayMsgPerSec: 0 }
    let n = 0
    while (takeRelayMessage(viewer, { roomSize: () => 20 }, limits)) n++
    assert.equal(n, DEFAULT_LIMITS.relayMsgBurst)
  })
})

describe('start-performing resend vs demote race (#225 review M-1)', () => {
  /**
   * 승인 악기와 다른 악기로 보낸 연주 중 재전송은 방 정보를 조회한다(instrumentForStart). 그 조회를 막아 두고 그 사이 방장이 내린다.
   * 방장 확인(requireHost)은 막히지 않는 별도 roomMeta로 해서 내리기가 먼저 끝나게 한다.
   */
  function raceRoom(freeJoin: boolean) {
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const meta = { hostId: 'uh', freeJoin }
    const gated: WsDeps = { hasBackend: true, verifyToken: async () => null, fetchRoomMeta: async () => { await gate; return meta }, updateParticipants: async () => {} }
    const open: WsDeps = { ...gated, fetchRoomMeta: async () => meta }
    const registry = createRegistry()
    const hostMeta = createRoomMeta(open, false)
    const performers = createPerformers(createRoomMeta(gated, false), false)
    const svc: DemoteSvc & StartPerformingSvc = {
      registry,
      roomMeta: hostMeta,
      requests: createRequests(),
      performers,
      nativeSession: createNativeSession(registry, {}),
      metronome: createMetronome(registry, hostMeta, open, DEFAULT_LIMITS),
      backing: createBacking(registry, open),
      paMix: createPaMix(registry, hostMeta, open, DEFAULT_LIMITS, false),
      limits: DEFAULT_LIMITS,
      insecureDevMode: false,
    }
    const host = fakeClient('h', { userId: 'uh', isHost: true })
    const p = fakeClient('p', { userId: 'up', isPerforming: true, instrument: 'bass', nativeActive: true, nativeSsrc: 2 })
    const q = fakeClient('q', { userId: 'uq', isPerforming: true, instrument: 'keys' })
    seat(registry, 'r', host, p, q)
    performers.setApproval('r', 'up', null, 'bass')
    const ctx = <S>(c: Client): Ctx<S> => ({ ws: c.conn.ws, ip: c.conn.ip, client: c, id: c.id, svc: svc as unknown as S })
    return { svc, host, p, q, release, ctx }
  }

  for (const freeJoin of [false, true]) {
    it(`a demote during the lookup is not undone by the resend (${freeJoin ? 'free_join' : 'approval room'})`, async () => {
      const { host, p, q, release, ctx } = raceRoom(freeJoin)
      const start = handleStartPerforming(ctx<StartPerformingSvc>(p), { type: 'start-performing', instrument: 'drums' })
      await sleep(10)
      await handleDemotePerformer(ctx<DemoteSvc>(host), { type: 'demote-performer', targetId: 'p' })
      assert.equal(p.perform.isPerforming, false)
      sentTo(q).length = 0
      release()
      await start
      assert.equal(p.perform.isPerforming, false, 'no ghost performer')
      assert.equal(p.perform.instrument, undefined)
      assert.deepEqual(sentTo(q), [], 'no performer-updated(true) after the demote')
      assert.ok(!sentTo(p).some(m => m.type === 'error'))
    })
  }

  it('without a demote the resend still completes after the lookup', async () => {
    const { p, q, release, ctx } = raceRoom(false)
    const start = handleStartPerforming(ctx<StartPerformingSvc>(p), { type: 'start-performing', instrument: 'drums' })
    release()
    await start
    assert.equal(p.perform.isPerforming, true)
    assert.equal(p.perform.instrument, 'bass', 'approved instrument kept')
    assert.equal(sentTo(q).at(-1)?.instrument, 'bass')
  })
})
