import { useEffect, useRef, useState } from 'react'
import { MultiTrackPlayer } from './MultiTrackPlayer'
import { progressAt } from './musicRoomLogic'
import { PlayerDisposedError } from './toneAudio'
import { showNotice } from '../../shared/ui/notify'

/**
 * 음악재생 방의 멀티트랙 플레이어(데모): 플레이어 수명, 재생·일시정지·정지, 진행률 바 드래그 탐색,
 * 스템 켜기/끄기·볼륨, 템포·음정. hasStems가 false면 재생 대신 안내한다.
 */
export function useStemPlayer(hasStems: boolean) {
  const [isPlaying, setIsPlaying] = useState(false)
  const [isPaused, setIsPaused] = useState(false)
  const [progress, setProgress] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [tempo, setTempo] = useState(1.0)
  const [pitch, setPitch] = useState(0)

  // 드래그 상태
  const [isDragging, setIsDragging] = useState(false)

  // 스템 활성화 상태
  const [stemStates, setStemStates] = useState<Record<string, boolean>>({})

  // 볼륨 상태
  const [masterVolume, setMasterVolume] = useState(100)
  const [stemVolumes, setStemVolumes] = useState<Record<string, number>>({})

  // MultiTrackPlayer 인스턴스
  const playerRef = useRef<MultiTrackPlayer | null>(null)
  const progressBarRef = useRef<HTMLDivElement>(null)
  const isDraggingRef = useRef(false)  // 드래그 상태 ref (콜백에서 참조용)
  const dragStartRef = useRef({ progress: 0, currentTime: 0 })  // 누르기 전 자리 — 끌기가 취소되면 되돌린다

  // 컴포넌트 마운트 시 플레이어 초기화
  useEffect(() => {
    const player = new MultiTrackPlayer()
    playerRef.current = player
    // 진행률 콜백 등록
    player.onProgress((p, t) => {
      // 드래그 중에는 플레이어의 progress 업데이트 무시
      if (isDraggingRef.current) return
      setProgress(p)
      setCurrentTime(t)
    })

    return () => {
      // 정리
      if (playerRef.current) {
        playerRef.current.dispose()
        playerRef.current = null
      }
    }
  }, [])

  /**
   * 스템을 플레이어에 올리고 길이를 읽는다. 올렸으면 true, 받는 동안 화면·탭을 떠났거나 다른 곡을 골라 그 플레이어가 정리됐으면 false
   * (실패가 아니다 — 알리지 않는다). 누르기 안에서 기다림 없이 부른다: 플레이어가 그 자리에서 오디오 컨텍스트를 깨운다(Safari)
   */
  const loadStems = async (stems: Record<string, string>): Promise<boolean> => {
    const player = playerRef.current
    if (!player) return false
    try {
      await player.loadStems(stems)
    } catch (error) {
      if (error instanceof PlayerDisposedError) return false
      throw error
    }
    if (playerRef.current !== player) return false
    setDuration(player.getState().duration)
    return true
  }

  /** 다른 곡을 불러오기 전: 플레이어를 새로 만들고 재생 상태·스템 상태를 비운다 */
  const resetPlayer = () => {
    if (playerRef.current) {
      playerRef.current.stop()
      playerRef.current.dispose()
      const player = new MultiTrackPlayer()
      playerRef.current = player
      player.onProgress((p, t) => {
        // 드래그 중에는 플레이어의 progress 업데이트 무시
        if (isDraggingRef.current) return
        setProgress(p)
        setCurrentTime(t)
      })
    }
    setStemStates({})
    setProgress(0)
    setCurrentTime(0)
    setDuration(0)
    setIsPlaying(false)
    setIsPaused(false)
  }

  // 재생 컨트롤
  const handlePlay = async () => {
    if (!playerRef.current || !hasStems) {
      showNotice('먼저 MP3 파일을 업로드하고 분리해주세요.', 'warn')
      return
    }

    try {
      await playerRef.current.play()
      setIsPlaying(true)
      setIsPaused(false)
    } catch (error) {
      console.error('[MusicRoom] Play error:', error)
      showNotice('재생하지 못했습니다.', 'bad')
    }
  }

  const handlePause = () => {
    if (playerRef.current) {
      playerRef.current.pause()
      setIsPlaying(false)
      setIsPaused(true)
    }
  }

  const handleStop = () => {
    if (playerRef.current) {
      playerRef.current.stop()
      setIsPlaying(false)
      setIsPaused(false)
      setProgress(0)
      setCurrentTime(0)
    }
  }

  /** 놓은 자리(0~1)로 옮기고 화면도 바로 그 자리를 보인다 */
  const seekTo = (next: number) => {
    const clamped = Math.max(0, Math.min(1, next))
    setProgress(clamped)
    setCurrentTime(clamped * duration)
    playerRef.current?.seekToProgress(clamped)
  }

  // 재생 위치 막대를 누른다(마우스·터치·펜 — 포인터 이벤트 하나로): 끄는 동안의 움직임과 놓기는 아래 효과가 창에서 듣는다
  const handleProgressBarPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!playerRef.current || !progressBarRef.current || duration === 0) return
    // 주 단추만(오른쪽 단추는 메뉴) — 터치·펜의 button도 0이다
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.focus({ preventScroll: true })

    dragStartRef.current = { progress, currentTime }
    isDraggingRef.current = true
    setIsDragging(true)

    const newProgress = progressAt(e.clientX, progressBarRef.current.getBoundingClientRect())
    setProgress(newProgress)
    setCurrentTime(newProgress * duration)
  }

  // 키보드로 옮긴다(슬라이더 관례): ←↓ 5초 뒤로, →↑ 5초 앞으로, PageDown·PageUp 10%, Home 처음, End 끝
  const handleProgressBarKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!playerRef.current || duration === 0 || isDraggingRef.current) return
    const step = 5 / duration
    const next =
      e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? progress - step
      : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? progress + step
      : e.key === 'PageDown' ? progress - 0.1
      : e.key === 'PageUp' ? progress + 0.1
      : e.key === 'Home' ? 0
      : e.key === 'End' ? 1
      : null
    if (next === null) return
    e.preventDefault()
    seekTo(next)
  }

  // 끄는 중 포인터 이동과 놓기(창에서 — 막대 밖으로 끌어도 따라간다). 취소(터치가 스크롤로 넘어감 등)는 놓은 것으로 보지 않는다
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (!isDraggingRef.current || !progressBarRef.current) return

      const newProgress = progressAt(e.clientX, progressBarRef.current.getBoundingClientRect())
      setProgress(newProgress)
      setCurrentTime(newProgress * duration)
    }

    const handlePointerUp = (e: PointerEvent) => {
      if (!isDraggingRef.current || !progressBarRef.current) return

      const newProgress = progressAt(e.clientX, progressBarRef.current.getBoundingClientRect())

      if (playerRef.current) {
        playerRef.current.seekToProgress(newProgress)
      }

      isDraggingRef.current = false
      setIsDragging(false)
    }

    const handlePointerCancel = () => {
      if (!isDraggingRef.current) return
      isDraggingRef.current = false
      setIsDragging(false)
      // 옮기지 않았으니 누르기 전 자리로 되돌린다(재생 중이면 다음 진행 알림이 지금 자리로 맞춘다)
      setProgress(dragStartRef.current.progress)
      setCurrentTime(dragStartRef.current.currentTime)
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerCancel)

    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerCancel)
    }
  }, [duration])

  // 스템 토글
  const handleStemToggle = (stemName: string) => {
    if (playerRef.current) {
      playerRef.current.toggleStem(stemName)
      const newState = playerRef.current.isStemEnabled(stemName)
      setStemStates((prev) => ({
        ...prev,
        [stemName]: newState
      }))
    }
  }

  // 마스터 볼륨 변경
  const handleMasterVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const vol = Number(e.target.value)
    setMasterVolume(vol)
    if (playerRef.current) {
      playerRef.current.setMasterVolume(vol / 100)
    }
  }

  // 스템 개별 볼륨 변경
  const handleStemVolumeChange = (stemName: string, value: number) => {
    setStemVolumes((prev) => ({ ...prev, [stemName]: value }))
    if (playerRef.current) {
      playerRef.current.setStemVolume(stemName, value / 100)
    }
  }

  // 템포 변경
  const handleTempoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newTempo = Number(e.target.value)
    setTempo(newTempo)

    if (playerRef.current) {
      playerRef.current.setTempo(newTempo)
    }
  }

  // 음정 변경
  const handlePitchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newPitch = Number(e.target.value)
    setPitch(newPitch)

    if (playerRef.current) {
      playerRef.current.setPitch(newPitch)
    }
  }

  return {
    progressBarRef,
    isPlaying,
    isPaused,
    progress,
    currentTime,
    duration,
    tempo,
    pitch,
    isDragging,
    stemStates,
    setStemStates,
    masterVolume,
    stemVolumes,
    loadStems,
    resetPlayer,
    handlePlay,
    handlePause,
    handleStop,
    handleProgressBarPointerDown,
    handleProgressBarKeyDown,
    handleStemToggle,
    handleMasterVolumeChange,
    handleStemVolumeChange,
    handleTempoChange,
    handlePitchChange,
  }
}
