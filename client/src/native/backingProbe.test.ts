import { describe, expect, it } from 'vitest'
import { probeChannels } from './backingProbe'

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0))
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const u32le = (n: number) => u32(n).reverse()
const u16 = (n: number) => [(n >> 8) & 255, n & 255]
const blob = (...parts: number[][]) => new Blob([new Uint8Array(parts.flat())])
const box = (type: string, ...body: number[][]) => [...u32(8 + body.flat().length), ...ascii(type), ...body.flat()]

/** 오디오 항목 하나짜리 stsd */
const stsd = (format: string, channels: number) => box('stsd', [0, 0, 0, 0], u32(1), box(format, new Array(8).fill(0), new Array(8).fill(0), u16(channels), u16(16), new Array(8).fill(0)))
const moov = (...tracks: number[][]) => box('moov', ...tracks.map((t) => box('trak', box('mdia', box('minf', box('stbl', t))))))

describe('probeChannels', () => {
  it('WAV: fmt 앞에 다른 덩이가 있어도', async () => {
    const fmt = [...ascii('fmt '), ...u32le(16), 1, 0, 6, 0, ...new Array(12).fill(0)]
    expect(await probeChannels(blob(ascii('RIFF'), u32le(100), ascii('WAVE'), ascii('LIST'), u32le(3), [0, 0, 0, 0], fmt))).toBe(6)
  })

  it('FLAC STREAMINFO', async () => {
    const info = [...new Array(10).fill(0), 0x0b, 0xb8, 0x0 | (5 << 1), 0xf0]
    expect(await probeChannels(blob(ascii('fLaC'), [0, 0, 0, 34], info))).toBe(6)
  })

  it('Ogg Opus·Vorbis 첫 패킷', async () => {
    const page = (packet: number[]) => [...ascii('OggS'), ...new Array(22).fill(0), 1, packet.length, ...packet]
    expect(await probeChannels(blob(page([...ascii('OpusHead'), 1, 6, 0, 0])))).toBe(6)
    expect(await probeChannels(blob(page([1, ...ascii('vorbis'), 0, 0, 0, 0, 2, 0])))).toBe(2)
  })

  it('MP4: moov가 파일 끝에 있어도, 트랙이 여럿이면 가장 큰 값', async () => {
    const file = blob(box('ftyp', ascii('M4A '), [0, 0, 0, 0]), box('mdat', new Array(64).fill(7)), moov(stsd('mp4a', 2), stsd('ac-3', 6)))
    expect(await probeChannels(file)).toBe(6)
    // 비디오 항목만 있으면 모른다
    expect(await probeChannels(blob(box('ftyp', ascii('isom')), moov(stsd('avc1', 6))))).toBeNull()
  })

  it('mp3·모르는 형식·깨진 머리는 null', async () => {
    expect(await probeChannels(blob([0x49, 0x44, 0x33, 4, 0, 0]))).toBeNull()
    expect(await probeChannels(blob(ascii('OggS')))).toBeNull()
    expect(await probeChannels(blob([0, 0, 0, 4], ascii('ftyp')))).toBeNull()
    expect(await probeChannels(blob([]))).toBeNull()
  })
})
