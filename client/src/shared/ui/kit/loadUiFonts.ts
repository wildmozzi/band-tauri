let loading: Promise<void> | null = null

/**
 * 새 부품 글꼴(--ui-font)을 받는다. @font-face 선언은 지연 CSS 묶음이라 첫 화면 CSS를 키우거나 그리기를 막지 않고,
 * 글꼴 파일은 화면에 실제로 쓰인 글자의 조각만 브라우저가 받는다. 부품 묶음(kit/index.ts)을 불러올 때, 웹 첫 화면 묶음(kit/core.ts)을 쓰는 화면은 그 화면이 뜰 때 한 번 시작한다.
 * 받기 전에는 system-ui로 그리고, 실패하면 앱을 다시 열 때까지 그대로 둔다(글꼴 때문에 다시 시도하지 않는다).
 */
export function loadUiFonts(): Promise<void> {
  loading ??= import('./uiFontFaces').then(
    () => {},
    (err) => console.warn('[ui] 글꼴을 불러오지 못해 시스템 글꼴로 그립니다:', err),
  )
  return loading
}
