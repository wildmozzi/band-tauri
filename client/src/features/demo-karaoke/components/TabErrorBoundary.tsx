import { Component, createRef, type ErrorInfo, type ReactNode } from 'react'
import { LoadFailedNotice } from '../../../shared/ui/kit'

/** 탭 화면이 오류를 냈을 때의 안내 */
export const TAB_ERROR_MESSAGE = '이 탭을 그리다가 문제가 생겼습니다. 다시 시도해 주세요.'

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

interface Props {
  children: ReactNode
}

interface State {
  failed: boolean
  /** 다시 시도를 누른 적이 있다 — 그 뒤로는 자리를 감싸 포커스를 옮길 곳을 찾는다 */
  retried: boolean
}

/**
 * 노래방 탭 하나의 화면이 그리다가(또는 플레이어를 만들다가) 오류를 내도 제목과 탭은 남긴다 (P2-41 ①):
 * 탭 자리에 안내와 "다시 시도"를 보이고, 다른 탭으로는 그대로 옮길 수 있다(쓰는 쪽이 key로 탭마다 새로 붙인다).
 * 다시 시도하면 누른 버튼이 사라진다 — 포커스가 body로 빠지지 않게 새로 뜬 것(탭 화면, 또 실패했으면 새 안내)의 첫 조작으로 옮긴다
 * (shared/lib/preloadable의 다시 시도와 같은 규칙, #358 리뷰 L4).
 * 공용 경계(shared/lib/PieceBoundary·preloadable)를 쓰지 않는다: 이 지연 묶음이 그 모듈을 import하면 번들러가 그것을 첫 화면의
 * 따로 된 묶음으로 쪼개 첫 화면 JS가 0.45 kB 늘어난다(e2e/bundle-budget).
 */
export class TabErrorBoundary extends Component<Props, State> {
  state: State = { failed: false, retried: false }
  private wrapRef = createRef<HTMLSpanElement>()

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true }
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('[Karaoke] 탭 실행 오류:', error, info.componentStack)
  }

  componentDidUpdate(_: Props, prev: State): void {
    // 다시 시도한 뒤 화면이 바뀌었다(탭 화면이 떴거나, 또 실패해 새 안내가 떴다) — 포커스를 잃었을 때만 옮긴다
    if (!this.state.retried || prev.failed === this.state.failed) return
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== document.body && active.isConnected) return
    this.wrapRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true })
  }

  private retry = () => this.setState({ failed: false, retried: true })

  render(): ReactNode {
    const content = this.state.failed ? <LoadFailedNotice onRetry={this.retry}>{TAB_ERROR_MESSAGE}</LoadFailedNotice> : this.props.children
    // 처음 그리기의 DOM은 그대로 둔다 — 다시 시도한 뒤에만 감싼다(탭 화면은 어차피 새로 붙는다)
    return this.state.retried ? (
      <span ref={this.wrapRef} style={{ display: 'contents' }}>
        {content}
      </span>
    ) : (
      content
    )
  }
}
