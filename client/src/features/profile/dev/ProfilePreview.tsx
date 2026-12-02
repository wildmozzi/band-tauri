// 프로필 화면 미리보기(/dev/shell — 개발 서버와 e2e 빌드에만 있다). 서버 없이 가짜 사용자로 그린다
import { useState } from 'react'
import type { User } from '@supabase/supabase-js'
import { ProfileView } from '../components/ProfileView'
import type { PlanId } from '../components/PlanSection'
import type { ProfileTab } from '../profileForm'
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

/** 탭과 입력은 실제처럼 움직이고, 저장과 사진 변경은 서버로 가지 않는다(저장은 고치기를 끝내기만 한다) */
export function ProfilePreview({ initialTab, plan, busy }: { initialTab: ProfileTab; plan: PlanId; busy: PreviewBusy }) {
  const [tab, setTab] = useState(initialTab)
  const form = useProfileForm(USER)
  return (
    <ProfileView
      tab={tab}
      onTabChange={setTab}
      email={USER.email}
      plan={plan}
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
