// 합주실 화면(웹·데스크톱 앱)이 같이 쓰는 타입·상수·순수 함수. 엔진·피어 진단 글은 데스크톱 앱 전용이라 components/desktop/engineText.ts에 있다.
import type { DetailRoom, InstrumentSlot } from '../rooms'
export type { DetailRoom, InstrumentSlot }

// 악기 정보 (아이콘, 이름)
export const INSTRUMENT_INFO: Record<string, { icon: string; name: string }> = {
  vocal: { icon: '🎤', name: '보컬' },
  guitar: { icon: '🎸', name: '기타' },
  bass: { icon: '🎸', name: '베이스' },
  keyboard: { icon: '🎹', name: '건반' },
  drums: { icon: '🥁', name: '드럼' },
  other: { icon: '🎵', name: '기타 악기' },
}

/** 모르는 악기는 🎵 + id */
export function instrumentInfo(instrument: string): { icon: string; name: string } {
  return INSTRUMENT_INFO[instrument] || { icon: '🎵', name: instrument }
}

export const RTC_STATUS_TEXT: Record<string, string> = {
  idle: '대기',
  connecting: '연결 중',
  live: 'LIVE',
  error: '에러',
}

// 네트워크 품질 아이콘 (관람 방송 채널)
export const QUALITY_ICONS: Record<string, { icon: string; color: string; label: string }> = {
  excellent: { icon: '🟢', color: 'var(--success)', label: '최상' },
  good: { icon: '🟢', color: 'var(--success)', label: '양호' },
  fair: { icon: '🟡', color: 'var(--warning)', label: '보통' },
  poor: { icon: '🔴', color: 'var(--error)', label: '불량' },
  unknown: { icon: '⚪', color: 'var(--gray-400)', label: '측정 중' },
}

export const PUBLIC_WEB_URL: string | undefined = import.meta.env.VITE_PUBLIC_WEB_URL || undefined

/** 믹서 설정이 아직 없는 채널의 기본값 */
export const DEFAULT_MIX = { volume: 1, pan: 0, muted: false }

/** 패닝 표시: L50 / R30 / C */
export function formatPan(pan: number): string {
  return pan < 0 ? `L${Math.round(Math.abs(pan) * 100)}` : pan > 0 ? `R${Math.round(pan * 100)}` : 'C'
}

/** 레벨 미터 색 단계 클래스 */
export function levelClass(level: number): string {
  return level > 80 ? 'high' : level > 50 ? 'mid' : ''
}

/** 녹음 시간 m:ss */
export function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

const pad2 = (n: number) => n.toString().padStart(2, '0')

/** 녹음 시각 HH:MM */
export function recordingTimeLabel(timestamp: number): string {
  const date = new Date(timestamp)
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/** 녹음 목록의 파일 형식 표시 */
export function recordingFormatLabel(mimeType: string): string {
  return mimeType.includes('webm') ? 'WebM'
    : mimeType.includes('mp4') ? 'M4A'
    : mimeType.includes('ogg') ? 'OGG'
    : 'Audio'
}

/** MIME 타입에 따른 다운로드 확장자 */
export function recordingExtension(mimeType: string): string {
  if (mimeType.includes('mp4')) return 'm4a'
  if (mimeType.includes('ogg')) return 'ogg'
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return 'mp3'
  if (mimeType.includes('wav')) return 'wav'
  return 'webm'
}

/** recording_YYYYMMDD_HHMM.ext (로컬 시각) */
export function recordingFilename(timestamp: number, mimeType: string): string {
  const date = new Date(timestamp)
  return `recording_${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}_${pad2(date.getHours())}${pad2(date.getMinutes())}.${recordingExtension(mimeType)}`
}

/** 녹음 파일 다운로드 (a[download] 클릭) */
export function downloadRecording(recording: { url: string; timestamp: number; mimeType: string }) {
  const a = document.createElement('a')
  a.href = recording.url
  a.download = recordingFilename(recording.timestamp, recording.mimeType)
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

/** 그 악기를 쓰는 연주자 수 */
export function instrumentUsage(peerInstruments: Record<string, { instrument: string }>, instrumentId: string): number {
  return Object.values(peerInstruments).filter(p => p.instrument === instrumentId).length
}

/** 연주자 이름 (닉네임 없으면 "연주자 abcd") */
export function performerName(nickname: string | null | undefined, peerId: string): string {
  return nickname || `연주자 ${peerId.slice(0, 4)}`
}
