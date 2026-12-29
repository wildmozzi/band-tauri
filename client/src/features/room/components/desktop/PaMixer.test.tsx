// @vitest-environment jsdom
// 관객 PA 탭(P2-30 C2, 설계 audience-pa-design 5·8절): 권한이 없으면 탭이 DOM에 없다, 조작은 RoomActions.pa()로만 간다(개인 믹서와 따로),
// 탭을 떠나면 듣기를 끈다, 듣기 전 안내, 방송 담당 표시(null·같은 사람·다른 사람 — 5초), 끊긴 동안 조작 막힘, 끄는 동안 덮어쓰지 않기
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { PaView } from '../../../../native/paView'
import { EMPTY_PA, PA_RATE_LIMITED_NOTICE } from '../../../../native/paView'
import { RoomRuntimeContext, useRoomPa, type RoomActions } from '../../state/roomHooks'
import { RoomSessionStore, initialRoomState } from '../../state/roomSessionStore'
import { engineStatsFixture } from '../../../../native/testing/engineStats'

vi.mock('./performerUiLoader', () => ({ MyStrip: () => <div role="group" aria-label="내 채널" /> }))
vi.mock('../../../settings', () => ({ EchoConsent: () => null, EchoMeasureDialog: () => null }))

import { MixerHead, MixerStrips } from './Mixer'
import { PaBar, PaAwayNotice, PaStrips } from './PaMixer'
import { PA_DISCONNECTED_TEXT, PA_MISMATCH_NOTICE_MS, PA_MISSING_TEXT, PA_OTHER_TEXT, mixerPanelId, type MixerTab } from './paMixerModel'
import { useMixerTab } from './usePaMixer'

const pa = { set: vi.fn(() => true), reset: vi.fn(() => true), setListening: vi.fn(), dismissNotice: vi.fn() }
const mixSpies = { setMixVolume: vi.fn(), setMixPan: vi.fn(), setMixMuted: vi.fn(), setMasterVolume: vi.fn(), toggleMasterMute: vi.fn() }
const nothing = () => {}
const actions = new Proxy({ ...mixSpies, pa: () => pa } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? nothing }) as unknown as RoomActions
let store: RoomSessionStore

const ch = (gain = 1, muted = false, pan = 0) => ({ gain, pan, muted })
const paView = (over: Partial<PaView> = {}): PaView => ({
  ...EMPTY_PA,
  epoch: 'e1',
  rev: 1,
  canControl: true,
  master: 1,
  channels: { me: ch(), doyun: ch(0.5), seoyeon: ch(1, true) },
  broadcaster: 'doyun',
  ...over,
})

/** DesktopRoom과 같은 배선: 머리줄 탭 · 안내 줄 · 믹서 */
function Mixer({ initial }: { initial?: MixerTab }) {
  const mixer = useMixerTab(initial)
  const listening = useRoomPa().pa.listening
  return (
    <>
      <MixerHead tabs={mixer.canControl ? { tab: mixer.tab, onTab: mixer.setTab, listening } : null}>{null}</MixerHead>
      {mixer.tab === 'pa' ? <PaBar /> : <PaAwayNotice />}
      {mixer.tab === 'pa' ? <PaStrips id={mixerPanelId('pa')} /> : <MixerStrips isHost={false} id={mixer.canControl ? mixerPanelId('monitor') : undefined} />}
    </>
  )
}

const renderMixer = (initial?: MixerTab) => render(<RoomRuntimeContext.Provider value={{ store, actions }}><Mixer initial={initial} /></RoomRuntimeContext.Provider>)
const setPa = (over: Partial<PaView>) => act(() => store.update({ pa: paView(over) }))
const slider = (name: string) => screen.getByRole('slider', { name }) as HTMLInputElement
const listenSwitch = () => screen.queryByRole('switch', { name: '관객 소리 듣기' }) as HTMLInputElement | null

