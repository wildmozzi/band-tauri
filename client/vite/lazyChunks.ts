/**
 * 지연 조각(동적 import) 받기가 실패해도 다음 시도에 회복하게 vite의 도우미(preload-helper)를 고친다 (#276 리뷰 M-1·M-2, #278 리뷰 M-2).
 * 앱 빌드와 e2e 빌드가 같이 쓴다. 화면 쪽 처리(안내·다시 시도·새로고침)는 shared/lib/preloadable.
 *
 * ① JS: 도우미는 조각과 그 안쪽 묶음 전부(deps)를 `<link rel="modulepreload">`로 미리 받은 뒤 import()한다.
 *   WebKit은 받지 못한 모듈을 기억해, 같은 주소를 다시 import()하면 요청도 하지 않고 거절한다 — 실패한 link 미리 받기든
 *   import()가 받다 실패한 안쪽 묶음이든 같고, 그 문서에서는 새로고침 전까지 풀리지 않는다(Playwright WebKit). 안쪽 묶음(kit·form)은
 *   여러 조각이 같이 쓰므로 한 번의 끊김이 그 조각들을 모두 막는다. fetch()의 실패는 남지 않는다.
 *   - Chromium 계열(데스크톱 WebView2·Chrome·Edge·헤드리스 Chrome)은 실패를 기억하지 않는다 → 원래대로 modulepreload.
 *   - 그 밖(Safari·iOS의 모든 브라우저·Firefox)은 link 대신 fetch(HEAD)로 deps를 모두 물어보고, 하나라도 답이 없으면 import()를
 *     부르지 않고 실패한다(도우미가 미리 받기 실패를 import() 전에 던진다). 모듈 지도에 실패가 남지 않아 다시 시도가 듣는다.
 *     HEAD인 까닭(P2-39 ①): 본문까지 받는 GET은 WebKit이 모듈 받기에 다시 쓰지 않아(Playwright WebKit) 같은 묶음을 두 번 받았다
 *     (노래방 669 → 335 kB, Chromium과 같아짐). 끊김을 알아보는 데는 응답 머리로 충분하다. HEAD를 받지 않는 서버(405·501)면
 *     물어볼 수 없으니 그냥 import()한다(그때는 예전 도우미처럼 실패가 남을 수 있다 — 막는 것보다 낫다).
 *     답은 왔는데 바로 뒤 import()가 받다 끊기는 틈은 남는다(GET 때도 다시 받았으므로 같다) — 그때는 거듭 실패로 새로고침을 준다.
 *     떠나는 동안(beforeunload 뒤 — 앱 안 새로고침 포함)에는 HEAD를 새로 보내지 않고 기다린다: 이동을 시작한 문서가 새로 보낸 fetch를
 *     WebKit은 거절하면서 "Fetch API cannot load … due to access control checks."를 스크립트 오류로 콘솔에 남긴다(Playwright WebKit은
 *     pageerror — 입장 2초 뒤 미리 받기가 새로고침과 겹치면 lazy-recovery가 30번에 3번꼴 실패). 이미 가던 fetch는 조용히 실패하므로 그대로다.
 *     떠나지 않았으면(다운로드·mailto 링크도 beforeunload를 낸다) LEAVE_GRACE_MS 뒤, bfcache에서 돌아오면(pageshow) 바로 보낸다.
 *   첫 화면 HTML의 modulepreload는 그대로다.
 * ② CSS: 도우미는 한 번 시도한 주소를 기억하고(seen) 실패한 <link>도 문서에 남겨, 다음 import()가 CSS 없이 성공한다 —
 *   스타일 없는 화면이 안내도 없이 그려진다. 실패하면 둘 다 지우게 바꾼다(①의 fetch 실패도 seen에서 지워 다시 받는다).
 */
import type { Plugin } from 'vite'

/** 실패를 기억하지 않는 엔진(Chromium 계열)의 UA. 헤드리스 Chrome은 `HeadlessChrome/` */
export const CHROMIUM_UA = String.raw`/(?:\b|Headless)Chrom(?:e|ium)\//`

