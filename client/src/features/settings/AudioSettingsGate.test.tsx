// @vitest-environment jsdom
// 오디오 설정 Provider 입구(AudioSettingsGate, 첫 화면 JS 예산): 웹은 본체를 받지 않고 고정값을, 데스크톱 앱은 미리 받아 둔 본체를
// 첫 그리기부터 그대로 그린다(Suspense 폴백 없음).
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ native: false, implLoads: 0 }))
vi.mock('../../native/engineApi', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isNativeApp: () => h.native,
}))
// 본체 대신: 받았는지 세고, 알아볼 수 있는 값을 넣는다
vi.mock('./AudioSettingsContext', async () => {
  h.implLoads += 1
  const { AudioSettingsContext } = await import('./audioSettingsHook')
  const { WEB_AUDIO_SETTINGS } = await import('./webAudioSettings')
  return {
    AudioSettingsProvider: ({ children }: { children: ReactNode }) => (
      <AudioSettingsContext.Provider value={{ ...WEB_AUDIO_SETTINGS, isNativeMode: true }}>{children}</AudioSettingsContext.Provider>
    ),
  }
})

beforeEach(() => {
  vi.resetModules()
  h.implLoads = 0
})
afterEach(cleanup)

describe('AudioSettingsGate', () => {
  it('웹: 본체를 받지 않고 앱이 아닌 고정값을 바로 넣는다', async () => {
    h.native = false
    const { AudioSettingsProvider } = await import('./AudioSettingsGate')
    const { useAudioSettings: useFresh } = await import('./audioSettingsHook')
    function FreshProbe() {
      const s = useFresh()
      return <p>{s.isNativeMode ? 'native' : 'web'} {s.engineInUse ? 'busy' : 'idle'}</p>
    }
    render(<AudioSettingsProvider><FreshProbe /></AudioSettingsProvider>)
    expect(screen.getByText('web idle')).toBeTruthy()
    expect(h.implLoads).toBe(0)
  })

  it('데스크톱 앱: 미리 받아 둔 본체를 첫 그리기부터 그린다', async () => {
    h.native = true
    const { AudioSettingsProvider, preloadAudioSettingsProvider } = await import('./AudioSettingsGate')
    const { useAudioSettings: useFresh } = await import('./audioSettingsHook')
    function FreshProbe() {
      return <p>{useFresh().isNativeMode ? 'native' : 'web'}</p>
    }
    await preloadAudioSettingsProvider()
    render(<AudioSettingsProvider><FreshProbe /></AudioSettingsProvider>)
    // 기다리지 않고 바로 있다(폴백·깜빡임 없음)
    expect(screen.getByText('native')).toBeTruthy()
    expect(h.implLoads).toBe(1)
  })

  it('데스크톱 앱: 본체를 받지 못하면 알아볼 수 있는 안내를 보이고, 다시 시도하면 이어 그린다', async () => {
    h.native = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // 미리 받기 실패 + 그릴 때 받기 실패, 세 번째(다시 시도)에 받는다
    let attempts = 0
    vi.doMock('./AudioSettingsContext', async () => {
      attempts += 1
      if (attempts <= 2) throw new Error('Failed to fetch dynamically imported module')
      const { AudioSettingsContext } = await import('./audioSettingsHook')
      const { WEB_AUDIO_SETTINGS } = await import('./webAudioSettings')
      return {
        AudioSettingsProvider: ({ children }: { children: ReactNode }) => (
          <AudioSettingsContext.Provider value={{ ...WEB_AUDIO_SETTINGS, isNativeMode: true }}>{children}</AudioSettingsContext.Provider>
        ),
      }
    })
    const { AudioSettingsProvider, AUDIO_SETTINGS_LOAD_FAILED_MESSAGE, preloadAudioSettingsProvider } = await import('./AudioSettingsGate')
    const { useAudioSettings: useFresh } = await import('./audioSettingsHook')
    function FreshProbe() {
      return <p>{useFresh().isNativeMode ? 'native' : 'web'}</p>
    }
    await expect(preloadAudioSettingsProvider()).rejects.toThrow()
    render(<AudioSettingsProvider><FreshProbe /></AudioSettingsProvider>)
    expect(await screen.findByText(AUDIO_SETTINGS_LOAD_FAILED_MESSAGE)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByText('native')).toBeTruthy()
    expect(screen.queryByText(AUDIO_SETTINGS_LOAD_FAILED_MESSAGE)).toBeNull()
  })
})
