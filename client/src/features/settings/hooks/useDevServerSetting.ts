import { useState } from 'react'
import { getDevServerSetting, getDevServerTarget, getSignalingUrl, setDevServerSetting } from '../../../shared/lib/apiUrl'
import { formatDevServerTarget, parseDevServerInput } from '../../../shared/lib/devServerTarget'

const INVALID_TARGET = 'localhost 또는 사설 IP(10.x, 172.16~31.x, 192.168.x)와 포트만 입력하세요. 예: 192.168.0.10:8080'

export interface DevServerSetting {
  input: string
  setInput: (value: string) => void
  error: string | null
  /** 지금 연결된 서버(예: http://localhost:8080). 모르면 null */
  current: string | null
  signalingUrl: string
  /** 입력한 주소를 저장하고 새로고침 */
  save: () => void
  /** 저장값을 지우고(이 PC의 localhost) 새로고침 */
  reset: () => void
}

/** 개발 서버 대상(P1-12b). 서비스 모듈이 서버 주소를 로드 때 읽으므로 저장한 뒤 새로고침한다 */
export function useDevServerSetting(reload: () => void): DevServerSetting {
  const [input, setInput] = useState(() => getDevServerSetting() ?? '')
  const [error, setError] = useState<string | null>(null)
  const target = getDevServerTarget()

  const store = (value: string | null) => {
    if (value && value.trim() && !parseDevServerInput(value, target?.scheme ?? 'http')) {
      setError(INVALID_TARGET)
      return
    }
    setError(null)
    setDevServerSetting(value)
    reload()
  }

  return {
    input,
    setInput,
    error,
    current: target ? formatDevServerTarget(target) : null,
    signalingUrl: getSignalingUrl(),
    save: () => store(input),
    reset: () => {
      setInput('')
      store(null)
    },
  }
}
