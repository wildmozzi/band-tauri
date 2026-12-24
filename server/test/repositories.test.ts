/**
 * P3-5: repository 단위 테스트 (Supabase 클라이언트 목)
 * - 쿼리 모양(테이블·필터·RPC 인자), 행 → 도메인 변환, 에러 코드 → repository 에러 변환
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createRoomRepository } from '../src/repositories/roomRepository'
import { createPaMixRepository } from '../src/repositories/paMixRepository'
import { createSupabaseSubscriptionRepository } from '../src/repositories/subscriptionRepository'
import { createStemSeparationRepository } from '../src/repositories/stemSeparationRepository'
import { ConflictError, RepositoryError, StoreUnavailableError, toRepositoryError } from '../src/repositories/errors'
import { StemSeparationService } from '../src/services/stemSeparationService'
import { ServiceError } from '../src/services/errors'
import { memoryStorage } from './fakes/memoryStorage'

type Result = { data: unknown; error: { message: string; code?: string } | null }

/**
 * 체이닝 가능한 Supabase 목. 모든 호출을 [메서드, 인자] 로 기록하고 await 시 respond(호출 기록)를 돌려준다.
 */
function mockSupabase(respond: (calls: [string, unknown[]][]) => Result) {
  const log: [string, unknown[]][][] = []
  const chain = (calls: [string, unknown[]][]): any =>
    new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === 'then') {
          const r = respond(calls)
          return (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(r).then(res, rej)
        }
        return (...args: unknown[]) => {
          const next: [string, unknown[]][] = [...calls, [String(prop), args]]
          if (calls.length === 0) log.push(next)
          else log[log.length - 1] = next
          return chain(next)
        }
      },
    })
  return { client: chain([]) as any, log }
}

const ok = (data: unknown): Result => ({ data, error: null })
const err = (message: string, code?: string): Result => ({ data: null, error: { message, code } })

const SUB_ROW = {
  id: 's1', user_id: 'u1', plan_type: 'pro', status: 'active',
  start_date: '2026-11-01T00:00:00+00:00', end_date: '2026-12-01T00:00:00+00:00',
  payment_key: 'pk1', amount: 6900, created_at: '2026-11-01T00:00:00+00:00', updated_at: '2026-11-01T00:00:00+00:00',
}

describe('paMixRepository (P2-30)', () => {
  const MIX = { v: 1 as const, master: { gain: 2 }, channels: { u1: { gain: 0.5, pan: -1, muted: true } } }
  it('find reads the mix column of the room row; no row → null', async () => {
    const m = mockSupabase(() => ok({ mix: MIX }))
    assert.deepEqual(await createPaMixRepository(m.client).find('r1'), MIX)
    assert.deepEqual(m.log[0], [['from', ['room_pa_mix']], ['select', ['mix']], ['eq', ['room_id', 'r1']], ['maybeSingle', []]])
    assert.equal(await createPaMixRepository(mockSupabase(() => ok(null)).client).find('r1'), null)
  })
  it('upsert overwrites the room row and records who changed it', async () => {
    const m = mockSupabase(() => ok(null))
    await createPaMixRepository(m.client).upsert('r1', MIX, 'u9')
    const [from, upsert] = m.log[0]
    assert.deepEqual(from, ['from', ['room_pa_mix']])
    const [row, options] = upsert[1] as [Record<string, unknown>, unknown]
    assert.deepEqual({ ...row, updated_at: '' }, { room_id: 'r1', mix: MIX, updated_by: 'u9', updated_at: '' })
    assert.ok(!Number.isNaN(Date.parse(row.updated_at as string)))
    assert.deepEqual(options, { onConflict: 'room_id' })
  })
  it('before migration 017 (table missing) → StoreUnavailableError; other failures → RepositoryError, never "no row"', async () => {
    for (const code of ['42P01', 'PGRST205']) {
      const repo = createPaMixRepository(mockSupabase(() => err('no table', code)).client)
      await assert.rejects(repo.find('r1'), StoreUnavailableError)
      await assert.rejects(repo.upsert('r1', MIX, null), StoreUnavailableError)
    }
    const down = createPaMixRepository(mockSupabase(() => err('timeout', '57014')).client)
    await assert.rejects(down.find('r1'), (e: unknown) => e instanceof RepositoryError && !(e instanceof StoreUnavailableError))
    await assert.rejects(down.upsert('r1', MIX, null), (e: unknown) => e instanceof RepositoryError && !(e instanceof StoreUnavailableError))
  })
})

