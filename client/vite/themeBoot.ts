import type { Plugin } from 'vite'

/**
 * 첫 그리기 전에 테마를 정하는 스크립트. index.html 머리 맨 앞에 그대로 넣는다(인라인·동기) — 앱 묶음(모듈)은 문서를 다 읽은 뒤에
 * 돌기 때문에, 그때까지 기다리면 라이트 사용자가 기본값(다크) 화면을 한 번 본다.
 * 규칙은 src/shared/lib/theme.ts와 같아야 한다: 저장값 'light'·'dark'는 그대로, 그 밖(없음·모르는 값·저장소 막힘)은 시스템 설정.
 * 브라우저에 그대로 들어가는 글이라 저장 키·미디어 쿼리를 여기 다시 적는다 — 두 쪽이 같은지는 themeBoot.test.ts가 모든 경우를 돌려 대조한다.
 * 데스크톱 앱(Tauri)의 CSP는 인라인 스크립트를 막지만 빌드가 index.html의 인라인 스크립트 해시를 script-src에 넣는다.
 * 막히더라도 main.tsx가 같은 값을 다시 적용한다(그때는 한 번 깜박인다).
 */
export const THEME_BOOT_SCRIPT =
  `(function(){var p;try{p=localStorage.getItem('band.theme')}catch(e){}` +
  `var l=p==='light'||(p!=='dark'&&typeof matchMedia==='function'&&matchMedia('(prefers-color-scheme: light)').matches);` +
  `document.documentElement.setAttribute('data-theme',l?'light':'dark')})()`

export function themeBoot(): Plugin {
  return {
    name: 'band-theme-boot',
    transformIndexHtml: () => [{ tag: 'script', children: THEME_BOOT_SCRIPT, injectTo: 'head-prepend' }],
  }
}
