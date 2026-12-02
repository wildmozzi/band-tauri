/**
 * 지연 조각(동적 import) 받기가 실패해도 다음 시도에 회복하게 vite의 도우미(preload-helper)를 고친다 (#276 리뷰 M-1·M-2).
 * 앱 빌드와 e2e 빌드가 같이 쓴다. 화면 쪽 처리(안내·다시 시도·새로고침)는 shared/lib/preloadable.
 *
 * ① 조각과 안쪽 묶음의 `<link rel="modulepreload">`는 Chromium 계열(데스크톱 WebView2·Chrome·Edge)에서만 만든다.
 *   WebKit은 실패한 link를 기억해 같은 주소의 import()를 요청도 하지 않고 거절한다(Playwright WebKit — 다시 시도는 물론
 *   새로고침해도, rel="preload"도 같다). 그래서 그 밖에서는 JS를 미리 받지 않고 import()가 직접 받는다 — 조각 → 안쪽 묶음을
 *   차례로 받아 여는 데 왕복이 더 든다(PR 본문의 측정). fetch()로 미리 받는 방법은 WebKit이 그 응답을 모듈에 다시 쓰지 않아
 *   두 번 받고 빠르지도 않았다. Chromium은 실패한 modulepreload를 기억하지 않는다(e2e lazy-recovery가 두 엔진에서 본다).
 *   첫 화면 HTML의 modulepreload는 그대로다.
 * ② 못 받은 CSS를 다음 시도에 다시 받는다. 도우미는 한 번 시도한 주소를 기억하고(seen) 실패한 <link>도 문서에 남겨,
 *   다음 import()가 CSS 없이 성공한다 — 스타일 없는 화면이 안내도 없이 그려진다. 실패하면 둘 다 지우게 바꾼다.
 */
import type { Plugin } from 'vite'

/** 도우미에서 바꿀 곳. 하나라도 정확히 한 번 나오지 않으면 빌드가 실패한다(vite를 올릴 때 다시 본다) */
const PATCHES: readonly { from: string; to: string }[] = [
  // ① Chromium 밖에서는 JS에 link를 만들지 않는다(CSS는 그대로 link)
  {
    from: 'const link = document.createElement("link");',
    to: String.raw`if (!isCss && !/\bChrom(e|ium)\//.test(navigator.userAgent)) return; const link = document.createElement("link");`,
  },
  // ② 실패한 CSS의 주소를 기억하지 않고, 실패한 <link>를 문서에서 지운다
  { from: 'seen[href] = void 0;\n\t\tthrow err;', to: 'delete seen[href];\n\t\tthrow err;' },
  { from: 'if (e.type === "error") rej(', to: 'if (e.type === "error") link.remove(), rej(' },
]

const HELPER_ID = '\0vite/preload-helper.js'

export function recoverableLazyChunks(): Plugin {
  return {
    name: 'band-recoverable-lazy-chunks',
    apply: 'build',
    transform(code, id) {
      return id === HELPER_ID ? { code: patchPreloadHelper(code), map: null } : null
    },
  }
}

export function patchPreloadHelper(code: string): string {
  return PATCHES.reduce((patched, { from, to }) => {
    const found = patched.split(from).length - 1
    if (found !== 1) throw new Error(`vite preload-helper가 바뀌었습니다(${JSON.stringify(from)}: ${found}번) — vite/lazyChunks.ts를 다시 맞추세요`)
    return patched.replace(from, () => to)
  }, code)
}
