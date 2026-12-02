import { VirtualView } from './components/VirtualView'
import { ScoreDisplay } from './ScoreDisplay'
import { useScoreUpload } from './useScoreUpload'
import { useVirtualPlayer } from './useVirtualPlayer'

/** 가상음악 탭 - MusicXML/MIDI 파일 재생 (동작은 useVirtualPlayer·useScoreUpload, 모양은 VirtualView, 악보는 ScoreDisplay) */
export function KaraokeVirtual() {
  const virtual = useVirtualPlayer()
  const upload = useScoreUpload({ onUploadSuccess: virtual.onUploadSuccess, onUploadError: virtual.onUploadError })

  return (
    <VirtualView
      virtual={virtual}
      upload={upload}
      score={<ScoreDisplay musicXmlUrl={virtual.musicXmlUrl} currentProgress={virtual.progress} currentMeasure={virtual.currentMeasure} onError={virtual.onScoreError} />}
    />
  )
}