describe('toRepositoryError', () => {
  it('maps missing table/function codes to StoreUnavailableError and 23505 to ConflictError', () => {
    for (const code of ['42P01', '42883', 'PGRST202', 'PGRST205']) {
      assert.ok(toRepositoryError({ message: 'x', code }, 'ctx') instanceof StoreUnavailableError, code)
    }
    assert.ok(toRepositoryError({ message: 'x', code: '23505' }, 'ctx') instanceof ConflictError)
    const other = toRepositoryError({ message: 'x', code: '57014' }, 'ctx')
    assert.ok(other instanceof RepositoryError && !(other instanceof StoreUnavailableError))
  })
})

describe('roomRepository', () => {
  it('findMeta maps host_id/free_join/is_private/max_participants + password hash (free_join defaults to true)', async () => {
    const m = mockSupabase((calls) => calls[0][1][0] === 'room_secrets' ? ok({ password_hash: 'scrypt$h' }) : ok({ host_id: 'h', free_join: null, is_private: true, has_password: true, max_participants: 4 }))
    assert.deepEqual(await createRoomRepository(m.client).findMeta('r1'), { hostId: 'h', freeJoin: true, isPrivate: true, hasPassword: true, passwordHash: 'scrypt$h', maxParticipants: 4 })
    assert.deepEqual(m.log[0], [['from', ['rooms']], ['select', ['host_id, free_join, is_private, has_password, max_participants']], ['eq', ['id', 'r1']], ['maybeSingle', []]])
    assert.deepEqual(m.log[1], [['from', ['room_secrets']], ['select', ['password_hash']], ['eq', ['room_id', 'r1']], ['maybeSingle', []]])
  })
  it('findMeta before migration 008: falls back without is_private, treats missing room_secrets as no password', async () => {
    const m = mockSupabase((calls) => {
      if (calls[0][1][0] === 'room_secrets') return err('no table', 'PGRST205')
      return calls[1][1][0] === 'host_id, free_join, is_private, has_password, max_participants' ? err('no column', '42703') : ok({ host_id: 'h', free_join: false, max_participants: null })
    })
    assert.deepEqual(await createRoomRepository(m.client).findMeta('r1'), { hostId: 'h', freeJoin: false, isPrivate: false, hasPassword: false, passwordHash: null, maxParticipants: undefined })
  })
  it('findMeta ignores max_participants outside 2~20 (pre-013 rows) → server cap only; 1 → 2 (P3-10g)', async () => {
    for (const [raw, expected] of [[2, 2], [20, 20], [1, 2], [0, undefined], [-5, undefined], [21, undefined], [50, undefined], [7.5, undefined]] as const) {
      const m = mockSupabase((calls) => calls[0][1][0] === 'room_secrets' ? ok(null) : ok({ host_id: 'h', free_join: true, max_participants: raw }))
      assert.equal((await createRoomRepository(m.client).findMeta('r1'))?.maxParticipants, expected, `raw=${raw}`)
    }
  })
  it('setPasswordHash calls the transactional set_room_password RPC (review L2)', async () => {
    const m = mockSupabase(() => ok(null))
    const repo = createRoomRepository(m.client)
    await repo.setPasswordHash('r1', 'scrypt$h')
    await repo.setPasswordHash('r1', null)
    assert.deepEqual(m.log[0], [['rpc', ['set_room_password', { p_room_id: 'r1', p_hash: 'scrypt$h' }]]])
    assert.deepEqual(m.log[1], [['rpc', ['set_room_password', { p_room_id: 'r1', p_hash: null }]]])
    await assert.rejects(createRoomRepository(mockSupabase(() => err('nope', 'PGRST202')).client).setPasswordHash('r1', null), StoreUnavailableError)
  })
  const NEW_ROOM = {
    hostId: 'h', title: 't', description: null, genre: null, maxParticipants: 8, tags: [], freeJoin: true, isPrivate: false, instrumentSlots: [],
  }
  it('create inserts is_private/has_password (has_password=true for password rooms, review L1)', async () => {
    const m = mockSupabase(() => ok({ id: 'r1', host_id: 'h' }))
    await createRoomRepository(m.client).create(NEW_ROOM, { hasPassword: true })
    const insert = m.log[0].find(c => c[0] === 'insert')![1][0] as Record<string, unknown>
    assert.equal(insert.has_password, true)
    assert.equal(insert.is_private, false)
    assert.equal(insert.host_id, 'h')
  })
  it('create before migration 008: public rooms fall back to the old columns, private/password rooms → StoreUnavailable (review M3)', async () => {
    const respond = (calls: [string, unknown[]][]) => {
      const row = calls.find(c => c[0] === 'insert')![1][0] as Record<string, unknown>
      return 'is_private' in row ? err('no column', 'PGRST204') : ok({ id: 'r1', host_id: 'h' })
    }
    const m = mockSupabase(respond)
    assert.equal((await createRoomRepository(m.client).create(NEW_ROOM)).id, 'r1')
    assert.equal(m.log.length, 2)
    assert.ok(!('has_password' in (m.log[1].find(c => c[0] === 'insert')![1][0] as object)))
    await assert.rejects(createRoomRepository(mockSupabase(respond).client).create({ ...NEW_ROOM, isPrivate: true }), StoreUnavailableError)
    await assert.rejects(createRoomRepository(mockSupabase(respond).client).create(NEW_ROOM, { hasPassword: true }), StoreUnavailableError)
  })
  it('updateParticipantCount / resetAllParticipantCounts query shape', async () => {
    const m = mockSupabase(() => ok(null))
    const repo = createRoomRepository(m.client)
    await repo.updateParticipantCount('r1', 3)
    await repo.resetAllParticipantCounts()
    assert.deepEqual(m.log[0], [['from', ['rooms']], ['update', [{ current_participants: 3 }]], ['eq', ['id', 'r1']]])
    assert.deepEqual(m.log[1], [['from', ['rooms']], ['update', [{ current_participants: 0 }]], ['gt', ['current_participants', 0]]])
  })
})

