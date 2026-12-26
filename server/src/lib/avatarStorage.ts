import type { StorageAdapter } from '../storage/types'
import type { PostImageType } from './imageStorage'

/**
 * 프로필 사진 저장 규칙 (P2-12)
 *
 * 예전에는 클라이언트가 사진을 base64로 Supabase auth `user_metadata.profile_photo`에 넣었다 → 사진이 JWT 안에 들어가
 * 모든 API 요청·WS auth 메시지가 무거워지고, 서버 토큰 상한(getBearerToken 8KB)을 넘으면 인증 자체가 실패했다.
 *
 * 이제 사진은 논리 버킷 `avatars`(Supabase 드라이버: 같은 이름 버킷, s3: `avatars/` 접두사)에 두고,
 * 서버가 정한 조회 URL만 **`app_metadata.profile_photo_url`**에 넣는다(리뷰 M1). user_metadata는 사용자가 anon 키로
 * `auth.updateUser`를 불러 마음대로 쓸 수 있지만 app_metadata는 service_role(서버)만 쓴다 → "서버가 정한 URL"이 실제로 보장된다.
 * app_metadata도 JWT에 실리므로 클라이언트는 `user.app_metadata.profile_photo_url`로 그대로 읽는다(URL 하나라 작다). key 형식·업로드 절차(pending → 검증 → 최종 경로)는 게시글 이미지와 같다.
 */

export const AVATAR_BUCKET = 'avatars'
export const AVATAR_ROUTE = '/api/storage/avatars'

/** 프로필 사진 상한 — 화면에 작게 보이므로 게시글(5MB)보다 작게 */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024
/** 정지 이미지만 (gif 제외) */
export const AVATAR_TYPES: readonly PostImageType[] = ['image/jpeg', 'image/png', 'image/webp']

/** app_metadata 키: 새 URL / user_metadata 키: 예전 base64(읽지 않고, 새로 올리거나 지울 때 서버가, 로그인 시 클라이언트가 지운다) */
export const PROFILE_PHOTO_URL_KEY = 'profile_photo_url'
export const LEGACY_PROFILE_PHOTO_KEY = 'profile_photo'

/** 조회 URL: 저장소 공개 URL이 있으면 그것, 없으면 서버 리다이렉트 경로 (PUBLIC_API_URL 없으면 상대 경로) */
export function avatarViewUrl(storage: StorageAdapter, key: string, publicApiUrl = process.env.PUBLIC_API_URL): string {
  const pub = storage.publicUrl(key)
  if (pub) return pub
  const base = (publicApiUrl ?? '').trim().replace(/\/+$/, '')
  return `${base}${AVATAR_ROUTE}/${key.split('/').map(encodeURIComponent).join('/')}`
}

/** 방에 내보내는 사진 주소 길이 상한 */
export const AVATAR_URL_MAX_LENGTH = 512

/**
 * 방 전체에 뿌리기 전에 사진 주소의 모양을 한 번 더 확인한다(P2-32, 설계 performer-display-design 3.2절).
 * 값의 출처는 서버(app_metadata)뿐이지만, 맞지 않으면 사진 없음(null)으로 다룬다:
 *  - 문자열, 512자 이하, 절대 주소, `https:`(allowHttp — 로컬 개발 서버 — 일 때만 `http:`도), 계정 정보(user:pass@) 없음
 *  - 경로가 **그 사용자의 폴더**로 끝난다: `…/avatars/<userId>/<파일>` — `avatarViewUrl`이 만드는 두 모양
 *    (저장소 공개 주소, 서버 경유 `/api/storage/avatars/<userId>/<파일>`)이 모두 이 꼴이다.
 * `PUBLIC_API_URL` 없이 기록된 상대 경로(`/api/storage/avatars/…`)는 절대 주소가 아니라 걸러진다 — 다른 출처의 웹·앱에서는 열 수 없는 주소다.
 */
export function safeAvatarUrl(url: unknown, userId: string, opts: { allowHttp?: boolean } = {}): string | null {
  if (typeof url !== 'string' || url.length === 0 || url.length > AVATAR_URL_MAX_LENGTH || !userId) return null
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && !(opts.allowHttp && u.protocol === 'http:')) return null
  if (u.username || u.password) return null
  const parts = u.pathname.split('/')
  if (parts.length < 4) return null
  const [bucket, owner, file] = parts.slice(-3)
  return bucket === AVATAR_BUCKET && owner === userId && file.length > 0 ? url : null
}

/**
 * 서버가 뜰 때 한 번: 공개 주소가 없는 저장소 + `PUBLIC_API_URL` 없음이면 사진 주소가 상대 경로로 기록돼
 * 합주실 연주자 사진(P2-32)에서 빠진다(safeAvatarUrl). 그 조합이면 경고 문구를, 아니면 null을 돌려준다. 설정은 바꾸지 않는다.
 */
export function avatarUrlWarning(storage: StorageAdapter | null, publicApiUrl = process.env.PUBLIC_API_URL): string | null {
  if (!storage || storage.publicUrl('probe/probe.webp')) return null
  if ((publicApiUrl ?? '').trim()) return null
  return '[Avatar] PUBLIC_API_URL is not set and the avatar storage has no public URL - profile photo URLs are stored as relative paths, '
    + 'so performer photos are left out of room signaling (other origins cannot open them). Set PUBLIC_API_URL to this server\'s public origin.'
}
