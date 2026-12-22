import { describe, expect, it, vi } from 'vitest'
import { convertFile, DECLINED, MAX_SOURCE_BYTES, SOURCE_CHUNK_BYTES } from './backingConvert'
import { RawIpcLostError, type BackingConverter } from './backingEngine'
import type { BackingConvertProbe, BackingConvertStatus } from './engineApi'

const PROBE: BackingConvertProbe = { container: 'mp3', codec: 'mp3', sampleRate: 44_100, channels: 2, durationFrames: 480_000, warning: null }

function setup(opts: { probe?: Partial<BackingConvertProbe>; statuses?: BackingConvertStatus['state'][]; finish?: () => Promise<Uint8Array> } = {}) {
  const log: string[] = []
  const states = [...(opts.statuses ?? ['running', 'running', 'finished'])]
  let progress = 0
  const engine = {
    convertBegin: vi.fn(async (n: number) => {
      log.push(`begin ${n}`)
      return 7
    }),
    convertPush: vi.fn(async (id: number, c: Uint8Array) => {
      log.push(`push ${id} ${c.length}`)
      return { received: c.length }
    }),
    convertOpen: vi.fn(async () => {
      log.push('open')
      return { ...PROBE, ...opts.probe }
    }),
    convertStart: vi.fn(async (id: number) => log.push(`start ${id}`)),
    convertStatus: vi.fn(async (): Promise<BackingConvertStatus> => {
      progress += 0.4
      return { state: states.shift() ?? 'finished', progress: Math.min(1, progress), frames: 0 }
    }),
    convertFinish: vi.fn(opts.finish ?? (async () => new Uint8Array([79, 103, 103, 83]))),
    convertCancel: vi.fn(async (id: number) => log.push(`cancel ${id}`)),
  } satisfies BackingConverter
  const sleep = vi.fn(async () => {})
  return { engine, log, sleep }
}

describe('convertFile — 엔진 스트리밍 변환', () => {
  it('조각으로 넘기고 열고 시작해 끝날 때까지 진행률을 낸 뒤 결과를 받는다', async () => {
    const t = setup()
    const file = new Blob([new Uint8Array(SOURCE_CHUNK_BYTES * 2 + 5)])
    const progress: number[] = []
    const out = await convertFile(file, t.engine, { sleep: t.sleep, onProgress: (p) => progress.push(p) })
    expect(out).toEqual(new Uint8Array([79, 103, 103, 83]))
    expect(t.log).toEqual([`begin ${file.size}`, `push 7 ${SOURCE_CHUNK_BYTES}`, `push 7 ${SOURCE_CHUNK_BYTES}`, 'push 7 5', 'open', 'start 7'])
    expect(t.engine.convertFinish).toHaveBeenCalledWith(7)
    expect(progress[progress.length - 1]).toBe(1)
    expect([...progress].sort((a, b) => a - b)).toEqual(progress)
  })

  it('크기 상한·빈 파일은 엔진에 넘기지 않는다', async () => {
    const t = setup()
    await expect(convertFile({ size: MAX_SOURCE_BYTES + 1 } as Blob, t.engine)).rejects.toMatchObject({ code: 'backing-file-too-large' })
    await expect(convertFile(new Blob([]), t.engine)).rejects.toMatchObject({ code: 'backing-file-unreadable' })
    expect(t.engine.convertBegin).not.toHaveBeenCalled()
  })

  it('품질 경고가 있으면 묻고, 예면 이어 가고 아니면 시작하지 않고 취소한다', async () => {
    const yes = setup({ probe: { warning: 'he-aac-v2' } })
    const confirmReduced = vi.fn(async () => true)
    await convertFile(new Blob(['x']), yes.engine, { sleep: yes.sleep, confirmReduced })
    expect(confirmReduced).toHaveBeenCalledWith('he-aac-v2')
    expect(yes.log).toContain('start 7')

    const no = setup({ probe: { warning: 'he-aac' } })
    await expect(convertFile(new Blob(['x']), no.engine, { sleep: no.sleep, confirmReduced: async () => false })).rejects.toMatchObject({ code: DECLINED })
    expect(no.log).not.toContain('start 7')
    expect(no.log[no.log.length - 1]).toBe('cancel 7')
    // 물을 수단이 없으면 올리지 않는다
    const none = setup({ probe: { warning: 'low-rate' } })
    await expect(convertFile(new Blob(['x']), none.engine, { sleep: none.sleep })).rejects.toMatchObject({ code: DECLINED })
  })

  it('엔진이 거부하거나 변환이 실패하면 취소하고 그 에러를 낸다', async () => {
    const t = setup()
    t.engine.convertOpen.mockRejectedValueOnce('backing-unsupported-channels: AAC 6채널')
    await expect(convertFile(new Blob(['x']), t.engine, { sleep: t.sleep })).rejects.toBe('backing-unsupported-channels: AAC 6채널')
    expect(t.log[t.log.length - 1]).toBe('cancel 7')
    const f = setup({ finish: async () => Promise.reject('backing-too-long: 10분 30초를 넘습니다') })
    await expect(convertFile(new Blob(['x']), f.engine, { sleep: f.sleep })).rejects.toBe('backing-too-long: 10분 30초를 넘습니다')
  })

  it('취소하면 엔진 변환을 버린다', async () => {
    const t = setup({ statuses: ['running', 'running', 'running', 'finished'] })
    const abort = new AbortController()
    t.sleep.mockImplementation(async () => abort.abort())
    await expect(convertFile(new Blob(['x']), t.engine, { sleep: t.sleep, signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(t.log[t.log.length - 1]).toBe('cancel 7')
    expect(t.engine.convertFinish).not.toHaveBeenCalled()
  })

  it('보내다 실패해도 그 번호의 변환만 버린다', async () => {
    const t = setup()
    t.engine.convertPush.mockRejectedValueOnce('backing-invalid: x')
    await expect(convertFile(new Blob(['abc']), t.engine, { sleep: t.sleep })).rejects.toBe('backing-invalid: x')
    expect(t.engine.convertCancel).toHaveBeenCalledWith(7)
  })

  it('보내는 도중 raw IPC가 막히면 처음부터 한 번 다시 보낸다', async () => {
    const t = setup()
    t.engine.convertPush.mockRejectedValueOnce(new RawIpcLostError())
    await convertFile(new Blob(['abc']), t.engine, { sleep: t.sleep })
    expect(t.log.filter((l) => l.startsWith('begin'))).toHaveLength(2)
  })
})
