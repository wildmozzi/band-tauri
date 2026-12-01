import { DesktopDownloadButton } from '../../../shared/ui/DesktopDownloadButton'
import './ParticipationToggle.css'

/** 웹 합주실: 연주는 데스크톱 앱에서만 한다는 안내와 앱 내려받기 */
export function ParticipationToggle() {
  return (
    <div className="participation-toggle">
      <div className="web-notice">
        <p>🖥️ 연주는 데스크톱 앱에서</p>
        <small>웹에서는 관람만 할 수 있습니다. 연주에 참여하려면 데스크톱 앱을 설치해주세요.</small>
        <DesktopDownloadButton />
      </div>
    </div>
  )
}
