// @vitest-environment jsdom
// 프로필 화면: 탭(주소의 ?tab= 포함), 칸마다 저장하는 값, 고치기·취소·저장, 사진, 요금제 진입점 — 역할·이름으로 찾는다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

const h = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
  plan: 'free' as string | null,
  save: vi.fn<(v: unknown) => Promise<void>>(),
  saving: false,
  upload: vi.fn<(f: File) => Promise<string>>(),
  signOutOthers: vi.fn<() => Promise<void>>(async () => {}),
  change: (() => ({ status: 'off' })) as () => { status: 'off' } | { status: 'ready'; info: { currentPlan: string; currentEndsAt: string | null } },
}))
vi.mock('./avatarApi', async (orig) => ({ ...(await orig<typeof import('./avatarApi')>()), uploadAvatar: h.upload }))
vi.mock('../auth', () => ({
  useRequireAuth: () => (h.user ? { user: h.user, gate: null } : { user: null, gate: <p>로그인 확인 중</p> }),
  useProfileNicknameQuery: () => ({ data: undefined }),
  useSaveProfileMutation: () => ({ isPending: h.saving, mutateAsync: h.save }),
  useUpdateUserMetadataMutation: () => ({ mutate: vi.fn() }),
  profileApi: { refreshSession: async () => {} },
  profilePhotoOf: (user: { photo?: string }) => user.photo ?? '',
  signOutOtherDevices: () => h.signOutOthers(),
}))
vi.mock('../payment', async () => ({
  ...(await vi.importActual<typeof import('../payment/planFeatures')>('../payment/planFeatures')),
  ...(await vi.importActual<typeof import('../payment/plans')>('../payment/plans')),
  usePremium: () => ({ userPlan: h.plan, planStatus: 'ready' }),
}))
vi.mock('../payment/account', async () => ({
  ...(await vi.importActual<typeof import('../payment/planFeatures')>('../payment/planFeatures')),
  formatDate: (await vi.importActual<typeof import('../payment/planChange')>('../payment/planChange')).formatDate,
  usePlanChange: () => h.change(),
  ScheduledPass: () => (h.change().status === 'ready' ? <p data-testid="scheduled-slot">예약 구역</p> : null),
}))
vi.mock('../../shared/lib/supabaseClient', () => ({ isSupabaseConfigured: () => true }))

import { ALL_PLAN_FEATURES } from '../payment/account'
import { getThemeController, THEME_STORAGE_KEY } from '../../shared/lib/theme'
import { Profile } from './Profile'
import { noticeMessages, resetNotices } from '../../shared/ui/notify/testing'

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}
const ui = (path: string) => (
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/profile" element={<Profile />} />
      <Route path="*" element={null} />
    </Routes>
    <Where />
  </MemoryRouter>
)
const show = (path = '/profile') => render(ui(path))
const where = () => screen.getByTestId('where').textContent
const tab = (name: string | RegExp) => screen.getByRole('tab', { name })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const box = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name })
const type = (name: string, value: string) => fireEvent.change(box(name), { target: { value } })
const FIELDS = ['닉네임', '자기소개', 'Instagram', 'YouTube', 'Twitter']
const values = () => FIELDS.map((f) => box(f).value)
/** 고치지 않을 때 글로 보이는 값 */
const shown = (name: string) => screen.getAllByRole('term').find((dt) => dt.textContent === name)?.nextElementSibling?.textContent
const fileInput = () => screen.getByLabelText<HTMLInputElement>('프로필 사진 파일')

beforeEach(() => {
  h.user = { id: 'u1', email: 'a@b.c', user_metadata: { nickname: '도윤', bio: '소개', instagram: 'ig', youtube: 'yt', twitter: 'tw' } }
  h.plan = 'free'
  h.change = () => ({ status: 'off' })
  h.saving = false
  h.save.mockReset().mockResolvedValue()
  h.upload.mockReset().mockResolvedValue('https://api.example/me.webp')
  h.signOutOthers.mockReset().mockResolvedValue()
  resetNotices()
})
afterEach(() => {
  resetNotices()
  cleanup()
  vi.restoreAllMocks()
})

