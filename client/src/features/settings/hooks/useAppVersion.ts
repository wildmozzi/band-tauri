import { useEffect, useState } from 'react'
import { getVersion } from '@tauri-apps/api/app'

/** 설치된 앱 버전(데스크톱 앱). 아직 모르거나 읽지 못하면 빈 문자열 */
export function useAppVersion(enabled: boolean): string {
  const [version, setVersion] = useState('')
  useEffect(() => {
    if (!enabled) return
    getVersion().then(setVersion, () => setVersion(''))
  }, [enabled])
  return version
}
