// @vitest-environment jsdom
// 합주실 대화상자(방 정보·녹음 목록·악기 선택·악기 변경 요청·방 설정)의 내용과 배선 — 역할·이름으로 찾는다
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import type { RoomSettingsForm } from '../hooks/useRoomSettingsForm'
import type { DetailRoom } from '../roomDetailModel'
import type { Recording } from '../state/roomHooks'

const model = vi.hoisted(() => ({ downloadRecording: vi.fn() }))
vi.mock('../roomDetailModel', async (original) => ({ ...(await original<object>()), downloadRecording: model.downloadRecording, PUBLIC_WEB_URL: 'https://web.test' }))

import { InstrumentChangeModal, InstrumentSelectModal } from './InstrumentModals'
import { RecordingsModal } from './RecordingsModal'
import { RoomInfoModal } from './RoomInfoModal'
import { RoomSettingsModal } from './RoomSettingsModal'

const ROOM: DetailRoom = {
  id: 'room-1', title: '금요일 잼', description: '셔플 위주로 편하게 연주해요.', host_id: 'host-1', max_participants: 8, current_participants: 4,
  status: 'open', genre: '블루스', tags: ['초보환영', '즉흥연주'], free_join: false, is_private: false, has_password: true,
  instrument_slots: [{ instrument: 'guitar', count: 2 }, { instrument: 'bass', count: 1 }, { instrument: 'drums', count: 1 }],
}
/** 기타 1명, 베이스 1명(다 참), 드럼 0명 */
const usage = (instrument: string) => ({ guitar: 1, bass: 1 })[instrument] ?? 0
const dialog = (name: string) => screen.getByRole('dialog', { name })
const button = (name: string | RegExp) => screen.getByRole('button', { name })

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('RoomInfoModal', () => {
  const spies = { onCopy: vi.fn(async () => {}), onSyncParticipants: vi.fn(), onDeleteRoom: vi.fn(), onClose: vi.fn() }
  const info = (props: Partial<Parameters<typeof RoomInfoModal>[0]> = {}) =>
    render(<RoomInfoModal room={ROOM} hostNickname="도윤" participantCount={5} isHost={false} getInstrumentUsage={usage} {...spies} {...props} />)
  /** "이름 → 값" 줄 */
  const fact = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling!.textContent

  it('방 이름·소개와 기본 정보(방장, 장르, 참여 방식, 인원, 공개 여부, 비밀번호)', () => {
    info()
    const d = dialog('방 정보')
    expect(within(d).getByRole('heading', { level: 3, name: '금요일 잼' })).toBeTruthy()
    expect(within(d).getByText('셔플 위주로 편하게 연주해요.')).toBeTruthy()
    expect(fact('방장')).toBe('도윤')
    expect(fact('장르')).toBe('블루스')
    expect(fact('참여 방식')).toBe('승인 필요')
    expect(fact('현재 인원')).toBe('5 / 8명')
    expect(fact('공개 여부')).toBe('공개')
    expect(fact('비밀번호')).toBe('설정됨')
    expect(screen.getByText('비밀번호는 링크에 포함되지 않습니다. 따로 알려주세요.')).toBeTruthy()
  })

  it('값이 다르면 줄도 다르다: 자유 참여, 비공개, 비밀번호 없음, 방장 이름을 아직 모름', () => {
    info({ room: { ...ROOM, free_join: true, is_private: true, has_password: false, genre: null, description: null }, hostNickname: null })
    expect(fact('방장')).toBe('…')
    expect(fact('장르')).toBe('기타')
    expect(fact('참여 방식')).toBe('자유 참여')
    expect(fact('공개 여부')).toBe('비공개 (초대 링크로만 입장)')
    expect(screen.queryByText('비밀번호', { selector: 'dt' })).toBeNull()
    expect(screen.queryByText(/링크에 포함되지 않습니다/)).toBeNull()
  })

  it('초대: 링크 복사는 공개 주소의 초대 링크를, 방 코드 복사는 방 id를 이름과 함께 넘긴다', () => {
    info()
    fireEvent.click(button('초대 링크 복사'))
    expect(spies.onCopy).toHaveBeenLastCalledWith('https://web.test/rooms/room-1', '초대 링크')
    fireEvent.click(button('방 코드 복사'))
    expect(spies.onCopy).toHaveBeenLastCalledWith('room-1', '방 코드')
    expect(spies.onCopy).toHaveBeenCalledTimes(2)
  })

  it('태그와 악기 구성(쓰는 자리/전체, 다 찼으면 표시). 없으면 그 구획이 없다', () => {
    info()
    expect(within(screen.getByRole('region', { name: '태그' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['#초보환영', '#즉흥연주'])
    expect(within(screen.getByRole('region', { name: '악기 구성' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['기타1/2', '베이스1/1 참', '드럼0/1'])
    cleanup()
    info({ room: { ...ROOM, tags: [], instrument_slots: [] } })
    expect(screen.queryByRole('region', { name: '태그' })).toBeNull()
    expect(screen.queryByRole('region', { name: '악기 구성' })).toBeNull()
  })

  it('방장 버튼은 방장에게만 — 참여자 수 새로고침과 합주실 삭제가 각각의 동작을 부른다', () => {
    info()
    expect(screen.queryByRole('button', { name: '참여자 수 새로고침' })).toBeNull()
    expect(screen.queryByRole('button', { name: '합주실 삭제' })).toBeNull()
    cleanup()
    info({ isHost: true })
    fireEvent.click(button('참여자 수 새로고침'))
    expect(spies.onSyncParticipants).toHaveBeenCalledTimes(1)
    expect(spies.onDeleteRoom).not.toHaveBeenCalled()
    fireEvent.click(button('합주실 삭제'))
    expect(spies.onDeleteRoom).toHaveBeenCalledTimes(1)
    expect(spies.onClose).not.toHaveBeenCalled()
  })

  it('닫기 버튼과 Esc가 onClose를 부른다', () => {
    info()
    fireEvent.click(button('닫기'))
    expect(spies.onClose).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(spies.onClose).toHaveBeenCalledTimes(2)
  })
})

describe('RecordingsModal', () => {
  const at = (h: number, m: number) => new Date(2026, 0, 2, h, m).getTime()
  const RECORDINGS: Recording[] = [
    { id: 'r1', blob: new Blob(), url: 'blob:one', timestamp: at(21, 30), duration: 185, mimeType: 'audio/webm' },
    { id: 'r2', blob: new Blob(), url: 'blob:two', timestamp: at(21, 42), duration: 64, mimeType: 'audio/mp4' },
  ]
  const onDelete = vi.fn()
  const onClose = vi.fn()

  it('녹음이 없으면 안내만', () => {
    render(<RecordingsModal recordings={[]} onDelete={onDelete} onClose={onClose} />)
    expect(within(dialog('녹음 목록')).getByText(/녹음한 파일이 없습니다/)).toBeTruthy()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('녹음마다 시각·길이·형식과 들어 보기, 내려받기·삭제는 그 녹음에 대해 부른다', () => {
    render(<RecordingsModal recordings={RECORDINGS} onDelete={onDelete} onClose={onClose} />)
    const [first, second] = screen.getAllByRole('listitem')
    expect(first.textContent).toContain('21:30')
    expect(first.textContent).toContain('3:05')
    expect(first.textContent).toContain('WebM')
    expect(second.textContent).toContain('21:42')
    expect(second.textContent).toContain('1:04')
    expect(second.textContent).toContain('M4A')
    expect(screen.getByLabelText('21:42 녹음 듣기').getAttribute('src')).toBe('blob:two')

    fireEvent.click(button('21:42 녹음 내려받기'))
    expect(model.downloadRecording).toHaveBeenCalledWith(RECORDINGS[1])
    expect(onDelete).not.toHaveBeenCalled()
    fireEvent.click(button('21:30 녹음 삭제'))
    expect(onDelete).toHaveBeenCalledWith('r1')
    expect(model.downloadRecording).toHaveBeenCalledTimes(1)
    fireEvent.click(button('닫기'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
  it('내려받기를 누르면 그 녹음을 알리고, 내려받은 녹음에는 표시가 붙는다 (P2-34 ③)', () => {
    const onDownloaded = vi.fn()
    render(<RecordingsModal recordings={[RECORDINGS[0], { ...RECORDINGS[1], downloaded: true }]} onDelete={onDelete} onDownloaded={onDownloaded} onClose={onClose} />)
    const [first, second] = screen.getAllByRole('listitem')
    expect(first.textContent).not.toContain('내려받음')
    expect(second.textContent).toContain('내려받음')
    fireEvent.click(button('21:30 녹음 내려받기'))
    expect(onDownloaded).toHaveBeenCalledWith('r1')
  })
})

describe('InstrumentSelectModal · InstrumentChangeModal', () => {
  const spies = { onSelect: vi.fn(), onRequest: vi.fn(), onClose: vi.fn() }

  it('악기 선택: 남은 자리를 보이고, 자리가 없는 악기는 꺼져 있다. 고르면 그 악기 id를 넘긴다', () => {
    render(<InstrumentSelectModal slots={ROOM.instrument_slots} getInstrumentUsage={usage} onSelect={spies.onSelect} onClose={spies.onClose} />)
    expect(dialog('악기 선택').getAttribute('aria-describedby')).toBeTruthy()
    expect(screen.getByText('연주할 악기를 선택하세요')).toBeTruthy()
    expect((button('베이스 자리 없음') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(button('베이스 자리 없음'))
    expect(spies.onSelect).not.toHaveBeenCalled()
    fireEvent.click(button('드럼 1/1 자리'))
    expect(spies.onSelect).toHaveBeenCalledWith('drums')
    fireEvent.click(button('기타 1/2 자리'))
    expect(spies.onSelect).toHaveBeenLastCalledWith('guitar')
    // 고른 뒤 닫는 것은 부르는 쪽이 한다
    expect(spies.onClose).not.toHaveBeenCalled()
  })

  it('악기 변경 요청: 지금 악기와 자리 없는 악기는 고를 수 없고, 고르면 요청을 보내고 닫는다', () => {
    render(<InstrumentChangeModal slots={ROOM.instrument_slots} myInstrument="guitar" getInstrumentUsage={usage} onRequest={spies.onRequest} onClose={spies.onClose} />)
    expect(within(dialog('악기 변경 요청')).getByText(/현재 악기: 기타/)).toBeTruthy()
    expect((button('기타 현재 악기') as HTMLButtonElement).disabled).toBe(true)
    expect((button('베이스 자리 없음') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(button('드럼 1/1 자리'))
    expect(spies.onRequest).toHaveBeenCalledWith('drums')
    expect(spies.onClose).toHaveBeenCalledTimes(1)
  })
})

describe('RoomSettingsModal', () => {
  type Fields = RoomSettingsForm['fields']
  const makeFields = (values: Partial<Fields['values']> = {}, over: Partial<Fields> = {}): Fields => ({
    values: {
      title: '금요일 잼', description: '소개', genre: '블루스', maxParticipants: 8, freeJoin: false,
      instrumentSlots: [{ instrument: 'guitar', count: 2 }, { instrument: 'bass', count: 0 }, { instrument: 'drums', count: 10 }],
      tags: ['초보환영', '우리끼리'],
      ...values,
    },
    set: vi.fn(), reset: vi.fn(),
    customTag: '', setCustomTag: vi.fn(), addCustomTag: vi.fn(), toggleTag: vi.fn(),
    setSlotCount: vi.fn(), addInstrument: vi.fn(), removeInstrument: vi.fn(),
    availableToAdd: [{ id: 'vocal', name: '보컬', icon: '🎤' }, { id: 'keyboard', name: '건반', icon: '🎹' }],
    totalSlots: 12,
    ...over,
  })
  const makeForm = (over: Partial<RoomSettingsForm> = {}) =>
    ({
      showRoomSettings: true, openRoomSettings: vi.fn(), closeRoomSettings: vi.fn(),
      fields: makeFields(),
      editIsPrivate: false, setEditIsPrivate: vi.fn(),
      editPasswordMode: 'keep', setEditPasswordMode: vi.fn(),
      editPassword: '', setEditPassword: vi.fn(),
      settingsSaving: false,
      invalidAttempts: 0, titleError: null, passwordError: null,
      handleSaveRoomSettings: vi.fn(),
      ...over,
    }) as unknown as RoomSettingsForm
  const settings = (form: RoomSettingsForm, room: DetailRoom = ROOM) => render(<RoomSettingsModal room={room} form={form} />)

  it('입력 검사에 걸린 이유는 그 칸 아래에 보이고 그 칸과 이어진다 — 첫 잘못된 칸으로 포커스가 간다', () => {
    Element.prototype.scrollIntoView = vi.fn()
    const room = { ...ROOM, has_password: false }
    const view = settings(makeForm({ editPasswordMode: 'set', editPassword: '1' }), room)
    expect(screen.queryByRole('alert')).toBeNull()
    view.rerender(<RoomSettingsModal room={room} form={makeForm({ editPasswordMode: 'set', editPassword: '1', invalidAttempts: 1, passwordError: '비밀번호는 6자 이상이어야 합니다.' })} />)
    const password = screen.getByLabelText('새 비밀번호')
    expect(screen.getByRole('alert').textContent).toBe('비밀번호는 6자 이상이어야 합니다.')
    expect(password.getAttribute('aria-invalid')).toBe('true')
    expect(password.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
    expect(document.activeElement).toBe(password)

    view.rerender(<RoomSettingsModal room={room} form={makeForm({ fields: makeFields({ title: '' }), invalidAttempts: 2, titleError: '방 제목을 입력하세요.' })} />)
    const title = screen.getByLabelText('방 제목 (필수)')
    expect(screen.getByRole('alert').textContent).toBe('방 제목을 입력하세요.')
    expect(title.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(title)
  })

  it('제목·설명·장르·인원을 고치면 그 값을 넘긴다', () => {
    const form = makeForm()
    settings(form)
    expect(dialog('합주실 설정')).toBeTruthy()
    const title = screen.getByLabelText('방 제목 (필수)') as HTMLInputElement
    expect(title.value).toBe('금요일 잼')
    fireEvent.change(title, { target: { value: '토요일 잼' } })
    expect(form.fields.set).toHaveBeenLastCalledWith({ title: '토요일 잼' })
    fireEvent.change(screen.getByLabelText('설명'), { target: { value: '새 소개' } })
    expect(form.fields.set).toHaveBeenLastCalledWith({ description: '새 소개' })
    fireEvent.change(screen.getByRole('combobox', { name: '장르' }), { target: { value: '재즈' } })
    expect(form.fields.set).toHaveBeenLastCalledWith({ genre: '재즈' })
    const max = screen.getByRole('combobox', { name: /최대 인원/ }) as HTMLSelectElement
    expect(max.value).toBe('8')
    fireEvent.change(max, { target: { value: '4' } })
    expect(form.fields.set).toHaveBeenLastCalledWith({ maxParticipants: 4 })
  })

  it('태그: 고른 태그는 눌린 모양, 누르면 그 태그를 뒤집고, 직접 쓴 태그를 더하고, 고른 태그를 뺀다', () => {
    const form = makeForm()
    settings(form)
    const tags = screen.getByRole('group', { name: '태그' })
    expect(within(tags).getByRole('button', { name: '초보환영' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(tags).getByRole('button', { name: '경력자' }).getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(within(tags).getByRole('button', { name: '경력자' }))
    expect(form.fields.toggleTag).toHaveBeenLastCalledWith('경력자')
    fireEvent.change(screen.getByRole('textbox', { name: '직접 쓴 태그' }), { target: { value: '금요일' } })
    expect(form.fields.setCustomTag).toHaveBeenCalledWith('금요일')
    expect(form.fields.addCustomTag).not.toHaveBeenCalled()
    fireEvent.click(within(tags).getByRole('button', { name: '추가' }))
    expect(form.fields.addCustomTag).toHaveBeenCalledTimes(1)
    // 입력칸에서 Enter도 태그를 더하고, 폼을 제출하지 않는다(기본 동작을 막는다 — 페이지가 다시 열리면 세션이 끊긴다)
    const pressEnter = (init: KeyboardEventInit = {}) => {
      const input = screen.getByRole('textbox', { name: '직접 쓴 태그' })
      const enter = createEvent.keyDown(input, { key: 'Enter', ...init })
      fireEvent(input, enter)
      return enter.defaultPrevented
    }
    expect(pressEnter()).toBe(true)
    expect(form.fields.addCustomTag).toHaveBeenCalledTimes(2)
    // 한글을 조합하는 중의 Enter는 더하지 않는다(제출도 하지 않는다)
    expect(pressEnter({ isComposing: true })).toBe(true)
    expect(form.fields.addCustomTag).toHaveBeenCalledTimes(2)
    // 다른 글쇠는 막지 않는다
    expect(fireEvent.keyDown(screen.getByRole('textbox', { name: '직접 쓴 태그' }), { key: 'a' })).toBe(true)
    expect(form.fields.addCustomTag).toHaveBeenCalledTimes(2)
    expect(within(screen.getByRole('list', { name: '고른 태그' })).getAllByRole('listitem')).toHaveLength(2)
    fireEvent.click(button('우리끼리 태그 빼기'))
    expect(form.fields.toggleTag).toHaveBeenLastCalledWith('우리끼리')
  })

  it('악기 구성: 자리 줄이기·늘리기는 한 자리씩(0과 10에서 멈춤), 빼기, 악기 추가', () => {
    const form = makeForm()
    settings(form)
    expect(screen.getByText(/모두 12자리/)).toBeTruthy()
    expect(screen.getByLabelText('기타 2자리')).toBeTruthy()
    fireEvent.click(button('기타 자리 줄이기'))
    expect(form.fields.setSlotCount).toHaveBeenLastCalledWith('guitar', 1)
    fireEvent.click(button('기타 자리 늘리기'))
    expect(form.fields.setSlotCount).toHaveBeenLastCalledWith('guitar', 3)
    expect((button('베이스 자리 줄이기') as HTMLButtonElement).disabled).toBe(true)
    expect((button('베이스 자리 늘리기') as HTMLButtonElement).disabled).toBe(false)
    expect((button('드럼 자리 늘리기') as HTMLButtonElement).disabled).toBe(true)
    expect((button('드럼 자리 줄이기') as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(button('베이스 빼기'))
    expect(form.fields.removeInstrument).toHaveBeenCalledWith('bass')
    const add = screen.getByRole('combobox', { name: '악기 추가' })
    expect(within(add).getAllByRole('option').map((o) => o.textContent)).toEqual(['+ 악기 추가', '보컬', '건반'])
    fireEvent.change(add, { target: { value: 'keyboard' } })
    expect(form.fields.addInstrument).toHaveBeenCalledWith('keyboard')
    cleanup()
    settings(makeForm({ fields: makeFields({}, { availableToAdd: [] }) }))
    expect(screen.queryByRole('combobox', { name: '악기 추가' })).toBeNull()
  })

  it('참여 방식·공개 여부: 체크 상태와 설명이 값을 따르고, 공개 체크는 비공개 값을 뒤집어 넘긴다', () => {
    const form = makeForm()
    settings(form)
    const free = screen.getByRole('switch', { name: '자유 참여' }) as HTMLInputElement
    expect(free.checked).toBe(false)
    expect(screen.getByText('방장이 승인해야 연주자로 참여할 수 있습니다')).toBeTruthy()
    fireEvent.click(free)
    expect(form.fields.set).toHaveBeenCalledWith({ freeJoin: true })
    const shown = screen.getByRole('switch', { name: '합주실 목록에 공개' }) as HTMLInputElement
    expect(shown.checked).toBe(true)
    expect(screen.getByText('합주실 목록에 표시됩니다')).toBeTruthy()
    fireEvent.click(shown)
    expect(form.setEditIsPrivate).toHaveBeenCalledWith(true)
    cleanup()
    settings(makeForm({ fields: makeFields({ freeJoin: true }), editIsPrivate: true }))
    expect((screen.getByRole('switch', { name: '자유 참여' }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('누구나 바로 연주자로 참여할 수 있습니다')).toBeTruthy()
    expect((screen.getByRole('switch', { name: '합주실 목록에 공개' }) as HTMLInputElement).checked).toBe(false)
    expect(screen.getByText(/목록에 보이지 않습니다/)).toBeTruthy()
  })

  it('비밀번호: 그대로·변경·해제를 고르고, 변경일 때만 새 비밀번호 칸이 있다. 비밀번호가 없는 방은 설정만', () => {
    const form = makeForm()
    settings(form)
    expect(screen.getByText('비밀번호 (설정됨)')).toBeTruthy()
    const mode = screen.getByRole('combobox', { name: '비밀번호 바꾸기' })
    expect(within(mode).getAllByRole('option').map((o) => o.textContent)).toEqual(['그대로', '변경', '해제'])
    expect(screen.queryByLabelText('새 비밀번호')).toBeNull()
    fireEvent.change(mode, { target: { value: 'clear' } })
    expect(form.setEditPasswordMode).toHaveBeenCalledWith('clear')
    cleanup()
    const setting = makeForm({ editPasswordMode: 'set' })
    settings(setting, { ...ROOM, has_password: false })
    expect(screen.getByText('비밀번호 (없음)')).toBeTruthy()
    expect(within(screen.getByRole('combobox', { name: '비밀번호 바꾸기' })).getAllByRole('option').map((o) => o.textContent)).toEqual(['그대로', '설정'])
    fireEvent.change(screen.getByLabelText('새 비밀번호'), { target: { value: 'secret12' } })
    expect(setting.setEditPassword).toHaveBeenCalledWith('secret12')
  })

  it('서버가 공개 여부·비밀번호 값을 주지 않는 방에는 그 칸이 없다', () => {
    settings(makeForm(), { ...ROOM, is_private: undefined, has_password: undefined })
    expect(screen.queryByRole('switch', { name: '합주실 목록에 공개' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: '비밀번호 바꾸기' })).toBeNull()
    expect(screen.getByRole('switch', { name: '자유 참여' })).toBeTruthy()
  })

  it('저장은 저장을, 취소와 닫기는 닫기를 부른다. 저장하는 동안은 둘 다 꺼진다', () => {
    const form = makeForm()
    settings(form)
    fireEvent.click(button('저장'))
    expect(form.handleSaveRoomSettings).toHaveBeenCalledTimes(1)
    expect(form.closeRoomSettings).not.toHaveBeenCalled()
    fireEvent.click(button('취소'))
    expect(form.closeRoomSettings).toHaveBeenCalledTimes(1)
    fireEvent.click(button('닫기'))
    expect(form.closeRoomSettings).toHaveBeenCalledTimes(2)
    expect(form.handleSaveRoomSettings).toHaveBeenCalledTimes(1)
    cleanup()
    settings(makeForm({ settingsSaving: true }))
    expect((button('저장 중…') as HTMLButtonElement).disabled).toBe(true)
    expect((button('취소') as HTMLButtonElement).disabled).toBe(true)
  })
})
