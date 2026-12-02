import { isDevServerProxyEnabled, usesAutoServerUrl } from '../../shared/lib/apiUrl'
import { DevServerSection } from './components/DevServerSection'
import { useDevServerSetting } from './hooks/useDevServerSetting'

interface Props {
  enabled?: boolean
  /** 서비스 모듈이 서버 주소를 로드 때 읽으므로 저장 후 새로고침 */
  reload?: () => void
}

function EnabledDevServerSettings({ reload }: Required<Pick<Props, 'reload'>>) {
  return <DevServerSection setting={useDevServerSetting(reload)} />
}

/**
 * 개발 실행 전용 "개발 서버" 설정(P1-12b). 두 번째 PC가 첫 PC의 로컬 서버(사설 IP)에 붙을 때 쓴다.
 * 개발 서버 프록시가 꺼진 운영 빌드·웹 배포에서는 그리지 않는다.
 */
export function DevServerSettingsSection({ enabled = isDevServerProxyEnabled() && usesAutoServerUrl(), reload = () => window.location.reload() }: Props) {
  return enabled ? <EnabledDevServerSettings reload={reload} /> : null
}
