// @vitest-environment jsdom
// 머리글에 이은 것: 로그인 상태, 로그아웃 뒤 홈으로, 오디오 설정 창(버튼·합주실이 보내는 이벤트), 머리글 숨김, 앱 안의 "Web" 표시, 앱 틀
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { LATENCY_MEASURE_SECTION_ID, OPEN_AUDIO_SETTINGS_EVENT, OPEN_LATENCY_MEASURE_EVENT } from '../../native/audioSettingsEvents'
import { loadUiFonts } from '../../shared/ui/kit/loadUiFonts'
import { AppFrame } from './AppFrame'
import { Navigation } from './Navigation'
import { COMPACT_HEADER_QUERY } from './useCompactHeader'

const native = vi.hoisted(() => ({ app: false }))
vi.mock('../../native/engineEnv', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../native/engineEnv')>()),
  isNativeApp: () => native.app,
}))
vi.mock('../../shared/ui/kit/loadUiFonts', () => ({ loadUiFonts: vi.fn(async () => {}) }))

const auth = vi.hoisted(() => ({
  user: null as { id: string; email: string; app_metadata: Record<string, unknown> } | null,
  signOut: vi.fn(async () => {}),
  preload: vi.fn(),
}))
vi.mock('../../features/auth', () => ({
  useAuth: () => auth,
  useAuthScreenPreload: auth.preload,
  profilePhotoOf: (user: { app_metadata: { photo?: string } } | null) => user?.app_metadata.photo,
}))
// 오디오 설정 창은 지연 묶음 — 받는 함수가 가짜 창을 준다(경계·받기는 app/routeScreen이 진짜로 돈다)
vi.mock('../../features/settings', () => ({
  loadAudioSettings: async () => ({
    AudioSettings: ({ onClose }: { onClose: () => void }) => (
      <div role="dialog" aria-label="오디오 설정">
        <button onClick={onClose}>닫기</button>
        <section id="latency-measure">지연 측정</section>
      </div>
    ),
  }),
}))
// 로그아웃 확인(P2-34 ③): 내려받지 않은 녹음 수와 확인 창(가짜 — 진짜 창은 SignOutConfirm.test)
const room = vi.hoisted(() => ({ undownloaded: 0 }))
vi.mock('../../features/room', () => ({
  useUndownloadedRecordingCount: () => room.undownloaded,
  SignOutConfirm: ({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) => (
    <div role="dialog" aria-label="로그아웃할까요?">
      <button onClick={onCancel}>취소</button>
      <button onClick={onConfirm}>그래도 로그아웃</button>
    </div>
  ),
}))
vi.mock('../../features/payment', () => ({ PlanStatus: ({ compact }: { compact?: boolean }) => <a href="/pricing">{compact ? '요금제 이름표' : '요금제 카드'}</a> }))

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}
const show = (hidden = false) =>
  render(
    <MemoryRouter initialEntries={['/rooms']}>
      <Navigation hidden={hidden} />
      <Where />
    </MemoryRouter>,
  )
const settingsDialog = () => screen.queryByRole('dialog', { name: '오디오 설정' })

// jsdom에는 scrollIntoView가 없다. 지연 측정 열기는 창이 생긴 다음 프레임에 스크롤하므로, 시험마다 가짜를 둔다 —
// 없으면 창이 보인 뒤 한 프레임이 더 돌았는지에 따라 "scrollIntoView is not a function"이 처리 안 된 오류로 떴다(흔들림)
const scrollIntoView = vi.fn()
beforeEach(() => {
  scrollIntoView.mockReset()
  Element.prototype.scrollIntoView = scrollIntoView
  room.undownloaded = 0
  auth.user = null
  auth.signOut.mockClear()
  auth.preload.mockClear()
})
afterEach(() => {
  cleanup()
  delete (Element.prototype as Partial<Element>).scrollIntoView
})

