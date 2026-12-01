/**
 * markup-styles.tool.ts가 비교하는 마크업 조각. 옛 CSS를 쓰는 컴포넌트 JSX의 className 구조를 옮겨 적었다.
 * data-probe가 붙은 요소의 계산 스타일을 비교한다.
 * 합주실은 모두 새 디자인(CSS Modules)으로 옮겨 대상이 아니다 — 미리보기(/dev/room)의 기준 이미지로 본다. 여기 남은 것은
 * 합주실 옛 CSS에서 app/App.css로 옮긴, 다른 화면(녹음 데모·오디오 설정)이 쓰는 전역 규칙이다.
 */
export interface MarkupFragment {
  name: string
  html: string
  /** 이 선택자에 마우스를 올린 상태로 잰다 */
  hover?: string
  /** 메인 CSS 뒤에 붙일 지연 청크 CSS를 찾는 문자열 */
  chunks?: readonly string[]
}

export const STYLE_PROPS = [
  'display', 'position', 'width', 'height', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'border-top-width', 'border-top-style', 'border-top-color',
  'border-top-left-radius', 'color', 'background-color', 'background-image', 'opacity', 'transform', 'box-shadow',
  'font-size', 'font-weight', 'line-height', 'white-space', 'flex-grow', 'flex-shrink', 'flex-basis', 'gap', 'text-align', 'cursor', 'z-index',
] as const

const page = (inner: string) => `<div class="app"><main class="app-content">${inner}</main></div>`

export const MARKUP_FRAGMENTS: readonly MarkupFragment[] = [
  {
    name: '레벨 막대(녹음 데모·오디오 설정)',
    html: page(`<div class="level-meter" data-probe="meter"><div class="level-bar" data-probe="bar"><div class="level-fill high" data-probe="fill"></div></div></div>`),
  },
  {
    name: '오류 상태',
    html: page(`<div class="error-state"><h3 data-probe="h3">오류</h3><p data-probe="ep">설명</p><button data-probe="eb">다시</button></div>`),
  },
]
