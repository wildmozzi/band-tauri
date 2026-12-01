import { useRequireAuth } from '../auth'
import { CreateRoomView } from './components/CreateRoomView'
import { useCreateRoomForm } from './useCreateRoomForm'

/** 방 만들기 화면: 로그인 가드와 입력 상태·제출을 잇는다(모양은 components/CreateRoomView) */
export function CreateRoom() {
  const { gate } = useRequireAuth()
  const form = useCreateRoomForm()

  // 로그인 안 되어 있으면 로그인 페이지로 (세션 복원 중엔 기다림 — P3-12 ⑥, P3-10f 공통 가드)
  if (gate) return gate

  return <CreateRoomView form={form} />
}