describe('가드와 제목', () => {
  it('로그인 확인이 끝나기 전에는 화면을 만들지 않는다', () => {
    h.user = null
    show()
    expect(screen.getByText('로그인 확인 중')).toBeTruthy()
    expect(screen.queryByRole('heading')).toBeNull()
  })

  it('이름과 이메일을 보이고, 닉네임이 없으면 이름 자리에 이메일', () => {
    show()
    expect(screen.getByRole('heading', { level: 1, name: '프로필 설정' })).toBeTruthy()
    expect(within(screen.getByRole('region', { name: '도윤' })).getByText('a@b.c')).toBeTruthy()
    cleanup()
    h.user = { id: 'u1', email: 'a@b.c', user_metadata: {} }
    show()
    expect(screen.getByRole('heading', { level: 2, name: 'a@b.c' })).toBeTruthy()
  })
})

describe('탭', () => {
  it('탭 다섯, 처음은 내 정보. 아직 없는 둘은 이름표와 안내만 있다', () => {
    show()
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['내 정보', '팔로우/팔로워 준비중', '요금제', '테마 변경', '문의하기/고객센터 준비중'])
    expect(tab('내 정보').getAttribute('aria-selected')).toBe('true')
    for (const [name, notice] of [
      ['팔로우/팔로워', '팔로우 기능은 곧 출시될 예정입니다.'],
      ['문의하기/고객센터', '고객 지원 기능이 준비 중입니다.'],
    ]) {
      fireEvent.click(tab(new RegExp(name)))
      const panel = screen.getByRole('tabpanel')
      expect(panel.textContent).toBe(name + notice)
      expect(panel.tabIndex, '글만 있는 패널은 Tab으로 들어올 수 있다').toBe(0)
      expect(within(panel).getByRole('heading', { level: 2, name })).toBeTruthy()
    }
    fireEvent.click(tab('요금제'))
    expect(screen.getByRole('heading', { level: 2, name: '현재 요금제' })).toBeTruthy()
    fireEvent.click(tab('내 정보'))
    expect(shown('닉네임')).toBe('도윤')
    expect(screen.getByRole('tabpanel').hasAttribute('tabindex')).toBe(false)
  })

  it.each([
    ['plan', '요금제'],
    ['theme', '테마 변경'],
    ['support', '문의하기/고객센터'],
    ['follow', '팔로우/팔로워'],
    ['info', '내 정보'],
    ['nope', '내 정보'],
  ])('?tab=%s로 열면 %s 탭', (query, name) => {
    show(`/profile?tab=${query}`)
    expect(tab(new RegExp(name)).getAttribute('aria-selected')).toBe('true')
  })

  it('고치던 값은 탭을 옮겨도 남는다', () => {
    show()
    fireEvent.click(button('수정하기'))
    type('닉네임', '새닉')
    fireEvent.click(tab('요금제'))
    fireEvent.click(tab('내 정보'))
    expect(box('닉네임').value).toBe('새닉')
    expect(button('저장')).toBeTruthy()
  })
})

describe('테마 변경', () => {
  const group = () => screen.getByRole('radiogroup', { name: '화면 테마' })
  const choice = (name: string) => within(group()).getByRole('radio', { name })
  const chosen = () => within(group()).getAllByRole('radio', { checked: true }).map((b) => b.textContent)
  const applied = () => document.documentElement.getAttribute('data-theme')
  beforeEach(() => {
    localStorage.clear()
    getThemeController().start()
    getThemeController().setPreference('system')
  })
  afterEach(() => {
    getThemeController().stop()
    localStorage.clear()
  })

  it('시스템 설정·다크·라이트 셋 중 지금 고른 것이 선택되어 있다(처음은 시스템 설정)', () => {
    show('/profile?tab=theme')
    expect(within(group()).getAllByRole('radio').map((b) => b.textContent)).toEqual(['시스템 설정', '다크', '라이트'])
    expect(chosen()).toEqual(['시스템 설정'])
    expect(group().getAttribute('aria-describedby')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: '테마 변경' })).toBeTruthy()
  })

  it('고르면 바로 적용되고 이 기기에 저장된다. 다시 열어도 고른 것이 선택되어 있다', () => {
    show('/profile?tab=theme')
    fireEvent.click(choice('라이트'))
    expect(chosen()).toEqual(['라이트'])
    expect(applied()).toBe('light')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')

    cleanup()
    show('/profile?tab=theme')
    expect(chosen()).toEqual(['라이트'])
    fireEvent.click(choice('다크'))
    expect(applied()).toBe('dark')
    fireEvent.click(choice('시스템 설정'))
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('system')
    expect(chosen()).toEqual(['시스템 설정'])
  })

  it('다른 탭·창에서 바꾸면 고른 표시가 따라온다', () => {
    show('/profile?tab=theme')
    act(() => {
      localStorage.setItem(THEME_STORAGE_KEY, 'dark')
      window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY }))
    })
    expect(chosen()).toEqual(['다크'])
    expect(applied()).toBe('dark')
  })
})

