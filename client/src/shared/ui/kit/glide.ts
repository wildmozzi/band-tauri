/**
 * 합성 단계에서만 도는 움직임 하나(transform·opacity)를 건다 — 웹 관람의 VU 바늘이 쓴다(화면에 하나뿐인 것에만 쓴다:
 * 사진 고리처럼 여럿인 것에 걸었더니 시작 비용이 합주실에서 초당 5 ms쯤이라 고리는 움직임 없이 바로 바꾼다).
 * 움직임은 from에서 시작해 요소의 제 값(인라인 스타일로 미리 써 둔 가는 값)으로 간다. 끝나면 흔적 없이 사라진다(fill 없음).
 * 지원하지 않는 곳(jsdom, 아주 옛 브라우저)과 "움직임 줄이기" 설정에서는 null — 값은 이미 써 뒀으므로 바로 바뀐다.
 *
 * 비용(측정: docs/overhaul/ui-aplus-design.md "움직임의 비용"): 움직임을 새로 걸 때마다 합성 스레드가 "시작했다"고 알려 메인 스레드
 * 프레임이 하나 더 생긴다 — CSS transition이든 Web Animations든, 시작 시각을 직접 정하든 같다. 그래서 값이 바뀔 때만 걸고,
 * 움직임이 다음 값이 오기 전에 끝나지 않게 길이를 값이 오는 간격(100 ms)보다 길게 잡는다(끝나는 것도 프레임을 하나 만든다).
 * 바늘이 실제로 움직이게 하고 재니(리뷰 #378 M3) 웹 PC에서 방송 막대와 바늘이 함께 초당 13~17 ms를 더했다(느린 상태 기준) — 공짜가 아니다.
 * 보이지 않는 요소(display: none)에 걸면 더 든다 — 숨기는 화면에서는 부르지 않는다.
 */
export function glide(el: HTMLElement, from: Keyframe, ms: number): Animation | null {
  if (typeof el.animate !== 'function' || reducedMotion()) return null
  // 가는 값은 요소의 제 값이다(끝 키프레임을 비우면 그 값으로 간다). offset 0을 꼭 적는다 — 키프레임이 하나뿐이면 규격상 그 자리가
  // 끝(offset 1)이라, 적지 않으면 "제 값에서 from으로" 거꾸로 돌고 끝나면 제 값으로 뛴다(리뷰 #382 H2)
  return el.animate([{ ...from, offset: 0 }], { duration: ms, easing: 'linear' })
}

/** 움직이는 값 하나의 기록: 가는 값(to), 출발한 값(from)과 시각(at), 걸어 둔 움직임 */
export interface Glide {
  to: number
  from: number
  at: number
  animation: Animation | null
}

/** 지금 화면에 보이는 값: 움직이는 중이면 출발한 값과 가는 값 사이(시간에 비례 — 곡선이 linear다) */
export function glideSeen(g: Glide, now: number, ms: number): number {
  return g.to + (g.from - g.to) * Math.min(1, Math.max(0, 1 - (now - g.at) / ms))
}

let motionQuery: MediaQueryList | null | undefined
/** "움직임 줄이기" 설정인가 */
export function reducedMotion(): boolean {
  if (motionQuery === undefined) motionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
  return motionQuery?.matches ?? false
}

/** 시험용: 설정을 다시 읽게 한다(matchMedia를 바꿔 끼운 뒤) */
export function resetReducedMotion(): void {
  motionQuery = undefined
}
