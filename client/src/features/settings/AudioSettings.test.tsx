// @vitest-environment jsdom
// 오디오 설정 입구: 화면의 조작이 엔진 호출로 이어지는 순서와 인자(측정·취소·보정 해제·진단·합주 중 지터 적용·닫을 때 테스트 종료)
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AudioSettingsContextType } from './AudioSettingsContext'
import { LOOPBACK_REPORT, audioPreview } from './dev/previewState'

const h = vi.hoisted(() => ({
  calls: [] as string[],
  settings: null as unknown,
  engineMeasureLoopback: vi.fn(),
  engineCancelMeasure: vi.fn(async () => undefined),
  engineStats: vi.fn(),
  engineSetJitterProfile: vi.fn(async () => undefined),
  diagExport: vi.fn(async () => 'D:\\band-diag.zip'),
  rememberLoopbackOffset: vi.fn(),
  clearLoopbackOffset: vi.fn(),
  setOffset: vi.fn(async () => undefined),
  storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
}))

vi.mock('../../native/engineApi', async (original) => ({
  ...(await original<typeof import('../../native/engineApi')>()),
  engineMeasureLoopback: h.engineMeasureLoopback,
  engineCancelMeasure: h.engineCancelMeasure,
  engineStats: h.engineStats,
  engineSetJitterProfile: h.engineSetJitterProfile,
  diagExport: h.diagExport,
}))
vi.mock('../../native/loopbackOffsetStore', async (original) => ({
  ...(await original<typeof import('../../native/loopbackOffsetStore')>()),
  rememberLoopbackOffset: h.rememberLoopbackOffset,
  clearLoopbackOffset: h.clearLoopbackOffset,
  tauriLoopbackOffsetDeps: () => ({ listDevices: vi.fn(), stats: vi.fn(), setOffset: h.setOffset, storage: h.storage }),
}))
vi.mock('./AudioSettingsContext', () => ({ useAudioSettings: () => h.settings }))
vi.mock('./DevServerSettings', () => ({ DevServerSettingsSection: () => <p>개발 서버 절</p> }))

import { AudioSettings } from './AudioSettings'

function use(over: Partial<AudioSettingsContextType> = {}) {
  const settings = {
    ...audioPreview('ready').settings,
    startTest: vi.fn(async () => {
      h.calls.push('startTest')
    }),
    stopTest: vi.fn(async () => undefined),
    updateConfig: vi.fn(() => true),
    ...over,
  }
  h.settings = settings
  return settings
}

const measureSection = () => within(document.getElementById('latency-measure')!)
/** 대기 중인 타이머와 그 뒤의 약속을 모두 흘려보낸다 */
const settle = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
  vi.useFakeTimers()
  h.calls = []
  h.engineMeasureLoopback.mockImplementation(async (runs: number) => {
    h.calls.push(`measure(${runs})`)
    return LOOPBACK_REPORT
  })
  h.rememberLoopbackOffset.mockImplementation(async () => {
    h.calls.push('remember')
    return 'device-key'
  })
  h.engineStats.mockResolvedValue({ peers: [], threadPolicy: null })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('틀', () => {
  it('isModal + onClose면 창, 아니면 화면이다. 개발 서버 절은 창에서만 스스로 넣는다', () => {
    use()
    render(<AudioSettings isModal onClose={() => {}} />)
    expect(screen.getByRole('dialog', { name: '오디오 설정' })).toBeTruthy()
    expect(screen.getByText('개발 서버 절')).toBeTruthy()
    cleanup()
    render(
      <AudioSettings>
        <p>덧붙인 절</p>
      </AudioSettings>,
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: '오디오 설정' })).toBeTruthy()
    expect(screen.getByText('덧붙인 절')).toBeTruthy()
    expect(screen.queryByText('개발 서버 절')).toBeNull()
  })

  it('닫을 방법(onClose)이 없으면 isModal이어도 화면으로 그린다', () => {
    use()
    render(<AudioSettings isModal />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: '오디오 설정' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: '프리셋' })).toBeTruthy()
  })

  it('화면에서 빠지면 테스트 모니터를 끈다', () => {
    const settings = use()
    const { unmount } = render(<AudioSettings />)
    expect(settings.stopTest).not.toHaveBeenCalled()
    unmount()
    expect(settings.stopTest).toHaveBeenCalledTimes(1)
  })
})