describe('내 정보', () => {
  it('고치기 전에는 값을 글로 보인다(입력칸이 없다). 수정하기를 누르면 이메일만 빼고 고칠 수 있다', () => {
    show()
    expect(FIELDS.map(shown)).toEqual(['도윤', '소개', 'ig', 'yt', 'tw'])
    expect(shown('이메일 (아이디)')).toBe('a@b.c')
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(button('수정하기'))
    expect(values()).toEqual(['도윤', '소개', 'ig', 'yt', 'tw'])
    expect(screen.getAllByRole('textbox')).toHaveLength(FIELDS.length)
    expect(shown('이메일 (아이디)')).toBe('a@b.c')
    expect(screen.queryByRole('button', { name: '수정하기' })).toBeNull()
  })

  it('빈 값은 비었다고 적는다', () => {
    h.user = { id: 'u1', email: 'a@b.c', user_metadata: {} }
    show()
    expect(FIELDS.map(shown)).toEqual(Array(5).fill('입력하지 않음'))
  })

  it('계정이 바뀌면 폼을 새로 만든다(앞 계정의 값·고치던 상태가 남지 않는다)', () => {
    const { rerender } = show()
    fireEvent.click(button('수정하기'))
    type('닉네임', '앞 계정의 값')
    h.user = { id: 'u2', email: 'x@y.z', user_metadata: { nickname: '서연', bio: '다른 소개' } }
    rerender(ui('/profile'))
    expect([shown('닉네임'), shown('자기소개')]).toEqual(['서연', '다른 소개'])
    expect(button('수정하기')).toBeTruthy()
  })

  it('칸마다 고친 값이 저장되고, 저장이 끝나면 고치기가 끝난다', async () => {
    show()
    fireEvent.click(button('수정하기'))
    FIELDS.forEach((f, i) => type(f, `새 값 ${i}`))
    fireEvent.click(button('저장'))
    await act(async () => {})
    expect(h.save.mock.calls).toEqual([
      [{ userId: 'u1', form: { nickname: '새 값 0', bio: '새 값 1', instagram: '새 값 2', youtube: '새 값 3', twitter: '새 값 4' } }],
    ])
    expect(noticeMessages()).toContainEqual('프로필이 업데이트되었습니다.')
    expect(button('수정하기')).toBeTruthy()
    expect(shown('닉네임')).toBe('새 값 0')
  })

  it('저장에 실패하면 알리고 고치던 채로 남는다', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.save.mockRejectedValueOnce(new Error('x'))
    show()
    fireEvent.click(button('수정하기'))
    type('닉네임', '새닉')
    fireEvent.click(button('저장'))
    await act(async () => {})
    expect(noticeMessages()).toContainEqual('프로필 업데이트에 실패했습니다.')
    expect(box('닉네임').value).toBe('새닉')
    expect(button('저장')).toBeTruthy()
  })

  it('취소하면 모든 칸이 되돌아가고 저장하지 않는다', () => {
    show()
    fireEvent.click(button('수정하기'))
    FIELDS.forEach((f) => type(f, '버릴 값'))
    fireEvent.click(button('취소'))
    expect(FIELDS.map(shown)).toEqual(['도윤', '소개', 'ig', 'yt', 'tw'])
    expect(button('수정하기')).toBeTruthy()
    expect(h.save).not.toHaveBeenCalled()
  })

  it('자기소개는 200자까지이고, 고치는 동안 글자 수가 칸의 설명이 된다', () => {
    show()
    expect(screen.queryByText('2/200')).toBeNull()
    fireEvent.click(button('수정하기'))
    expect(box('자기소개').maxLength).toBe(200)
    expect(document.getElementById(box('자기소개').getAttribute('aria-describedby')!)?.textContent).toBe('2/200')
    type('자기소개', '다섯글자요')
    expect(screen.getByText('5/200')).toBeTruthy()
  })

  it('저장하는 동안 두 버튼을 막는다', () => {
    show()
    fireEvent.click(button('수정하기'))
    h.saving = true
    type('닉네임', '다시 그리기')
    expect(button('저장 중...').disabled).toBe(true)
    expect(button('취소').disabled).toBe(true)
  })
})

