/**
 * 웹 관람 화면에서 누를 때만(또는 방장에게만) 필요한 조각 — 첫 화면 묶음에서 빼고 쓸 때 받는다(e2e/bundle-budget).
 * 데스크톱 앱 화면은 같은 조각을 정적으로 import한다(화면 묶음과 함께 받아 둔다).
 *
 * 조각을 받지 못해도(배포 직후 옛 묶음이 없어졌거나 회선이 잠깐 끊겼을 때) 방 화면은 그대로 돈다(#272 리뷰 H-1):
 * shared/lib/preloadable의 경계가 그 조각 자리에서 실패를 잡고, 여기서 정한 안내(다시 시도)를 보인다.
 * 대화상자는 방에 들어온 뒤 한가할 때 미리 받아 둔다(preloadDialogs) — 누르면 바로 열리고, 그 뒤의 배포·끊김에도 열린다.
 * 미리 받기 전(입장 뒤 2초 안)이나 느린 회선에서 누르면 받는 동안 같은 자리에 "…불러오는 중"을 보인다(P2-35 ⑤) — 눌렀는데 아무 일도
 * 없는 것처럼 보이지 않게. 금방 받으면 보이지 않는다(깜박임 방지, lazyParts.module.css의 delayed).
 */
import type { ReactNode } from 'react'
import { reloadApp } from '../../../../native/reloadApp'
import { preloadableModule, preloadErrorText, type PreloadErrorContext } from '../../../../shared/lib/preloadable'
import { IconButton, LoadFailedNotice, Notice } from '../../../../shared/ui/kit/core'
import { cx } from '../../../../shared/ui/cx'
import {
  importPerformerLevelMeter,
  importPerformerMenu,
  importRecordingsModal,
  importRequestsPopover,
  importRoomInfoModal,
  importRoomSettingsModal,
  importVuMeter,
} from './lazyImports'
import styles from './lazyParts.module.css'

const roomInfo = preloadableModule(importRoomInfoModal)
const roomSettings = preloadableModule(importRoomSettingsModal)
const recordings = preloadableModule(importRecordingsModal)
const requests = preloadableModule(importRequestsPopover)
const performerMenu = preloadableModule(importPerformerMenu)
const performerLevelMeter = preloadableModule(importPerformerLevelMeter)
const vuMeter = preloadableModule(importVuMeter)

/** 대화상자를 못 받았을 때: 화면 아래에 뜨는 안내(다시 시도 · 닫기). close는 그 대화상자의 닫기 동작을 props에서 꺼낸다 */
function dialogFailed<P>(message: string, close: (props: P) => () => void) {
  return function DialogFailed({ kind, retry, repeated, props }: PreloadErrorContext): ReactNode {
    return (
      <LoadFailedNotice className={styles.floating} onRetry={retry} onReload={repeated ? reloadApp : undefined} onClose={close(props as P)}>
        {preloadErrorText(kind, message)}
      </LoadFailedNotice>
    )
  }
}
type Closable = { onClose: () => void }

/** 대화상자를 받는 동안: 실패 안내와 같은 자리(화면 아래)에 뜬다 */
const dialogLoading = (what: string) => (
  <Notice role="status" className={cx(styles.floating, styles.delayed)}>
    {what} 불러오는 중...
  </Notice>
)

export const RoomInfoModal = roomInfo.component('RoomInfoModal', {
  fallback: dialogLoading('방 정보를'),
  renderError: dialogFailed<Closable>('방 정보를 불러오지 못했습니다.', (p) => p.onClose),
})
export const RoomSettingsModal = roomSettings.component('RoomSettingsModal', {
  fallback: dialogLoading('방 설정을'),
  renderError: dialogFailed<{ form: { closeRoomSettings: () => void } }>('방 설정을 불러오지 못했습니다.', (p) => p.form.closeRoomSettings),
})
export const RecordingsModal = recordings.component('RecordingsModal', {
  fallback: dialogLoading('녹음 목록을'),
  renderError: dialogFailed<Closable>('녹음 목록을 불러오지 못했습니다.', (p) => p.onClose),
})

/**
 * 방장 도구는 자리가 좁다(머리글, 연주자 카드) — 그 자리에 아이콘 버튼만 둔다: 다시 시도는 늘 있고, 거듭 실패하면 새로고침을 옆에 더한다.
 * 다시 시도를 새로고침으로 바꾸지 않는다 — 연결이 돌아온 뒤에도 방을 나가야만 도구를 열 수 있게 된다(#278 리뷰 M-1)
 */
function toolFailed(what: (props: object) => string) {
  return function ToolFailed({ kind, retry, repeated, props }: PreloadErrorContext): ReactNode {
    const failed = kind === 'runtime' ? `${what(props)} 그리다가 문제가 생겼습니다.` : `${what(props)} 불러오지 못했습니다.`
    return (
      <>
        <IconButton touch icon="warning" aria-label={`${failed} 다시 시도`} onClick={retry} />
        {repeated && <IconButton touch icon="refresh" aria-label={`${failed} 새로고침`} onClick={reloadApp} />}
      </>
    )
  }
}
export const RequestsPopover = requests.component('RequestsPopover', { renderError: toolFailed(() => '참여 요청을') })
export const PerformerMenu = performerMenu.component('PerformerMenu', { renderError: toolFailed((props) => `${(props as { name: string }).name} 메뉴를`) })

/**
 * 연주자별 레벨 막대(P2-32): 레벨이 오기 시작할 때 받는다(옛 방송 담당 앱이면 받지 않는다). 장식이라 못 받으면 아무것도 그리지 않는다 —
 * 카드는 막대 없는 모습 그대로다
 */
export const PerformerLevelMeter = performerLevelMeter.component('PerformerLevelMeter', { renderError: () => null })

/**
 * 방송 카드의 VU 바늘(UI A+): 첫 화면 뒤에 받는다. 장식이라 못 받으면 빈 표시창만 남는다 — 레벨은 옆의 레벨 막대가 알린다
 */
export const VuMeter = vuMeter.component('VuMeter', { renderError: () => null })

/** 대화상자 조각을 미리 받아 둔다(실패해도 조용히 — 누를 때 다시 받고, 그때 실패하면 안내가 뜬다) */
export function preloadDialogs(isHost: boolean): void {
  for (const part of isHost ? [roomInfo, recordings, roomSettings] : [roomInfo, recordings]) part.preload().catch(() => {})
}
