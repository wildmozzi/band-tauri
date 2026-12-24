/**
 * 화면 안의 조각 하나가 그리다가 낸 오류를 그 자리에서 잡는 경계(#343 재리뷰 L-a·L-b).
 * 지연 조각은 shared/lib/preloadable이 스스로 잡는다 — 이것은 정적으로 import한 조각용이다(데스크톱 합주실의 채팅·믹서·상태 줄·창).
 * 조각 하나 때문에 화면 전체(음소거·나가기 같은 조작)가 안내로 바뀌지 않게 한다. 기본 안내는 preloadable의 실행 오류 안내와 같다.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { LoadFailedNotice } from '../ui/kit/core'
import { PIECE_ERROR_MESSAGE } from './preloadable'

interface Props {
  /** 기록에 남는 조각 이름 */
  name: string
  /** 안내를 직접 그린다(자리가 좁거나, 조용한 조각이라 아무것도 그리지 않을 때 null). 없으면 기본 안내 */
  fallback?: (retry: () => void) => ReactNode
  /** 기본 안내에 닫기를 둔다(대화상자) */
  onClose?: () => void
  /** 기본 안내를 놓는 자리 */
  className?: string
  children: ReactNode
}

export class PieceBoundary extends Component<Props, { error: boolean }> {
  state = { error: false }

  static getDerivedStateFromError() {
    return { error: true }
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(`[PieceBoundary] ${this.props.name} 실행 오류:`, error, info.componentStack)
  }

  private retry = () => this.setState({ error: false })

  render(): ReactNode {
    if (!this.state.error) return this.props.children
    if (this.props.fallback) return this.props.fallback(this.retry)
    return (
      <LoadFailedNotice className={this.props.className} onRetry={this.retry} onClose={this.props.onClose}>
        {PIECE_ERROR_MESSAGE}
      </LoadFailedNotice>
    )
  }
}
