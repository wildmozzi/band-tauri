// 엔진 오류 읽기: 코드로 가르고 화면에는 설명만. 코드 목록은 엔진 소스(error.rs)와 같아야 한다
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { engineErrorMessage } from './engineApi'
import { ENGINE_ERROR_CODES, engineErrorCode, isEngineError } from './engineErrors'

describe('엔진 오류 읽기', () => {
  it('"코드: 설명"에서 코드와 설명을 가른다 (문자열·Error)', () => {
    const wire = 'engine-starting: 엔진 시작 중입니다'
    expect(engineErrorCode(wire)).toBe('engine-starting')
    expect(engineErrorMessage(wire)).toBe('엔진 시작 중입니다')
    expect(isEngineError(new Error(wire), 'engine-starting')).toBe(true)
    expect(isEngineError(wire, 'engine-not-running')).toBe(false)
    // 설명 안의 `: `·줄바꿈은 그대로
    expect(engineErrorMessage('device-open-failed: 장치 열기 실패: 0x8889000A\n다시 시도')).toBe('장치 열기 실패: 0x8889000A\n다시 시도')
    expect(engineErrorCode('backing-unsynced: 기준 시계를 모름')).toBe('backing-unsynced')
  })

  it('코드 없는 오류는 code가 null이고 글은 그대로', () => {
    // 엔진 코드의 첫 낱말이 아닌 kebab 머리(`some-thing: …`)는 코드가 아니다 — 앞부분을 떼지 않는다(#323 리뷰 L1)
    for (const text of ['some-thing: 그대로 보여야 한다', '알 수 없는 피어', 'jitterProfile은 0..1 범위여야 합니다: 2', 'UDP 바인드 실패: os error 10048', 'engine-starting', 'Error: boom']) {
      expect(engineErrorCode(text)).toBeNull()
      expect(engineErrorMessage(text)).toBe(text)
    }
    expect(engineErrorCode(new Error('boom'))).toBeNull()
    expect(engineErrorMessage({ a: 1 })).toBe('{"a":1}')
    expect(engineErrorCode(undefined)).toBeNull()
  })

  it('목록에 없는 코드는 code가 null — 글은 엔진 코드의 첫 낱말로 시작하면 코드를 뗀다', () => {
    // engineErrorCode는 Rust `Code::of`처럼 아는 코드만. 화면 글(첫 묶음의 작은 함수)은 첫 낱말만 본다 — 엔진이 이 꼴을 `Code`로만 만든다
    expect(engineErrorCode('engine-new-code: 새 엔진의 코드')).toBeNull()
    expect(engineErrorMessage('engine-new-code: 새 엔진의 코드')).toBe('새 엔진의 코드')
    // 목록의 모든 코드(와 음원 코드)는 글에서 떼어진다 — 새 첫 낱말의 코드를 더하면 engineApi의 CODE_HEAD도 고친다
    for (const code of [...ENGINE_ERROR_CODES, 'backing-stale-track']) expect(engineErrorMessage(`${code}: 설명`)).toBe('설명')
  })

  it('코드 목록이 엔진(error.rs)의 음원 밖 코드와 같다', () => {
    const src = readFileSync(fileURLToPath(new URL('../../src-tauri/crates/band-engine/src/error.rs', import.meta.url)), 'utf8')
    const codes = [...src.matchAll(/=> "([a-z-]+)",/g)].map((m) => m[1]).filter((c) => !c.startsWith('backing-'))
    expect(codes.length).toBeGreaterThanOrEqual(7)
    expect([...codes].sort()).toEqual([...ENGINE_ERROR_CODES].sort())
  })
})
