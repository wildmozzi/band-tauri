/**
 * 게시글 입력 규칙 (P3-10d) — 새 글 검증(routes/schemas의 zod)과 수정 규칙(postService)이 함께 쓴다.
 * 서비스가 라우트 계층을 import하지 않도록 여기 둔다(#307 9번). 이미지 최대 5장(클라이언트 MAX_IMAGES)
 */
export const POST_INSTRUMENTS = ['vocal', 'guitar', 'bass', 'keyboard', 'drums', 'other'] as const
export const POST_CATEGORIES = ['session', 'collab', 'beta', 'feedback', 'general'] as const
export const POST_LIMITS = { title: 200, content: 20_000, tags: 20, tagLength: 50, images: 5 } as const

export interface FieldIssue {
  field: string
  message: string
}

const POST_FIELD_LABELS: Record<string, string> = {
  title: '제목', content: '내용', tags: '태그', images: '이미지', instrument: '악기', category: '카테고리',
}

/** 게시글 필드 이름 → 사용자 표시 이름 */
export function postFieldLabel(field: string): string {
  return POST_FIELD_LABELS[field] ?? field
}
