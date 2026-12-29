import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AppDownloadButton } from '../../shared/ui/AppDownloadButton'
import { Panel, Tag, uiButtonClass, uiText } from '../../shared/ui/kit/core'
import { cx } from '../../shared/ui/cx'
import { SERVICE_NAME } from '../../shared/lib/brand'
import { MAX_PERFORMERS } from '../../native/engineEnv'
import styles from './HomeView.module.css'

// 사실만 적는다 (P3-12 ③): 측정되지 않은 지연 수치·리전·경쟁사명은 쓰지 않는다
const FACTS = [
  { title: `최대 ${MAX_PERFORMERS}명`, detail: '동시 연주 (데스크톱 앱)' },
  { title: '웹 관람', detail: '설치 없이 듣기 · 채팅' },
  { title: 'Windows', detail: 'WASAPI 저지연(독점 모드) · ASIO 예정' },
]

const FEATURES = [
  {
    badge: 'Live Rooms',
    title: '데스크톱 앱 합주',
    description: `저지연 네이티브 오디오 엔진으로 최대 ${MAX_PERFORMERS}명이 함께 연주합니다.`,
    details: 'Windows 데스크톱 앱 · WASAPI 독점 모드 저지연 출력 · Opus 코덱 (ASIO 지원 예정)',
  },
  {
    badge: 'Watch',
    title: '웹 관람',
    description: '설치 없이 브라우저에서 합주를 듣고 채팅으로 참여합니다.',
    details: '연주 참여는 데스크톱 앱에서',
  },
  {
    badge: 'Community',
    title: '커뮤니티 피드',
    description: '합주 파트너를 찾고 프로젝트를 공유합니다.',
    details: '악기별 게시판 · 태그 · 좋아요 · 댓글',
  },
  {
    badge: 'Creator',
    title: '녹음 · 믹스 랩',
    description: '브라우저에서 아이디어를 녹음하고 레벨/팬을 조정해 믹스를 스케치합니다.',
    details: '웹 녹음 · Mix Lab',
  },
]

const STEPS = [
  { title: '1. 합주실 찾기', description: '공개 합주실을 둘러보거나 방을 만들어 초대 링크를 공유합니다.' },
  {
    title: '2. 데스크톱 앱으로 연주',
    description: `데스크톱 앱에서 오디오 장치를 고르고 연주에 참여합니다. 연주자는 방마다 최대 ${MAX_PERFORMERS}명입니다.`,
  },
  { title: '3. 웹에서 관람', description: '앱이 없어도 웹에서 합주를 듣고 채팅할 수 있습니다.' },
]

/** 홈 화면의 모양. plan(로그인한 사용자의 요금제 카드)을 주면 '내 플랜 상태' 구획을 덧붙인다 */
export function HomeView({ plan }: { plan?: ReactNode }) {
  return (
    <div className={cx(uiText, styles.page)}>
      <section className={styles.hero} aria-labelledby="home-title">
        <p className={styles.eyebrow}>{SERVICE_NAME}</p>
        <h1 id="home-title" className={styles.title}>
          온라인 합주실
        </h1>
        <p className={styles.lead}>
          연주는 저지연 오디오 엔진을 갖춘 데스크톱 앱에서 최대 {MAX_PERFORMERS}명이 함께, 관람과 채팅은 웹에서 설치 없이. 커뮤니티와 녹음·믹스 도구도 함께
          씁니다.
        </p>
        <div className={styles.actions}>
          <Link to="/rooms" className={uiButtonClass({ variant: 'primary', touch: true })}>
            합주실 열기
          </Link>
          <AppDownloadButton />
        </div>
        {/* 한눈에 보기는 장비의 표시창처럼: 어두운 유리 안에 켜진 값 셋 */}
        <Panel tone="glass" padding="none" className={styles.factsGlass}>
          <ul className={styles.facts} aria-label="한눈에 보기">
            {FACTS.map((fact) => (
              <li key={fact.title} className={styles.fact}>
                <strong className={styles.factTitle}>{fact.title}</strong>
                <span className={styles.factDetail}>{fact.detail}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </section>

      <section className={styles.features} aria-label="핵심 기능">
        {FEATURES.map((feature) => (
          <Panel as="article" key={feature.title} tone="raised" className={styles.feature}>
            <Tag>{feature.badge}</Tag>
            <h2 className={styles.featureTitle}>{feature.title}</h2>
            <p className={styles.featureText}>{feature.description}</p>
            <p className={styles.featureDetails}>{feature.details}</p>
          </Panel>
        ))}
      </section>

      <section className={styles.section} aria-labelledby="home-how">
        <p className={styles.eyebrow}>How it works</p>
        <h2 id="home-how" className={styles.heading}>
          연주는 데스크톱, 관람은 웹
        </h2>
        <ol className={styles.steps}>
          {STEPS.map((step) => (
            <li key={step.title} className={styles.step}>
              <h3 className={styles.stepTitle}>{step.title}</h3>
              <p className={styles.stepText}>{step.description}</p>
            </li>
          ))}
        </ol>
      </section>

      {plan != null && (
        <section className={styles.section} aria-labelledby="home-plan">
          <h2 id="home-plan" className={styles.heading}>
            내 플랜 상태
          </h2>
          {plan}
        </section>
      )}
    </div>
  )
}
