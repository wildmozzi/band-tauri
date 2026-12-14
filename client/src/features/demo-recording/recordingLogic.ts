/** 녹음 데모의 값과 순수 함수 — 화면(components)과 훅(useRecordingStudio)이 같이 쓴다 */

export type RecordingState = 'idle' | 'recording' | 'preview'

export type RecordingTake = {
  id: string
  label: string
  url: string
  createdAt: string
  duration: number
}

/** 테이크 보관함에 남기는 수(새 것이 앞, 넘치면 오래된 것부터 빠진다) */
export const MAX_TAKES = 4

export const STATUS_COPY: Record<RecordingState, { title: string; description: string }> = {
  idle: { title: '대기 중', description: '마이크 입력을 준비하세요.' },
  recording: { title: 'REC 진행 중', description: '실시간 레벨과 타이밍을 모니터링하세요.' },
  preview: { title: '미리듣기', description: '테이크를 확인하고 루프에 추가하세요.' },
}

export const generateId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2)

export function formatRelativeTime(iso: string) {
  const diff = Date.now() - new Date(iso).getTime()
  const minutes = Math.max(0, Math.round(diff / 60000))
  if (minutes < 1) return '방금 전'
  if (minutes < 60) return `${minutes}분 전`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}시간 전`
  const days = Math.round(hours / 24)
  return `${days}일 전`
}
