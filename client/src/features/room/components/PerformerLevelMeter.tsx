import { useCallback, useRef, type RefObject } from 'react'
import { Meter, paintLevelRing, type MeterHandle } from '../../../shared/ui/kit/core'
import { useRoomPerformerLevel } from '../state/roomHooks'
import { levelToBar } from './performerLevelModel'

/**
 * 연주자별 레벨 막대(P2-32): 관람 연결로 받은 그 연주자의 레벨 — 관객에게 들리는 크기(관객 PA 뒤). 리렌더 없이 그린다.
 * 연주자 카드는 가로·dB 눈금·장식(읽어 주지 않는다 — 초당 10번 바뀐다), 관객 PA 탭 채널은 세로·선형 눈금(연주 중인 권한자의 채널 막대와 같다).
 * 레벨이 없을 때(`useHasPerformerLevels()`가 false) 그릴지는 쓰는 쪽이 정한다.
 * "오를 때는 바로, 내릴 때는 천천히"는 kit Meter가 한다(값이 올 때만 쓴다 — 여기서 프레임마다 내리지 않는다).
 */
export function PerformerLevelMeter({
  peerId,
  orientation = 'horizontal',
  scale = orientation === 'horizontal' ? 'db' : 'linear',
  label,
  className,
  ringRef,
}: {
  peerId: string
  orientation?: 'horizontal' | 'vertical'
  scale?: 'db' | 'linear'
  /** 주면 role=meter로 읽힌다(관객 PA 채널). 없으면 장식 */
  label?: string
  className?: string
  /** 같은 레벨로 밝아지는 사진 고리(kit LevelRing의 litRef) — 막대와 같은 자리에서 쓴다 */
  ringRef?: RefObject<HTMLElement | null>
}) {
  const meter = useRef<MeterHandle>(null)
  const paint = useCallback(
    (level: number) => {
      meter.current?.set(levelToBar(level, scale))
      // 고리는 막대 눈금(dB)이 아니라 레벨 그대로 밝힌다 — 앱 채널 스트립의 고리와 같은 밝기 곡선(paintLevelRing)
      if (ringRef) paintLevelRing(ringRef.current, level)
    },
    [scale, ringRef],
  )
  useRoomPerformerLevel(peerId, paint)

  return <Meter ref={meter} orientation={orientation} label={label} className={className} />
}
