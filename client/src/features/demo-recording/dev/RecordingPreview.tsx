// 녹음 화면 미리보기(/dev/shell — 개발 서버와 e2e 빌드에만 있다). 마이크·MediaRecorder 없이 정해 둔 값으로 그린다
import { useMemo } from 'react'
import { RecordingView } from '../components/RecordingView'
import type { RecordingTake } from '../recordingLogic'
import type { RecordingStudio } from '../useRecordingStudio'

/** 녹음 화면의 상태: error = 마이크 권한 거절 뒤(대기), recording = 녹음 중(테이크 2개), preview = 녹음을 마친 뒤(미리듣기 + 테이크 4개) */
export type PreviewRecording = 'idle' | 'recording' | 'preview' | 'error'

/** 0.5초 무음 WAV(8 kHz·8비트) — 재생 막대가 늘 같은 길이를 보이게 */
function silentWav() {
  const samples = 4000
  const bytes = new Uint8Array(44 + samples)
  const view = new DataView(bytes.buffer)
  const text = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF')
  view.setUint32(4, 36 + samples, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 8000, true)
  view.setUint32(28, 8000, true)
  view.setUint16(32, 1, true)
  view.setUint16(34, 8, true)
  text(36, 'data')
  view.setUint32(40, samples, true)
  bytes.fill(128, 44)
  return `data:audio/wav;base64,${btoa(String.fromCharCode(...bytes))}`
}

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const WAVEFORM = Array.from({ length: 48 }, (_, i) => 12 + (i % 4) * 8 + ((i * 37) % 45))
const nothing = () => {}

export function RecordingPreview({ state }: { state: PreviewRecording }) {
  const studio = useMemo<RecordingStudio>(() => {
    const url = silentWav()
    const take = (n: number, minutes: number, duration: number): RecordingTake => ({
      id: `take-${n}`,
      label: `Take ${String(n).padStart(2, '0')}`,
      url,
      createdAt: ago(minutes),
      duration,
    })
    const takes = state === 'preview' ? [take(5, 0, 14), take(4, 12, 9), take(3, 3 * 60, 21), take(2, 2 * 24 * 60, 7)] : state === 'recording' ? [take(2, 4, 11), take(1, 25, 18)] : []
    return {
      recordingState: state === 'error' ? 'idle' : state,
      recordingUrl: state === 'preview' ? url : null,
      recordingError: state === 'error' ? '마이크 권한이 필요합니다.' : null,
      takes,
      inputLevel: state === 'recording' ? -14 : null,
      waveform: WAVEFORM,
      startRecording: async () => {},
      stopRecording: nothing,
      resetRecording: nothing,
      saveToCloud: nothing,
      shareTake: nothing,
    }
  }, [state])
  return <RecordingView studio={studio} />
}
