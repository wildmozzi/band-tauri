/**
 * 프로필 사진 업로드 (P2-12). 서버가 발급한 서명 PUT URL로 올리고 서버 확인(/complete)을 거친다.
 * 서버가 확인 뒤 auth user_metadata.profile_photo_url에 조회 URL만 기록한다(예전 base64 키는 지움) —
 * 클라이언트는 사진을 metadata에 넣지 않는다(JWT가 커져 모든 요청·WS 인증이 무거워지고 서버 토큰 상한을 넘었다).
 */
import { signedUpload } from '../../shared/lib/signedUpload'
import { UploadError } from '../../shared/lib/uploadError'
import { downscaleAvatar } from './avatarDownscale'

/** 서버 상한과 같게 유지 (server/src/lib/avatarStorage.ts). 서버가 최종 판단한다 */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024
export const AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const

/** 업로드 전 검사. 문제가 있으면 사용자에게 보일 메시지 */
export function checkAvatar(file: File): string | null {
  if (!(AVATAR_TYPES as readonly string[]).includes(file.type)) return '프로필 사진은 jpg, png, webp 이미지만 올릴 수 있습니다.'
  if (file.size <= 0 || file.size > AVATAR_MAX_BYTES) return `프로필 사진은 ${AVATAR_MAX_BYTES / 1024 / 1024}MB 이하만 올릴 수 있습니다.`
  return null
}

/**
 * 업로드 → 서버가 기록한 조회 URL(절대 URL).
 * 검사는 고른 원본에 하고, 올리는 것은 256px webp로 줄인 것이다(P2-32 P1 — 줄이지 못하면 원본, avatarDownscale.ts).
 */
export async function uploadAvatar(
  file: File,
  fetchImpl: typeof fetch = fetch,
  downscale: (file: File) => Promise<File> = downscaleAvatar,
): Promise<string> {
  const problem = checkAvatar(file)
  if (problem) throw new UploadError(problem, 'invalid')
  return signedUpload('avatars', await downscale(file), {
    issueFailed: '업로드 URL 발급 실패',
    putFailed: '사진 업로드 실패',
    confirmFailed: '사진 확인 실패',
    missingUrl: '사진 확인 응답에 URL이 없습니다.',
  }, fetchImpl)
}
