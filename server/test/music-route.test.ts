/**
 * #307 6번: createMusicRouter가 음원분리 서비스·분리 함수를 주입받는다 — 같은 응답이 나오는지 주입으로 고정한다.
 * (provider 자체는 바꾸지 않는다. 여기서는 라우트가 provider 결과를 어떻게 응답으로 옮기는지만 본다)
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import type { Server } from 'http'
import { bearer, testVerifier } from './helpers'
import { memoryStorage } from './fakes/memoryStorage'
import type { StemRepos, StemSeparationService as StemSvc } from '../src/services/stemSeparationService'
import type { StemSeparationRow } from '../src/repositories/stemSeparationRepository'
import type { SeparationResult } from '../src/services/demucsProvider'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'band-music-route-'))
const uploadDir = path.join(base, 'uploads')
fs.mkdirSync(uploadDir, { recursive: true })
process.env.UPLOAD_DIR = uploadDir // lib/uploads가 로드 때 읽는다
process.env.STEM_FORMAT = 'wav' // ffmpeg 없이

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0, 0, 0, 0, 0, 0])

function row(over: Partial<StemSeparationRow>): StemSeparationRow {
  return {
    id: '00000000-0000-4000-8000-000000000001', user_id: 'alice', original_filename: 'a.mp3', original_file_size: 1,
    storage_folder: 'alice/00000000-0000-4000-8000-000000000001',
    vocals_url: null, drums_url: null, bass_url: null, piano_url: null, guitar_url: null, other_url: null,
    status: 'completed', ...over,
  }
}

/** 분리 함수 가짜: 받은 경로를 적고, 그 옆에 스템 파일 두 개를 만든다 */
const seen: string[] = []
async function fakeSeparate(filePath: string): Promise<SeparationResult> {
  seen.push(filePath)
  const stem = (n: string) => {
    const p = path.join(path.dirname(filePath), `${path.basename(filePath, '.mp3')}_${n}.wav`)
    fs.writeFileSync(p, `wav-${n}`)
    return p
  }
  const stems = { vocals: stem('vocals'), drums: stem('drums') }
  return { success: true, stems, availableStems: Object.keys(stems) }
}

const servers: Server[] = []
let StemSeparationService: typeof StemSvc

async function start(stemSeparation: StemSvc): Promise<string> {
  const { createApp } = await import('../src/app')
  const server = createApp({ rateLimits: false, stemSeparation, separateStems: fakeSeparate }).listen(0)
  servers.push(server)
  await new Promise(r => server.once('listening', r))
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`
}

function upload(url: string, user: string) {
  const fd = new FormData()
  fd.append('file', new Blob([MP3]), 'song.mp3')
  return fetch(`${url}/api/music/separate-stems`, { method: 'POST', body: fd, headers: bearer(user) })
}

const rows = [row({}), row({ id: '00000000-0000-4000-8000-000000000002', user_id: 'bob', storage_folder: 'bob/x' })]
const inserted: StemSeparationRow[] = []
function memoryService(): StemSvc {
  const repos: StemRepos = {
    separations: {
      findActiveFilenamesByPrefix: async () => [],
      insert: async r => { inserted.push(r as StemSeparationRow) },
      listCompletedByUser: async () => [],
      findById: async id => rows.find(r => r.id === id) ?? null,
      deleteById: async () => {},
      listExpired: async () => [],
      deleteByIds: async () => {},
    },
    storage: memoryStorage('audio-stems').adapter,
    legacy: null,
  }
  return new StemSeparationService(repos, () => new Date(), 3600)
}

before(async () => {
  const auth = await import('../src/lib/auth')
  auth.setTokenVerifier(testVerifier)
  StemSeparationService = (await import('../src/services/stemSeparationService')).StemSeparationService
})

after(() => {
  for (const s of servers) s.close()
  fs.rmSync(base, { recursive: true, force: true })
})

describe('POST /api/music/separate-stems with an injected separator', () => {
  it('without storage: returns local stem file names (unchanged fallback shape)', async () => {
    const url = await start(new StemSeparationService(null))
    const r = await upload(url, 'alice')
    assert.equal(r.status, 200)
    const body = await r.json() as Record<string, unknown>
    assert.equal(seen.length, 1)
    assert.equal(path.dirname(seen[0]), uploadDir, 'separator gets the uploaded file in the upload dir')
    const name = path.basename(seen[0], '.mp3')
    assert.deepEqual(body, {
      success: true,
      stems: { vocals: `${name}_vocals.wav`, drums: `${name}_drums.wav` },
      availableStems: ['vocals', 'drums'],
      originalFile: path.basename(seen[0]),
      message: '음원 분리가 완료되었습니다.',
    })
  })

  it('with storage: uploads stems, saves the record and answers signed URLs', async () => {
    const url = await start(memoryService())
    const r = await upload(url, 'alice')
    assert.equal(r.status, 200)
    const body = await r.json() as { separationId: string; stems: Record<string, string>; availableStems: string[]; originalFile: string }
    assert.deepEqual(body.availableStems.sort(), ['drums', 'vocals'])
    assert.equal(body.originalFile, 'song.mp3')
    assert.equal(inserted.length, 1)
    assert.equal(inserted[0].id, body.separationId)
    assert.equal(inserted[0].user_id, 'alice', 'owner comes from the token')
    assert.equal(inserted[0].storage_folder, `alice/${body.separationId}`)
    assert.ok(!fs.existsSync(seen[seen.length - 1]), 'uploaded mp3 removed after storing')
  })
})

describe('DELETE /api/music/stem-separation/:id (service errors via sendServiceError)', () => {
  it('maps 404 / 403 / 200 like before', async () => {
    const url = await start(memoryService())
    const del = (id: string, user: string) =>
      fetch(`${url}/api/music/stem-separation/${id}`, { method: 'DELETE', headers: bearer(user) })
    let r = await del('00000000-0000-4000-8000-0000000000ff', 'alice')
    assert.equal(r.status, 404)
    assert.deepEqual(await r.json(), { success: false, error: '분리 결과를 찾을 수 없습니다.' })
    r = await del(rows[1].id, 'alice')
    assert.equal(r.status, 403)
    assert.deepEqual(await r.json(), { success: false, error: '삭제 권한이 없습니다.' })
    r = await del(rows[0].id, 'alice')
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), { success: true, message: '분리 결과가 삭제되었습니다.' })
  })

  it('without storage: 503 before auth (unchanged order)', async () => {
    const url = await start(new StemSeparationService(null))
    const r = await fetch(`${url}/api/music/stem-separation/${rows[0].id}`, { method: 'DELETE' })
    assert.equal(r.status, 503)
  })
})
