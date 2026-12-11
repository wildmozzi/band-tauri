/**
 * 요금제 이름표의 단일 출처: 어떤 요금제가 있는지, 화면에 적는 이름, 바깥에서 온 값이 요금제인지 검사.
 *
 * 주소(?plan=)·저장소·서버 응답에서 온 글자는 반드시 여기 검사를 거친 뒤에 객체의 키로 쓴다 —
 * `PLAN_INFO[값]`처럼 바로 찾으면 'constructor'·'toString' 같은 물려받은 키가 통과한다.
 * 가격은 여기 두지 않는다(서버 가격표가 기준 — planPrices.ts).
 */
export const USER_PLANS = ['free', 'standard', 'pro'] as const
export type UserPlan = (typeof USER_PLANS)[number]

export const PAID_PLANS = ['standard', 'pro'] as const
export type PaidPlan = (typeof PAID_PLANS)[number]

export function isUserPlan(value: unknown): value is UserPlan {
  return (USER_PLANS as readonly unknown[]).includes(value)
}

export function isPaidPlan(value: unknown): value is PaidPlan {
  return (PAID_PLANS as readonly unknown[]).includes(value)
}

/** 화면에 적는 요금제 이름 */
export const PLAN_NAMES = {
  free: '무료 플랜',
  standard: 'Standard 플랜',
  pro: 'Pro 플랜',
} as const satisfies Record<UserPlan, string>

/**
 * 한 번 결제로 쓰는 기간 — 서버는 결제 한 번에 그 요금제를 30일 열고, 자동결제(정기 결제)는 없다.
 * 화면은 "매월 자동결제"·"/월"·"다음 결제일"처럼 서버가 하지 않는 일을 말하지 않는다.
 * TODO(P2-43): 정기 결제를 붙이면 이 기간·문구와 결제 안내를 함께 바꾼다
 */
export const PLAN_TERM_DAYS = 30
/** 가격 뒤에 붙이는 기간: '₩2,900' + ' / 30일' */
export const PLAN_PERIOD_SUFFIX = ` / ${PLAN_TERM_DAYS}일`
/** 결제 주기 칸에 적는 글 */
export const PLAN_TERM_LABEL = `${PLAN_TERM_DAYS}일 이용 (자동결제 없음)`
