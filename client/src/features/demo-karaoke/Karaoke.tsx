import { useState } from 'react'
import { KaraokeView, type KaraokeTab } from './components/KaraokeView'
import { KaraokeVirtual } from './KaraokeVirtual'
import { MusicRoom } from './MusicRoom'
import { AUDIO_UNSUPPORTED_MESSAGE, hasWebAudio } from './toneAudio'

/**
 * 노래방(데모): 음악재생 방(음원 분리·스템 재생) | 가상음악(악보·MIDI 재생). 탭을 옮기면 앞 탭의 플레이어는 정리된다.
 * 소리 엔진(Tone.js)은 스템·MIDI를 올릴 때 받는다 — Web Audio가 없는 브라우저에서도 화면은 뜨고, 소리를 낼 수 없다고 먼저 알린다.
 */
export function Karaoke() {
  const [tab, setTab] = useState<KaraokeTab>('music-room')
  const [audioSupported] = useState(hasWebAudio)

  return (
    <KaraokeView tab={tab} onTabChange={setTab} warning={audioSupported ? undefined : AUDIO_UNSUPPORTED_MESSAGE}>
      {tab === 'music-room' ? <MusicRoom /> : <KaraokeVirtual />}
    </KaraokeView>
  )
}
