/**
 * docs/migrations/015_single_active_subscription.sql — 사용자당 활성 구독 하나 (PR #288 리뷰 H-1)
 *
 * 실제 Postgres(PGlite)에서 실행한다:
 *   1) SQL: 007만 있는 DB에서 버그 재현(Standard → Pro = 활성 2개) → 015 실행(2회, 재실행 안전) →
 *      기존 중복 정리·대체·멱등·롤백·유니크 인덱스·전부 해지·권한·search_path
 *   2) 서버(라우트 → 서비스 → repository)를 두 DB 모양에 붙인다: "007만(015 전)"과 "015 적용".
 *      배포 순서가 무관하다는 주장의 근거 — 새 서버는 두 모양 모두에서 무료로 내리면 실제로 무료가 된다.
 *
 * PGlite는 연결이 하나라 "두 트랜잭션이 진짜로 겹치는" 경쟁은 실행하지 못한다. 여기서 실행하는 것은
 * 두 승인을 동시에 보냈을 때의 최종 상태와 유니크 인덱스(둘째 활성 행 거부)다. advisory lock의 직렬화는
 * 읽기로 확인했고, 두 세션으로 재현하는 SQL은 docs/migrations/README.md "015"에 있다.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'fs'
import { join } from 'path'
import type { Server } from 'http'
import { PGlite } from '@electric-sql/pglite'
import { createSupabaseSubscriptionRepository } from '../src/repositories/subscriptionRepository'
import { SubscriptionService, type PaymentGateway } from '../src/services/subscriptionService'
import { PaymentOrderService } from '../src/services/paymentOrderService'
import { MemoryPaymentOrderRepository } from './fakes/memoryPaymentOrderRepository'
import { pgliteSupabase } from './fakes/pgliteSupabase'
import { bearer, testVerifier } from './helpers'

const DIR = join(__dirname, '..', '..', 'docs', 'migrations')
const M007 = readFileSync(join(DIR, '007_subscriptions.sql'), 'utf8')
const M015 = readFileSync(join(DIR, '015_single_active_subscription.sql'), 'utf8')

const uid = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const [U1, U2, U3, U4, U5, U6, U7, U8, U9] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(uid)

/** Supabase 흉내: 역할, auth.users, public의 새 함수·테이블에 anon/authenticated 기본 권한 */
const STUB = `
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE SCHEMA auth;
  CREATE TABLE auth.users (id UUID PRIMARY KEY);
  CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS
    $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
  GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  INSERT INTO auth.users (id) VALUES ${[U1, U2, U3, U4, U5, U6, U7, U8, U9].map(u => `('${u}')`).join(', ')};
`

async function newDb(): Promise<PGlite> {
  const db = new PGlite()
  await db.exec(STUB)
  await db.exec(M007)
  return db
}

type Role = 'anon' | 'authenticated' | 'service_role'
async function as<T>(db: PGlite, role: Role, sql: string, params: unknown[] = []) {
  await db.exec(`SET ROLE ${role}`)
  try {
    return await db.query<T>(sql, params)
  } finally {
    await db.exec('RESET ROLE')
  }
}

interface SubRow { id: string; user_id: string; plan_type: string; status: string; cancelled_at: Date | null; start_date: Date; end_date: Date; updated_at: Date }

const record = async (db: PGlite, user: string, order: string, key: string, plan = 'pro', amount = 6900) =>
  (await as<SubRow>(db, 'service_role', 'SELECT * FROM public.record_confirmed_payment($1, $2, $3, $4, $5, 30)', [user, order, key, plan, amount])).rows[0]

const subsOf = async (db: PGlite, user: string) =>
  (await db.query<SubRow>('SELECT * FROM public.subscriptions WHERE user_id = $1 ORDER BY created_at, id', [user])).rows