beforeEach(() => {
  localStorage.clear()
  // 내가 연주 중이고 방장 도윤과 서연이 함께 연주한다 — 내가 계산한 방송 담당은 도윤(연주 중인 방장)
  store = new RoomSessionStore(initialRoomState())
  store.patch('connection', { signalStatus: 'connected', clientId: 'me', nickname: '지호', peers: ['doyun', 'seoyeon'] })
  store.update({
    roster: {
      doyun: { peerId: 'doyun', nickname: '도윤', instrument: 'guitar', isHost: true },
      seoyeon: { peerId: 'seoyeon', nickname: '서연', instrument: 'bass', isHost: false },
    },
    perform: { ...initialRoomState().perform, phase: 'running', instrument: 'vocal', sessionId: 'me' },
    local: { ...initialRoomState().local, isMonitoringEnabled: true },
    pa: paView(),
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe('탭', () => {
  it('권한이 없으면 탭이 DOM에 없다 — 제목만 있고 관객 PA라는 글자도 없다', () => {
    store.update({ pa: EMPTY_PA })
    const { container } = renderMixer('pa')
    expect(screen.getByRole('heading', { level: 2, name: '내 모니터' })).toBeTruthy()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(container.textContent).not.toContain('관객 PA')
    expect(screen.getByRole('group', { name: '믹서' }).id).toBe('')
    expect(screen.queryByRole('tabpanel')).toBeNull()
  })

  it('권한이 있으면 탭 둘 — 처음은 내 모니터이고, 관객 PA를 고르면 설명과 믹서가 바뀐다', () => {
    renderMixer()
    // 탭이 제목 자리를 차지해도 믹서 영역의 제목은 남는다(보이지 않는 제목)
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('믹서')
    expect(screen.getAllByRole('tab').map((t) => [t.textContent, t.getAttribute('aria-selected')])).toEqual([['내 모니터', 'true'], ['관객 PA', 'false']])
    expect(screen.getByText('내 귀에만 들리는 소리')).toBeTruthy()
    expect(screen.getByRole('tab', { name: '내 모니터' }).getAttribute('aria-controls')).toBe(screen.getByRole('tabpanel', { name: '내 모니터' }).id)

    fireEvent.click(screen.getByRole('tab', { name: '관객 PA' }))
    expect(screen.getByText('관람자에게 들리는 소리')).toBeTruthy()
    expect(screen.queryByRole('tabpanel', { name: '내 모니터' })).toBeNull()
    expect(screen.getByRole('tab', { name: '관객 PA' }).getAttribute('aria-controls')).toBe(screen.getByRole('tabpanel', { name: '관객 PA' }).id)
  })

  it('권한을 잃으면 탭이 사라지고 내 모니터로 돌아간다 — 다시 얻어도 관객 PA가 저절로 열리지 않는다', () => {
    renderMixer('pa')
    expect(screen.getByRole('tabpanel', { name: '관객 PA' })).toBeTruthy()
    act(() => store.update({ pa: { ...EMPTY_PA, notice: '관객 PA 조절 권한이 없어져 관객 PA 탭을 닫았습니다.' } }))
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.getByRole('group', { name: '믹서' })).toBeTruthy()
    // 닫힌 이유가 내 모니터에 뜨고 닫을 수 있다
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: '닫기' }))
    expect(pa.dismissNotice).toHaveBeenCalledTimes(1)
    setPa({})
    expect(screen.getByRole('tab', { name: '내 모니터' }).getAttribute('aria-selected')).toBe('true')
  })
})

