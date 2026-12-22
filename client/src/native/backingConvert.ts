/**
 * 올릴 파일 변환(P2-38 C1b, 설계 backing-track-design.md 1.5절): 고른 파일을 조각(4 MiB)으로 엔진에 넘기면 엔진이 스트리밍으로
 * 해독(Symphonia)·스테레오 다운믹스·48 kHz 리샘플·Opus 인코딩을 한다. 웹뷰는 PCM을 만들지 않는다 — 렌더러에 잠깐 있는 것은
 * 조각 하나와 결과 Ogg(10분 ≈ 12 MB)뿐이다(웹뷰 `decodeAudioData`로 하던 C1은 10분 5.1에서 정점 2.5 GB).
 *
 * 형식·채널·길이 판정은 모두 엔진이 한다(머리로 10분 30초를 넘으면 해독하지 않고 거부). 품질 경고(HE-AAC 등)가 있으면
 * `confirmReduced`로 묻고 예일 때만 이어 간다.
 */
import { RawIpcLostError, type BackingConverter } from './backingEngine'
import { BackingError } from './backingMessages'
import type { BackingConvertWarning } from './engineApi'

/** 고른 파일 크기 상한(엔진도 같은 값으로 막는다) */
export const MAX_SOURCE_BYTES = 50 * 1024 * 1024
/** 엔진에 한 번에 넘기는 원본 바이트(엔진 상한 4 MiB) */
export const SOURCE_CHUNK_BYTES = 4 * 1024 * 1024
/** 받기가 진행률에서 차지하는 몫(나머지는 엔진 변환) */
const RECEIVE_SHARE = 0.05
const POLL_MS = 150

/** 사용자가 품질 경고를 보고 올리지 않기로 했다(오류 문구 없이 끝낸다) */
export const DECLINED = 'backing-declined'

export interface ConvertOptions {
  signal?: AbortSignal
  onProgress?: (ratio: number) => void
  /** 품질 경고가 있을 때 묻는다. 없거나 false면 `DECLINED` */
  confirmReduced?: (warning: BackingConvertWarning) => Promise<boolean>
  /** 시험용 */
  sleep?: (ms: number) => Promise<void>
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** 원본을 다 넘기고 변환 번호를 돌려준다. 번호는 받자마자 `begun`으로도 알린다(보내다 실패해도 그 변환을 버릴 수 있게) */
async function send(file: Blob, engine: BackingConverter, { signal, onProgress }: ConvertOptions, begun: (id: number) => void): Promise<number> {
  const id = await engine.convertBegin(file.size)
  begun(id)
  for (let at = 0; at < file.size; at += SOURCE_CHUNK_BYTES) {
    signal?.throwIfAborted()
    const chunk = await file
      .slice(at, at + SOURCE_CHUNK_BYTES)
      .arrayBuffer()
      .catch(() => {
        throw new BackingError('backing-file-unreadable')
      })
    await engine.convertPush(id, new Uint8Array(chunk))
    onProgress?.(RECEIVE_SHARE * Math.min(1, (at + SOURCE_CHUNK_BYTES) / file.size))
  }
  return id
}

/** 고른 파일 → 올릴 Ogg Opus 바이트. 실패는 `BackingError`·엔진 커맨드 에러(`backing-…`), 취소는 `AbortError`, 경고를 거절하면 `DECLINED` */
export async function convertFile(file: Blob, engine: BackingConverter, opts: ConvertOptions = {}): Promise<Uint8Array> {
  const { signal, onProgress, confirmReduced, sleep = wait } = opts
  if (file.size > MAX_SOURCE_BYTES) throw new BackingError('backing-file-too-large')
  if (file.size === 0) throw new BackingError('backing-file-unreadable')
  // 이 업로드의 변환 번호. 실패·취소 때 이 번호만 버린다(새 업로드가 시작한 변환은 건드리지 않는다)
  let id: number | null = null
  const begun = (n: number) => {
    id = n
  }
  try {
    try {
      id = await send(file, engine, opts, begun)
    } catch (err) {
      // 조각을 보내는 도중 raw IPC가 막혔다: 처음부터 다시 하면 대체 경로로 간다(한 번)
      if (!(err instanceof RawIpcLostError)) throw err
      id = await send(file, engine, opts, begun)
    }
    const probe = await engine.convertOpen(id)
    signal?.throwIfAborted()
    if (probe.warning && !(await confirmReduced?.(probe.warning))) throw new BackingError(DECLINED)
    signal?.throwIfAborted()
    await engine.convertStart(id)
    for (;;) {
      const status = await engine.convertStatus(id)
      if (status.state === 'finished') break
      onProgress?.(RECEIVE_SHARE + (1 - RECEIVE_SHARE) * status.progress)
      await sleep(POLL_MS)
      signal?.throwIfAborted()
    }
    const bytes = await engine.convertFinish(id)
    onProgress?.(1)
    return bytes
  } catch (err) {
    if (id !== null) await engine.convertCancel(id).catch(() => {})
    throw err
  }
}
