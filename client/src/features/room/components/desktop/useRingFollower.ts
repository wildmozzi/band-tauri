import { useLayoutEffect, useRef, type RefObject } from 'react'
import { paintLevelRing } from '../../../../shared/ui/kit'
import type { LevelFollower } from '../LevelMeter'

/**
 * 채널 스트립의 사진 고리(kit LevelRing의 켜지는 겹)를 레벨 막대에 잇는 것: LevelMeter의 followerRef에 넘기면 막대를 그리는
 * 그 자리에서 고리도 같이 밝힌다(구독을 따로 두지 않는다). LevelMeter 자체는 고리를 모른다 — 웹 관람의 첫 화면 JS에 고리 그리기가 실리지 않게.
 */
export function useRingFollower(ringRef: RefObject<HTMLElement | null> | undefined): RefObject<LevelFollower | null> {
  const followerRef = useRef<LevelFollower | null>(null)
  // useLayoutEffect: 막대의 첫 그리기(useRoomLevel의 useEffect — 자식이라 부모의 useEffect보다 먼저 돈다)보다 앞서 이어 둔다.
  // useEffect였을 때는 첫 값이 고리 없이 그려져, 레벨이 다시 바뀔 때까지(또는 그리기가 미뤄진 회차에만) 고리가 꺼져 있었다
  useLayoutEffect(() => {
    followerRef.current = ringRef ? { set: (level) => paintLevelRing(ringRef.current, level) } : null
    return () => {
      followerRef.current = null
    }
  }, [ringRef])
  return followerRef
}
