import { Icon, UiButton, uiButtonClass } from './kit/core'
import { DESKTOP_DOWNLOAD_URL } from '../lib/brand'

/**
 * 데스크톱 앱 내려받기(새 모양). 주소(VITE_DESKTOP_DOWNLOAD_URL)가 있으면 새 탭으로 여는 링크, 없으면 '준비 중' 꺼진 버튼.
 * 옛 화면(오디오 설정)은 아직 DesktopDownloadButton을 쓴다 — 그 화면을 옮기면 이것 하나만 남긴다.
 */
export function AppDownloadButton({ url = DESKTOP_DOWNLOAD_URL }: { url?: string }) {
  const icon = <Icon name="download" />
  if (!url) {
    return (
      <UiButton touch disabled icon={icon} title="데스크톱 앱 다운로드 링크를 준비하고 있습니다">
        다운로드 준비 중
      </UiButton>
    )
  }
  return (
    <a href={url} className={uiButtonClass({ touch: true })} target="_blank" rel="noopener noreferrer">
      {icon}
      데스크톱 앱 다운로드
    </a>
  )
}
