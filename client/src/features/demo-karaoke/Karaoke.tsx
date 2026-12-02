import { useState } from 'react'
import { KaraokeView, type KaraokeTab } from './components/KaraokeView'
import { KaraokeVirtual } from './KaraokeVirtual'
import { MusicRoom } from './MusicRoom'

/** 노래방(데모): 음악재생 방(음원 분리·스템 재생) | 가상음악(악보·MIDI 재생). 탭을 옮기면 앞 탭의 플레이어는 정리된다 */
export function Karaoke() {
  const [tab, setTab] = useState<KaraokeTab>('music-room')

  return (
    <KaraokeView tab={tab} onTabChange={setTab}>
      {tab === 'music-room' ? <MusicRoom /> : <KaraokeVirtual />}
    </KaraokeView>
  )
}
