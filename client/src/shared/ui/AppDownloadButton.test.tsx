// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { AppDownloadButton } from './AppDownloadButton'

describe('AppDownloadButton', () => {
  afterEach(cleanup)

  it('주소가 있으면 새 탭으로 여는 링크', () => {
    render(<AppDownloadButton url="https://example.test/app.msi" />)
    const link = screen.getByRole('link', { name: '데스크톱 앱 다운로드' })
    expect(link.getAttribute('href')).toBe('https://example.test/app.msi')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
  })

  it('주소가 없으면 준비 중이라고 적은 꺼진 버튼', () => {
    render(<AppDownloadButton url="" />)
    expect(screen.queryByRole('link')).toBeNull()
    expect((screen.getByRole('button', { name: '다운로드 준비 중' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