const activeCount = async (db: PGlite, user: string) =>
  Number((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.subscriptions WHERE user_id = $1 AND status = 'active'`, [user])).rows[0].n)

const paymentStatus = async (db: PGlite, order: string) =>
  (await db.query<{ status: string }>('SELECT status FROM public.payments WHERE order_id = $1', [order])).rows[0]?.status

/** 구독 행을 직접 넣는다 (기간이 지난 active 같은, 함수로는 못 만드는 상태용) */
const rawSub = async (db: PGlite, user: string, plan: string, startOffset: string, endOffset: string) =>
  (await db.query<{ id: string }>(
    `INSERT INTO public.subscriptions (user_id, plan_type, status, amount, start_date, end_date, created_at)
     VALUES ($1, $2, 'active', 2900, NOW() + $3::interval, NOW() + $4::interval, NOW() + $3::interval) RETURNING id`,
    [user, plan, startOffset, endOffset])).rows[0].id

/**
 * 파일 머리 주석의 SQL 블록을 그대로 꺼낸다(문서와 시험이 어긋나지 않게).
 * `marker`가 든 줄 다음부터 `prefix`로 시작하는 줄을 모아 prefix를 떼어 낸다.
 */
function headerSql(marker: string, prefix: string): string {
  const lines = M015.split(/\r?\n/)
  const at = lines.findIndex(l => l.includes(marker))
  assert.ok(at >= 0, `015 header has "${marker}"`)
  const out: string[] = []
  for (const l of lines.slice(at + 1)) {
    if (!l.startsWith(prefix)) break
    out.push(l.slice(prefix.length))
  }
  assert.ok(out.length > 0, `015 header has SQL after "${marker}"`)
  return out.join('\n')
}

async function rejectsCode(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (e: any) => e?.code === code)
}

describe('migration 015 SQL on real Postgres (PGlite)', () => {
  let db: PGlite
  let notices: string[] = []
  /** 015 전에 만든 상태 */
  let u1Standard: SubRow, u1Pro: SubRow, u3Only: SubRow
  let u2Stale = '', u2Valid = ''

  before(async () => {
    db = await newDb()
    // --- 015 전(007 함수): 버그가 만드는 상태를 그대로 만든다 ---
    u1Standard = await record(db, U1, 'o-u1-std', 'pk-u1-std', 'standard', 2900)
    await db.exec(`UPDATE public.subscriptions SET created_at = created_at - interval '1 hour', start_date = start_date - interval '1 hour'`)
    u1Pro = await record(db, U1, 'o-u1-pro', 'pk-u1-pro', 'pro', 6900)
    // U2: 기간이 지났는데 아직 active인 것(더 나중에 만든 것처럼) + 기간이 남은 것 → 남은 것을 살려야 한다
    u2Valid = await rawSub(db, U2, 'standard', '-2 days', '28 days')
    u2Stale = await rawSub(db, U2, 'pro', '-1 day', '-1 hour')
    u3Only = await record(db, U3, 'o-u3', 'pk-u3', 'standard', 2900)
  })

  after(async () => { await db?.close() })

  it('the bug, on the 007 function: Standard → Pro leaves two active subscriptions', async () => {
    assert.equal(await activeCount(db, U1), 2)
    // 007의 무료로 내리기 경로: 최신 1개만 해지된다 → 예전 유료 구독이 남는다 (되돌려 놓는다: 아래 정리 시험용)
    const before015 = await subsOf(db, U1)
    assert.deepEqual(before015.map(s => [s.plan_type, s.status]), [['standard', 'active'], ['pro', 'active']])
  })

  it('applying 015 repairs existing duplicates: keeps the newest still-valid one, ends the rest, prints counts', async () => {
    const u3Before = (await subsOf(db, U3))[0]
    const onNotice = (n: { message?: string }) => { if (n.message) notices.push(n.message) }
    await db.exec(M015, { onNotice })

    const u1 = await subsOf(db, U1)
    assert.deepEqual(u1.map(s => [s.id, s.status]), [[u1Standard.id, 'cancelled'], [u1Pro.id, 'active']])
    assert.ok(u1[0].cancelled_at instanceof Date, 'superseded subscription has cancelled_at')
    assert.equal(u1[1].cancelled_at, null)

    const u2 = await subsOf(db, U2)
    assert.equal(u2.find(s => s.id === u2Valid)?.status, 'active', 'the still-valid one survives even though the stale one is newer')
    assert.equal(u2.find(s => s.id === u2Stale)?.status, 'expired')
    assert.equal(u2.find(s => s.id === u2Stale)?.cancelled_at, null)

    // 중복이 없던 사용자는 한 글자도 바뀌지 않는다
    assert.deepEqual((await subsOf(db, U3))[0], u3Before)
    assert.equal(u3Before.id, u3Only.id)
    // 결제는 환불된 것이 아니므로 confirmed 그대로
    assert.equal(await paymentStatus(db, 'o-u1-std'), 'confirmed')
    assert.equal(await paymentStatus(db, 'o-u1-pro'), 'confirmed')

    const line = notices.find(m => m.includes('활성 구독이 2개 이상이던 사용자'))
    assert.ok(line, `repair notice printed (got: ${notices.join(' | ')})`)
    assert.match(line!, /사용자 2명 — 끝낸 구독 2건\(cancelled 1, expired 1\), 정리 뒤 중복 사용자 0명/)
  })

  it('re-running 015 changes nothing (idempotent)', async () => {
    const snapshot = async () => (await db.query('SELECT * FROM public.subscriptions ORDER BY id')).rows
    const before2 = await snapshot()
    const again: string[] = []
    await db.exec(M015, { onNotice: (n: { message?: string }) => { if (n.message) again.push(n.message) } })
    assert.deepEqual(await snapshot(), before2)
    assert.match(again.find(m => m.includes('활성 구독이 2개 이상이던 사용자')) ?? '', /사용자 0명 — 끝낸 구독 0건/)
  })

  it('guard: a second active row for the same user is rejected (23505), by any path', async () => {
    await rejectsCode(as(db, 'service_role',
      `INSERT INTO public.subscriptions (user_id, plan_type, status, amount, end_date) VALUES ($1, 'standard', 'active', 2900, NOW() + interval '30 days')`, [U1]), '23505')
    // 끝난 구독을 되살려 둘째 활성 행을 만드는 것도 막힌다
    await rejectsCode(as(db, 'service_role', `UPDATE public.subscriptions SET status = 'active' WHERE id = $1`, [u1Standard.id]), '23505')
    assert.equal(await activeCount(db, U1), 1)
  })

  it('upgrade: the new subscription supersedes the old one in the same transaction', async () => {
    const std = await record(db, U4, 'o-u4-std', 'pk-u4-std', 'standard', 2900)
    const pro = await record(db, U4, 'o-u4-pro', 'pk-u4-pro', 'pro', 6900)
    const rows = await subsOf(db, U4)
    assert.equal(rows.length, 2)
    const old = rows.find(s => s.id === std.id)!
    const now = rows.find(s => s.id === pro.id)!
    assert.deepEqual([old.status, now.status], ['cancelled', 'active'])
    // 대체 표시: 끝난 시각 = 새 구독의 시작 시각(같은 트랜잭션의 NOW())
    assert.equal(old.cancelled_at?.getTime(), now.start_date.getTime())
    assert.ok(old.end_date.getTime() > Date.now(), 'end_date is left as it was')
    assert.equal(await paymentStatus(db, 'o-u4-std'), 'confirmed', 'no refund was made, so the payment stays confirmed')
    assert.equal(pro.status, 'active')
    assert.equal(pro.plan_type, 'pro')
  })

  it('pending payment row → still converted to confirmed, and supersedes too', async () => {
    await as(db, 'service_role', `INSERT INTO public.payments (user_id, order_id, payment_key, plan_type, amount, status) VALUES ($1, 'o-u4-std2', 'pk-u4-std2', 'standard', 2900, 'pending')`, [U4])
    const sub = await record(db, U4, 'o-u4-std2', 'pk-u4-std2', 'standard', 2900)
    const p = (await db.query<{ status: string; subscription_id: string }>(`SELECT status, subscription_id FROM public.payments WHERE order_id = 'o-u4-std2'`)).rows[0]
    assert.deepEqual(p, { status: 'confirmed', subscription_id: sub.id })
    assert.equal(await activeCount(db, U4), 1)
    assert.deepEqual((await subsOf(db, U4)).filter(s => s.status === 'active').map(s => s.id), [sub.id])
  })

  it('replaying an already-recorded order is still idempotent and does not revive or end anything', async () => {
    const snapshot = await subsOf(db, U4)
    const replay = await record(db, U4, 'o-u4-std', 'pk-u4-std', 'standard', 2900)
    assert.equal(replay.status, 'cancelled', 'returns the superseded subscription as it is')
    assert.deepEqual(await subsOf(db, U4), snapshot)
  })

  it('a past-due subscription still marked active is closed as expired, not cancelled', async () => {
    const stale = await rawSub(db, U5, 'standard', '-31 days', '-1 day')
    const sub = await record(db, U5, 'o-u5', 'pk-u5', 'pro', 6900)
    const rows = await subsOf(db, U5)
    const old = rows.find(s => s.id === stale)!
    assert.equal(old.status, 'expired')
    assert.equal(old.cancelled_at, null)
    assert.deepEqual(rows.filter(s => s.status === 'active').map(s => s.id), [sub.id])
  })

  it('a failed record rolls back the supersede as well (payment key reused → 23505, old plan stays active)', async () => {
    const std = await record(db, U6, 'o-u6-std', 'pk-u6-std', 'standard', 2900)
    await rejectsCode(record(db, U6, 'o-u6-pro', 'pk-u1-pro', 'pro', 6900), '23505')
    // 주문은 같은데 내용이 다른 경우(007과 같은 충돌)
    await rejectsCode(record(db, U6, 'o-u6-std', 'pk-u6-std', 'pro', 6900), '23505')
    const rows = await subsOf(db, U6)
    assert.deepEqual(rows.map(s => [s.id, s.status]), [[std.id, 'active']])
  })

  it('other users are never touched', async () => {
    const u3 = await subsOf(db, U3)
    await record(db, U7, 'o-u7', 'pk-u7', 'pro', 6900)
    await as(db, 'service_role', 'SELECT * FROM public.cancel_active_subscriptions($1)', [U7])
    assert.deepEqual(await subsOf(db, U3), u3)
  })

  it('cancel_active_subscriptions: ends every active subscription and reports what is left', async () => {
    await record(db, U8, 'o-u8', 'pk-u8', 'pro', 6900)
    const call = async () => (await as<{ cancelled_count: number; remaining_active: number }>(db, 'service_role',
      'SELECT * FROM public.cancel_active_subscriptions($1)', [U8])).rows[0]
    assert.deepEqual(await call(), { cancelled_count: 1, remaining_active: 0 })
    assert.deepEqual(await call(), { cancelled_count: 0, remaining_active: 0 }, 'second call is a no-op')
    assert.equal(await activeCount(db, U8), 0)
    assert.equal(await paymentStatus(db, 'o-u8'), 'confirmed', 'downgrade does not refund (unchanged)')
    assert.deepEqual((await as<{ cancelled_count: number; remaining_active: number }>(db, 'service_role',
      'SELECT * FROM public.cancel_active_subscriptions($1)', [U9])).rows[0], { cancelled_count: 0, remaining_active: 0 }, 'user without subscriptions')
    await rejectsCode(as(db, 'service_role', 'SELECT * FROM public.cancel_active_subscriptions(NULL)'), '22004')
  })

  it('the 007 cancel_subscription (old server, refund path) still works after 015', async () => {
    const sub = await record(db, U9, 'o-u9', 'pk-u9', 'standard', 2900)
    const ok = (await as<{ ok: boolean }>(db, 'service_role', 'SELECT public.cancel_subscription($1, true, $2) AS ok', [sub.id, 'user'])).rows[0].ok
    assert.equal(ok, true)
    assert.equal(await activeCount(db, U9), 0)
    assert.equal(await paymentStatus(db, 'o-u9'), 'cancelled')
    // 해지 뒤 다시 결제 → 새 활성 구독 하나
    await record(db, U9, 'o-u9b', 'pk-u9b', 'pro', 6900)
    assert.equal(await activeCount(db, U9), 1)
  })

  it('functions: fixed search_path (with pg_temp) and server-only execute, despite Supabase default privileges', async () => {
    const rows = (await db.query<{ fn: string; proconfig: string[] | null; anon: boolean; authenticated: boolean; service_role: boolean; secdef: boolean }>(`
      SELECT p.proname AS fn, p.proconfig, p.prosecdef AS secdef,
             has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
             has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role
        FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('record_confirmed_payment', 'cancel_active_subscriptions')
       ORDER BY p.proname`)).rows
    assert.deepEqual(rows.map(r => r.fn), ['cancel_active_subscriptions', 'record_confirmed_payment'])
    for (const r of rows) {
      assert.deepEqual(r.proconfig, ['search_path=public, pg_temp'], r.fn)
      assert.deepEqual([r.anon, r.authenticated, r.service_role, r.secdef], [false, false, true, false], r.fn)
    }
    await rejectsCode(as(db, 'authenticated', `SELECT * FROM public.cancel_active_subscriptions('${U1}')`), '42501')
    await rejectsCode(as(db, 'anon', `SELECT * FROM public.cancel_active_subscriptions('${U1}')`), '42501')
    await rejectsCode(as(db, 'authenticated', `SELECT public.record_confirmed_payment('${U1}', 'evil', 'evil', 'pro', 0, 3650)`), '42501')
    assert.equal(await activeCount(db, U1), 1)
  })

  it('search_path cannot be hijacked: a pg_temp table named subscriptions is not used', async () => {
    await db.exec(`SET ROLE service_role; CREATE TEMP TABLE subscriptions (LIKE public.subscriptions INCLUDING DEFAULTS); RESET ROLE;`)
    try {
      await record(db, U7, 'o-u7b', 'pk-u7b', 'standard', 2900)
      assert.equal(Number((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_temp.subscriptions')).rows[0].n), 0)
      assert.equal(await activeCount(db, U7), 1)
    } finally {
      await db.exec('DROP TABLE pg_temp.subscriptions')
    }
  })

  it('the documented verification queries give the documented answers', async () => {
    const dup = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM (SELECT user_id FROM public.subscriptions WHERE status = 'active' GROUP BY user_id HAVING count(*) > 1) d`)).rows[0].n
    assert.equal(Number(dup), 0)
    const idx = (await db.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_subscriptions_one_active_per_user'`)).rows
    assert.equal(idx.length, 1)
    assert.match(idx[0].indexdef, /UNIQUE INDEX .* \(user_id\) WHERE \(status = 'active'/)
    const body = (await db.query<{ ok: boolean }>(`SELECT pg_get_functiondef('public.record_confirmed_payment(uuid, text, text, text, integer, integer)'::regprocedure) LIKE '%pg_advisory_xact_lock%' AS ok`)).rows[0].ok
    assert.equal(body, true)
  })

  it('documented backup + rollback step 5 revives only rows the repair ended and nobody touched since', async () => {
    const BACKUP = headerSql('한 트랜잭션으로 실행한다', '--   ')
    const MARK = headerSql('repaired_at 값은 한 가지', '--   ')
    const RESTORE = headerSql('그 선택을 따른다)', '--      ')
    assert.match(BACKUP, /^BEGIN;[\s\S]*COMMIT;$/, 'backup runs as one transaction')
    const rb = await newDb()
    try {
      // 015 전: 중복 사용자 셋(U1·U2·U4), 단일 구독 사용자(U3)
      const old = new Map<string, SubRow>()
      for (const u of [U1, U2, U4]) {
        old.set(u, await record(rb, u, `o-${u}-std`, `pk-${u}-std`, 'standard', 2900))
        await rb.exec(`UPDATE public.subscriptions SET created_at = created_at - interval '1 hour', start_date = start_date - interval '1 hour' WHERE user_id = '${u}'`)
        await record(rb, u, `o-${u}-pro`, `pk-${u}-pro`, 'pro', 6900)
      }
      await record(rb, U3, 'o-u3', 'pk-u3', 'standard', 2900)

      await rb.exec(BACKUP)
      const backedUp = (await rb.query<{ user_id: string }>('SELECT user_id FROM public._backup_015_subscriptions')).rows
      assert.equal(backedUp.length, 6, 'only the active rows of users with duplicates')
      assert.ok(!backedUp.some(r => r.user_id === U3))
      assert.equal(await as(rb, 'authenticated', 'SELECT 1 FROM public._backup_015_subscriptions').then(() => 'read', (e: any) => e?.code), '42501')

      await rb.exec(M015)
      await rb.exec(MARK)
      const marks = (await rb.query<{ repaired_at: Date | null; n: number }>(
        'SELECT repaired_at, count(*)::int AS n FROM public._backup_015_subscriptions GROUP BY repaired_at ORDER BY repaired_at NULLS FIRST')).rows
      assert.deepEqual(marks.map(m => [m.repaired_at === null, Number(m.n)]), [[true, 3], [false, 3]], 'three ended rows, one timestamp')

      // 015 뒤 사용자들의 선택: U2는 무료로 내림, U4는 Standard를 새로 결제(Pro가 대체됨). U1은 그대로.
      await as(rb, 'service_role', 'SELECT * FROM public.cancel_active_subscriptions($1)', [U2])
      await record(rb, U4, 'o-u4-std2', 'pk-u4-std2', 'standard', 2900)
      // 다른 트랜잭션에서 생긴 변경이라 시각이 다르다(PGlite는 한 연결이라 시각을 직접 벌린다)
      await rb.exec(`UPDATE public.subscriptions SET updated_at = updated_at + interval '1 day'
                      WHERE status <> 'active' AND id NOT IN (SELECT id FROM public._backup_015_subscriptions WHERE repaired_at IS NOT NULL)`)

      // 인덱스를 지우기 전에는 실패한다(문서대로: 인덱스 먼저)
      await rejectsCode(rb.exec(RESTORE), '23505')
      await rb.exec('DROP INDEX IF EXISTS public.uq_subscriptions_one_active_per_user')
      await rb.exec(RESTORE)

      const statusOf = async (id: string) => (await rb.query<{ status: string }>('SELECT status FROM public.subscriptions WHERE id = $1', [id])).rows[0].status
      assert.equal(await statusOf(old.get(U1)!.id), 'active', 'U1: the ended Standard is back (pre-015 state)')
      assert.equal(await activeCount(rb, U1), 2)
      assert.equal(await statusOf(old.get(U2)!.id), 'cancelled', 'U2 downgraded after 015 — not revived')
      assert.equal(await activeCount(rb, U2), 0)
      assert.equal(await statusOf(old.get(U4)!.id), 'cancelled', 'U4 bought a new plan after 015 — not revived')
      assert.equal(await activeCount(rb, U4), 1)
      assert.equal(await activeCount(rb, U3), 1)
    } finally {
      await rb.close()
    }
  })

  it('documented rollback order works: drop the index, restore the 007 function → old behaviour, new server still downgrades fully', async () => {
    const rb = await newDb()
    try {
      await rb.exec(M015)
      await rb.exec('DROP INDEX IF EXISTS public.uq_subscriptions_one_active_per_user')
      const block = M007.slice(M007.indexOf('CREATE OR REPLACE FUNCTION public.record_confirmed_payment'), M007.indexOf('-- 5. cancel_subscription'))
      await rb.exec(block.slice(0, block.lastIndexOf('$$;') + 3))
      await rb.exec('ALTER FUNCTION public.record_confirmed_payment(uuid, text, text, text, integer, integer) SET search_path = public, pg_temp')
      await record(rb, U1, 'o1', 'pk1', 'standard', 2900)
      await record(rb, U1, 'o2', 'pk2', 'pro', 6900)
      assert.equal(await activeCount(rb, U1), 2, 'old function body is back')
      const svc = new SubscriptionService(createSupabaseSubscriptionRepository(pgliteSupabase(rb)), okGateway(), { retryDelaysMs: [] })
      assert.equal((await svc.downgradeToFree(U1)).planType, 'free')
      assert.equal(await activeCount(rb, U1), 0)
    } finally {
      await rb.close()
    }
  })
})

