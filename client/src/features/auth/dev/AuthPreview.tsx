// 로그인 화면 미리보기(/dev/shell — 개발 서버와 e2e 빌드에만 있다). 서버 없이 가짜 로그인으로 그린다
import { AuthChecking } from '../AuthChecking'
import { AuthView } from '../components/AuthView'
import type { AuthAlert } from '../useAuth'
import { useAuthForm } from '../useAuthForm'

/** error·success·info는 그 알림이 켜진 모습, unconfigured는 환경변수가 없는 모습, checking은 로그인 확인 중 표시 */
export type PreviewAuth = 'ready' | 'loading' | 'error' | 'success' | 'info' | 'unconfigured' | 'checking'

const ALERTS: Partial<Record<PreviewAuth, AuthAlert>> = {
  error: { type: 'error', message: 'Invalid login credentials' },
  success: { type: 'success', message: '회원가입이 완료되었습니다! 로그인해주세요.' },
  info: { type: 'info', message: '로그아웃되었습니다.' },
}

const nothing = () => {}
const done = () => Promise.resolve()

/** 입력과 검사는 실제 그대로이고, 제출은 서버로 가지 않는다(아무 일도 하지 않는다) */
export function AuthPreview({ state }: { state: PreviewAuth }) {
  const form = useAuthForm({ signIn: done, signUp: done, setAlert: nothing, onSignedIn: nothing })
  if (state === 'checking') return <AuthChecking />
  return <AuthView form={form} alert={ALERTS[state] ?? null} loading={state === 'loading'} isSupabaseReady={state !== 'unconfigured'} />
}
