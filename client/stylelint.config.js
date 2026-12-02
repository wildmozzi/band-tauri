import fs from 'node:fs'
import path from 'node:path'
import BASELINE from './stylelint.legacy-baseline.json' with { type: 'json' }
import { LEGACY_CSS } from './stylelint.legacy.js'

// 스타일 규칙 (docs/frontend-architecture.md "스타일 규칙"). 새 CSS와 옮긴 화면에만 걸린다 — 아직 안 옮긴 CSS는 stylelint.legacy.js 목록으로 뺀다.

/** 화면 CSS가 아닌 전역 파일: 디자인 토큰 정의 */
const TOKENS = 'src/shared/ui/tokens.css'

checkCssFiles()

/** 목록과 실제 파일이 어긋나면 lint를 실패시킨다: 지우고 목록에 남은 파일, 도입 때 없던 파일, 모듈이 아닌 새 전역 CSS */
function checkCssFiles() {
  const root = import.meta.dirname
  const files = fs
    .readdirSync(path.join(root, 'src'), { recursive: true })
    .map((f) => path.posix.join('src', f.replaceAll(path.sep, '/')))
    .filter((f) => f.endsWith('.css'))
  // 중복 항목·glob 패턴·대소문자가 다른 이름도 여기서 걸린다
  const gone = LEGACY_CSS.filter((f, i) => !files.includes(f) || LEGACY_CSS.indexOf(f) !== i)
  const added = LEGACY_CSS.filter((f) => !BASELINE.includes(f))
  const extra = files.filter((f) => !f.endsWith('.module.css') && f !== TOKENS && !LEGACY_CSS.includes(f))
  const problems = [
    ...gone.map((f) => `${f}: stylelint.legacy.js에 있지만 파일이 없거나 두 번 적혔습니다 — 목록에서 빼세요`),
    ...added.map((f) => `${f}: 제외 목록에는 새 파일을 더할 수 없습니다(stylelint.legacy-baseline.json에 없음)`),
    ...extra.map((f) => `${f}: 새 CSS는 *.module.css로 만드세요(전역 CSS 금지)`),
  ]
  if (problems.length > 0) throw new Error(`CSS 파일 목록이 맞지 않습니다:\n${problems.join('\n')}`)
}

// CSS 함수 이름은 대소문자를 가리지 않는다(RGB()도 막는다)
const COLOR_FUNCTIONS = /^(rgba?|hsla?|hwb|(ok)?lab|(ok)?lch|color|color-mix|device-cmyk|light-dark|contrast-color)$/i

