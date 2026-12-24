import { useCallback, useEffect, useRef, useState } from 'react'
import { MusicPlayer, type InstrumentType } from './MusicPlayer'
import { getMusicFileUrl, type UploadResponse } from './musicApi'
import { convertMusicXmlToMidi, midiToUrl } from './MusicXmlToMidi'
import { showNotice } from '../../shared/ui/notify'
import { PlayerDisposedError } from './toneAudio'

/**
 * 가상음악(데모)의 동작: 올린 MusicXML·PDF는 악보로 보이고 MIDI로 바꿔 재생하고, MIDI는 바로 재생한다.
 * 재생·일시정지·정지, 악기 고르기(여럿), 템포. 모양은 components/VirtualView가 그린다.
 */
export function useVirtualPlayer() {
  // 상태 관리
  const [musicXmlUrl, setMusicXmlUrl] = useState<string>()
  const [midiUrl, setMidiUrl] = useState<string>()
  const [instruments, setInstruments] = useState<InstrumentType[]>(['piano'])
  const [isPlaying, setIsPlaying] = useState(false)
  const [isPaused, setIsPaused] = useState(false)
  const [tempo, setTempo] = useState(120)
  const [progress, setProgress] = useState(0)
  const [currentMeasure, setCurrentMeasure] = useState(0)
  const [currentFileName, setCurrentFileName] = useState<string>()

  // MusicPlayer 인스턴스 참조
  const playerRef = useRef<MusicPlayer | null>(null)

  // 컴포넌트 마운트 시 MusicPlayer 초기화
  useEffect(() => {
    playerRef.current = new MusicPlayer()

    // 진행률 콜백 등록 (진행률 + 마디 번호)
    playerRef.current.onProgress((p, m) => {
      setProgress(p)
      setCurrentMeasure(m)
    })

    return () => {
      // 컴포넌트 언마운트 시 정리
      if (playerRef.current) {
        playerRef.current.dispose()
        playerRef.current = null
      }
    }
  }, [])

  // 파일 업로드 성공 핸들러
  const handleUploadSuccess = async (result: UploadResponse) => {
    if (!result.fileName) return

    setCurrentFileName(result.originalName)

    // 파일 타입에 따라 처리
    if (result.fileType === 'xml' || result.fileType === 'pdf') {
      // MusicXML 또는 PDF → MusicXML: 악보 표시 + MIDI 변환
      const xmlUrl = getMusicFileUrl(result.fileName)
      setMusicXmlUrl(xmlUrl)

      // PDF 변환 경고는 기록만 남긴다
      if (result.fileType === 'pdf' && result.warnings) {
        console.warn('[KaraokeVirtual] PDF 변환 경고:', result.warnings)
      }

      // MusicXML → MIDI 변환
      try {
        const midi = await convertMusicXmlToMidi(xmlUrl)
        const convertedMidiUrl = midiToUrl(midi)
        setMidiUrl(convertedMidiUrl)

        // MIDI 로드
        if (playerRef.current) {
          await playerRef.current.loadMidiFromObject(midi)
        }
      } catch (error) {
        // 받는 동안 탭·화면을 떠났다 — 실패가 아니다
        if (error instanceof PlayerDisposedError) return
        console.error('[KaraokeVirtual] Failed to convert MusicXML:', error)
        showNotice('MusicXML을 변환하지 못했습니다: ' + (error instanceof Error ? error.message : '알 수 없는 오류'), 'bad')
      }
    } else if (result.fileType === 'midi') {
      // MIDI: 재생 준비
      const midiFileUrl = getMusicFileUrl(result.fileName)
      setMidiUrl(midiFileUrl)
      setMusicXmlUrl(undefined)

      // MIDI 파일 로드
      if (playerRef.current) {
        try {
          await playerRef.current.loadMidi(midiFileUrl)
        } catch (error) {
          if (error instanceof PlayerDisposedError) return
          console.error('[KaraokeVirtual] Failed to load MIDI:', error)
          showNotice('MIDI 파일을 불러오지 못했습니다: ' + (error instanceof Error ? error.message : '알 수 없는 오류'), 'bad')
        }
      }
    }
  }

  const handleUploadError = (error: string) => showNotice(`파일을 올리지 못했습니다: ${error}`, 'bad')

  // 재생 컨트롤
  const handlePlay = async () => {
    if (!playerRef.current || !midiUrl) {
      showNotice('먼저 MIDI 파일을 업로드해주세요.', 'warn')
      return
    }

    try {
      // 아직 플레이어에 올라오지 않았으면(소리 엔진·파일을 받는 중) 재생 중으로 바꾸지 않는다 — 소리 없이 "재생 중"이 되면 안 된다
      if ((await playerRef.current.play()) === false) {
        showNotice('아직 재생을 준비하고 있습니다. 잠시 뒤 다시 눌러 주세요.', 'info')
        return
      }
      setIsPlaying(true)
      setIsPaused(false)
    } catch (error) {
      console.error('[KaraokeVirtual] Play error:', error)
      showNotice('재생하지 못했습니다: ' + (error instanceof Error ? error.message : '알 수 없는 오류'), 'bad')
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
    }
  }

  // 악기 변경 (여러 개 선택 가능)
  const toggleInstrument = (inst: InstrumentType) => {
    setInstruments(prev => {
      const has = prev.includes(inst)
      const next = has ? prev.filter(i => i !== inst) : [...prev, inst]
      const finalList = (next.length === 0 ? ['piano'] : next) as InstrumentType[]

      if (playerRef.current) {
        playerRef.current.setInstruments(finalList)
      }

      return finalList
    })
  }

  // 템포 변경
  const handleTempoChange = (newTempo: number) => {
    setTempo(newTempo)

    if (playerRef.current) {
      playerRef.current.setTempo(newTempo)
    }
  }

  // 악보가 다시 그려지지 않게 같은 함수를 넘긴다(ScoreDisplay는 onError가 바뀌면 불러오던 악보를 버린다)
  const handleScoreError = useCallback((error: Error) => {
    console.error('[KaraokeVirtual] Score display error:', error)
    showNotice('악보를 표시하지 못했습니다: ' + error.message, 'bad')
  }, [])

  return {
    musicXmlUrl,
    midiUrl,
    currentFileName,
    instruments,
    isPlaying,
    isPaused,
    tempo,
    progress,
    currentMeasure,
    onUploadSuccess: handleUploadSuccess,
    onUploadError: handleUploadError,
    onPlay: handlePlay,
    onPause: handlePause,
    onStop: handleStop,
    onToggleInstrument: toggleInstrument,
    onTempoChange: handleTempoChange,
    onScoreError: handleScoreError,
  }
}

export type VirtualPlayerState = ReturnType<typeof useVirtualPlayer>
