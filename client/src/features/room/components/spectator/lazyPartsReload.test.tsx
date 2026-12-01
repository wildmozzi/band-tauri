// @vitest-environment jsdom
// 지연 조각을 거듭 못 받으면 새로고침을 준다(#276 리뷰 M-1). 받기는 늘 실패하게 둔다 — 성공하면 조각이 기억된다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

const reloadApp = vi.hoisted(() => vi.fn())
vi.mock('../../../../native/reloadApp', () => ({ reloadApp }))
const fail = vi.hoisted(() => async () => {
  throw new Error('Failed to fetch dynamically imported module')
})
vi.mock('./lazyImports', () => ({
  importRoomInfoModal: fail,
  importRoomSettingsModal: fail,
  importRecordingsModal: fail,
  importRequestsPopover: fail,
  importPerformerMenu: fail,
}))

import * as parts from './lazyParts'
import type { ComponentType } from 'react'

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

const button = (name: string) => screen.findByRole('button', { name })

describe('거듭 실패', () => {
  const onClose = vi.fn()
  it.each([
    ['방 정보를', parts.RoomInfoModal, { onClose }],
    ['방 설정을', parts.RoomSettingsModal, { form: { closeRoomSettings: onClose } }],
    ['녹음 목록을', parts.RecordingsModal, { onClose }],
  ])('%s 불러오지 못했습니다 — 처음에는 다시 시도만, 또 실패하면 새로고침도', async (what, Part, props) => {
    const Dialog = Part as unknown as ComponentType<object>
    render(<Dialog {...props} />)
    expect((await screen.findByRole('alert')).textContent).toContain(`${what} 불러오지 못했습니다.`)
    expect(screen.queryByRole('button', { name: '새로고침' })).toBeNull()
    fireEvent.click(await button('다시 시도'))
    fireEvent.click(await button('새로고침'))
    expect(reloadApp).toHaveBeenCalledTimes(1)
    fireEvent.click(await button('닫기'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['참여 요청을', parts.RequestsPopover, {}],
    ['서연 메뉴를', parts.PerformerMenu, { name: '서연' }],
  ])('자리가 좁은 %s: 버튼 하나가 다시 시도에서 새로고침이 된다', async (what, Part, props) => {
    const Tool = Part as unknown as ComponentType<object>
    render(<Tool {...props} />)
    fireEvent.click(await button(`${what} 불러오지 못했습니다. 다시 시도`))
    fireEvent.click(await button(`${what} 불러오지 못했습니다. 새로고침`))
    expect(reloadApp).toHaveBeenCalledTimes(1)
  })
})