/** 떠나기 시작한(beforeunload) 뒤 이만큼 지나도 문서가 그대로면 머문 것으로 보고 미뤄 둔 HEAD를 보낸다 */
export const LEAVE_GRACE_MS = 1000

/** 도우미에서 바꿀 곳. 하나라도 정확히 한 번 나오지 않으면 빌드가 실패한다(vite를 올릴 때 다시 본다) */
const PATCHES: readonly { from: string; to: string }[] = [
  // ① Chromium 밖에서는 JS를 link 대신 fetch(HEAD)로 물어보고, 답이 없으면 import() 전에 실패한다(CSS는 그대로 link).
  //   200이라도 스크립트가 아니면(없는 주소에 index.html을 주는 서버·프록시) 받은 것으로 치지 않는다(#278 재리뷰 N-4)
  {
    from: 'const link = document.createElement("link");',
    to:
      `if (!isCss && !${CHROMIUM_UA}.test(navigator.userAgent)) return (bandLeaving || Promise.resolve())` +
      '.then(() => fetch(dep.href, { method: "HEAD", credentials: "same-origin" }))' +
      '.then((r) => { if (r.status === 405 || r.status === 501) return; const type = r.headers.get("content-type") || ""; ' +
      'if (!r.ok || !/(?:java|ecma)script|css/i.test(type)) throw new Error(`Unable to preload ${dep.href} (${r.status} ${type})`); }); ' +
      'const link = document.createElement("link");',
  },
  // ①의 떠나는 동안: beforeunload부터 LEAVE_GRACE_MS(또는 pageshow)까지 bandLeaving이 그때 풀리는 약속이다. 도우미 모듈의 상태 옆에 둔다
  //   (vite가 만드는 도우미 모듈은 `const scriptRel = …;const assetsURL = …;const seen = {};const preloadOnce = function …` 모양)
  {
    from: 'const seen = {};',
    to:
      'const seen = {}; ' +
      `let bandLeaving = null; if (!${CHROMIUM_UA}.test(navigator.userAgent)) ` +
      'window.addEventListener("beforeunload", () => { let done; const p = new Promise((r) => (done = r)); bandLeaving = p; ' +
      'const stay = () => { window.removeEventListener("pageshow", stay); if (bandLeaving === p) bandLeaving = null; done(); }; ' +
      `setTimeout(stay, ${LEAVE_GRACE_MS}); window.addEventListener("pageshow", stay); });`,
  },
  // ② 실패한 주소를 기억하지 않고, 실패한 CSS <link>를 문서에서 지운다
  { from: 'seen[href] = void 0;\n\t\tthrow err;', to: 'delete seen[href];\n\t\tthrow err;' },
  { from: 'if (e.type === "error") rej(', to: 'if (e.type === "error") link.remove(), rej(' },
]

const HELPER_ID = '\0vite/preload-helper.js'
/** 도우미 본문에만 있는 함수 이름 — id가 바뀌어도 도우미를 알아본다 */
const HELPER_MARK = 'function preloadOnce('

export function recoverableLazyChunks(): Plugin {
  let patched = false
  return {
    name: 'band-recoverable-lazy-chunks',
    apply: 'build',
    buildStart() {
      patched = false
    },
    transform(code, id) {
      if (id === HELPER_ID) {
        patched = true
        return { code: patchPreloadHelper(code), map: null }
      }
      // vite가 도우미의 id를 바꾸면 조용히 패치가 빠지지 않게 멈춘다(#278 리뷰 L-1)
      if (code.includes(HELPER_MARK)) this.error(`vite preload-helper의 id가 바뀌었습니다(${id}) — vite/lazyChunks.ts의 HELPER_ID를 다시 맞추세요`)
      return null
    },
    buildEnd(error) {
      // 지연 조각이 있는 빌드는 반드시 도우미를 거친다. 한 번도 고치지 않았으면 패치가 빠진 것이다
      if (!error && !patched) this.error('vite preload-helper를 찾지 못해 고치지 못했습니다 — vite/lazyChunks.ts를 다시 맞추세요')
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
