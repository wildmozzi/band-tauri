import { useRef, useState, type ChangeEvent } from 'react'
import type { KaraokeStatus } from './karaokeStatus'
import { uploadMusicFile, type UploadResponse } from './musicApi'

interface ScoreUploadOptions {
  onUploadSuccess: (result: UploadResponse) => void
  onUploadError?: (error: string) => void
}

export const MP3_NOT_READY = 'MP3 → MIDI 변환은 준비 중이에요.'

/** 가상음악의 악보 파일(MusicXML·MIDI·PDF) 올리기: 파일 고르기 → 업로드 → 결과 알림. 모양은 components/ScoreUpload */
export function useScoreUpload({ onUploadSuccess, onUploadError }: ScoreUploadOptions) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [status, setStatus] = useState<KaraokeStatus | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    // 파일 창에서 "모든 파일"로 MP3를 골라도 올리지 않는다 — 변환은 준비 중(서버도 501, #307 6번)
    if (file && file.name.toLowerCase().endsWith('.mp3')) {
      setSelectedFile(null)
      e.target.value = ''
      setStatus({ kind: 'error', text: MP3_NOT_READY })
      return
    }
    if (file) {
      setSelectedFile(file)
      setStatus(null)
    }
  }

  const handleUpload = async () => {
    if (!selectedFile) {
      setStatus({ kind: 'error', text: '파일을 선택해주세요.' })
      return
    }

    setIsUploading(true)
    setStatus({ kind: 'busy', text: '파일 업로드 중...' })

    try {
      const result = await uploadMusicFile(selectedFile)

      if (result.success) {
        setStatus({ kind: 'done', text: result.message || '업로드 성공!' })
        onUploadSuccess(result)

        // 입력 초기화
        setSelectedFile(null)
        if (fileInputRef.current) {
          fileInputRef.current.value = ''
        }
      } else {
        const errorMsg = result.error || '업로드 실패'
        setStatus({ kind: 'error', text: `오류: ${errorMsg}` })
        onUploadError?.(errorMsg)
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : '알 수 없는 오류'
      setStatus({ kind: 'error', text: `오류: ${errorMsg}` })
      onUploadError?.(errorMsg)
    } finally {
      setIsUploading(false)
    }
  }

  const handleClear = () => {
    setSelectedFile(null)
    setStatus(null)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  return {
    fileInputRef,
    selectedFile,
    isUploading,
    status,
    onFileChange: handleFileChange,
    onUpload: handleUpload,
    onClear: handleClear,
  }
}

export type ScoreUploadState = ReturnType<typeof useScoreUpload>
