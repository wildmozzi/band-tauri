import { useEffect, useRef, useState } from 'react'
import type { User } from '@supabase/supabase-js'
import { profileApi, profilePhotoOf, useProfileNicknameQuery, useSaveProfileMutation, useUpdateUserMetadataMutation } from '../auth'
import { isSupabaseConfigured } from '../../shared/lib/supabaseClient'
import { checkAvatar, uploadAvatar } from './avatarApi'
import {
  bioFromMetadata,
  metadataNickname as nicknameFromMetadata,
  snsLinksFromMetadata,
} from './profileForm'
import { showNotice } from '../../shared/ui/notify'

/**
 * 프로필 '내 정보' 탭의 입력 상태·사진 변경·저장/취소.
 * 초기값은 user에서 오므로 로그인 확인이 끝난 뒤(user 확정) 만든다 — Profile의 key={user.id}로 사용자마다 새로.
 */
export function useProfileForm(user: User) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [isEditing, setIsEditing] = useState(false)
  const saveProfile = useSaveProfileMutation()
  const updateMetadata = useUpdateUserMetadataMutation()
  const isSaving = saveProfile.isPending

  // 프로필 정보 상태
  const [nickname, setNickname] = useState('')
  const [originalNickname, setOriginalNickname] = useState('')
  const [bio, setBio] = useState(bioFromMetadata(user?.user_metadata))
  const [snsLinks, setSnsLinks] = useState(snsLinksFromMetadata(user?.user_metadata))
  const [profilePhoto, setProfilePhoto] = useState(profilePhotoOf(user))
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false)
  /** 고른 사진 파일이 맞지 않는 이유(형식·크기) — 사진 옆에 보인다. 다시 고르면 지운다 */
  const [photoError, setPhotoError] = useState<string | null>(null)
  /** 사진이 거절된 횟수 — 같은 이유로 또 거절돼도 오류 글을 새로 붙여 다시 읽히게 한다(key) */
  const [photoErrorSeq, setPhotoErrorSeq] = useState(0)
  // 업로드 도중 화면을 떠나면 상태 갱신·알림을 하지 않는다 (리뷰 L4). 세션 갱신은 계속 — 내비게이션 사진이 바뀌어야 한다
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  // 닉네임: user_metadata 우선, 없으면 profiles 테이블에서 가져온다
  const metadataNickname = nicknameFromMetadata(user?.user_metadata)
  const { data: profileNickname } = useProfileNicknameQuery(user?.id, !metadataNickname)
  const { mutate: syncMetadata } = updateMetadata

  useEffect(() => {
    if (!user?.id || !metadataNickname) return
    setNickname(metadataNickname)
    setOriginalNickname(metadataNickname)
  }, [user?.id, metadataNickname])

  useEffect(() => {
    if (metadataNickname || !profileNickname) return
    setNickname(profileNickname)
    setOriginalNickname(profileNickname)
    // user_metadata도 업데이트
    syncMetadata({ nickname: profileNickname })
  }, [metadataNickname, profileNickname, syncMetadata])

  const handlePhotoClick = () => {
    fileInputRef.current?.click()
  }

  /**
   * 사진 변경 (P2-12): 서버 서명 URL로 Storage에 올리고, 서버가 app_metadata에 URL만 기록한다.
   * 사진(base64)을 metadata에 넣지 않는다 — JWT가 커져 모든 요청·WS 인증이 무거워진다.
   */
  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target
    const file = input.files?.[0]
    if (!file) return
    // 같은 파일을 다시 골라도 change가 오도록
    const reset = () => { input.value = '' }

    const problem = checkAvatar(file)
    setPhotoError(problem)
    if (problem) {
      setPhotoErrorSeq((n) => n + 1)
      reset()
      return
    }
    if (!isSupabaseConfigured()) {
      reset()
      showNotice('데이터베이스에 연결할 수 없습니다.', 'bad')
      return
    }

    if (isUploadingPhoto) {
      reset()
      return
    }
    setIsUploadingPhoto(true)
    try {
      const url = await uploadAvatar(file)
      if (mountedRef.current) setProfilePhoto(url)
      // 서버가 바꾼 app_metadata를 새 토큰으로 받는다 (실패해도 사진은 저장됨 — 다음 토큰 갱신 때 반영)
      await profileApi.refreshSession().catch(err => console.warn('세션 갱신 실패:', err))
    } catch (err) {
      console.error('Failed to update profile photo:', err)
      if (mountedRef.current) showNotice(err instanceof Error && err.message ? err.message : '프로필 사진 업데이트에 실패했습니다.', 'bad')
    } finally {
      if (mountedRef.current) setIsUploadingPhoto(false)
      reset()
    }
  }

  const handleSave = async () => {
    if (!isSupabaseConfigured() || !user?.id) {
      showNotice('데이터베이스에 연결할 수 없습니다.', 'bad')
      return
    }

    try {
      // auth user_metadata + profiles 테이블
      await saveProfile.mutateAsync({
        userId: user.id,
        form: {
          nickname,
          bio,
          instagram: snsLinks.instagram,
          youtube: snsLinks.youtube,
          twitter: snsLinks.twitter,
        },
      })

      setOriginalNickname(nickname)
      setIsEditing(false)
      showNotice('프로필이 업데이트되었습니다.', 'info')
    } catch (err) {
      console.error('Failed to update profile:', err)
      showNotice('프로필 업데이트에 실패했습니다.', 'bad')
    }
  }

  const handleCancel = () => {
    setNickname(originalNickname)
    setBio(bioFromMetadata(user?.user_metadata))
    setSnsLinks(snsLinksFromMetadata(user?.user_metadata))
    setIsEditing(false)
  }

  return {
    fileInputRef,
    isEditing, setIsEditing,
    photoError,
    photoErrorSeq,
    isSaving,
    nickname, setNickname,
    bio, setBio,
    snsLinks, setSnsLinks,
    profilePhoto,
    isUploadingPhoto,
    handlePhotoClick,
    handlePhotoChange,
    handleSave,
    handleCancel,
  }
}

export type ProfileFormState = ReturnType<typeof useProfileForm>
