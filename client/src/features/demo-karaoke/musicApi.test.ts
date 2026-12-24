// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../shared/lib/authHeaders', () => ({ authHeaders: async () => ({ Authorization: 'Bearer t' }) }))

import { separateAudioStems, uploadMusicFile } from './musicApi'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('musicApi (#307 6번)', () => {
  it('음원 분리: 서버가 503 storage-unavailable이면 그 문구로 실패한다 (로컬 파일명 폴백 없음)', async () => {
    vi.stubEnv('VITE_USE_BACKEND_DEMUCS', 'true')
    vi.stubGlobal('fetch', vi.fn(async () => json(503, { success: false, code: 'storage-unavailable', error: '지금은 저장할 수 없어요. 잠시 뒤 다시 해 주세요.' })))
    const r = await separateAudioStems(new File(['x'], 'a.mp3'))
    expect(r).toEqual({ success: false, error: '지금은 저장할 수 없어요. 잠시 뒤 다시 해 주세요.' })
  })

  it('음원 분리: 성공하면 서버가 준 서명 URL을 그대로 쓴다', async () => {
    vi.stubEnv('VITE_USE_BACKEND_DEMUCS', 'true')
    const stems = { vocals: 'https://s.example/v.ogg?sig=1' }
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { success: true, stems, availableStems: ['vocals'], originalFile: 'a.mp3', message: 'ok' })))
    const r = await separateAudioStems(new File(['x'], 'a.mp3'))
    expect(r.stems).toEqual(stems)
  })

  it('악보 올리기: MP3 변환이 준비 중(501 amt-not-available)이면 그 문구로 실패한다 (가짜 결과 없음)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(501, { success: false, code: 'amt-not-available', error: 'MP3 → MIDI 변환은 준비 중이에요.' })))
    const r = await uploadMusicFile(new File(['x'], 'a.mp3'))
    expect(r).toEqual({ success: false, error: 'MP3 → MIDI 변환은 준비 중이에요.' })
  })
})
