/**
 * 시험용 도우미: 알림 줄에 뜬 글을 읽고, 확인 창(askConfirm)에 정해 둔 답을 한다 — NoticeHost를 그리지 않는 훅·화면 시험에서 쓴다.
 * 앱 코드는 import하지 않는다.
 */
import { answerConfirm, getNoticeState, registerNoticeHost, resetNotices as resetStore, subscribeNotices, type ConfirmRequest, type NoticeItem } from './noticeStore'

const activeStubs = new Set<ConfirmStub>()
/** 시험용 그릴 곳: NoticeHost 없이도 알림이 쌓이게 하고(noticeMessages로 읽는다), stubConfirm이 없을 때의 확인에는 "취소"로 답한다 */
let testHost: (() => void) | null = null

function installTestHost() {
  if (testHost) return
  const unregister = registerNoticeHost()
  let seen: ConfirmRequest | null = null
  const unsubscribe = subscribeNotices(() => {
    const req = getNoticeState().confirm
    if (!req || req === seen || activeStubs.size > 0) return
    seen = req
    queueMicrotask(() => {
      if (getNoticeState().confirm === req) answerConfirm(false)
    })
  })
  testHost = () => {
    unsubscribe()
    unregister()
  }
}

/** 시험용 그릴 곳을 뗀다 — 진짜 NoticeHost를 그리는 시험, "그릴 곳이 없을 때"를 보는 시험에서 */
export function removeTestHost(): void {
  testHost?.()
  testHost = null
}

/** 알림·확인 상태를 처음으로 하고 남은 stubConfirm을 끝낸다(beforeEach·afterEach에서). 시험용 그릴 곳을 붙인다 */
export function resetNotices(): void {
  for (const stub of [...activeStubs]) stub.restore()
  installTestHost()
  resetStore()
}

/** 지금 떠 있는 알림 글(오래된 것부터) */
export const noticeMessages = (): string[] => getNoticeState().notices.map(n => n.message)

/** 지금 떠 있는 알림(글과 tone) */
export const noticeItems = (): readonly NoticeItem[] => getNoticeState().notices

/** stubConfirm이 돌려주는 것: 물은 것들, 다음에 할 답(바꿀 수 있다), 끝내기 */
export interface ConfirmStub {
  readonly requests: ConfirmRequest[]
  answer: boolean
  restore: () => void
}

/**
 * 확인 창이 뜰 때마다 stub.answer로 답한다(시험 중에 바꿀 수 있다). 물은 것은 requests에 쌓인다. 끝나면 restore()를 부른다.
 * 그릴 곳이 하나 더 붙은 것처럼 센다 — 붙은 곳이 없으면 askConfirm은 묻지 않고 false다.
 */
export function stubConfirm(answer: boolean): ConfirmStub {
  const unregister = registerNoticeHost()
  let seen: ConfirmRequest | null = null
  const stub: ConfirmStub = {
    requests: [],
    answer,
    restore: () => {
      if (!activeStubs.delete(stub)) return
      unsubscribe()
      unregister()
    },
  }
  const unsubscribe = subscribeNotices(() => {
    const req = getNoticeState().confirm
    if (!req || req === seen) return
    seen = req
    stub.requests.push(req)
    const ok = stub.answer
    queueMicrotask(() => answerConfirm(ok))
  })
  activeStubs.add(stub)
  return stub
}
