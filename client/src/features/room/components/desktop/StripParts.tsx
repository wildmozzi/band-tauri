import type { ReactNode, RefObject } from 'react'
import { KeyLed, Knob, Slider, UiButton } from '../../../../shared/ui/kit'
import { LevelMeter } from '../LevelMeter'
import { formatGainDb, formatPanSide } from './mixerModel'
import styles from './StripParts.module.css'
import { useRingFollower } from './useRingFollower'

/** 채널 스트립의 레벨 막대 + 세로 페이더. peerId는 레벨을 읽을 연주자(null이면 전체 출력) */
export function StripFader({
  peerId,
  meterLabel,
  faderLabel,
  volume,
  onVolume,
  disabled,
  ringRef,
}: {
  peerId: string | null
  /** 레벨 막대의 이름("서연 레벨") */
  meterLabel: string
  /** 페이더의 이름("서연 음량") */
  faderLabel: string
  volume: number
  onVolume: (volume: number) => void
  disabled?: boolean
  /** 같은 레벨로 밝아지는 사진 고리(kit LevelRing의 litRef) */
  ringRef?: RefObject<HTMLElement | null>
}) {
  const followerRef = useRingFollower(ringRef)
  return (
    <>
      <LevelMeter peerId={peerId} label={meterLabel} followerRef={followerRef} />
      <Slider label={faderLabel} orientation="vertical" value={volume} onChange={onVolume} valueText={formatGainDb(volume)} disabled={disabled} />
    </>
  )
}

/** 채널 스트립의 패닝: 돌리는 손잡이와 지금 값 글자. 두 번 누르면 가운데로 돌아간다 */
export function StripPan({ name, pan, onPan, disabled }: { name: string; pan: number; onPan: (pan: number) => void; disabled?: boolean }) {
  const text = formatPanSide(pan)
  return (
    <>
      <Knob label={`${name} 패닝`} min={-1} max={1} value={pan} onChange={onPan} valueText={text} disabled={disabled} className={styles.knob} />
      <span className={styles.panText}>{text}</span>
    </>
  )
}

/** 채널 스트립의 켜고 끄는 단추(음소거·모니터링): 켜면 가라앉고 표시등이 켜진다. 좁은 스트립에서도 넘치지 않게 폭을 스트립에 맞춘다 */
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
    <UiButton size="xs" className={styles.toggle} icon={<KeyLed />} pressed={pressed} onClick={onClick} title={title} disabled={disabled}>
      {children}
    </UiButton>
  )
}
