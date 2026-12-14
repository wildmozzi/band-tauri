import { isDeviceRecoveringNotice } from '../../../native/performSignals'
import { Notice } from '../../../shared/ui/kit/core'
import { useDeviceNotice } from '../state/roomHooks'

/**
 * 오디오 장치 분실 뒤 자동 재시작 안내 띠(#206 후보). 엔진이 장치를 잃으면(헤드폰 연결로 기본 장치 변경, 샘플레이트 변경,
 * USB 분리) 합주를 끝내지 않고 엔진만 다시 연다. 오디오 드라이버가 리셋을 요청해도(ASIO 제어판에서 버퍼 크기 변경 등, P1-11) 같은 길로 다시 연다. 다시 여는 동안("다시 시작하는 중")과 직후 몇 초 보인다.
 * 평상시에는 아무것도 그리지 않는다. 다시 여는 중은 주의(warn), 끝난 뒤 결과는 안내(info) 모양이다.
 */
export function DeviceNoticeBanner() {
  const notice = useDeviceNotice()
  if (!notice) return null
  return (
    <Notice tone={isDeviceRecoveringNotice(notice) ? 'warn' : 'info'} role="status" data-testid="device-notice">
      {notice}
    </Notice>
  )
}
