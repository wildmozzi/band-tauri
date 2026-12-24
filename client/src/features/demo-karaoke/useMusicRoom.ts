import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth'
import {
  clearStemHistory,
  fetchFreshStemHistory,
  invalidateStemHistory,
  useDeleteStemSeparationMutation,
  useStemHistoryQuery,
} from './stemQueries'
import {
  separateAudioStems,
  getMusicFileUrl,
  getStemsFromSeparation,
  getAvailableStemsFromSeparation,
  type SeparatedStems,
  type StemSeparation,
} from './musicApi'
import { stemFileExtension, fetchStemForDownload, saveBlob } from './stemAudio'
import { allStemsEnabled, dataUrlToBlob, hasDuplicateSeparation, nonEmptyStems, stemFileNameFromPath } from './musicRoomLogic'
import type { KaraokeStatus } from './karaokeStatus'
import { useStemPlayer } from './useStemPlayer'
import { AudioUnsupportedError } from './toneAudio'
import { showNotice, useAskConfirm } from '../../shared/ui/notify'

/** kit Slider는 숫자를 준다 — useStemPlayer는 range 입력의 change 이벤트를 받는다(훅은 그대로 둔다) */
const rangeEvent = (value: number) => ({ target: { value: String(value) } }) as ChangeEvent<HTMLInputElement>

/**
 * 음악재생 방(데모)의 동작: MP3를 올려 세션별로 분리하고, 분리 기록(로그인한 계정)에서 다시 불러오고, 스템을 내려받는다.
 * 재생·탐색·스템 켜기/끄기·볼륨·템포·음정은 useStemPlayer. 모양은 components/MusicRoomView가 그린다.
 */
