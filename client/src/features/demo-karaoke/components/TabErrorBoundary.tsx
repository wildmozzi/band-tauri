import { Component, type ErrorInfo, type ReactNode } from 'react'
import { LoadFailedNotice } from '../../../shared/ui/kit'

/** 탭 화면이 오류를 냈을 때의 안내 */
export const TAB_ERROR_MESSAGE = '이 탭을 그리다가 문제가 생겼습니다. 다시 시도해 주세요.'

interface Props {
  children: ReactNode
}

/**
 * 노래방 탭 하나의 화면이 그리다가(또는 플레이어를 만들다가) 오류를 내도 제목과 탭은 남긴다 (P2-41 ①):
 * 탭 자리에 안내와 "다시 시도"를 보이고, 다른 탭으로는 그대로 옮길 수 있다(쓰는 쪽이 key로 탭마다 새로 붙인다).
 * 공용 경계(shared/lib/PieceBoundary·preloadable)를 쓰지 않는다: 이 지연 묶음이 그 모듈을 import하면 번들러가 그것을 첫 화면의
 * 따로 된 묶음으로 쪼개 첫 화면 JS가 0.5 kB 늘어난다(e2e/bundle-budget).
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
    return <LoadFailedNotice onRetry={this.retry}>{TAB_ERROR_MESSAGE}</LoadFailedNotice>
  }
}
