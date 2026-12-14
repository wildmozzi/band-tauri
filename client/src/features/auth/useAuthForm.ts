import { useState } from 'react'
import { EMPTY_AUTH_VALUES, toSignUpData, validateAuth, type AuthMode, type AuthValues, type RequiredAuthField } from './authForm'
import type { AuthContextType } from './useAuth'

export interface AuthFormActions extends Pick<AuthContextType, 'signIn' | 'signUp' | 'setAlert'> {
  /** 로그인에 성공했을 때 */
  onSignedIn: () => void
}

/** 로그인·회원가입 화면의 입력 상태와 제출. 로그인·가입의 결과 알림은 AuthContext가 켠다 */
export function useAuthForm({ signIn, signUp, setAlert, onSignedIn }: AuthFormActions) {
  const [mode, setMode] = useState<AuthMode>('signin')
  // 두 탭이 같은 값을 쓴다 — 탭을 바꿔도 쓰던 것이 남는다
  const [values, setValues] = useState(EMPTY_AUTH_VALUES)
  /** 마지막으로 검사에 걸린 제출: 걸린 칸과 걸린 횟수 */
  const [rejected, setRejected] = useState<{ field: RequiredAuthField | null; attempts: number }>({ field: null, attempts: 0 })

  const problem = validateAuth(mode, values)

  const submit = async () => {
    if (problem) {
      setRejected(({ attempts }) => ({ field: problem.field, attempts: attempts + 1 }))
      return
    }
    try {
      if (mode === 'signup') {
        await signUp(toSignUpData(values))
      } else {
        await signIn(values.email, values.password)
        onSignedIn()
      }
    } catch {
      // 실패 알림은 AuthContext가 켠다
    }
  }

  return {
    mode,
    /** 탭을 바꾼다: 앞 탭의 알림과 칸 오류는 지운다 */
    switchMode: (next: AuthMode) => {
      setMode(next)
      setAlert(null)
      setRejected(({ attempts }) => ({ field: null, attempts }))
    },
    values,
    /** 고친 값만 바꾼다 */
    set: (patch: Partial<AuthValues>) => setValues((v) => ({ ...v, ...patch })),
    /** 제출했는데 검사에 걸린 칸의 문구(고치면 사라진다). 아직 제출로 걸리지 않은 칸은 알리지 않는다 */
    errorOf: (field: RequiredAuthField) => (problem?.field === field && rejected.field === field ? problem.message : null),
    /** 입력 검사에 걸린 제출 횟수 */
    invalidAttempts: rejected.attempts,
    submit,
  }
}

export type AuthForm = ReturnType<typeof useAuthForm>
