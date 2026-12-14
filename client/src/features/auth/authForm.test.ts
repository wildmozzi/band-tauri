// 로그인·회원가입 입력 검사(화면에 놓인 순서)와 회원가입 요청
import { describe, expect, it } from 'vitest'
import { EMPTY_AUTH_VALUES, latestBirthDate, toSignUpData, validateAuth, type AuthValues } from './authForm'

const FULL: AuthValues = {
  email: 'you@example.com',
  password: 'bluenote42',
  passwordConfirm: 'bluenote42',
  name: '김도윤',
  nickname: '블루스',
  birthDate: '1999-04-12',
  gender: 'male',
  phone: '010-1234-5678',
}
const tomorrow = () => new Date(Date.parse(latestBirthDate()) + 24 * 3600_000).toISOString().split('T')[0]

describe('validateAuth', () => {
  it('다 채우면 문제가 없다(전화번호는 안 써도 된다), 오늘 태어나도 된다', () => {
    expect(validateAuth('signup', FULL)).toBeNull()
    expect(validateAuth('signup', { ...FULL, phone: '', birthDate: latestBirthDate() })).toBeNull()
    expect(validateAuth('signin', { ...EMPTY_AUTH_VALUES, email: FULL.email, password: FULL.password })).toBeNull()
  })

  it.each([
    [{ name: '  ' }, 'name', '이름을 입력하세요.'],
    [{ nickname: '  ' }, 'nickname', '닉네임을 입력하세요.'],
    [{ email: '  ' }, 'email', '이메일을 입력하세요.'],
    [{ email: 'you@' }, 'email', '이메일 주소를 확인하세요. (예: you@example.com)'],
    [{ birthDate: '' }, 'birthDate', '생년월일을 입력하세요.'],
    [{ birthDate: tomorrow() }, 'birthDate', '생년월일은 오늘까지의 날짜로 입력하세요.'],
    [{ password: '         ' }, 'password', '비밀번호를 입력하세요.'],
    [{ password: '1234567', passwordConfirm: '1234567' }, 'password', '비밀번호는 8자 이상이어야 합니다.'],
    [{ passwordConfirm: '' }, 'passwordConfirm', '비밀번호를 한 번 더 입력하세요.'],
    [{ passwordConfirm: 'bluenote43' }, 'passwordConfirm', '비밀번호가 일치하지 않습니다.'],
  ] as const)('회원가입 %j → %s', (patch, field, message) => {
    expect(validateAuth('signup', { ...FULL, ...patch })).toEqual({ field, message })
  })

  it('로그인은 이메일과 비밀번호만 본다', () => {
    const signIn = (patch: Partial<AuthValues>) => validateAuth('signin', { ...EMPTY_AUTH_VALUES, email: FULL.email, password: FULL.password, ...patch })?.field
    expect(signIn({ email: '' })).toBe('email')
    expect(signIn({ email: 'you' })).toBe('email')
    expect(signIn({ password: '' })).toBe('password')
    expect(signIn({ password: '1234567' })).toBe('password')
    expect(signIn({ password: '12345678' })).toBeUndefined()
  })

  it('여럿이 비면 화면에 먼저 놓인 칸부터 알린다', () => {
    const order = ['name', 'nickname', 'email', 'birthDate', 'password', 'passwordConfirm'] as const
    let values = EMPTY_AUTH_VALUES
    const seen: string[] = []
    for (const field of order) {
      seen.push(validateAuth('signup', values)!.field)
      values = { ...values, [field]: FULL[field] }
    }
    expect(seen).toEqual(order)
    expect(validateAuth('signup', values)).toBeNull()
  })

  it.each(['a@b', 'first.last+tag@sub.example.co.kr', "o'hara@example.com"])('브라우저가 받는 이메일은 받는다: %s', (email) => {
    expect(validateAuth('signup', { ...FULL, email })).toBeNull()
  })
  it.each(['a', '@b.c', 'a b@c.d', 'a@b..c', 'a@-b.c', 'a@b,c'])('브라우저가 거절하는 이메일은 거절한다: %s', (email) => {
    expect(validateAuth('signup', { ...FULL, email })?.field).toBe('email')
  })
})

describe('toSignUpData', () => {
  it('비밀번호 확인은 빼고 쓴 값을 그대로, 빈 전화번호는 보내지 않는다', () => {
    const sent: Partial<AuthValues> = { ...FULL }
    delete sent.passwordConfirm
    expect(toSignUpData(FULL)).toEqual(sent)
    expect(toSignUpData({ ...FULL, phone: '  ' }).phone).toBeUndefined()
    expect(toSignUpData({ ...FULL, phone: ' 010 ' }).phone).toBe('010')
  })
})