export function useMusicRoom() {
  // 노래방 화면이 내려가면 열린 확인(삭제·다시 분리)은 취소로 닫힌다
  const askConfirm = useAskConfirm()
  // 상태 관리
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [isSeparating, setIsSeparating] = useState(false)
  const [separatedStems, setSeparatedStems] = useState<SeparatedStems>({})
  const [availableStems, setAvailableStems] = useState<string[]>([])
  const [status, setStatus] = useState<KaraokeStatus | null>(null)

  // 인증 상태 (AuthContext)
  const { user } = useAuth()
  const userId = user?.id ?? null
  const isLoggedIn = Boolean(user)
  const queryClient = useQueryClient()

  // 히스토리 상태 (stemQueries.ts)
  const [showHistory, setShowHistory] = useState(false)
  const historyQuery = useStemHistoryQuery(userId, showHistory && isLoggedIn)
  const separationHistory: StemSeparation[] = historyQuery.data ?? []
  const loadingHistory = historyQuery.isFetching
  // 기록을 받지 못했는데 조회가 실패했다(오프라인·서버 다운) — "저장된 분리 결과가 없습니다"가 아니라 오류로
  const historyError = historyQuery.isError && !historyQuery.data
  const deleteSeparation = useDeleteStemSeparationMutation(userId)
  const [currentSeparationId, setCurrentSeparationId] = useState<string | null>(null)
  const [loadingStemsFromHistory, setLoadingStemsFromHistory] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)

  // 플레이어 (재생·탐색·스템 켜기/끄기·볼륨·템포·음정)
  const player = useStemPlayer(availableStems.length > 0)
  const { setStemStates, loadStems, resetPlayer } = player

  // 로그아웃하면 히스토리를 닫고 비운다
  useEffect(() => {
    if (isLoggedIn) return
    setShowHistory(false)
    clearStemHistory(queryClient)
  }, [isLoggedIn, queryClient])

  // 파일 선택 핸들러
  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      setSelectedFile(file)
      setStatus(null)
    }
  }

  // 파일 업로드 및 음원 분리
  const handleUploadAndSeparate = async () => {
    if (!selectedFile) {
      showNotice('MP3 파일을 선택해주세요.', 'warn')
      return
    }

    // 만료되지 않은 같은 이름의 기록이 있으면 확인 요청
    // DB에 깨진 이름으로 저장된 기존 레코드도 디코딩해서 비교
    const history = await fetchFreshStemHistory(queryClient, userId)
    const hasDuplicate = hasDuplicateSeparation(history, selectedFile.name, new Date())
    if (hasDuplicate) {
      const confirmed = await askConfirm({ title: '같은 이름의 분리 기록이 있습니다', message: '같은 파일을 다시 분리할까요?', confirmLabel: '계속 분리' })
      if (!confirmed) return
    }

    setIsSeparating(true)
    setStatus({ kind: 'busy', text: '음원 분리 중... (시간이 걸릴 수 있습니다)' })

    try {
      // 음원 분리 API 호출
      const result = await separateAudioStems(selectedFile)

      if (!result.success || !result.stems) {
        throw new Error(result.error || '음원 분리 실패')
      }

      // stems가 비어있는지 확인
      const stemKeys = Object.keys(result.stems)
      if (stemKeys.length === 0) {
        throw new Error('분리된 스템이 없습니다. 서버 로그를 확인하세요.')
      }

      setSeparatedStems(result.stems)
      // 새 분리 기록이 생겼으니 히스토리를 다시 읽게 한다
      void invalidateStemHistory(queryClient, userId)
      setAvailableStems(result.availableStems || Object.keys(result.stems))

      // 초기 스템 상태 설정 (모두 활성화)
      setStemStates(allStemsEnabled(Object.keys(result.stems)))

      // 플레이어에 스템 로드
      await loadStems(result.stems as Record<string, string>)

      setStatus({ kind: 'done', text: '음원 분리 완료!' })

      // 파일 입력 초기화
      setSelectedFile(null)
      if (fileInputRef.current) {
        fileInputRef.current.value = ''
      }
    } catch (error) {
      console.error('[MusicRoom] Upload error:', error)
      const reason = error instanceof Error ? error.message : 'Unknown error'
      // 화면 안 안내(role=alert)가 이유를 읽어 준다 — 알림 줄로 한 번 더 띄우지 않는다
      setStatus({ kind: 'error', text: `오류: ${reason}` })
    } finally {
      setIsSeparating(false)
    }
  }

  // 스템 다운로드
  const handleDownloadStem = (stemName: string) => {
    const stemData = separatedStems[stemName as keyof SeparatedStems]
    if (!stemData) return

    // base64 data URL인 경우
    if (stemData.startsWith('data:')) {
      const extension = stemFileExtension(stemData)

      // base64를 Blob으로 변환
      const blob = dataUrlToBlob(stemData)

      // 다운로드
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${stemName}.${extension}`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } else if (/^https?:\/\//.test(stemData)) {
      // Storage 공개 URL (.ogg 또는 이전 기록 .wav): cross-origin이라 <a download>가 무시되므로 blob으로 받아 저장
      fetchStemForDownload(stemData, stemName)
        .then(({ blob, fileName }) => saveBlob(blob, fileName))
        .catch((err) => {
          console.error('[MusicRoom] stem download failed:', err)
          setStatus({ kind: 'error', text: '스템 다운로드에 실패했습니다.' })
        })
    } else {
      // 파일 경로인 경우
      const fileName = stemFileNameFromPath(stemData, stemName)
      const fileUrl = getMusicFileUrl(fileName)

      const a = document.createElement('a')
      a.href = fileUrl
      a.download = fileName
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
    }
  }

  // 모든 스템 다운로드
  const handleDownloadAllStems = () => {
    availableStems.forEach((stemName, index) => {
      // 각 파일 다운로드 (약간의 딜레이 추가)
      setTimeout(() => handleDownloadStem(stemName), index * 300)
    })
  }

  // 히스토리 로드
  const loadHistory = async () => {
    const { error } = await historyQuery.refetch()
    if (error) console.error('Failed to load history:', error)
  }

  // 히스토리 토글
  const handleToggleHistory = () => {
    const newShowHistory = !showHistory
    setShowHistory(newShowHistory)
    // 처음 열 때는 쿼리가 켜지면서 조회한다. 이미 읽었는데 비어 있으면 다시 읽는다(기존 동작)
    if (newShowHistory && historyQuery.isFetched && separationHistory.length === 0) {
      loadHistory()
    }
  }

  // 히스토리에서 불러오기
  const handleLoadFromHistory = async (separation: StemSeparation) => {
    try {
      setLoadingStemsFromHistory(true)
      setShowHistory(false)

      resetPlayer()
      setSeparatedStems({})
      setAvailableStems([])

      const stems = getStemsFromSeparation(separation)
      const availStems = getAvailableStemsFromSeparation(separation)

      setStatus({ kind: 'busy', text: `"${separation.original_filename}" 불러오는 중...` })
      await loadStems(nonEmptyStems(stems))

      setSeparatedStems(stems)
      setAvailableStems(availStems)
      setCurrentSeparationId(separation.id)

      setStemStates(allStemsEnabled(availStems))

      setStatus({ kind: 'done', text: `"${separation.original_filename}" 불러오기 완료` })
    } catch (error) {
      console.error('Failed to load from history:', error)
      // 소리를 낼 수 없는 브라우저면 그 이유를 말한다(다시 해도 같다)
      showNotice(error instanceof AudioUnsupportedError ? error.message : '분리 결과를 불러오지 못했습니다.', 'bad')
      setStatus(null)
    } finally {
      setLoadingStemsFromHistory(false)
    }
  }

  // 히스토리에서 삭제
  const handleDeleteFromHistory = async (separationId: string) => {
    const ok = await askConfirm({ title: '이 분리 결과를 삭제할까요?', message: '삭제한 분리 결과는 되돌릴 수 없습니다.', confirmLabel: '삭제', danger: true })
    if (!ok) return

    try {
      const success = await deleteSeparation.mutateAsync(separationId)
      if (success) {
        if (currentSeparationId === separationId) setCurrentSeparationId(null)
      } else {
        showNotice('분리 결과를 삭제하지 못했습니다.', 'bad')
      }
    } catch (error) {
      console.error('Failed to delete:', error)
      showNotice('분리 결과를 삭제하지 못했습니다.', 'bad')
    }
  }

  return {
    /** 분리 기록은 로그인한 계정에만 있다 */
    isLoggedIn,
    upload: {
      fileInputRef,
      selectedFile,
      status,
      isSeparating,
      /** 분리 중이거나 기록에서 불러오는 중 — 파일 고르기·분리를 막는다 */
      busy: isSeparating || loadingStemsFromHistory,
      onFileChange: handleFileChange,
      onSeparate: handleUploadAndSeparate,
    },
    history: {
      open: showHistory,
      loading: loadingHistory,
      error: historyError,
      items: separationHistory,
      currentId: currentSeparationId,
      /** 고른 기록의 스템을 받는 중 */
      loadingStems: loadingStemsFromHistory,
      onToggle: handleToggleHistory,
      onRefresh: loadHistory,
      onLoad: handleLoadFromHistory,
      onDelete: handleDeleteFromHistory,
    },
    stems: {
      names: availableStems,
      enabled: player.stemStates,
      volumes: player.stemVolumes,
      onToggle: player.handleStemToggle,
      onVolumeChange: player.handleStemVolumeChange,
      onDownload: handleDownloadStem,
      onDownloadAll: handleDownloadAllStems,
    },
    transport: {
      progressBarRef: player.progressBarRef,
      isPlaying: player.isPlaying,
      isPaused: player.isPaused,
      progress: player.progress,
      currentTime: player.currentTime,
      duration: player.duration,
      isDragging: player.isDragging,
      tempo: player.tempo,
      pitch: player.pitch,
      masterVolume: player.masterVolume,
      onPlay: player.handlePlay,
      onPause: player.handlePause,
      onStop: player.handleStop,
      onSeekStart: player.handleProgressBarMouseDown,
      onTempoChange: (value: number) => player.handleTempoChange(rangeEvent(value)),
      onPitchChange: (value: number) => player.handlePitchChange(rangeEvent(value)),
      onMasterVolumeChange: (value: number) => player.handleMasterVolumeChange(rangeEvent(value)),
    },
  }
}

export type MusicRoomState = ReturnType<typeof useMusicRoom>
