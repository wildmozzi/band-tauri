/**
 * 음원 함께 재생(P2-38) 화면이 쓰는 상태와 명령 — 화면(C2)은 이 훅만 본다.
 * 값은 모두 서버가 돌려준 상태와 엔진 통계에서 나온다. 누른 조작은 서버 답이 올 때까지 `pending`으로만 보인다.
 */
import { useEffect, useState } from 'react'
import { backingStatusOf } from '../../../native/backingLogic'
import { backingReasonText } from '../../../native/backingMessages'
import { pickBacking } from '../state/engineStatsPicks'
import { useRoomBacking, useRoomEngineStats } from '../state/roomHooks'

/** 곡이 걸린 뒤 이 시간이 지나도 준비를 알리지 않은 연주자는 음원을 모르는 옛 앱으로 본다 */
const SILENT_AFTER_MS = 5000

export function useBackingControls() {
  const { view, performerIds, commands } = useRoomBacking()
  const stats = useRoomEngineStats(pickBacking)
  const server = view?.server ?? null
  const trackId = server?.track?.trackId ?? null

  // 곡이나 연주자가 바뀌면 다시 센다
  const waitKey = trackId && `${trackId}/${performerIds}`
  const [waitedKey, setWaitedKey] = useState<string | null>(null)
  useEffect(() => {
    if (!waitKey) return
    const timer = setTimeout(() => setWaitedKey(waitKey), SILENT_AFTER_MS)
    return () => clearTimeout(timer)
  }, [waitKey])
  const silent = server && waitKey !== null && waitedKey === waitKey ? performerIds.split(',').filter((id) => id && !(id in server.ready)) : []

  return {
    status: backingStatusOf(view, stats),
    view,
    /** 재생 위치(`playPosFrames`)·곡 길이·동기. 내 엔진에 지금 곡이 실려 있을 때만 */
    playback: stats && stats.trackId === trackId ? stats : null,
    /** 서버가 스스로 멈추거나 내린 이유(사람이 한 조작이면 null) */
    notice: server ? backingReasonText(server.by) : null,
    /** 준비를 알리지 않은 연주자 id("앱 업데이트 필요") */
    silentPerformers: silent,
    /** 명령(웹이면 null) */
    commands: commands(),
  }
}
