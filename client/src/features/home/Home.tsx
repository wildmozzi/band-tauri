import { useAuth } from '../auth'
import { PlanStatus } from '../payment'
import { HomeView } from './HomeView'

/** 홈 화면: 로그인한 사용자에게는 내 요금제 상태를 덧붙인다(모양은 HomeView) */
export function Home() {
  const { user } = useAuth()
  return <HomeView plan={user ? <PlanStatus /> : null} />
}
