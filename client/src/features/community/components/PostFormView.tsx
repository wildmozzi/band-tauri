import { useRef, type FormEvent, type KeyboardEvent } from 'react'
import { Link } from 'react-router-dom'
import { FormField, FormGroup, Icon, Panel, TextArea, TextInput, UiButton, uiButtonClass, uiText, useFocusInvalid } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import { POST_INSTRUMENTS } from '../postLogic'
import type { PostFormState } from '../usePostForm'
import { PostImagePicker } from './PostImagePicker'
import styles from './PostFormView.module.css'

export interface PostFormViewProps {
  form: PostFormState
  heading: string
  /** 위의 돌아가기 링크: 가는 곳과 이름(작성은 목록, 수정은 그 글) */
  back: { to: string; label: string }
  onCancel: () => void
  onSubmit: (e: FormEvent) => void
  submitLabel: string
  submittingLabel: string
  /** 수정 화면: 기존 이미지/새 이미지를 나눠 보여준다 */
  splitImageSections?: boolean
}

/**
 * 게시물 작성·수정 폼의 모양: 제목 · 악기 · 내용 · 태그 · 이미지 · 취소/제출.
 * 그리기만 한다 — 입력 상태·검사·이미지 올리기는 usePostForm, 저장은 CreatePost·EditPost.
 * 제목·내용은 필수(브라우저 검사 + 공백뿐이면 usePostForm.validate가 그 칸 아래에 이유를 보이고 그 칸으로 포커스를 옮긴다).
 */
export function PostFormView({ form, heading, back, onCancel, onSubmit, submitLabel, submittingLabel, splitImageSections = false }: PostFormViewProps) {
  const { submitting, uploadProgress } = form
  const formRef = useRef<HTMLFormElement>(null)
  useFocusInvalid(formRef, form.invalidAttempts)

  // Enter는 태그만 더한다 — 이 칸에서 폼 전체가 제출되지 않게 막는다. 한글을 조합하는 중의 Enter는 조합을 끝내는 것이라 더하지 않는다
  const addTagOnEnter = (e: KeyboardEvent) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    if (!e.nativeEvent.isComposing) form.handleAddTag()
  }

  return (
    <div className={cx(uiText, styles.page)}>
      <Link to={back.to} className={uiButtonClass({ variant: 'ghost', touch: true }, styles.back)}>
        <Icon name="back" />
        {back.label}
      </Link>

      <Panel className={styles.panel}>
        <h1 className={styles.title}>{heading}</h1>

        <form ref={formRef} className={styles.form} onSubmit={onSubmit}>
          <FormField label="제목 (필수)" error={form.titleError}>
            {(control) => (
              <TextInput touch {...control} required value={form.title} onChange={(e) => form.setTitle(e.target.value)} placeholder="게시물 제목을 입력하세요" />
            )}
          </FormField>

          <FormGroup label="악기">
            <div className={styles.choices}>
              {POST_INSTRUMENTS.map((instrument) => (
                <UiButton
                  key={instrument.id}
                  touch
                  size="sm"
                  pressed={form.selectedInstrument === instrument.id}
                  onClick={() => form.setSelectedInstrument(instrument.id)}
                >
                  {instrument.name}
                </UiButton>
              ))}
            </div>
          </FormGroup>

          <FormField label="내용 (필수)" error={form.contentError}>
            {(control) => (
              <TextArea
                touch
                {...control}
                required
                rows={10}
                value={form.content}
                onChange={(e) => form.setContent(e.target.value)}
                placeholder="게시물 내용을 입력하세요"
              />
            )}
          </FormField>

          <FormGroup label="태그">
            <div className={styles.tagInput}>
              <TextInput
                touch
                aria-label="태그"
                placeholder="태그 입력 후 추가 버튼 클릭"
                value={form.tagInput}
                onChange={(e) => form.setTagInput(e.target.value)}
                onKeyDown={addTagOnEnter}
              />
              <UiButton touch onClick={form.handleAddTag}>
                추가
              </UiButton>
            </div>
            {form.tags.length > 0 && (
              <ul className={styles.tags} aria-label="넣은 태그">
                {/* 고치는 글은 서버의 태그를 그대로 받는다(같은 태그가 두 번 들 수 있다) — 순서로 key */}
                {form.tags.map((tag, i) => (
                  <li key={`${i}:${tag}`} className={styles.tag}>
                    <span className={styles.tagText}>{`#\u2060${tag}`}</span>
                    <UiButton touch size="xs" variant="ghost" aria-label={`태그 ${tag} 빼기`} onClick={() => form.handleRemoveTag(tag)}>
                      빼기
                    </UiButton>
                  </li>
                ))}
              </ul>
            )}
          </FormGroup>

          <PostImagePicker form={form} splitSections={splitImageSections} />

          <div className={styles.footer}>
            {uploadProgress && (
              <p className={styles.progress} role="status">
                {uploadProgress}
              </p>
            )}
            <div className={styles.actions}>
              <UiButton touch onClick={onCancel}>
                취소
              </UiButton>
              <UiButton touch type="submit" variant="primary" disabled={submitting}>
                {submitting ? uploadProgress || submittingLabel : submitLabel}
              </UiButton>
            </div>
          </div>
        </form>
      </Panel>
    </div>
  )
}
