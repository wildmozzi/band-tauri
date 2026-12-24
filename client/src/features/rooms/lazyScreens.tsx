/**
 * 방 만들기 화면과 내 합주실 대화상자(방 설정 포함) — 로그인해서 누를 때만 쓰므로 첫 화면 묶음에서 뺐다(e2e/bundle-budget).
 * 받지 못해도 앱은 그대로 돈다: shared/lib/preloadable의 경계가 그 자리에서 실패를 잡고 여기서 정한 안내(다시 시도, 거듭 실패하면 새로고침)를 보인다.
 * 로그인한 사용자가 목록 화면에 있으면 미리 받아 둔다(preloadRoomScreens) — 누르면 바로 열리고, 그 뒤의 배포·끊김에도 열린다.
 */
import { reloadApp } from '../../native/reloadApp'
import { preloadableModule, preloadErrorText } from '../../shared/lib/preloadable'
import { LoadFailedNotice, Notice, uiText } from '../../shared/ui/kit/core'
import { cx } from '../../shared/ui/cx'
import { importCreateRoom, importMyRooms } from './lazyImports'
import type { MyRoomsProps } from './MyRooms'
import styles from './lazyScreens.module.css'

const createRoom = preloadableModule(importCreateRoom)
const myRooms = preloadableModule(importMyRooms)

export const CreateRoom = createRoom.component('CreateRoom', {
  fallback: (
    <p className={cx(uiText, styles.pageLoading, styles.delayed)} role="status">
      불러오는 중...
    </p>
  ),
  renderError: ({ retry, repeated }) => (
    <LoadFailedNotice className={styles.page} onRetry={retry} onReload={repeated ? reloadApp : undefined}>
      방 만들기 화면을 불러오지 못했습니다.
    </LoadFailedNotice>
  ),
  // 라우트 화면 — 실행 오류는 화면 자리의 앱 오류 경계로
  runtimeErrors: 'propagate',
})

export const MyRooms = myRooms.component('MyRooms', {
  fallback: (
    <Notice role="status" className={cx(styles.floating, styles.delayed)}>
      내 합주실을 불러오는 중...
    </Notice>
  ),
  renderError: ({ kind, retry, repeated, props }) => (
    <LoadFailedNotice className={styles.floating} onRetry={retry} onReload={repeated ? reloadApp : undefined} onClose={(props as MyRoomsProps).onClose}>
      {preloadErrorText(kind, '내 합주실을 불러오지 못했습니다.')}
    </LoadFailedNotice>
  ),
})

/** 미리 받아 둔다(실패해도 조용히 — 누를 때 다시 받고, 그때 실패하면 안내가 뜬다) */
export function preloadRoomScreens(): void {
  for (const part of [myRooms, createRoom]) part.preload().catch(() => {})
}
