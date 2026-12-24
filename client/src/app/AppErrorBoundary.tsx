/**
 * 화면 코드가 실행 중 오류를 냈을 때 앱 전체가 빈 화면이 되지 않게 하는 경계 (P2-39 ②).
 * - screen: 앱 틀(머리글·바닥글) 안의 화면 자리(App). 경로가 바뀌면 새로 그린다 — 다른 화면으로 가면 그 화면은 그대로 뜬다.
 *   합주실 세션·미니 플레이어는 라우트 밖이라 남는다.
 * - frame: 전역 Provider(RoomProvider 등) 안쪽, 앱 틀 바깥(App). 머리글·미니 플레이어 같은 라우트 밖 겹이 멈췄을 때 — 틀 없이 창 전체에
 *   안내하지만 Provider는 남는다: 합주 세션(엔진)·메모리 녹음이 살아 있고, 다시 시도·홈으로가 같은 세션으로 돌아온다(#343 리뷰 H-1).
 *   방에 들어가 있으면 안내 아래에 음소거·나가기를 둔다(extra — features/room의 SessionRescue): 오류가 거듭돼도 앱을 닫지 않고 소리를 끊을 수 있다.
 * - app: 앱 맨 바깥(App). 전역 Provider까지 멈췄을 때의 마지막 경계 — 틀 없이 창 전체에 안내.
 * 지연 화면을 받지 못한 것(shared/lib/preloadable의 ModuleLoadError)은 그 경계가 "불러오지 못했습니다"로 따로 안내한다 —
 * 여기 오는 것은 받은 코드가 그리다가 낸 오류다. 다시 시도는 하위 트리를 새로 그리고, 홈으로는 첫 화면으로 간다.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { uiButtonClass, uiText } from '../shared/ui/kit/core'
import { cx } from '../shared/ui/cx'
import styles from './AppErrorBoundary.module.css'

export const SCREEN_ERROR_TITLE = '화면에 문제가 생겼습니다'
export const SCREEN_ERROR_MESSAGE = '이 화면을 그리다가 오류가 났습니다. 다시 시도하고, 계속되면 홈으로 이동해 주세요.'

interface Props {
  variant: 'screen' | 'frame' | 'app'
  /** 바뀌면 오류를 지우고 새로 그린다(screen: 지금 경로 — 홈에서 홈으로를 누르면 경로가 그대로라 직접 다시 그린다) */
  resetKey?: string
  /** 안내 아래에 더 놓을 것(frame: 합주 세션의 음소거·나가기 — Provider 안쪽이라 세션 훅을 쓸 수 있다) */
  extra?: ReactNode
  children: ReactNode
}

interface State {
  error: boolean
  resetKey: string | undefined
}

export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: false, resetKey: this.props.resetKey }

  static getDerivedStateFromError(): Partial<State> {
    return { error: true }
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey !== state.resetKey ? { error: false, resetKey: props.resetKey } : null
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(`[AppErrorBoundary] ${this.props.variant} 실행 오류:`, error, info.componentStack)
  }

  private retry = () => this.setState({ error: false })

  render(): ReactNode {
    if (!this.state.error) return this.props.children
    const full = this.props.variant !== 'screen'
    const buttonClass = uiButtonClass({ touch: true })
    return (
      <section className={cx(uiText, styles.page, full && styles.full)} role="alert" aria-labelledby="app-error-title">
        <h1 id="app-error-title" className={styles.title}>
          {SCREEN_ERROR_TITLE}
        </h1>
        <p className={styles.text}>{SCREEN_ERROR_MESSAGE}</p>
        <div className={styles.actions}>
          <button type="button" className={uiButtonClass({ variant: 'primary', touch: true })} onClick={this.retry}>
            다시 시도
          </button>
          {/* Provider까지 멈췄으면(app) 라우터도 믿을 수 없다 — 문서를 새로 연다. frame은 라우터가 살아 있어 홈으로 가며 틀을 새로 그린다 */}
          {this.props.variant === 'app' ? (
            <a href="/" className={buttonClass}>
              홈으로
            </a>
          ) : (
            <Link to="/" className={buttonClass} onClick={this.props.variant === 'frame' || this.props.resetKey === '/' ? this.retry : undefined}>
              홈으로
            </Link>
          )}
        </div>
        {this.props.extra}
      </section>
    )
  }
}