/** @type {import('stylelint').Config} */
export default {
  ignoreFiles: LEGACY_CSS,
  // 여기서 정의한 토큰은 다른 파일에서 써도 "정의 안 된 속성"이 아니다
  referenceFiles: [TOKENS],
  // 예외(stylelint-disable)는 이유를 적고, 쓸모없어지면 지운다
  reportDescriptionlessDisables: true,
  reportNeedlessDisables: true,
  reportInvalidScopeDisables: true,
  rules: {
    // --- 색·토큰 ---
    // 색을 직접 적으면 라이트 테마에서 깨진다. 색은 tokens.css에서만 정한다
    'color-no-hex': [true, { message: '색은 --ui-* 토큰으로 쓰세요' }],
    'color-named': ['never', { message: '색은 --ui-* 토큰으로 쓰세요 (forced-colors의 시스템 색은 괜찮음)' }],
    // color-mix·light-dark는 빌드 하한(safari14·chrome87)에 없어 선언이 통째로 무시되기도 한다
    'function-disallowed-list': [[COLOR_FUNCTIONS], { message: '색은 --ui-* 토큰으로 쓰세요' }],
    // 옛 다크 전용 팔레트·의미 토큰(--white-a*, --accent 등)을 막는다. 정의와 var() 둘 다 본다
    'custom-property-pattern': ['^ui(-[a-z0-9]+)+$', { message: '--ui-* 만 쓰세요 (옛 토큰은 다크 전용)' }],
    // 정의 안 된 var()는 선언 전체를 무효로 만든다. 값이 밖에서 오면 기본값을 주거나(var(--ui-x, 8px)) 같은 파일에 정의해 둔다
    'no-unknown-custom-properties': true,
    // var()를 빼먹고 이름만 적으면 조용히 무시된다
    'custom-property-no-missing-var-function': true,

    // --- 우선순위를 파일 순서에 기대지 않게 ---
    // 덮어쓰기 싸움의 시작. 명시도로 푼다
    'declaration-no-important': true,
    // id는 클래스로 덮을 수 없고 모듈에서도 범위가 흐려진다
    'selector-max-id': 0,
    // 부품에서 가장 복잡한 상태 조합(클래스+속성+:hover:not(:disabled))까지만. 더 필요하면 클래스를 나눈다
    'selector-max-specificity': '0,4,0',
    // 네이티브 중첩은 명시도를 숨긴다. @media·@supports 안의 규칙만 허용
    'max-nesting-depth': 0,

    // --- 실수 ---
    // 같은 속성을 두 번 적으면 앞의 것은 죽은 코드다(옛 브라우저 대비로 문법이 다른 값을 이어 적는 것만 허용)
    'declaration-block-no-duplicate-properties': [true, { ignore: ['consecutive-duplicates-with-different-syntaxes'] }],
    'declaration-block-no-duplicate-custom-properties': true,
    // 뒤에 적은 단축 속성이 앞의 값을 지운다
    'declaration-block-no-shorthand-property-overrides': true,
    // 한 선택자의 규칙이 흩어지면 뒤엣것이 이긴다는 걸 놓친다
    'no-duplicate-selectors': true,
    // 지우다 남은 빈 규칙·빈 파일
    'block-no-empty': true,
    'no-empty-source': true,
    // 오타는 조용히 무시된다
    'property-no-unknown': true,
    'unit-no-unknown': true,
    'selector-pseudo-element-no-unknown': true,
    'selector-pseudo-class-no-unknown': [true, { ignorePseudoClasses: ['global'] }],
    'at-rule-no-unknown': true,
    'media-feature-name-no-unknown': true,
    'media-feature-name-value-no-unknown': true,
    'declaration-property-value-no-unknown': true,
    'function-no-unknown': true,
    // CSS에는 // 주석이 없다(다음 선언까지 사라진다)
    'no-invalid-double-slash-comments': true,
  },
  overrides: [
    {
      files: ['**/*.module.css'],
      rules: {
        // 태그·전체 선택자는 안에 든 다른 부품(kit 버튼 등)에 샌다. 모든 요소에 클래스를 준다
        // [role='button']·:disabled·:root처럼 클래스 없는 조각도 같다 — 앞에 클래스가 있어도(.a :disabled) 안쪽 부품에 샌다
        'selector-disallowed-list': [
          [/(^|[\s>+~/])[:[]/],
          { splitList: true, message: '선택자의 모든 조각은 클래스로 시작해야 합니다(전역으로 새지 않게)' },
        ],
        'selector-max-type': 0,
        'selector-max-universal': 0,
        // @import·@value는 다른 파일의 규칙을, @font-face·@property 등은 전역 정의를 들여온다
        'at-rule-allowed-list': ['media', 'supports', 'keyframes'],
        // :global은 모듈의 범위를 벗어나 전역 CSS를 되살린다
        'selector-pseudo-class-disallowed-list': ['global'],
        // TSX에서 styles.sectionTitle로 쓴다
        'selector-class-pattern': ['^[a-z][a-zA-Z0-9]*$', { message: '클래스 이름은 camelCase' }],
        // 다른 파일의 composes는 쓰는 파일마다 CSS가 복사돼 순서가 꼬인다. TSX에서 cx()로 이어 쓴다
        'property-disallowed-list': ['composes'],
        // 받는 글꼴 굵기는 둘뿐이다(tokens.css --ui-weight-*). 숫자·bold·bolder를 적으면 없는 굵기를 브라우저가 몰래 다른 파일로 그린다
        'declaration-property-value-allowed-list': [
          { 'font-weight': [/^var\(--ui-weight-(regular|bold)\)$/] },
          { message: '글자 굵기는 var(--ui-weight-regular) 또는 var(--ui-weight-bold)로 쓰세요' },
        ],
      },
    },
    {
      // 토큰 파일: 색을 정하는 유일한 곳이고 옛 팔레트·의미 토큰도 아직 여기 있다(화면을 다 옮기면 지운다)
      files: [TOKENS],
      rules: {
        'color-no-hex': null,
        'color-named': null,
        'function-disallowed-list': null,
        'custom-property-pattern': null,
        // 테마와 무관한 크기 토큰을 따로 두려고 :root를 나눠 적었다
        'no-duplicate-selectors': null,
      },
    },
  ],
}
