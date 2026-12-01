import { isInRoom } from './updaterGate'

export const RELOAD_IN_ROOM_MESSAGE = '새로고침하면 합주실 연결이 끊기고 연주 중이면 연주가 멈춥니다. 새로고침할까요?'

/** 사용자가 누른 새로고침. 합주실에 들어가 있으면 먼저 묻는다(연주가 끊긴다) — 스스로 부르지 않는다 */
export function reloadApp(): void {
  if (isInRoom() && !window.confirm(RELOAD_IN_ROOM_MESSAGE)) return
  window.location.reload()
}
