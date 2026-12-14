/**
 * docs/migrations/016_plan_change_rules.sql — 요금제 변경 규칙 (P2-43 ⑧)
 *
 * 실제 Postgres(PGlite)에서 실행한다:
 *   1) SQL: 015까지 적용된 DB에 016 실행(2회, 재실행 안전) → 제약·인덱스·주문 컬럼, 주문의 change_kind대로 기록
 *      (new·upgrade·extend·downgrade·예전 방식), 상태가 달라진 주문 거부(BS017·BS016, 아무것도 남기지 않음),
 *      예약을 활성으로 올리기(제때·늦게·앞 구독이 일찍 끝남), 예약 취소, 무료로 내리기 거절, 권한·search_path, 되돌리기
 *   2) 서버(라우트 → 서비스 → repository, 구독·주문 모두 실제 테이블)를 두 DB 모양에 붙인다: "015까지(016 전)"와 "016 적용".
 *      배포 순서가 무관하다는 주장의 근거. "서버가 도는 중에 016 적용"과 "예전 서버가 하던 호출을 016 뒤 DB에"도 실행한다.
 *
 * PGlite는 연결이 하나라 "두 트랜잭션이 진짜로 겹치는" 경쟁은 실행하지 못한다. 여기서 실행하는 것은 두 승인을 동시에 보냈을 때의
 * 최종 상태(둘 다 승인 전 검사를 통과한 뒤 DB 함수가 둘째를 거절 → 자동 환불)와 유니크 인덱스다. advisory lock의 직렬화는 015와 같은
 * 잠금(715, user)이고 읽기로 확인했다 — 두 세션으로 재현하는 절차는 docs/migrations/README.md "016".
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'fs'
import { join } from 'path'
import type { Server } from 'http'
import { PGlite } from '@electric-sql/pglite'
import { createSupabaseSubscriptionRepository } from '../src/repositories/subscriptionRepository'
import { createSupabasePaymentOrderRepository } from '../src/repositories/paymentOrderRepository'
import { SubscriptionService, PLAN_STATE_REFUNDED_MESSAGE, type PaymentGateway } from '../src/services/subscriptionService'
import { PaymentOrderService } from '../src/services/paymentOrderService'
import { pgliteSupabase } from './fakes/pgliteSupabase'
import { bearer, testVerifier } from './helpers'

const DIR = join(__dirname, '..', '..', 'docs', 'migrations')
const sqlFile = (name: string) => readFileSync(join(DIR, name), 'utf8')
const M007 = sqlFile('007_subscriptions.sql')
const M009 = sqlFile('009_payment_orders.sql')
const M015 = sqlFile('015_single_active_subscription.sql')
const M016 = sqlFile('016_plan_change_rules.sql')

const uid = (n: number) => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
const USERS = Array.from({ length: 40 }, (_, i) => uid(i + 1))
const U = (n: number) => USERS[n - 1]
const DAY = 86_400_000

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
  INSERT INTO auth.users (id) VALUES ${USERS.map(u => `('${u}')`).join(', ')};
`

/** 015까지 적용된 DB (운영 DB의 지금 모양). with016이면 016도 */
async function newDb(with016 = false): Promise<PGlite> {
  const db = new PGlite()
  await db.exec(STUB)
  await db.exec(M007)
  await db.exec(M009)
  await db.exec(M015)
  if (with016) await db.exec(M016)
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

interface SubRow { id: string; user_id: string; plan_type: string; status: string; amount: number; cancelled_at: Date | null; start_date: Date; end_date: Date; updated_at: Date }

/** 서버가 하는 호출 그대로 (service_role) */
const record = async (db: PGlite, user: string, order: string, key: string, plan = 'pro', amount = 6900) =>
  (await as<SubRow>(db, 'service_role', 'SELECT * FROM public.record_confirmed_payment($1, $2, $3, $4, $5, 30)', [user, order, key, plan, amount])).rows[0]

/** 주문 행 (서버의 주문 발급이 남기는 것) */
const mkOrder = (db: PGlite, user: string, order: string, plan: string, amount: number, kind: string | null, base: string | null = null, credit = 0) =>
  as(db, 'service_role',
    `INSERT INTO public.payment_orders (order_id, user_id, plan_type, amount, expires_at, change_kind, base_subscription_id, credit_amount)
     VALUES ($1, $2, $3, $4, NOW() + interval '30 minutes', $5, $6, $7)`, [order, user, plan, amount, kind, base, credit])

/** 주문 + 기록을 한 번에: 지금의 활성 구독을 기준으로 주문을 만든 뒤 기록한다 */
async function buy(db: PGlite, user: string, tag: string, plan: 'standard' | 'pro', kind: 'new' | 'upgrade' | 'extend' | 'downgrade', amount?: number) {
  const base = kind === 'new' ? null : (await activeOf(db, user))?.id ?? null
  const price = plan === 'pro' ? 6900 : 2900
  const paid = amount ?? price
  await mkOrder(db, user, `ord-${tag}`, plan, paid, kind, base, kind === 'upgrade' ? price - paid : 0)
  return record(db, user, `ord-${tag}`, `pk-${tag}`, plan, paid)
}

// 같은 ms에 만들어진 행은 created_at이 같다 — 끝난 행을 앞에, 예약을 맨 뒤에 둬 순서를 고정한다(id는 무작위)
const subsOf = async (db: PGlite, user: string) =>
  (await db.query<SubRow>(`SELECT * FROM public.subscriptions WHERE user_id = $1 ORDER BY created_at, start_date, (status IN ('active', 'scheduled')), (status = 'scheduled'), id`, [user])).rows
const activeOf = async (db: PGlite, user: string) =>
  (await db.query<SubRow>(`SELECT * FROM public.subscriptions WHERE user_id = $1 AND status = 'active'`, [user])).rows[0] as SubRow | undefined
const countOf = async (db: PGlite, user: string, status: string) =>
  Number((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.subscriptions WHERE user_id = $1 AND status = $2', [user, status])).rows[0].n)
const shape = async (db: PGlite, user: string) => (await subsOf(db, user)).map(s => [s.plan_type, s.status])
const paymentStatus = async (db: PGlite, order: string) =>
  (await db.query<{ status: string }>('SELECT status FROM public.payments WHERE order_id = $1', [order])).rows[0]?.status
const stateOf = async (db: PGlite, user: string) =>
  (await as<SubRow>(db, 'service_role', 'SELECT * FROM public.subscription_state($1)', [user])).rows

/** 시간이 흐른 것처럼: 그 사용자의 구독 기간을 통째로 과거로 민다 (DB의 NOW()는 못 바꾼다) */
const age = (db: PGlite, user: string, interval: string) =>
  db.query(`UPDATE public.subscriptions SET start_date = start_date - $2::interval, end_date = end_date - $2::interval,
              created_at = created_at - $2::interval WHERE user_id = $1`, [user, interval])

async function rejectsCode(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (e: any) => {
    assert.equal(e?.code, code, `expected SQLSTATE ${code}, got ${e?.code}: ${e?.message}`)
    return true
  })
}

const near = (a: Date, b: Date | number, toleranceMs = 5000) =>
  assert.ok(Math.abs(a.getTime() - (typeof b === 'number' ? b : b.getTime())) <= toleranceMs, `${a.toISOString()} ≈ ${new Date(b).toISOString()}`)

describe('migration 016 SQL on real Postgres (PGlite)', () => {
  let db: PGlite
  let before016: SubRow

  before(async () => {
    db = await newDb()
    // 016 전: 예전 서버가 만든 주문(새 컬럼 없음)과 구독
    await as(db, 'service_role', `INSERT INTO public.payment_orders (order_id, user_id, plan_type, amount, expires_at) VALUES ('ord-pre016', $1, 'standard', 2900, NOW() + interval '30 minutes')`, [U(1)])
    before016 = await record(db, U(1), 'ord-pre016', 'pk-pre016', 'standard', 2900)
  })

  after(async () => { await db?.close() })

  it('before 016: a scheduled row is impossible (status CHECK), the documented pre-checks give the documented answers', async () => {
    await rejectsCode(db.query(`INSERT INTO public.subscriptions (user_id, plan_type, status, amount, end_date) VALUES ($1, 'pro', 'scheduled', 1, NOW() + interval '1 day')`, [U(2)]), '23514')
    assert.equal((await db.query<{ m015: boolean }>(`SELECT to_regclass('public.uq_subscriptions_one_active_per_user') IS NOT NULL AS m015`)).rows[0].m015, true)
    const checks = (await db.query<{ conname: string; def: string }>(`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'public.subscriptions'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%status%'`)).rows
    assert.equal(checks.length, 1)
    assert.equal(checks[0].conname, 'subscriptions_status_check', 'the name 007 gets by default — 016 does not depend on it')
    assert.doesNotMatch(checks[0].def, /scheduled/)
  })

  it('applying 016 (twice) changes no existing row; old orders read as "no change kind"', async () => {
    const snapshot = async () => ({
      subs: (await db.query('SELECT * FROM public.subscriptions ORDER BY id')).rows,
      payments: (await db.query('SELECT * FROM public.payments ORDER BY id')).rows,
      orders: (await db.query('SELECT order_id, user_id, plan_type, amount, expires_at, confirm_attempted_at, created_at FROM public.payment_orders ORDER BY order_id')).rows,
    })
    const before = await snapshot()
    await db.exec(M016)
    // 016이 더한 컬럼(환불 진행 표시)은 기존 행에서 비어 있다 — 그 밖의 값은 그대로
    const after = await snapshot()
    assert.deepEqual(after.subs.map(s => (s as { cancel_requested_at: unknown }).cancel_requested_at), before.subs.map(() => null))
    const withMark = { ...before, subs: before.subs.map(s => ({ ...(s as object), cancel_requested_at: null })) }
    assert.deepEqual(after, withMark)
    await db.exec(M016)
    assert.deepEqual(await snapshot(), withMark, 're-running is safe')
    const order = (await db.query<{ change_kind: string | null; base_subscription_id: string | null; credit_amount: number }>(
      `SELECT change_kind, base_subscription_id, credit_amount FROM public.payment_orders WHERE order_id = 'ord-pre016'`)).rows[0]
    assert.deepEqual(order, { change_kind: null, base_subscription_id: null, credit_amount: 0 })
    assert.equal((await activeOf(db, U(1)))?.id, before016.id)
  })

  it('the documented verification queries give the documented answers', async () => {
    const check = (await db.query<{ def: string }>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'public.subscriptions'::regclass AND conname = 'subscriptions_status_check'`)).rows
    assert.equal(check.length, 1, 'exactly one status CHECK after two runs')
    assert.match(check[0].def, /'scheduled'/)
    const statusChecks = (await db.query(`SELECT 1 FROM pg_constraint WHERE conrelid = 'public.subscriptions'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%status%'`)).rows
    assert.equal(statusChecks.length, 1)

    const idx = (await db.query<{ indexname: string; indexdef: string }>(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
      AND indexname IN ('uq_subscriptions_one_active_per_user', 'uq_subscriptions_one_scheduled_per_user') ORDER BY indexname`)).rows
    assert.deepEqual(idx.map(i => i.indexname), ['uq_subscriptions_one_active_per_user', 'uq_subscriptions_one_scheduled_per_user'])
    assert.match(idx[1].indexdef, /UNIQUE INDEX .* \(user_id\) WHERE \(status = 'scheduled'/)

    const cols = (await db.query<{ column_name: string; is_nullable: string; column_default: string | null }>(`SELECT column_name, is_nullable, column_default
      FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'payment_orders'
       AND column_name IN ('change_kind', 'base_subscription_id', 'credit_amount') ORDER BY column_name`)).rows
    assert.deepEqual(cols, [
      { column_name: 'base_subscription_id', is_nullable: 'YES', column_default: null },
      { column_name: 'change_kind', is_nullable: 'YES', column_default: null },
      { column_name: 'credit_amount', is_nullable: 'NO', column_default: '0' },
    ])

    const body = (await db.query<{ ok: boolean }>(`SELECT pg_get_functiondef('public.record_confirmed_payment(uuid, text, text, text, integer, integer)'::regprocedure) LIKE '%change_kind%' AS ok`)).rows[0].ok
    assert.equal(body, true)
    const dup = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM (SELECT user_id, status FROM public.subscriptions WHERE status IN ('active', 'scheduled')
      GROUP BY user_id, status HAVING count(*) > 1) d`)).rows[0].n
    assert.equal(Number(dup), 0)
  })

  it('functions: fixed search_path (with pg_temp) and server-only execute, despite Supabase default privileges', async () => {
    const rows = (await db.query<{ fn: string; proconfig: string[] | null; anon: boolean; authenticated: boolean; service_role: boolean; secdef: boolean }>(`
      SELECT p.proname AS fn, p.proconfig, p.prosecdef AS secdef,
             has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
             has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role
        FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('record_confirmed_payment', 'cancel_active_subscriptions', 'cancel_subscription', 'subscription_state', 'promote_scheduled_subscription', 'mark_subscription_cancel')
       ORDER BY p.proname`)).rows
    assert.deepEqual(rows.map(r => r.fn), ['cancel_active_subscriptions', 'cancel_subscription', 'mark_subscription_cancel', 'promote_scheduled_subscription', 'record_confirmed_payment', 'subscription_state'])
    for (const r of rows) {
      assert.deepEqual(r.proconfig, ['search_path=public, pg_temp'], r.fn)
      assert.deepEqual([r.anon, r.authenticated, r.service_role, r.secdef], [false, false, true, false], r.fn)
    }
    for (const role of ['anon', 'authenticated'] as const) {
      await rejectsCode(as(db, role, `SELECT * FROM public.subscription_state('${U(1)}')`), '42501')
      await rejectsCode(as(db, role, `SELECT public.promote_scheduled_subscription('${U(1)}')`), '42501')
      await rejectsCode(as(db, role, `SELECT public.mark_subscription_cancel('${before016.id}', true)`), '42501')
      await rejectsCode(as(db, role, `SELECT public.cancel_subscription('${before016.id}', true, 'evil')`), '42501')
      await rejectsCode(as(db, role, `SELECT public.record_confirmed_payment('${U(1)}', 'evil-order', 'evil', 'pro', 0, 3650)`), '42501')
    }
    assert.equal((await activeOf(db, U(1)))?.id, before016.id)
  })

  it('guards: one scheduled row per user (23505), order columns only accept consistent values (23514)', async () => {
    const insert = (status: string, offset: string) => as(db, 'service_role',
      `INSERT INTO public.subscriptions (user_id, plan_type, status, amount, start_date, end_date) VALUES ($1, 'pro', $2, 6900, NOW() + $3::interval, NOW() + $3::interval + interval '30 days')`, [U(2), status, offset])
    await insert('scheduled', '30 days')
    await rejectsCode(insert('scheduled', '60 days'), '23505')
    await rejectsCode(insert('bogus', '0 days'), '23514')
    await db.query('DELETE FROM public.subscriptions WHERE user_id = $1', [U(2)])

    await rejectsCode(mkOrder(db, U(2), 'ord-bad-kind', 'pro', 6900, 'swap'), '23514')
    await rejectsCode(mkOrder(db, U(2), 'ord-bad-new', 'pro', 6900, 'new', before016.id), '23514')
    await rejectsCode(mkOrder(db, U(2), 'ord-bad-upgrade', 'pro', 6900, 'upgrade', null), '23514')
    await rejectsCode(mkOrder(db, U(2), 'ord-bad-legacy', 'pro', 6900, null, before016.id), '23514')
    await rejectsCode(mkOrder(db, U(2), 'ord-bad-credit', 'pro', 6900, 'extend', before016.id, 100), '23514')
    await rejectsCode(mkOrder(db, U(2), 'ord-bad-credit2', 'pro', 6900, 'upgrade', before016.id, -1), '23514')
  })

  it('new: 30 days from now', async () => {
    const sub = await buy(db, U(3), 'u3-new', 'standard', 'new')
    assert.deepEqual([sub.plan_type, sub.status, sub.amount], ['standard', 'active', 2900])
    near(sub.start_date, Date.now())
    assert.equal(sub.end_date.getTime() - sub.start_date.getTime(), 30 * DAY)
    assert.equal(await paymentStatus(db, 'ord-u3-new'), 'confirmed')
  })

  it('upgrade: the new pass starts now and supersedes the old one in the same transaction; the reduced amount is what is recorded', async () => {
    const std = (await activeOf(db, U(3)))!
    const pro = await buy(db, U(3), 'u3-up', 'pro', 'upgrade', 5450)
    assert.deepEqual([pro.plan_type, pro.status, pro.amount], ['pro', 'active', 5450])
    const rows = await subsOf(db, U(3))
    const old = rows.find(s => s.id === std.id)!
    assert.equal(old.status, 'cancelled')
    assert.equal(old.cancelled_at?.getTime(), pro.start_date.getTime(), 'same marker as 015: ended at the moment the new one starts')
    assert.equal(old.end_date.getTime(), std.end_date.getTime(), 'end_date is left as it was')
    assert.equal(await paymentStatus(db, 'ord-u3-new'), 'confirmed', 'no refund')
    assert.equal(await countOf(db, U(3), 'active'), 1)
  })

  it('extend: scheduled row from the current end for 30 days; the current pass is not touched', async () => {
    const cur = (await activeOf(db, U(3)))!
    const sub = await buy(db, U(3), 'u3-ext', 'pro', 'extend')
    assert.deepEqual([sub.plan_type, sub.status, sub.amount], ['pro', 'scheduled', 6900])
    assert.equal(sub.start_date.getTime(), cur.end_date.getTime(), 'starts exactly when the current pass ends')
    assert.equal(sub.end_date.getTime(), cur.end_date.getTime() + 30 * DAY)
    assert.deepEqual(await activeOf(db, U(3)), cur)
    assert.equal(await paymentStatus(db, 'ord-u3-ext'), 'confirmed')
    assert.deepEqual((await stateOf(db, U(3))).map(s => [s.id, s.status]), [[cur.id, 'active'], [sub.id, 'scheduled']], 'state: active first, then scheduled')
  })

  it('downgrade: scheduled row for the lower plan, also from the current end', async () => {
    const cur = await buy(db, U(4), 'u4-new', 'pro', 'new')
    const sub = await buy(db, U(4), 'u4-down', 'standard', 'downgrade')
    assert.deepEqual([sub.plan_type, sub.status, sub.amount, sub.start_date.getTime()], ['standard', 'scheduled', 2900, cur.end_date.getTime()])
    assert.equal((await activeOf(db, U(4)))?.plan_type, 'pro')
  })

  it('a second scheduled pass is refused (BS016) and leaves nothing behind — no subscription, no payment row', async () => {
    const before = await subsOf(db, U(4))
    const cur = (await activeOf(db, U(4)))!
    await mkOrder(db, U(4), 'ord-u4-ext2', 'pro', 6900, 'extend', cur.id)
    await rejectsCode(record(db, U(4), 'ord-u4-ext2', 'pk-u4-ext2', 'pro', 6900), 'BS016')
    assert.deepEqual(await subsOf(db, U(4)), before)
    assert.equal(await paymentStatus(db, 'ord-u4-ext2'), undefined)
    // pending 행이 있던 경우: pending 그대로 남는다(서버가 환불 뒤 지운다)
    await as(db, 'service_role', `INSERT INTO public.payments (user_id, order_id, payment_key, plan_type, amount, status) VALUES ($1, 'ord-u4-ext2', 'pk-u4-ext2', 'pro', 6900, 'pending')`, [U(4)])
    await rejectsCode(record(db, U(4), 'ord-u4-ext2', 'pk-u4-ext2', 'pro', 6900), 'BS016')
    assert.equal(await paymentStatus(db, 'ord-u4-ext2'), 'pending')
    assert.deepEqual(await subsOf(db, U(4)), before)
  })

  it('an order priced against another active pass is refused (BS017): the upgrade credit cannot be used twice', async () => {
    const std = await buy(db, U(5), 'u5-new', 'standard', 'new')
    // 같은 Standard를 기준으로 업그레이드 주문 두 개
    await mkOrder(db, U(5), 'ord-u5-up-a', 'pro', 5450, 'upgrade', std.id, 1450)
    await mkOrder(db, U(5), 'ord-u5-up-b', 'pro', 5450, 'upgrade', std.id, 1450)
    const pro = await record(db, U(5), 'ord-u5-up-a', 'pk-u5-up-a', 'pro', 5450)
    const before = await subsOf(db, U(5))
    await rejectsCode(record(db, U(5), 'ord-u5-up-b', 'pk-u5-up-b', 'pro', 5450), 'BS017')
    assert.deepEqual(await subsOf(db, U(5)), before)
    assert.equal(await paymentStatus(db, 'ord-u5-up-b'), undefined)
    assert.deepEqual([(await activeOf(db, U(5)))?.id, await countOf(db, U(5), 'active')], [pro.id, 1])
    // 무료였을 때 만든 주문(new) 두 개도 같다: 둘째는 이미 활성 구독이 있어 거절
    await mkOrder(db, U(6), 'ord-u6-a', 'pro', 6900, 'new')
    await mkOrder(db, U(6), 'ord-u6-b', 'pro', 6900, 'new')
    await record(db, U(6), 'ord-u6-a', 'pk-u6-a', 'pro', 6900)
    await rejectsCode(record(db, U(6), 'ord-u6-b', 'pk-u6-b', 'pro', 6900), 'BS017')
    assert.equal(await countOf(db, U(6), 'active'), 1)
    // 기준 구독이 끝난 뒤(기간 만료)의 연장 주문도 거절 — 과거에서 시작하는 예약을 만들지 않는다
    const cur7 = await buy(db, U(7), 'u7-new', 'standard', 'new')
    await mkOrder(db, U(7), 'ord-u7-ext', 'standard', 2900, 'extend', cur7.id)
    await age(db, U(7), '31 days')
    await rejectsCode(record(db, U(7), 'ord-u7-ext', 'pk-u7-ext', 'standard', 2900), 'BS017')
    assert.deepEqual(await shape(db, U(7)), [['standard', 'active']], 'the whole call rolled back, including the expiry it had applied')
  })

  // PR #291 리뷰 H1: 환불(토스 취소)과 업그레이드 승인이 겹치면 크레딧을 쓰고 환불도 받았다
  it('a pass marked "refund in progress" cannot be built on: upgrade and extension are refused (BS017), nothing recorded; clearing the mark allows them again', async () => {
    const std = await buy(db, U(18), 'u18-new', 'standard', 'new')
    await mkOrder(db, U(18), 'ord-u18-up', 'pro', 5450, 'upgrade', std.id, 1450)
    await mkOrder(db, U(18), 'ord-u18-ext', 'standard', 2900, 'extend', std.id)
    const mark = async (id: string, on: boolean) =>
      (await as<{ ok: boolean }>(db, 'service_role', 'SELECT public.mark_subscription_cancel($1, $2) AS ok', [id, on])).rows[0].ok
    assert.equal(await mark(std.id, true), true)
    const marked = (await stateOf(db, U(18)))[0] as SubRow & { cancel_requested_at: Date | null }
    assert.ok(marked.cancel_requested_at, 'subscription_state shows the mark to the server')
    assert.equal(await mark(std.id, true), true, 'marking again is allowed (retry)')
    const before = await subsOf(db, U(18))
    await rejectsCode(record(db, U(18), 'ord-u18-up', 'pk-u18-up', 'pro', 5450), 'BS017')
    await rejectsCode(record(db, U(18), 'ord-u18-ext', 'pk-u18-ext', 'standard', 2900), 'BS017')
    assert.deepEqual(await subsOf(db, U(18)), before)
    assert.deepEqual([await paymentStatus(db, 'ord-u18-up'), await paymentStatus(db, 'ord-u18-ext')], [undefined, undefined])
    // 토스가 환불을 거절 → 표시를 지우면 다시 된다
    assert.equal(await mark(std.id, false), true)
    assert.equal(await mark(std.id, false), false, 'nothing to clear')
    await record(db, U(18), 'ord-u18-up', 'pk-u18-up', 'pro', 5450)
    assert.deepEqual(await shape(db, U(18)), [['standard', 'cancelled'], ['pro', 'active']])
    // 이미 끝난 구독(업그레이드가 먼저 기록됨)에는 표시할 수 없다 → 서버는 환불하지 않는다
    assert.equal(await mark(std.id, true), false)
    assert.equal(await mark('00000000-0000-4000-8000-00000000dead', true), false)
  })

  it('a marked pass that ended another way before the refund finished: cancel_subscription still records the refund on its payment', async () => {
    const std = await buy(db, U(19), 'u19-new', 'standard', 'new')
    await as(db, 'service_role', 'SELECT public.mark_subscription_cancel($1, true)', [std.id])
    await as(db, 'service_role', 'SELECT * FROM public.cancel_active_subscriptions($1)', [U(19)])
    assert.deepEqual([await shape(db, U(19)), await paymentStatus(db, 'ord-u19-new')], [[['standard', 'cancelled']], 'confirmed'])
    const ok = (await as<{ ok: boolean }>(db, 'service_role', 'SELECT public.cancel_subscription($1, true, $2) AS ok', [std.id, '환불'])).rows[0].ok
    assert.equal(ok, true)
    assert.equal(await paymentStatus(db, 'ord-u19-new'), 'cancelled')
    // 표시가 없는 끝난 구독은 007과 같이 FALSE (결제 행을 건드리지 않는다)
    const other = await buy(db, U(19), 'u19-again', 'standard', 'new')
    await as(db, 'service_role', 'SELECT * FROM public.cancel_active_subscriptions($1)', [U(19)])
    const no = (await as<{ ok: boolean }>(db, 'service_role', 'SELECT public.cancel_subscription($1, true, $2) AS ok', [other.id, '환불'])).rows[0].ok
    assert.deepEqual([no, await paymentStatus(db, 'ord-u19-again')], [false, 'confirmed'])
  })

  it('the payment must match its order: another amount, plan or user → 23505, nothing recorded', async () => {
    const cur = (await activeOf(db, U(5)))!
    await mkOrder(db, U(5), 'ord-u5-ext', 'pro', 6900, 'extend', cur.id)
    await rejectsCode(record(db, U(5), 'ord-u5-ext', 'pk-u5-ext', 'pro', 10), '23505')
    await rejectsCode(record(db, U(5), 'ord-u5-ext', 'pk-u5-ext', 'standard', 6900), '23505')
    await rejectsCode(record(db, U(6), 'ord-u5-ext', 'pk-u5-ext', 'pro', 6900), '23505')
    assert.equal(await countOf(db, U(5), 'scheduled'), 0)
    assert.equal(await paymentStatus(db, 'ord-u5-ext'), undefined)
  })

  it('pending payment row → confirmed and linked to the scheduled pass; replay is idempotent and changes nothing', async () => {
    const cur = (await activeOf(db, U(5)))!
    await as(db, 'service_role', `INSERT INTO public.payments (user_id, order_id, payment_key, plan_type, amount, status) VALUES ($1, 'ord-u5-ext', 'pk-u5-ext', 'pro', 6900, 'pending')`, [U(5)])
    const sub = await record(db, U(5), 'ord-u5-ext', 'pk-u5-ext', 'pro', 6900)
    assert.equal(sub.status, 'scheduled')
    const p = (await db.query<{ status: string; subscription_id: string }>(`SELECT status, subscription_id FROM public.payments WHERE order_id = 'ord-u5-ext'`)).rows[0]
    assert.deepEqual(p, { status: 'confirmed', subscription_id: sub.id })
    const snapshot = await subsOf(db, U(5))
    const replay = await record(db, U(5), 'ord-u5-ext', 'pk-u5-ext', 'pro', 6900)
    assert.deepEqual(replay, sub)
    assert.deepEqual(await subsOf(db, U(5)), snapshot)
    assert.equal(cur.id, (await activeOf(db, U(5)))?.id)
  })

  it('orders without a change kind (old server, pre-016 orders, no order row): 015 behaviour — supersede now', async () => {
    // 예전 서버가 만든 주문: 새 컬럼을 적지 않는다
    await as(db, 'service_role', `INSERT INTO public.payment_orders (order_id, user_id, plan_type, amount, expires_at) VALUES ('ord-u8-old1', $1, 'standard', 2900, NOW() + interval '30 minutes')`, [U(8)])
    const std = await record(db, U(8), 'ord-u8-old1', 'pk-u8-old1', 'standard', 2900)
    assert.equal(std.status, 'active')
    // 주문 행이 아예 없는 호출 (015 시험이 쓰는 모양)
    const pro = await record(db, U(8), 'ord-u8-none', 'pk-u8-none', 'pro', 6900)
    assert.deepEqual(await shape(db, U(8)), [['standard', 'cancelled'], ['pro', 'active']])
    // 같은 요금제를 예전 방식으로 또 결제해도 예약이 아니라 대체다(예전 서버는 주문 단계에서 막는다)
    const again = await record(db, U(8), 'ord-u8-none2', 'pk-u8-none2', 'pro', 6900)
    assert.deepEqual([again.status, await countOf(db, U(8), 'active'), await countOf(db, U(8), 'scheduled')], ['active', 1, 0])
    assert.notEqual(again.id, pro.id)
  })

  it('upgrade (and an old-style replace) while a pass is scheduled: the scheduled pass moves behind the new period, same length', async () => {
    await buy(db, U(9), 'u9-new', 'standard', 'new')
    const scheduled = await buy(db, U(9), 'u9-ext', 'standard', 'extend')
    const pro = await buy(db, U(9), 'u9-up', 'pro', 'upgrade', 4000)
    let moved = (await subsOf(db, U(9))).find(s => s.id === scheduled.id)!
    assert.deepEqual([moved.status, moved.start_date.getTime(), moved.end_date.getTime()], ['scheduled', pro.end_date.getTime(), pro.end_date.getTime() + 30 * DAY])
    assert.deepEqual(await shape(db, U(9)), [['standard', 'cancelled'], ['standard', 'scheduled'], ['pro', 'active']])
    // 예전 방식의 대체(주문 행 없음)도 예약을 새 기간 뒤로 옮긴다 — 예약이 활성 기간 안에 묻히지 않는다
    const replaced = await record(db, U(9), 'ord-u9-old', 'pk-u9-old', 'pro', 6900)
    moved = (await subsOf(db, U(9))).find(s => s.id === scheduled.id)!
    assert.deepEqual([moved.status, moved.start_date.getTime()], ['scheduled', replaced.end_date.getTime()])
  })

  it('promotion on read: nothing happens before the end; after it the old pass is expired and the scheduled one is active with its own period (no gap)', async () => {
    const cur = await buy(db, U(10), 'u10-new', 'pro', 'new')
    const next = await buy(db, U(10), 'u10-down', 'standard', 'downgrade')
    await age(db, U(10), '29 days 23 hours')
    assert.deepEqual((await stateOf(db, U(10))).map(s => [s.id, s.status]), [[cur.id, 'active'], [next.id, 'scheduled']], '1 hour before the end: unchanged')

    await age(db, U(10), '1 hour 1 second')
    const state = await stateOf(db, U(10))
    assert.deepEqual(state.map(s => [s.id, s.plan_type, s.status]), [[next.id, 'standard', 'active']])
    const rows = await subsOf(db, U(10))
    const old = rows.find(s => s.id === cur.id)!
    assert.deepEqual([old.status, old.cancelled_at], ['expired', null])
    assert.equal(state[0].start_date.getTime(), old.end_date.getTime(), 'the new period starts exactly where the old one ended')
    assert.equal(state[0].end_date.getTime() - state[0].start_date.getTime(), 30 * DAY)
    assert.deepEqual([await countOf(db, U(10), 'active'), await countOf(db, U(10), 'scheduled')], [1, 0])
    // 다시 읽어도 그대로
    assert.deepEqual((await stateOf(db, U(10))).map(s => s.id), [next.id])
  })

  it('promotion is also applied by the write paths: recording a payment and cancelling see the promoted state', async () => {
    const cur = await buy(db, U(11), 'u11-new', 'pro', 'new')
    const next = await buy(db, U(11), 'u11-down', 'standard', 'downgrade')
    // 연장 주문을 Pro 기준으로 만들어 둔 뒤 Pro가 끝났다 → 기록할 때 올라온 Standard가 지금의 활성 구독이다 → 거절
    await mkOrder(db, U(11), 'ord-u11-stale', 'pro', 6900, 'new')
    await age(db, U(11), '30 days 1 minute')
    await rejectsCode(record(db, U(11), 'ord-u11-stale', 'pk-u11-stale', 'pro', 6900), 'BS017')
    // 올라온 Standard 위에서 연장은 된다
    const promoted = (await stateOf(db, U(11)))[0]
    assert.deepEqual([promoted.id, promoted.status], [next.id, 'active'])
    const ext = await buy(db, U(11), 'u11-ext', 'standard', 'extend')
    assert.equal(ext.start_date.getTime(), promoted.end_date.getTime())
    assert.equal((await subsOf(db, U(11))).find(s => s.id === cur.id)?.status, 'expired')
  })

  it('promoted very late (after the scheduled period is over too): expired, never active; the user is free', async () => {
    await buy(db, U(12), 'u12-new', 'standard', 'new')
    await buy(db, U(12), 'u12-ext', 'standard', 'extend')
    await age(db, U(12), '61 days')
    assert.deepEqual(await stateOf(db, U(12)), [])
    assert.deepEqual(await shape(db, U(12)), [['standard', 'expired'], ['standard', 'expired']])
  })

  it('cancel_subscription on the scheduled pass: cancelled with its payment (refund path); the current pass and its payment stay', async () => {
    const cur = await buy(db, U(13), 'u13-new', 'pro', 'new')
    const next = await buy(db, U(13), 'u13-down', 'standard', 'downgrade')
    const call = async (id: string) => (await as<{ ok: boolean }>(db, 'service_role', 'SELECT public.cancel_subscription($1, true, $2) AS ok', [id, '예약 취소'])).rows[0].ok
    assert.equal(await call(next.id), true)
    const rows = await subsOf(db, U(13))
    assert.deepEqual(rows.map(s => [s.id, s.status]), [[cur.id, 'active'], [next.id, 'cancelled']])
    assert.ok(rows[1].cancelled_at instanceof Date)
    assert.deepEqual([await paymentStatus(db, 'ord-u13-new'), await paymentStatus(db, 'ord-u13-down')], ['confirmed', 'cancelled'])
    assert.equal(await call(next.id), false, 'already cancelled')
    assert.equal(await call(uid(999)), false, 'unknown id')
    // 취소한 뒤에는 다시 예약할 수 있다
    assert.equal((await buy(db, U(13), 'u13-ext', 'pro', 'extend')).status, 'scheduled')
  })

  it('the current pass is refund-cancelled while one is scheduled: the scheduled pass starts now, same length', async () => {
    const cur = (await activeOf(db, U(13)))!
    const next = (await subsOf(db, U(13))).find(s => s.status === 'scheduled')!
    await age(db, U(13), '5 days')
    assert.equal((await as<{ ok: boolean }>(db, 'service_role', 'SELECT public.cancel_subscription($1, true, $2) AS ok', [cur.id, '사용자 요청'])).rows[0].ok, true)
    const state = await stateOf(db, U(13))
    assert.deepEqual(state.map(s => [s.id, s.status]), [[next.id, 'active']])
    near(state[0].start_date, Date.now())
    assert.equal(state[0].end_date.getTime() - state[0].start_date.getTime(), 30 * DAY)
    assert.equal(await paymentStatus(db, 'ord-u13-new'), 'cancelled')
  })

  it('cancel_active_subscriptions (downgrade to free): refused with BS016 while a pass is scheduled, nothing changes; fine once it is gone', async () => {
    const cur = await buy(db, U(14), 'u14-new', 'pro', 'new')
    const next = await buy(db, U(14), 'u14-down', 'standard', 'downgrade')
    const before = await subsOf(db, U(14))
    const call = () => as<{ cancelled_count: number; remaining_active: number }>(db, 'service_role', 'SELECT * FROM public.cancel_active_subscriptions($1)', [U(14)])
    await rejectsCode(call(), 'BS016')
    assert.deepEqual(await subsOf(db, U(14)), before)
    await as(db, 'service_role', 'SELECT public.cancel_subscription($1, true, $2)', [next.id, '예약 취소'])
    assert.deepEqual((await call()).rows[0], { cancelled_count: 1, remaining_active: 0 })
    assert.deepEqual(await shape(db, U(14)), [['pro', 'cancelled'], ['standard', 'cancelled']])
    assert.equal(await paymentStatus(db, 'ord-u14-new'), 'confirmed', 'downgrade to free does not refund (unchanged)')
    assert.equal(cur.status, 'active')
    assert.deepEqual((await call()).rows[0], { cancelled_count: 0, remaining_active: 0 })
    await rejectsCode(as(db, 'service_role', 'SELECT * FROM public.cancel_active_subscriptions(NULL)'), '22004')
    await rejectsCode(as(db, 'service_role', 'SELECT * FROM public.subscription_state(NULL)'), '22004')
  })

  it('downgrade to free after the scheduled pass has started cancels that (now active) pass', async () => {
    await buy(db, U(15), 'u15-new', 'pro', 'new')
    const next = await buy(db, U(15), 'u15-down', 'standard', 'downgrade')
    await age(db, U(15), '30 days 1 minute')
    const r = (await as<{ cancelled_count: number; remaining_active: number }>(db, 'service_role', 'SELECT * FROM public.cancel_active_subscriptions($1)', [U(15)])).rows[0]
    assert.deepEqual(r, { cancelled_count: 1, remaining_active: 0 })
    assert.deepEqual((await subsOf(db, U(15))).map(s => [s.plan_type, s.status]), [['pro', 'expired'], ['standard', 'cancelled']])
    assert.equal((await subsOf(db, U(15))).find(s => s.id === next.id)?.status, 'cancelled')
  })

  it('other users are never touched', async () => {
    const mine = await subsOf(db, U(3))
    await buy(db, U(16), 'u16-new', 'pro', 'new')
    await buy(db, U(16), 'u16-ext', 'pro', 'extend')
    await age(db, U(16), '31 days')
    await stateOf(db, U(16))
    assert.deepEqual(await subsOf(db, U(3)), mine)
  })

  it('search_path cannot be hijacked: a pg_temp table named subscriptions is not used', async () => {
    await db.exec(`SET ROLE service_role; CREATE TEMP TABLE subscriptions (LIKE public.subscriptions INCLUDING DEFAULTS); RESET ROLE;`)
    try {
      await buy(db, U(17), 'u17-new', 'standard', 'new')
      await stateOf(db, U(17))
      assert.equal(Number((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_temp.subscriptions')).rows[0].n), 0)
      assert.equal(await countOf(db, U(17), 'active'), 1)
    } finally {
      await db.exec('DROP TABLE pg_temp.subscriptions')
    }
  })

  it('documented rollback works in the documented order, and is blocked while scheduled rows exist', async () => {
    const rb = await newDb(true)
    try {
      await buy(rb, U(1), 'rb-new', 'pro', 'new')
      const next = await buy(rb, U(1), 'rb-ext', 'pro', 'extend')
      const restoreCheck = `ALTER TABLE public.subscriptions DROP CONSTRAINT IF EXISTS subscriptions_status_check;
        ALTER TABLE public.subscriptions ADD CONSTRAINT subscriptions_status_check CHECK (status IN ('active', 'cancelled', 'expired'));`
      // 1) 예약 행이 남아 있으면 4)에서 막힌다 (문서: 먼저 0으로)
      await rejectsCode(rb.exec(restoreCheck), '23514')
      await as(rb, 'service_role', 'SELECT public.cancel_subscription($1, true, $2)', [next.id, '016 되돌리기'])
      assert.equal(Number((await rb.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.subscriptions WHERE status = 'scheduled'`)).rows[0].n), 0)
      // 2) 함수 본문: 015 전체 재실행 + 007의 cancel_subscription 블록
      await rb.exec(M015)
      const block = M007.slice(M007.indexOf('CREATE OR REPLACE FUNCTION public.cancel_subscription'))
      await rb.exec(block.slice(0, block.indexOf('$$;') + 3))
      await rb.exec('ALTER FUNCTION public.cancel_subscription(uuid, boolean, text) SET search_path = public, pg_temp')
      // 3) 4)
      await rb.exec('DROP FUNCTION IF EXISTS public.subscription_state(uuid); DROP FUNCTION IF EXISTS public.promote_scheduled_subscription(uuid);')
      await rb.exec('DROP INDEX IF EXISTS public.uq_subscriptions_one_scheduled_per_user;')
      await rb.exec(restoreCheck)

      const body = (await rb.query<{ ok: boolean }>(`SELECT pg_get_functiondef('public.record_confirmed_payment(uuid, text, text, text, integer, integer)'::regprocedure) LIKE '%change_kind%' AS ok`)).rows[0].ok
      assert.equal(body, false, '015 body is back')
      // 새 서버는 되돌린 DB에서 예전 방식으로 동작한다
      const repo = createSupabaseSubscriptionRepository(pgliteSupabase(rb))
      assert.equal(await repo.getSubscriptionState(U(1)), null)
      const subs = new SubscriptionService(repo, okGateway().gateway, { retryDelaysMs: [] })
      const orders = new PaymentOrderService(createSupabasePaymentOrderRepository(pgliteSupabase(rb)), subs)
      assert.equal((await subs.getPlanState(U(1))).legacy, true)
      await assert.rejects(orders.createOrder(U(1), 'pro'), (e: any) => e?.body?.code === 'ALREADY_SUBSCRIBED')
      const o = await orders.createOrder(U(1), 'standard')
      assert.deepEqual([o.kind, o.amount], ['replace', 2900])
      const s = await orders.confirm(U(1), { paymentKey: 'pk-rb-replace', orderId: o.orderId, planType: 'standard', amount: 2900 })
      assert.equal(s.status, 'active')
      assert.equal(await countOf(rb, U(1), 'active'), 1)
      assert.equal((await subs.downgradeToFree(U(1))).planType, 'free')
    } finally {
      await rb.close()
    }
  })
})

function okGateway() {
  const calls = { confirm: [] as [string, string, number][], cancel: [] as string[] }
  /** 승인 요청이 n개 모일 때까지 모두 붙잡아 둔다 — 두 결제가 "둘 다 승인 전 검사를 통과하고 둘 다 토스에서 승인된" 상태를 만든다 */
  let barrier: { need: number; waiting: (() => void)[] } | null = null
  const gateway: PaymentGateway = {
    async confirmPayment(k, o, a) {
      calls.confirm.push([k, o, a])
      const hook = hooks.confirm
      hooks.confirm = null
      if (hook) await hook()
      const b = barrier
      if (b) {
        await new Promise<void>((resolve) => {
          b.waiting.push(resolve)
          if (b.waiting.length >= b.need) { barrier = null; for (const go of b.waiting) go() }
        })
      }
      return { success: true, paymentKey: k, orderId: o }
    },
    async cancelPayment(k) {
      calls.cancel.push(k)
      const hook = hooks.cancel
      hooks.cancel = null
      if (hook) await hook()
      return { success: true, paymentKey: k }
    },
    async lookupPayment() { throw new Error('lookup not expected') },
  }
  /** 토스 승인·취소 호출 중에 한 번 실행할 일 (겹친 요청 재현) */
  const hooks = { confirm: null as null | (() => Promise<void>), cancel: null as null | (() => Promise<void>) }
  return { gateway, calls, hooks, holdUntil: (need: number) => { barrier = { need, waiting: [] } } }
}

/**
 * 서버 전체(HTTP 라우트 → 서비스 → Supabase repository)를 실제 테이블·함수에 붙인다 — 구독과 주문 모두.
 * 두 DB 모양에서 돌린다: 새 서버는 016 전에도(예전 방식으로) 맞게 동작하고, 016 뒤에는 새 규칙대로 동작해야 한다.
 */
for (const dbShape of ['015 only (016 not applied yet)', '016 applied'] as const) {
  const migrated = dbShape === '016 applied'

  describe(`server on a real database — ${dbShape}`, () => {
    let db: PGlite
    let server: Server
    let url = ''
    let n = 0
    const gw = okGateway()

    const post = (path: string, body: unknown, user: string) =>
      fetch(`${url}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...bearer(user) }, body: JSON.stringify(body) })
    const get = async (path: string, user: string) => (await (await fetch(`${url}${path}`, { headers: bearer(user) })).json()) as any
    const plan = async (user: string) => (await get('/api/payment/subscription', user)).user.planType as string

    async function order(user: string, planType: 'standard' | 'pro') {
      const r = await post('/api/payment/orders', { planType }, user)
      return { status: r.status, body: (await r.json()) as any }
    }
    async function confirm(user: string, orderId: string, planType: 'standard' | 'pro', amount: number, paymentKey = `pk_${migrated ? 'm' : 'l'}_${++n}`) {
      const r = await post('/api/payment/confirm', { paymentKey, orderId, planType, amount }, user)
      return { status: r.status, body: (await r.json()) as any, paymentKey }
    }
    /** 주문 발급 → 서버가 정한 금액으로 승인 */
    async function buyHttp(user: string, planType: 'standard' | 'pro') {
      const o = await order(user, planType)
      assert.equal(o.status, 201, JSON.stringify(o.body))
      const c = await confirm(user, o.body.order.orderId, planType, o.body.order.amount)
      assert.equal(c.status, 200, JSON.stringify(c.body))
      return { order: o.body.order, subscription: c.body.subscription, paymentKey: c.paymentKey }
    }

    before(async () => {
      db = await newDb(migrated)
      const auth = await import('../src/lib/auth')
      auth.setTokenVerifier(testVerifier)
      const subscriptionService = new SubscriptionService(createSupabaseSubscriptionRepository(pgliteSupabase(db)), gw.gateway, { retryDelaysMs: [] })
      const paymentOrderService = new PaymentOrderService(createSupabasePaymentOrderRepository(pgliteSupabase(db)), subscriptionService)
      const { createApp } = await import('../src/app')
      server = createApp({ subscriptionService, paymentOrderService, rateLimits: false }).listen(0)
      await new Promise(r => server.once('listening', r))
      url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    })

    after(async () => {
      await new Promise(r => server?.close(r))
      await db?.close()
    })

    it('free user buys Standard: /quote says new at the list price, the order and the charge agree', async () => {
      const q = await get('/api/payment/quote', U(1))
      assert.equal(q.success, true)
      assert.deepEqual([q.user.planType, q.scheduled, q.freeDowngrade.available], ['free', null, true])
      assert.deepEqual([q.quotes.standard.kind, q.quotes.standard.amount, q.quotes.pro.kind, q.quotes.pro.amount], ['new', 2900, 'new', 6900])
      const b = await buyHttp(U(1), 'standard')
      assert.deepEqual([b.order.kind, b.order.amount, b.order.credit], ['new', 2900, 0])
      assert.deepEqual(gw.calls.confirm.at(-1), [b.paymentKey, b.order.orderId, 2900])
      assert.equal(await plan(U(1)), 'standard')
    })

    if (!migrated) {
      it('without 016 the server behaves as before: same plan refused, another paid plan replaces now at the list price, nothing is scheduled', async () => {
        await age(db, U(1), '14 days 23 hours')
        const q = await get('/api/payment/quote', U(1))
        assert.deepEqual([q.quotes.standard.available, q.quotes.standard.code], [false, 'ALREADY_SUBSCRIBED'])
        assert.deepEqual([q.quotes.pro.kind, q.quotes.pro.available, q.quotes.pro.amount, q.quotes.pro.credit], ['replace', true, 6900, 0])
        const same = await order(U(1), 'standard')
        assert.equal(same.status, 409)
        assert.deepEqual([same.body.code, same.body.currentPlan], ['ALREADY_SUBSCRIBED', 'standard'])

        const b = await buyHttp(U(1), 'pro')
        assert.deepEqual([b.order.kind, b.order.amount, b.subscription.status], ['replace', 6900, 'active'])
        assert.deepEqual(await shape(db, U(1)), [['standard', 'cancelled'], ['pro', 'active']])
        const sub = await get('/api/payment/subscription', U(1))
        assert.deepEqual([sub.user.planType, sub.scheduled], ['pro', null])
        assert.equal((await post('/api/payment/scheduled/cancel', {}, U(1))).status, 404)
        const r = await post('/api/payment/change-plan', { newPlan: 'free' }, U(1))
        assert.deepEqual([r.status, ((await r.json()) as any).newPlan], [200, 'free'])
      })

      // 권장 배포 순서(서버 → 016)에서 실제로 지나가는 구간: 표시 함수가 없다. 아래 시험이 016을 적용하기 전에 실행한다
      it('without 016 there is no refund mark: /cancel refunds and cancels in the old order (no credit exists to double-spend)', async () => {
        const repo = createSupabaseSubscriptionRepository(pgliteSupabase(db))
        const std = await buyHttp(U(20), 'standard')
        assert.equal(await repo.markSubscriptionCancel(std.subscription.id, true), null)
        const refunds = gw.calls.cancel.length
        assert.equal((await post('/api/payment/cancel', {}, U(20))).status, 200)
        assert.deepEqual(gw.calls.cancel.slice(refunds), [std.paymentKey])
        assert.equal(await plan(U(20)), 'free')
      })

      it('applying 016 under the running server: an order issued before it is still recorded the old way; the next one follows the new rules', async () => {
        await buyHttp(U(2), 'standard')
        const before016 = await order(U(2), 'pro') // 예전 방식의 주문(가격표 금액, 종류 없음)
        assert.deepEqual([before016.status, before016.body.order.kind, before016.body.order.amount], [201, 'replace', 6900])

        await db.exec(M016)

        const c = await confirm(U(2), before016.body.order.orderId, 'pro', 6900)
        assert.equal(c.status, 200, JSON.stringify(c.body))
        assert.deepEqual(await shape(db, U(2)), [['standard', 'cancelled'], ['pro', 'active']])
        // 이제 같은 요금제는 연장이다
        const q = await get('/api/payment/quote', U(2))
        assert.deepEqual([q.quotes.pro.kind, q.quotes.pro.available, q.quotes.standard.kind], ['extend', true, 'downgrade'])
        const ext = await buyHttp(U(2), 'pro')
        assert.deepEqual([ext.order.kind, ext.subscription.status], ['extend', 'scheduled'])
        assert.deepEqual([await countOf(db, U(2), 'active'), await countOf(db, U(2), 'scheduled')], [1, 1])
      })
      return
    }

    it('upgrade with about 15 days left: the server quotes 6900 − 1450 = 5450, refuses any other amount, charges exactly that', async () => {
      // 15일 + 1시간 남게: 크레딧 1454.03 → 결제 5445.97 → 10원 올림 5450 (시험이 1시간 안에 끝나는 한 같은 값)
      await age(db, U(1), '14 days 23 hours')
      const q = await get('/api/payment/quote', U(1))
      assert.deepEqual([q.quotes.pro.kind, q.quotes.pro.price, q.quotes.pro.amount, q.quotes.pro.credit], ['upgrade', 6900, 5450, 1450])
      assert.deepEqual([q.quotes.standard.kind, q.quotes.standard.amount], ['extend', 2900])

      const o = await order(U(1), 'pro')
      assert.deepEqual([o.status, o.body.order.kind, o.body.order.amount, o.body.order.credit], [201, 'upgrade', 5450, 1450])
      const tossCalls = gw.calls.confirm.length
      // 금액 변조: 더 싸게, 가격표 금액으로, 다른 요금제로 — 토스에 묻기 전에 400
      for (const amount of [100, 5440, 6900]) {
        const bad = await confirm(U(1), o.body.order.orderId, 'pro', amount)
        assert.equal(bad.status, 400)
        assert.equal(bad.body.error, '주문 정보와 결제 정보가 일치하지 않습니다.')
      }
      assert.equal((await confirm(U(1), o.body.order.orderId, 'standard', 5450)).status, 400)
      assert.equal(gw.calls.confirm.length, tossCalls)
      assert.equal(await plan(U(1)), 'standard')

      const ok = await confirm(U(1), o.body.order.orderId, 'pro', 5450)
      assert.equal(ok.status, 200)
      assert.deepEqual(gw.calls.confirm.at(-1), [ok.paymentKey, o.body.order.orderId, 5450])
      assert.deepEqual([ok.body.subscription.planType, ok.body.subscription.status], ['pro', 'active'])
      assert.deepEqual(await shape(db, U(1)), [['standard', 'cancelled'], ['pro', 'active']])
      const row = (await activeOf(db, U(1)))!
      assert.equal(row.amount, 5450)
      near(row.start_date, Date.now())
      const stored = (await db.query<{ change_kind: string; credit_amount: number; base_subscription_id: string }>(
        'SELECT change_kind, credit_amount, base_subscription_id FROM public.payment_orders WHERE order_id = $1', [o.body.order.orderId])).rows[0]
      assert.deepEqual([stored.change_kind, stored.credit_amount], ['upgrade', 1450])
    })

    it('same plan = extension: scheduled from the current end, shown by /subscription; a second one and a downgrade are refused', async () => {
      const cur = (await activeOf(db, U(1)))!
      const b = await buyHttp(U(1), 'pro')
      assert.deepEqual([b.order.kind, b.order.amount, b.subscription.status], ['extend', 6900, 'scheduled'])
      assert.equal(new Date(b.order.startsAt).getTime(), cur.end_date.getTime())
      assert.equal(new Date(b.subscription.startDate).getTime(), cur.end_date.getTime())
      const sub = await get('/api/payment/subscription', U(1))
      assert.deepEqual([sub.user.planType, sub.user.subscription.id, sub.user.subscription.status], ['pro', cur.id, 'active'])
      assert.deepEqual([sub.scheduled.planType, sub.scheduled.amount, new Date(sub.scheduled.startDate).getTime()], ['pro', 6900, cur.end_date.getTime()])
      assert.equal((await get(`/api/payment/orders/${b.order.orderId}`, U(1))).order.subscription.status, 'scheduled')

      for (const p of ['pro', 'standard'] as const) {
        const again = await order(U(1), p)
        assert.deepEqual([again.status, again.body.code], [409, 'SCHEDULED_EXISTS'])
      }
      const q = await get('/api/payment/quote', U(1))
      assert.deepEqual([q.quotes.pro.available, q.quotes.standard.available, q.freeDowngrade.available], [false, false, false])
    })

    it('downgrade to free is refused while a pass is scheduled; cancelling the scheduled pass refunds it in full, then free works', async () => {
      const blocked = await post('/api/payment/change-plan', { newPlan: 'free' }, U(1))
      assert.equal(blocked.status, 409)
      assert.equal(((await blocked.json()) as any).code, 'SCHEDULED_EXISTS')
      assert.equal(await plan(U(1)), 'pro')

      const scheduledKey = (await db.query<{ payment_key: string }>(`SELECT payment_key FROM public.subscriptions WHERE user_id = $1 AND status = 'scheduled'`, [U(1)])).rows[0].payment_key
      const refunds = gw.calls.cancel.length
      const r = await post('/api/payment/scheduled/cancel', {}, U(1))
      assert.equal(r.status, 200)
      assert.deepEqual(gw.calls.cancel.slice(refunds), [scheduledKey], 'Toss cancel (full amount) of the scheduled payment, nothing else')
      const payment = (await db.query<{ status: string; cancel_reason: string }>('SELECT status, cancel_reason FROM public.payments WHERE payment_key = $1', [scheduledKey])).rows[0]
      assert.deepEqual(payment, { status: 'cancelled', cancel_reason: '예약 취소(사용자 요청)' })
      assert.deepEqual([await countOf(db, U(1), 'active'), await countOf(db, U(1), 'scheduled')], [1, 0])
      assert.equal((await get('/api/payment/subscription', U(1))).scheduled, null)
      assert.equal((await post('/api/payment/scheduled/cancel', {}, U(1))).status, 404)
      assert.equal(gw.calls.cancel.length, refunds + 1)

      const free = await post('/api/payment/change-plan', { newPlan: 'free' }, U(1))
      assert.deepEqual([free.status, ((await free.json()) as any).newPlan], [200, 'free'])
      assert.equal(await plan(U(1)), 'free')
    })

    it('lower paid plan = scheduled downgrade; when the current pass ends /subscription answers the scheduled plan with its own period', async () => {
      const pro = await buyHttp(U(3), 'pro')
      const std = await buyHttp(U(3), 'standard')
      assert.deepEqual([std.order.kind, std.order.amount, std.subscription.status, std.subscription.planType], ['downgrade', 2900, 'scheduled', 'standard'])
      assert.equal(std.subscription.startDate, pro.subscription.endDate)
      assert.equal(await plan(U(3)), 'pro')

      await age(db, U(3), '29 days 23 hours')
      assert.equal(await plan(U(3)), 'pro', 'one hour before the end')
      await age(db, U(3), '1 hour 1 second')
      const sub = await get('/api/payment/subscription', U(3))
      assert.deepEqual([sub.user.planType, sub.user.subscription.id, sub.user.subscription.status, sub.scheduled], ['standard', std.subscription.id, 'active', null])
      const days = (new Date(sub.user.subscription.endDate).getTime() - new Date(sub.user.subscription.startDate).getTime()) / DAY
      assert.equal(days, 30)
      assert.deepEqual(await shape(db, U(3)), [['pro', 'expired'], ['standard', 'active']])
      assert.equal(await countOf(db, U(3), 'active'), 1)
      // 올라온 요금제 기준으로 견적이 나온다
      const q = await get('/api/payment/quote', U(3))
      assert.deepEqual([q.quotes.standard.kind, q.quotes.pro.kind], ['extend', 'upgrade'])
    })

    it('two upgrades at once, both approved at Toss: the database records one and refuses the other (BS017) → that payment is refunded', async () => {
      await buyHttp(U(4), 'standard')
      await age(db, U(4), '14 days 23 hours')
      const a = (await order(U(4), 'pro')).body.order
      const b = (await order(U(4), 'pro')).body.order
      assert.deepEqual([a.amount, b.amount], [5450, 5450])
      const toss = gw.calls.confirm.length
      const refunds = gw.calls.cancel.length
      gw.holdUntil(2)
      const [ra, rb] = await Promise.all([confirm(U(4), a.orderId, 'pro', 5450), confirm(U(4), b.orderId, 'pro', 5450)])
      assert.deepEqual([ra.status, rb.status].sort(), [200, 409])
      const loser = ra.status === 409 ? ra : rb
      assert.deepEqual([loser.body.code, loser.body.error], ['PLAN_STATE_CHANGED', PLAN_STATE_REFUNDED_MESSAGE])
      assert.deepEqual(await shape(db, U(4)), [['standard', 'cancelled'], ['pro', 'active']])
      assert.equal(gw.calls.confirm.length - toss, 2, 'both passed the pre-check and were approved at Toss')
      assert.deepEqual(gw.calls.cancel.slice(refunds), [loser.paymentKey], 'the losing payment was cancelled at Toss')
      const payments = (await db.query<{ status: string }>(`SELECT status FROM public.payments WHERE user_id = $1 ORDER BY created_at`, [U(4)])).rows.map(p => p.status)
      assert.deepEqual(payments, ['confirmed', 'confirmed'], 'Standard + one Pro; no pending row left behind')
    })

    it('an extension and a downgrade at once, both approved at Toss: exactly one scheduled pass (BS016 for the other) → refunded', async () => {
      await buyHttp(U(5), 'pro')
      const ext = (await order(U(5), 'pro')).body.order
      const down = (await order(U(5), 'standard')).body.order
      assert.deepEqual([ext.kind, down.kind], ['extend', 'downgrade'])
      const toss = gw.calls.confirm.length
      const refunds = gw.calls.cancel.length
      gw.holdUntil(2)
      const [re, rd] = await Promise.all([confirm(U(5), ext.orderId, 'pro', 6900), confirm(U(5), down.orderId, 'standard', 2900)])
      assert.deepEqual([re.status, rd.status].sort(), [200, 409])
      const loser = re.status === 409 ? re : rd
      assert.equal(loser.body.code, 'PLAN_STATE_CHANGED')
      assert.deepEqual([await countOf(db, U(5), 'active'), await countOf(db, U(5), 'scheduled')], [1, 1])
      assert.equal(gw.calls.confirm.length - toss, 2)
      assert.deepEqual(gw.calls.cancel.slice(refunds), [loser.paymentKey])
      const statuses = (await db.query<{ status: string }>('SELECT status FROM public.payments WHERE user_id = $1', [U(5)])).rows.map(p => p.status)
      assert.deepEqual(statuses, ['confirmed', 'confirmed'], 'the refunded payment left no row (pending removed)')
      assert.equal(await plan(U(5)), 'pro')
    })

    if (migrated) {
      // PR #291 리뷰 H1의 순서 그대로: /cancel이 토스에서 Standard를 환불하는 동안 업그레이드 승인이 끝까지 간다
      it('refund of the current pass overlapping an upgrade confirm: the user gets the refund OR the credit, never both', async () => {
        const std = await buyHttp(U(20), 'standard')
        const up = (await order(U(20), 'pro')).body.order
        // 방금 산 Standard라 크레딧이 거의 전부다(지나간 몇 ms만큼 10원 단위로 줄 수 있다)
        assert.equal(up.kind, 'upgrade')
        assert.ok(up.credit >= 2890 && up.amount + up.credit === 6900, JSON.stringify(up))
        const toss = gw.calls.confirm.length
        const refunds = gw.calls.cancel.length
        let upgrade: Awaited<ReturnType<typeof confirm>> | null = null
        gw.hooks.cancel = async () => { upgrade = await confirm(U(20), up.orderId, 'pro', up.amount) }
        const cancel = await post('/api/payment/cancel', {}, U(20))
        assert.equal(cancel.status, 200)
        assert.deepEqual([upgrade!.status, upgrade!.body.code], [409, 'PLAN_STATE_CHANGED'])
        assert.equal(gw.calls.confirm.length, toss, 'the upgrade was refused before Toss')
        assert.deepEqual(gw.calls.cancel.slice(refunds), [std.paymentKey])
        assert.deepEqual(await shape(db, U(20)), [['standard', 'cancelled']])
        assert.equal(await plan(U(20)), 'free')
      })

      it('the upgrade is already approved at Toss when the refund marks the pass: the database refuses it (BS017) → the upgrade payment is refunded, the pass stays until its own refund', async () => {
        const std = await buyHttp(U(21), 'standard')
        const up = (await order(U(21), 'pro')).body.order
        const refunds = gw.calls.cancel.length
        gw.hooks.confirm = async () => {
          await as(db, 'service_role', 'SELECT public.mark_subscription_cancel($1, true)', [std.subscription.id])
        }
        const r = await confirm(U(21), up.orderId, 'pro', up.amount)
        assert.deepEqual([r.status, r.body.code, r.body.error], [409, 'PLAN_STATE_CHANGED', PLAN_STATE_REFUNDED_MESSAGE])
        assert.deepEqual(gw.calls.cancel.slice(refunds), [r.paymentKey])
        assert.deepEqual(await shape(db, U(21)), [['standard', 'active']])
        // 표시가 있는 동안: 견적은 거절, 주문도 409
        const q = await get('/api/payment/quote', U(21))
        assert.deepEqual([q.quotes.pro.available, q.quotes.pro.code, q.quotes.standard.available], [false, 'CANCEL_IN_PROGRESS', false])
        assert.equal((await order(U(21), 'pro')).status, 409)
        // /cancel이 마저 끝난다
        assert.equal((await post('/api/payment/cancel', {}, U(21))).status, 200)
        assert.deepEqual([await shape(db, U(21)), await plan(U(21))], [[['standard', 'cancelled']], 'free'])
      })

      it('the upgrade was recorded first: /cancel of the old pass finds it gone → 409, Toss refund is not called', async () => {
        const std = await buyHttp(U(22), 'standard')
        await buyHttp(U(22), 'pro')
        const refunds = gw.calls.cancel.length
        // /cancel이 Standard를 읽은 뒤에 업그레이드가 기록된 상황: 표시 단계가 거절한다
        const repo = createSupabaseSubscriptionRepository(pgliteSupabase(db))
        assert.equal(await repo.markSubscriptionCancel(std.subscription.id, true), false)
        assert.equal(gw.calls.cancel.length, refunds)
        assert.equal(await plan(U(22)), 'pro')
      })
    }

    it('an order made before the state changed is refused at confirm, before Toss (409 PLAN_STATE_CHANGED)', async () => {
      await buyHttp(U(6), 'standard')
      const stale = (await order(U(6), 'pro')).body.order
      await buyHttp(U(6), 'pro') // 다른 주문으로 먼저 업그레이드
      const toss = gw.calls.confirm.length
      const r = await confirm(U(6), stale.orderId, 'pro', stale.amount)
      assert.deepEqual([r.status, r.body.code], [409, 'PLAN_STATE_CHANGED'])
      assert.equal(gw.calls.confirm.length, toss)
      assert.equal(await countOf(db, U(6), 'active'), 1)
    })

    it('what the previous server version does still works on this database (same function signatures, orders without a change kind)', async () => {
      // 예전 서버: 주문에 새 컬럼을 적지 않고, 같은 요금제는 주문 단계에서 막고, 다른 유료 요금제는 가격표 금액으로 바로 기록한다
      await as(db, 'service_role', `INSERT INTO public.payment_orders (order_id, user_id, plan_type, amount, expires_at) VALUES ('ord-old-std', $1, 'standard', 2900, NOW() + interval '30 minutes')`, [U(7)])
      await record(db, U(7), 'ord-old-std', 'pk-old-std', 'standard', 2900)
      await as(db, 'service_role', `INSERT INTO public.payment_orders (order_id, user_id, plan_type, amount, expires_at) VALUES ('ord-old-pro', $1, 'pro', 6900, NOW() + interval '30 minutes')`, [U(7)])
      const pro = await record(db, U(7), 'ord-old-pro', 'pk-old-pro', 'pro', 6900)
      assert.deepEqual(await shape(db, U(7)), [['standard', 'cancelled'], ['pro', 'active']])
      // 예전 서버의 읽기(findActiveSubscription)와 새 서버의 읽기가 같은 답을 한다
      const repo = createSupabaseSubscriptionRepository(pgliteSupabase(db))
      assert.equal((await repo.findActiveSubscription(U(7), new Date()))?.id, pro.id)
      assert.equal(await plan(U(7)), 'pro')
      // 예전 서버의 환불 취소(cancel_subscription)와 무료로 내리기(cancel_active_subscriptions)
      assert.equal(await repo.cancelSubscription(pro.id, { paymentCancelled: true, reason: '사용자 요청' }), true)
      assert.equal(await paymentStatus(db, 'ord-old-pro'), 'cancelled')
      await record(db, U(7), 'ord-old-pro2', 'pk-old-pro2', 'pro', 6900)
      assert.deepEqual(await repo.cancelActiveSubscriptions(U(7)), { cancelled: 1, remaining: 0 })
      assert.equal(await plan(U(7)), 'free')
    })
  })
}
