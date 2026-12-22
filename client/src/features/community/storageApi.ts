/**
 * 파일 저장소 API (P3-10). 게시글 이미지는 서버가 발급한 서명 PUT URL로 올리고, 서버 확인(/complete)을 거친다
 * (클라이언트가 Supabase Storage에 직접 쓰지 않는다 — 저장소는 서버 설정 STORAGE_DRIVER로 바뀐다).
 */
import { getApiUrl } from '../../shared/lib/apiUrl'
import { absoluteApiUrl, signedUpload } from '../../shared/lib/signedUpload'
import { UploadError } from '../../shared/lib/uploadError'

/** 서버 상한과 같게 유지 (server/src/lib/imageStorage.ts). 서버가 최종 판단한다 */
export const POST_IMAGE_MAX_BYTES = 5 * 1024 * 1024
export const POST_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const


/** 업로드 전 검사. 문제가 있으면 사용자에게 보일 메시지 */
export function checkPostImage(file: File): string | null {
  if (!(POST_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    return `${file.name}: jpg, png, webp, gif 이미지만 올릴 수 있습니다.`
  }
  if (file.size <= 0 || file.size > POST_IMAGE_MAX_BYTES) {
    return `${file.name}: 이미지는 ${POST_IMAGE_MAX_BYTES / 1024 / 1024}MB 이하만 올릴 수 있습니다.`
  }
  return null
}

/** 서버 응답의 조회 URL을 절대 URL로 (서버가 상대 경로를 줄 수 있다 — 저장값은 항상 절대 URL) */
export function absoluteImageUrl(url: string, apiBase: string = getApiUrl()): string {
  return absoluteApiUrl(url, apiBase)
}

/** 게시글 이미지 업로드 → 게시글에 저장할 조회 URL */
export async function uploadPostImage(file: File, fetchImpl: typeof fetch = fetch): Promise<string> {
  const problem = checkPostImage(file)
  if (problem) throw new UploadError(problem, 'invalid')

  // 서버가 올라간 파일의 크기·형식·내용을 확인한다 (실패하면 서버가 지움)
  return signedUpload('post-images', file, {
    issueFailed: '이미지 업로드 URL 발급 실패',
    putFailed: '이미지 업로드 실패',
    confirmFailed: '이미지 확인 실패',
    missingUrl: '이미지 확인 응답에 URL이 없습니다.',
  }, fetchImpl)
}
