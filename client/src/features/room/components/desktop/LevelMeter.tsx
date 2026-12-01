import { useCallback, useRef } from 'react'
import { Meter, type MeterHandle } from '../../../../shared/ui/kit'
import { useRoomLevel } from '../../state/roomHooks'

/** 채널 스트립의 세로 레벨 막대. 레벨은 스토어에서 바로 받아 그린다(리렌더 없음). peerId가 null이면 전체 출력 */
export function LevelMeter({ peerId, label }: { peerId: string | null; label: string }) {
  const meter = useRef<MeterHandle>(null)
  const paint = useCallback((level: number) => meter.current?.set(level), [])
  useRoomLevel(peerId, paint)
  return <Meter ref={meter} orientation="vertical" label={label} />
}
