import { Avatar, uiFocusRing } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import { AVATAR_TYPES } from '../avatarApi'
import { PHOTO_ERROR_ID } from '../profileForm'
import type { ProfileFormState } from '../useProfileForm'
import styles from './ProfilePhoto.module.css'

/** 프로필 사진. 누르면 파일을 고른다 — 고른 사진은 바로 올라간다(저장 버튼과 따로). 올리는 동안은 눌러도 열리지 않는다 */
export function ProfilePhoto({ name, form }: { name: string; form: ProfileFormState }) {
  const { fileInputRef, profilePhoto, isUploadingPhoto, photoError, handlePhotoClick, handlePhotoChange } = form
  return (
    <>
      {/* disabled로 끄면 올리는 사이에 포커스를 잃는다 — aria-disabled로 알리고 눌러도 아무 일도 하지 않는다 */}
      <button
        type="button"
        className={cx(uiFocusRing, styles.photo)}
        onClick={isUploadingPhoto ? undefined : handlePhotoClick}
        aria-disabled={isUploadingPhoto || undefined}
        aria-busy={isUploadingPhoto}
        aria-describedby={photoError ? PHOTO_ERROR_ID : undefined}
      >
        <Avatar size="xl" name={name} src={profilePhoto} />
        {isUploadingPhoto ? '올리는 중...' : '사진 변경'}
      </button>
      <input
        ref={fileInputRef}
        type="file"
        aria-label="프로필 사진 파일"
        accept={AVATAR_TYPES.join(',')}
        onChange={handlePhotoChange}
        hidden
      />
    </>
  )
}
