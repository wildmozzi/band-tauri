import type { Plugin } from 'vite'

/**
 * 첫 그리기 전에 테마를 정하는 스크립트. index.html 머리의 <meta name="theme-color"> 바로 뒤에 그대로 넣는다(인라인·동기) — 앱 묶음(모듈)은
 * 문서를 다 읽은 뒤에 돌기 때문에, 그때까지 기다리면 라이트 사용자가 기본값(다크) 화면과 어두운 주소창을 한 번 본다.
 * <html data-theme>와 주소창 색(theme-color)을 같이 정한다 — 그래서 그 meta 뒤에 둔다(앞에 두면 아직 없는 요소다). 스타일시트·앱 묶음보다는 앞이다.
 * 규칙은 src/shared/lib/theme.ts와 같아야 한다: 저장값 'light'·'dark'는 그대로, 그 밖(없음·모르는 값·저장소 막힘)은 시스템 설정.
 * 브라우저에 그대로 들어가는 글이라 저장 키·미디어 쿼리·주소창 색(THEME_COLOR)을 여기 다시 적는다 — 두 쪽이 같은지는 themeBoot.test.ts가 모든 경우를 돌려 대조한다.
 * 데스크톱 앱(Tauri)의 CSP는 인라인 스크립트를 막지만 빌드가 index.html의 인라인 스크립트 해시를 script-src에 넣는다.
 * 막히더라도 main.tsx가 같은 값을 다시 적용한다(그때는 한 번 깜박인다).
 */
export const THEME_BOOT_SCRIPT =
  `(function(){var p;try{p=localStorage.getItem('band.theme')}catch(e){}` +
  `var l=p==='light'||(p!=='dark'&&typeof matchMedia==='function'&&matchMedia('(prefers-color-scheme: light)').matches);` +
  `document.documentElement.setAttribute('data-theme',l?'light':'dark');` +
  `var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute('content',l?'#f6f6fa':'#0e0f11')})()`

const THEME_COLOR_META = /<meta name="theme-color"[^>]*>/g

/** index.html의 theme-color meta(하나여야 한다) 바로 뒤에 스크립트를 넣는다. 없거나 여럿이면 빌드를 멈춘다 — 조용히 빠지면 첫 그리기가 깜박인다 */
export function injectThemeBoot(html: string): string {
  const found = html.match(THEME_COLOR_META)?.length ?? 0
  if (found !== 1) throw new Error(`[band-theme-boot] index.html에 <meta name="theme-color">가 하나 있어야 합니다(지금 ${found}개)`)
  return html.replace(THEME_COLOR_META, (meta) => `${meta}\n    <script>${THEME_BOOT_SCRIPT}</script>`)
}

export function themeBoot(): Plugin {
  return {
    name: 'band-theme-boot',
    transformIndexHtml: { order: 'pre', handler: injectThemeBoot },
  }
}
