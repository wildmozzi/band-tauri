/**
 * 웹 관람 화면에서 누를 때만(또는 방장에게만) 필요한 조각 — 첫 화면 묶음에서 빼고 쓸 때 받는다(e2e/bundle-budget).
 * 데스크톱 앱 화면은 같은 조각을 정적으로 import한다(화면 묶음과 함께 받아 둔다).
 *
 * 조각을 받지 못해도(배포 직후 옛 묶음이 없어졌거나 회선이 잠깐 끊겼을 때) 방 화면은 그대로 돈다(#272 리뷰 H-1):
 * shared/lib/preloadable의 경계가 그 조각 자리에서 실패를 잡고, 여기서 정한 안내(다시 시도)를 보인다.
 * 대화상자는 방에 들어온 뒤 한가할 때 미리 받아 둔다(preloadDialogs) — 누르면 바로 열리고, 그 뒤의 배포·끊김에도 열린다.
 */
import type { ReactNode } from 'react'
import { preloadableModule, type PreloadErrorContext } from '../../../../shared/lib/preloadable'
import { IconButton, Notice, UiButton } from '../../../../shared/ui/kit/core'
import { importPerformerMenu, importRecordingsModal, importRequestsPopover, importRoomInfoModal, importRoomSettingsModal } from './lazyImports'
import styles from './lazyParts.module.css'

const roomInfo = preloadableModule(importRoomInfoModal)
const roomSettings = preloadableModule(importRoomSettingsModal)
const recordings = preloadableModule(importRecordingsModal)
const requests = preloadableModule(importRequestsPopover)
const performerMenu = preloadableModule(importPerformerMenu)

/** 대화상자를 못 받았을 때: 화면 아래에 뜨는 안내(다시 시도 · 닫기). close는 그 대화상자의 닫기 동작을 props에서 꺼낸다 */
function dialogFailed<P>(message: string, close: (props: P) => () => void) {
  return function DialogFailed({ retry, props }: PreloadErrorContext): ReactNode {
    return (
      <Notice
        tone="bad"
        role="alert"
        className={styles.floating}
        actions={
          <>
            <UiButton touch size="sm" variant="primary" onClick={retry}>
              다시 시도
            </UiButton>
            <UiButton touch size="sm" onClick={close(props as P)}>
              닫기
            </UiButton>
          </>
        }
      >
        {message}
      </Notice>
    )
  }
}
type Closable = { onClose: () => void }

export const RoomInfoModal = roomInfo.component('RoomInfoModal', {
  renderError: dialogFailed<Closable>('방 정보를 불러오지 못했습니다.', (p) => p.onClose),
})
export const RoomSettingsModal = roomSettings.component('RoomSettingsModal', {
  renderError: dialogFailed<{ form: { closeRoomSettings: () => void } }>('방 설정을 불러오지 못했습니다.', (p) => p.form.closeRoomSettings),
})
export const RecordingsModal = recordings.component('RecordingsModal', {
  renderError: dialogFailed<Closable>('녹음 목록을 불러오지 못했습니다.', (p) => p.onClose),
})

/** 방장 도구는 자리가 좁다(머리글, 연주자 카드) — 그 자리에 다시 시도 버튼 하나만 둔다 */
export const RequestsPopover = requests.component('RequestsPopover', {
  renderError: ({ retry }) => <IconButton touch icon="warning" aria-label="참여 요청을 불러오지 못했습니다. 다시 시도" onClick={retry} />,
})
export const PerformerMenu = performerMenu.component('PerformerMenu', {
  renderError: ({ retry, props }) => (
    <IconButton touch icon="warning" aria-label={`${(props as { name: string }).name} 메뉴를 불러오지 못했습니다. 다시 시도`} onClick={retry} />
  ),
})

/** 대화상자 조각을 미리 받아 둔다(실패해도 조용히 — 누를 때 다시 받고, 그때 실패하면 안내가 뜬다) */
export function preloadDialogs(isHost: boolean): void {
  for (const part of isHost ? [roomInfo, recordings, roomSettings] : [roomInfo, recordings]) part.preload().catch(() => {})
}
