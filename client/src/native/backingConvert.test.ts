import { describe, expect, it, vi } from 'vitest'
import { CHUNK_FRAMES, convertFile, downmixChunk, MAX_CHANNEL_SECONDS, MAX_SOURCE_BYTES, type AudioReader } from './backingConvert'
import { RawIpcLostError } from './backingEngine'

const audio = (channels: number, length: number) =>
  ({ numberOfChannels: channels, length, getChannelData: () => new Float32Array(Math.min(length, CHUNK_FRAMES * 3)).fill(0.25) }) as unknown as AudioBuffer

function setup(seconds: number, decoded: AudioBuffer | Error = audio(2, 1000), channels: number | null = null) {
  const reader = {
    duration: vi.fn<AudioReader['duration']>(async () => seconds),
    channels: vi.fn<AudioReader['channels']>(async () => channels),
    decode: vi.fn<AudioReader['decode']>(async () => {
      if (decoded instanceof Error) throw decoded
      return decoded
    }),
  }
  const encoder = {
    encodeBegin: vi.fn<(totalFrames: number) => Promise<null>>(async () => null),
    encodePush: vi.fn(async (pcm: Uint8Array) => ({ frames: pcm.length / 8 })),
    encodeFinish: vi.fn(async () => new Uint8Array([1])),
    encodeCancel: vi.fn(async () => null),
  }
  return { reader, encoder, run: (file: Blob = new Blob(['x']), signal?: AbortSignal) => convertFile(file, encoder, { reader, signal }) }
}

describe('convertFile — 디코드하기 전에 거른다', () => {
  it.each([
    ['NaN(시간 초과 포함)', NaN, 'backing-unsupported-format'],
    ['Infinity', Infinity, 'backing-unsupported-format'],
    ['0', 0, 'backing-unsupported-format'],
    ['10분 30초 초과', 630.1, 'backing-too-long'],
  ])('길이 %s', async (_name, seconds, code) => {
    const t = setup(seconds)
    await expect(t.run()).rejects.toMatchObject({ code })
    expect(t.reader.decode).not.toHaveBeenCalled()
  })

  it('채널이 많고 긴 파일(5.1 3분 30초 초과)은 디코드하지 않는다', async () => {
    const t = setup(MAX_CHANNEL_SECONDS / 6 + 1, audio(6, 100), 6)
    await expect(t.run()).rejects.toMatchObject({ code: 'backing-too-many-channels' })
    expect(t.reader.decode).not.toHaveBeenCalled()
    for (const [seconds, channels] of [[MAX_CHANNEL_SECONDS / 6, 6], [600, 2], [600, null]] as const) {
      const ok = setup(seconds, audio(2, 100), channels)
      await expect(ok.run()).resolves.toEqual(new Uint8Array([1]))
    }
  })

  it('50 MB 초과는 길이도 보지 않는다', async () => {
    const t = setup(10)
    await expect(t.run({ size: MAX_SOURCE_BYTES + 1 } as Blob)).rejects.toMatchObject({ code: 'backing-file-too-large' })
    expect(t.reader.duration).not.toHaveBeenCalled()
  })
})

describe('convertFile — 디코드한 뒤', () => {
  it('머리의 길이가 틀렸으면 디코드한 길이로 거부한다', async () => {
    const t = setup(60, audio(2, 630 * 48_000 + 1))
    await expect(t.run()).rejects.toMatchObject({ code: 'backing-too-long' })
    expect(t.encoder.encodeBegin).not.toHaveBeenCalled()
  })

  it('열지 못하는 파일과 받지 않는 채널 수', async () => {
    await expect(setup(60, new Error('decode')).run()).rejects.toMatchObject({ code: 'backing-file-unreadable' })
    for (const ch of [3, 5, 8]) await expect(setup(60, audio(ch, 100)).run()).rejects.toMatchObject({ code: 'backing-unsupported-format' })
  })

  it('10초 조각으로 차례로 보내고 늘 2채널이다', async () => {
    const t = setup(25, audio(1, CHUNK_FRAMES * 2 + 100))
    await expect(t.run()).resolves.toEqual(new Uint8Array([1]))
    expect(t.encoder.encodeBegin).toHaveBeenCalledWith(CHUNK_FRAMES * 2 + 100)
    expect(t.encoder.encodePush.mock.calls.map(([pcm]) => pcm.length)).toEqual([CHUNK_FRAMES * 8, CHUNK_FRAMES * 8, 800])
  })

  it('취소하면 엔진 변환도 버린다', async () => {
    const t = setup(25, audio(2, CHUNK_FRAMES * 2))
    const abort = new AbortController()
    t.encoder.encodePush.mockImplementation(async () => {
      abort.abort()
      return { frames: 1 }
    })
    await expect(t.run(undefined, abort.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(t.encoder.encodePush).toHaveBeenCalledTimes(1)
    expect(t.encoder.encodeCancel).toHaveBeenCalled()
  })

  it('보내는 도중 raw IPC가 막히면 처음부터 한 번 다시 한다', async () => {
    const t = setup(25, audio(2, CHUNK_FRAMES * 2))
    t.encoder.encodePush.mockResolvedValueOnce({ frames: 1 }).mockRejectedValueOnce(new RawIpcLostError())
    await expect(t.run()).resolves.toEqual(new Uint8Array([1]))
    expect(t.encoder.encodeBegin).toHaveBeenCalledTimes(2)
    expect(t.encoder.encodePush).toHaveBeenCalledTimes(4)
  })
})

describe('downmixChunk', () => {
  const mix = (levels: number[]) => [...downmixChunk(levels.map((v) => new Float32Array([9, v])), 1, 1)].map((v) => Math.round(v * 1e4) / 1e4)
  it.each([
    ['모노', [0.5], [0.5, 0.5]],
    ['스테레오', [0.5, 0.25], [0.5, 0.25]],
    ['4채널', [0.5, 0.25, 0.1, 0.05], [0.3, 0.15]],
    ['5.1(LFE 버림)', [0.1, 0.2, 0.1, 0.9, 0.2, 0.3], [0.3121, 0.4828]],
    ['±1로 자른다', [1, -1, 1, 0, 1, -1], [1, -1]],
  ])('%s', (_name, levels, want) => {
    expect(mix(levels)).toEqual(want)
  })
})
