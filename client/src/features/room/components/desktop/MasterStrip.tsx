import { useRoomMixer } from '../../state/roomHooks'
import { ChannelStrip } from './ChannelStrip'
import { StripFader, StripPan, StripToggle } from './StripParts'
import { formatGainDb } from './mixerModel'

/**
 * 맨 오른쪽 "전체" 채널: 내 귀로 나가는 전체 소리의 음량·음소거.
 * 전체 패닝은 방송을 듣는 관람 중에만 있다(연주 중 엔진에는 연주자별 패닝만 있다).
 */
export function MasterStrip({ withPan }: { withPan: boolean }) {
  const { masterVolume, setMasterVolume, masterMuted, toggleMasterMute, masterPan, setMasterPan } = useRoomMixer()

  return (
    <ChannelStrip
      label="전체 채널"
      tone="raised"
      name="전체"
      sub="내 귀"
      fader={<StripFader peerId={null} meterLabel="전체 출력 레벨" faderLabel="전체 음량" volume={masterVolume} onVolume={setMasterVolume} />}
      value={masterMuted ? '음소거' : formatGainDb(masterVolume)}
      pan={withPan && <StripPan name="전체" pan={masterPan} onPan={setMasterPan} />}
      action={
        <StripToggle pressed={masterMuted} onClick={toggleMasterMute}>
          음소거
        </StripToggle>
      }
    />
  )
}
