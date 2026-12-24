/**
 * C1 회귀 테스트: /api/music/file/:filename 경로 순회 + 인증 + 소유자 검사
 * 재현: GET /api/music/file/..%2F..%2Fsecret → Express 5가 %2F를 디코딩해 업로드 디렉터리 밖 파일을 읽던 문제
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import type { Server } from 'http'
import { bearer, testVerifier } from './helpers'
import { memoryStorage } from './fakes/memoryStorage'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'band-c1-'))
const uploadDir = path.join(base, 'a', 'uploads')
fs.mkdirSync(uploadDir, { recursive: true })
const SECRET = 'SUPABASE_SERVICE_KEY=leaked'
fs.writeFileSync(path.join(base, 'secret.txt'), SECRET) // 업로드 디렉터리의 두 단계 위
fs.writeFileSync(path.join(base, 'a', 'victim.txt'), 'do not delete')
process.env.UPLOAD_DIR = uploadDir
// 실패 경로를 네트워크·외부 프로그램 없이 결정적으로 만든다: replicate는 토큰이 없으면 바로 실패하고
// (local은 Python을 띄우므로 쓰지 않는다 — local 경로는 demucs-local-timer.test.ts가 따로 본다), Audiveris는 없는 경로를 가리킨다.
// 둘 다 createApp이 readServerConfig(composition.ts)로 읽으므로 그 전에 둔다.
process.env.DEMUCS_PROVIDER = 'replicate'
process.env.REPLICATE_API_TOKEN = ''
process.env.AUDIVERIS_BAT = path.join(base, 'no-audiveris', 'Audiveris.bat')

let server: Server
let url = ''
let uploads: import('../src/lib/uploads').Uploads

before(async () => {
  const { createUploads, readUploadsConfig } = await import('../src/lib/uploads')
  // 앱과 같은 Uploads 객체(소유자 기록 캐시 공유)를 테스트도 쓴다
  uploads = createUploads(readUploadsConfig())
  const { createApp } = await import('../src/app')
  // 음원 분리는 저장소가 없으면 분리 전에 503이다(#307 6번) — 분리 실패 문구를 보려면 저장소가 있어야 한다
  const { StemSeparationService } = await import('../src/services/stemSeparationService')
  const stemSeparation = new StemSeparationService({
    separations: {
      findActiveFilenamesByPrefix: async () => [], insert: async () => {}, listCompletedByUser: async () => [],
      findById: async () => null, deleteById: async () => {}, listExpired: async () => [], deleteByIds: async () => {},
    },
    storage: memoryStorage('audio-stems').adapter,
    legacy: null,
  })
  server = createApp({ supabase: null, verifyToken: testVerifier, uploads, stemSeparation }).listen(0)
  await new Promise(r => server.once('listening', r))
  const addr = server.address() as { port: number }
  url = `http://127.0.0.1:${addr.port}`

  fs.writeFileSync(path.join(uploadDir, '123_score.xml'), '<score/>')
  uploads.recordOwner('123_score.xml', 'alice')
})

after(() => {
  server?.close()
  fs.rmSync(base, { recursive: true, force: true })
})

describe('resolveUploadPath (whitelist)', () => {
  it('rejects traversal, separators, dotfiles and non-strings', () => {
    for (const bad of ['../secret.txt', '..', '.owners.json', 'a/b.xml', 'a\\b.xml', '..%2Fx', '', 'x'.repeat(300), '/etc/passwd', 'C:\\x', 'a..b', null, 1]) {
      assert.equal(uploads.resolvePath(bad), null, `should reject ${String(bad)}`)
    }
  })
  it('accepts plain names inside the upload dir', () => {
    const p = uploads.resolvePath('123_score.xml')
    assert.equal(p, path.join(uploads.dir, '123_score.xml'))
  })
})

describe('GET /api/music/file/:filename', () => {
  it('requires authentication', async () => {
    const r = await fetch(`${url}/api/music/file/123_score.xml`)
    assert.equal(r.status, 401)
  })

  it('does not leak files outside the upload dir (encoded traversal)', async () => {
    for (const p of ['..%2F..%2Fsecret.txt', '..%5C..%5Csecret.txt', '%2E%2E%2F%2E%2E%2Fsecret.txt']) {
      const r = await fetch(`${url}/api/music/file/${p}`, { headers: bearer('alice') })
      const body = await r.text()
      assert.notEqual(r.status, 200, `status for ${p}`)
      assert.ok(!body.includes(SECRET), `leaked secret via ${p}`)
    }
  })

  it('rejects the owner registry dotfile', async () => {
    const r = await fetch(`${url}/api/music/file/.owners.json`, { headers: bearer('alice') })
    assert.equal(r.status, 400)
  })

  it('forbids non-owners', async () => {
    const r = await fetch(`${url}/api/music/file/123_score.xml`, { headers: bearer('mallory') })
    assert.equal(r.status, 403)
  })

  it('serves the file to its owner', async () => {
    const r = await fetch(`${url}/api/music/file/123_score.xml`, { headers: bearer('alice') })
    assert.equal(r.status, 200)
    assert.equal(await r.text(), '<score/>')
  })
})

describe('DELETE /api/music/file/:filename', () => {
  it('requires authentication', async () => {
    const r = await fetch(`${url}/api/music/file/123_score.xml`, { method: 'DELETE' })
    assert.equal(r.status, 401)
    assert.ok(fs.existsSync(path.join(uploadDir, '123_score.xml')))
  })

  it('cannot delete files outside the upload dir', async () => {
    const r = await fetch(`${url}/api/music/file/..%2Fvictim.txt`, { method: 'DELETE', headers: bearer('alice') })
    assert.notEqual(r.status, 200)
    assert.ok(fs.existsSync(path.join(base, 'a', 'victim.txt')))
  })

  it('forbids non-owners', async () => {
    const r = await fetch(`${url}/api/music/file/123_score.xml`, { method: 'DELETE', headers: bearer('mallory') })
    assert.equal(r.status, 403)
    assert.ok(fs.existsSync(path.join(uploadDir, '123_score.xml')))
  })

  it('lets the owner delete', async () => {
    const r = await fetch(`${url}/api/music/file/123_score.xml`, { method: 'DELETE', headers: bearer('alice') })
    assert.equal(r.status, 200)
    assert.ok(!fs.existsSync(path.join(uploadDir, '123_score.xml')))
  })
})

describe('500 responses hide internal error messages', () => {
  it('does not leak the server path when deleting fails', async () => {
    // 디렉터리는 unlinkSync가 EPERM/EISDIR로 실패하고, 그 메시지에는 서버 절대 경로가 들어 있다
    fs.mkdirSync(path.join(uploadDir, '999_dir.xml'))
    uploads.recordOwner('999_dir.xml', 'alice')
    const r = await fetch(`${url}/api/music/file/999_dir.xml`, { method: 'DELETE', headers: bearer('alice') })
    assert.equal(r.status, 500)
    const body = await r.json() as { success: boolean; error: string }
    assert.deepEqual(body, { success: false, error: '파일을 삭제하지 못했습니다.' })
    assert.ok(!JSON.stringify(body).includes(uploadDir) && !/EPERM|EISDIR|unlink/.test(body.error))
  })
})

describe('conversion/separation failures hide internal error text', () => {
  const leaks = (text: string) => text.includes(base) || /[A-Za-z]:[\\/]|Audiveris|REPLICATE|Java|stderr/i.test(text)

  it('separate-stems failure returns a fixed message without paths', async () => {
    const fd = new FormData()
    fd.append('file', new Blob([new Uint8Array([0x49, 0x44, 0x33, 0x03, 0, 0, 0, 0, 0, 0])]), 'song.mp3')
    const r = await fetch(`${url}/api/music/separate-stems`, { method: 'POST', body: fd, headers: bearer('alice') })
    assert.equal(r.status, 500)
    const text = await r.text()
    assert.deepEqual(JSON.parse(text), { success: false, error: '음원 분리에 실패했습니다.' })
    assert.ok(!leaks(text), text)
  })

  it('PDF conversion failure returns a fixed message without paths', async () => {
    const fd = new FormData()
    fd.append('file', new Blob(['%PDF-1.4\n']), 'score.pdf')
    const r = await fetch(`${url}/api/music/upload-score`, { method: 'POST', body: fd, headers: bearer('alice') })
    assert.equal(r.status, 500)
    const text = await r.text()
    assert.deepEqual(JSON.parse(text), { success: false, error: 'PDF 악보를 변환하지 못했습니다.' })
    assert.ok(!leaks(text), text)
  })
})

describe('uploads (M6)', () => {
  it('rejects anonymous uploads before storing the file', async () => {
    const before = fs.readdirSync(uploadDir).length
    const fd = new FormData()
    fd.append('file', new Blob(['<score/>']), 'x.xml')
    const r = await fetch(`${url}/api/music/upload-score`, { method: 'POST', body: fd })
    assert.equal(r.status, 401)
    assert.equal(fs.readdirSync(uploadDir).length, before)
  })

  it('rejects files whose content does not match the extension', async () => {
    const fd = new FormData()
    fd.append('file', new Blob(['MZ not a midi']), 'evil.mid')
    const r = await fetch(`${url}/api/music/upload-score`, { method: 'POST', body: fd, headers: bearer('alice') })
    assert.equal(r.status, 400)
    assert.ok(!fs.readdirSync(uploadDir).some(f => f.endsWith('evil.mid')))
  })

  it('accepts a valid upload and records the owner', async () => {
    const fd = new FormData()
    fd.append('file', new Blob(['<?xml version="1.0"?><score/>']), 'good.xml')
    const r = await fetch(`${url}/api/music/upload-score`, { method: 'POST', body: fd, headers: bearer('alice') })
    assert.equal(r.status, 200)
    const body = await r.json() as { fileName: string }
    assert.equal(uploads.getOwner(body.fileName), 'alice')
    const s = await fetch(`${url}/uploads/${body.fileName}`)
    assert.equal(s.headers.get('content-disposition'), 'attachment')
  })
})
