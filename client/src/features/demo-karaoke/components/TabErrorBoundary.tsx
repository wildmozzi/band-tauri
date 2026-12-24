import { Component, type ErrorInfo, type ReactNode } from 'react'
import { PIECE_ERROR_MESSAGE } from '../../../shared/lib/preloadable'
import { LoadFailedNotice } from '../../../shared/ui/kit'

interface Props {
  children: ReactNode
}

/**
 * 노래방 탭 하나의 화면이 그리다가(또는 플레이어를 만들다가) 오류를 내도 제목과 탭은 남긴다 (P2-41 ①):
 * 탭 자리에 안내와 "다시 시도"를 보이고, 다른 탭으로는 그대로 옮길 수 있다(쓰는 쪽이 key로 탭마다 새로 붙인다).
 */
export class TabErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('[Karaoke] 탭 실행 오류:', error, info.componentStack)
  }

  private retry = () => this.setState({ failed: false })

  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return <LoadFailedNotice onRetry={this.retry}>{PIECE_ERROR_MESSAGE}</LoadFailedNotice>
  }
}
