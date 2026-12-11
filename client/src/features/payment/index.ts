// features/payment 공개 API — 요금제·결제·구독 상태. 다른 기능·app은 이 파일로만 import한다(docs/frontend-architecture.md).
// 결제 화면 4개는 라우트에 들어갈 때 받는다 — 받는 함수만 내보내고 라우트(app/routeScreen)가 경계를 붙인다
export { loadPayment, loadPaymentFail, loadPaymentSuccess, loadPricing } from './lazyScreens'
export { PlanStatus } from './PlanStatus'
export { PremiumProvider } from './PremiumContext'
export { PremiumModal } from './PremiumModal'
export { ALL_PLAN_FEATURES, NO_PAID_ONLY_NOTICE, PLANNED_NOTICE, plannedFeaturesFor } from './planFeatures'
export { PLAN_NAMES, PLAN_TERM_LABEL } from './plans'
export { usePremium } from './usePremium'
export type { PaymentPreviewProps } from './dev/PaymentPreview'
/** 결제 화면 미리보기(/dev/shell). 조건을 여기 직접 쓴다 — 운영 빌드에 미리보기 묶음이 생기지 않게 */
export const loadPaymentPreview = import.meta.env.DEV || import.meta.env.VITE_UI_PREVIEW === 'true' ? () => import('./dev/PaymentPreview') : null
