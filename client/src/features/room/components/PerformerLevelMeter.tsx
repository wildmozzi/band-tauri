import { useCallback, useEffect, useRef } from 'react'
import { Meter, type MeterHandle } from '../../../shared/ui/kit/core'
import { useRoomPerformerLevel } from '../state/roomHooks'
import { fallToward, levelToBar } from './performerLevelModel'

/**
 * 연주자별 레벨 막대(P2-32): 관람 연결로 받은 그 연주자의 레벨 — 관객에게 들리는 크기(관객 PA 뒤). 리렌더 없이 그린다.
 * 연주자 카드는 가로·dB 눈금·장식(읽어 주지 않는다 — 초당 10번 바뀐다), 관객 PA 탭 채널은 세로·선형 눈금(연주 중인 권한자의 채널 막대와 같다).
 * 레벨이 없을 때(`useHasPerformerLevels()`가 false) 그릴지는 쓰는 쪽이 정한다.
 */
export function PerformerLevelMeter({
  peerId,
  orientation = 'horizontal',
  scale = orientation === 'horizontal' ? 'db' : 'linear',
  label,
  className,
}: {
  peerId: string
  orientation?: 'horizontal' | 'vertical'
  scale?: 'db' | 'linear'
  /** 주면 role=meter로 읽힌다(관객 PA 채널). 없으면 장식 */
  label?: string
  className?: string
}) {
  const meter = useRef<MeterHandle>(null)
  const state = useRef({ shown: 0, target: 0, at: 0, frame: 0 })

  const paint = useCallback(
    (level: number) => {
      const s = state.current
      s.target = levelToBar(level, scale)
      if (s.frame) return // 내려가는 중: 다음 프레임이 새 목표를 본다
      const step = (now: number) => {
        s.shown = fallToward(s.shown, s.target, Math.max(0, now - s.at)) // rAF 시각이 직전 performance.now()보다 이를 수 있다
        s.at = now
        meter.current?.set(s.shown)
        s.frame = s.shown > s.target ? requestAnimationFrame(step) : 0
      }
      s.at = performance.now()
      step(s.at)
    },
    [scale],
  )
  useRoomPerformerLevel(peerId, paint)
  useEffect(() => () => cancelAnimationFrame(state.current.frame), [])

  return <Meter ref={meter} orientation={orientation} label={label} className={className} />
}
