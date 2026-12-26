/**
 * P2-32 P1: 프로필 사진을 올리기 전에 256×256 webp로 줄인다. 줄이지 못하면 원본 그대로.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_OUTPUT_PX, centerSquare, downscaleAvatar, type DownscaleEnv } from './avatarDownscale'
import { AVATAR_MAX_BYTES, AVATAR_TYPES } from './avatarApi'

const original = (size = 500_000, type = 'image/jpeg', name = 'me.photo.jpg') => new File([new Uint8Array(size)], name, { type })

interface FakeOpts {
  width?: number
  height?: number
  /** toBlob이 주는 것 (null = 인코딩 실패) */
  blob?: Blob | null
  noContext?: boolean
  decodeFails?: boolean
}

function fakeEnv(opts: FakeOpts = {}) {
  const drawImage = vi.fn()
  const close = vi.fn()
  const toBlob = vi.fn((...args: [cb: BlobCallback, type?: string, quality?: number]) => {
    args[0](opts.blob === undefined ? new Blob([new Uint8Array(20_000)], { type: 'image/webp' }) : opts.blob)
  })
  const sizes: number[] = []
  const env: DownscaleEnv = {
    decode: async () => {
      if (opts.decodeFails) throw new Error('decode failed')
      return { source: {} as CanvasImageSource, width: opts.width ?? 4000, height: opts.height ?? 3000, close }
    },
    createCanvas: (size) => {
      sizes.push(size)
      return {
        getContext: () => (opts.noContext ? null : { drawImage }),
        toBlob,
      } as unknown as HTMLCanvasElement
    },
  }
  return { env, drawImage, toBlob, close, sizes }
}

afterEach(() => vi.restoreAllMocks())

describe('centerSquare', () => {
  it('가로·세로로 긴 그림의 가운데 정사각형', () => {
    expect(centerSquare(4000, 3000)).toEqual({ sx: 500, sy: 0, side: 3000 })
    expect(centerSquare(3000, 4001)).toEqual({ sx: 0, sy: 500, side: 3000 })
    expect(centerSquare(256, 256)).toEqual({ sx: 0, sy: 0, side: 256 })
  })
})

describe('downscaleAvatar', () => {
  it('가운데를 잘라 256×256 webp로 줄인다', async () => {
    const { env, drawImage, toBlob, close, sizes } = fakeEnv()
    const file = original()
    const out = await downscaleAvatar(file, env)
    expect(out).not.toBe(file)
    expect(out.type).toBe('image/webp')
    expect(out.name).toBe('me.photo.webp')
    expect(out.size).toBe(20_000)
    expect(sizes).toEqual([AVATAR_OUTPUT_PX])
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 500, 0, 3000, 3000, 0, 0, 256, 256)
    expect(toBlob.mock.calls[0][1]).toBe('image/webp')
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('결과는 서버가 받는 형식·크기 안이다', async () => {
    const out = await downscaleAvatar(original(AVATAR_MAX_BYTES), fakeEnv().env)
    expect(AVATAR_TYPES as readonly string[]).toContain(out.type)
    expect(out.size).toBeGreaterThan(0)
    expect(out.size).toBeLessThanOrEqual(AVATAR_MAX_BYTES)
  })

  it('256보다 작은 그림은 키우지 않는다', async () => {
    const { env, drawImage, sizes } = fakeEnv({ width: 120, height: 200 })
    const out = await downscaleAvatar(original(), env)
    expect(out.type).toBe('image/webp')
    expect(sizes).toEqual([120])
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 40, 120, 120, 0, 0, 120, 120)
  })

  it.each<[string, FakeOpts]>([
    ['디코드 실패', { decodeFails: true }],
    ['캔버스 2d 없음', { noContext: true }],
    ['인코딩 실패(null)', { blob: null }],
    ['webp를 못 만드는 브라우저(png를 줌)', { blob: new Blob([new Uint8Array(10)], { type: 'image/png' }) }],
    ['빈 결과', { blob: new Blob([], { type: 'image/webp' }) }],
    ['줄인 것이 원본보다 크거나 같음', { blob: new Blob([new Uint8Array(500_000)], { type: 'image/webp' }) }],
    ['크기 0인 그림', { width: 0, height: 0 }],
  ])('%s → 원본을 그대로 돌려준다', async (_name, opts) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { env, close } = fakeEnv(opts)
    const file = original()
    expect(await downscaleAvatar(file, env)).toBe(file)
    // 디코드에 성공했으면 그림을 놓아 준다
    expect(close).toHaveBeenCalledTimes(opts.decodeFails ? 0 : 1)
  })

  it('캔버스가 없는 환경(기본 env, jsdom)에서도 던지지 않고 원본을 돌려준다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const file = original(64)
    expect(await downscaleAvatar(file)).toBe(file)
  })
})
