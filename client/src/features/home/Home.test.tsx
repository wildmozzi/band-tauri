// @vitest-environment jsdom
// 홈: 어디로 가는지와 로그인 여부에 따라 보이는 것 — 역할·이름으로 찾는다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { Home } from './Home'

const auth = vi.hoisted(() => ({ user: null as { id: string } | null }))
vi.mock('../auth', () => ({ useAuth: () => auth }))
vi.mock('../payment', () => ({ PlanStatus: () => <p>요금제 카드</p> }))

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}
const show = () =>
  render(
    <MemoryRouter initialEntries={['/']}>
      <Home />
      <Where />
    </MemoryRouter>,
  )

beforeEach(() => {
  auth.user = null
})
afterEach(cleanup)

describe('홈', () => {
  it('합주실 열기는 목록으로 간다', () => {
    show()
    expect(screen.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: '합주실 열기' }))
    expect(screen.getByTestId('where').textContent).toBe('/rooms')
  })

  it('데스크톱 앱 내려받기가 합주실 열기 옆에 있다(주소가 없는 빌드에서는 준비 중)', () => {
    show()
    const actions = screen.getByRole('link', { name: '합주실 열기' }).parentElement!
    expect(within(actions).getByRole('button', { name: '다운로드 준비 중' })).toBeTruthy()
  })

  it('사실만 적은 소개: 동시 연주 인원·웹 관람·지원 환경, 핵심 기능 넷, 쓰는 순서 셋', () => {
    show()
    expect(within(screen.getByRole('list', { name: '한눈에 보기' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '최대 6명동시 연주 (데스크톱 앱)',
      '웹 관람설치 없이 듣기 · 채팅',
      'WindowsWASAPI 저지연(독점 모드) · ASIO 예정',
    ])
    const features = within(screen.getByRole('region', { name: '핵심 기능' }))
    expect(features.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['데스크톱 앱 합주', '웹 관람', '커뮤니티 피드', '녹음 · 믹스 랩'])
    const how = within(screen.getByRole('region', { name: '연주는 데스크톱, 관람은 웹' }))
    expect(how.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['1. 합주실 찾기', '2. 데스크톱 앱으로 연주', '3. 웹에서 관람'])
  })

  it('내 플랜 상태는 로그인했을 때만 보인다', () => {
    const { unmount } = show()
    expect(screen.queryByRole('region', { name: '내 플랜 상태' })).toBeNull()
    unmount()
    auth.user = { id: 'u1' }
    show()
    expect(within(screen.getByRole('region', { name: '내 플랜 상태' })).getByText('요금제 카드')).toBeTruthy()
  })
})
