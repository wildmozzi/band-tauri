import { Icon, Panel, UiButton } from '../../../shared/ui/kit'
import type { MusicRoomState } from '../useMusicRoom'
import { StatusLine } from './StatusLine'
import styles from './StemUpload.module.css'

/** MP3 고르기 → 업로드 및 분리, 그 아래 진행 안내(분리 중·완료·실패, 기록에서 불러오는 중) */
export function StemUpload({ upload }: { upload: MusicRoomState['upload'] }) {
  const { fileInputRef, selectedFile, status, isSeparating, busy } = upload
  return (
    <Panel as="section" className={styles.upload} aria-labelledby="karaoke-upload-title">
      <h2 id="karaoke-upload-title" className={styles.title}>
        MP3 파일 업로드
      </h2>
      <div className={styles.controls}>
        <input ref={fileInputRef} type="file" aria-label="MP3 파일" accept=".mp3" onChange={upload.onFileChange} disabled={busy} hidden />
        <UiButton touch icon={<Icon name="folder" />} disabled={busy} onClick={() => fileInputRef.current?.click()}>
          파일 선택
        </UiButton>
        <span className={styles.file} data-testid="stem-upload-file">
          {selectedFile ? selectedFile.name : '선택한 파일이 없습니다'}
        </span>
        <UiButton touch variant="primary" className={styles.submit} disabled={!selectedFile || busy} onClick={upload.onSeparate}>
          {isSeparating ? '분리 중...' : '업로드 및 분리'}
        </UiButton>
      </div>
      {status && <StatusLine status={status} />}
    </Panel>
  )
}
