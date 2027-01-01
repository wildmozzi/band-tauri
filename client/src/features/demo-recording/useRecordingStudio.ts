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
  /** 살아 있는 blob 주소 — 빠지거나 화면을 떠나면 놓아 준다(보관함은 takes와 같은 값을 ref로도 둔다: 갱신 함수 밖에서 놓으려고) */
  const previewUrlRef = useRef<string | null>(null)
  const takesRef = useRef<RecordingTake[]>([])
  /** 레벨 재기(Web Audio) 정리 */
  const stopMeterRef = useRef<(() => void) | null>(null)
  /** 화면이 아직 있는가 — 마이크 허용 창을 기다리는 동안 떠나면 그 뒤에 잡은 스트림을 바로 놓는다(#397 리뷰 M3) */
  const mountedRef = useRef(false)

  const stopMeter = () => {
    stopMeterRef.current?.()
    stopMeterRef.current = null
    setInputLevel(null)
  }

  /** 마이크 스트림의 레벨을 잰다. Web Audio가 없으면 재지 않는다(레벨은 null로 남는다) */
  const startMeter = (stream: MediaStream) => {
    const Ctx = typeof window !== 'undefined' ? (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) : undefined
    if (!Ctx) return
    stopMeterRef.current?.() // 앞의 재기가 남아 있으면 먼저 닫는다
    stopMeterRef.current = null
    let context: AudioContext | null = null
    try {
      context = new Ctx()
      const ctx = context
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 1024
      ctx.createMediaStreamSource(stream).connect(analyser)
      // 제스처 밖에서 만들어졌거나(Safari) 브라우저가 멈춰 둔 컨텍스트는 표본이 0이다 — 깨우고, 돌고 있을 때만 레벨을 보인다(그 밖에는 줄표)
      if (ctx.state === 'suspended') void ctx.resume?.().catch(() => {})
      const samples = new Float32Array(analyser.fftSize)
      const timer = window.setInterval(() => {
        if (ctx.state !== 'running') return
        analyser.getFloatTimeDomainData(samples)
        setInputLevel(levelDbfs(samples))
      }, LEVEL_INTERVAL_MS)
      stopMeterRef.current = () => {
        window.clearInterval(timer)
        void ctx.close().catch(() => {})
      }
    } catch {
      // 잴 수 없으면 레벨 없이 녹음만 한다 — 만들다 만 컨텍스트는 닫는다
      if (context) void context.close().catch(() => {})
    }
  }

  // 화면을 떠나면 녹음·마이크·레벨 재기를 멈추고 blob 주소를 모두 놓는다
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      const recorder = recorderRef.current
      if (recorder) {
        recorder.onstop = null
        if (recorder.state === 'recording') recorder.stop()
      }
      recorderRef.current = null
      streamRef.current?.getTracks().forEach((track) => track.stop())
      streamRef.current = null
      stopMeterRef.current?.()
      stopMeterRef.current = null
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = null
      takesRef.current.forEach((take) => URL.revokeObjectURL(take.url))
      takesRef.current = []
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
      // 허용 창을 기다리는 동안 화면을 떠났으면 잡은 마이크를 바로 놓고 아무것도 시작하지 않는다
      if (!mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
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
        // 정지 단추가 아니라 스스로 멈춰도(마이크를 뽑음·권한 회수로 트랙이 끝남) 레벨 재기를 닫고 마이크를 놓는다
        stopMeter()
        streamRef.current?.getTracks().forEach((track) => track.stop())
        streamRef.current = null
        const blob = new Blob(chunksRef.current, { type: 'audio/webm' })
        setPreviewUrl(URL.createObjectURL(blob))
        const takeUrl = URL.createObjectURL(blob)
        const duration = Math.max(0, Math.round((performance.now() - startedAtRef.current) / 1000))
        takeCountRef.current += 1
        const newTake: RecordingTake = {
          id: generateId(),
          label: `Take ${String(takeCountRef.current).padStart(2, '0')}`,
          url: takeUrl,
          createdAt: new Date().toISOString(),
          duration,
        }
        const next = [newTake, ...takesRef.current]
        // 보관함에서 빠진 테이크의 주소는 놓는다(갱신 함수 밖에서 한 번)
        for (const dropped of next.slice(MAX_TAKES)) URL.revokeObjectURL(dropped.url)
        takesRef.current = next.slice(0, MAX_TAKES)
        setTakes(takesRef.current)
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
