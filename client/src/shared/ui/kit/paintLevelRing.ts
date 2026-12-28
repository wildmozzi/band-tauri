/** 고리마다 마지막으로 그린 밝기 단계(0~STEPS) */
const shown = new WeakMap<HTMLElement, number>()
const STEPS = 8

/**
 * 사진 고리(LevelRing의 켜지는 겹)를 그 레벨(0~1)로 밝힌다. 레벨 막대를 그리는 같은 자리에서 부른다(구독·타이머·프레임 콜백을 따로 두지 않는다).
 * 밝기는 8단계로 맞추고 전과 같으면 아무것도 쓰지 않는다. 작은 소리도 보이게 제곱근 곡선을 쓴다(레벨 0.25 → 밝기 절반).
 * 바꾸는 것은 opacity 하나이고 **움직임(transition·animation)은 걸지 않는다** — 값이 올 때마다 움직임을 새로 걸면 그 시작만으로
 * 합주실의 메인 스레드 사용이 초당 5 ms쯤 늘었다(측정: docs/overhaul/ui-aplus-design.md "움직임의 비용"). 고리는 옅은 빛이라 단계가 눈에 띄지 않는다
 */
export function paintLevelRing(lit: HTMLElement | null | undefined, level: number): void {
  if (!lit) return
  const step = level > 0 ? Math.round(Math.sqrt(Math.min(level, 1)) * STEPS) : 0
  if ((shown.get(lit) ?? 0) === step) return
  shown.set(lit, step)
  lit.style.opacity = step === 0 ? '' : String(step / STEPS)
}
