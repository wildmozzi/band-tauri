import { useState } from 'react'
import { showCopyText } from '../../../shared/ui/notify'

/** 복사 결과 안내를 보여 주는 시간 */
const NOTICE_MS = 2000

/** 초대 링크·방 코드 복사와 그 결과 안내("…를 복사했습니다", 잠깐 뒤 사라짐). 클립보드를 못 쓰면 직접 복사할 수 있게 글을 고른 채 창으로 보여 준다 */
export function useCopyNotice() {
  const [copyNotice, setCopyNotice] = useState<string | null>(null)

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopyNotice(`${label}를 복사했습니다`)
    } catch {
      showCopyText(label, text)
      setCopyNotice(null)
    }
    window.setTimeout(() => setCopyNotice(null), NOTICE_MS)
  }

  return { copyNotice, copyText }
}
