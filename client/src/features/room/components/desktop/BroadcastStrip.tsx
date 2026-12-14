import { Icon, StatusDot } from '../../../../shared/ui/kit'
import { useRoomMixer, type PeerNetworkStats } from '../../state/roomHooks'
import { DEFAULT_MIX } from '../../roomDetailModel'
import { ChannelStrip } from './ChannelStrip'
import { StripFader, StripPan, StripToggle } from './StripParts'
import { formatGainDb, networkQuality } from './mixerModel'
import styles from './BroadcastStrip.module.css'

/** 관람 중: 방송 담당 연주자가 보내는 합주 믹스 채널(음량·패닝·음소거, 수신 지연·회선 품질) */
export function BroadcastStrip({
  senderId,
  broadcasterName,
  network,
}: {
  /** 믹스를 보내는 연주자(수신 스트림의 주인) */
  senderId: string
  broadcasterName: string | null
  network: PeerNetworkStats | undefined
}) {
  const { mixSettingsMap, setMixVolume, setMixPan, setMixMuted } = useRoomMixer()
  const mix = mixSettingsMap[senderId] ?? DEFAULT_MIX
  const quality = networkQuality(network?.quality ?? 'unknown')

  return (
    <ChannelStrip
      label="합주 방송 채널"
      avatar={<Icon name="broadcast" size={20} className={styles.icon} />}
      name="방송"
      sub={broadcasterName ?? '합주 믹스'}
      fader={
        <StripFader
          peerId={senderId}
          meterLabel="방송 레벨"
          faderLabel="방송 음량"
          volume={mix.volume}
          onVolume={(v) => setMixVolume(senderId, v)}
          disabled={mix.muted}
        />
      }
      value={formatGainDb(mix.volume)}
      pan={<StripPan name="방송" pan={mix.pan} onPan={(p) => setMixPan(senderId, p)} disabled={mix.muted} />}
      action={
        <StripToggle pressed={mix.muted} onClick={() => setMixMuted(senderId, !mix.muted)}>
          음소거
        </StripToggle>
      }
      footer={
        <span className={styles.link} title={network?.jitter != null ? `지터 ${network.jitter}ms` : undefined}>
          {quality.status && <StatusDot status={quality.status} label={`회선 ${quality.label}`} />}
          {network?.audioLatency != null ? `${network.audioLatency} ms` : '측정 중'}
        </span>
      }
    />
  )
}
