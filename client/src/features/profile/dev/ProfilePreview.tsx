// 프로필 화면 미리보기(/dev/shell — 개발 서버와 e2e 빌드에만 있다). 서버 없이 가짜 사용자로 그린다
import { useState } from 'react'
import type { User } from '@supabase/supabase-js'
import { ScheduledPassView } from '../../payment/account'
import { ProfileView } from '../components/ProfileView'
import type { PlanId } from '../components/PlanSection'
import type { ProfileTab } from '../profileForm'
import type { ThemePreference } from '../../../shared/lib/theme'
import { useProfileForm } from '../useProfileForm'

/** 처리 중인 모습: saving = 저장 중, uploading = 사진 올리는 중 */
export type PreviewBusy = 'none' | 'saving' | 'uploading'

const USER: User = {
  id: 'preview-user',
  aud: 'authenticated',
  created_at: '2026-01-01T00:00:00Z',
  email: 'doyun@example.com',
  app_metadata: {},
  user_metadata: {
    nickname: '블루스도윤',
    bio: '셔플을 좋아하는 기타리스트입니다. 금요일 밤에 주로 합주해요.',
    instagram: 'doyun.guitar',
    youtube: 'https://youtube.com/@doyun',
  },
}

const nothing = () => {}

/** 미리보기의 고정 날짜: 지금 이용권은 12/25까지, 예약된 이용권은 그 뒤 30일 */
const ENDS_AT = '2026-12-25T03:00:00.000Z'
const SCHEDULED = { id: 'preview-scheduled', planType: 'standard' as const, startDate: ENDS_AT, endDate: '2027-01-24T03:00:00.000Z', amount: 2900 }

/**
 * 탭과 입력은 실제처럼 움직이고, 저장과 사진 변경은 서버로 가지 않는다(저장은 고치기를 끝내기만 한다).
 * 테마 고르기도 이 미리보기 안의 값만 바꾼다 — 미리보기의 테마는 주소의 ?theme=이 정한다
 */
export function ProfilePreview({
  initialTab,
  plan,
  busy,
  scheduled = false,
  security = 'none',
}: {
  initialTab: ProfileTab
  plan: PlanId
  busy: PreviewBusy
  scheduled?: boolean
  /** 보안 구역의 결과 안내 */
  security?: 'none' | 'done' | 'failed'
}) {
  const paid = plan !== null && plan !== 'free'
  const [tab, setTab] = useState(initialTab)
  const form = useProfileForm(USER)
  const [preference, setPreference] = useState<ThemePreference>('system')
  return (
    <ProfileView
      tab={tab}
      onTabChange={setTab}
      email={USER.email}
      plan={plan}
      planEndsAt={paid ? ENDS_AT : null}
      planExtra={
        paid && scheduled ? <ScheduledPassView pass={SCHEDULED} cancel={null} cancelled={false} onAskCancel={nothing} onConfirmCancel={nothing} onCloseCancel={nothing} /> : null
      }
      theme={{ preference, onChange: setPreference }}
      // 다른 기기 로그아웃은 서버로 가지 않는다: 늘 성공한 것으로 보인다
      security={{ onSignOutOthers: async () => {}, initialResult: security === 'none' ? null : security }}
      form={{
        ...form,
        isEditing: form.isEditing || busy === 'saving',
        isSaving: busy === 'saving',
        isUploadingPhoto: busy === 'uploading',
        handlePhotoClick: nothing,
        handleSave: async () => form.setIsEditing(false),
      }}
    />
  )
}
