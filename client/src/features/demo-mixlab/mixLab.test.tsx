// @vitest-environment jsdom
// Mix Lab: 균형 점수 공식·프리셋 덮기·팬 표시(순수 함수), 화면에서 슬라이더·프리셋이 값과 점수를 바꾸는지
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MixLab } from './MixLab'
import { applyPreset, INITIAL_TRACKS, MIX_PRESETS, mixInsights, panLabel } from './mixLogic'

afterEach(cleanup)

describe('mixLogic', () => {
  it('처음 트랙의 평균 볼륨·팬 폭·FX와 균형 점수', () => {
    // 볼륨 (68+72+64+58)/4 = 65.5, 팬 (18+8+12+6)/4 = 11, FX (22+35+12+18)/4 = 21.75
    // 점수 round((65.5*0.5 + (50-|25-11|)*0.8 + 21.75*0.3) / 2) = round((32.75 + 28.8 + 6.525) / 2) = 34
    expect(mixInsights(INITIAL_TRACKS)).toEqual({ avgVolume: 66, spread: 11, fx: 22, quality: 34 })
  })

  it('프리셋은 정한 값만 덮고 나머지 값·트랙은 그대로', () => {
    const dreamy = MIX_PRESETS.find((p) => p.id === 'dreamy')!
    const [guitar, keys] = applyPreset(INITIAL_TRACKS, dreamy)
    expect(guitar).toEqual({ ...INITIAL_TRACKS[0], fx: 48 })
    expect(keys).toEqual({ ...INITIAL_TRACKS[1], fx: 58, pan: 18 })
    const none = applyPreset(INITIAL_TRACKS, { id: 'x', name: 'x', description: '', values: {} })
    expect(none).toEqual(INITIAL_TRACKS)
  })

  it('팬 표시: 오른쪽 +nR, 왼쪽 -nL, 가운데 C', () => {
    expect([panLabel(12), panLabel(-6), panLabel(0)]).toEqual(['+12R', '-6L', 'C'])
  })
})

describe('MixLab 화면', () => {
  const track = (name: string) => screen.getByRole('article', { name })
  const preset = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })

  it('처음: 첫 프리셋이 골라져 있지만 값은 처음 트랙 그대로, 트랙마다 볼륨·팬·FX 슬라이더와 값', () => {
    render(<MixLab />)
    expect(screen.getByRole('heading', { level: 1, name: 'Mix Lab' })).toBeTruthy()
    expect(screen.getByText('Balance Score · 34')).toBeTruthy()
    expect(screen.getByText('Avg Vol 66% · Spread 11% · FX 22%')).toBeTruthy()
    expect(preset('Wide Room').getAttribute('aria-pressed')).toBe('true')
    expect(preset('Tight Pocket').getAttribute('aria-pressed')).toBe('false')
    expect(screen.getAllByRole('article')).toHaveLength(4)
    const guitar = track('Guitar Glide')
    expect(within(guitar).getByText('Rhythm')).toBeTruthy()
    expect(within(guitar).getByText('68%')).toBeTruthy()
    expect((within(guitar).getByRole('slider', { name: 'Guitar Glide 볼륨' }) as HTMLInputElement).value).toBe('68')
    const pan = within(guitar).getByRole('slider', { name: 'Guitar Glide 팬 (-L / +R)' }) as HTMLInputElement
    expect([pan.min, pan.max, pan.value, pan.getAttribute('aria-valuetext')]).toEqual(['-50', '50', '-18', '-18L'])
    expect(within(guitar).getByText('-18L')).toBeTruthy()
    expect((within(guitar).getByRole('slider', { name: 'Guitar Glide FX Send' }) as HTMLInputElement).value).toBe('22')
  })

  it('슬라이더를 옮기면 그 트랙의 값과 점수가 바뀐다', () => {
    render(<MixLab />)
    const guitar = track('Guitar Glide')
    fireEvent.change(within(guitar).getByRole('slider', { name: 'Guitar Glide 볼륨' }), { target: { value: '100' } })
    expect(within(guitar).getAllByText('100')).toHaveLength(1)
    expect(within(guitar).getByText('100%')).toBeTruthy()
    fireEvent.change(within(guitar).getByRole('slider', { name: 'Guitar Glide 팬 (-L / +R)' }), { target: { value: '0' } })
    expect(within(guitar).getByText('C')).toBeTruthy()
    const expected = mixInsights(INITIAL_TRACKS.map((t) => (t.id === 'trk1' ? { ...t, volume: 100, pan: 0 } : t)))
    expect(screen.getByText(`Balance Score · ${expected.quality}`)).toBeTruthy()
    expect(within(track('Velvet Keys')).getByText('72%')).toBeTruthy()
  })

  it('프리셋을 누르면 고른 것이 바뀌고 그 값이 트랙에 덮인다', () => {
    render(<MixLab />)
    fireEvent.click(preset('Tight Pocket'))
    expect(preset('Tight Pocket').getAttribute('aria-pressed')).toBe('true')
    expect(preset('Wide Room').getAttribute('aria-pressed')).toBe('false')
    expect(within(track('Pocket Drums')).getByText('76%')).toBeTruthy()
    expect(within(track('Pocket Drums')).getByText('+2R')).toBeTruthy()
    expect(within(track('Velvet Keys')).getByText('18')).toBeTruthy() // fx
    const tight = applyPreset(INITIAL_TRACKS, MIX_PRESETS[1])
    expect(screen.getByText(`Balance Score · ${mixInsights(tight).quality}`)).toBeTruthy()
  })
})
