import type { PGlite } from '@electric-sql/pglite'
import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * 테스트 전용: supabase-js 중 subscriptionRepository·paymentOrderRepository가 쓰는 부분만 PGlite(실제 Postgres)에 연결한다.
 * from().select/insert/update/delete + eq/gt/gte/lt/lte/is/order/limit/maybeSingle, select(…, { count, head }), rpc().
 * 모든 호출은 지정한 역할(기본 service_role — 서버와 같은 권한)로 실행한다.
 *
 * PostgREST와 맞춘 점:
 *  - 없는 함수 호출은 Postgres의 42883 대신 PGRST202(스키마 캐시에 함수 없음)로 돌려준다.
 *  - timestamptz는 ISO 문자열로 돌려준다.
 *  - 스칼라 반환 함수는 값 하나로, 행/테이블 반환 함수는 행 배열로 돌려준다.
 */
type Res = { data: unknown; error: { message: string; code?: string } | null; count?: number | null }
type Filter = [col: string, op: string, value: unknown]

const ident = (s: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`pgliteSupabase: unexpected identifier ${s}`)
  return s
}

const plain = (row: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]))

export function pgliteSupabase(db: PGlite, role = 'service_role'): SupabaseClient {
  // PGlite는 연결이 하나다. SET ROLE ~ RESET ROLE 사이에 다른 호출이 끼지 않게 한 줄로 세운다
  let tail: Promise<unknown> = Promise.resolve()
  const run = (sql: string, params: unknown[]): Promise<Res> => {
    const job = tail.then(async (): Promise<Res> => {
      await db.exec(`SET ROLE ${ident(role)}`)
      try {
        const r = await db.query<Record<string, unknown>>(sql, params)
        return { data: r.rows.map(plain), error: null }
      } catch (e) {
        const err = e as { message: string; code?: string }
        return { data: null, error: { message: err.message, code: err.code } }
      } finally {
        await db.exec('RESET ROLE')
      }
    })
    tail = job.catch(() => undefined)
    return job
  }

  const from = (table: string) => {
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select'
    let values: Record<string, unknown> = {}
    let returning = false
    let single = false
    let countOnly = false
    let limit: number | null = null
    const filters: Filter[] = []
    const orders: string[] = []

    const exec = async (): Promise<Res> => {
      const params: unknown[] = []
      const p = (v: unknown) => { params.push(v); return `$${params.length}` }
      const t = `public.${ident(table)}`
      let sql: string
      if (op === 'insert') {
        const cols = Object.keys(values).map(ident)
        sql = `INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map(c => p(values[c])).join(', ')})`
      } else if (op === 'update') {
        sql = `UPDATE ${t} SET ${Object.keys(values).map(c => `${ident(c)} = ${p(values[c])}`).join(', ')}`
      } else if (op === 'delete') {
        sql = `DELETE FROM ${t}`
      } else {
        sql = `SELECT * FROM ${t}`
      }
      if (filters.length) sql += ` WHERE ${filters.map(([c, o, v]) => (o === 'IS NULL' ? `${ident(c)} IS NULL` : `${ident(c)} ${o} ${p(v)}`)).join(' AND ')}`
      if (op === 'select') {
        if (orders.length) sql += ` ORDER BY ${orders.join(', ')}`
        if (limit !== null) sql += ` LIMIT ${limit}`
      } else if (returning) {
        sql += ' RETURNING *'
      }
      const r = await run(sql, params)
      if (r.error) return r
      const rows = r.data as Record<string, unknown>[]
      if (countOnly) return { data: null, error: null, count: rows.length }
      if (op !== 'select' && !returning) return { data: null, error: null }
      if (!single) return { data: rows, error: null }
      if (rows.length > 1) return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' } }
      return { data: rows[0] ?? null, error: null }
    }

    const q = {
      select(_cols = '*', opts: { count?: string; head?: boolean } = {}) {
        if (op !== 'select') returning = true
        else if (opts.head) countOnly = true
        return q
      },
      insert(v: Record<string, unknown>) { op = 'insert'; values = v; return q },
      update(v: Record<string, unknown>) { op = 'update'; values = v; return q },
      delete() { op = 'delete'; return q },
      eq(c: string, v: unknown) { filters.push([c, '=', v]); return q },
      gt(c: string, v: unknown) { filters.push([c, '>', v]); return q },
      gte(c: string, v: unknown) { filters.push([c, '>=', v]); return q },
      is(c: string, v: null) { if (v !== null) throw new Error('pgliteSupabase: is() supports null only'); filters.push([c, 'IS NULL', null]); return q },
      lt(c: string, v: unknown) { filters.push([c, '<', v]); return q },
      lte(c: string, v: unknown) { filters.push([c, '<=', v]); return q },
      order(c: string, o: { ascending?: boolean } = {}) { orders.push(`${ident(c)} ${o.ascending === false ? 'DESC' : 'ASC'}`); return q },
      limit(n: number) { limit = n; return q },
      maybeSingle() { single = true; return q },
      then<A, B>(res: (r: Res) => A, rej?: (e: unknown) => B) { return exec().then(res, rej) },
    }
    return q
  }

  const rpc = async (fn: string, args: Record<string, unknown>): Promise<Res> => {
    const names = Object.keys(args).map(ident)
    const sql = `SELECT * FROM public.${ident(fn)}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')})`
    const r = await run(sql, Object.values(args))
    if (r.error) {
      if (r.error.code === '42883') {
        return { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn}(${names.join(', ')}) in the schema cache` } }
      }
      return r
    }
    const rows = r.data as Record<string, unknown>[]
    const scalar = rows.length === 1 && Object.keys(rows[0]).length === 1 && fn in rows[0]
    return { data: scalar ? rows[0][fn] : rows, error: null }
  }

  return { from, rpc } as unknown as SupabaseClient
}
