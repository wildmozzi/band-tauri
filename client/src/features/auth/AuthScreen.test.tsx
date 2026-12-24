// @vitest-environment jsdom
// 로그인·회원가입 화면: 칸마다 보내는 값, 입력 검사(칸에 붙는 이유·포커스), 탭 전환, 알림, 돌아갈 곳 — 역할·이름으로 찾는다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router-dom'
import { Auth } from './Auth'
import { AuthContext, type AuthAlert, type AuthContextType } from './useAuth'

const signIn = vi.fn<AuthContextType['signIn']>()
const signUp = vi.fn<AuthContextType['signUp']>()
const setAlert = vi.fn<AuthContextType['setAlert']>()

function Where() {
  const { pathname, search } = useLocation()
  // 어떻게 왔는지도 본다: REPLACE면 뒤로 가기로 로그인 화면에 돌아오지 않는다
  return (
    <span data-testid="where" data-by={useNavigationType()}>
      {pathname + search}
    </span>
  )
}

const show = (auth: Partial<AuthContextType> = {}, from?: unknown, search = '') =>
  render(
    <AuthContext.Provider value={{ user: null, loading: false, alert: null, setAlert, signIn, signUp, signOut: vi.fn(), isSupabaseReady: true, ...auth }}>
      <MemoryRouter initialEntries={[{ pathname: '/auth', search, state: from === undefined ? null : { from } }]}>
        <Routes>
          <Route path="/auth" element={<Auth />} />
          <Route path="*" element={null} />
        </Routes>
        <Where />
      </MemoryRouter>
    </AuthContext.Provider>,
  )
const where = () => screen.getByTestId('where').textContent
const tab = (name: string) => screen.getByRole('tab', { name })
const form = (name: string) => screen.getByRole<HTMLFormElement>('form', { name })
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name)
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
const submitButton = () => screen.getByRole('tabpanel').querySelector<HTMLButtonElement>('button[type="submit"]')!
const submit = () => fireEvent.click(submitButton())
const describedBy = (el: HTMLElement) => (el.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '')
const openSignUp = () => fireEvent.click(tab('회원가입'))
const fillSignIn = () => {
  type('이메일', 'you@example.com')
  type('비밀번호', 'bluenote42')
}
const fillSignUp = () => {
  type('이름', ' 김도윤 ')
  type('닉네임', '블루스')
  type('이메일', 'you@example.com')
  type('생년월일', '1999-04-12')
  type('비밀번호', 'bluenote42')
  type('비밀번호 확인', 'bluenote42')
}

