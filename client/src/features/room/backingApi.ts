/**
 * 합주실 음원 함께 재생(P2-38)의 서버 호출 — 계약: docs/overhaul/backing-track-design.md 1.2절. 데스크톱 앱에서 곡을 다룰 때만 받는다
 * (RoomProvider가 동적 import로 연주 세션에 넘긴다). 실패는 모두 `BackingError`(code → 문구는 native/backingMessages).
 */
import { BackingError } from '../../native/backingMessages'
import type { BackingHttp, BackingStemUrl } from '../../native/backingSession'
import { getApiUrl } from '../../shared/lib/apiUrl'
import { authHeaders } from '../../shared/lib/authHeaders'

interface Reply {
  success?: boolean
  code?: string
  error?: string
  trackId?: string
  stems?: BackingStemUrl[]
}

/** 응답을 받지 못했을 때의 code는 요청마다 다르다(올리기는 서버가 시한에 걸려 끊은 것일 수 있다) */
async function request(roomId: string, path: string, init: RequestInit, unreachable = 'backing-network'): Promise<Reply> {
  const url = `${getApiUrl()}/api/rooms/${encodeURIComponent(roomId)}/backing-track/${path}`
  const headers = { ...(await authHeaders()), ...(init.headers as Record<string, string> | undefined) }
  let res: Response
  try {
    res = await (init.signal ? raceAbort(fetch(url, { ...init, headers }), init.signal) : fetch(url, { ...init, headers }))
  } catch (err) {
    init.signal?.throwIfAborted()
    throw new BackingError(unreachable, String(err))
  }
  const body = (await res.json().catch(() => ({}))) as Reply
  if (res.ok && body.success) return body
  if (typeof body.code === 'string' && body.code.startsWith('backing-')) throw new BackingError(body.code, body.error)
  if (res.status === 401) throw new BackingError('backing-login-required')
  // 이 API의 404에는 code가 있다 — 없으면 경로 자체가 없는 옛 서버다
  if (res.status === 404) throw new BackingError('backing-server-unsupported')
  throw new BackingError(res.status === 408 ? 'backing-upload-timeout' : 'backing-failed', body.error ?? `HTTP ${res.status}`)
}

const trackOf = (body: Reply): { trackId: string } => {
  if (typeof body.trackId !== 'string') throw new BackingError('backing-failed', 'trackId 없음')
  return { trackId: body.trackId }
}

export const backingApi: BackingHttp = {
  async upload(roomId, file, title, signal) {
    const form = new FormData()
    form.append('title', title)
    form.append('file', new Blob([file as Uint8Array<ArrayBuffer>], { type: 'audio/ogg' }), 'track.ogg')
    return trackOf(await request(roomId, 'upload', { method: 'POST', body: form, signal }, 'backing-upload-timeout'))
  },

  async fromStems(roomId, separationId) {
    const headers = { 'Content-Type': 'application/json' }
    return trackOf(await request(roomId, 'from-stems', { method: 'POST', headers, body: JSON.stringify({ separationId }) }))
  },

  async urls(roomId, trackId, signal) {
    const timed = stallGuard(signal, 'backing-network', 'URL 응답 없음')
    try {
      const { stems } = await request(roomId, `${encodeURIComponent(trackId)}/urls`, { signal: timed.signal })
      if (!Array.isArray(stems) || stems.length === 0) throw new BackingError('backing-failed', '스템 URL 없음')
      return stems
    } finally {
      timed.done()
    }
  },

  async download(url, onBytes, signal) {
    // 서명 URL 응답이 중간에 멈추면(회선 전환·저장소 지연) 영영 '받는 중'이 된다: 받은 바이트가 일정 시간 늘지 않으면 끊고
    // 다시 받을 수 있는 실패로 돌린다(세션의 자동 재시도, 그 뒤 retryLoad)
    const timed = stallGuard(signal, 'backing-download-failed', '내려받기 멈춤')
    try {
      const res = await timed.race(fetch(url, { signal: timed.signal }))
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      const reader = res.body.getReader()
      const parts: Uint8Array<ArrayBuffer>[] = []
      let received = 0
      try {
        for (let r = await timed.race(reader.read()); !r.done; r = await timed.race(reader.read())) {
          timed.arm()
          parts.push(r.value)
          received += r.value.length
          onBytes(received)
        }
      } finally {
        reader.cancel().catch(() => {})
      }
      return new Uint8Array(await new Blob(parts).arrayBuffer())
    } catch (err) {
      signal.throwIfAborted()
      if (err instanceof BackingError) throw err
      throw new BackingError('backing-download-failed', String(err))
    } finally {
      timed.done()
    }
  },
}

/** p가 끝나기 전에 signal이 끊기면 그 이유로 끝난다(abort를 따르지 않는 본문·fetch 대비) */
function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    p.catch(() => {})
    return Promise.reject(signal.reason as unknown)
  }
  let stop = () => {}
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason as unknown)
    signal.addEventListener('abort', stop, { once: true })
  })
  return Promise.race([p, aborted]).finally(() => signal.removeEventListener('abort', stop))
}

/** 이 시간 동안 응답·바이트가 없으면 멈춘 것으로 본다 */
export const BACKING_STALL_MS = 15_000

/**
 * 바깥 `signal`을 따르면서 `BACKING_STALL_MS` 동안 `arm()`이 없으면 스스로 끊는 signal. 끊기면 `race`에 넘긴 약속은
 * `BackingError(code)`로 끝난다(본문 스트림이 abort를 따르지 않는 환경도 있어서 읽기마다 겨룬다). 끝나면 `done()`
 */
function stallGuard(outer: AbortSignal, code: string, detail: string) {
  const ctl = new AbortController()
  const stalled = new BackingError(code, detail)
  const follow = () => ctl.abort(outer.reason)
  outer.addEventListener('abort', follow)
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = () => {
    clearTimeout(timer)
    timer = setTimeout(() => ctl.abort(stalled), BACKING_STALL_MS)
  }
  arm()
  return {
    signal: ctl.signal,
    arm,
    race: <T>(p: Promise<T>) => raceAbort(p, ctl.signal),
    done() {
      clearTimeout(timer)
      outer.removeEventListener('abort', follow)
    },
  }
}
