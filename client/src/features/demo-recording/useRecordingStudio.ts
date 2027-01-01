import { useEffect, useRef, useState } from 'react'
import { showNotice } from '../../shared/ui/notify'
import { generateId, levelDbfs, MAX_TAKES, type RecordingState, type RecordingTake } from './recordingLogic'

/** 녹음 데모의 상태와 동작(브라우저 MediaRecorder). 화면(components/RecordingView)은 이것만 받아 그린다 */
export interface RecordingStudio {
  recordingState: RecordingState
  /** 마지막 녹음의 미리듣기 주소(없으면 미리듣기 카드가 없다) */
  recordingUrl: string | null
  recordingError: string | null
  takes: RecordingTake[]
  /** 마이크 입력 레벨(dBFS, 0 이하). 녹음 중에만 실제 마이크에서 잰다 — 마이크가 꺼져 있거나 잴 수 없으면 null */
  inputLevel: number | null
  /** 파형 막대 48개의 높이(px, 데모 장식) */
  waveform: number[]
  startRecording: () => Promise<void>
  stopRecording: () => void
  resetRecording: () => void
  /** 아직 없는 기능 — 준비 중이라고 알린다 */
  saveToCloud: () => void
  shareTake: (take: RecordingTake) => void
}

/** 레벨을 읽는 간격(ms) */
const LEVEL_INTERVAL_MS = 100

export const CLOUD_NOT_READY = '클라우드 저장은 준비 중이에요. 지금은 로컬 저장으로 내려받아 주세요.'
export const shareNotReady = (take: RecordingTake) => `${take.label} 공유는 준비 중이에요. 지금은 다운로드로 내려받아 보내 주세요.`

export function useRecordingStudio(): RecordingStudio {
  const [recordingState, setRecordingState] = useState<RecordingState>('idle')
  const [recordingUrl, setRecordingUrl] = useState<string | null>(null)
  const [recordingError, setRecordingError] = useState<string | null>(null)
  const [takes, setTakes] = useState<RecordingTake[]>([])
  const [inputLevel, setInputLevel] = useState<number | null>(null)
  const [waveform] = useState(() => Array.from({ length: 48 }, (_, idx) => 12 + (idx % 4) * 8 + Math.random() * 45))

  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])
  /** 지금까지 만든 테이크 수 — 보관함이 넘쳐 앞 것이 빠져도 번호가 겹치지 않는다("Take 05"가 되풀이되던 것) */
  const takeCountRef = useRef(0)
  /** 녹음을 시작한 때(performance.now) — 테이크 길이는 실제로 녹음한 시간이다 */
  const startedAtRef = useRef(0)
  /** 살아 있는 blob 주소 — 빠지거나 화면을 떠나면 놓아 준다 */
  const previewUrlRef = useRef<string | null>(null)
  const takeUrlsRef = useRef(new Set<string>())
  /** 레벨 재기(Web Audio) 정리 */
  const stopMeterRef = useRef<(() => void) | null>(null)

  const stopMeter = () => {
    stopMeterRef.current?.()
    stopMeterRef.current = null
    setInputLevel(null)
  }

  /** 마이크 스트림의 레벨을 잰다. Web Audio가 없으면 재지 않는다(레벨은 null로 남는다) */
  const startMeter = (stream: MediaStream) => {
    const Ctx = typeof window !== 'undefined' ? (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) : undefined
    if (!Ctx) return
    try {
      const context = new Ctx()
      const analyser = context.createAnalyser()
      analyser.fftSize = 1024
      context.createMediaStreamSource(stream).connect(analyser)
      const samples = new Float32Array(analyser.fftSize)
      const timer = window.setInterval(() => {
        analyser.getFloatTimeDomainData(samples)
        setInputLevel(levelDbfs(samples))
      }, LEVEL_INTERVAL_MS)
      stopMeterRef.current = () => {
        window.clearInterval(timer)
        void context.close().catch(() => {})
      }
    } catch {
      // 잴 수 없으면 레벨 없이 녹음만 한다
    }
  }

  // 화면을 떠나면 녹음·마이크·레벨 재기를 멈추고 blob 주소를 모두 놓는다
  useEffect(() => {
    const takeUrls = takeUrlsRef.current
    return () => {
      const recorder = recorderRef.current
      if (recorder) {
        recorder.onstop = null
        if (recorder.state === 'recording') recorder.stop()
      }
      streamRef.current?.getTracks().forEach((track) => track.stop())
      stopMeterRef.current?.()
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
      takeUrls.forEach((url) => URL.revokeObjectURL(url))
      takeUrls.clear()
    }
  }, [])

  const setPreviewUrl = (url: string | null) => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
    previewUrlRef.current = url
    setRecordingUrl(url)
  }

  const startRecording = async () => {
    if (recordingState === 'recording') return
    if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
      setRecordingError('이 브라우저는 오디오 녹음을 지원하지 않습니다.')
      return
    }
    if (typeof MediaRecorder === 'undefined') {
      setRecordingError('MediaRecorder API를 사용할 수 없습니다.')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      const recorder = new MediaRecorder(stream)
      recorderRef.current = recorder
      chunksRef.current = []
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data)
        }
      }
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: 'audio/webm' })
        setPreviewUrl(URL.createObjectURL(blob))
        const takeUrl = URL.createObjectURL(blob)
        takeUrlsRef.current.add(takeUrl)
        const duration = Math.max(0, Math.round((performance.now() - startedAtRef.current) / 1000))
        takeCountRef.current += 1
        const newTake: RecordingTake = {
          id: generateId(),
          label: `Take ${String(takeCountRef.current).padStart(2, '0')}`,
          url: takeUrl,
          createdAt: new Date().toISOString(),
          duration,
        }
        setTakes((prev) => {
          const next = [newTake, ...prev]
          // 보관함에서 빠진 테이크의 주소는 놓는다
          for (const dropped of next.slice(MAX_TAKES)) {
            URL.revokeObjectURL(dropped.url)
            takeUrlsRef.current.delete(dropped.url)
          }
          return next.slice(0, MAX_TAKES)
        })
        setRecordingState('preview')
      }
      recorder.start()
      startedAtRef.current = performance.now()
      startMeter(stream)
      setRecordingError(null)
      setRecordingState('recording')
    } catch {
      setRecordingError('마이크 권한이 필요합니다.')
    }
  }

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state === 'recording') {
      stopMeter()
      recorderRef.current.stop()
      streamRef.current?.getTracks().forEach((track) => track.stop())
      streamRef.current = null
    }
  }

  const resetRecording = () => {
    setPreviewUrl(null)
    setRecordingState('idle')
  }

  const saveToCloud = () => showNotice(CLOUD_NOT_READY)

  const shareTake = (take: RecordingTake) => showNotice(shareNotReady(take))

  return { recordingState, recordingUrl, recordingError, takes, inputLevel, waveform, startRecording, stopRecording, resetRecording, saveToCloud, shareTake }
}