function okGateway(): PaymentGateway {
  return {
    async confirmPayment(k, o) { return { success: true, paymentKey: k, orderId: o } },
    async cancelPayment(k) { return { success: true, paymentKey: k } },
    async lookupPayment() { throw new Error('lookup not expected') },
  }
}

/**
 * 서버 전체(HTTP 라우트 → 서비스 → Supabase repository)를 실제 함수에 붙인다.
 * 같은 시험을 두 DB 모양에서 돌린다 — 새 서버가 015 전에도, 뒤에도 맞게 동작해야 한다(배포 순서 무관).
 */
for (const shape of ['007 only (015 not applied yet)', '015 applied'] as const) {
  const migrated = shape === '015 applied'

  describe(`server on a real database — ${shape}`, () => {
    let db: PGlite
    let server: Server
    let url = ''
    let n = 0

    const post = (path: string, body: unknown, user: string) =>
      fetch(`${url}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...bearer(user) }, body: JSON.stringify(body) })
    const plan = async (user: string) =>
      ((await (await fetch(`${url}/api/payment/subscription`, { headers: bearer(user) })).json()) as any).user.planType as string
    const price = (p: 'standard' | 'pro') => (p === 'standard' ? 2900 : 6900)

    /** 주문 발급 → 승인. 응답을 돌려준다 */
    async function order(user: string, planType: 'standard' | 'pro') {
      return post('/api/payment/orders', { planType }, user)
    }
    async function confirm(user: string, orderId: string, planType: 'standard' | 'pro') {
      return post('/api/payment/confirm', { paymentKey: `pk_${shape.slice(0, 3)}_${++n}`, orderId, planType, amount: price(planType) }, user)
    }
    async function buy(user: string, planType: 'standard' | 'pro') {
      const o = await order(user, planType)
      assert.equal(o.status, 201)
      const r = await confirm(user, ((await o.json()) as any).order.orderId, planType)
      assert.equal(r.status, 200)
    }

    before(async () => {
      db = await newDb()
      if (migrated) await db.exec(M015)
      const auth = await import('../src/lib/auth')
      auth.setTokenVerifier(testVerifier)
      const subscriptionService = new SubscriptionService(createSupabaseSubscriptionRepository(pgliteSupabase(db)), okGateway(), { retryDelaysMs: [] })
      const paymentOrderService = new PaymentOrderService(new MemoryPaymentOrderRepository(), subscriptionService)
      const { createApp } = await import('../src/app')
      server = createApp({ subscriptionService, paymentOrderService, rateLimits: false }).listen(0)
      await new Promise(r => server.once('listening', r))
      url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    })

    after(async () => {
      await new Promise(r => server?.close(r))
      await db?.close()
    })

    it('Standard → Pro: /subscription says pro' + (migrated ? ', and exactly one subscription is active' : ''), async () => {
      await buy(U1, 'standard')
      await buy(U1, 'pro')
      assert.equal(await plan(U1), 'pro')
      // 015 전에는 DB 함수가 앞 구독을 끝내지 않는다 — 이 PR의 서버 코드만으로는 고칠 수 없는 부분(마이그레이션이 고친다)
      assert.equal(await activeCount(db, U1), migrated ? 1 : 2)
    })

    it('downgrade after an upgrade: answers free truthfully, /subscription agrees, nothing active is left', async () => {
      const r = await post('/api/payment/change-plan', { newPlan: 'free' }, U1)
      assert.equal(r.status, 200)
      const body = (await r.json()) as any
      assert.equal(body.success, true)
      assert.equal(body.newPlan, 'free')
      assert.equal(await plan(U1), 'free', 'still free when asked again (the H-1 symptom)')
      assert.equal(await activeCount(db, U1), 0)
      // 환불은 없다 (기존 동작)
      const statuses = (await db.query<{ status: string }>('SELECT status FROM public.payments WHERE user_id = $1', [U1])).rows.map(p => p.status)
      assert.deepEqual(statuses, ['confirmed', 'confirmed'])
    })

    it('downgrade when already free: 200 free, no error', async () => {
      const r = await post('/api/payment/change-plan', { newPlan: 'free' }, U2)
      assert.equal(r.status, 200)
      assert.equal(((await r.json()) as any).newPlan, 'free')
    })

    it('an order for the plan the user already holds is refused with 409; another plan is still allowed', async () => {
      await buy(U3, 'standard')
      const same = await order(U3, 'standard')
      assert.equal(same.status, 409)
      const body = (await same.json()) as any
      assert.equal(body.success, false)
      assert.equal(body.code, 'ALREADY_SUBSCRIBED')
      assert.equal(body.currentPlan, 'standard')
      assert.equal((await order(U3, 'pro')).status, 201)
      // 무료로 내린 뒤에는 같은 요금제를 다시 살 수 있다
      await post('/api/payment/change-plan', { newPlan: 'free' }, U3)
      assert.equal((await order(U3, 'standard')).status, 201)
    })

    it('two confirms for the same user at once' + (migrated ? ' leave exactly one active subscription' : ' (old function: both stay active until 015)'), async () => {
      const a = (await (await order(U4, 'standard')).json() as any).order.orderId
      const b = (await (await order(U4, 'pro')).json() as any).order.orderId
      const [ra, rb] = await Promise.all([confirm(U4, a, 'standard'), confirm(U4, b, 'pro')])
      assert.deepEqual([ra.status, rb.status], [200, 200])
      assert.equal(await activeCount(db, U4), migrated ? 1 : 2)
      assert.ok(['standard', 'pro'].includes(await plan(U4)))
      // 어느 모양이든 내리면 전부 해지된다
      const r = await post('/api/payment/change-plan', { newPlan: 'free' }, U4)
      assert.equal(((await r.json()) as any).newPlan, 'free')
      assert.equal(await activeCount(db, U4), 0)
      assert.equal(await plan(U4), 'free')
    })

    it('the old server\'s downgrade (newest → cancel_subscription by id) ' + (migrated ? 'is complete after 015' : 'leaves the older plan — the bug'), async () => {
      await buy(U5, 'standard')
      await buy(U5, 'pro')
      // 이전 서버 코드가 하던 호출 그대로
      const repo = createSupabaseSubscriptionRepository(pgliteSupabase(db))
      const newest = await repo.findActiveSubscription(U5, new Date())
      assert.equal(newest?.planType, 'pro')
      assert.equal(await repo.cancelSubscription(newest!.id, { paymentCancelled: false, reason: '무료 플랜으로 변경' }), true)
      assert.equal(await plan(U5), migrated ? 'free' : 'standard')
    })

    if (!migrated) {
      it('duplicates that already exist before 015: /subscription picks the newest, one downgrade clears all of them', async () => {
        for (let i = 0; i < 3; i++) await rawSub(db, U6, i === 2 ? 'pro' : 'standard', `-${3 - i} hours`, '29 days')
        assert.equal(await activeCount(db, U6), 3)
        assert.equal(await plan(U6), 'pro')
        const r = await post('/api/payment/change-plan', { newPlan: 'free' }, U6)
        assert.equal(((await r.json()) as any).newPlan, 'free')
        assert.equal(await activeCount(db, U6), 0)
      })

      it('applying 015 under the running server: next downgrade uses the new function, upgrade supersedes', async () => {
        await buy(U7, 'standard')
        await db.exec(M015)
        await buy(U7, 'pro')
        assert.equal(await activeCount(db, U7), 1)
        const r = await post('/api/payment/change-plan', { newPlan: 'free' }, U7)
        assert.equal(((await r.json()) as any).newPlan, 'free')
        assert.equal(await activeCount(db, U7), 0)
      })
    }
  })
}
