import { askConfirm } from '../shared/ui/notify'
import { isInRoom } from './updaterGate'

export const RELOAD_IN_ROOM_TITLE = '새로고침할까요?'
export const RELOAD_IN_ROOM_MESSAGE = '새로고침하면 합주실 연결이 끊기고 연주 중이면 연주가 멈춥니다.'

/** 사용자가 누른 새로고침. 합주실에 들어가 있으면 먼저 묻는다(연주가 끊긴다) — 스스로 부르지 않는다 */
export async function reloadApp(): Promise<void> {
  if (isInRoom() && !(await askConfirm({ title: RELOAD_IN_ROOM_TITLE, message: RELOAD_IN_ROOM_MESSAGE, confirmLabel: '새로고침', danger: true }))) return
  window.location.reload()
}
