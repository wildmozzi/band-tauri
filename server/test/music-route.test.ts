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
process.env.UPLOAD_DIR = uploadDir // createApp이 readServerConfig로 읽는다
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

async function start(stemSeparation: StemSvc, separateStems: (p: string) => Promise<SeparationResult> = fakeSeparate): Promise<string> {
  const { createApp } = await import('../src/app')
  const server = createApp({ supabase: null, verifyToken: testVerifier, rateLimits: false, stemSeparation, separateStems }).listen(0)
  servers.push(server)
  await new Promise(r => server.once('listening', r))
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`
}

function upload(url: string, user: string, name = 'song.mp3', body: Uint8Array = MP3, route = 'separate-stems') {
  const fd = new FormData()
  fd.append('file', new Blob([body]), name)
  return fetch(`${url}/api/music/${route}`, { method: 'POST', body: fd, headers: bearer(user) })
}

/** 업로드 폴더에 multer 이름(<시각>_<이름>)으로 남은 파일 */
const leftovers = (sanitized: string) => fs.readdirSync(uploadDir).filter(n => n.endsWith(`_${sanitized}`))

const STORAGE_UNAVAILABLE = { success: false, code: 'storage-unavailable', error: '지금은 저장할 수 없어요. 잠시 뒤 다시 해 주세요.' }

const rows = [row({}), row({ id: '00000000-0000-4000-8000-000000000002', user_id: 'bob', storage_folder: 'bob/x' })]
const inserted: StemSeparationRow[] = []
/** 마지막 memoryService의 저장소 객체 — 실패 뒤 고아가 남지 않았는지 본다 */
let lastObjects: Map<string, unknown> = new Map()
function memoryService(opts: { failPut?: boolean; failFirstPut?: boolean; failSign?: boolean; failInsert?: boolean; failDeleteRow?: boolean } = {}): StemSvc {
  const mem = memoryStorage('audio-stems')
  lastObjects = mem.objects
  let storage = mem.adapter
  if (opts.failPut) storage = { ...storage, put: async () => { throw new Error('s3 down C:/secret') } }
  if (opts.failFirstPut) {
    let n = 0
    const put = storage.put.bind(storage)
    storage = { ...storage, put: async (...a: Parameters<typeof put>) => { if (n++ === 0) throw new Error('first put fails'); return put(...a) } }
  }
  if (opts.failSign) storage = { ...storage, signedGetUrl: async () => { throw new Error('sign down') } }
  const repos: StemRepos = {
    separations: {
      findActiveFilenamesByPrefix: async () => [],
      insert: async r => {
        if (opts.failInsert) throw new Error('db down postgres://secret')
        inserted.push(r as StemSeparationRow)
      },
      listCompletedByUser: async () => [],
      findById: async id => rows.find(r => r.id === id) ?? null,
      deleteById: async () => { if (opts.failDeleteRow) throw new Error('relation stem_separations: connection refused 10.0.0.5') },
      listExpired: async () => [],
      deleteByIds: async () => {},
    },
    storage,
    legacy: null,
  }
  return new StemSeparationService(repos, () => new Date(), 3600)
}

before(async () => {
  StemSeparationService = (await import('../src/services/stemSeparationService')).StemSeparationService
})

after(() => {
  for (const s of servers) s.close()
  fs.rmSync(base, { recursive: true, force: true })
})

describe('POST /api/music/separate-stems with an injected separator', () => {
  it('without storage: 503 storage-unavailable before running the separator (no local fallback)', async () => {
    const url = await start(new StemSeparationService(null))
    const before = seen.length
    const r = await upload(url, 'alice', 'no-store.mp3')
    assert.equal(r.status, 503)
    assert.deepEqual(await r.json(), STORAGE_UNAVAILABLE)
    assert.equal(seen.length, before, 'separator not called')
    assert.deepEqual(leftovers('no-store.mp3'), [])
  })

  it('storage put fails: 503 storage-unavailable, no local file names, stems and mp3 removed', async () => {
    const url = await start(memoryService({ failPut: true }))
    const r = await upload(url, 'alice', 'put-fail.mp3')
    assert.equal(r.status, 503)
    const text = await r.text()
    assert.deepEqual(JSON.parse(text), STORAGE_UNAVAILABLE)
    assert.ok(!text.includes('secret'))
    assert.deepEqual(leftovers('put-fail.mp3'), [])
    assert.deepEqual(leftovers('put-fail_vocals.wav'), [])
    assert.deepEqual(leftovers('put-fail_drums.wav'), [])
  })

  it('one stem fails to upload: 503, no success with missing stems, no record, uploaded stems removed', async () => {
    const url = await start(memoryService({ failFirstPut: true }))
    const records = inserted.length
    const r = await upload(url, 'alice', 'partial.mp3')
    assert.equal(r.status, 503)
    assert.deepEqual(await r.json(), STORAGE_UNAVAILABLE)
    assert.equal(inserted.length, records, 'no record saved')
    assert.equal(lastObjects.size, 0, 'the stem that did upload is removed')
    assert.deepEqual(leftovers('partial_vocals.wav'), [])
    assert.deepEqual(leftovers('partial_drums.wav'), [])
  })

  it('signing the stem URLs fails: 503, not 200 with empty stems, no record, uploads removed', async () => {
    const url = await start(memoryService({ failSign: true }))
    const records = inserted.length
    const r = await upload(url, 'alice', 'sign-fail.mp3')
    assert.equal(r.status, 503)
    assert.deepEqual(await r.json(), STORAGE_UNAVAILABLE)
    assert.equal(inserted.length, records, 'no record saved')
    assert.equal(lastObjects.size, 0)
  })

  it('saving the record fails: 503 storage-unavailable, not 200 — uploaded stems removed, nothing half-saved', async () => {
    const url = await start(memoryService({ failInsert: true }))
    const records = inserted.length
    const r = await upload(url, 'alice', 'db-fail.mp3')
    assert.equal(r.status, 503)
    const text = await r.text()
    assert.deepEqual(JSON.parse(text), STORAGE_UNAVAILABLE)
    assert.ok(!text.includes('secret'))
    assert.equal(inserted.length, records, 'no record saved')
    assert.equal(lastObjects.size, 0, 'stems uploaded before the DB write are removed')
    assert.deepEqual(leftovers('db-fail.mp3'), [])
    assert.deepEqual(leftovers('db-fail_vocals.wav'), [])
    assert.deepEqual(leftovers('db-fail_drums.wav'), [])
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
    assert.equal(path.dirname(seen[seen.length - 1]), uploadDir, 'separator gets the uploaded file in the upload dir')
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

  it('DB row delete fails: 500 with a fixed message, no internal DB text', async () => {
    const url = await start(memoryService({ failDeleteRow: true }))
    const r = await fetch(`${url}/api/music/stem-separation/${rows[0].id}`, { method: 'DELETE', headers: bearer('alice') })
    assert.equal(r.status, 500)
    const text = await r.text()
    assert.deepEqual(JSON.parse(text), { success: false, error: '분리 기록 삭제에 실패했습니다.' })
    assert.ok(!text.includes('10.0.0.5') && !text.includes('stem_separations'))
  })

  it('without storage: 503 before auth (unchanged order)', async () => {
    const url = await start(new StemSeparationService(null))
    const r = await fetch(`${url}/api/music/stem-separation/${rows[0].id}`, { method: 'DELETE' })
    assert.equal(r.status, 503)
  })
})

describe('#307 6번: 올린 파일 정리는 한 곳(finally)', () => {
  it('separate-stems: 분리 실패·예외·형식 거부 모두 올린 MP3를 남기지 않는다', async () => {
    const failing = async (p: string): Promise<SeparationResult> => { seen.push(p); return { success: false, error: 'C:/secret/path stderr' } }
    let url = await start(memoryService(), failing)
    let r = await upload(url, 'alice', 'fail-one.mp3')
    assert.equal(r.status, 500)
    assert.deepEqual(await r.json(), { success: false, error: '음원 분리에 실패했습니다.' })
    assert.deepEqual(leftovers('fail-one.mp3'), [])

    const throwing = async (p: string): Promise<SeparationResult> => { seen.push(p); throw new Error('boom') }
    url = await start(memoryService(), throwing)
    r = await upload(url, 'alice', 'throw-one.mp3')
    assert.equal(r.status, 500)
    assert.deepEqual(await r.json(), { success: false, error: '음원 분리 중 오류가 발생했습니다.' })
    assert.deepEqual(leftovers('throw-one.mp3'), [])

    url = await start(memoryService())
    r = await upload(url, 'alice', 'not-mp3.mid', new Uint8Array([0x4d, 0x54, 0x68, 0x64]))
    assert.equal(r.status, 400)
    assert.deepEqual(await r.json(), { success: false, error: 'MP3 파일만 업로드 가능합니다.' })
    assert.deepEqual(leftovers('not-mp3.mid'), [])

    r = await upload(url, 'alice', 'fake.mp3', new Uint8Array([1, 2, 3, 4]))
    assert.equal(r.status, 400)
    assert.deepEqual(await r.json(), { success: false, error: '파일 내용이 MP3 형식이 아닙니다.' })
    assert.deepEqual(leftovers('fake.mp3'), [])
  })

  it('upload-score: MP3 → MIDI는 준비 중 — 501 amt-not-available, 가짜 MIDI를 만들지 않고 올린 MP3도 지운다', async () => {
    const url = await start(new StemSeparationService(null))
    const before = new Set(fs.readdirSync(uploadDir))
    const r = await upload(url, 'alice', 'amt-song.mp3', MP3, 'upload-score')
    assert.equal(r.status, 501)
    assert.deepEqual(await r.json(), { success: false, code: 'amt-not-available', error: 'MP3 → MIDI 변환은 준비 중이에요.' })
    assert.deepEqual(fs.readdirSync(uploadDir).filter(n => !before.has(n)), [], 'no fake .mid, no leftover mp3')
  })

  it('upload-score: 서명 불일치는 지우고, MIDI 원본은 소유자 기록과 함께 남긴다 (응답 그대로)', async () => {
    const url = await start(new StemSeparationService(null))
    let r = await upload(url, 'alice', 'bad-score.mid', new Uint8Array([1, 2, 3, 4]), 'upload-score')
    assert.equal(r.status, 400)
    assert.deepEqual(await r.json(), { success: false, error: '파일 내용이 확장자와 일치하지 않습니다.' })
    assert.deepEqual(leftovers('bad-score.mid'), [])

    r = await upload(url, 'alice', 'good-score.mid', new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6]), 'upload-score')
    assert.equal(r.status, 200)
    const body = await r.json() as { fileName: string; fileType: string; message: string }
    assert.equal(body.fileType, 'midi')
    assert.equal(body.message, '파일 업로드 성공')
    assert.deepEqual(leftovers('good-score.mid'), [body.fileName])
    const dl = await fetch(`${url}/api/music/file/${body.fileName}`, { headers: bearer('alice') })
    assert.equal(dl.status, 200, 'owner recorded: the uploader can download it')
    assert.equal((await fetch(`${url}/api/music/file/${body.fileName}`, { headers: bearer('bob') })).status, 403)
  })
})

describe('#307 6번: stem-history·stem-separation은 503(저장소 없음) → 401(requireAuth) 순서 그대로', () => {
  it('저장소 없음: 토큰이 없어도 503', async () => {
    const url = await start(new StemSeparationService(null))
    const r = await fetch(`${url}/api/music/stem-history`)
    assert.equal(r.status, 503)
    assert.deepEqual(await r.json(), { success: false, error: 'Supabase not configured' })
  })

  it('저장소 있음: 토큰 없음·틀림은 같은 401 본문, 맞으면 200', async () => {
    const url = await start(memoryService())
    for (const headers of [undefined, { Authorization: 'Bearer nope' }]) {
      for (const [method, route] of [['GET', 'stem-history'], ['DELETE', `stem-separation/${rows[0].id}`]] as const) {
        const r = await fetch(`${url}/api/music/${route}`, { method, headers })
        assert.equal(r.status, 401, `${method} ${route}`)
        assert.deepEqual(await r.json(), { success: false, error: '로그인이 필요합니다.' })
      }
    }
    const r = await fetch(`${url}/api/music/stem-history`, { headers: bearer('alice') })
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), { success: true, separations: [] })
  })
})
