// 앱 루트 업데이트 배너의 입구 — 배너·업데이트 본체(native/updater, @tauri-apps/plugin-updater)는 데스크톱에서만 지연 청크로 받는다.
// 웹 관람자는 아무것도 받지 않는다(첫 화면 JS 예산, e2e/bundle-budget). 배너의 스타일(CSS Modules)도 그 청크와 같이 온다.
import { lazy, Suspense, useEffect } from 'react'
import { isUpdaterAvailable } from '../../native/updaterGate'
import { PieceBoundary } from '../../shared/lib/PieceBoundary'

/**
 * 배너는 조용한 기능이다 — 묶음을 불러오지 못하면(설치본 손상, 오래된 청크 해시, 플러그인 모듈 평가 예외) 아무것도 그리지 않는다.
 * React.lazy 거절은 렌더 중 에러가 되어 루트까지 내려가 앱 전체가 흰 화면이 되므로 여기서 받아 낸다(#266 리뷰 M-1).
 * 받은 배너가 그리다가 던져도 같다 — 앱 틀 경계(frame)까지 올라가 연주 중인 창 전체를 안내로 바꾸지 않고 배너만 사라진다(#343 재리뷰 L-b).
 * 한 번의 일시적인 오류로 그 실행 내내 업데이트 안내가 사라지지 않게, 잠시 뒤(RETRY_MS) 조용히 다시 그려 본다(#356 리뷰 L-4).
 */
const UPDATE_NOTICE_RETRY_MS = 60_000

/** 배너가 멈춘 동안의 자리: 아무것도 그리지 않고 잠시 뒤 다시 시도한다 */
function RetryLater({ retry }: { retry: () => void }) {
  useEffect(() => {
    const timer = setTimeout(retry, UPDATE_NOTICE_RETRY_MS)
    return () => clearTimeout(timer)
  }, [retry])
  return null
}

const LazyUpdateNotice = lazy(() =>
  import('./UpdateNotice').then(
    m => ({ default: m.UpdateNotice }),
    (err: unknown) => {
      console.error('[UpdateNotice] 불러오기 실패:', err)
      return { default: () => null }
    },
  ),
)

/** 앱 루트에 한 번 마운트. 데스크톱이면 배너 묶음을 받아 시작 시 1회 확인한다(UpdateNotice.tsx). */
export function UpdateNotice() {
  if (!isUpdaterAvailable()) return null
  return (
    <PieceBoundary name="UpdateNotice" fallback={(retry) => <RetryLater retry={retry} />}>
      <Suspense fallback={null}>
        <LazyUpdateNotice />
      </Suspense>
    </PieceBoundary>
  )
}
