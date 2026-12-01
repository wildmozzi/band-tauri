/**
 * 지연 조각(동적 import) 받기가 실패해도 다음 시도에 회복하게 하는 빌드 설정 (#276 리뷰 M-1·M-2).
 * 앱 빌드와 e2e 빌드가 같이 쓴다. 화면 쪽 처리(안내·다시 시도·새로고침)는 shared/lib/preloadable.
 *
 * ① JS가 시작하는 import()에는 `<link rel="modulepreload">`를 붙이지 않는다. Playwright WebKit은 실패한 modulepreload를 기억해
 *   같은 주소의 import()를 요청도 하지 않고 거절한다(다시 시도는 물론 새로고침해도). import()만 실패한 것은 다음 import()가 다시 받는다.
 *   잃는 것: 조각이 정적으로 import하는 안쪽 묶음을 조각을 받은 뒤에 받는다(한 왕복). 첫 화면 HTML의 modulepreload는 그대로다.
 * ② 못 받은 CSS를 다음 시도에 다시 받는다. vite의 도우미는 한 번 시도한 주소를 기억하고(seen) 실패한 <link>도 문서에 남겨,
 *   다음 import()가 CSS 없이 성공한다 — 스타일 없는 화면이 안내도 없이 그려진다. 실패하면 둘 다 지우게 바꾼다.
 */
import type { BuildOptions, Plugin } from 'vite'

export const LAZY_CHUNK_BUILD = {
  modulePreload: {
    // CSS는 vite가 이 목록과 따로 붙인다
    resolveDependencies: (_file, deps, { hostType }) => (hostType === 'js' ? [] : deps),
  },
} satisfies BuildOptions

/** vite 도우미(preload-helper)에서 바꿀 곳. 하나라도 정확히 한 번 나오지 않으면 빌드가 실패한다(vite를 올릴 때 다시 본다) */
const CSS_RECOVERY: readonly [from: RegExp, to: string][] = [
  // 실패한 주소를 기억하지 않는다
  [/seen\[href\] = void 0;(\s*)throw err;/g, 'delete seen[href];$1throw err;'],
  // 실패한 <link>를 문서에서 지운다
  [/if \(e\.type === "error"\) rej\(/g, 'if (e.type === "error") link.remove(), rej('],
]

const HELPER_ID = '\0vite/preload-helper.js'

export function recoverLazyCss(): Plugin {
  return {
    name: 'band-recover-lazy-css',
    apply: 'build',
    transform(code, id) {
      if (id !== HELPER_ID) return null
      return { code: patchPreloadHelper(code), map: null }
    },
  }
}

export function patchPreloadHelper(code: string): string {
  return CSS_RECOVERY.reduce((patched, [from, to]) => {
    const found = patched.match(from)?.length ?? 0
    if (found !== 1) throw new Error(`vite preload-helper가 바뀌었습니다(${from}: ${found}번) — vite/lazyChunks.ts를 다시 맞추세요`)
    return patched.replace(from, to)
  }, code)
}
