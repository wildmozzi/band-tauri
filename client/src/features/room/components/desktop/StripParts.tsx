import type { ReactNode } from 'react'
import { Slider, UiButton } from '../../../../shared/ui/kit'
import { LevelMeter } from '../LevelMeter'
import { formatGainDb, formatPanSide } from './mixerModel'
import styles from './StripParts.module.css'

/** 채널 스트립의 레벨 막대 + 세로 페이더. peerId는 레벨을 읽을 연주자(null이면 전체 출력) */
export function StripFader({
  peerId,
  meterLabel,
  faderLabel,
  volume,
  onVolume,
  disabled,
}: {
  peerId: string | null
  /** 레벨 막대의 이름("서연 레벨") */
  meterLabel: string
  /** 페이더의 이름("서연 음량") */
  faderLabel: string
  volume: number
  onVolume: (volume: number) => void
  disabled?: boolean
}) {
  return (
    <>
      <LevelMeter peerId={peerId} label={meterLabel} />
      <Slider label={faderLabel} orientation="vertical" value={volume} onChange={onVolume} valueText={formatGainDb(volume)} disabled={disabled} />
    </>
  )
}

/** 채널 스트립의 패닝: 지금 값 글자와 작은 가로 슬라이더 */
export function StripPan({ name, pan, onPan, disabled }: { name: string; pan: number; onPan: (pan: number) => void; disabled?: boolean }) {
  const text = formatPanSide(pan)
  return (
    <>
      <span>{text}</span>
      <Slider label={`${name} 패닝`} cap="bar" tone="neutral" min={-1} max={1} value={pan} onChange={onPan} valueText={text} disabled={disabled} />
    </>
  )
}

/** 채널 스트립의 켜고 끄는 버튼(음소거·모니터링). 좁은 스트립에서도 넘치지 않게 폭을 스트립에 맞춘다 */
export function StripToggle({
  pressed,
  onClick,
  title,
  disabled,
  children,
}: {
  pressed: boolean
  onClick: () => void
  title?: string
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <UiButton size="xs" className={styles.toggle} pressed={pressed} onClick={onClick} title={title} disabled={disabled}>
      {children}
    </UiButton>
  )
}
