import { useEffect, type RefObject } from 'react'

/**
 * 제출이 입력 검사에 걸리면 첫 번째 잘못된 입력(aria-invalid)으로 포커스를 옮기고 화면 가운데로 올린다(고정된 머리글에 가려지지 않게).
 * attempt는 검사에 걸린 제출 횟수 — 늘어날 때마다 옮긴다. 오류 글이 그려진 뒤에 옮기므로 화면 낭독기가 이유까지 읽는다.
 */
export function useFocusInvalid(formRef: RefObject<HTMLElement | null>, attempt: number): void {
  useEffect(() => {
    if (attempt === 0) return
    const field = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
    if (!field) return
    field.focus({ preventScroll: true })
    field.scrollIntoView({ block: 'center' })
  }, [attempt, formRef])
}