describe('지연 측정', () => {
  it('테스트가 꺼져 있으면 먼저 켜고 0.6초 기다린 뒤 고른 횟수로 재고, 결과를 장치 구성에 기억한다', async () => {
    const settings = use()
    render(<AudioSettings />)
    fireEvent.change(screen.getByRole('combobox', { name: '반복' }), { target: { value: '5' } })
    fireEvent.click(measureSection().getByRole('button', { name: '측정 실행' }))
    await settle(599)
    expect(h.calls).toEqual(['startTest'])
    expect(measureSection().getByRole('status').textContent).toBe('측정하고 있습니다. 출력에서 짧은 소리가 납니다.')
    await settle(1)
    expect(h.calls).toEqual(['startTest', 'measure(5)', 'remember'])
    expect(h.rememberLoopbackOffset).toHaveBeenCalledWith(settings.config, LOOPBACK_REPORT, expect.stringMatching(/^\d{4}-\d\d-\d\dT/), expect.objectContaining({ setOffset: h.setOffset }))
    expect(measureSection().getByTestId('measure-verdict').textContent).toContain(LOOPBACK_REPORT.message)
    expect(measureSection().getByTestId('measure-metronome').textContent).toContain('이 장치 구성에 저장')
    expect(measureSection().getByRole('button', { name: '측정 실행' })).toBeTruthy()
  })

  it('테스트가 이미 돌고 있으면 기다리지 않고 바로 잰다(기본 8회)', async () => {
    const settings = use({ isTesting: true })
    render(<AudioSettings />)
    fireEvent.click(measureSection().getByRole('button', { name: '측정 실행' }))
    await settle(0)
    expect(settings.startTest).not.toHaveBeenCalled()
    expect(h.calls).toEqual(['measure(8)', 'remember'])
  })

  it('취소는 engine_cancel_measure를 부르고, 엔진이 돌려준 실패를 alert로 보인다', async () => {
    use({ isTesting: true })
    let fail: (reason: string) => void = () => {}
    h.engineMeasureLoopback.mockImplementation(() => new Promise((_, reject) => (fail = reject)))
    render(<AudioSettings />)
    fireEvent.click(measureSection().getByRole('button', { name: '측정 실행' }))
    await settle(0)
    fireEvent.click(measureSection().getByRole('button', { name: '취소' }))
    expect(h.engineCancelMeasure).toHaveBeenCalledTimes(1)
    await act(async () => fail('측정을 취소했습니다'))
    expect(measureSection().getByRole('alert').textContent).toBe('측정을 취소했습니다')
    expect(measureSection().queryByTestId('measure-verdict')).toBeNull()
    expect(h.rememberLoopbackOffset).not.toHaveBeenCalled()
  })

  it('보정 해제: 저장한 값을 지우고 엔진 보정을 null로 돌린다', async () => {
    use({ isTesting: true })
    render(<AudioSettings />)
    fireEvent.click(measureSection().getByRole('button', { name: '측정 실행' }))
    await settle(0)
    fireEvent.click(measureSection().getByRole('button', { name: '보정 해제' }))
    await settle(0)
    expect(h.clearLoopbackOffset).toHaveBeenCalledWith(h.storage, 'device-key')
    expect(h.setOffset).toHaveBeenCalledWith(null)
    expect(measureSection().getByTestId('measure-metronome').textContent).toBe('메트로놈 출력 지연 보정을 해제했습니다.')
  })

  it('저장하지 못한 결과(정상 아님)는 저장했다고 하지 않는다', async () => {
    use({ isTesting: true })
    h.rememberLoopbackOffset.mockResolvedValue(null)
    render(<AudioSettings />)
    fireEvent.click(measureSection().getByRole('button', { name: '측정 실행' }))
    await settle(0)
    expect(measureSection().getByTestId('measure-metronome').textContent).not.toContain('이 장치 구성에 저장')
  })
})

describe('진단 · 합주 중', () => {
  it('진단 내보내기는 diag_export를 부르고 저장 경로를 알린다', async () => {
    use()
    render(<AudioSettings />)
    const region = within(screen.getByRole('region', { name: '진단 내보내기' }))
    fireEvent.click(region.getByRole('button', { name: '진단 내보내기' }))
    await settle(0)
    expect(h.diagExport).toHaveBeenCalledTimes(1)
    expect(region.getByRole('status').textContent).toContain('band-diag.zip')
  })

  it('합주 중: 지터 프로필을 저장하고 0.2초 뒤 마지막 값으로 엔진에 한 번 적용하며, 엔진 통계를 읽어 피어 상태를 보인다', async () => {
    h.engineStats.mockResolvedValue({ peers: [{ peerId: 'a1b2c3d4-peer', bufferMs: 12, targetMs: 10, concealPct: 0, corrTimePct: 0 }], threadPolicy: null })
    const settings = use({ engineInUse: true })
    render(<AudioSettings />)
    await settle(0)
    expect(h.engineStats).toHaveBeenCalledTimes(1)
    expect(within(screen.getByLabelText('피어별 지터 버퍼 상태')).getByText('a1b2c3d4')).toBeTruthy()
    const slider = screen.getByRole('slider', { name: '저지연 ↔ 안정' })
    fireEvent.change(slider, { target: { value: '0.2' } })
    fireEvent.change(slider, { target: { value: '0.4' } })
    expect(settings.updateConfig).toHaveBeenCalledWith({ jitterProfile: 0.2 })
    expect(settings.updateConfig).toHaveBeenLastCalledWith({ jitterProfile: 0.4 })
    await settle(199)
    expect(h.engineSetJitterProfile).not.toHaveBeenCalled()
    await settle(1)
    expect(h.engineSetJitterProfile.mock.calls).toEqual([[0.4]])
  })

  it('합주 중이 아니거나 웹이면 엔진 통계를 읽지 않고 지터 프로필도 바로 적용하지 않는다', async () => {
    use()
    render(<AudioSettings />)
    fireEvent.change(screen.getByRole('slider', { name: '저지연 ↔ 안정' }), { target: { value: '0.6' } })
    await settle(1000)
    cleanup()
    use({ isNativeMode: false, engineInUse: true })
    render(<AudioSettings />)
    await settle(1000)
    expect(h.engineStats).not.toHaveBeenCalled()
    expect(h.engineSetJitterProfile).not.toHaveBeenCalled()
  })
})
