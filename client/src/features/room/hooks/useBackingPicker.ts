/**
 * 음원 고르기 대화상자(P2-38)의 상태 — 내 음원분리 기록에서 고르기와 내 PC의 파일 올리기. 화면(BackingPicker)은 이 훅만 본다.
 * 곡이 이미 있으면 바꾸기 전에 한 번 묻고, 파일의 품질 경고(HE-AAC 등)는 세션이 묻는 것(`upload.phase === 'confirming'`)을 그대로 보인다.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { backingWarningText } from '../../../native/backingMessages'
import { useAuth } from '../../auth'
import { backingHistoryKey, fetchBackingHistory } from '../backingHistoryApi'
import { backingUploadLabel } from '../components/desktop/backingModel'
import { useRoomBacking } from '../state/roomHooks'

export type BackingPickerTab = 'history' | 'file'
type Choice = { kind: 'history'; id: string; title: string } | { kind: 'file'; file: File; title: string }

export type BackingPicker = ReturnType<typeof useBackingPicker>

export function useBackingPicker(onClose: () => void) {
  const { view, commands: getCommands } = useRoomBacking()
  const commands = getCommands()
  const { user } = useAuth()
  const [chosenTab, setTab] = useState<BackingPickerTab>('history')
  const [asking, setAsking] = useState<Choice | null>(null)
  const history = useQuery({ queryKey: backingHistoryKey(user?.id), queryFn: fetchBackingHistory, staleTime: 30_000 })
  const upload = view?.upload ?? null
  // 파일을 넣는 중(확인·변환·올리기)에는 파일 탭을 보인다 — 닫았다 다시 열어도 진행이 보이게
  const tab = upload && upload.phase !== 'choosing' ? 'file' : chosenTab
  const currentTitle = view?.server?.track?.title ?? null

  const run = async (choice: Choice) => {
    setAsking(null)
    const done = await (choice.kind === 'history' ? commands?.chooseHistory(choice.id) : commands?.uploadFile(choice.file))
    if (done) onClose()
  }
  /** 곡이 걸려 있으면 바꿀지 먼저 묻는다 */
  const choose = (choice: Choice) => (currentTitle === null ? void run(choice) : setAsking(choice))

  return {
    tab,
    setTab,
    history: {
      items: history.data ?? [],
      loading: history.isPending,
      failed: history.isError,
      retry: () => void history.refetch(),
    },
    /** 넣는 중이면 그 단계와 글. 그동안은 다른 곡을 고를 수 없다 */
    adding: upload ? { phase: upload.phase, progress: upload.progress, name: upload.name ?? null, label: backingUploadLabel(upload) } : null,
    busy: upload !== null,
    /** 파일의 품질 경고(답을 기다리는 중이면 그 글) */
    warning: upload?.phase === 'confirming' && upload.warning ? backingWarningText(upload.warning) : null,
    answerWarning: (ok: boolean) => commands?.answerReduced(ok),
    /** 지금 곡을 바꿀지 묻는 중이면 바꿀 곡 */
    replacing: asking && currentTitle !== null ? { from: currentTitle, to: asking.title } : null,
    confirmReplace: () => asking && void run(asking),
    cancelReplace: () => setAsking(null),
    error: view?.error?.message ?? null,
    chooseHistory: (id: string, title: string) => choose({ kind: 'history', id, title }),
    chooseFile: (file: File) => choose({ kind: 'file', file, title: file.name }),
    cancel: () => commands?.cancelUpload(),
    /** 닫기: 답을 기다리던 품질 경고는 올리지 않는 것으로 끝낸다. 변환·올리기는 닫아도 이어진다 */
    close: () => {
      if (upload?.phase === 'confirming') commands?.cancelUpload()
      onClose()
    },
  }
}
