import { useRoomMixer } from '../../state/roomHooks'
import { ChannelStrip } from './ChannelStrip'
import { StripFader, StripToggle } from './StripParts'
import { formatGainDb } from './mixerModel'

/**
 * 맨 오른쪽 "전체" 채널: 내 귀로 나가는 전체 소리의 음량·음소거.
 * 패닝은 없다 — 연주 중 엔진에는 연주자별 패닝만 있고, 관람 중에는 합주 방송 채널의 패닝이 같은 일을 한다.
 */
export function MasterStrip() {
  const { masterVolume, setMasterVolume, masterMuted, toggleMasterMute } = useRoomMixer()

  return (
    <ChannelStrip
      label="전체 채널"
      tone="raised"
      name="전체"
      sub="내 귀"
      fader={<StripFader peerId={null} meterLabel="전체 출력 레벨" faderLabel="전체 음량" volume={masterVolume} onVolume={setMasterVolume} />}
      value={masterMuted ? '음소거' : formatGainDb(masterVolume)}
      action={
        <StripToggle pressed={masterMuted} onClick={toggleMasterMute}>
          음소거
        </StripToggle>
      }
    />
  )
}
