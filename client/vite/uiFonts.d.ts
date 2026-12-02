import type { Plugin } from 'vite';
/**
 * 자체 호스팅 글꼴(@fontsource/ibm-plex-sans-kr)의 빌드 처리 (UI 개편 1단계).
 * - 빌드 하한(vite/browserTargets.ts) 브라우저는 모두 woff2를 지원하므로 woff 대체 파일을 산출물에서 뺀다.
 * - 4KB 미만 조각도 CSS에 base64로 넣지 않는다 — unicode-range에 걸릴 때만 받아야 한다.
 */
export declare function uiFonts(): Plugin;
