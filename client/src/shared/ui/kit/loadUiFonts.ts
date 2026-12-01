let loading: Promise<void> | null = null

/**
 * 새 부품 글꼴(--ui-font)을 받는다. @font-face 선언은 지연 CSS 묶음이라 첫 화면 CSS를 키우거나 그리기를 막지 않고,
 * 글꼴 파일은 화면에 실제로 쓰인 글자의 조각만 브라우저가 받는다. 그 전·실패 시에는 system-ui로 그린다(다음 호출에 다시 시도).
 * 부품 묶음(kit/index.ts)을 불러오면 자동으로 시작한다.
 */
export function loadUiFonts(): Promise<void> {
  loading ??= import('./uiFontFaces').then(
    () => {},
    (err) => {
      loading = null
      console.warn('[ui] 글꼴을 불러오지 못해 시스템 글꼴로 그립니다:', err)
    },
  )
  return loading
}
