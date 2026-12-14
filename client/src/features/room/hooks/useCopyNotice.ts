import { useState } from 'react'

/** 복사 결과 안내를 보여 주는 시간 */
const NOTICE_MS = 2000

/** 초대 링크·방 코드 복사와 그 결과 안내("…를 복사했습니다", 잠깐 뒤 사라짐). 클립보드를 못 쓰면 직접 복사할 수 있게 입력창을 띄운다 */
export function useCopyNotice() {
  const [copyNotice, setCopyNotice] = useState<string | null>(null)

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopyNotice(`${label}를 복사했습니다`)
    } catch {
      window.prompt(`${label}를 복사하세요`, text)
      setCopyNotice(null)
    }
    window.setTimeout(() => setCopyNotice(null), NOTICE_MS)
  }

  return { copyNotice, copyText }
}
