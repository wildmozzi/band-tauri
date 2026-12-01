import { useSyncExternalStore } from 'react'

/**
 * 이 폭 이하에서는 머리글 한 줄에 메뉴와 계정 항목(요금제·프로필·이메일·로그아웃)이 다 들어가지 않아 계정 항목을 계정 메뉴 버튼으로 접는다.
 * 모양만이 아니라 구조(펼치는 계정 메뉴, 그 안으로 옮겨 가는 항목)가 달라지므로 CSS가 아니라 여기서 정한다 —
 * 두 구조를 다 그려 두고 CSS로 하나를 숨기면 같은 링크·버튼이 문서에 두 번 생긴다. 주 메뉴는 구조가 같아 CSS만으로 옆으로 민다.
 */
export const COMPACT_HEADER_QUERY = '(max-width: 900px)'

const media = () => (typeof window.matchMedia === 'function' ? window.matchMedia(COMPACT_HEADER_QUERY) : null)

function subscribe(onChange: () => void): () => void {
  const list = media()
  list?.addEventListener('change', onChange)
  return () => list?.removeEventListener('change', onChange)
}

/** 좁은 머리글(계정 메뉴 버튼)로 그려야 하는가. matchMedia가 없는 환경은 넓은 머리글 */
export function useCompactHeader(): boolean {
  return useSyncExternalStore(subscribe, () => media()?.matches ?? false)
}
