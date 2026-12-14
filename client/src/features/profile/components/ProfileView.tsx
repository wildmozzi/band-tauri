import type { ReactNode } from 'react'
import { ScrollRow, TabPanel, Tabs, Tag, uiText } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import { PROFILE_TABS, type ProfileTab } from '../profileForm'
import type { ProfileFormState } from '../useProfileForm'
import { ComingSoon } from './ComingSoon'
import { PlanSection, type PlanId } from './PlanSection'
import { ProfileInfo } from './ProfileInfo'
import { SecuritySection, type SecuritySectionProps } from './SecuritySection'
import { ThemeSection, type ThemeChoice } from './ThemeSection'
import styles from './ProfileView.module.css'

const TAB_IDS = 'profile'
const TAB_LABEL = {
  info: '내 정보',
  follow: '팔로우/팔로워',
  plan: '요금제',
  theme: '테마 변경',
  support: '문의하기/고객센터',
} satisfies Record<ProfileTab, string>

/** 아직 없는 기능의 탭: 이름표와 안내만 있다 */
const COMING_SOON: Partial<Record<ProfileTab, string>> = {
  follow: '팔로우 기능은 곧 출시될 예정입니다.',
  support: '고객 지원 기능이 준비 중입니다.',
}

const TABS = PROFILE_TABS.map((id) => ({
  id,
  label: (
    <span className={styles.tab}>
      {TAB_LABEL[id]}
      {COMING_SOON[id] && (
        <>
          {' '}
          <Tag>준비중</Tag>
        </>
      )}
    </span>
  ),
}))

export interface ProfileViewProps {
  tab: ProfileTab
  onTabChange: (tab: ProfileTab) => void
  email: string | undefined
  form: ProfileFormState
  plan: PlanId
  /** 지금 이용권이 끝나는 시각(서버 값). 모르면 null */
  planEndsAt?: string | null
  /** 요금제 탭의 구독 정보 아래에 놓는 구역(예약된 이용권) */
  planExtra?: ReactNode
  theme: ThemeChoice
  /** '내 정보' 탭 아래의 보안 구역(다른 기기에서 모두 로그아웃) */
  security: SecuritySectionProps
}

/** 프로필 화면의 모양: 제목 · 탭 · 고른 탭의 내용. 그리기만 한다 */
export function ProfileView({ tab, onTabChange, email, form, plan, planEndsAt = null, planExtra, theme, security }: ProfileViewProps) {
  const notice = COMING_SOON[tab]

  return (
    <div className={cx(uiText, styles.page)}>
      <h1 className={styles.title}>프로필 설정</h1>
      <ScrollRow current={tab}>
        <Tabs touch idBase={TAB_IDS} label="프로필 설정" items={TABS} value={tab} onChange={onTabChange} className={styles.tabs} />
      </ScrollRow>
      <TabPanel idBase={TAB_IDS} tab={tab} focusable={notice != null}>
        {tab === 'info' && (
          <div className={styles.stack}>
            <ProfileInfo email={email} form={form} />
            <SecuritySection {...security} />
          </div>
        )}
        {tab === 'plan' && <PlanSection plan={plan} endsAt={planEndsAt} extra={planExtra} />}
        {tab === 'theme' && <ThemeSection {...theme} />}
        {notice && <ComingSoon title={TAB_LABEL[tab]}>{notice}</ComingSoon>}
      </TabPanel>
    </div>
  )
}
