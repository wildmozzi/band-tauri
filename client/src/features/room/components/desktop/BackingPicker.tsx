import { useRef } from 'react'
import { Dialog, Notice, TabPanel, Tabs, UiButton } from '../../../../shared/ui/kit'
import { useBackingPicker, type BackingPicker as Picker, type BackingPickerTab } from '../../hooks/useBackingPicker'
import { BACKING_FILE_ACCEPT, backingDate } from '../../backingModel'
import styles from './BackingPicker.module.css'

const TABS: { id: BackingPickerTab; label: string }[] = [
  { id: 'history', label: '내 음원분리 기록' },
  { id: 'file', label: '파일 올리기' },
]
const ID = 'backing-pick'

/** 음원 고르기 대화상자(설계 4절): 내 음원분리 기록에서 고르거나 내 PC의 파일을 올린다 */
export function BackingPicker({ onClose, hint }: { onClose: () => void; hint: string }) {
  const p = useBackingPicker(onClose)
  return (
    <Dialog title="음원 고르기" description="고른 곡은 연주자 모두에게 같이 재생됩니다." onClose={p.close} footer={<p className={styles.hint}>{hint}</p>} className={styles.body}>
      <Tabs idBase={ID} label="음원 고르는 방법" items={TABS} value={p.tab} onChange={p.setTab} />
      {p.replacing && (
        <Notice
          tone="warn"
          role="alertdialog"
          aria-label="곡 바꾸기 확인"
          actions={
            <>
              <UiButton size="sm" variant="primary" onClick={p.confirmReplace}>
                바꾸기
              </UiButton>
              <UiButton size="sm" variant="ghost" onClick={p.cancelReplace}>
                취소
              </UiButton>
            </>
          }
        >
          지금 곡을 바꿉니다. “{p.replacing.from}” 재생이 모두에게서 멈춥니다.
        </Notice>
      )}
      {p.warning && (
        <Notice
          tone="warn"
          role="alertdialog"
          aria-label="음질 확인"
          actions={
            <>
              <UiButton size="sm" variant="primary" onClick={() => p.answerWarning(true)}>
                그대로 올리기
              </UiButton>
              <UiButton size="sm" variant="ghost" onClick={() => p.answerWarning(false)}>
                올리지 않기
              </UiButton>
            </>
          }
        >
          {p.warning}
        </Notice>
      )}
      {p.error && (
        <Notice tone="bad" role="alert">
          {p.error}
        </Notice>
      )}
      <TabPanel idBase={ID} tab={p.tab}>
        {p.tab === 'history' ? <History p={p} /> : <Upload p={p} />}
      </TabPanel>
    </Dialog>
  )
}

function History({ p }: { p: Picker }) {
  const { items, loading, failed, retry } = p.history
  if (loading) return <p className={styles.note}>기록을 불러오는 중…</p>
  if (failed) {
    return (
      <Notice tone="bad" role="alert" actions={<UiButton size="sm" onClick={retry}>다시 시도</UiButton>}>
        기록을 불러오지 못했습니다.
      </Notice>
    )
  }
  if (items.length === 0) return <p className={styles.note}>음원분리 기록이 없습니다. 노래방에서 곡을 분리하거나 파일을 올려 주세요.</p>
  return (
    <>
      {p.adding?.phase === 'choosing' && (
        <p className={styles.note} role="status">
          {p.adding.label}…
        </p>
      )}
      <ul className={styles.list} aria-label="내 음원분리 기록">
        {items.map((item) => (
          <li key={item.id}>
            <UiButton variant="ghost" className={styles.item} disabled={p.busy || !item.usable} onClick={() => p.chooseHistory(item.id, item.title)}>
              <span className={styles.itemTitle}>{item.title}</span>
              <span className={styles.itemMeta}>{item.usable ? `${backingDate(item.createdAt)} · 트랙 ${item.stems}개` : '다시 분리해야 쓸 수 있습니다'}</span>
            </UiButton>
          </li>
        ))}
      </ul>
    </>
  )
}

function Upload({ p }: { p: Picker }) {
  const input = useRef<HTMLInputElement>(null)
  const adding = p.adding && p.adding.phase !== 'choosing' ? p.adding : null
  return (
    <div className={styles.upload}>
      <input
        ref={input}
        type="file"
        hidden
        accept={BACKING_FILE_ACCEPT}
        data-testid="backing-file"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = '' // 같은 파일을 다시 골라도 알 수 있게
          if (file) p.chooseFile(file)
        }}
      />
      {adding ? (
        <div className={styles.progress} role="status" data-testid="backing-upload-status">
          <span className={styles.itemTitle}>{adding.name}</span>
          <span className={styles.itemMeta}>{adding.label}</span>
          {/* 답을 기다리는 동안에는 진행이 없다 — 위의 확인에서 답한다 */}
          {adding.phase !== 'confirming' && (
            <>
              <progress className={styles.bar} max={1} value={adding.progress ?? undefined} aria-label="올리기 진행" />
              <UiButton size="sm" onClick={p.cancel}>
                취소
              </UiButton>
            </>
          )}
        </div>
      ) : (
        <>
          <UiButton variant="primary" disabled={p.busy} onClick={() => input.current?.click()}>
            파일 고르기
          </UiButton>
          <p className={styles.note}>mp3·wav·flac·m4a·ogg, 50 MB·10분까지. 내 PC에서 바꾼 뒤 올립니다.</p>
        </>
      )}
    </div>
  )
}