describe('보안: 다른 기기에서 모두 로그아웃 (P2-34 ④)', () => {
  const security = () => screen.getByRole('region', { name: '보안' })
  const dialog = () => screen.queryByRole('dialog', { name: '다른 기기에서 모두 로그아웃할까요?' })

  it('확인 창을 거쳐서만 보내고, 성공하면 알린다 — 취소는 보내지 않는다', async () => {
    show()
    expect(security().textContent).toContain('최대 1시간')
    fireEvent.click(within(security()).getByRole('button', { name: '다른 기기에서 로그아웃' }))
    expect(dialog()).toBeTruthy()
    fireEvent.click(within(dialog()!).getByRole('button', { name: '취소' }))
    expect(dialog()).toBeNull()
    expect(h.signOutOthers).not.toHaveBeenCalled()

    fireEvent.click(within(security()).getByRole('button', { name: '다른 기기에서 로그아웃' }))
    await act(async () => fireEvent.click(within(dialog()!).getByRole('button', { name: '모두 로그아웃' })))
    expect(h.signOutOthers).toHaveBeenCalledTimes(1)
    expect(dialog()).toBeNull()
    expect(within(security()).getByRole('status').textContent).toContain('다른 기기에서 모두 로그아웃했습니다')
  })

  it('보내는 동안은 창이 닫히지 않고 버튼이 꺼진다, 실패하면 알린다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let fail!: (e: Error) => void
    h.signOutOthers.mockImplementationOnce(() => new Promise<void>((_, reject) => (fail = reject)))
    show()
    fireEvent.click(within(security()).getByRole('button', { name: '다른 기기에서 로그아웃' }))
    await act(async () => fireEvent.click(within(dialog()!).getByRole('button', { name: '모두 로그아웃' })))
    expect(within(dialog()!).getByRole<HTMLButtonElement>('button', { name: '로그아웃하는 중...' }).disabled).toBe(true)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(dialog()).toBeTruthy()
    await act(async () => fail(new Error('boom')))
    expect(dialog()).toBeNull()
    expect(within(security()).getByRole('alert').textContent).toContain('다른 기기에서 로그아웃하지 못했습니다')
  })
})

describe('사진', () => {
  it('사진 변경을 누르면 파일 고르기가 열리고, 고른 파일이 올라가 사진이 바뀐다', async () => {
    h.user = { ...h.user, photo: 'https://api.example/old.webp' }
    const { container } = show()
    const photo = () => container.querySelector('img')?.getAttribute('src')
    expect(photo()).toBe('https://api.example/old.webp')
    expect(fileInput().accept).toBe('image/jpeg,image/png,image/webp')
    const open = vi.spyOn(fileInput(), 'click').mockImplementation(() => {})
    fireEvent.click(button('사진 변경'))
    expect(open).toHaveBeenCalledTimes(1)

    let finish!: (url: string) => void
    h.upload.mockImplementationOnce(() => new Promise((r) => (finish = r)))
    const file = new File([new Uint8Array(8)], 'me.png', { type: 'image/png' })
    Object.defineProperty(fileInput(), 'files', { value: [file] })
    fireEvent.change(fileInput())
    expect(h.upload.mock.calls).toEqual([[file]])
    // 올리는 동안은 눌러도 열리지 않는다. 포커스는 지킨다(disabled가 아니다)
    const busy = button('올리는 중...')
    expect([busy.getAttribute('aria-busy'), busy.getAttribute('aria-disabled'), busy.disabled]).toEqual(['true', 'true', false])
    fireEvent.click(busy)
    expect(open).toHaveBeenCalledTimes(1)
    await act(async () => finish('https://api.example/me.webp'))
    expect(photo()).toBe('https://api.example/me.webp')
    expect(button('사진 변경').getAttribute('aria-busy')).toBe('false')
  })

  it('맞지 않는 형식은 올리지 않고 사진 옆에 이유를 보인다(알림 줄이 아니다)', () => {
    show()
    Object.defineProperty(fileInput(), 'files', { value: [new File(['GIF89a'], 'a.gif', { type: 'image/gif' })] })
    fireEvent.change(fileInput())
    expect(h.upload).not.toHaveBeenCalled()
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('jpg, png, webp')
    expect(noticeMessages()).toEqual([])
    // 이유는 사진 변경 버튼의 설명으로 이어지고, 같은 이유로 또 거절되면 새로 붙어 다시 읽힌다
    expect(screen.getByRole('button', { name: /사진 변경/ }).getAttribute('aria-describedby')).toBe(alert.id)
    fireEvent.change(fileInput())
    expect(screen.getByRole('alert').textContent).toBe(alert.textContent)
    expect(screen.getByRole('alert')).not.toBe(alert)
  })
})

