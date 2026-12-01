// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { NotFound } from './NotFound'

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}
const show = () =>
  render(
    <MemoryRouter initialEntries={['/no-such-page']}>
      <NotFound />
      <Where />
    </MemoryRouter>,
  )

afterEach(cleanup)

it.each([
  ['홈으로', '/'],
  ['합주실 찾기', '/rooms'],
])('없는 주소: 요청한 주소를 보이고 "%s" 링크는 %s로 간다', (name, to) => {
  show()
  expect(screen.getByRole('heading', { level: 1, name: '페이지를 찾을 수 없습니다' })).toBeTruthy()
  expect(screen.getByRole('region', { name: '페이지를 찾을 수 없습니다' }).textContent).toContain('/no-such-page')
  fireEvent.click(screen.getByRole('link', { name }))
  expect(screen.getByTestId('where').textContent).toBe(to)
})