describe('subscriptionRepository (Supabase)', () => {
  it('recordConfirmedPayment calls the transactional RPC and maps the row', async () => {
    const m = mockSupabase(() => ok(SUB_ROW))
    const sub = await createSupabaseSubscriptionRepository(m.client).recordConfirmedPayment({
      userId: 'u1', orderId: 'o1', paymentKey: 'pk1', planType: 'pro', amount: 6900, periodDays: 30,
    })
    assert.deepEqual(m.log[0], [['rpc', ['record_confirmed_payment', {
      p_user_id: 'u1', p_order_id: 'o1', p_payment_key: 'pk1', p_plan_type: 'pro', p_amount: 6900, p_period_days: 30,
    }]]])
    assert.equal(sub.planType, 'pro')
    assert.ok(sub.endDate instanceof Date)
    assert.equal(sub.endDate.toISOString(), '2026-12-01T00:00:00.000Z')
  })

  it('missing table (migration not applied) → StoreUnavailableError', async () => {
    const m = mockSupabase(() => err('Could not find the table public.subscriptions', 'PGRST205'))
    await assert.rejects(createSupabaseSubscriptionRepository(m.client).findActiveSubscription('u1', new Date()), StoreUnavailableError)
    const m2 = mockSupabase(() => err('function not found', 'PGRST202'))
    await assert.rejects(
      createSupabaseSubscriptionRepository(m2.client).recordConfirmedPayment({ userId: 'u', orderId: 'o', paymentKey: 'p', planType: 'pro', amount: 1, periodDays: 30 }),
      StoreUnavailableError,
    )
  })

  it('unique violation → ConflictError', async () => {
    const m = mockSupabase(() => err('duplicate key', '23505'))
    await assert.rejects(
      createSupabaseSubscriptionRepository(m.client).recordConfirmedPayment({ userId: 'u', orderId: 'o', paymentKey: 'p', planType: 'pro', amount: 1, periodDays: 30 }),
      ConflictError,
    )
  })

  it('findActiveSubscription filters by user, status, end_date and takes the latest', async () => {
    const now = new Date('2026-11-10T00:00:00Z')
    const m = mockSupabase(() => ok(SUB_ROW))
    const sub = await createSupabaseSubscriptionRepository(m.client).findActiveSubscription('u1', now)
    assert.equal(sub?.id, 's1')
    assert.deepEqual(m.log[0], [
      ['from', ['subscriptions']], ['select', ['*']], ['eq', ['user_id', 'u1']], ['eq', ['status', 'active']],
      ['gt', ['end_date', now.toISOString()]], ['order', ['created_at', { ascending: false }]], ['order', ['id', { ascending: false }]], ['limit', [1]], ['maybeSingle', []],
    ])
  })

  it('findPaymentsByKeyOrOrder uses two eq queries (no user input in .or filter) and dedupes', async () => {
    const row = { id: 'p1', user_id: 'u1', order_id: 'o1', payment_key: 'pk1', plan_type: 'pro', amount: 6900, status: 'confirmed', subscription_id: 's1' }
    const m = mockSupabase(() => ok([row]))
    const res = await createSupabaseSubscriptionRepository(m.client).findPaymentsByKeyOrOrder('pk1', 'o1')
    assert.equal(res.length, 1)
    assert.equal(res[0].subscriptionId, 's1')
    assert.ok(m.log.every(q => !q.some(([method]) => method === 'or')))
  })

  it('cancelSubscription calls the RPC and returns its boolean', async () => {
    const m = mockSupabase(() => ok(true))
    assert.equal(await createSupabaseSubscriptionRepository(m.client).cancelSubscription('s1', { paymentCancelled: true, reason: 'r' }), true)
    assert.deepEqual(m.log[0], [['rpc', ['cancel_subscription', { p_subscription_id: 's1', p_cancel_payment: true, p_reason: 'r' }]]])
  })

  it('cancelActiveSubscriptions calls the RPC with the user id only and maps the row', async () => {
    const m = mockSupabase(() => ok([{ cancelled_count: 2, remaining_active: 0 }]))
    assert.deepEqual(await createSupabaseSubscriptionRepository(m.client).cancelActiveSubscriptions('u1'), { cancelled: 2, remaining: 0 })
    assert.deepEqual(m.log[0], [['rpc', ['cancel_active_subscriptions', { p_user_id: 'u1' }]]])
  })

  it('cancelActiveSubscriptions: function missing (015 not applied / schema cache) → null, other errors still throw', async () => {
    for (const code of ['PGRST202', '42883']) {
      const m = mockSupabase(() => err('function not found', code))
      assert.equal(await createSupabaseSubscriptionRepository(m.client).cancelActiveSubscriptions('u1'), null)
    }
    // 테이블이 없는 것(007 전)은 여전히 저장소 장애다
    const noTable = mockSupabase(() => err('relation "public.subscriptions" does not exist', '42P01'))
    await assert.rejects(createSupabaseSubscriptionRepository(noTable.client).cancelActiveSubscriptions('u1'), StoreUnavailableError)
    const other = mockSupabase(() => err('connection reset', '08006'))
    await assert.rejects(createSupabaseSubscriptionRepository(other.client).cancelActiveSubscriptions('u1'), /connection reset/)
  })

  it('pending payments: insert / delete only pending / list oldest first; duplicate → ConflictError', async () => {
    const before = new Date('2026-11-10T00:00:00Z')
    const row = { id: 'p1', user_id: 'u1', order_id: 'o1', payment_key: 'pk1', plan_type: 'pro', amount: 6900, status: 'pending', subscription_id: null, created_at: '2026-11-09T00:00:00+00:00', updated_at: '2026-11-09T00:00:00+00:00' }
    const m = mockSupabase((calls) => (calls.some(([c]) => c === 'select') ? ok([row]) : ok(null)))
    const repo = createSupabaseSubscriptionRepository(m.client)
    await repo.createPendingPayment({ userId: 'u1', orderId: 'o1', paymentKey: 'pk1', planType: 'pro', amount: 6900 })
    await repo.deletePendingPayment('o1')
    const list = await repo.listPendingPayments(before, 10)
    assert.deepEqual(m.log[0], [['from', ['payments']], ['insert', [{ user_id: 'u1', order_id: 'o1', payment_key: 'pk1', plan_type: 'pro', amount: 6900, status: 'pending' }]]])
    assert.deepEqual(m.log[1], [['from', ['payments']], ['delete', []], ['eq', ['order_id', 'o1']], ['eq', ['status', 'pending']]])
    assert.deepEqual(m.log[2], [['from', ['payments']], ['select', ['*']], ['eq', ['status', 'pending']], ['lt', ['created_at', before.toISOString()]], ['order', ['updated_at', { ascending: true }]], ['limit', [10]]])
    assert.equal(list[0].status, 'pending')
    assert.ok(list[0].createdAt instanceof Date)

    await repo.touchPendingPayment('o1', before)
    await repo.markPaymentForManualReview('o1', before)
    assert.deepEqual(m.log[3], [['from', ['payments']], ['update', [{ updated_at: before.toISOString() }]], ['eq', ['order_id', 'o1']], ['eq', ['status', 'pending']]])
    assert.deepEqual(m.log[4], [['from', ['payments']], ['update', [{ status: 'manual_review', updated_at: before.toISOString() }]], ['eq', ['order_id', 'o1']], ['eq', ['status', 'pending']]])

    const dup = mockSupabase(() => err('duplicate key value', '23505'))
    await assert.rejects(createSupabaseSubscriptionRepository(dup.client).createPendingPayment({ userId: 'u1', orderId: 'o1', paymentKey: 'pk1', planType: 'pro', amount: 6900 }), ConflictError)
  })

  it('expireDueSubscriptions returns the number of updated rows', async () => {
    const m = mockSupabase(() => ok([{ id: 'a' }, { id: 'b' }]))
    assert.equal(await createSupabaseSubscriptionRepository(m.client).expireDueSubscriptions(new Date()), 2)
  })
})

