import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Icon, Notice, Panel, Tag, UiButton, uiFocusRing, uiText } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import { MAX_PERFORMERS } from '../../../native/engineApi'
import { ALL_PLAN_FEATURES, NO_PAID_ONLY_NOTICE, PLAN_COMPARISON } from '../planFeatures'
import { priceLabel, type PlanPricesState } from '../planPrices'
import { PLAN_NAMES, PLAN_PERIOD_SUFFIX, PLAN_TERM_DAYS, type UserPlan } from '../plans'
import { IncludedFeatures, PlannedFeatures } from './PlanFeatures'
import styles from './PricingView.module.css'

interface PlanCard {
  id: UserPlan
  subtitle: string
  start: string
  note: string
}

const PLAN_CARDS: readonly PlanCard[] = [
  { id: 'free', subtitle: '체험용', start: '무료로 시작하기', note: '처음 온라인 합주를 시도하는 분께 추천' },
  { id: 'standard', subtitle: '가성비 최적', start: 'Standard 시작하기', note: '녹음 보관·공유 기능 준비 중' },
  { id: 'pro', subtitle: '크루·밴드용', start: 'Pro 시작하기', note: '밴드 관리·예약 기능 준비 중' },
]

// TODO(P2-43): 요금제 바꾸기 규칙(올리기·같은 요금제 연장·내리기 예약)이 들어오면 첫 답을 그 규칙대로 구체화한다 — 그 전까지는 규칙과 어긋나지 않게 중립으로 둔다
const FAQ = [
  {
    q: '자동으로 결제되나요?',
    a: `아니요. 자동결제(정기 결제)는 없습니다. 한 번 결제하면 ${PLAN_TERM_DAYS}일 동안 이용할 수 있고, 계속 쓰려면 다시 결제하면 됩니다.`,
  },
  { q: '무료 플랜에서 Pro로 바로 업그레이드 가능한가요?', a: '네, 가능합니다. Standard를 거치지 않고 바로 Pro 플랜을 결제할 수 있습니다.' },
  {
    q: '녹음 파일이 삭제되면 복구할 수 있나요?',
    a: '아니요. 녹음은 지금 내 기기에만 저장되고 서버에 보관하지 않으므로, 삭제한 파일은 복구할 수 없습니다. 클라우드 저장은 준비 중입니다.',
  },
  { q: '팀 계정으로 결제할 수 있나요?', a: '아직은 개인 단위 결제만 됩니다. 팀/밴드 관리 기능은 준비 중입니다.' },
]

const STEPS = [
  { title: '무료로 체험', lines: ['회원가입 후 바로 합주 시작', `최대 ${MAX_PERFORMERS}명까지 함께 연주 가능`] },
  { title: '필요에 맞는 플랜 선택', lines: ['가끔 합주 → Standard', '정기 밴드 활동 → Pro'] },
  { title: `결제하고 ${PLAN_TERM_DAYS}일 이용`, lines: ['자동결제 없이 한 번씩 결제', '계속 쓰려면 다시 결제'] },
]

/** 무료로 내리기 요청 뒤의 안내: info = 서버가 무료라고 답함, warn = 아직 유료이거나 확인하지 못함 */
export interface PlanChangeNotice {
  tone: 'info' | 'warn'
  message: string
}

/**
 * 내 요금제를 아는 정도.
 * guest = 로그인 전(현재 플랜 없음, 세 버튼 모두 켜짐) · ready = 서버가 답함(그 카드가 "현재 플랜"이고 꺼짐) ·
 * loading·failed = 서버 답을 기다리는 중·받지 못함 — 현재 플랜을 표시하지 않고 세 버튼을 모두 끈다(이유는 버튼 아래)
 */
export type MyPlan =
  | { status: 'guest' }
  | { status: 'ready'; current: UserPlan }
  | { status: 'loading' }
  | { status: 'failed'; retry: () => void }

/** 요금제를 몰라 버튼이 꺼져 있을 때 버튼 아래에 적는 이유 */
const UNKNOWN_PLAN_REASON = { loading: '내 요금제를 확인하는 중입니다.', failed: '내 요금제를 확인하지 못했습니다.' }

