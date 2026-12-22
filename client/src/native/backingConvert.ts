/**
 * 올릴 파일 변환(P2-38, 설계 backing-track-design.md 1.5절 A): 크기·길이 확인 → 디코드(48 kHz) → 2채널 → 엔진 인코더 → Ogg Opus.
 *
 * 메모리: 긴 파일을 디코드하면 수 GB까지 갈 수 있어 **디코드하기 전에** 크기와 길이를 본다. 원본은 브라우저가 파일에서 바로 읽은
 * 버퍼 하나뿐이고(디코드가 가져간다), 디코드한 PCM은 사본 없이 10초 조각씩 엔진으로 넘긴다. 10분 파일의 정점은 설계 1.5절에 적는다.
 */
import { RawIpcLostError, type BackingEncoder } from './backingEngine'
import { BACKING_RATE } from './backingLogic'
import { BackingError } from './backingMessages'
import { probeChannels } from './backingProbe'

/** 고른 파일 크기 상한 */
export const MAX_SOURCE_BYTES = 50 * 1024 * 1024
/** 10분 + 여유 30초. 디코드한 크기(2채널 f32 242 MB)도 이 값이 묶는다. 서버는 10분 0.5초까지만 받는다 */
export const MAX_SOURCE_SECONDS = 630
/**
 * 채널 수 × 길이(초) 상한 = 2채널 10분 30초. 디코드 정점이 채널 수에 비례해서(10분 5.1 AAC 약 2.5 GB) 5.1은 3분 30초까지만 받는다.
 * 엔진 스트리밍 변환(C1b) 전의 임시 장치(#302 리뷰 Medium-2)
 */
export const MAX_CHANNEL_SECONDS = 2 * MAX_SOURCE_SECONDS
const METADATA_TIMEOUT_MS = 5000
/** 엔진에 한 번에 넘기는 프레임(10초 = 3,840,000바이트, 엔진 상한) */
export const CHUNK_FRAMES = 10 * BACKING_RATE

/** 브라우저에 기대는 두 단계(시험에서 바꾼다) */
export interface AudioReader {
  /** 파일 머리만 읽어 길이(초). 알 수 없으면 NaN */
  duration(file: Blob): Promise<number>
  /** 48 kHz로 디코드. 넘긴 버퍼는 더 쓸 수 없다 */
  decode(data: ArrayBuffer): Promise<AudioBuffer>
  /** 파일 머리로 어림한 채널 수. 모르면 null */
  channels(file: Blob): Promise<number | null>
}

export const browserAudioReader: AudioReader = {
  duration(file) {
    const url = URL.createObjectURL(file)
    const audio = document.createElement('audio')
    return new Promise<number>((resolve) => {
      const timer = setTimeout(() => resolve(NaN), METADATA_TIMEOUT_MS)
      const settle = (seconds: number) => {
        clearTimeout(timer)
        resolve(seconds)
      }
      audio.preload = 'metadata'
      audio.onloadedmetadata = () => settle(audio.duration)
      audio.onerror = () => settle(NaN)
      audio.src = url
    }).finally(() => {
      audio.removeAttribute('src')
      audio.load()
      URL.revokeObjectURL(url)
    })
  },
  decode: (data) => new OfflineAudioContext(2, 1, BACKING_RATE).decodeAudioData(data),
  channels: probeChannels,
}

const HALF_POWER = Math.SQRT1_2

/** 채널 수 → 왼쪽·오른쪽에 섞을 (채널, 계수). 없는 채널 수는 받지 않는다. 5.1의 LFE(3)는 버린다 */
const DOWNMIX: Record<number, [left: [number, number][], right: [number, number][]]> = {
  1: [[[0, 1]], [[0, 1]]],
  2: [[[0, 1]], [[1, 1]]],
  4: [[[0, 0.5], [2, 0.5]], [[1, 0.5], [3, 0.5]]],
  6: [[[0, 1], [2, HALF_POWER], [4, HALF_POWER]], [[1, 1], [2, HALF_POWER], [5, HALF_POWER]]],
}

/** `channels`의 [start, start + frames)를 인터리브 2채널로 */
export function downmixChunk(channels: Float32Array[], start: number, frames: number): Float32Array {
  const mix = DOWNMIX[channels.length]
  if (!mix) throw new BackingError('backing-unsupported-format', `채널 ${channels.length}개`)
  const out = new Float32Array(frames * 2)
  mix.forEach((parts, side) => {
    for (const [ch, gain] of parts) {
      const src = channels[ch]
      for (let i = 0; i < frames; i++) out[i * 2 + side] += src[start + i] * gain
    }
  })
  for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, out[i]))
  return out
}

export interface ConvertOptions {
  signal?: AbortSignal
  onProgress?: (ratio: number) => void
  reader?: AudioReader
}

async function encode(audio: AudioBuffer, encoder: BackingEncoder, { signal, onProgress }: ConvertOptions): Promise<Uint8Array> {
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i))
  await encoder.encodeBegin(audio.length)
  try {
    for (let at = 0; at < audio.length; at += CHUNK_FRAMES) {
      signal?.throwIfAborted()
      const pcm = downmixChunk(channels, at, Math.min(CHUNK_FRAMES, audio.length - at))
      await encoder.encodePush(new Uint8Array(pcm.buffer))
      onProgress?.(Math.min(1, (at + CHUNK_FRAMES) / audio.length))
    }
    signal?.throwIfAborted()
    return await encoder.encodeFinish()
  } catch (err) {
    await encoder.encodeCancel().catch(() => {})
    throw err
  }
}

/** 고른 파일 → 올릴 Ogg Opus 바이트. 실패는 `BackingError`(또는 엔진 커맨드 에러), 취소는 `AbortError` */
export async function convertFile(file: Blob, encoder: BackingEncoder, opts: ConvertOptions = {}): Promise<Uint8Array> {
  const { signal, reader = browserAudioReader } = opts
  if (file.size > MAX_SOURCE_BYTES) throw new BackingError('backing-file-too-large')
  const seconds = await reader.duration(file)
  signal?.throwIfAborted()
  if (!Number.isFinite(seconds) || seconds <= 0) throw new BackingError('backing-unsupported-format', '길이를 알 수 없음')
  if (seconds > MAX_SOURCE_SECONDS) throw new BackingError('backing-too-long')
  const channels = await reader.channels(file)
  signal?.throwIfAborted()
  if (channels !== null && channels > 2 && channels * seconds > MAX_CHANNEL_SECONDS) throw new BackingError('backing-too-many-channels', `${channels}채널 ${seconds}초`)

  const data = await file.arrayBuffer().catch(() => {
    throw new BackingError('backing-file-unreadable')
  })
  signal?.throwIfAborted()
  const audio = await reader.decode(data).catch(() => {
    throw new BackingError('backing-file-unreadable')
  })
  signal?.throwIfAborted()
  // 머리의 길이는 틀릴 수 있다(가변 비트레이트 mp3 등) — 디코드한 길이로 다시 본다
  if (audio.length > MAX_SOURCE_SECONDS * BACKING_RATE) throw new BackingError('backing-too-long')
  if (audio.length === 0 || !DOWNMIX[audio.numberOfChannels]) throw new BackingError('backing-unsupported-format')

  try {
    return await encode(audio, encoder, opts)
  } catch (err) {
    // 조각을 보내는 도중 raw IPC가 막혔다: 처음부터 다시 하면 대체 경로로 간다(한 번)
    if (!(err instanceof RawIpcLostError)) throw err
    return encode(audio, encoder, opts)
  }
}