describe('stemSeparationRepository', () => {
  it('findActiveFilenamesByPrefix scopes to user (or anonymous)', async () => {
    const now = new Date('2026-11-10T00:00:00Z')
    const m = mockSupabase(() => ok([{ original_filename: 'a.mp3' }]))
    const repo = createStemSeparationRepository(m.client)
    assert.deepEqual(await repo.findActiveFilenamesByPrefix('u1', 'a', now), ['a.mp3'])
    await repo.findActiveFilenamesByPrefix(null, 'a', now)
    assert.deepEqual(m.log[0].at(-1), ['eq', ['user_id', 'u1']])
    assert.deepEqual(m.log[1].at(-1), ['is', ['user_id', null]])
  })
  it('listCompletedByUser throws a RepositoryError (the route answers a fixed message)', async () => {
    const m = mockSupabase(() => err('raw message'))
    await assert.rejects(createStemSeparationRepository(m.client).listCompletedByUser('u1', new Date(), 50),
      (e: unknown) => e instanceof RepositoryError && /raw message/.test((e as Error).message))
  })
  it('findById: no row is null, a malformed id is null, any other DB error throws (PR #357 M1)', async () => {
    assert.equal(await createStemSeparationRepository(mockSupabase(() => ok(null)).client).findById('x'), null)
    assert.equal(await createStemSeparationRepository(mockSupabase(() => err('bad uuid', '22P02')).client).findById('x'), null)
    const found = mockSupabase(() => ok({ id: 'id1' }))
    assert.deepEqual(await createStemSeparationRepository(found.client).findById('id1'), { id: 'id1' })
    assert.deepEqual(found.log[0].at(-1), ['maybeSingle', []])
    await assert.rejects(createStemSeparationRepository(mockSupabase(() => err('connection timeout', '57014')).client).findById('id1'),
      (e: unknown) => e instanceof RepositoryError)
  })
})

