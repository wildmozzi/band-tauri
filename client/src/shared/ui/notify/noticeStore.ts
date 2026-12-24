/**
 * 앱 전역 알림 줄(토스트)과 확인 창의 상태 (P2-42 ⑦ — 브라우저 alert·confirm·prompt 대신).
 * 어디서나(훅·이벤트 처리·native) 부르면 앱 루트의 NoticeHost가 그린다. React 바깥 모듈 상태라 Provider가 없다.
 * - showNotice: 잠깐 떴다 사라지는 안내(info·warn) 또는 실패(bad). 막지 않는다 — 다음 일을 계속할 수 있다.
 * - askConfirm: 되돌릴 수 없는 일 앞의 확인. kit Dialog로 뜨고 답(true/false)을 돌려준다. 그릴 곳(NoticeHost)이 없으면 false.
 * - showCopyText: 클립보드를 못 쓸 때 직접 복사할 수 있게 글을 고른 채 보여 주는 창.
 */

export type NoticeTone = 'info' | 'warn' | 'bad'

export interface NoticeItem {
  id: number
  message: string
  tone: NoticeTone
}

export interface ConfirmOptions {
  /** 창 제목 — 묻는 말(예: "합주실을 삭제할까요?") */
  title: string
  /** 제목 아래 설명(무엇이 일어나는지) */
  message?: string
  /** 하겠다 버튼 글(예: "삭제") */
  confirmLabel: string
  /** 그만두기 버튼 글(기본 "취소") */
  cancelLabel?: string
  /** 되돌릴 수 없는 일(삭제 등) — 하겠다 버튼이 위험 색이 된다 */
  danger?: boolean
}

export interface ConfirmRequest extends ConfirmOptions {
  id: number
}

export interface CopyRequest {
  id: number
  /** 무엇을 복사하는지(예: "초대 링크") */
  label: string
  text: string
}

export interface NoticeState {
  notices: readonly NoticeItem[]
  confirm: ConfirmRequest | null
  copy: CopyRequest | null
}

/** 한 번에 보이는 알림 수 — 넘으면 오래된 것부터 내린다 */
export const MAX_NOTICES = 3

let state: NoticeState = { notices: [], confirm: null, copy: null }
let nextId = 1
let resolveConfirm: ((ok: boolean) => void) | null = null
let hosts = 0
const listeners = new Set<() => void>()

function set(next: NoticeState) {
  state = next
  for (const l of listeners) l()
}

export function subscribeNotices(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getNoticeState(): NoticeState {
  return state
}

/** 알림 줄 하나를 띄운다. 같은 글이 이미 떠 있으면 그것을 새로 띄운 것으로 바꾼다(겹쳐 쌓이지 않게) */
export function showNotice(message: string, tone: NoticeTone = 'info'): void {
  const rest = state.notices.filter(n => n.message !== message)
  const notices = [...rest, { id: nextId++, message, tone }].slice(-MAX_NOTICES)
  set({ ...state, notices })
}

export function dismissNotice(id: number): void {
  if (!state.notices.some(n => n.id === id)) return
  set({ ...state, notices: state.notices.filter(n => n.id !== id) })
}

/** 확인 창을 띄우고 답을 기다린다. 앞의 확인이 아직 열려 있으면 그것은 "취소"로 끝난다 */
export function askConfirm(options: ConfirmOptions): Promise<boolean> {
  if (hosts === 0) return Promise.resolve(false)
  resolveConfirm?.(false)
  return new Promise<boolean>(resolve => {
    resolveConfirm = resolve
    set({ ...state, confirm: { ...options, id: nextId++ } })
  })
}

/** 열린 확인 창에 답한다(NoticeHost가 버튼·Esc·바깥 누르기로 부른다) */
export function answerConfirm(ok: boolean): void {
  const resolve = resolveConfirm
  resolveConfirm = null
  if (state.confirm) set({ ...state, confirm: null })
  resolve?.(ok)
}

/** 직접 복사하도록 글을 보여 준다 */
export function showCopyText(label: string, text: string): void {
  set({ ...state, copy: { id: nextId++, label, text } })
}

export function closeCopyText(): void {
  if (state.copy) set({ ...state, copy: null })
}

/** NoticeHost가 붙고 떨어질 때 센다 — 그릴 곳이 없으면 확인은 기다리지 않고 false */
export function registerNoticeHost(): () => void {
  hosts += 1
  return () => {
    hosts -= 1
    if (hosts === 0) answerConfirm(false)
  }
}

/** 시험용: 상태를 처음으로 */
export function resetNotices(): void {
  resolveConfirm?.(false)
  resolveConfirm = null
  set({ notices: [], confirm: null, copy: null })
}
