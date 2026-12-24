import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { askConfirm, setNoticeAnchor, type ConfirmOptions } from './noticeStore'

/**
 * 이 화면(컴포넌트)이 묻는 askConfirm. 화면이 내려가면(강퇴·세션 종료·로그인 만료로 이동) 아직 열린 확인은 취소로 닫힌다 —
 * 내려간 화면의 삭제·이동이 나중에 실행되지 않는다.
 */
export function useAskConfirm(): (options: ConfirmOptions) => Promise<boolean> {
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    const c = new AbortController()
    controller.current = c
    return () => {
      c.abort()
      if (controller.current === c) controller.current = null
    }
  }, [])
  // 붙기 전(첫 그리기 중)에는 물을 일이 없다 — 이벤트 처리에서 부른다. 내려간 뒤에 부르면 묻지 않고 false
  return useCallback((options: ConfirmOptions) => askConfirm(options, controller.current?.signal ?? AbortSignal.abort()), [])
}

/** 이 요소 안(위쪽)에 알림 줄을 놓는다 — 화면 아래 가운데에 조작이 몰린 화면(데스크톱 합주실)이 조작 없는 자리를 준다 */
export function useNoticeAnchor(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    return setNoticeAnchor(el)
  }, [ref])
}