describe('StemSeparationService (repository mocks)', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: 'id1', user_id: 'u1', original_filename: 'a.mp3', original_file_size: 1, storage_folder: 'u1/id1',
    vocals_url: null, drums_url: null, bass_url: null, piano_url: null, guitar_url: null, other_url: null, status: 'completed', ...over,
  })
  function repos(opts: { found?: ReturnType<typeof row> | null; removeFails?: boolean; existing?: string[] } = {}) {
    const removed: string[][] = []
    const deleted: string[] = []
    const separations = {
      findActiveFilenamesByPrefix: async () => opts.existing ?? [],
      insert: async () => {},
      listCompletedByUser: async () => [],
      findById: async () => (opts.found === undefined ? row() : opts.found),
      deleteById: async (id: string) => { deleted.push(id) },
      listExpired: async () => [],
      deleteByIds: async () => {},
    }
    const mem = memoryStorage('audio-stems')
    const storage = {
      ...mem.adapter,
      delete: async (paths: string[]) => { removed.push(paths); if (opts.removeFails) throw new RepositoryError('rm failed') },
    }
    return { repos: { separations, storage }, removed, deleted }
  }

  it('deleteSeparation: 404 missing, 403 other owner, 500 storage failure keeps the row', async () => {
    await assert.rejects(new StemSeparationService(repos({ found: null }).repos).deleteSeparation('u1', 'id1'),
      (e: unknown) => e instanceof ServiceError && e.status === 404)
    await assert.rejects(new StemSeparationService(repos({ found: row({ user_id: 'u2' }) }).repos).deleteSeparation('u1', 'id1'),
      (e: unknown) => e instanceof ServiceError && e.status === 403)
    const failing = repos({ removeFails: true })
    await assert.rejects(new StemSeparationService(failing.repos).deleteSeparation('u1', 'id1'),
      (e: unknown) => e instanceof ServiceError && e.status === 500)
    assert.deepEqual(failing.deleted, [])
  })

  it('deleteSeparation removes .ogg and .wav then the row', async () => {
    const r = repos()
    await new StemSeparationService(r.repos).deleteSeparation('u1', 'id1')
    assert.ok(r.removed[0].includes('u1/id1/vocals.ogg') && r.removed[0].includes('u1/id1/vocals.wav'))
    assert.deepEqual(r.deleted, ['id1'])
  })

  it('resolveRecordFilename numbers duplicates', async () => {
    const svc = new StemSeparationService(repos({ existing: ['song.mp3', 'song (2).mp3', 'songbook.mp3'] }).repos)
    assert.equal(await svc.resolveRecordFilename('u1', 'song.mp3'), 'song (3).mp3')
    assert.equal(await new StemSeparationService(repos().repos).resolveRecordFilename('u1', 'song.mp3'), 'song.mp3')
  })

  it('discardUploaded retries once, then logs the orphan folder instead of throwing (PR #357 L4)', async () => {
    let calls = 0
    const flaky = repos()
    const okOnSecond = { ...flaky.repos, storage: { ...flaky.repos.storage, delete: async () => { if (calls++ === 0) throw new Error('blip') } } }
    assert.equal(await new StemSeparationService(okOnSecond).discardUploaded('u1/id1'), true)
    assert.equal(calls, 2)

    const down = repos({ removeFails: true })
    const errors: string[] = []
    const realError = console.error
    console.error = (...a: unknown[]) => { errors.push(a.map(String).join(' ')) }
    try {
      assert.equal(await new StemSeparationService(down.repos).discardUploaded('u1/id1'), false)
    } finally {
      console.error = realError
    }
    assert.equal(down.removed.length, 2, 'tried twice')
    assert.ok(errors.some(l => l.includes('audio-stems/u1/id1')), 'the orphan folder is logged')
  })

  it('unconfigured service reports unavailable', () => {
    assert.equal(new StemSeparationService(null).available, false)
  })
})
