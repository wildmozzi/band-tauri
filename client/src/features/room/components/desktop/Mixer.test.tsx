// @vitest-environment jsdom
// 믹서 스트립 배선: 방장만 다른 연주자를 내릴 수 있고(방장 자신·방장이 아닌 사람은 불가), 연주 중·관람 중에 맞는 스트립이 놓인다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { RoomRuntimeContext, type RoomActions } from '../../state/roomHooks'
import { RoomSessionStore, initialRoomState } from '../../state/roomSessionStore'

vi.mock('./performerUiLoader', () => ({ MyStrip: () => <div role="group" aria-label="내 채널" /> }))
vi.mock('../../../settings', () => ({ EchoConsent: () => null, EchoMeasureDialog: () => null }))

import { MixerStrips } from './Mixer'

const spies = { demotePerformer: vi.fn() }
const nothing = () => {}
const actions = new Proxy(spies as Record<string, () => void>, { get: (target, key: string) => target[key] ?? nothing }) as unknown as RoomActions
let store: RoomSessionStore

const renderStrips = (isHost: boolean) => render(<RoomRuntimeContext.Provider value={{ store, actions }}><MixerStrips isHost={isHost} /></RoomRuntimeContext.Provider>)
const menu = (name: string) => screen.queryByRole('button', { name: `${name} 메뉴` })

beforeEach(() => {
  // 관람 중: 방장 도윤과 서연이 연주하고 있다
  store = new RoomSessionStore(initialRoomState())
  store.patch('connection', { clientId: 'me', nickname: '지호', peers: ['doyun', 'seoyeon'] })
  store.update({
    roster: {
      doyun: { peerId: 'doyun', nickname: '도윤', instrument: 'guitar', isHost: true },
      seoyeon: { peerId: 'seoyeon', nickname: '서연', instrument: 'bass', isHost: false },
    },
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('MixerStrips', () => {
  it('방장이 아니면 관람 중에 채널 메뉴(관람자로 내리기)가 없다', () => {
    renderStrips(false)
    expect(screen.getByRole('group', { name: '서연 채널' })).toBeTruthy()
    expect(menu('서연')).toBeNull()
    expect(menu('도윤')).toBeNull()
  })

  it('방장은 다른 연주자만 내릴 수 있다 — 확인을 거쳐 그 연주자에게 보낸다. 방장 자신의 채널에는 없다', () => {
    renderStrips(true)
    expect(menu('도윤')).toBeNull()
    fireEvent.click(menu('서연')!)
    const popup = within(screen.getByRole('dialog', { name: '서연 메뉴' }))
    fireEvent.click(popup.getByRole('button', { name: '관람자로 내리기' }))
    expect(spies.demotePerformer).not.toHaveBeenCalled()
    fireEvent.click(popup.getByRole('button', { name: '내리기' }))
    expect(spies.demotePerformer).toHaveBeenCalledWith('seoyeon')
  })

  it('관람 중: 연주자 스트립에는 조작이 없고, 빈자리 넷 + 전체 채널(패닝 없음)', () => {
    renderStrips(false)
    expect(within(screen.getByRole('group', { name: '서연 채널' })).queryByRole('slider')).toBeNull()
    expect(screen.queryByRole('group', { name: '내 채널' })).toBeNull()
    expect(screen.getAllByRole('group', { name: '빈자리' })).toHaveLength(4)
    const master = within(screen.getByRole('group', { name: '전체 채널' }))
    expect(master.getByRole('slider', { name: '전체 음량' })).toBeTruthy()
    expect(master.queryByRole('slider', { name: /패닝/ })).toBeNull()
  })

  it('연주 중: 내 채널이 맨 앞이고 다른 연주자는 음량·패닝·음소거를 갖는다(방장이 아니어도 메뉴는 에코 측정용으로 있다)', () => {
    store.update({ perform: { ...initialRoomState().perform, phase: 'running', instrument: 'vocal', sessionId: 'me' } })
    renderStrips(false)
    const groups = screen.getAllByRole('group').filter((g) => g.getAttribute('aria-label')?.endsWith('채널'))
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['내 채널', '도윤 채널', '서연 채널', '전체 채널'])
    const seoyeon = within(screen.getByRole('group', { name: '서연 채널' }))
    expect(seoyeon.getByRole('slider', { name: '서연 음량' })).toBeTruthy()
    expect(seoyeon.getByRole('slider', { name: '서연 패닝' })).toBeTruthy()
    fireEvent.click(menu('서연')!)
    const popup = within(screen.getByRole('dialog', { name: '서연 메뉴' }))
    expect(popup.getByRole('button', { name: '에코 측정' })).toBeTruthy()
    expect(popup.queryByRole('button', { name: '관람자로 내리기' })).toBeNull()
  })
})
