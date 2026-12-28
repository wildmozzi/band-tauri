import { useCallback, useRef, type RefObject } from 'react'
import { Meter, type MeterHandle } from '../../../shared/ui/kit/core'
import { useRoomLevel } from '../state/roomHooks'

/** 레벨을 같이 받아 그리는 것(웹 방송 카드의 VU 바늘, 앱 채널 스트립의 사진 고리) — 레벨 막대와 같은 자리에서 불린다 */
export interface LevelFollower {
  set: (level: number) => void
}

/**
 * 레벨 막대(데스크톱 앱 채널 스트립은 세로, 웹 방송 카드는 가로). 레벨은 스토어에서 바로 받아 그린다(리렌더 없음). peerId가 null이면 전체 출력.
 * 같은 레벨을 따라 그리는 것(followerRef — VU 바늘, 사진 고리는 desktop/useRingFollower)도 여기서 같이 부른다 — 구독은 이 하나뿐이다.
 */
export function LevelMeter({
  peerId,
  label,
  orientation = 'vertical',
  followerRef,
}: {
  peerId: string | null
  label: string
  orientation?: 'horizontal' | 'vertical'
  followerRef?: RefObject<LevelFollower | null>
}) {
  const meter = useRef<MeterHandle>(null)
  const paint = useCallback(
    (level: number) => {
      meter.current?.set(level)
      followerRef?.current?.set(level)
    },
    [followerRef],
  )
  useRoomLevel(peerId, paint)
  return <Meter ref={meter} orientation={orientation} label={label} />
}
