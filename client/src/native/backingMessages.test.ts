// 문구가 빠진 오류 code가 없게: 서버(WS·HTTP)와 엔진 소스의 code를 모아 대조한다
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { BACKING_ERROR_CODES, BackingError, backingErrorCode, backingErrorText, backingReasonText } from './backingMessages'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

describe('음원 오류 문구', () => {
  it('서버가 보내는 code에 모두 문구가 있다', () => {
    const protocol = read('server/src/signaling/protocol.ts')
    const src = [read('server/src/routes/backingTracks.ts'), read('server/src/services/backingTrackService.ts'), read('server/src/signaling/backing.ts')].join('\n')
    const codes = new Set([
      ...[...src.matchAll(/(?:code: |fail\(\d+, |roomId, )'(backing-[a-z-]+)'/g)].map((m) => m[1]),
      ...[...(/ErrorOf<('backing-[^>]+)>/.exec(protocol)?.[1] ?? '').matchAll(/backing-[a-z-]+/g)].map((m) => m[0]),
    ])
    expect(codes.size).toBeGreaterThanOrEqual(16)
    expect([...codes].filter((c) => !BACKING_ERROR_CODES.includes(c))).toEqual([])
  })

  it('엔진이 내는 code에 모두 문구가 있다', () => {
    const dir = 'client/src-tauri/crates/band-engine/src/engine/backing'
    const files = readdirSync(join(ROOT, dir), { recursive: true }).map(String).filter((f) => f.endsWith('.rs')).map((f) => `${dir}/${f}`)
    const src = [...files, 'client/src-tauri/src/commands.rs', 'client/src-tauri/crates/band-engine/src/manager.rs'].map(read).join('\n')
    const codes = new Set([...src.matchAll(/"(backing-[a-z-]+): /g)].map((m) => m[1]))
    expect(codes.size).toBeGreaterThanOrEqual(6)
    expect([...codes].filter((c) => !BACKING_ERROR_CODES.includes(c))).toEqual([])
  })

  it('code를 꺼내고, 모르는 code는 서버 문구나 일반 문구로', () => {
    expect(backingErrorCode('backing-unsynced: 기준 시계를 모름')).toBe('backing-unsynced')
    expect(backingErrorCode(new BackingError('backing-busy', '서버 문구'))).toBe('backing-busy')
    expect(backingErrorCode(new Error('boom'))).toBe('backing-failed')
    expect(backingErrorText('backing-new-code', '새 서버 문구')).toBe('새 서버 문구')
    expect(backingErrorText('backing-new-code')).toBe(backingErrorText('backing-failed'))
  })

  it('서버가 스스로 멈춘 이유만 문구가 있다', () => {
    const by = { clientId: 'A', nickname: '가', action: 'ref-lost', at: 1 }
    expect(backingReasonText({ ...by, reason: 'left' })).toContain('가님')
    expect(backingReasonText({ ...by, reason: 'engine-restart' })).toContain('다시 시작')
    expect(backingReasonText({ ...by, action: 'pause' })).toBeNull()
  })
})
