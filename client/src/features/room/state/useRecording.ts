/**
 * 합주 녹음 (MediaRecorder). 녹음 소스는 호출자가 정한다:
 * - 관람자: 수신 중인 방송 믹스(Web Audio 그래프)
 * - 앱 연주자: 엔진 믹스(engine_subscribe_mix → MixSource)
 */
import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { RoomSessionStore } from './roomSessionStore'
import { showNotice } from '../../../shared/ui/notify'

export interface Recording {
  id: string
  blob: Blob
  url: string
  timestamp: number
  duration: number
  mimeType: string
  /** 내려받기를 누른 적이 있다 — 로그아웃 확인(P2-34 ③)이 아직 안 받은 녹음만 센다 */
  downloaded?: boolean
}

export interface RecordingSource {
  stream: MediaStream
  release?: () => void
}

function pickMimeType(): string {
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
  return types.find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) ?? ''
}

/** 녹음 상태·목록·시간은 스토어의 recording 슬라이스에 쓴다 */
export function useRecording(resolveSource: () => Promise<RecordingSource | null>, store: RoomSessionStore) {
  const { setIsRecording, setRecordings, setRecordingDuration } = useMemo(() => ({
    setIsRecording: store.fieldSetter('recording', 'isRecording'),
    setRecordings: store.fieldSetter('recording', 'recordings'),
    setRecordingDuration: store.fieldSetter('recording', 'recordingDuration'),
  }), [store])
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const startRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const releaseRef = useRef<(() => void) | null>(null)
  const resolveRef = useRef(resolveSource)
  resolveRef.current = resolveSource
  /** discardAll마다 올린다 — 그 전에 시작한 녹음의 늦은 onstop은 목록에 넣지 않는다(로그아웃 뒤 다음 계정에 보이지 않게) */
  const epochRef = useRef(0)

  const clearTimer = () => {
    if (timerRef.current) clearInterval(timerRef.current)
    timerRef.current = null
  }

  const startRecording = useCallback(async () => {
    if (recorderRef.current) return
    let source: RecordingSource | null = null
    const startEpoch = epochRef.current
    try {
      source = await resolveRef.current()
    } catch (err) {
      console.error('[Recording] 소스 준비 실패:', err)
    }
    // 소스를 기다리는 사이 로그아웃됐다(discardAll): 시작하지 않는다
    if (startEpoch !== epochRef.current || recorderRef.current) {
      source?.release?.()
      return
    }
    if (!source || source.stream.getAudioTracks().length === 0) {
      source?.release?.()
      showNotice('녹음할 오디오가 없습니다. 연주가 들리는 상태에서 녹음해주세요.', 'warn')
      return
    }
    try {
      const mimeType = pickMimeType()
      const recorder = new MediaRecorder(source.stream, mimeType ? { mimeType } : undefined)
      recorderRef.current = recorder
      releaseRef.current = source.release ?? null
      chunksRef.current = []
      startRef.current = Date.now()
      const epoch = epochRef.current

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data)
      }
      recorder.onstop = () => {
        clearTimer()
        setRecordingDuration(0)
        releaseRef.current?.()
        releaseRef.current = null
        if (epoch !== epochRef.current) return
        const chunks = chunksRef.current
        if (chunks.length === 0) {
          showNotice('녹음된 데이터가 없습니다.', 'warn')
          return
        }
        const type = recorder.mimeType || 'audio/webm'
        const blob = new Blob(chunks, { type })
        setRecordings((prev) => [...prev, {
          id: `rec-${Date.now()}`,
          blob,
          url: URL.createObjectURL(blob),
          timestamp: startRef.current,
          duration: Math.floor((Date.now() - startRef.current) / 1000),
          mimeType: type,
        }])
      }
      recorder.start(500)
      setIsRecording(true)
      timerRef.current = setInterval(() => {
        setRecordingDuration(Math.floor((Date.now() - startRef.current) / 1000))
      }, 1000)
    } catch (err) {
      source.release?.()
      recorderRef.current = null
      showNotice('녹음을 시작할 수 없습니다: ' + (err instanceof Error ? err.message : '알 수 없는 오류'), 'bad')
    }
  }, [setIsRecording, setRecordings, setRecordingDuration])

  const stopRecording = useCallback(() => {
    const recorder = recorderRef.current
    if (!recorder) return
    recorderRef.current = null
    if (recorder.state !== 'inactive') recorder.stop()
    setIsRecording(false)
  }, [setIsRecording])

  const deleteRecording = useCallback((id: string) => {
    setRecordings((prev) => {
      const rec = prev.find((r) => r.id === id)
      if (rec) URL.revokeObjectURL(rec.url)
      return prev.filter((r) => r.id !== id)
    })
  }, [setRecordings])

  const markDownloaded = useCallback((id: string) => {
    setRecordings((prev) => (prev.some((r) => r.id === id && !r.downloaded) ? prev.map((r) => (r.id === id ? { ...r, downloaded: true } : r)) : prev))
  }, [setRecordings])

  /**
   * 로그아웃·계정 전환(P2-34 ③, #293 리뷰 M-1): 녹음 중이면 멈추고(소스는 onstop이 놓는다) 그 녹음은 버리며, 목록을 비우고 URL을 놓는다.
   * 녹음은 그 계정의 것이다 — 같은 탭의 다음 계정에 보이지 않게. 보통 퇴장(leaveRoom)은 부르지 않는다(로그아웃까지 목록 유지)
   */
  const discardAll = useCallback(() => {
    epochRef.current++
    stopRecording()
    setRecordings((prev) => {
      if (prev.length === 0) return prev
      prev.forEach((r) => URL.revokeObjectURL(r.url))
      return []
    })
  }, [stopRecording, setRecordings])

  useEffect(() => () => {
    clearTimer()
    recorderRef.current?.stop()
  }, [])

  return { startRecording, stopRecording, deleteRecording, markDownloaded, discardAll }
}
