import { useRef } from 'react'
import { Avatar, IconButton, LevelRing } from '../../../../shared/ui/kit'
import { useRoomConnection, useRoomPerform, type PeerInstrument } from '../../state/roomHooks'
import { instrumentInfo } from '../../roomDetailModel'
import { ChannelStrip } from './ChannelStrip'
import { PerformerMarks } from './PerformerMarks'
import { StripFader, StripToggle } from './StripParts'
import { formatGainDb } from './mixerModel'

/**
 * 내 채널: 내 입력 레벨, 모니터링(내 소리 듣기) 켜기·음량, 마이크 끄기(상대·관람자에게 무음).
 * 내 소리는 가운데로만 들리므로 패닝은 없다.
 */
export function MyStrip({ info }: { info: PeerInstrument }) {
  const { clientId } = useRoomConnection()
  const { isBroadcaster, broadcastViewerCount, inputMuted, toggleInputMuted, isMonitoringEnabled, monitorGain, setMonitor } = useRoomPerform()
  // 내 입력 레벨로 밝아지는 사진 고리 — 레벨 막대가 그릴 때 같이 쓴다
  const ring = useRef<HTMLSpanElement>(null)

  return (
    <ChannelStrip
      label="내 채널"
      tone="raised"
      avatar={
        <PerformerMarks isHost={info.isHost} broadcast={isBroadcaster ? `관람자 ${broadcastViewerCount}명에게 믹스 송출 중` : null}>
          <LevelRing litRef={ring}>
            <Avatar name={info.nickname} src={info.avatarUrl} size="sm" />
          </LevelRing>
        </PerformerMarks>
      }
      name={info.nickname}
      sub={`${instrumentInfo(info.instrument).name}, 나`}
      fader={
        <StripFader
          peerId={clientId}
          meterLabel="내 입력 레벨"
          faderLabel="모니터링 음량"
          volume={monitorGain}
          onVolume={(gain) => setMonitor(true, gain)}
          disabled={!isMonitoringEnabled}
          ringRef={ring}
        />
      }
      value={isMonitoringEnabled ? formatGainDb(monitorGain) : '꺼짐'}
      pan={
        <IconButton
          size="sm"
          icon={inputMuted ? 'micOff' : 'mic'}
          pressed={inputMuted}
          aria-label="마이크 끄기 (상대·관람자에게 무음)"
          onClick={toggleInputMuted}
        />
      }
      action={
        <StripToggle
          pressed={isMonitoringEnabled}
          onClick={() => setMonitor(!isMonitoringEnabled, monitorGain)}
          title={isMonitoringEnabled ? '모니터링 끄기 (내 소리 안 들림)' : '모니터링 켜기 (내 소리 들림)'}
        >
          모니터링
        </StripToggle>
      }
      footer="내 입력"
    />
  )
}