describe('채널과 조작', () => {
  it('현재 연주자(나 포함)마다 채널 하나 + 빈자리 + 방송 전체 — 값은 pa 슬라이스 그대로', () => {
    renderMixer('pa')
    const groups = within(screen.getByRole('tabpanel', { name: '관객 PA' })).getAllByRole('group').map((g) => g.getAttribute('aria-label'))
    expect(groups).toEqual(['지호 관객 PA 채널', '도윤 관객 PA 채널', '서연 관객 PA 채널', '빈자리', '빈자리', '빈자리', '방송 전체 채널'])
    expect(slider('도윤 관객 음량').getAttribute('aria-valuetext')).toBe('−6 dB')
    expect(within(screen.getByRole('group', { name: '지호 관객 PA 채널' })).getByText('내 입력')).toBeTruthy()
    // 음소거한 채널은 페이더·패닝이 꺼지고 음소거 버튼은 눌려 있다
    const seoyeon = within(screen.getByRole('group', { name: '서연 관객 PA 채널' }))
    expect(slider('서연 관객 음량').disabled).toBe(true)
    expect(slider('서연 관객 패닝').disabled).toBe(true)
    expect(seoyeon.getByRole('button', { name: '음소거' }).getAttribute('aria-pressed')).toBe('true')
    expect(seoyeon.getByText('음소거', { selector: 'div' })).toBeTruthy()
  })

  it('음량·좌우·음소거·전체 음량은 RoomActions.pa().set으로 간다 — 개인 믹서 명령은 부르지 않는다', () => {
    renderMixer('pa')
    fireEvent.change(slider('도윤 관객 음량'), { target: { value: '0.8' } })
    fireEvent.change(slider('도윤 관객 패닝'), { target: { value: '-0.5' } })
    fireEvent.click(within(screen.getByRole('group', { name: '서연 관객 PA 채널' })).getByRole('button', { name: '음소거' }))
    fireEvent.change(slider('방송 전체 음량'), { target: { value: '0.9' } })
    expect(pa.set.mock.calls).toEqual([
      ['doyun', { gain: 0.8 }],
      ['doyun', { pan: -0.5 }],
      ['seoyeon', { muted: false }],
      ['master', { gain: 0.9 }],
    ])
    for (const spy of Object.values(mixSpies)) expect(spy).not.toHaveBeenCalled()
  })

  it('개인 믹서를 만져도 관객 PA 조작이 나가지 않는다', () => {
    renderMixer()
    fireEvent.change(slider('도윤 음량'), { target: { value: '0.3' } })
    fireEvent.change(slider('도윤 패닝'), { target: { value: '0.4' } })
    fireEvent.click(within(screen.getByRole('group', { name: '도윤 채널' })).getByRole('button', { name: '음소거' }))
    fireEvent.change(slider('전체 음량'), { target: { value: '0.5' } })
    expect(mixSpies.setMixVolume).toHaveBeenCalledWith('doyun', 0.3)
    expect(pa.set).not.toHaveBeenCalled()
    expect(pa.reset).not.toHaveBeenCalled()
    expect(pa.setListening).not.toHaveBeenCalled()
  })

  it('서버가 아직 채널을 주지 않은 연주자는 이름만 보인다', () => {
    store.update({ pa: paView({ channels: { me: ch(), doyun: ch() } }) })
    renderMixer('pa')
    const seoyeon = within(screen.getByRole('group', { name: '서연 관객 PA 채널' }))
    expect(seoyeon.queryByRole('slider')).toBeNull()
    expect(seoyeon.getByText('준비 중')).toBeTruthy()
  })

  it('손잡이를 잡고 있는 동안에는 밖에서 온 값으로 덮지 않고, 놓으면 지금 값을 따른다', () => {
    renderMixer('pa')
    const fader = slider('도윤 관객 음량')
    fireEvent.pointerDown(fader)
    fireEvent.change(fader, { target: { value: '0.8' } })
    // 다른 권한자의 조작이 서버에서 왔다(내 조작은 이미 확인돼 세션이 서버 값을 준다)
    setPa({ channels: { me: ch(), doyun: ch(0.2), seoyeon: ch(1, true) } })
    expect(slider('도윤 관객 음량').value).toBe('0.8')
    // 잡지 않은 채널은 바로 따른다
    setPa({ master: 0.4, channels: { me: ch(0.3), doyun: ch(0.2), seoyeon: ch(1, true) } })
    expect(slider('지호 관객 음량').value).toBe('0.3')
    expect(slider('방송 전체 음량').value).toBe('0.4')
    expect(slider('도윤 관객 음량').value).toBe('0.8')
    fireEvent.pointerUp(window)
    expect(slider('도윤 관객 음량').value).toBe('0.2')
  })

  it('누르기만 하고 아직 움직이지 않은 동안에도 밖에서 온 값으로 덮지 않는다(리뷰 L2)', () => {
    renderMixer('pa')
    fireEvent.pointerDown(slider('도윤 관객 음량'))
    fireEvent.pointerDown(slider('도윤 관객 패닝'))
    setPa({ channels: { me: ch(), doyun: ch(0.2, false, -1), seoyeon: ch(1, true) } })
    expect(slider('도윤 관객 음량').value).toBe('0.5')
    expect(slider('도윤 관객 패닝').value).toBe('0')
    fireEvent.pointerUp(window)
    expect(slider('도윤 관객 음량').value).toBe('0.2')
    expect(slider('도윤 관객 패닝').value).toBe('-1')
  })

  it('패닝 손잡이(노브)는 몸통이 포인터를 받는다 — 몸통을 눌러 잡아도 밖에서 온 값으로 덮지 않는다(리뷰 #378 M1)', () => {
    renderMixer('pa')
    // 실제 화면에서 노브의 range는 pointer-events: none이라 눌린 곳은 몸통(span)이다
    const knobBody = slider('도윤 관객 패닝').parentElement!.querySelector('[data-part="knob"]')!
    fireEvent.pointerDown(knobBody)
    setPa({ channels: { me: ch(), doyun: ch(0.2, false, -1), seoyeon: ch(1, true) } })
    expect(slider('도윤 관객 패닝').value).toBe('0')
    fireEvent.pointerUp(window)
    expect(slider('도윤 관객 패닝').value).toBe('-1')
  })

  it('1보다 큰 값이 와 있으면 그 값까지 범위를 넓혀 손잡이와 글자가 맞는다 — 평소 범위는 0~1(줄이기만)(리뷰 L1)', () => {
    setPa({ master: 2, channels: { me: ch(), doyun: ch(2), seoyeon: ch(1, true) } })
    renderMixer('pa')
    expect(slider('지호 관객 음량').max).toBe('1')
    const loud = slider('도윤 관객 음량')
    expect([loud.max, loud.value, loud.getAttribute('aria-valuetext')]).toEqual(['2', '2', '+6 dB'])
    expect([slider('방송 전체 음량').max, slider('방송 전체 음량').value]).toEqual(['2', '2'])
    // 살짝 내리면 그만큼만 내려가고(0 dB 아래로 떨어지지 않는다), 값이 1 아래로 오면 범위도 돌아온다
    fireEvent.change(loud, { target: { value: '1.9' } })
    expect(pa.set).toHaveBeenCalledWith('doyun', { gain: 1.9 })
    setPa({ channels: { me: ch(), doyun: ch(0.9), seoyeon: ch(1, true) } })
    expect(slider('도윤 관객 음량').max).toBe('1')
  })

  it('채널 레벨 막대는 연주 중에만 그린다 — 관람 중에는 연주자별 레벨을 모른다(방송 레벨만)(리뷰 L3)', () => {
    const { unmount } = renderMixer('pa')
    expect(screen.getByRole('meter', { name: '도윤 관객 레벨' })).toBeTruthy()
    unmount()
    store.update({ perform: initialRoomState().perform })
    renderMixer('pa')
    expect(screen.queryByRole('meter', { name: /관객 레벨$/ })).toBeNull()
    expect(screen.getByRole('meter', { name: '방송 레벨' })).toBeTruthy()
    expect(slider('도윤 관객 음량').disabled).toBe(false)
  })

  it('연주하지 않는 권한자: 관람 연결로 연주자별 레벨이 오면(P2-32) 채널 막대를 그 값으로 그린다 — 없어지면 다시 뺀다', () => {
    store.update({ perform: initialRoomState().perform })
    renderMixer('pa')
    expect(screen.queryByRole('meter', { name: /관객 레벨$/ })).toBeNull()
    // 방송 담당 엔진이 PA 게인까지 곱해 보낸 값(0..1) — 여기서 다시 곱하지 않는다(도윤의 PA 게인 0.5)
    act(() => store.patch('levels', { performerLevels: { doyun: 0.4 } }))
    expect(screen.getByRole('meter', { name: '도윤 관객 레벨' }).getAttribute('aria-valuenow')).toBe('40')
    // 틀에 없는 연주자(음소거 등)는 0
    expect(screen.getByRole('meter', { name: '서연 관객 레벨' }).getAttribute('aria-valuenow')).toBe('0')
    expect(screen.getByRole('meter', { name: '방송 레벨' })).toBeTruthy()
    act(() => store.patch('levels', { performerLevels: null }))
    expect(screen.queryByRole('meter', { name: /관객 레벨$/ })).toBeNull()
  })

  it('연주 중: 방송 레벨 막대는 엔진의 방송 믹스 레벨(paLevel)을 통계 틱마다 따라간다 — 1을 넘는 값은 1로', () => {
    const tick = (paLevel: number) => act(() => store.patch('perform', { stats: engineStatsFixture({ running: true, paLevel }) }))
    renderMixer('pa')
    const meter = screen.getByRole('meter', { name: '방송 레벨' })
    tick(0.58)
    expect(meter.getAttribute('aria-valuenow')).toBe('58')
    tick(0.2)
    expect(meter.getAttribute('aria-valuenow')).toBe('20')
    tick(1.4)
    expect(meter.getAttribute('aria-valuenow')).toBe('100')
    // 같은 막대 그대로다(통계가 생겨도 다른 막대로 갈아 끼우지 않는다)
    expect(screen.getByRole('meter', { name: '방송 레벨' })).toBe(meter)
  })

  it('관람 → 연주로 넘어가며 막대가 갈아 끼워질 때 첫 값을 바로 그린다(리뷰 #384 L4)', () => {
    // 관람 중: 받고 있는 방송(보내는 사람 doyun)의 레벨 막대
    store.update({ perform: initialRoomState().perform })
    store.patch('viewer', { remoteAudioMap: { doyun: {} as MediaStream } })
    renderMixer('pa')
    const before = screen.getByRole('meter', { name: '방송 레벨' })
    // 연주를 시작하며 첫 엔진 통계가 온다 — 그 뒤 통계가 더 오지 않아도 막대는 그 값이다
    act(() => store.update({ perform: { ...initialRoomState().perform, phase: 'running', instrument: 'vocal', sessionId: 'me', stats: engineStatsFixture({ running: true, paLevel: 0.58 }) } }))
    const meter = screen.getByRole('meter', { name: '방송 레벨' })
    expect(meter).not.toBe(before)
    expect(meter.getAttribute('aria-valuenow')).toBe('58')
  })

  it('연주 중인 권한자의 채널 막대는 관람 레벨이 아니라 내 엔진 값이다', () => {
    act(() => store.patch('levels', { performerLevels: { doyun: 0.9 } }))
    renderMixer('pa')
    expect(screen.getByRole('meter', { name: '도윤 관객 레벨' }).getAttribute('aria-valuenow')).toBe('0')
  })

  it('기본값으로: 한 번 확인한 뒤에만 reset을 부른다', () => {
    renderMixer('pa')
    fireEvent.click(screen.getByRole('button', { name: '기본값으로' }))
    const confirm = within(screen.getByRole('dialog', { name: '관객 PA를 기본값으로' }))
    fireEvent.click(confirm.getByRole('button', { name: '취소' }))
    expect(pa.reset).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '기본값으로' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '기본값으로' }))
    expect(pa.reset).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('관객 소리 듣기', () => {
  it('켜고 끈다 — 켜져 있으면 머리줄과 방송 전체 채널에 "듣는 중"이 뜬다', () => {
    renderMixer('pa')
    fireEvent.click(listenSwitch()!)
    expect(pa.setListening).toHaveBeenLastCalledWith(true)
    expect(screen.queryByText('듣는 중')).toBeNull()
    setPa({ listening: true })
    expect(listenSwitch()!.checked).toBe(true)
    expect(screen.getAllByText('듣는 중')).toHaveLength(2)
    expect(within(screen.getByRole('group', { name: '방송 전체 채널' })).getByText('듣는 중')).toBeTruthy()
    fireEvent.click(listenSwitch()!)
    expect(pa.setListening).toHaveBeenLastCalledWith(false)
  })

  it('관객 PA 탭을 떠나면 끈다(결정 3) — 돌아와도 꺼진 채다', () => {
    store.update({ pa: paView({ listening: true }) })
    renderMixer('pa')
    expect(pa.setListening).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: '내 모니터' }))
    expect(pa.setListening).toHaveBeenCalledWith(false)
    expect(pa.setListening).not.toHaveBeenCalledWith(true)
  })

  it('화면을 나가거나(미니 플레이어) 권한을 잃어도 끈다', () => {
    store.update({ pa: paView({ listening: true }) })
    const view = renderMixer('pa')
    view.unmount()
    expect(pa.setListening).toHaveBeenLastCalledWith(false)
    pa.setListening.mockClear()
    renderMixer('pa')
    act(() => store.update({ pa: { ...EMPTY_PA, listening: true } }))
    expect(pa.setListening).toHaveBeenCalledWith(false)
  })

  it('모니터링을 꺼 둔 사람이 켜면 먼저 알린다 — 취소하면 켜지 않고, 확인하면 켠다', () => {
    store.patch('local', { isMonitoringEnabled: false })
    renderMixer('pa')
    fireEvent.click(listenSwitch()!)
    const dialog = () => within(screen.getByRole('dialog', { name: '관객 소리 듣기' }))
    expect(dialog().getByText('관객 소리에는 내 소리도 들어 있습니다. 스피커로 듣고 있다면 하울링이 날 수 있어요.')).toBeTruthy()
    expect(pa.setListening).not.toHaveBeenCalled()
    fireEvent.click(dialog().getByRole('button', { name: '취소' }))
    expect(pa.setListening).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()

    // "다시 보지 않기" 없이 확인하면 다음에도 알린다
    fireEvent.click(listenSwitch()!)
    fireEvent.click(dialog().getByRole('button', { name: '확인' }))
    expect(pa.setListening).toHaveBeenLastCalledWith(true)
    fireEvent.click(listenSwitch()!)
    fireEvent.click(dialog().getByRole('checkbox', { name: '다시 보지 않기' }))
    fireEvent.click(dialog().getByRole('button', { name: '확인' }))
    pa.setListening.mockClear()
    fireEvent.click(listenSwitch()!)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(pa.setListening).toHaveBeenCalledWith(true)
  })

  it('모니터링을 켜 둔 사람은 묻지 않고, 끄는 것은 누구에게도 묻지 않는다', () => {
    renderMixer('pa')
    fireEvent.click(listenSwitch()!)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(pa.setListening).toHaveBeenCalledWith(true)
    act(() => store.patch('local', { isMonitoringEnabled: false }))
    setPa({ listening: true })
    fireEvent.click(listenSwitch()!)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(pa.setListening).toHaveBeenLastCalledWith(false)
  })

  it('듣는 중에 연주를 그만두면 끈다(스위치가 사라진다 — 켜 둔 채 남지 않게)', () => {
    store.update({ pa: paView({ listening: true }) })
    renderMixer('pa')
    expect(pa.setListening).not.toHaveBeenCalled()
    act(() => store.update({ perform: initialRoomState().perform }))
    expect(pa.setListening).toHaveBeenCalledWith(false)
  })

  it('연주 중이 아니면(엔진 없음) 스위치 대신 "방송으로 듣는 중" — 그래도 조절은 할 수 있다(결정 7)', () => {
    store.update({ perform: initialRoomState().perform, pa: paView({ channels: { doyun: ch(), seoyeon: ch() } }) })
    renderMixer('pa')
    expect(listenSwitch()).toBeNull()
    expect(screen.getByText('방송으로 듣는 중')).toBeTruthy()
    fireEvent.change(slider('도윤 관객 음량'), { target: { value: '0.6' } })
    expect(pa.set).toHaveBeenCalledWith('doyun', { gain: 0.6 })
  })
})