beforeEach(() => {
  signIn.mockReset().mockResolvedValue()
  signUp.mockReset().mockResolvedValue()
  setAlert.mockReset()
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(async () => {
  cleanup()
  // 화면을 떠날 때 알림 지우기는 다음 틱에 돈다(Auth) — 다음 시험의 setAlert에 섞이지 않게 여기서 흘려보낸다
  await new Promise((resolve) => setTimeout(resolve, 0))
})

describe('로그인', () => {
  it('처음에는 로그인 탭이고, 쓴 이메일·비밀번호를 보낸 뒤 기본으로 합주실 목록에 간다', async () => {
    show()
    expect(tab('로그인').getAttribute('aria-selected')).toBe('true')
    type('이메일', 'you@example.com')
    type('비밀번호', ' pass word ')
    submit()
    await waitFor(() => expect(where()).toBe('/rooms'))
    expect(screen.getByTestId('where').dataset.by).toBe('REPLACE')
    expect(signIn.mock.calls).toEqual([['you@example.com', ' pass word ']])
    expect(signUp).not.toHaveBeenCalled()
  })

  it.each([
    ['/payment?plan=pro', '/payment?plan=pro'],
    ['//evil.example', '/rooms'],
  ])('보낸 화면이 준 경로로 돌아가되 밖으로 나가지는 않는다: %s → %s', async (from, expected) => {
    show({}, from)
    fillSignIn()
    submit()
    await waitFor(() => expect(where()).toBe(expected))
  })

  it.each([
    ['?from=%2Frooms%2Froom-locked', '/rooms/room-locked'],
    ['?from=%2F%2Fevil.example', '/rooms'],
    ['?from=https%3A%2F%2Fevil.example%2Frooms', '/rooms'],
  ])('새 탭으로 연 로그인 화면(state 없음)은 주소의 from으로 돌아가되 밖으로 나가지는 않는다(P2-36 ⑤): %s → %s', async (search, expected) => {
    show({}, undefined, search)
    fillSignIn()
    submit()
    await waitFor(() => expect(where()).toBe(expected))
  })

  it('state.from이 있으면 주소의 from보다 앞선다', async () => {
    show({}, '/payment?plan=pro', '?from=%2Frooms%2Fother')
    fillSignIn()
    submit()
    await waitFor(() => expect(where()).toBe('/payment?plan=pro'))
  })

  it('실패하면 이 화면에 남고 쓴 값도 남는다(알림은 AuthContext가 켠다)', async () => {
    signIn.mockRejectedValueOnce(new Error('Invalid login credentials'))
    show()
    fillSignIn()
    submit()
    await act(async () => {})
    expect(where()).toBe('/auth')
    expect(field('이메일').value).toBe('you@example.com')
    expect(setAlert).not.toHaveBeenCalled()
  })

  it('제출은 이 화면이 처리한다(브라우저가 주소에 값을 실어 보내지 않게)', async () => {
    show()
    fillSignIn()
    // fireEvent는 기본 동작이 막혔으면 false
    expect(fireEvent.submit(form('로그인'))).toBe(false)
    await act(async () => {})
  })
})

describe('회원가입', () => {
  it('모든 칸의 값이 그대로 가고, 로그인하지 않으며 이 화면에 남는다', async () => {
    show()
    openSignUp()
    fillSignUp()
    fireEvent.change(screen.getByRole('combobox', { name: '성별 (선택)' }), { target: { value: 'female' } })
    type('전화번호 (선택)', ' 010-1234-5678 ')
    submit()
    await act(async () => {})
    expect(signUp.mock.calls).toEqual([
      [{ name: ' 김도윤 ', nickname: '블루스', email: 'you@example.com', birthDate: '1999-04-12', gender: 'female', phone: '010-1234-5678', password: 'bluenote42' }],
    ])
    expect(signIn).not.toHaveBeenCalled()
    expect(where()).toBe('/auth')
    expect(form('회원가입')).toBeTruthy()
  })

  it('안 쓴 것은 기본값이다: 성별은 선택 안 함, 전화번호는 없음', async () => {
    show()
    openSignUp()
    fillSignUp()
    submit()
    await act(async () => {})
    expect(signUp.mock.calls[0][0]).toMatchObject({ gender: 'prefer_not_to_say', phone: undefined })
    const options = within(screen.getByRole('combobox', { name: '성별 (선택)' })).getAllByRole<HTMLOptionElement>('option')
    expect(options.map((o) => [o.value, o.textContent])).toEqual([
      ['prefer_not_to_say', '선택 안 함'],
      ['male', '남성'],
      ['female', '여성'],
      ['other', '기타'],
    ])
  })

  it('실패해도 화면과 값이 남는다', async () => {
    signUp.mockRejectedValueOnce(new Error('User already registered'))
    show()
    openSignUp()
    fillSignUp()
    submit()
    await act(async () => {})
    expect(where()).toBe('/auth')
    expect(field('이메일').value).toBe('you@example.com')
  })
})

describe('입력 검사', () => {
  it('칸마다: 걸리면 보내지 않고 그 칸에 이유·포커스, 고치면 사라진다', async () => {
    show()
    openSignUp()
    const steps: [label: string, bad: string, message: string, good: string][] = [
      ['이름', ' ', '이름을 입력하세요.', '김도윤'],
      ['닉네임', ' ', '닉네임을 입력하세요.', '블루스'],
      ['이메일', 'you@', '이메일 주소를 확인하세요. (예: you@example.com)', 'you@example.com'],
      ['생년월일', '2999-01-01', '생년월일은 오늘까지의 날짜로 입력하세요.', '1999-04-12'],
      ['비밀번호', '1234567', '비밀번호는 8자 이상이어야 합니다.', 'bluenote42'],
      ['비밀번호 확인', 'bluenote43', '비밀번호가 일치하지 않습니다.', 'bluenote42'],
    ]
    for (const [label, bad, message, good] of steps) {
      type(label, bad)
      expect(screen.queryByRole('alert'), `${label}: 제출 전에는 조용하다`).toBeNull()
      submit()
      expect(screen.getByRole('alert').textContent).toBe(message)
      expect(field(label).getAttribute('aria-invalid')).toBe('true')
      expect(describedBy(field(label))).toContain(message)
      expect(document.activeElement).toBe(field(label))
      type(label, good)
      expect(screen.queryByRole('alert')).toBeNull()
      expect(field(label).hasAttribute('aria-invalid')).toBe(false)
    }
    expect(signUp).not.toHaveBeenCalled()
    submit()
    await act(async () => {})
    expect(signUp).toHaveBeenCalledTimes(1)
  })

  it('같은 칸에 다시 걸려도 포커스가 다시 간다', () => {
    show()
    submit()
    field('이메일').blur()
    submit()
    expect(document.activeElement).toBe(field('이메일'))
    expect(signIn).not.toHaveBeenCalled()
  })

  it('브라우저 말풍선 대신 직접 알린다(noValidate) — 칸의 속성은 남는다', () => {
    show()
    openSignUp()
    expect(form('회원가입').noValidate).toBe(true)
    for (const label of ['이름', '닉네임', '이메일', '생년월일', '비밀번호', '비밀번호 확인']) expect(field(label).required, label).toBe(true)
    expect(field('전화번호 (선택)').required).toBe(false)
    expect([field('비밀번호').minLength, field('비밀번호 확인').minLength]).toEqual([8, 8])
    expect(field('생년월일').max).toBe(new Date().toISOString().split('T')[0])
    expect(['이메일', '전화번호 (선택)', '생년월일', '비밀번호', '비밀번호 확인'].map((l) => field(l).type)).toEqual(['email', 'tel', 'date', 'password', 'password'])
  })
})

describe('탭 전환', () => {
  it('알림과 칸 오류를 지우고, 쓰던 값은 남는다. 칸은 탭마다 다르다', () => {
    show()
    type('이메일', 'you@')
    submit()
    expect(screen.getByRole('alert')).toBeTruthy()
    openSignUp()
    expect(setAlert.mock.calls).toEqual([[null]])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(field('이메일').value).toBe('you@')
    expect(screen.getByText('회원가입 후 이메일 확인이 필요합니다.')).toBeTruthy()
    expect(screen.getByText('이미 계정이 있으신가요? 로그인 탭을 선택하세요.')).toBeTruthy()
    type('닉네임', '블루스')

    fireEvent.click(tab('로그인'))
    expect(setAlert).toHaveBeenCalledTimes(2)
    expect(screen.queryByLabelText('닉네임')).toBeNull()
    expect(screen.queryByText('회원가입 후 이메일 확인이 필요합니다.')).toBeNull()
    expect(screen.getByText('계정이 없으신가요? 회원가입 탭을 선택하세요.')).toBeTruthy()
    expect(screen.queryByRole('alert'), '돌아와도 앞의 오류는 없다').toBeNull()
    openSignUp()
    expect(field('닉네임').value).toBe('블루스')
  })

  it('칸의 이름(name)과 자동완성이 탭에 맞다', () => {
    const controls = (name: string) => [...form(name).querySelectorAll('input')].map((el) => `${el.name} ${el.autocomplete}`)
    show()
    expect(controls('로그인')).toEqual(['email username', 'password current-password'])
    openSignUp()
    expect(controls('회원가입')).toEqual(['name name', 'nickname nickname', 'email username', 'birthDate bday', 'phone tel', 'password new-password', 'passwordConfirm new-password'])
  })
})

describe('알림과 상태', () => {
  it.each([
    ['error', 'alert', 'bad'],
    ['success', 'status', 'info'],
    ['info', 'status', 'info'],
  ] as const)('%s 알림은 role=%s로 읽힌다', (kind, role, tone) => {
    const alert: AuthAlert = { type: kind, message: '알림 글' }
    show({ alert })
    expect(screen.getByRole(role).textContent).toBe('알림 글')
    expect(screen.getByRole(role).dataset.tone).toBe(tone)
  })

  it('처리하는 동안 제출만 막는다', () => {
    show({ loading: true })
    expect(submitButton().textContent).toBe('처리 중...')
    expect(submitButton().disabled).toBe(true)
    expect(field('이메일').disabled).toBe(false)
  })

  it('환경변수가 없으면 모든 칸과 제출을 막고 이유를 알린다', () => {
    show({ isSupabaseReady: false })
    for (const name of ['로그인', '회원가입']) {
      fireEvent.click(tab(name))
      const controls = [...form(name).querySelectorAll<HTMLInputElement>('input, select, button')]
      expect(controls.length).toBeGreaterThan(2)
      expect(controls.filter((c) => !c.disabled)).toEqual([])
      expect(form(name).textContent).toContain('VITE_SUPABASE_URL')
    }
  })
})
