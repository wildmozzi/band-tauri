import { useCallback, useRef } from 'react'
import { Meter, type MeterHandle } from '../../../shared/ui/kit/core'
import { useRoomLevel } from '../state/roomHooks'

/** 레벨 막대(데스크톱 앱 채널 스트립은 세로, 웹 방송 카드는 가로). 레벨은 스토어에서 바로 받아 그린다(리렌더 없음). peerId가 null이면 전체 출력 */
export function LevelMeter({ peerId, label, orientation = 'vertical' }: { peerId: string | null; label: string; orientation?: 'horizontal' | 'vertical' }) {
  const meter = useRef<MeterHandle>(null)
  const paint = useCallback((level: number) => meter.current?.set(level), [])
  useRoomLevel(peerId, paint)
  return <Meter ref={meter} orientation={orientation} label={label} />
}
