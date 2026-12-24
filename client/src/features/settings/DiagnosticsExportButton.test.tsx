// @vitest-environment jsdom
// 진단 내보내기: 합주실의 작은 버튼과 설정 화면의 절이 같은 훅(useDiagnosticsExport)으로 저장·취소·실패를 알린다
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DiagnosticsSection } from './components/DiagnosticsSection'
import { DiagnosticsExportButton } from './DiagnosticsExportButton'
import { useDiagnosticsExport } from './useDiagnosticsExport'
import { diagStatusText } from '../../native/diagFormat'

/** 설정 화면의 절(AudioSettings가 같은 방식으로 훅을 잇는다) */
function Section({ exportFn }: { exportFn: () => Promise<string | null> }) {
  return <DiagnosticsSection diagnostics={useDiagnosticsExport(exportFn)} />
}

describe('진단 내보내기', () => {
  afterEach(cleanup)

  it('저장 경로를 안내한다', async () => {
    const exportFn = vi.fn().mockResolvedValue('D:\\band-diag-20261111-090807.zip')
    render(<Section exportFn={exportFn} />)
    fireEvent.click(screen.getByRole('button', { name: /진단 내보내기/ }))
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '내보내는 중…' }).disabled).toBe(true)
    expect(await screen.findByText(/band-diag-20261111-090807\.zip/)).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('band-diag-20261111-090807.zip')
    expect(exportFn).toHaveBeenCalledTimes(1)
  })

  it('취소와 에러를 구분한다', async () => {
    render(<DiagnosticsExportButton exportFn={() => Promise.resolve(null)} />)
    fireEvent.click(screen.getByRole('button', { name: '진단 내보내기' }))
    expect((await screen.findByRole('status')).textContent).toBe('저장을 취소했습니다.')
    cleanup()
    render(<Section exportFn={() => Promise.reject('진단 파일 저장 실패: 권한')} />)
    fireEvent.click(screen.getByRole('button'))
    expect((await screen.findByText('내보내기 실패: 진단 파일 저장 실패: 권한')).getAttribute('data-tone')).toBe('bad')
    expect(screen.getByRole('status').textContent).toBe('내보내기 실패: 진단 파일 저장 실패: 권한')
  })

  it('취소 코드로 끝난 내보내기는 빈 실패 줄이 아니라 취소로 보인다 (#346 리뷰 L2)', async () => {
    render(<DiagnosticsExportButton exportFn={() => Promise.reject('measure-cancelled: 측정을 취소했습니다')} />)
    fireEvent.click(screen.getByRole('button', { name: '진단 내보내기' }))
    expect((await screen.findByRole('status')).textContent).toBe('저장을 취소했습니다.')
  })

  it('진행 중·대기 상태에는 문구가 없다', () => {
    expect(diagStatusText({ kind: 'idle' })).toBeNull()
    expect(diagStatusText({ kind: 'busy' })).toBeNull()
  })
})
