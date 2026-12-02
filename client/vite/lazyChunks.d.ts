/**
 * 지연 조각(동적 import) 받기가 실패해도 다음 시도에 회복하게 vite의 도우미(preload-helper)를 고친다 (#276 리뷰 M-1·M-2, #278 리뷰 M-2).
 * 앱 빌드와 e2e 빌드가 같이 쓴다. 화면 쪽 처리(안내·다시 시도·새로고침)는 shared/lib/preloadable.
 *
 * ① JS: 도우미는 조각과 그 안쪽 묶음 전부(deps)를 `<link rel="modulepreload">`로 미리 받은 뒤 import()한다.
 *   WebKit은 받지 못한 모듈을 기억해, 같은 주소를 다시 import()하면 요청도 하지 않고 거절한다 — 실패한 link 미리 받기든
 *   import()가 받다 실패한 안쪽 묶음이든 같고, 그 문서에서는 새로고침 전까지 풀리지 않는다(Playwright WebKit). 안쪽 묶음(kit·form)은
 *   여러 조각이 같이 쓰므로 한 번의 끊김이 그 조각들을 모두 막는다. fetch()의 실패는 남지 않는다.
 *   - Chromium 계열(데스크톱 WebView2·Chrome·Edge·헤드리스 Chrome)은 실패를 기억하지 않는다 → 원래대로 modulepreload.
 *   - 그 밖(Safari·iOS의 모든 브라우저·Firefox)은 link 대신 fetch()로 deps를 모두 받아 보고, 하나라도 못 받으면 import()를
 *     부르지 않고 실패한다(도우미가 미리 받기 실패를 import() 전에 던진다). 모듈 지도에 실패가 남지 않아 다시 시도가 듣는다.
 *     값: WebKit은 fetch로 받은 것을 모듈 받기에 다시 쓰지 않아(Playwright WebKit) 같은 묶음을 두 번 받는다 — PR 본문의 측정.
 *     fetch는 됐는데 바로 뒤 import()가 받다 끊기는 짧은 틈은 남는다 — 그때는 거듭 실패로 새로고침을 준다.
 *   첫 화면 HTML의 modulepreload는 그대로다.
 * ② CSS: 도우미는 한 번 시도한 주소를 기억하고(seen) 실패한 <link>도 문서에 남겨, 다음 import()가 CSS 없이 성공한다 —
 *   스타일 없는 화면이 안내도 없이 그려진다. 실패하면 둘 다 지우게 바꾼다(①의 fetch 실패도 seen에서 지워 다시 받는다).
 */
import type { Plugin } from 'vite';
/** 실패를 기억하지 않는 엔진(Chromium 계열)의 UA. 헤드리스 Chrome은 `HeadlessChrome/` */
export declare const CHROMIUM_UA: string;
export declare function recoverableLazyChunks(): Plugin;
export declare function patchPreloadHelper(code: string): string;
