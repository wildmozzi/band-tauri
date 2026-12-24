import { Icon, Tag, UiButton, uiFocusRing } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import type { ScoreUploadState } from '../useScoreUpload'
import { StatusLine } from './StatusLine'
import styles from './ScoreUpload.module.css'

/** 악보 파일 고르기(점선 칸을 누른다) → 업로드, 고른 파일의 이름·크기와 진행 안내 */
export function ScoreUpload({ upload }: { upload: ScoreUploadState }) {
  const { fileInputRef, selectedFile, isUploading, status } = upload
  return (
    <div className={styles.upload}>
      <input
        ref={fileInputRef}
        type="file"
        aria-label="악보 파일"
        accept=".xml,.musicxml,.midi,.mid,.pdf"
        onChange={upload.onFileChange}
        disabled={isUploading}
        hidden
      />
      <button type="button" className={cx(uiFocusRing, styles.pick)} disabled={isUploading} onClick={() => fileInputRef.current?.click()}>
        <Icon name="folder" size={20} className={styles.pickIcon} />
        {selectedFile ? (
          <>
            <span className={styles.fileName}>{selectedFile.name}</span>
            <span className={styles.note}>{(selectedFile.size / 1024 / 1024).toFixed(2)} MB</span>
          </>
        ) : (
          <>
            <span>클릭하여 파일 선택</span>
            <span className={styles.note}>MusicXML, MIDI, PDF</span>
          </>
        )}
      </button>
      {/* MP3 → MIDI(자동 채보)는 아직 없다 — 서버도 501 amt-not-available (#307 6번). 가짜 결과를 보이지 않는다 */}
      <p className={styles.soon}>
        MP3 → MIDI 자동 변환 <Tag>준비 중</Tag>
      </p>

      {status && <StatusLine status={status} />}

      <div className={styles.actions}>
        <UiButton touch variant="primary" className={styles.submit} disabled={!selectedFile || isUploading} onClick={upload.onUpload}>
          {isUploading ? '업로드 중...' : '업로드'}
        </UiButton>
        {selectedFile && !isUploading && (
          <UiButton touch onClick={upload.onClear}>
            취소
          </UiButton>
        )}
      </div>
    </div>
  )
}
