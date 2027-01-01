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

/** 레벨 표시의 바닥(dBFS) — 이보다 작은 소리는 바닥으로 본다 */
export const LEVEL_FLOOR_DBFS = -60

/** 마이크 표본(-1~1)의 RMS 레벨(dBFS, 0 이하 · 바닥 LEVEL_FLOOR_DBFS) */
export function levelDbfs(samples: ArrayLike<number>): number {
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  const rms = samples.length > 0 ? Math.sqrt(sum / samples.length) : 0
  if (rms <= 0) return LEVEL_FLOOR_DBFS
  return Math.max(LEVEL_FLOOR_DBFS, Math.min(0, 20 * Math.log10(rms)))
}

/** 레벨(dBFS) → 막대 채움(0~1): 바닥이 0, 0 dBFS가 1. 잴 수 없으면 0 */
export const levelFill = (dbfs: number | null): number => (dbfs === null ? 0 : (dbfs - LEVEL_FLOOR_DBFS) / -LEVEL_FLOOR_DBFS)

/** 레벨 글자: 정수 dBFS, 잴 수 없으면 줄표 */
export const levelText = (dbfs: number | null): string => (dbfs === null ? '— dBFS' : `${Math.round(dbfs)} dBFS`)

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
