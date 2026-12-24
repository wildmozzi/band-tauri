/**
 * 로그아웃 확인 창(P2-34 ③)은 누를 때만 필요하다 — 첫 화면 묶음(머리글)에서 빼고 쓸 때 받는다(e2e/bundle-budget).
 * 받지 못하면 그 자리에 안내(다시 시도·닫기)를 보인다. 닫기는 로그아웃하지 않는다(녹음이 사라질 수 있어 묻지 않고 진행하지 않는다)
 */
import type { ReactNode } from 'react'
import { preloadableModule, preloadErrorText, type PreloadErrorContext } from '../../../../shared/lib/preloadable'
import { LoadFailedNotice } from '../../../../shared/ui/kit/core'
import type { SignOutConfirmProps } from './SignOutConfirm'
import styles from '../floatingLoadFailed.module.css'

const signOutConfirm = preloadableModule(() => import('./SignOutConfirm'))

function renderFailed({ kind, retry, props }: PreloadErrorContext): ReactNode {
  return (
    <LoadFailedNotice className={styles.floating} onRetry={retry} onClose={(props as SignOutConfirmProps).onCancel}>
      {preloadErrorText(kind, '로그아웃 확인 창을 불러오지 못했습니다.')}
    </LoadFailedNotice>
  )
}

export const SignOutConfirm = signOutConfirm.component('SignOutConfirm', { renderError: renderFailed })
