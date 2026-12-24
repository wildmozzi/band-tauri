import { FormField, Panel, TextArea, TextInput, UiButton } from '../../../shared/ui/kit'
import { PHOTO_ERROR_ID, type SnsLinks } from '../profileForm'
import type { ProfileFormState } from '../useProfileForm'
import { ProfilePhoto } from './ProfilePhoto'
import { ProfileValues } from './ProfileValues'
import styles from './ProfileInfo.module.css'

const BIO_MAX = 200
const EMAIL_LABEL = '이메일 (아이디)'
const NICKNAME_LABEL = '닉네임'
const BIO_LABEL = '자기소개'

const SNS_FIELDS: readonly { key: keyof SnsLinks; label: string; placeholder: string }[] = [
  { key: 'instagram', label: 'Instagram', placeholder: 'Instagram 사용자명' },
  { key: 'youtube', label: 'YouTube', placeholder: 'YouTube 채널 URL' },
  { key: 'twitter', label: 'Twitter', placeholder: 'Twitter 사용자명' },
]

/** '내 정보' 탭: 사진과 이름, 기본 정보, SNS. 고치기 전에는 값을 글로 보이고, 수정하기를 누르면 입력칸이 된다(이메일은 늘 글) */
export function ProfileInfo({ email, form }: { email: string | undefined; form: ProfileFormState }) {
  const { isEditing, isSaving, nickname, bio, snsLinks } = form
  const name = nickname || email || ''
  const emailValue = { label: EMAIL_LABEL, value: email }

  return (
    <div className={styles.sections}>
      <Panel as="section" className={styles.identity} aria-labelledby="profile-name">
        <ProfilePhoto name={name} form={form} />
        <div className={styles.names}>
          <h2 id="profile-name" className={styles.name}>
            {name}
          </h2>
          <p className={styles.email}>{email}</p>
          {/* 고른 사진 파일이 맞지 않는 이유 — 사진 옆에(알림 줄이 아니라). 같은 이유로 또 거절되면 새로 붙여 다시 읽힌다(key) */}
          {form.photoError && (
            <p key={form.photoErrorSeq} id={PHOTO_ERROR_ID} className={styles.photoError} role="alert">
              {form.photoError}
            </p>
          )}
        </div>
      </Panel>

      <Panel as="section" className={styles.section} aria-labelledby="profile-basic">
        <h2 id="profile-basic" className={styles.title}>
          기본 정보
        </h2>
        {isEditing ? (
          <>
            <ProfileValues values={[emailValue]} />
            <FormField label={NICKNAME_LABEL}>
              {(control) => <TextInput touch {...control} value={nickname} onChange={(e) => form.setNickname(e.target.value)} placeholder="닉네임을 입력하세요" />}
            </FormField>
            <FormField label={BIO_LABEL} hint={`${bio.length}/${BIO_MAX}`}>
              {(control) => (
                <TextArea
                  touch
                  {...control}
                  value={bio}
                  onChange={(e) => form.setBio(e.target.value)}
                  placeholder="자신을 소개해주세요"
                  rows={4}
                  maxLength={BIO_MAX}
                />
              )}
            </FormField>
          </>
        ) : (
          <ProfileValues values={[emailValue, { label: NICKNAME_LABEL, value: nickname }, { label: BIO_LABEL, value: bio }]} />
        )}
      </Panel>

      <Panel as="section" className={styles.section} aria-labelledby="profile-sns">
        <h2 id="profile-sns" className={styles.title}>
          SNS 연동
        </h2>
        {isEditing ? (
          SNS_FIELDS.map(({ key, label, placeholder }) => (
            <FormField key={key} label={label}>
              {(control) => (
                <TextInput
                  touch
                  {...control}
                  value={snsLinks[key]}
                  onChange={(e) => form.setSnsLinks((prev) => ({ ...prev, [key]: e.target.value }))}
                  placeholder={placeholder}
                />
              )}
            </FormField>
          ))
        ) : (
          <ProfileValues values={SNS_FIELDS.map(({ key, label }) => ({ label, value: snsLinks[key] }))} />
        )}
      </Panel>

      <div className={styles.actions}>
        {isEditing ? (
          <>
            <UiButton touch onClick={form.handleCancel} disabled={isSaving}>
              취소
            </UiButton>
            <UiButton touch variant="primary" onClick={form.handleSave} disabled={isSaving}>
              {isSaving ? '저장 중...' : '저장'}
            </UiButton>
          </>
        ) : (
          <UiButton touch variant="primary" onClick={() => form.setIsEditing(true)}>
            수정하기
          </UiButton>
        )}
      </div>
    </div>
  )
}