export interface PricingViewProps {
  myPlan: MyPlan
  /** 서버 가격표 — 받는 중·못 받았을 때는 가격 자리에 줄표, 못 받았으면 다시 시도 안내 */
  prices: PlanPricesState
  onSelect: (plan: UserPlan) => void
  planChange?: PlanChangeNotice | null
  onDismissPlanChange?: () => void
}

/**
 * 요금제 화면의 모양: 소개, 유료 전용 기능이 없다는 안내, 요금제 카드 셋, 비교표, 자주 묻는 질문, 시작하기.
 * 요금제 변경 결과·가격표 실패·요금제 확인 실패 안내는 화면 아래에 떠 있다 — 휴대폰에서 누른 자리(카드 맨 아래)에서도 보이고, 카드를 밀지 않는다.
 * 그리기만 한다 — 버튼이 무엇을 하는지(로그인 화면·결제 화면·무료로 내리기)는 Pricing이 정한다.
 */
export function PricingView({ myPlan, prices, onSelect, planChange = null, onDismissPlanChange }: PricingViewProps) {
  const unknownReason = myPlan.status === 'loading' || myPlan.status === 'failed' ? UNKNOWN_PLAN_REASON[myPlan.status] : null
  // 결과 안내가 뜨면 포커스를 그리로 옮긴다 — 확인 창이 닫히며 돌아갈 버튼이 꺼졌을 수 있다(body로 빠지지 않게)
  const planChangeRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (planChange) planChangeRef.current?.focus()
  }, [planChange])

  return (
    <div className={cx(uiText, styles.page)}>
      <header className={styles.hero}>
        <p className={styles.eyebrow}>Pricing</p>
        <h1 className={styles.title}>합주의 새로운 경험을 시작하세요</h1>
        <p className={styles.lead}>무료 체험부터 전문 밴드용까지, 당신에게 맞는 플랜을 선택하세요.</p>
      </header>

      <Notice className={styles.notice} data-testid="pricing-notice">
        {NO_PAID_ONLY_NOTICE}
      </Notice>

      <div className={styles.plans} aria-busy={prices.status === 'loading' || myPlan.status === 'loading'}>
        {PLAN_CARDS.map((plan) => (
          <PlanCardView
            key={plan.id}
            plan={plan}
            price={priceLabel(prices, plan.id)}
            current={myPlan.status === 'ready' && myPlan.current === plan.id}
            unavailable={unknownReason}
            onSelect={onSelect}
          />
        ))}
      </div>

      <div className={styles.floating}>
        {prices.status === 'failed' && (
          <Notice
            tone="warn"
            role="alert"
            className={styles.floatingNotice}
            actions={
              <UiButton touch size="sm" onClick={prices.retry}>
                다시 시도
              </UiButton>
            }
          >
            요금제 가격을 불러오지 못했습니다.
          </Notice>
        )}
        {myPlan.status === 'failed' && (
          <Notice
            tone="warn"
            role="alert"
            className={styles.floatingNotice}
            actions={
              <UiButton touch size="sm" onClick={myPlan.retry}>
                다시 확인
              </UiButton>
            }
          >
            내 요금제를 확인하지 못해 요금제를 바꿀 수 없습니다.
          </Notice>
        )}
        {planChange && (
          <div ref={planChangeRef} tabIndex={-1} className={cx(uiFocusRing, styles.floatingFocus)}>
            <Notice
              tone={planChange.tone}
              role={planChange.tone === 'info' ? 'status' : 'alert'}
              className={styles.floatingNotice}
              actions={
                <UiButton touch size="sm" onClick={onDismissPlanChange}>
                  닫기
                </UiButton>
              }
            >
              {planChange.message}
            </Notice>
          </div>
        )}
      </div>

      <Comparison />

      <Section title="자주 묻는 질문">
        <dl className={styles.faq}>
          {FAQ.map(({ q, a }) => (
            <div key={q} className={styles.faqItem}>
              <dt className={styles.question}>{q}</dt>
              <dd className={styles.answer}>{a}</dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section title="시작하기">
        <ol className={styles.steps}>
          {STEPS.map((step, i) => (
            <li key={step.title} className={styles.step}>
              <span className={styles.stepNumber} aria-hidden="true">
                {i + 1}
              </span>
              <h3 className={styles.stepTitle}>{step.title}</h3>
              <p className={styles.stepText}>
                {step.lines[0]}
                <br />
                {step.lines[1]}
              </p>
            </li>
          ))}
        </ol>
      </Section>
    </div>
  )
}

interface PlanCardViewProps {
  plan: PlanCard
  /** 보이는 가격(결제 한 번 = 30일) */
  price: string
  current: boolean
  /** 지금은 고를 수 없는 이유(내 요금제를 모름) — 버튼이 꺼지고 버튼 아래에 이 글이 보인다 */
  unavailable: string | null
  onSelect: (plan: UserPlan) => void
}

function PlanCardView({ plan, price, current, unavailable, onSelect }: PlanCardViewProps) {
  const titleId = useId()
  return (
    <Panel as="article" aria-labelledby={titleId} className={cx(styles.card, current && styles.current)}>
      <div className={styles.cardHead}>
        <div className={styles.cardTitleRow}>
          <h2 id={titleId} className={styles.cardTitle}>
            {PLAN_NAMES[plan.id]}
          </h2>
          {plan.id === 'standard' && <Tag tone="accent">추천</Tag>}
        </div>
        <p className={styles.subtitle}>{plan.subtitle}</p>
        <p className={styles.price}>
          <span className={styles.amount}>{price}</span>
          <span className={styles.period}>{PLAN_PERIOD_SUFFIX}</span>
        </p>
      </div>

      <div className={styles.features}>
        {plan.id === 'free' ? (
          <IncludedFeatures title="주요 기능" items={ALL_PLAN_FEATURES} />
        ) : (
          <>
            <IncludedFeatures title="주요 기능" items={['무료 플랜의 모든 기능']} />
            <PlannedFeatures plan={plan.id} />
          </>
        )}
      </div>

      <div className={styles.cardFoot}>
        <UiButton touch variant={current ? 'secondary' : 'primary'} className={styles.select} disabled={current || unavailable !== null} onClick={() => onSelect(plan.id)}>
          {current ? '현재 플랜' : plan.start}
        </UiButton>
        <p className={styles.note}>{unavailable ?? plan.note}</p>
      </div>
    </Panel>
  )
}

/** 비교표 칸: 문구는 그대로, 있음·없음은 아이콘(이름은 글로) */
function ComparisonValue({ value }: { value: boolean | string }) {
  if (typeof value === 'string') return <>{value}</>
  return value ? (
    <span className={styles.yes}>
      <Icon name="check" label="제공" />
    </span>
  ) : <span className={styles.no}>—<span className={styles.srOnly}>제공 안 함</span></span>
}

function Comparison() {
  return (
    <Section title="플랜 비교표">
      {/* 좁은 화면에서 표가 넘치면 이 칸 안에서만 옆으로 민다(키보드로도 — tabIndex) */}
      <div className={cx(uiFocusRing, styles.tableScroll)} tabIndex={0}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col" className={cx(styles.colHead, styles.featureCol)}>
                기능
              </th>
              <th scope="col" className={styles.colHead}>
                무료
              </th>
              <th scope="col" className={styles.colHead}>
                Standard
              </th>
              <th scope="col" className={styles.colHead}>
                Pro
              </th>
            </tr>
          </thead>
          <tbody>
            {PLAN_COMPARISON.map((row) => (
              <tr key={row.name}>
                <th scope="row" className={styles.rowHead}>
                  {row.name}
                </th>
                {([row.free, row.standard, row.pro] as const).map((value, i) => (
                  <td key={i} className={styles.cell}>
                    <ComparisonValue value={value} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  return (
    <section className={styles.section} aria-labelledby={id}>
      <h2 id={id} className={styles.heading}>
        {title}
      </h2>
      {children}
    </section>
  )
}