describe('요금제', () => {
  it('유료: 이용 기한은 서버가 답한 날짜이고, 구독 정보 아래에 예약 구역이 놓인다', () => {
    h.plan = 'pro'
    h.change = () => ({ status: 'ready', info: { currentPlan: 'pro', currentEndsAt: '2026-12-25T03:00:00.000Z' } })
    show('/profile?tab=plan')
    expect(shown('이용 기한')).toBe('2026. 12. 25.까지')
    expect(screen.getByTestId('scheduled-slot')).toBeTruthy()
  })

  it('이용 기한을 아직 모르면(견적 전, 또는 다른 요금제의 견적) "-"로 적는다', () => {
    h.plan = 'pro'
    show('/profile?tab=plan')
    expect(shown('이용 기한')).toBe('-')
    h.change = () => ({ status: 'ready', info: { currentPlan: 'standard', currentEndsAt: '2026-12-25T03:00:00.000Z' } })
    cleanup()
    show('/profile?tab=plan')
    expect(shown('이용 기한')).toBe('-')
  })

  it('무료: 지금 되는 기능과 업그레이드 링크만 있다', () => {
    show('/profile?tab=plan')
    const panel = within(screen.getByRole('tabpanel'))
    expect(panel.getByText('무료 플랜')).toBeTruthy()
    expect(panel.getByText(/^무료 플랜을 이용 중입니다\. 지금은 유료 플랜에만 열리는 기능이 없습니다/)).toBeTruthy()
    expect(panel.getAllByRole('listitem').map((li) => li.textContent)).toEqual(ALL_PLAN_FEATURES)
    expect(panel.queryByText(/준비 중:/)).toBeNull()
    expect(panel.queryByRole('heading', { name: '구독 정보' })).toBeNull()
    expect(panel.getAllByRole('link')).toHaveLength(1)
    fireEvent.click(panel.getByRole('link', { name: '요금제 업그레이드' }))
    expect(where()).toBe('/pricing')
  })

  // 서버 답을 받지 못했으면 '무료 플랜'이라고 적지 않는다
  it('요금제를 모르면: "확인 안 됨"과 요금제 보기 링크만 있다', () => {
    h.plan = null
    show('/profile?tab=plan')
    const panel = within(screen.getByRole('tabpanel'))
    expect(panel.getByText('확인 안 됨')).toBeTruthy()
    expect(panel.getByText(/^지금 요금제를 확인하지 못했습니다./)).toBeTruthy()
    expect(panel.queryByText(/이용 중입니다/)).toBeNull()
    expect(panel.queryByRole('heading', { name: '구독 정보' })).toBeNull()
    fireEvent.click(panel.getByRole('link', { name: '요금제 보기' }))
    expect(where()).toBe('/pricing')
  })

  it.each([
    ['standard', 'Standard 플랜', '준비 중: 녹음 클라우드 저장, 녹음 파일 링크 공유, Mix Lab 프리셋 저장 — '],
    ['pro', 'Pro 플랜', '세션 히스토리 — '],
  ])('%s: 준비 중인 기능과 구독 정보가 더 있고, 두 링크 모두 요금제 화면으로 간다', (plan, name, planned) => {
    h.plan = plan
    show('/profile?tab=plan')
    const panel = within(screen.getByRole('tabpanel'))
    expect(panel.getByText(name)).toBeTruthy()
    expect(panel.getByText(new RegExp(`^${name}을 이용 중입니다`))).toBeTruthy()
    expect(panel.getByText(/준비 중:/).textContent).toContain(planned)
    expect(panel.getAllByRole('term').map((dt) => [dt.textContent, dt.nextElementSibling?.textContent])).toEqual([
      ['결제 주기', '30일 이용 (자동결제 없음)'],
      ['이용 기한', '-'],
      ['결제 수단', '등록된 결제 수단 없음'],
    ])
    for (const link of ['요금제 변경', '결제 수단 관리']) expect(panel.getByRole('link', { name: link }).getAttribute('href')).toBe('/pricing')
  })
})
