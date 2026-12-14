import { useEffect, useRef, useState } from 'react'
import { generateId, MAX_TAKES, type RecordingState, type RecordingTake } from './recordingLogic'

/** 녹음 데모의 상태와 동작(브라우저 MediaRecorder). 화면(components/RecordingView)은 이것만 받아 그린다 */
export interface RecordingStudio {
  recordingState: RecordingState
  /** 마지막 녹음의 미리듣기 주소(없으면 미리듣기 카드가 없다) */
  recordingUrl: string | null
  recordingError: string | null
  takes: RecordingTake[]
  /** 입력 레벨 표시(데모 — 실제 마이크 값이 아니라 0.4초마다 흔들리는 4~90) */
  inputLevel: number
  /** 파형 막대 48개의 높이(px, 데모 장식) */
  waveform: number[]
  startRecording: () => Promise<void>
  stopRecording: () => void
  resetRecording: () => void
  /** 아직 없는 기능(콘솔에 남기기만 한다) */
  saveToCloud: () => void
  shareTake: (take: RecordingTake) => void
}

export function useRecordingStudio(): RecordingStudio {
  const [recordingState, setRecordingState] = useState<RecordingState>('idle')
  const [recordingUrl, setRecordingUrl] = useState<string | null>(null)
  const [recordingError, setRecordingError] = useState<string | null>(null)
  const [takes, setTakes] = useState<RecordingTake[]>([])
  const [inputLevel, setInputLevel] = useState(12)
  const [waveform] = useState(() => Array.from({ length: 48 }, (_, idx) => 12 + (idx % 4) * 8 + Math.random() * 45))

  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])

  useEffect(() => {
    const meter = setInterval(() => {
      setInputLevel((prev) => {
        const swing = Math.max(4, Math.min(90, prev + (Math.random() - 0.5) * 25))
        return Math.round(swing)
      })
    }, 400)
    return () => clearInterval(meter)
  }, [])

  useEffect(() => {
    return () => {
      recorderRef.current?.stop()
      streamRef.current?.getTracks().forEach((track) => track.stop())
      if (recordingUrl) URL.revokeObjectURL(recordingUrl)
    }
  }, [recordingUrl])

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
        const previewUrl = URL.createObjectURL(blob)
        const takeUrl = URL.createObjectURL(blob)
        setRecordingUrl((prevUrl) => {
          if (prevUrl) URL.revokeObjectURL(prevUrl)
          return previewUrl
        })
        const duration = Math.round(6 + Math.random() * 18)
        setTakes((prev) => {
          const newTake: RecordingTake = {
            id: generateId(),
            label: `Take ${String(prev.length + 1).padStart(2, '0')}`,
            url: takeUrl,
            createdAt: new Date().toISOString(),
            duration,
          }
          return [newTake, ...prev].slice(0, MAX_TAKES)
        })
        setRecordingState('preview')
      }
      recorder.start()
      setRecordingError(null)
      setRecordingState('recording')
    } catch {
      setRecordingError('마이크 권한이 필요합니다.')
    }
  }

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state === 'recording') {
      recorderRef.current.stop()
      streamRef.current?.getTracks().forEach((track) => track.stop())
      streamRef.current = null
    }
  }

  const resetRecording = () => {
    if (recordingUrl) URL.revokeObjectURL(recordingUrl)
    setRecordingUrl(null)
    setRecordingState('idle')
  }

  const saveToCloud = () => {
    // TODO: 클라우드 저장 로직
    console.log('Saving to cloud...')
  }

  const shareTake = () => {
    // TODO: 공유 로직
    console.log('Sharing take...')
  }

  return { recordingState, recordingUrl, recordingError, takes, inputLevel, waveform, startRecording, stopRecording, resetRecording, saveToCloud, shareTake }
}
