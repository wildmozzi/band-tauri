/**
 * P2-30: docs/migrations/017_room_pa_mix.sql 을 PGlite(WASM PostgreSQL)에서 실행해
 * RLS 켜짐·정책 없음, PUBLIC/anon/authenticated 권한 없음, service_role 권한 있음, 크기 상한, 방 삭제 연쇄,
 * 재실행 안전, 되돌리기(DROP TABLE) 뒤 다시 실행을 검증한다. 운영 DB에는 실행하지 않는다(사람 승인 뒤 따로).
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'fs'
import { join } from 'path'
import { PGlite } from '@electric-sql/pglite'

const MIGRATION = readFileSync(join(__dirname, '..', '..', 'docs', 'migrations', '017_room_pa_mix.sql'), 'utf8')

const HOST = '11111111-1111-4111-8111-111111111111'
const ROOM = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ROOM2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const MIX = JSON.stringify({ v: 1, master: { gain: 0.8 }, channels: { [HOST]: { gain: 0.5, pan: -0.25, muted: true } } })

let db: PGlite

const STUB = `
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE ROLE someone_else NOLOGIN;
  CREATE TABLE public.rooms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title TEXT NOT NULL,
    host_id UUID NOT NULL
  );
  GRANT ALL ON public.rooms TO anon, authenticated, service_role;
  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role, someone_else;
  -- Supabase의 기본 권한 흉내: public 스키마에 새로 만드는 테이블은 anon·authenticated·service_role에게 모두 열린다
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
`

async function as<T>(role: string, sql: string, params: unknown[] = []) {
  await db.exec(`SET ROLE ${role}`)
  try {
    return await db.query<T>(sql, params)
  } finally {
    await db.exec('RESET ROLE')
  }
}

before(async () => {
  db = new PGlite()
  await db.exec(STUB)
  await db.query(`INSERT INTO public.rooms (id, title, host_id) VALUES ($1, 'jam', $3), ($2, 'other', $3)`, [ROOM, ROOM2, HOST])
  await db.exec(MIGRATION)
  // 재실행 안전
  await db.exec(MIGRATION)
})

after(async () => {
  await db?.close()
})

describe('migration 017: room_pa_mix', () => {
  it('turns RLS on and defines no policy', async () => {
    const rls = await db.query<{ relrowsecurity: boolean }>(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.room_pa_mix'::regclass`)
    assert.equal(rls.rows[0].relrowsecurity, true)
    const policies = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'room_pa_mix'`)
    assert.equal(policies.rows[0].n, 0)
  })

  it('leaves no privilege for PUBLIC, anon or authenticated — even with Supabase-style default grants', async () => {
    const grants = await db.query<{ grantee: string }>(
      `SELECT DISTINCT grantee FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = 'room_pa_mix'`,
    )
    const grantees = grants.rows.map(r => r.grantee)
    for (const role of ['PUBLIC', 'anon', 'authenticated', 'someone_else']) assert.ok(!grantees.includes(role), `${role} must hold no privilege`)
    assert.ok(grantees.includes('service_role'))
    for (const role of ['anon', 'authenticated']) {
      for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) {
        const r = await db.query<{ ok: boolean }>(`SELECT has_table_privilege($1, 'public.room_pa_mix', $2) AS ok`, [role, priv])
        assert.equal(r.rows[0].ok, false, `${role} ${priv}`)
      }
    }
  })

  for (const role of ['anon', 'authenticated', 'someone_else']) {
    it(`${role} cannot read or write a mix`, async () => {
      await as('service_role', `INSERT INTO public.room_pa_mix (room_id, mix) VALUES ($1, $2::jsonb) ON CONFLICT (room_id) DO UPDATE SET mix = EXCLUDED.mix`, [ROOM, MIX])
      await assert.rejects(as(role, 'SELECT * FROM public.room_pa_mix'), /permission denied/)
      await assert.rejects(as(role, `INSERT INTO public.room_pa_mix (room_id, mix) VALUES ($1, '{}'::jsonb)`, [ROOM2]), /permission denied/)
      await assert.rejects(as(role, `UPDATE public.room_pa_mix SET mix = '{}'::jsonb`), /permission denied/)
      await assert.rejects(as(role, 'DELETE FROM public.room_pa_mix'), /permission denied/)
    })
  }

  it('service_role reads and upserts; the mix round-trips', async () => {
    await as('service_role', `INSERT INTO public.room_pa_mix (room_id, mix, updated_by) VALUES ($1, $2::jsonb, $3)
      ON CONFLICT (room_id) DO UPDATE SET mix = EXCLUDED.mix, updated_by = EXCLUDED.updated_by`, [ROOM, MIX, HOST])
    const r = await as<{ mix: unknown; updated_by: string; updated_at: Date }>('service_role', 'SELECT mix, updated_by, updated_at FROM public.room_pa_mix WHERE room_id = $1', [ROOM])
    assert.deepEqual(r.rows[0].mix, JSON.parse(MIX))
    assert.equal(r.rows[0].updated_by, HOST)
    assert.ok(r.rows[0].updated_at)
  })

  it('rejects a mix over 8 KB and a room that does not exist', async () => {
    // 압축되지 않게 서로 다른 값으로 채운다
    const big = JSON.stringify({ v: 1, master: { gain: 1 }, pad: Array.from({ length: 2000 }, (_, i) => `${i}-${Math.sin(i)}`) })
    await assert.rejects(as('service_role', `INSERT INTO public.room_pa_mix (room_id, mix) VALUES ($1, $2::jsonb)`, [ROOM2, big]), /check constraint/)
    await assert.rejects(
      as('service_role', `INSERT INTO public.room_pa_mix (room_id, mix) VALUES ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '{}'::jsonb)`),
      /foreign key/,
    )
  })

  it('deleting the room deletes its mix (ON DELETE CASCADE)', async () => {
    await as('service_role', `INSERT INTO public.room_pa_mix (room_id, mix) VALUES ($1, $2::jsonb)`, [ROOM2, MIX])
    await db.query('DELETE FROM public.rooms WHERE id = $1', [ROOM2])
    const r = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.room_pa_mix WHERE room_id = $1', [ROOM2])
    assert.equal(r.rows[0].n, 0)
  })

  it('rollback is one DROP TABLE that leaves rooms alone, and the migration runs again afterwards', async () => {
    const before = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.rooms')
    await db.exec('DROP TABLE IF EXISTS public.room_pa_mix;')
    await assert.rejects(db.query('SELECT 1 FROM public.room_pa_mix'), /does not exist/)
    const afterDrop = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.rooms')
    assert.equal(afterDrop.rows[0].n, before.rows[0].n)
    // 되돌린 뒤 다시 실행: 빈 테이블, 같은 권한
    await db.exec(MIGRATION)
    const empty = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.room_pa_mix')
    assert.equal(empty.rows[0].n, 0)
    await assert.rejects(as('authenticated', 'SELECT * FROM public.room_pa_mix'), /permission denied/)
    await as('service_role', `INSERT INTO public.room_pa_mix (room_id, mix) VALUES ($1, $2::jsonb)`, [ROOM, MIX])
  })

  it('the file documents the rollback and never touches other objects', () => {
    assert.match(MIGRATION, /되돌리기/)
    assert.match(MIGRATION, /DROP TABLE IF EXISTS public\.room_pa_mix/)
    const statements = MIGRATION.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
    assert.ok(!/\b(ALTER|DROP|UPDATE|DELETE)\b[^;]*\bpublic\.rooms\b/i.test(statements), 'must not change public.rooms')
    assert.ok(!/CREATE\s+(OR\s+REPLACE\s+)?(FUNCTION|POLICY|TRIGGER)/i.test(statements), 'no functions, policies or triggers')
  })
})
