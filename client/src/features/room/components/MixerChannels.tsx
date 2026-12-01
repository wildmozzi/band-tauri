import type { MixSettings, PeerNetworkStats } from '../state/roomHooks'
import { QUALITY_ICONS, formatPan, levelClass } from '../roomDetailModel'
import './MixerChannels.css'

function ChannelLevel({ level }: { level: number }) {
  return (
    <div className="channel-level">
      <div className="level-meter">
        <div className="level-bar">
          <div
            className={`level-fill ${levelClass(level)}`}
            style={{ width: `${level}%` }}
          />
        </div>
      </div>
    </div>
  )
}

function MuteButton({ muted, onToggle }: { muted: boolean; onToggle: () => void }) {
  return (
    <button
      className={`mute-btn ${muted ? 'active' : ''}`}
      onClick={onToggle}
      title={muted ? '음소거 해제' : '음소거'}
    >
      {muted ? '🔇' : '🔊'}
    </button>
  )
}

/** 채널 볼륨·패닝 슬라이더 (음소거면 비활성) */
function ChannelControls({
  mix,
  onVolume,
  onPan,
}: {
  mix: MixSettings
  onVolume: (volume: number) => void
  onPan: (pan: number) => void
}) {
  return (
    <div className="channel-controls">
      <div className="control-row">
        <label>볼륨</label>
        <input
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={mix.volume}
          onChange={(e) => onVolume(parseFloat(e.target.value))}
          disabled={mix.muted}
        />
        <span>{Math.round(mix.volume * 100)}%</span>
      </div>
      <div className="control-row">
        <label>패닝</label>
        <input
          type="range"
          min="-1"
          max="1"
          step="0.01"
          value={mix.pan}
          onChange={(e) => onPan(parseFloat(e.target.value))}
          disabled={mix.muted}
        />
        <span>{formatPan(mix.pan)}</span>
      </div>
    </div>
  )
}

/** 웹 합주실: 방송 담당 연주자의 합주 믹스 채널 */
export function BroadcastMixerChannel({
  broadcasterName,
  mix,
  netStats,
  level,
  onMute,
  onVolume,
  onPan,
}: {
  broadcasterName: string | null
  mix: MixSettings
  netStats: PeerNetworkStats | undefined
  level: number
  onMute: (muted: boolean) => void
  onVolume: (volume: number) => void
  onPan: (pan: number) => void
}) {
  const qualityInfo = QUALITY_ICONS[netStats?.quality || 'unknown']
  return (
    <div className={`mixer-channel ${mix.muted ? 'muted' : ''}`}>
      <div className="channel-header">
        <span className="channel-icon">📡</span>
        <span className="channel-name">합주 믹스 {broadcasterName && `(${broadcasterName})`}</span>
        <MuteButton muted={mix.muted} onToggle={() => onMute(!mix.muted)} />
      </div>
      <div className="channel-latency">
        <span className="quality-dot" style={{ background: qualityInfo.color }}></span>
        <span className="latency-text">
          {netStats?.audioLatency != null ? `${netStats.audioLatency}ms` : '측정 중'}
          {netStats?.jitter != null && <small> (지터: {netStats.jitter}ms)</small>}
        </span>
      </div>
      <ChannelLevel level={level} />
      <ChannelControls mix={mix} onVolume={onVolume} onPan={onPan} />
    </div>
  )
}
