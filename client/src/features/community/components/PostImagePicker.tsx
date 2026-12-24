import { useId } from 'react'
import { FormGroup, Icon, UiButton } from '../../../shared/ui/kit'
import { ALLOWED_TYPES, MAX_IMAGES } from '../postLogic'
import type { PostFormState } from '../usePostForm'
import styles from './PostImagePicker.module.css'

interface PostImagePickerProps {
  form: PostFormState
  /** true: 기존/새 이미지를 나눠 보인다(수정), false: 새 이미지 한 묶음(작성) */
  splitSections: boolean
}

/** 이미지 첨부: 파일 고르기(최대 5개, 각 5MB — 검사는 usePostForm, 받아들이지 않은 이유는 버튼 아래에), 고른 이미지 미리보기와 빼기 */
export function PostImagePicker({ form, splitSections }: PostImagePickerProps) {
  const { fileInputRef, existingImages, previewUrls, totalImages, imageError } = form
  const errorId = useId()

  return (
    <FormGroup label="이미지 첨부" hint={`최대 ${MAX_IMAGES}개, 각 5MB 이하 (JPG, PNG, GIF, WebP)`}>
      <input
        ref={fileInputRef}
        type="file"
        aria-label="이미지 파일"
        accept={ALLOWED_TYPES.join(',')}
        multiple
        onChange={form.handleFileSelect}
        hidden
      />
      <div className={styles.add}>
        <UiButton
          touch
          icon={<Icon name="plus" />}
          disabled={totalImages >= MAX_IMAGES}
          aria-describedby={imageError ? errorId : undefined}
          onClick={() => fileInputRef.current?.click()}
        >
          이미지 추가
        </UiButton>
        <span className={styles.count}>
          {totalImages}/{MAX_IMAGES}
        </span>
      </div>
      {imageError && (
        // 같은 이유로 또 거절되면 새로 붙여 다시 읽힌다(key)
        <p key={form.imageErrorSeq} id={errorId} className={styles.error} role="alert">
          {imageError}
        </p>
      )}

      {splitSections && existingImages.length > 0 && (
        <Thumbs caption="기존 이미지" urls={existingImages} alt="기존 이미지" onRemove={form.handleRemoveExistingImage} />
      )}
      {previewUrls.length > 0 && (
        <Thumbs caption={splitSections ? '새로 추가된 이미지' : undefined} urls={previewUrls} alt="새 이미지" onRemove={form.handleRemoveNewFile} />
      )}
    </FormGroup>
  )
}

/** 미리보기 한 묶음. 이미지마다 아래에 빼기 */
function Thumbs({ caption, urls, alt, onRemove }: { caption?: string; urls: string[]; alt: string; onRemove: (index: number) => void }) {
  return (
    <div className={styles.group}>
      {caption && <p className={styles.caption}>{caption}</p>}
      <ul className={styles.thumbs} aria-label={caption ?? '고른 이미지'}>
        {urls.map((url, i) => (
          <li key={`${i}:${url}`} className={styles.thumb}>
            <img className={styles.image} src={url} alt={`${alt} ${i + 1}`} />
            <UiButton touch size="sm" variant="ghost" icon={<Icon name="close" />} aria-label="이미지 빼기" className={styles.remove} onClick={() => onRemove(i)}>
              빼기
            </UiButton>
          </li>
        ))}
      </ul>
    </div>
  )
}
