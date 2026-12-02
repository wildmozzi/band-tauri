// @vitest-environment jsdom
// 오디오 설정의 모양: 조작마다 어떤 설정 변경·동작으로 이어지는지, 언제 꺼지는지를 이름·역할로 고정한다(엔진은 가짜)
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Profiler } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EngineConfig } from '../../../native/engineApi'
import { DEFAULT_ENGINE_CONFIG } from '../../../native/engineConfig'
import type { AudioSettingsContextType } from '../AudioSettingsContext'
import { LOOPBACK_REPORT, audioPreview, fakeDiagnostics, type AudioPreviewState } from '../dev/previewState'
import { enginePoll } from '../testing/enginePoll'
import { TestStatsStore } from '../testStatsStore'
import { AudioSettingsView, type AudioSettingsViewProps } from './AudioSettingsView'

afterEach(cleanup)

const CONFIG: EngineConfig = { ...DEFAULT_ENGINE_CONFIG }

function setup(settings: Partial<AudioSettingsContextType> = {}, props: Partial<AudioSettingsViewProps> = {}, state: AudioPreviewState = 'ready') {
  const updateConfig = vi.fn(() => true)
  const preview = audioPreview(state)
  // 기본 상태는 엔진 기본 설정(WASAPI 공유)에서 시작한다. 다른 상태는 미리보기 값 그대로
  const all = { ...preview.settings, ...(state === 'ready' ? { config: CONFIG } : {}), updateConfig, ...settings }
  const view = { ...preview, settings: all, ...props }
  const utils = render(<AudioSettingsView layout="dialog" onClose={() => {}} {...view} />)
  return { updateConfig, settings: all, ...utils }
}

const select = (name: string) => screen.getByRole<HTMLSelectElement>('combobox', { name })
const choose = (name: string, value: string) => fireEvent.change(select(name), { target: { value } })
const options = (name: string) => Array.from(select(name).options).map((o) => [o.value, o.textContent, o.disabled])

describe('틀과 상태', () => {
  it('창: 이름이 "오디오 설정"인 대화상자이고, 완료·닫기가 onClose를 부른다', () => {
    const onClose = vi.fn()
    setup({}, { onClose })
    const dialog = screen.getByRole('dialog', { name: '오디오 설정' })
    fireEvent.click(within(dialog).getByRole('button', { name: '완료' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('화면: 대화상자가 아니고 h1 아래 절 제목이 h2다. onClose가 없으면 완료 버튼도 없다', () => {
    setup({}, { layout: 'page', onClose: undefined })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: '오디오 설정' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: '프리셋' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '완료' })).toBeNull()
  })

  it('절이 정해진 순서로 이어지고 저마다 제목으로 이름 붙은 구획이다', () => {
    setup()
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-labelledby') && within(r).getAllByRole('heading')[0].textContent)).toEqual([
      '프리셋',
      '입력',
      '출력',
      '엔진',
      '지터 버퍼',
      '고급',
      '테스트 모니터',
      '지연 측정 (하드웨어 루프백)',
      '진단 내보내기',
    ])
    expect(document.getElementById('latency-measure')?.tagName).toBe('SECTION')
  })

  it('웹: 앱 전용 안내와 닫기(하나)만 있고 설정·진단은 없다', () => {
    const onClose = vi.fn()
    setup({ isNativeMode: false }, { onClose })
    expect(screen.getByRole('heading', { name: '데스크톱 앱 전용 기능' })).toBeTruthy()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByRole('button', { name: /진단 내보내기/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { name: '데스크톱 앱 전용 기능' }).tagName).toBe('H3')
  })

  // 설정 화면의 앱 업데이트·개발 서버 절은 오디오 설정이 어떤 상태든 보여야 한다(PR #279 리뷰 M-1)
  it.each([
    ['웹', { isNativeMode: false }],
    ['장치 찾는 중', { isLoading: true }],
    ['장치 검색 실패', { error: '장치를 열 수 없습니다' }],
    ['준비됨', {}],
  ] as const)('화면(%s): 덧붙인 절이 보인다', (_name, settings) => {
    setup(settings, { layout: 'page', onClose: undefined, children: <section aria-label="앱 업데이트">업데이트 확인</section> })
    expect(screen.getByRole('region', { name: '앱 업데이트' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: '오디오 설정' })).toBeTruthy()
  })

  it.each([
    ['웹', { isNativeMode: false }, false],
    ['장치 찾는 중', { isLoading: true }, false],
    ['장치 검색 실패', { error: '장치를 열 수 없습니다' }, false],
    ['준비됨', {}, true],
  ] as const)('창(%s): 덧붙인 절은 준비된 뒤에만 보인다', (_name, settings, shown) => {
    setup(settings, { children: <section aria-label="개발 서버">주소</section> })
    expect(screen.queryByRole('region', { name: '개발 서버' }) !== null).toBe(shown)
  })

  it('화면의 웹 안내 제목은 h1 바로 아래 단계(h2)다', () => {
    setup({ isNativeMode: false }, { layout: 'page', onClose: undefined })
    expect(screen.getByRole('heading', { name: '데스크톱 앱 전용 기능' }).tagName).toBe('H2')
    expect(screen.queryByRole('button', { name: '닫기' })).toBeNull()
  })

  it('장치를 찾는 중이면 status로 알리고 설정은 그리지 않는다', () => {
    setup({ isLoading: true })
    expect(screen.getByRole('status').textContent).toBe('오디오 장치를 검색하는 중...')
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('장치 검색 실패: alert로 이유를 알리고 다시 시도가 refreshDevices를 부른다', () => {
    const refreshDevices = vi.fn(() => Promise.resolve())
    setup({ error: '장치를 열 수 없습니다', refreshDevices })
    expect(screen.getByRole('alert').textContent).toContain('오디오 장치 검색 실패 — 장치를 열 수 없습니다')
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(refreshDevices).toHaveBeenCalledTimes(1)
  })

  it('변환 안내·기본 장치 대체 안내(status)·저장 상태·설정 문제를 보인다', () => {
    setup({
      migrated: true,
      fallbackNotice: '이번에는 기본 장치로 시작합니다.',
      isSaving: true,
      issues: [{ field: 'bufferSize', message: '버퍼 크기는 32~2048 사이여야 합니다.' }],
    })
    expect(screen.getByText(/이전 버전의 오디오 설정을 새 엔진 형식으로 변환했습니다/)).toBeTruthy()
    const notice = screen.getByTestId('driver-notice')
    expect(notice.getAttribute('role')).toBe('status')
    expect(notice.textContent).toBe('이번에는 기본 장치로 시작합니다.')
    expect(screen.getByText('저장 중...')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: '설정 확인 필요' })).getByRole('listitem').textContent).toBe('버퍼 크기는 32~2048 사이여야 합니다.')
  })

  it('저장 중이 아니면 자동 저장 안내, 다시 시작 안내는 늘 있다', () => {
    setup()
    expect(screen.getByText('설정은 자동으로 저장됩니다')).toBeTruthy()
    expect(screen.getByText('※ 합주 중 바꾼 설정은 연주를 다시 시작하면 적용됩니다')).toBeTruthy()
    expect(screen.queryByTestId('driver-notice')).toBeNull()
    expect(screen.queryByRole('region', { name: '설정 확인 필요' })).toBeNull()
  })
})

