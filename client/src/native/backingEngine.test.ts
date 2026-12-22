// 실제 `@tauri-apps/api` invoke를 거쳐 웹뷰 쪽 전달을 본다. 가짜는 `__TAURI_INTERNALS__.invoke` 아래(Tauri의 ipc-protocol.js와 Rust)뿐이다:
// - raw가 통하면 Uint8Array 그대로, postMessage로 떨어지면 JSON(Uint8Array → 숫자 배열, 응답 바이트도 숫자 배열)
// - 커맨드 쪽 규칙(숫자 배열 거부, base64 받기)은 `commands.rs`의 backing_bodies_round_trip_through_ipc가 실제 커맨드로 확인한다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { engineBackingConvertFinish, engineBackingConvertPush, engineBackingLoadStem, RawIpcLostError, resetRawIpcForTest, toBase64 } from './backingEngine'

type Call = { cmd: string; body: unknown; headers: unknown }
let calls: Call[]
let blocked: boolean
/** 이 순번의 호출부터 막힌다 */
let blockFrom: number

beforeEach(() => {
  resetRawIpcForTest()
  calls = []
  blocked = false
  blockFrom = Infinity
  vi.stubGlobal('isTauri', true)
  vi.stubGlobal('window', {
    __TAURI_INTERNALS__: {
      invoke: async (cmd: string, args: unknown, options?: { headers: unknown }) => {
        if (calls.length >= blockFrom) blocked = true
        const body = blocked ? JSON.parse(JSON.stringify(args ?? {}, (_k, v) => (v instanceof Uint8Array ? Array.from(v) : v))) : args
        calls.push({ cmd, body, headers: options?.headers })
        if (cmd === 'engine_backing_convert_finish') return blocked ? [79, 103, 103] : new Uint8Array([79, 103, 103]).buffer
        if (body instanceof Uint8Array) return cmd === 'engine_backing_convert_push' ? { received: body.length } : null
        const { base64 } = body as { base64?: unknown }
        if (typeof base64 === 'string') return cmd === 'engine_backing_convert_push' ? { received: atob(base64).length } : null
        throw 'backing-raw-required: raw 본문이나 base64가 필요합니다'
      },
    },
  })
})
afterEach(() => vi.unstubAllGlobals())

const bytes = new Uint8Array(16).map((_, i) => i * 16)

describe('raw 본문과 postMessage 대체 경로 (L6)', () => {
  it('raw가 통하면 빈 본문으로 확인한 뒤 바이트 그대로, 머리글과 함께 보낸다', async () => {
    await engineBackingLoadStem('t1', 'mix', bytes)
    expect(calls.map((c) => c.cmd)).toEqual(['engine_backing_convert_push', 'engine_backing_load_stem'])
    expect(calls[0].body).toEqual(new Uint8Array(0))
    expect(calls[1]).toMatchObject({ body: bytes, headers: { trackId: 't1', stem: 'mix' } })
  })

  it('이미 막혔으면 큰 본문을 숫자 배열로 보내지 않고 base64로, 그 뒤로는 확인도 하지 않는다', async () => {
    blockFrom = 0
    await engineBackingLoadStem('t1', 'mix', bytes)
    await expect(engineBackingConvertPush(3, bytes)).resolves.toEqual({ received: 16 })
    expect(calls[2].headers).toEqual({ convertId: '3' })
    expect(calls.map((c) => c.cmd)).toEqual(['engine_backing_convert_push', 'engine_backing_load_stem', 'engine_backing_convert_push'])
    expect(calls[1]).toMatchObject({ body: { base64: Buffer.from(bytes).toString('base64') }, headers: { trackId: 't1', stem: 'mix' } })
  })

  it('확인과 전송 사이에 막히면 스템은 다시 보내고, 원본 조각은 처음부터 다시 하라고 알린다', async () => {
    blockFrom = 1
    await engineBackingLoadStem('t1', 'mix', bytes)
    expect(calls[calls.length - 1].body).toHaveProperty('base64')

    resetRawIpcForTest()
    calls = []
    blocked = false
    await expect(engineBackingConvertPush(3, bytes)).rejects.toBeInstanceOf(RawIpcLostError)
    expect(calls).toHaveLength(2)
  })

  it('변환 결과는 ArrayBuffer로 와도 숫자 배열로 와도 같은 바이트다', async () => {
    const want = new Uint8Array([79, 103, 103])
    expect(await engineBackingConvertFinish(3)).toEqual(want)
    blocked = true
    expect(await engineBackingConvertFinish(3)).toEqual(want)
  })

  it('toBase64는 조각 경계를 넘어도 표준 base64와 같다', () => {
    const big = new Uint8Array(3 * 8192 * 2 + 5).map((_, i) => (i * 31) % 256)
    expect(toBase64(big)).toBe(Buffer.from(big).toString('base64'))
  })
})