describe('방송 담당 표시와 안내', () => {
  const receiver = () => screen.getByTestId('pa-broadcaster').textContent

  it('서버가 준 방송 담당을 그린다 — 내가 계산한 사람과 같으면 안내가 없다', () => {
    vi.useFakeTimers()
    renderMixer('pa')
    expect(receiver()).toBe('방송 담당: 도윤')
    act(() => void vi.advanceTimersByTime(PA_MISMATCH_NOTICE_MS * 2))
    expect(screen.queryByRole('status')).toBeNull()
    setPa({ broadcaster: 'me' })
    expect(receiver()).toContain('방송 담당: 나')
  })

  it('연주자가 있는데 5초 넘게 아무도 받지 않으면 알린다(옛 앱·구독 거부) — 교체 순간은 지나간다', () => {
    vi.useFakeTimers()
    store.update({ pa: paView({ broadcaster: null }) })
    renderMixer('pa')
    expect(receiver()).toBe('방송 담당: 없음')
    act(() => void vi.advanceTimersByTime(PA_MISMATCH_NOTICE_MS - 1))
    expect(screen.queryByRole('status')).toBeNull()
    act(() => void vi.advanceTimersByTime(1))
    expect(screen.getByRole('status').textContent).toContain(PA_MISSING_TEXT)
    // 받기 시작하면 바로 사라지고, 잠깐 비었다 돌아오면 다시 5초를 센다
    setPa({ broadcaster: 'doyun' })
    expect(screen.queryByRole('status')).toBeNull()
    // 한 번 알린 뒤에도 다시 비면 그 즉시가 아니라 5초를 채워야 뜬다(리뷰 M1 — 방송 담당이 A → 없음 → B로 바뀌는 순간)
    setPa({ broadcaster: null })
    expect(screen.queryByRole('status')).toBeNull()
    act(() => void vi.advanceTimersByTime(PA_MISMATCH_NOTICE_MS - 1))
    expect(screen.queryByRole('status')).toBeNull()
    setPa({ broadcaster: 'doyun' })
    act(() => void vi.advanceTimersByTime(PA_MISMATCH_NOTICE_MS))
    expect(screen.queryByRole('status')).toBeNull()
    // 다시 비어 5초가 차면 그때 뜬다
    setPa({ broadcaster: null })
    act(() => void vi.advanceTimersByTime(PA_MISMATCH_NOTICE_MS))
    expect(screen.getByRole('status').textContent).toContain(PA_MISSING_TEXT)
  })

  it('다른 앱이 받는 중이라는 안내도 한 번 뜬 뒤 다시 5초를 센다(리뷰 M1)', () => {
    vi.useFakeTimers()
    store.update({ pa: paView({ broadcaster: 'seoyeon' }) })
    renderMixer('pa')
    act(() => void vi.advanceTimersByTime(PA_MISMATCH_NOTICE_MS))
    expect(screen.getByRole('status').textContent).toContain(PA_OTHER_TEXT)
    setPa({ broadcaster: 'doyun' })
    setPa({ broadcaster: 'seoyeon' })
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('img', { name: '방송 담당이 아닌 앱' })).toBeNull()
    act(() => void vi.advanceTimersByTime(PA_MISMATCH_NOTICE_MS))
    expect(screen.getByRole('status').textContent).toContain(PA_OTHER_TEXT)
  })

  it('내가 계산한 방송 담당이 아닌 앱이 5초 넘게 받고 있으면 이름 옆 경고와 안내', () => {
    vi.useFakeTimers()
    store.update({ pa: paView({ broadcaster: 'seoyeon' }) })
    renderMixer('pa')
    expect(receiver()).toBe('방송 담당: 서연')
    expect(screen.queryByRole('img', { name: '방송 담당이 아닌 앱' })).toBeNull()
    act(() => void vi.advanceTimersByTime(PA_MISMATCH_NOTICE_MS))
    expect(screen.getByRole('status').textContent).toContain(PA_OTHER_TEXT)
    expect(within(screen.getByTestId('pa-broadcaster')).getByRole('img', { name: '방송 담당이 아닌 앱' })).toBeTruthy()
  })

  it('연주자가 없으면 방송 담당도 안내도 없다 — 채널 없이 방송 전체만', () => {
    vi.useFakeTimers()
    store.update({ roster: {}, perform: initialRoomState().perform, pa: paView({ channels: {}, broadcaster: null }) })
    renderMixer('pa')
    expect(receiver()).toContain('연주자가 없습니다')
    act(() => void vi.advanceTimersByTime(PA_MISMATCH_NOTICE_MS * 2))
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByText('방송으로 듣는 중')).toBeNull()
    expect(slider('방송 전체 음량').disabled).toBe(false)
  })

  it('끊긴 동안에는 조작(페이더·좌우·음소거·기본값으로)을 막고 알린다 — "관객 소리 듣기"는 그대로 쓴다', () => {
    renderMixer('pa')
    act(() => store.patch('connection', { signalStatus: 'connecting' }))
    expect(screen.getByRole('status').textContent).toContain(PA_DISCONNECTED_TEXT)
    for (const name of ['지호 관객 음량', '지호 관객 패닝', '도윤 관객 음량', '방송 전체 음량']) expect(slider(name).disabled).toBe(true)
    for (const button of screen.getAllByRole('button', { name: '음소거' })) expect((button as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '기본값으로' }) as HTMLButtonElement).disabled).toBe(true)
    expect(listenSwitch()!.disabled).toBe(false)
    fireEvent.click(listenSwitch()!)
    expect(pa.setListening).toHaveBeenCalledWith(true)
    act(() => store.patch('connection', { signalStatus: 'connected' }))
    expect(screen.queryByRole('status')).toBeNull()
    expect(slider('도윤 관객 음량').disabled).toBe(false)
  })

  it('세션의 안내(전달 안 됨·늦게 전달됨)는 바로 읽어 주고 닫을 수 있다', () => {
    store.update({ pa: paView({ notice: '관객 PA 변경이 전달되지 않았습니다.' }) })
    renderMixer('pa')
    const alert = within(screen.getByRole('alert'))
    expect(alert.getByText('관객 PA 변경이 전달되지 않았습니다.')).toBeTruthy()
    fireEvent.click(alert.getByRole('button', { name: '닫기' }))
    expect(pa.dismissNotice).toHaveBeenCalledTimes(1)
  })

  it('"늦게 전달됩니다"는 되돌린 것이 아니다 — 오류(alert)가 아니라 알림(status)으로 읽는다(리뷰 L5)', () => {
    store.update({ pa: paView({ notice: PA_RATE_LIMITED_NOTICE }) })
    renderMixer('pa')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(within(screen.getByRole('status')).getByText(PA_RATE_LIMITED_NOTICE)).toBeTruthy()
  })

  it('조작 직후 내 모니터 탭으로 옮긴 권한자에게도 세션의 안내가 보인다(리뷰 L7)', () => {
    renderMixer('monitor')
    expect(screen.queryByRole('alert')).toBeNull()
    setPa({ notice: '관객 PA 변경이 전달되지 않았습니다.' })
    const alert = within(screen.getByRole('alert'))
    expect(alert.getByText('관객 PA 변경이 전달되지 않았습니다.')).toBeTruthy()
    fireEvent.click(alert.getByRole('button', { name: '닫기' }))
    expect(pa.dismissNotice).toHaveBeenCalledTimes(1)
    setPa({ notice: PA_RATE_LIMITED_NOTICE })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain(PA_RATE_LIMITED_NOTICE)
  })
})

describe('프로필 사진 (P2-32)', () => {
  it('관객 PA 채널: 사진이 있는 연주자(나 포함)는 사진, 없으면 이름 첫 글자 — 채널을 아직 못 받은 연주자도 같다', () => {
    const photo = (id: string) => `https://cdn.example/avatars/${id}/1-x.webp`
    store.patch('connection', { avatarUrl: photo('me') })
    store.update((s) => ({ roster: { ...s.roster, seoyeon: { ...s.roster.seoyeon, avatarUrl: photo('seoyeon') } }, pa: paView({ channels: { me: ch(), doyun: ch() } }) }))
    renderMixer('pa')
    const img = (name: string) => screen.getByRole('group', { name: `${name} 관객 PA 채널` }).querySelector('img')
    expect(img('지호')?.getAttribute('src')).toBe(photo('me'))
    expect(img('서연')?.getAttribute('src')).toBe(photo('seoyeon'))
    expect(img('도윤')).toBeNull()
  })
})