describe('프리셋 · 독점 모드 안내', () => {
  it('프리셋 버튼은 applyPreset(id)를 부르고 고른 것이 눌린 상태다', () => {
    const applyPreset = vi.fn()
    setup({ applyPreset, selectedPreset: 'balanced' })
    const region = within(screen.getByRole('region', { name: '프리셋' }))
    const buttons = region.getAllByRole('button')
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false'])
    buttons.forEach((b) => fireEvent.click(b))
    expect(applyPreset.mock.calls).toEqual([['ultraLow'], ['balanced'], ['stable']])
    expect(region.getByText('사용자 정의').closest('li')?.getAttribute('aria-current')).toBeNull()
  })

  it('어느 프리셋과도 다르면 "사용자 정의"가 지금 것으로 표시되고 누를 수 없다', () => {
    setup({ selectedPreset: null })
    const region = within(screen.getByRole('region', { name: '프리셋' }))
    expect(region.getAllByRole('button').map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false'])
    expect(region.getByText('사용자 정의').closest('li')?.getAttribute('aria-current')).toBe('true')
    expect(region.queryByRole('button', { name: /사용자 정의/ })).toBeNull()
  })

  it('공유 모드: note로 권하고 버튼이 입력·출력을 한 번에 독점으로 바꾼다', () => {
    const { updateConfig } = setup()
    const hint = screen.getByTestId('exclusive-hint')
    expect(hint.getAttribute('role')).toBe('note')
    expect(hint.textContent).toContain('지금은 WASAPI 공유 모드입니다.')
    fireEvent.click(within(hint).getByRole('button', { name: 'WASAPI 독점으로 바꾸기' }))
    expect(updateConfig.mock.calls).toEqual([[{ inputDriver: 'wasapiExclusive', outputDriver: 'wasapiExclusive' }]])
  })

  it('한쪽이 ASIO면 바꾸기 버튼이 없고, 독점이면 강조 없는 안내, 독점이 없는 배포본이면 안내가 없다', () => {
    setup({ supportedDrivers: ['wasapiShared', 'wasapiExclusive', 'asio'], config: { ...CONFIG, inputDriver: 'asio' } })
    expect(within(screen.getByTestId('exclusive-hint')).queryByRole('button')).toBeNull()
    cleanup()
    setup({ config: { ...CONFIG, inputDriver: 'wasapiExclusive', outputDriver: 'wasapiExclusive' } })
    expect(screen.getByTestId('exclusive-hint').getAttribute('role')).toBeNull()
    expect(screen.getByTestId('exclusive-hint').textContent).toContain('WASAPI 독점 모드(권장)입니다.')
    cleanup()
    setup({ supportedDrivers: ['wasapiShared'] })
    expect(screen.queryByTestId('exclusive-hint')).toBeNull()
  })
})

describe('입력 · 출력', () => {
  it('드라이버를 고르면 그 방향만 바꾼다. 이 배포본에 없는 드라이버는 꺼져 있고 이유가 보인다', () => {
    const { updateConfig } = setup()
    expect(select('입력 드라이버').id).toBe('input-driver')
    expect(select('출력 드라이버').id).toBe('output-driver')
    const asio = options('입력 드라이버').find(([value]) => value === 'asio')
    expect(asio?.[1]).toContain('(이 배포본에 없음)')
    expect(asio?.[2]).toBe(true)
    expect(screen.getAllByTestId('driver-unsupported').length).toBeGreaterThan(0)
    choose('입력 드라이버', 'wasapiExclusive')
    choose('출력 드라이버', 'wasapiExclusive')
    expect(updateConfig.mock.calls).toEqual([[{ inputDriver: 'wasapiExclusive' }], [{ outputDriver: 'wasapiExclusive' }]])
  })

  it('엔진이 지원 드라이버를 알려 주지 않으면(옛 엔진) 모두 고를 수 있고 이유 줄이 없다', () => {
    setup({ supportedDrivers: null })
    expect(options('입력 드라이버').every(([, , disabled]) => !disabled)).toBe(true)
    expect(screen.queryByTestId('driver-unsupported')).toBeNull()
  })

  it('장치를 고르면 id를, "기본 장치"를 고르면 null을 저장한다', () => {
    const { updateConfig } = setup({ config: { ...CONFIG, outputDevice: 'out-speaker' } })
    expect(select('입력 장치').id).toBe('input-device')
    expect(select('출력 장치').id).toBe('output-device')
    expect(options('입력 장치')).toEqual([
      ['', '기본 장치', false],
      ['in-scarlett', 'Scarlett Solo USB (2ch) · 기본', false],
      ['in-mic', '마이크 배열 (Realtek Audio) (2ch)', false],
    ])
    expect(options('출력 장치').map(([, text]) => text)).toEqual(['기본 장치', 'Scarlett Solo USB · 기본', '스피커 (Realtek Audio)'])
    expect(select('출력 장치').value).toBe('out-speaker')
    choose('입력 장치', 'in-mic')
    choose('출력 장치', '')
    expect(updateConfig.mock.calls).toEqual([[{ inputDevice: 'in-mic' }], [{ outputDevice: null }]])
  })

  it('입력 장치에서 "기본 장치"를 고르면 빈 문자열이 아니라 null을 저장한다', () => {
    const { updateConfig } = setup({ config: { ...CONFIG, inputDevice: 'in-mic' } })
    expect(select('입력 장치').value).toBe('in-mic')
    choose('입력 장치', '')
    expect(updateConfig.mock.calls).toEqual([[{ inputDevice: null }]])
  })

  it('독점으로 바꿀 수 없는 안내에는 버튼 자리도 없다', () => {
    setup({ config: { ...CONFIG, inputDriver: 'asio' } })
    expect(within(screen.getByTestId('exclusive-hint')).queryByRole('button')).toBeNull()
    expect(screen.getByTestId('exclusive-hint').querySelector('[class*="actions"]')).toBeNull()
  })

  it('저장된 장치가 이 PC에 없으면 선택지에 그대로 남아 골라져 있다', () => {
    setup({}, {}, 'device-missing')
    const missing = select('입력 장치').selectedOptions[0]
    expect(missing.value).toBe('wasapi:in:Focusrite USB Audio')
    expect(missing.textContent).toMatch(/^\(이 PC에 없음\) .* — 기본 장치 사용$/)
  })

  it('찾은 입력 장치가 없으면 알리고, ASIO 둘이면 같은 장치 안내, 새로고침은 refreshDevices', () => {
    const refreshDevices = vi.fn(() => Promise.resolve())
    setup({ inputDevices: [], refreshDevices, supportedDrivers: null, config: { ...CONFIG, inputDriver: 'asio', outputDriver: 'asio' } })
    expect(screen.getByText('이 드라이버로 찾은 입력 장치가 없습니다.')).toBeTruthy()
    expect(screen.getByText('ASIO는 입력과 출력을 같은 장치(드라이버)로 엽니다.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '장치 새로고침' }))
    expect(refreshDevices).toHaveBeenCalledTimes(1)
  })

  it('이 PC에만 저장된다는 안내가 있다', () => {
    setup()
    expect(screen.getByTestId('device-local-note').textContent).toContain('이 PC에만 저장됩니다')
  })
})

describe('엔진', () => {
  it('버퍼·프레임·코덱·채널·리샘플러를 고르면 그 값 하나만 바꾼다', () => {
    const { updateConfig } = setup()
    expect(select('장치 버퍼').selectedOptions[0].textContent).toBe('128 samples (~2.7ms)')
    choose('장치 버퍼', '256')
    choose('네트워크 프레임', '10')
    choose('코덱', 'pcm16')
    choose('채널', '2')
    choose('리샘플러 품질', 'highQuality')
    expect(updateConfig.mock.calls).toEqual([[{ bufferSize: 256 }], [{ frameMs: 10 }], [{ codec: 'pcm16' }], [{ channels: 2 }], [{ resampleQuality: 'highQuality' }]])
  })

  it('패킷 한도를 넘는 조합은 꺼져 있고 이유가 붙는다', () => {
    setup({ config: { ...CONFIG, codec: 'pcm16', channels: 2, frameMs: 5 } })
    expect(options('네트워크 프레임')).toEqual([
      ['2.5', '2.5ms', false],
      ['5', '5ms', false],
      ['10', '10ms (이 코덱/채널에서 불가)', true],
    ])
    expect(screen.getByTestId('payload-hint').textContent).toMatch(/^패킷 페이로드 약 \d+B \/ 최대 1200B · PCM16 스테레오는 프레임 5ms 이하만 가능$/)
    cleanup()
    setup({ config: { ...CONFIG, frameMs: 10 } })
    expect(options('코덱')).toEqual([
      ['opus', 'Opus (압축, 대역폭 적음)', false],
      ['pcm16', 'PCM16 (비압축, 코덱 지연 없음)', false],
    ])
    expect(options('채널')).toEqual([
      ['1', '모노', false],
      ['2', '스테레오', false],
    ])
    expect(screen.getByTestId('payload-hint').getAttribute('data-tone')).toBe('sub')
  })

  it('한도를 넘게 되는 코덱·스테레오는 꺼져 있고 이유가 붙는다', () => {
    // Opus 스테레오 10ms: PCM16으로 바꾸면 1920B
    setup({ config: { ...CONFIG, codec: 'opus', channels: 2, frameMs: 10 } })
    expect(options('코덱')).toEqual([
      ['opus', 'Opus (압축, 대역폭 적음)', false],
      ['pcm16', 'PCM16 (비압축, 코덱 지연 없음) — 현재 프레임에서 불가', true],
    ])
    expect(options('채널')[1]).toEqual(['2', '스테레오', false])
    cleanup()
    // PCM16 모노 10ms(960B): 스테레오로 바꾸면 1920B
    setup({ config: { ...CONFIG, codec: 'pcm16', channels: 1, frameMs: 10 } })
    expect(options('채널')).toEqual([
      ['1', '모노', false],
      ['2', '스테레오 — 현재 코덱/프레임에서 불가', true],
    ])
    expect(options('코덱')[1]).toEqual(['pcm16', 'PCM16 (비압축, 코덱 지연 없음)', false])
    cleanup()
    // Opus 비트레이트가 한도를 넘게 큰 설정: Opus로 돌아갈 수 없다
    setup({ config: { ...CONFIG, codec: 'pcm16', channels: 1, frameMs: 10, opusBitrate: 1_200_000 } })
    expect(options('코덱')[0]).toEqual(['opus', 'Opus (압축, 대역폭 적음)', true])
  })

  it('테스트 중에는 엔진이 보고한 리샘플러 품질로 안내한다(끄면 설정에서 예상한 값)', () => {
    const store = new TestStatsStore()
    store.set(enginePoll(0, { resampler: { quality: 'lowLatency', inDelayMs: 0.3, outDelayMs: 0 } }))
    const device = { ...audioPreview('ready').settings.inputDevices[0], sampleRates: [44100] }
    const settings = { selectedInputDevice: device, testStats: store }
    setup({ ...settings, isTesting: true })
    expect(screen.getByTestId('resample-quality-hint').textContent).toContain('자동: 지금 프리셋에서는 저지연')
    cleanup()
    setup({ ...settings, isTesting: false })
    expect(screen.getByTestId('resample-quality-hint').textContent).toContain('자동: 지금 프리셋에서는 고음질')
  })

  it('모노: 입력 채널 하나를 고른다', () => {
    const { updateConfig } = setup()
    expect(options('입력 채널').map(([, text]) => text)).toEqual(['Ch1', 'Ch2'])
    choose('입력 채널', '1')
    expect(updateConfig.mock.calls).toEqual([[{ inputChannels: [1] }]])
  })

  it('스테레오: 왼쪽·오른쪽을 따로 고르고 다른 쪽은 그대로다', () => {
    const { updateConfig } = setup({ config: { ...CONFIG, channels: 2, inputChannels: [0, 1] } })
    expect(screen.queryByRole('combobox', { name: '입력 채널' })).toBeNull()
    expect(within(screen.getByRole('group', { name: '입력 채널 (L / R)' })).getAllByRole('combobox')).toHaveLength(2)
    choose('왼쪽 입력 채널', '1')
    choose('오른쪽 입력 채널', '0')
    expect(updateConfig.mock.calls).toEqual([[{ inputChannels: [1, 1] }], [{ inputChannels: [0, 0] }]])
  })

  it('2.5ms 프레임에 큰 버퍼면 안내가 뜨고, 리샘플러 안내는 늘 있다', () => {
    setup({ config: { ...CONFIG, frameMs: 2.5, bufferSize: 256 } })
    expect(screen.getByTestId('buffer-frame-hint').textContent).not.toBe('')
    expect(screen.getByTestId('resample-quality-hint').textContent).not.toBe('')
    cleanup()
    setup()
    expect(screen.queryByTestId('buffer-frame-hint')).toBeNull()
  })
})

describe('지터 버퍼', () => {
  const slider = () => screen.getByRole<HTMLInputElement>('slider', { name: '저지연 ↔ 안정' })

  it('슬라이더는 프로필을 저장만 하고, 합주 중이 아니면 엔진에 바로 적용하지 않는다', () => {
    const applyJitterProfile = vi.fn()
    const { updateConfig } = setup({}, { applyJitterProfile })
    expect([slider().min, slider().max, slider().step]).toEqual(['0', '1', '0.05'])
    fireEvent.change(slider(), { target: { value: '0.8' } })
    expect(updateConfig.mock.calls).toEqual([[{ jitterProfile: 0.8 }]])
    expect(applyJitterProfile).not.toHaveBeenCalled()
    expect(screen.queryByText('연결된 피어가 없습니다.')).toBeNull()
  })

  it('합주 중이면 저장한 뒤 같은 값으로 바로 적용하고, 피어별 버퍼 상태를 보인다', () => {
    const applyJitterProfile = vi.fn()
    const { updateConfig } = setup({ engineInUse: true }, { applyJitterProfile }, 'in-room')
    fireEvent.change(slider(), { target: { value: '0.25' } })
    expect(updateConfig.mock.calls).toEqual([[{ jitterProfile: 0.25 }]])
    expect(applyJitterProfile.mock.calls).toEqual([[0.25]])
    expect(updateConfig.mock.invocationCallOrder[0]).toBeLessThan(applyJitterProfile.mock.invocationCallOrder[0])
    const peers = within(screen.getByLabelText('피어별 지터 버퍼 상태'))
    expect(peers.getByText('a1b2c3d4').nextElementSibling?.textContent).toBe('버퍼 12.4ms / 목표 10.0ms · 은닉 0.3% · 보정 2%')
  })

  it('합주 중인데 피어가 없으면 그렇게 알린다', () => {
    setup({ engineInUse: true }, { liveStats: { peers: [] } })
    expect(screen.getByText('연결된 피어가 없습니다.')).toBeTruthy()
  })

  it('최소·최대는 5ms씩 움직이고 범위 안의 값을 저장한다', () => {
    const { updateConfig } = setup()
    const min = screen.getByRole<HTMLInputElement>('spinbutton', { name: '지터 버퍼 최소 (0 = 자동)' })
    const max = screen.getByRole<HTMLInputElement>('spinbutton', { name: '지터 버퍼 최대' })
    expect([min.min, min.max, min.step, min.value]).toEqual(['0', '500', '5', '0'])
    expect([max.min, max.max, max.step, max.value]).toEqual(['10', '500', '5', '80'])
    fireEvent.change(min, { target: { value: '20' } })
    fireEvent.change(max, { target: { value: '120' } })
    expect(updateConfig.mock.calls).toEqual([[{ jitterMinMs: 20 }], [{ jitterMaxMs: 120 }]])
  })

  it('저장된 최대가 없으면 80ms로 보인다', () => {
    setup({ config: { ...CONFIG, jitterMaxMs: undefined } })
    expect(screen.getByRole<HTMLInputElement>('spinbutton', { name: '지터 버퍼 최대' }).value).toBe('80')
  })
})

describe('고급: 스레드 정책', () => {
  const policy = { highQos: true, preferPCores: false }

  it('절전 끄기 스위치는 그 값만 바꾼 정책을 저장한다', () => {
    const { updateConfig } = setup({ config: { ...CONFIG, threadPolicy: policy } })
    const section = within(screen.getByTestId('thread-policy-section'))
    const highQos = section.getByRole<HTMLInputElement>('switch')
    expect(highQos.checked).toBe(true)
    expect(highQos.getAttribute('aria-describedby')).toContain('thread-policy-highQos-status')
    fireEvent.click(highQos)
    expect(updateConfig.mock.calls).toEqual([[{ threadPolicy: { highQos: false, preferPCores: false } }]])
  })

  it('P 코어 정책은 실험적이라 표시하고, 고르면 그 방식의 정책을 저장한다', () => {
    const { updateConfig } = setup({ config: { ...CONFIG, threadPolicy: policy } })
    const section = within(screen.getByTestId('thread-policy-section'))
    expect(section.getByText('실험적')).toBeTruthy()
    const mode = section.getByRole<HTMLSelectElement>('combobox')
    expect(mode.id).toBe('thread-policy-preferPCores')
    expect(mode.value).toBe('off')
    expect(mode.getAttribute('aria-describedby')).toContain('thread-policy-preferPCores-status')
    fireEvent.change(mode, { target: { value: 'pin' } })
    fireEvent.change(mode, { target: { value: 'adaptive' } })
    expect(updateConfig.mock.calls).toEqual([
      [{ threadPolicy: { highQos: true, preferPCores: true } }],
      [{ threadPolicy: { highQos: true, preferPCores: false, pCoreMode: 'adaptive' } }],
    ])
    expect(screen.getByTestId('thread-policy-preferPCores-mode').textContent).not.toBe('')
  })

  it('적용 결과 줄은 바뀌면 읽어 주는 자리이고, 돌고 있는 엔진의 결과를 보인다', () => {
    setup({}, {}, 'testing')
    const status = screen.getByTestId('thread-policy-highQos-status')
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(status.getAttribute('data-tone')).toBe('ok')
    expect(status.textContent).not.toBe('')
    expect(screen.getByTestId('thread-policy-preferPCores-status').textContent).toBe('')
  })
})

describe('테스트 모니터', () => {
  const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })

  it('시작·끄기 버튼이 startTest / stopTest를 부른다', () => {
    const startTest = vi.fn(() => Promise.resolve())
    const stopTest = vi.fn(() => Promise.resolve())
    setup({ startTest, stopTest })
    fireEvent.click(button('테스트 시작'))
    expect(startTest).toHaveBeenCalledTimes(1)
    cleanup()
    setup({ startTest, stopTest }, {}, 'testing')
    fireEvent.click(button('테스트 중 (끄기)'))
    expect(stopTest).toHaveBeenCalledTimes(1)
    expect(startTest).toHaveBeenCalledTimes(1)
  })

  it('합주 중이면 꺼져 있고 이유를 알린다. 설정에 문제가 있으면 시작은 못 하지만 끄기는 된다', () => {
    setup({ engineInUse: true })
    expect(button('테스트 시작').disabled).toBe(true)
    expect(screen.getByText('합주 중에는 테스트할 수 없습니다.')).toBeTruthy()
    cleanup()
    const issues = [{ field: 'bufferSize' as const, message: '문제' }]
    setup({ issues })
    expect(button('테스트 시작').disabled).toBe(true)
    cleanup()
    setup({ issues, isTesting: true })
    expect(button('테스트 중 (끄기)').disabled).toBe(false)
  })

  it('실패는 alert로 알린다', () => {
    setup({ testError: '장치를 열 수 없습니다' })
    expect(screen.getByRole('alert').textContent).toBe('장치를 열 수 없습니다')
  })

  it('테스트 중에만 지연·장치·리샘플러·xrun을 보인다', () => {
    setup()
    expect(screen.queryByText('로컬 처리 지연')).toBeNull()
    cleanup()
    setup({}, {}, 'testing')
    expect(screen.getByText('로컬 처리 지연').nextElementSibling?.textContent).toBe('10.3ms')
    expect(screen.getByText('xrun').nextElementSibling?.textContent).toBe('0')
  })

  it('레벨 막대는 다시 그리지 않고 저장소에서 바로 받아 그린다. 90%를 넘으면 클립 표시', () => {
    const store = new TestStatsStore()
    let renders = 0
    const Probe = () => {
      renders += 1
      return null
    }
    setup({ isTesting: true, testStats: store }, { children: <Probe /> })
    const input = screen.getByRole('meter', { name: '입력 레벨' })
    const output = screen.getByRole('meter', { name: '출력 레벨' })
    const before = renders
    act(() => store.set({ running: true, sampleRate: 48000, deviceBuffer: 128, inputLevel: 0.5, outputLevel: 0.95, xruns: 0, estLatencyMs: 10, peers: [] }))
    expect(input.getAttribute('aria-valuenow')).toBe('50')
    expect(output.getAttribute('aria-valuenow')).toBe('95')
    expect(input.querySelector('[data-clip]')).toBeNull()
    expect(output.querySelector('[data-clip]')).not.toBeNull()
    act(() => store.set({ running: true, sampleRate: 48000, deviceBuffer: 128, inputLevel: 0.7, outputLevel: 0.2, xruns: 0, estLatencyMs: 10, peers: [] }))
    expect(input.getAttribute('aria-valuenow')).toBe('70')
    expect(output.querySelector('[data-clip]')).toBeNull()
    expect(renders).toBe(before)
  })

  it('클립 표시는 90% 초과만이다(90%는 아님)', () => {
    const store = new TestStatsStore()
    setup({ isTesting: true, testStats: store })
    const input = screen.getByRole('meter', { name: '입력 레벨' })
    act(() => store.set(enginePoll(0, { inputLevel: 0.9 })))
    expect(input.querySelector('[data-clip]')).toBeNull()
    act(() => store.set(enginePoll(0, { inputLevel: 0.901 })))
    expect(input.querySelector('[data-clip]')).not.toBeNull()
  })

  it('테스트를 끄면 저장소에 값이 남아 있어도 막대가 0으로 돌아간다', () => {
    const store = new TestStatsStore()
    store.set(enginePoll(5))
    const { settings, rerender } = setup({ isTesting: true, testStats: store })
    expect(screen.getByRole('meter', { name: '입력 레벨' }).getAttribute('aria-valuenow')).toBe('50')
    rerender(<AudioSettingsView layout="dialog" onClose={() => {}} {...audioPreview('ready')} settings={{ ...settings, isTesting: false }} />)
    expect(screen.getByRole('meter', { name: '입력 레벨' }).getAttribute('aria-valuenow')).toBe('0')
    expect(screen.queryByText('로컬 처리 지연')).toBeNull()
  })

  // 실제 엔진 통계는 읽을 때마다 cpu·corePlacement·장치 주기·레벨이 달라진다 — 그래도 설정 화면은 다시 그리지 않는다(PR #279 리뷰 M-2)
  it('실제 같은 통계가 0.1초마다 와도 화면은 다시 그리지 않고, 보이는 값이 달라지면 그 자리만 한 번 그린다', () => {
    const store = new TestStatsStore()
    store.set(enginePoll(0))
    const preview = audioPreview('ready')
    let commits = 0
    let sectionRenders = 0
    const Probe = () => {
      sectionRenders += 1
      return null
    }
    render(
      <Profiler id="settings" onRender={() => (commits += 1)}>
        <AudioSettingsView layout="page" {...preview} settings={{ ...preview.settings, isTesting: true, testStats: store }}>
          <Probe />
        </AudioSettingsView>
      </Profiler>,
    )
    const xrun = () => screen.getByText('xrun').nextElementSibling?.textContent
    expect(xrun()).toBe('0')
    const before = { commits, sectionRenders }

    for (let n = 1; n <= 50; n += 1) act(() => store.set(enginePoll(n)))
    expect({ commits, sectionRenders }).toEqual(before)
    expect(screen.getByRole('meter', { name: '입력 레벨' }).getAttribute('aria-valuenow')).toBe('0') // 50번째 레벨(0.0)까지 따라왔다
    act(() => store.set(enginePoll(51)))
    expect(screen.getByRole('meter', { name: '입력 레벨' }).getAttribute('aria-valuenow')).toBe('10')

    act(() => store.set(enginePoll(52, { xruns: 4 })))
    expect(xrun()).toBe('4')
    expect({ commits, sectionRenders }).toEqual({ commits: before.commits + 1, sectionRenders: before.sectionRenders })
  })

  it('테스트가 꺼져 있으면 저장소에 값이 남아 있어도 막대는 0이다', () => {
    const store = new TestStatsStore()
    store.set({ running: true, sampleRate: 48000, deviceBuffer: 128, inputLevel: 0.5, outputLevel: 0.5, xruns: 0, estLatencyMs: 10, peers: [] })
    setup({ isTesting: false, testStats: store })
    expect(screen.getByRole('meter', { name: '입력 레벨' }).getAttribute('aria-valuenow')).toBe('0')
    act(() => store.set({ running: true, sampleRate: 48000, deviceBuffer: 128, inputLevel: 0.9, outputLevel: 0.9, xruns: 0, estLatencyMs: 10, peers: [] }))
    expect(screen.getByRole('meter', { name: '출력 레벨' }).getAttribute('aria-valuenow')).toBe('0')
  })
})

describe('지연 측정', () => {
  const measure = (over = {}) => ({ ...audioPreview('ready').measure, ...over })
  const section = () => within(document.getElementById('latency-measure')!)

  it('반복 횟수와 실행이 측정 훅으로 이어진다', () => {
    const setRuns = vi.fn()
    const run = vi.fn()
    setup({}, { measure: measure({ setRuns, run }) })
    expect(options('반복')).toEqual([
      ['5', '5회', false],
      ['8', '8회', false],
      ['10', '10회', false],
    ])
    choose('반복', '10')
    expect(setRuns).toHaveBeenCalledWith(10)
    fireEvent.click(section().getByRole('button', { name: '측정 실행' }))
    expect(run).toHaveBeenCalledTimes(1)
    expect(section().queryByRole('button', { name: '취소' })).toBeNull()
    expect(section().getByRole('status').textContent).toBe('')
  })

  it('측정 중: 실행·반복이 꺼지고 취소가 생기며 진행을 status로 알린다', () => {
    const cancel = vi.fn()
    setup({}, { measure: measure({ busy: true, cancel }) })
    expect(section().getByRole<HTMLButtonElement>('button', { name: '측정 중…' }).disabled).toBe(true)
    expect(select('반복').disabled).toBe(true)
    expect(section().getByRole('status').textContent).toBe('측정하고 있습니다. 출력에서 짧은 소리가 납니다.')
    fireEvent.click(section().getByRole('button', { name: '취소' }))
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('합주 중이거나 설정에 문제가 있으면 실행할 수 없다', () => {
    setup({ engineInUse: true })
    expect(section().getByRole<HTMLButtonElement>('button', { name: '측정 실행' }).disabled).toBe(true)
    expect(section().getByText('합주 중에는 측정할 수 없습니다. 연주를 멈춘 뒤 다시 시도하세요.')).toBeTruthy()
    cleanup()
    setup({ issues: [{ field: 'bufferSize', message: '문제' }] })
    expect(section().getByRole<HTMLButtonElement>('button', { name: '측정 실행' }).disabled).toBe(true)
  })

  it('안내는 지금 고른 첫 입력 채널을 짚는다', () => {
    setup({ config: { ...CONFIG, inputChannels: [1] } })
    expect(section().getByRole('list').textContent).toContain('지금은 Ch2입니다.')
  })

  it('실패는 alert, 결과는 판정(status)·표·메트로놈 보정으로 보이고 보정 해제가 이어진다', () => {
    setup({}, { measure: measure({ error: '측정을 취소했습니다' }) })
    expect(section().getByRole('alert').textContent).toBe('측정을 취소했습니다')
    cleanup()
    const clearOffset = vi.fn()
    setup({}, { measure: { ...audioPreview('measured').measure, clearOffset } })
    const verdict = section().getByTestId('measure-verdict')
    expect(verdict.getAttribute('data-verdict')).toBe('ok')
    expect(section().getByRole('status').textContent).toBe(`정상${LOOPBACK_REPORT.message}`)
    expect(section().getAllByRole('rowheader').length).toBeGreaterThan(3)
    expect(section().getByTestId('measure-metronome').textContent).toContain('메트로놈 클릭 보정에 적용됨(보정값 4.5ms · 이 장치 구성에 저장, 앱을 다시 켜도 적용).')
    fireEvent.click(section().getByRole('button', { name: '보정 해제' }))
    expect(clearOffset).toHaveBeenCalledTimes(1)
  })

  it('정상 판정이 아니면 보정에 쓰지 않는다고 알리고, 해제한 뒤에는 해제했다고 알린다', () => {
    setup({}, {}, 'unstable')
    expect(section().getByTestId('measure-verdict').getAttribute('data-verdict')).toBe('unstable')
    expect(section().getByTestId('measure-metronome').textContent).toContain('이 결과는 메트로놈 클릭 보정에 쓰지 않습니다')
    expect(section().queryByRole('button', { name: '보정 해제' })).toBeNull()
    cleanup()
    const measured = audioPreview('measured').measure
    setup({}, { measure: { ...measured, result: measured.result && { ...measured.result, cleared: true } } })
    expect(section().getByTestId('measure-metronome').textContent).toBe('메트로놈 출력 지연 보정을 해제했습니다.')
  })
})

describe('진단 내보내기', () => {
  it('버튼이 내보내기를 부르고, 진행 중에는 꺼지며 결과를 status로 알린다', () => {
    const run = vi.fn()
    setup({}, { diagnostics: fakeDiagnostics({ run }) })
    const region = () => within(screen.getByRole('region', { name: '진단 내보내기' }))
    fireEvent.click(region().getByRole('button', { name: '진단 내보내기' }))
    expect(run).toHaveBeenCalledTimes(1)
    expect(region().getByRole('status').textContent).toBe('')
    cleanup()
    setup({}, { diagnostics: fakeDiagnostics({ kind: 'busy', busy: true }) })
    expect(region().getByRole<HTMLButtonElement>('button', { name: '내보내는 중…' }).disabled).toBe(true)
    cleanup()
    setup({}, { diagnostics: fakeDiagnostics({ kind: 'error', text: '내보내기 실패: 권한' }) })
    expect(region().getByRole('status').textContent).toBe('내보내기 실패: 권한')
    expect(region().getByText('내보내기 실패: 권한').getAttribute('data-tone')).toBe('bad')
  })
})
