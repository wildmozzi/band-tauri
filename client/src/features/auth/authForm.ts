/** 로그인·회원가입 화면의 입력 검사와 요청 만들기 — UI와 분리한 순수 함수(vitest로 검증) */
import type { SignUpData } from './useAuth'

export type AuthMode = 'signin' | 'signup'
export type Gender = NonNullable<SignUpData['gender']>

export interface AuthValues {
  email: string
  password: string
  // 아래는 회원가입에서만 쓴다
  passwordConfirm: string
  name: string
  nickname: string
  birthDate: string
  gender: Gender
  phone: string
}

/** 꼭 써야 하는 칸(로그인은 이메일·비밀번호만) */
export type RequiredAuthField = Exclude<keyof AuthValues, 'gender' | 'phone'>

export const EMPTY_AUTH_VALUES: AuthValues = {
  email: '',
  password: '',
  passwordConfirm: '',
  name: '',
  nickname: '',
  birthDate: '',
  gender: 'prefer_not_to_say',
  phone: '',
}

export const PASSWORD_MIN = 8

/** 제출 전 검사에 걸린 입력과 문구 */
export interface AuthProblem {
  field: RequiredAuthField
  message: string
}

/** 브라우저가 type="email"을 검사하는 규칙(HTML 표준의 정규식) — 폼이 noValidate라 같은 규칙을 직접 건다 */
const EMAIL = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/

/** 고를 수 있는 가장 늦은 생년월일(오늘) */
export const latestBirthDate = () => new Date().toISOString().split('T')[0]

/** 제출 전 검사: 화면에 놓인 순서로 첫 문제, 없으면 null */
export function validateAuth(mode: AuthMode, values: AuthValues): AuthProblem | null {
  const signingUp = mode === 'signup'
  if (signingUp && !values.name.trim()) return { field: 'name', message: '이름을 입력하세요.' }
  if (signingUp && !values.nickname.trim()) return { field: 'nickname', message: '닉네임을 입력하세요.' }
  if (!values.email.trim()) return { field: 'email', message: '이메일을 입력하세요.' }
  if (!EMAIL.test(values.email.trim())) return { field: 'email', message: '이메일 주소를 확인하세요. (예: you@example.com)' }
  if (signingUp && !values.birthDate) return { field: 'birthDate', message: '생년월일을 입력하세요.' }
  if (signingUp && values.birthDate > latestBirthDate()) return { field: 'birthDate', message: '생년월일은 오늘까지의 날짜로 입력하세요.' }
  if (!values.password.trim()) return { field: 'password', message: '비밀번호를 입력하세요.' }
  if (values.password.length < PASSWORD_MIN) return { field: 'password', message: `비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다.` }
  if (signingUp && !values.passwordConfirm) return { field: 'passwordConfirm', message: '비밀번호를 한 번 더 입력하세요.' }
  if (signingUp && values.password !== values.passwordConfirm) return { field: 'passwordConfirm', message: '비밀번호가 일치하지 않습니다.' }
  return null
}

/** 입력 → 회원가입 요청(빈 전화번호는 뺀다. 나머지 공백 정리는 AuthContext가 한다) */
export function toSignUpData({ email, password, name, nickname, birthDate, gender, phone }: AuthValues): SignUpData {
  return { email, password, name, nickname, birthDate, gender, phone: phone.trim() || undefined }
}
