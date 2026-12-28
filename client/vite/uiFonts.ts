import type { Plugin } from 'vite'

/**
 * 자체 호스팅 글꼴(@fontsource/gothic-a1·barlow-semi-condensed·doto — shared/ui/kit/uiFontFaces.ts)의 빌드 처리 (UI 개편 1단계, 글꼴은 UI A+에서 바뀜).
 * - 빌드 하한(vite/browserTargets.ts) 브라우저는 모두 woff2를 지원하므로 woff 대체 파일을 산출물에서 뺀다.
 * - 4KB 미만 조각도 CSS에 base64로 넣지 않는다 — unicode-range에 걸릴 때만 받아야 한다.
 */
export function uiFonts(): Plugin {
  return {
    name: 'band-ui-fonts',
    enforce: 'pre',
    config: () => ({
      build: { assetsInlineLimit: (file: string) => (file.endsWith('.woff2') ? false : undefined) },
    }),
    transform(code, id) {
      if (!/@fontsource[\\/].*\.css/.test(id)) return null
      return { code: code.replace(/,\s*url\([^)]*\.woff\)\s*format\(['"]woff['"]\)/g, ''), map: null }
    },
  }
}
