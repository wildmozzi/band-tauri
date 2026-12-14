import { useState } from 'react'
import type { User } from '@supabase/supabase-js'
import { useSearchParams } from 'react-router-dom'
import { signOutOtherDevices, useRequireAuth } from '../auth'
import { usePremium } from '../payment'
import { ScheduledPass, usePlanChange } from '../payment/account'
import { useTheme } from '../../shared/lib/useTheme'
import { ProfileView } from './components/ProfileView'
import { tabFromQuery, type ProfileTab } from './profileForm'
import { useProfileForm } from './useProfileForm'

/**
 * 로그인 확인이 끝난 뒤에만 프로필 화면을 만든다 (P3-10f 공통 가드).
 * 화면 상태(bio·SNS·사진)의 초기값이 user에서 오므로, 세션 복원 전(user=null)에 만들어 두면 빈 값으로 굳는다.
 */
export function Profile() {
  const { user, gate } = useRequireAuth()
  if (gate) return gate
  return <ProfileContent key={user.id} user={user} />
}

/** 프로필 화면: 고른 탭·입력 폼·요금제·테마를 잇는다(모양은 components/ProfileView). 폼은 탭을 옮겨도 남는다 */
function ProfileContent({ user }: { user: User }) {
  const { userPlan, planStatus } = usePremium()
  // 이용 기한·예약된 이용권은 서버 값으로만 보인다(요금제를 아직 모르면 묻지 않는다)
  const planUserId = planStatus === 'ready' ? user.id : null
  const change = usePlanChange(planUserId, userPlan)
  const [searchParams] = useSearchParams()
  const [tab, setTab] = useState<ProfileTab>(() => tabFromQuery(searchParams.get('tab')))
  const form = useProfileForm(user)
  const { preference, setPreference } = useTheme()

  return (
    <ProfileView
      tab={tab}
      onTabChange={setTab}
      email={user.email}
      form={form}
      plan={userPlan}
      planEndsAt={change.status === 'ready' && change.info.currentPlan === userPlan ? change.info.currentEndsAt : null}
      planExtra={<ScheduledPass userId={planUserId} plan={userPlan} />}
      theme={{ preference, onChange: setPreference }}
      security={{ onSignOutOthers: signOutOtherDevices }}
    />
  )
}
