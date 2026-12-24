// 팝업(Popover)을 버튼의 위·아래 어느 쪽에 띄울지: 남는 세로 자리를 재고(verticalBounds) 고른다(fitSide)

/** 버튼과 팝업 사이 틈(Popover.module.css의 .below·.above와 같다) */
const ANCHOR_GAP = 6

/** 세로 자리: 화면과, overflow로 자르는 조상들(스크롤 칸 등)이 겹치는 범위 */
export function verticalBounds(from: HTMLElement): { top: number; bottom: number } {
  let top = 0
  let bottom = window.innerHeight
  for (let node = from.parentElement; node && node !== document.body; node = node.parentElement) {
    const s = getComputedStyle(node)
    // 세로로 자르는지만 본다(overflow-x만 clip인 조상은 세로로 자르지 않는다. overflow-x가 hidden·auto면 overflow-y는 auto로 계산된다)
    if (s.overflowY === 'visible') continue
    const r = node.getBoundingClientRect()
    top = Math.max(top, r.top)
    bottom = Math.min(bottom, r.bottom)
  }
  return { top, bottom }
}

/**
 * 고른 쪽에 들어가면 그쪽, 아니면 반대쪽에 들어갈 때만 반대쪽. 둘 다 안 들어가면 고른 쪽 그대로(내용은 칸이 스크롤한다).
 * 높이를 잴 수 없으면(0 — 배치가 없는 jsdom, 아직 그려지지 않은 팝업) 고른 쪽 그대로 둔다.
 */
export function fitSide(
  side: 'bottom' | 'top',
  height: number,
  anchor: { top: number; bottom: number },
  bounds: { top: number; bottom: number },
): 'bottom' | 'top' {
  const room = { top: anchor.top - ANCHOR_GAP - bounds.top, bottom: bounds.bottom - anchor.bottom - ANCHOR_GAP }
  const other = side === 'top' ? 'bottom' : 'top'
  if (height <= 0 || height <= room[side]) return side
  return height <= room[other] ? other : side
}
