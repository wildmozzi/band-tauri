// 결제 화면은 라우트에 들어갈 때 내려받는다(P3-2 ③-2): 토스 SDK·결제 화면 CSS가 메인 번들에서 빠진다.
// PremiumProvider·PlanStatus 등 앱 전역에서 쓰는 것은 index.ts에서 그대로 즉시 로드한다.
// 여기서는 받는 함수만 내보낸다 — 받기 실패 안내(다시 시도·새로고침)와 경계는 라우트가 붙인다(app/routeScreen)

export const loadPricing = () => import('./Pricing')
export const loadPayment = () => import('./Payment')
export const loadPaymentSuccess = () => import('./PaymentSuccess')
export const loadPaymentFail = () => import('./PaymentFail')
