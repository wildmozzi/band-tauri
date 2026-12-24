import { useCallback, useRef, useState } from 'react'
import { uploadPostImage } from './queries'
import { PostSaveError, type Post } from './communityApi'
import { UploadError } from '../../shared/lib/uploadError'
import { MAX_IMAGES, addUniqueTag, uploadSequentially, validateImageFiles } from './postLogic'
import { showNotice } from '../../shared/ui/notify'

interface SubmitOptions {
  /** 이미지 업로드 후 저장 단계에 표시할 문구 */
  savingMessage: string
  /** 새로 업로드한 이미지 URL을 받아 게시물을 저장한다 */
  save: (newImageUrls: string[]) => Promise<void>
  onSuccess: () => void
  logLabel: string
  failMessage: string
}

export const TITLE_REQUIRED = '제목을 입력해주세요.'
export const CONTENT_REQUIRED = '내용을 입력해주세요.'
export const TOO_MANY_IMAGES = `이미지는 최대 ${MAX_IMAGES}개까지 첨부할 수 있습니다.`

/**
 * CreatePost/EditPost 공용 폼 상태와 이미지 업로드 로직.
 * 입력 검사에 걸린 이유는 그 칸 옆에 보인다(titleError·contentError·imageError) — 화면 아래 알림 줄은 칸과 떨어져 있고 곧 사라진다.
 * 저장 실패(서버가 거절한 이유)는 어느 칸의 것이 아니라 알림 줄로 간다.
 */
export function usePostForm() {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [tagInput, setTagInput] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [selectedInstrument, setSelectedInstrument] = useState('other')
  const [submitting, setSubmitting] = useState(false)
  const [existingImages, setExistingImages] = useState<string[]>([])
  const [selectedFiles, setSelectedFiles] = useState<File[]>([])
  const [previewUrls, setPreviewUrls] = useState<string[]>([])
  const [uploadProgress, setUploadProgress] = useState<string>('')
  /** 입력 검사에 걸린 제출 횟수 — 한 번이라도 걸린 뒤에는 빈 칸의 문구가 고칠 때까지 보인다 */
  const [invalidAttempts, setInvalidAttempts] = useState(0)
  /** 마지막으로 고른 이미지가 받아들여지지 않은 이유(다음에 고르거나 이미지를 빼면 지운다) */
  const [imageError, setImageErrorText] = useState<string | null>(null)
  /** 이미지가 거절된 횟수 — 같은 이유로 또 거절돼도 오류 글을 새로 붙여 다시 읽히게 한다(key) */
  const [imageErrorSeq, setImageErrorSeq] = useState(0)
  const setImageError = (message: string | null) => {
    setImageErrorText(message)
    if (message) setImageErrorSeq((n) => n + 1)
  }

  const totalImages = existingImages.length + selectedFiles.length

  // setter만 쓰므로 참조가 안정적이어야 한다(EditPost의 fetch 의존성).
  const loadPost = useCallback((post: Post) => {
    setTitle(post.title)
    setContent(post.content)
    setTags(post.tags || [])
    setSelectedInstrument(post.instrument || 'other')
    setExistingImages(post.images || [])
  }, [])

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    const { valid, errors } = validateImageFiles(files)
    // 같은 파일을 다시 골라도 change가 오도록
    if (fileInputRef.current) fileInputRef.current.value = ''

    if (totalImages + valid.length > MAX_IMAGES) {
      setImageError(TOO_MANY_IMAGES)
      return
    }
    // 잘못된 파일이 여럿이어도 한 줄로
    setImageError(errors.length === 0 ? null : errors.length === 1 ? errors[0] : `${errors.length}개 파일을 첨부하지 못했습니다 — ${errors.join(' · ')}`)

    const newPreviewUrls = valid.map(file => URL.createObjectURL(file))
    setSelectedFiles(prev => [...prev, ...valid])
    setPreviewUrls(prev => [...prev, ...newPreviewUrls])
  }

  const handleRemoveExistingImage = (index: number) => {
    setExistingImages(prev => prev.filter((_, i) => i !== index))
    setImageError(null)
  }

  const handleRemoveNewFile = (index: number) => {
    URL.revokeObjectURL(previewUrls[index])
    setSelectedFiles(prev => prev.filter((_, i) => i !== index))
    setPreviewUrls(prev => prev.filter((_, i) => i !== index))
    setImageError(null)
  }

  const handleAddTag = () => {
    const next = addUniqueTag(tags, tagInput)
    if (next) {
      setTags(next)
      setTagInput('')
    }
  }

  const handleRemoveTag = (tagToRemove: string) => {
    setTags(tags.filter(t => t !== tagToRemove))
  }

  const titleProblem = title.trim() ? null : TITLE_REQUIRED
  const contentProblem = content.trim() ? null : CONTENT_REQUIRED

  /** 제목·내용이 비었으면(공백뿐이어도) 그 칸에 이유를 보이고 false. */
  const validate = () => {
    if (titleProblem || contentProblem) {
      setInvalidAttempts((n) => n + 1)
      return false
    }
    return true
  }

  const submit = async (opts: SubmitOptions) => {
    try {
      setSubmitting(true)

      const newImageUrls = await uploadSequentially(
        selectedFiles,
        file => uploadPostImage(file),
        setUploadProgress,
      )

      setUploadProgress(opts.savingMessage)
      await opts.save(newImageUrls)

      previewUrls.forEach(url => URL.revokeObjectURL(url))
      opts.onSuccess()
    } catch (error) {
      console.error(opts.logLabel, error)
      // 서버가 거절한 이유(예: 저장할 수 없는 이미지, 이미지 일일 한도·용량, 로그인 필요, 연결 실패)는 그대로 보여준다
      showNotice(error instanceof PostSaveError || error instanceof UploadError ? error.message : opts.failMessage, 'bad')
    } finally {
      setSubmitting(false)
      setUploadProgress('')
    }
  }

  return {
    fileInputRef,
    title, setTitle,
    content, setContent,
    tagInput, setTagInput,
    tags,
    selectedInstrument, setSelectedInstrument,
    submitting,
    existingImages,
    selectedFiles,
    previewUrls,
    uploadProgress,
    totalImages,
    invalidAttempts,
    /** 제출하려 했는데 비어 있을 때의 문구(채우면 사라진다). 제출하기 전에는 없다 */
    titleError: invalidAttempts > 0 ? titleProblem : null,
    contentError: invalidAttempts > 0 ? contentProblem : null,
    imageError,
    imageErrorSeq,
    loadPost,
    handleFileSelect,
    handleRemoveExistingImage,
    handleRemoveNewFile,
    handleAddTag,
    handleRemoveTag,
    validate,
    submit,
  }
}

export type PostFormState = ReturnType<typeof usePostForm>