describe('Navigation', () => {
  it('로그인 화면을 미리 받게 한다(로그인 전일 때만 받는 것은 그 훅이 정한다)', () => {
    show()
    expect(auth.preload).toHaveBeenCalled()
  })

  it('로그인 전: 로그인 링크가 있고 계정 항목은 없다', () => {
    show()
    const banner = within(screen.getByRole('banner'))
    expect(banner.getByRole('link', { name: '로그인' }).getAttribute('href')).toBe('/auth')
    expect(banner.queryByRole('button', { name: '로그아웃' })).toBeNull()
    expect(banner.queryByRole('link', { name: '요금제 이름표' })).toBeNull()
  })

  it('로그인 후: 이메일·요금제 이름표·서버가 기록한 프로필 사진을 보이고, 로그아웃하면 홈으로 간다', async () => {
    auth.user = { id: 'u1', email: 'alice@example.com', app_metadata: { photo: 'https://img.example/alice.png' } }
    show()
    const banner = within(screen.getByRole('banner'))
    expect(banner.getByText('alice@example.com')).toBeTruthy()
    expect(banner.getByRole('link', { name: '요금제 이름표' })).toBeTruthy()
    expect(banner.getByRole('link', { name: '프로필' }).querySelector('img')?.getAttribute('src')).toBe('https://img.example/alice.png')
    fireEvent.click(banner.getByRole('button', { name: '로그아웃' }))
    expect(auth.signOut).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/'))
  })

  it('내려받지 않은 녹음이 있으면 로그아웃 전에 묻는다 (P2-34 ③)', async () => {
    auth.user = { id: 'u1', email: 'alice@example.com', app_metadata: {} }
    room.undownloaded = 2
    show()
    const banner = within(screen.getByRole('banner'))
    fireEvent.click(banner.getByRole('button', { name: '로그아웃' }))
    expect(auth.signOut).not.toHaveBeenCalled()
    // 취소: 로그아웃하지 않고 창을 닫는다
    fireEvent.click(within(screen.getByRole('dialog', { name: '로그아웃할까요?' })).getByRole('button', { name: '취소' }))
    expect(screen.queryByRole('dialog', { name: '로그아웃할까요?' })).toBeNull()
    expect(auth.signOut).not.toHaveBeenCalled()
    // 그래도 로그아웃
    fireEvent.click(banner.getByRole('button', { name: '로그아웃' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '로그아웃할까요?' })).getByRole('button', { name: '그래도 로그아웃' }))
    expect(auth.signOut).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: '로그아웃할까요?' })).toBeNull()
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/'))
  })

  it('내려받지 않은 녹음이 없으면(없거나 모두 내려받음) 묻지 않는다', async () => {
    auth.user = { id: 'u1', email: 'alice@example.com', app_metadata: {} }
    room.undownloaded = 0
    show()
    fireEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: '로그아웃' }))
    expect(screen.queryByRole('dialog', { name: '로그아웃할까요?' })).toBeNull()
    expect(auth.signOut).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/'))
  })

  it('로그아웃에 실패하면 그 화면에 남는다', async () => {
    auth.user = { id: 'u1', email: 'alice@example.com', app_metadata: {} }
    auth.signOut.mockRejectedValueOnce(new Error('offline'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    show()
    fireEvent.click(screen.getByRole('button', { name: '로그아웃' }))
    await waitFor(() => expect(error).toHaveBeenCalled())
    expect(screen.getByTestId('where').textContent).toBe('/rooms')
    error.mockRestore()
  })

  it('오디오 설정 버튼이 창을 열고, 창의 닫기가 닫는다', async () => {
    show()
    expect(settingsDialog()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '오디오 설정' }))
    expect(await screen.findByRole('dialog', { name: '오디오 설정' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(settingsDialog()).toBeNull()
  })

  it.each([OPEN_AUDIO_SETTINGS_EVENT, OPEN_LATENCY_MEASURE_EVENT])('합주실이 보내는 %s 이벤트가 창을 연다 — 머리글을 숨긴 화면에서도', async (event) => {
    show(true)
    expect(screen.queryByRole('banner')).toBeNull()
    act(() => void window.dispatchEvent(new Event(event)))
    expect(await screen.findByRole('dialog', { name: '오디오 설정' })).toBeTruthy()
  })
})

describe('Navigation: 합주실이 보내는 이벤트', () => {
  it('지연 측정 열기는 창을 열고 지연 측정 절로 스크롤한다', async () => {
    expect(LATENCY_MEASURE_SECTION_ID).toBe('latency-measure')
    show()
    act(() => void window.dispatchEvent(new Event(OPEN_LATENCY_MEASURE_EVENT)))
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' }))
    expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById(LATENCY_MEASURE_SECTION_ID))
  })

  it('오디오 설정 열기는 창만 열고 스크롤하지 않는다', async () => {
    show()
    act(() => void window.dispatchEvent(new Event(OPEN_AUDIO_SETTINGS_EVENT)))
    expect(await screen.findByRole('dialog', { name: '오디오 설정' })).toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('창이 생기기 전에 화면에서 내려가면 기다리던 스크롤도 멈춘다', async () => {
    const { unmount } = show()
    act(() => void window.dispatchEvent(new Event(OPEN_LATENCY_MEASURE_EVENT)))
    unmount()
    // 내려간 뒤에 그 절이 생겨도(다른 화면의 같은 id) 스크롤하지 않는다
    const section = document.createElement('section')
    section.id = LATENCY_MEASURE_SECTION_ID
    document.body.append(section)
    for (let i = 0; i < 5; i++) await new Promise((resolve) => requestAnimationFrame(resolve))
    section.remove()
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('화면에서 내려가면 두 이벤트를 더 듣지 않는다', () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const { unmount } = show()
    const added = add.mock.calls.filter(([type]) => type === OPEN_LATENCY_MEASURE_EVENT || type === OPEN_AUDIO_SETTINGS_EVENT)
    expect(added.map(([type]) => type).sort()).toEqual([OPEN_AUDIO_SETTINGS_EVENT, OPEN_LATENCY_MEASURE_EVENT].sort())
    unmount()
    for (const [type, listener] of added) expect(remove).toHaveBeenCalledWith(type, listener)
    add.mockRestore()
    remove.mockRestore()
  })
})

describe('Navigation: 좁은 머리글 판정', () => {
  /** 가짜 matchMedia: 폭 900px 이하인지와 그 변화를 알린다 */
  function stubMedia(matches: boolean) {
    const listeners = new Set<() => void>()
    const list = {
      matches,
      addEventListener: (_: string, listener: () => void) => void listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => void listeners.delete(listener),
    }
    const matchMedia = vi.fn(() => list)
    vi.stubGlobal('matchMedia', matchMedia)
    return {
      matchMedia,
      listeners,
      set(next: boolean) {
        list.matches = next
        act(() => listeners.forEach((listener) => listener()))
      },
    }
  }
  beforeEach(() => {
    auth.user = { id: 'u1', email: 'alice@example.com', app_metadata: {} }
  })
  afterEach(() => vi.unstubAllGlobals())

  it('폭 900px 이하이면 주 메뉴·오디오 설정·계정 항목을 메뉴 버튼으로 접고, 넓어지면 줄에 놓는다', async () => {
    const media = stubMedia(true)
    show()
    expect(COMPACT_HEADER_QUERY).toBe('(max-width: 900px)')
    expect(media.matchMedia).toHaveBeenCalledWith(COMPACT_HEADER_QUERY)
    const banner = within(screen.getByRole('banner'))
    expect(banner.getByRole('button', { name: '메뉴' })).toBeTruthy()
    expect(banner.queryByRole('button', { name: '로그아웃' })).toBeNull()
    expect(banner.queryByRole('button', { name: '오디오 설정' })).toBeNull()
    expect(banner.queryByRole('link', { name: '합주실' })).toBeNull()
    // 패널의 항목도 Navigation이 이은 것이다: 오디오 설정 창, 로그아웃
    fireEvent.click(banner.getByRole('button', { name: '메뉴' }))
    fireEvent.click(await banner.findByRole('button', { name: '오디오 설정' }))
    expect(screen.getByRole('button', { name: '메뉴' }).getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(banner.getByRole('button', { name: '메뉴' }))
    fireEvent.click(await banner.findByRole('button', { name: '로그아웃' }))
    expect(auth.signOut).toHaveBeenCalledTimes(1)

    media.set(false)
    expect(banner.queryByRole('button', { name: '메뉴' })).toBeNull()
    expect(banner.getByRole('button', { name: '로그아웃' })).toBeTruthy()
    expect(banner.getByRole('link', { name: '합주실' })).toBeTruthy()

    media.set(true)
    expect(banner.getByRole('button', { name: '메뉴' })).toBeTruthy()
  })

  it('좁은 머리글 패널의 오디오 설정이 창을 연다', async () => {
    stubMedia(true)
    show()
    fireEvent.click(screen.getByRole('button', { name: '메뉴' }))
    fireEvent.click(await screen.findByRole('button', { name: '오디오 설정' }))
    expect(await screen.findByRole('dialog', { name: '오디오 설정' })).toBeTruthy()
  })

  it('화면에서 내려가면 폭 변화를 더 듣지 않는다', () => {
    const media = stubMedia(false)
    const { unmount } = show()
    expect(media.listeners.size).toBe(1)
    unmount()
    expect(media.listeners.size).toBe(0)
  })
})

describe('Navigation: 데스크톱 앱 안', () => {
  afterEach(() => native.app = false)
  it.each([
    [false, 'IndigoMuseWeb'],
    [true, 'IndigoMuse'],
  ])('앱 안(%s)인지에 따라 서비스 이름 옆 "Web" 표시를 넣거나 뺀다', (app, text) => {
    native.app = app
    show()
    expect(within(screen.getByRole('banner')).getByRole('link', { name: /^IndigoMuse/ }).textContent).toBe(text)
  })
})

describe('AppFrame', () => {
  it('뜰 때 새 부품 글꼴을 받기 시작한다', () => {
    vi.mocked(loadUiFonts).mockClear()
    render(<AppFrame header={null}>화면</AppFrame>)
    expect(loadUiFonts).toHaveBeenCalledTimes(1)
  })

  it('머리글 · 본문(main) · 바닥글 순서로 놓는다', () => {
    render(<AppFrame header={<header>머리글</header>}>화면</AppFrame>)
    expect(screen.getByRole('main').textContent).toBe('화면')
    expect(screen.getByRole('contentinfo').textContent).toBe('IndigoMuse · 연주는 데스크톱 앱에서, 관람은 웹에서.')
    const order = [screen.getByRole('banner'), screen.getByRole('main'), screen.getByRole('contentinfo')]
    expect(order.every((el, i) => i === 0 || order[i - 1].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
  })

  it('footer를 끄면 바닥글이 없다(창 전체를 쓰는 화면)', () => {
    render(
      <AppFrame header={null} footer={false}>
        화면
      </AppFrame>,
    )
    expect(screen.queryByRole('contentinfo')).toBeNull()
    expect(screen.getByRole('main')).toBeTruthy()
  })

  it('다른 틀 안에 다시 그리면(미리보기) 본문이 main이 아니다', () => {
    render(
      <AppFrame nested header={null}>
        화면
      </AppFrame>,
    )
    expect(screen.queryByRole('main')).toBeNull()
    expect(screen.getByText('화면')).toBeTruthy()
  })
})
