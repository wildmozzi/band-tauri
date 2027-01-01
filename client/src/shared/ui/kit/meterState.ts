/**
 * 레벨 막대(Meter)와 내려오는 움직임(levelMotion — 레벨이 올 때 받는 조각)이 같이 쓰는 것: 막대마다 마지막으로 그린 것, 가리는 양을 쓰는 법,
 * 움직임을 거는 함수의 자리. 첫 화면 묶음에 실린다(Meter가 쓴다) — 움직임 자체는 여기 없다.
 */

/** 다 꺼진 막대의 가리는 양(%): 100보다 조금 더 민다 — 막대 위치가 소수 px일 때 끝에 1px이 남는다 */
export const METER_OFF = 102

/**
 * 막대마다 마지막으로 그린 것.
 * - shift: 마지막으로 온 값(켜진 칸을 가리는 양 %, 0 = 다 켜짐), inline: 인라인 스타일에 적혀 있는 값(내려오는 동안에는 shift보다 옛 값일 수 있다)
 * - fall: 내려오는 중이면 그 움직임(levelMotion이 만들고 읽는다)
 */
export interface MeterShown {
  shift: number
  vertical: boolean
  off: boolean
  inline: number
  fall: { stop: () => void } | null
}
export const meterShown = new WeakMap<HTMLElement, MeterShown>()

export const meterShift = (vertical: boolean, shift: number) => (vertical ? `translateY(${shift}%)` : `translateX(${-shift}%)`)
export const meterBack = (vertical: boolean, shift: number) => (vertical ? `translateY(${-shift}%)` : `translateX(${shift}%)`)

/**
 * 내려오는 움직임을 거는 함수 — 첫 화면에는 없고 레벨이 오기 시작하면 받는 조각(levelMotion)이 넣는다. 없는 동안은 바로 그린다.
 * 움직임을 걸었으면(또는 가던 움직임에 맡겼으면) true, 바로 그려야 하면 false를 돌려준다
 */
export type MeterFall = (bar: HTMLElement, win: HTMLElement, inner: HTMLElement, shift: number, last: MeterShown) => boolean
let fall: MeterFall | null = null
export function setMeterFall(next: MeterFall | null): void {
  fall = next
}
export function meterFall(): MeterFall | null {
  return fall
}

/**
 * true인 동안 막대는 내려오는 움직임 없이 온 값을 바로 그린다 — 그리기를 쉬었다가(데스크톱 앱 창 최소화, levelPaint) 다시 그리는
 * 첫 번에 켠다. 쉬기 전에 보이던 옛 값에서 천천히 내려오지 않고 지금 값에 바로 선다
 */
let still = false
export function setMeterStill(next: boolean): void {
  still = next
}
export function meterStill(): boolean {
  return still
}
