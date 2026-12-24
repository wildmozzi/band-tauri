import { useEffect, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'

/**
 * 미리보기 화면(/dev/*)의 주소 쿼리를 읽는다. 모르는 이름이나 값이 오면 기본값으로 그리되 콘솔 오류를 남긴다 —
 * 색 대비 시험(e2e/contrast)의 상태 목록에 오타·이름 변경이 있어도 기본 화면으로 떨어져 조용히 통과하던 것을(P2-42 ③)
 * e2e의 consoleErrors(콘솔 오류가 있으면 실패)가 잡는다.
 *
 * known은 이 미리보기가 읽는 이름 전부. 값 검사는 pick·pickOptional로 읽은 이름만 본다.
 */
export function usePreviewQuery(known: readonly string[]) {
  const [params] = useSearchParams()
  const problems: string[] = []
  for (const key of params.keys()) if (!known.includes(key)) problems.push(`모르는 이름 ${key}`)

  /** 값이 없으면 options[0] */
  const pick = <T extends string>(options: readonly T[], key: string): T => pickOptional(options, key) ?? options[0]
  /** 값이 없으면 null */
  const pickOptional = <T extends string>(options: readonly T[], key: string): T | null => {
    const value = params.get(key)
    if (value === null) return null
    const found = options.find((o) => o === value)
    if (found === undefined) problems.push(`모르는 값 ${key}=${value} (${options.join(' | ')})`)
    return found ?? null
  }

  // 그리는 동안 모은 문제를 그린 뒤 한 번 알린다(같은 내용은 다시 알리지 않는다)
  const reported = useRef('')
  useEffect(() => {
    const text = problems.join(', ')
    if (text && text !== reported.current) console.error(`미리보기 주소: ${text}`)
    reported.current = text
  })

  return { params, pick, pickOptional }
}
