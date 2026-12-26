import { safeAvatarUrl } from '../lib/avatarStorage'
import { isAuthenticated, send, type Registry } from './registry'
import type { Client } from './types'

/**
 * 연주자 프로필 사진 (P2-32 S1, 설계 docs/overhaul/performer-display-design.md 3절, 계층 2).
 *
 * 사진 주소의 출처는 서버뿐이다: 토큰 검증 때 받은 계정 정보(`app_metadata.profile_photo_url` — lib/auth)와, 같은 프로세스의
 * 사진 라우트가 알려 준 변경(`onChanged`). **클라이언트가 보낸 `avatarUrl`·`photoUrl`·`userId`는 어디서도 읽지 않는다.**
 * 이 모듈이 `Client.member.avatarUrl`을 쓰는 유일한 곳이다(로그인한 모든 연결에 둔다). 내보내는 쪽
 * (registry.participantOf·performers의 performer-updated)이 `perform.isPerforming`일 때만 싣는다 — 관람자의 주소는 어디에도 싣지 않는다.
 *
 * [상태 소유] `lastSet`: userId → 서버가 마지막으로 정한 사진. 검증 캐시(토큰 해시 → 결과, 30초)의 옛 값이나 사진 변경 전에
 * 시작된 진행 중 조회가 변경 뒤에 끝나며 옛 값을 되살리지 않게, 인증 결과를 연결에 넣을 때 이 기록이 있으면 기록이 이긴다.
 * 기록은 토큰 수명(1시간)이 지나면 지운다(그 뒤의 토큰은 새 값을 담고 있다).
 */

/** 사용자별 마지막 사진 기록을 두는 시간 = 토큰 수명 */
export const PHOTO_RECORD_TTL_MS = 60 * 60 * 1000
/** 기록 수 상한(메모리). 넘으면 가장 오래된 것부터 지운다 */
export const PHOTO_RECORD_MAX = 10_000
/** 모양이 맞지 않는 주소 경고: 사용자별 이 간격에 한 번 */
const REJECT_LOG_INTERVAL_MS = 60_000

export function createProfilePhotos(
  registry: Pick<Registry, 'allClients' | 'roomMembers'>,
  opts: { allowHttp?: boolean; bases?: readonly string[]; now?: () => number; warn?: (msg: string) => void } = {},
) {
  const now = opts.now ?? Date.now
  const warn = opts.warn ?? console.warn
  /** userId → 서버가 마지막으로 정한 사진(없음이면 null)과 그 시각 */
  const lastSet = new Map<string, { url: string | null; at: number }>()
  /** userId → 마지막으로 "주소 모양이 맞지 않음"을 적은 시각 */
  const rejectLogged = new Map<string, number>()

  /** 모양 확인(lib/avatarStorage.safeAvatarUrl). 맞지 않으면 사진 없음 + 사용자별 1분에 한 번 로그 */
  function checked(url: string | null, userId: string): string | undefined {
    if (url === null) return undefined
    const safe = safeAvatarUrl(url, userId, { allowHttp: opts.allowHttp, bases: opts.bases })
    if (safe) return safe
    const t = now()
    if (t - (rejectLogged.get(userId) ?? -Infinity) >= REJECT_LOG_INTERVAL_MS) {
      rejectLogged.set(userId, t)
      warn(`[PHOTO] profile photo url of user ${userId.slice(0, 8)} rejected (not a plain https url in the user's avatars folder on a known avatar host) - no photo`)
    }
    return undefined
  }

  /** 연결의 값을 바꾸고, 바뀌었고 **연주 중이면** 그 방 전원에게 participant-updated */
  function setAndAnnounce(client: Client, avatarUrl: string | undefined) {
    if (client.member.avatarUrl === avatarUrl) return
    client.member.avatarUrl = avatarUrl
    const roomId = client.member.roomId
    if (!roomId || !client.perform.isPerforming) return
    const msg = { type: 'participant-updated', oderId: client.id, avatarUrl: avatarUrl ?? null }
    for (const peer of registry.roomMembers(roomId)) send(peer.conn.ws, msg)
  }

  /**
   * 인증 결과를 연결에 넣는다(인증·승격·재인증·세션 재개 — auth가 userId를 정한 뒤 부른다).
   * photoUrl은 검증기가 준 값(app_metadata)이다. 이 사용자의 마지막 사진 기록이 살아 있으면 그 기록이 이긴다.
   */
  function apply(client: Client, photoUrl: string | null) {
    const userId = client.auth.userId
    if (!userId || !isAuthenticated(client)) return
    const rec = lastSet.get(userId)
    const live = rec && now() - rec.at < PHOTO_RECORD_TTL_MS ? rec : undefined
    setAndAnnounce(client, checked(live ? live.url : photoUrl, userId))
  }

  /**
   * 사진 라우트(올리기 확인·지우기)가 성공했다 — 조립부가 콜백으로 잇는다(라우트는 시그널링을 import하지 않는다).
   * userId는 라우트가 JWT로 확정한 값, url은 서버가 방금 app_metadata에 쓴 값(지웠으면 null)이다.
   * 기록을 남기고, 그 사용자의 모든 연결의 값을 바꾸고, 연주 중인 연결이 있으면 그 방에 알린다.
   */
  function onChanged(userId: string, url: string | null) {
    if (!userId) return
    const avatarUrl = checked(url, userId)
    lastSet.delete(userId) // 다시 넣어 가장 최근 것으로(상한을 넘으면 오래된 것부터 지운다)
    if (lastSet.size >= PHOTO_RECORD_MAX) lastSet.delete(lastSet.keys().next().value as string)
    lastSet.set(userId, { url: avatarUrl ?? null, at: now() })
    for (const c of registry.allClients()) {
      if (isAuthenticated(c) && c.auth.userId === userId) setAndAnnounce(c, avatarUrl)
    }
  }

  /** 하트비트: 토큰 수명이 지난 기록과 오래된 경고 시각을 지운다 */
  function sweep(t: number) {
    for (const [userId, rec] of lastSet) if (t - rec.at >= PHOTO_RECORD_TTL_MS) lastSet.delete(userId)
    for (const [userId, at] of rejectLogged) if (t - at >= REJECT_LOG_INTERVAL_MS) rejectLogged.delete(userId)
  }

  return { apply, onChanged, sweep }
}

export type ProfilePhotos = ReturnType<typeof createProfilePhotos>
