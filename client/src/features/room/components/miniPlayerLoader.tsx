/**
 * 미니 플레이어(FloatingMiniPlayer)는 합주실에 들어간 뒤 다른 화면으로 나갔을 때만 보인다 — 첫 화면 묶음에는 보일지 보는 문지기만 두고
 * 본체는 지연 묶음에 둔다(e2e/bundle-budget). 방에 들어가면 미리 받아 두어 나가는 순간 바로 뜬다. 받지 못하면 그 자리에 안내(다시 시도)를 보인다
 */
import { useEffect, type ReactNode } from 'react'
import { preloadableModule, preloadErrorText, type PreloadErrorContext } from '../../../shared/lib/preloadable'
import { LoadFailedNotice } from '../../../shared/ui/kit/core'
import { useMiniPlayer, useRoomConnection } from '../state/roomHooks'
import styles from './floatingLoadFailed.module.css'

const miniPlayer = preloadableModule(() => import('./FloatingMiniPlayer'))

function LoadFailed({ kind, retry }: { kind: PreloadErrorContext['kind']; retry: () => void }) {
  const { returnToRoom } = useMiniPlayer()
  return (
    <LoadFailedNotice className={styles.floating} onRetry={retry} onClose={returnToRoom}>
      {preloadErrorText(kind, '미니 플레이어를 불러오지 못했습니다. 닫으면 합주실로 돌아갑니다.')}
    </LoadFailedNotice>
  )
}

const renderFailed = ({ kind, retry }: PreloadErrorContext): ReactNode => <LoadFailed kind={kind} retry={retry} />

const LazyMiniPlayer = miniPlayer.component('FloatingMiniPlayer', { renderError: renderFailed })

/** 앱 루트에 한 번 마운트한다. 미니 플레이어 모드가 아니면 아무것도 그리지 않는다 */
export function FloatingMiniPlayer() {
  const { currentRoomId } = useRoomConnection()
  const { isMiniPlayerMode } = useMiniPlayer()
  // 방에 들어가면 미리 받아 둔다 — 다른 화면으로 나가는 순간 바로 그린다
  useEffect(() => {
    if (currentRoomId) miniPlayer.preload().catch(() => {})
  }, [currentRoomId])
  return isMiniPlayerMode && currentRoomId ? <LazyMiniPlayer /> : null
}
