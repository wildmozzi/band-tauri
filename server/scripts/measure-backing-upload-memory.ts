/**
 * 합주실 음원 올리기의 저장 단계 메모리 측정(P2-38 FZ) — 네트워크 없이, 로컬 HTTP 싱크에 **실제 supabase-js 클라이언트 + 실제 어댑터**
 * (`createSupabaseStorageAdapter`)로 `backingTrackService.upload`와 같은 순서(조각 단위 검사 → `readFile` → `put(Buffer)`)를 밟는다.
 *
 * 실행(저장소 루트에서): `cd server && node --expose-gc --import tsx scripts/measure-backing-upload-memory.ts [MB=20] [동시=1,2]`
 * 출력: 동시 수마다 (a) 살아 있는 메모리 최대(1 ms마다 gc 뒤 `arrayBuffers + heapUsed`) (b) gc 없이 잰 최대(아직 거두지 않은 것 포함).
 * 운영 판정은 (a)가 VM 한도 안인가이고, (b)는 gc가 늦을 때 RSS가 얼마나 부풀 수 있는가다.
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { promises as fsp, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { createSupabaseStorageAdapter } from '../src/storage/supabaseAdapter'
import { validateBackingOggFile } from '../src/lib/backingOgg'

const MB = 1024 * 1024
const size = Number(process.argv[2] ?? 20) * MB
const counts = (process.argv[3] ?? '1,2').split(',').map(Number)
const gc = (globalThis as { gc?: () => void }).gc
if (!gc) throw new Error('node --expose-gc 로 실행할 것')

async function main(): Promise<void> {
  const server = http.createServer((req, res) => {
    req.on('data', () => {})
    req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end('{"Key":"room-tracks/x","Id":"1"}') })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const client = createClient(url, 'service-role-placeholder', { auth: { persistSession: false } })
  const adapter = createSupabaseStorageAdapter(client as never, 'room-tracks', { publicBucket: false })

  const files = Array.from({ length: Math.max(...counts) }, (_, i) => {
    const p = join(tmpdir(), `band-upload-mem-${process.pid}-${i}.ogg`)
    writeFileSync(p, Buffer.alloc(size, 7))
    return p
  })

  /** 올리기 하나의 저장 단계: `backingTrackService.upload`와 같은 순서. `MODE`로 단계를 나눠 잰다(어디서 복사가 생기는지) */
  const mode = process.env.MODE ?? 'put'
  const one = async (i: number) => {
    await validateBackingOggFile(files[i]) // 바이트가 Ogg가 아니라 곧 거부되지만 조각 버퍼(512 KB)를 잡는 것은 같다
    const data = await fsp.readFile(files[i])
    if (mode === 'read') return
    if (mode === 'fetch') {
      await (await fetch(`${url}/storage/v1/object/room-tracks/x`, { method: 'POST', body: data, headers: { 'content-type': 'audio/ogg' } })).text()
      return
    }
    await adapter.put(`env/boot/room/${i}/mix.ogg`, data, { contentType: 'audio/ogg' })
  }

  const run = async (n: number, withGc: boolean): Promise<number> => {
    gc!(); gc!()
    const base = process.memoryUsage()
    const baseline = base.arrayBuffers + base.heapUsed
    let peak = baseline
    const timer = setInterval(() => {
      if (withGc) gc!()
      const m = process.memoryUsage()
      peak = Math.max(peak, m.arrayBuffers + m.heapUsed)
    }, 1)
    await Promise.all(Array.from({ length: n }, (_, i) => one(i)))
    clearInterval(timer)
    return (peak - baseline) / MB
  }

  for (const n of counts) {
    const live = await run(n, true)
    const raw = await run(n, false)
    console.log(`${size / MB} MB × 동시 ${n}: 살아 있는 최대 ${live.toFixed(1)} MB, gc 없이 잰 최대 ${raw.toFixed(1)} MB`)
  }
  files.forEach(p => rmSync(p, { force: true }))
  server.close()
}

main().catch(e => { console.error(e); process.exit(1) })
