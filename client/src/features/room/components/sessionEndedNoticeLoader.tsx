/**
 * 로그인 만료·계정 전환 안내(SessionEndedNotice, P2-34 ⑤)는 그 일이 생겼을 때만 필요하다 — 첫 화면 묶음에는 안내가 떴는지 보는
 * 문지기만 두고 안내 본체는 뜰 때 받는다(e2e/bundle-budget). 받지 못하면 그 자리에 안내(다시 시도·닫기)를 보인다
 */
import type { ReactNode } from 'react'
import { preloadableModule, preloadErrorText, type PreloadErrorContext } from '../../../shared/lib/preloadable'
import { LoadFailedNotice } from '../../../shared/ui/kit/core'
import { reloadApp } from '../../../native/reloadApp'
import { useSessionEndedNotice } from '../state/roomHooks'
import styles from './floatingLoadFailed.module.css'

const sessionEndedNotice = preloadableModule(() => import('./SessionEndedNotice'))

function LoadFailed({ kind, retry, repeated }: Pick<PreloadErrorContext, 'kind' | 'retry' | 'repeated'>) {
  const { dismiss } = useSessionEndedNotice()
  return (
    <LoadFailedNotice className={styles.floating} onRetry={retry} onReload={repeated ? reloadApp : undefined} onClose={dismiss}>
      {preloadErrorText(kind, '합주실에서 나온 이유를 알리는 안내를 불러오지 못했습니다.')}
    </LoadFailedNotice>
  )
}

const renderFailed = ({ kind, retry, repeated }: PreloadErrorContext): ReactNode => <LoadFailed kind={kind} retry={retry} repeated={repeated} />

const LazySessionEndedNotice = sessionEndedNotice.component('SessionEndedNotice', { renderError: renderFailed })

/** 앱 루트에 한 번 마운트한다. 안내가 없으면 아무것도 그리지 않고 본체도 받지 않는다 */
export function SessionEndedNotice() {
  const { cause } = useSessionEndedNotice()
  return cause ? <LazySessionEndedNotice /> : null
}
