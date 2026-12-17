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
    res = await fetch(url, { ...init, headers })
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
    const { stems } = await request(roomId, `${encodeURIComponent(trackId)}/urls`, { signal })
    if (!Array.isArray(stems) || stems.length === 0) throw new BackingError('backing-failed', '스템 URL 없음')
    return stems
  },

  async download(url, onBytes, signal) {
    try {
      const res = await fetch(url, { signal })
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      const reader = res.body.getReader()
      const parts: Uint8Array<ArrayBuffer>[] = []
      let received = 0
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        parts.push(r.value)
        received += r.value.length
        onBytes(received)
      }
      return new Uint8Array(await new Blob(parts).arrayBuffer())
    } catch (err) {
      signal.throwIfAborted()
      throw new BackingError('backing-download-failed', String(err))
    }
  },
}
