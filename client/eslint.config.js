import fs from 'node:fs'
import path from 'node:path'
import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import { createNodeResolver, importX } from 'eslint-plugin-import-x'
import reactHooks from 'eslint-plugin-react-hooks'
import { reactRefresh } from 'eslint-plugin-react-refresh'
import globals from 'globals'
import tseslint from 'typescript-eslint'

const dirname = import.meta.dirname

// 프런트 계층·기능 경계 (docs/frontend-architecture.md 6절). 기능 목록은 src/features 폴더에서 읽는다.
const FEATURES = fs
  .readdirSync(path.join(dirname, 'src/features'), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
// features·app 밖의 src 최상위 항목 전부(native·shared·main.tsx와 앞으로 생길 파일·폴더). 새 항목도 자동으로 규칙 ① 대상
const OUTSIDE_FEATURES = fs
  .readdirSync(path.join(dirname, 'src'))
  .filter((name) => name !== 'features' && name !== 'app')
  .map((name) => `./src/${name}`)
// 기능의 두 번째 공개 입구: 지연 묶음끼리만 같이 쓰는 조각. index.ts에 넣으면 첫 화면 JS에 실려 따로 둔다(이유는 그 파일 머리말)
const LAZY_ENTRIES = {
  rooms: ['./form/index.ts'],
  payment: ['./account/index.ts'],
}
// native 밖에서 engineApi를 동적 import하는 식(no-restricted-syntax 선택자 조각)
const ENGINE_API_IMPORT = 'ImportExpression[source.value=/native\\/engineApi$/]'
const boundaryZones = [
  // ① 기능 내부 파일은 그 기능 안에서만. 밖(다른 기능·app·native·shared)에서는 index.ts로만
  ...FEATURES.flatMap((name) => [
    {
      target: [...OUTSIDE_FEATURES, ...FEATURES.filter((other) => other !== name).map((other) => `./src/features/${other}`)],
      from: `./src/features/${name}`,
      except: ['./index.ts', ...(LAZY_ENTRIES[name] ?? [])],
      message: `다른 곳에서는 features/${name}의 공개 API(index.ts)만 import한다.`,
    },
    {
      target: './src/app',
      from: `./src/features/${name}`,
      except: ['./index.ts'],
      message: `app도 features/${name}의 공개 API(index.ts)만 import한다.`,
    },
  ]),
  // ② shared는 맨 아래 — 기능·엔진 브릿지·app을 모른다
  {
    target: './src/shared',
    from: ['./src/features', './src/native', './src/app'],
    message: 'shared는 features·native·app에 의존하지 않는다.',
  },
  // ③ native(엔진 브릿지)는 기능을 모른다
  {
    target: './src/native',
    from: ['./src/features', './src/app'],
    message: 'native는 features·app에 의존하지 않는다.',
  },
  // ④ 기능은 app(조립 계층)을 모른다
  {
    target: './src/features',
    from: './src/app',
    message: 'features는 app에 의존하지 않는다.',
  },
]

// eslint-plugin-react-hooks 7 권장 설정에 새로 들어온 React Compiler 규칙 중, 기존 코드에 이미 위반이 있는 것.
// 고치려면 상태·ref 흐름을 바꾸는 로직 수정이 필요해 이번 업그레이드(P3-20b)에서는 손대지 않는다.
// 규칙을 통째로 끄지 않고 "지금 위반이 있는 파일"만 명시적으로 끈다 — 나머지 파일과 새 파일에는 error로 걸린다.
// 후속: 파일을 고치면 목록에서 지운다(목록이 비면 항목 삭제).
const REACT_COMPILER_LEGACY_FILES = {
  // effect 안에서 동기 setState(연쇄 렌더). 파생 상태·key 리셋·이벤트 핸들러로 옮기는 수정이 필요
  'react-hooks/set-state-in-effect': [
    'src/features/auth/AuthContext.tsx',
    'src/features/community/EditPost.tsx',
    'src/features/demo-karaoke/useMusicRoom.ts',
    'src/features/payment/PaymentSuccess.tsx',
    'src/features/profile/useProfileForm.ts',
    'src/features/settings/AudioSettingsContext.tsx',
    'src/features/settings/hooks/useLivePeerStats.ts',
  ],
  // 렌더 중 ref.current 읽기·쓰기("최신 값 ref" 패턴). useEffectEvent·effect 안 갱신으로 옮기는 수정이 필요
  'react-hooks/refs': [
    'src/features/payment/PaymentSuccess.tsx',
    'src/features/room/hooks/useRoomPresence.ts',
    'src/features/room/state/RoomProvider.tsx',
    'src/features/room/state/useRecording.ts',
    'src/features/room/state/useRoomSelector.ts',
    'src/features/room/state/useSignaling.ts',
    'src/features/room/state/useViewerAudio.ts',
    'src/features/room/state/useWebAudioMixer.ts',
    'src/features/settings/AudioSettingsContext.tsx',
    'src/native/useNativeSession.ts',
  ],
  // 렌더 중 Math.random·Date.now 호출. 값 생성 시점을 state 초기화·effect로 옮기는 수정이 필요
  'react-hooks/purity': ['src/features/payment/PaymentSuccess.tsx'],
  // state로 든 SVG 요소의 style을 effect에서 직접 바꾼다. ref로 옮기는 수정이 필요
  'react-hooks/immutability': [
    'src/features/demo-karaoke/ScoreDisplay.tsx',
    // 시험 하네스 컴포넌트가 렌더 중 바깥 변수(훅 결과 보관용)에 대입한다. 하네스를 ref·콜백으로 바꾸는 수정이 필요
    'src/features/room/state/RoomProvider.test.tsx',
  ],
  // 시험 하네스 컴포넌트가 훅 결과를 모듈 변수에 담아 단언한다(렌더되는 앱 코드는 아님). 새 시험 파일에는 error로 걸린다
  'react-hooks/globals': [
    'src/features/auth/Auth.test.tsx',
    'src/features/auth/AuthContext.test.tsx',
    'src/features/room/reconnectUx.test.tsx',
    'src/features/room/state/RoomProvider.test.tsx',
    'src/features/room/state/reconnect.test.tsx',
  ],
}

export default defineConfig([
  // 예전 `eslint . --ext ts,tsx`(eslintrc)와 같은 범위. flat config의 기본 무시는 node_modules·.git뿐이라 옛 암묵 무시를 직접 적는다
  // - `**/.*`: eslintrc는 점 파일·점 폴더를 기본으로 무시했다(e2e/.dist 번들·.results·.report, src-tauri/.cargo 등)
  // - `**/dist`: 옛 ignorePatterns 'dist'(gitignore식이라 모든 깊이). dist-ssr·coverage도 산출물 — 이제 .js도 검사 대상이라 함께 뺀다
  // - `src-tauri`: Rust 크레이트·Tauri 생성물(gen)·빌드 산출물. TS/JS 소스가 없다
  globalIgnores(['**/.*', '**/dist', '**/dist-ssr', '**/coverage', 'src-tauri']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, tseslint.configs.recommended, reactHooks.configs.flat.recommended],
    languageOptions: {
      ecmaVersion: 2020,
      globals: { ...globals.browser, ...globals.es2020 },
    },
    plugins: {
      'react-refresh': reactRefresh.plugin,
      'import-x': importX,
    },
    settings: {
      'import-x/extensions': ['.ts', '.tsx', '.js'],
      'import-x/resolver-next': [createNodeResolver({ extensions: ['.ts', '.tsx', '.js', '.mjs'] })],
    },
    rules: {
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      // eslint 8 eslint:recommended에 있다가 9·10 권장에서 빠졌거나 typescript-eslint가 끄는 규칙. 엄격함을 낮추지 않게 그대로 켠다
      'no-class-assign': 'error',
      'no-with': 'error',
      // v8과 같은 동작(블록 안 함수 선언도 금지)
      'no-inner-declarations': ['error', 'functions', { blockScopedFunctions: 'disallow' }],
      // 서식 규칙이라 폐기 예정(@stylistic로 이전)이지만 eslint 10에도 남아 있어 v8과 같게 유지한다
      'no-extra-semi': 'error',
      'no-mixed-spaces-and-tabs': 'error',
    },
  },
  ...Object.entries(REACT_COMPILER_LEGACY_FILES).map(([rule, files]) => ({
    files,
    rules: { [rule]: 'off' },
  })),
  {
    // flat config는 .js·.mjs도 기본 대상이다(eslint.config.js, e2e/pick-port.mjs). 예전엔 --ext로 빠졌던 파일 — 기본 권장 규칙만 건다
    files: ['**/*.{js,mjs}'],
    extends: [js.configs.recommended],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // 수동 측정 도구: page.evaluate 안의 코드는 브라우저에서 돈다
    files: ['e2e/tools/*.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    rules: {
      'import-x/no-restricted-paths': ['error', { zones: boundaryZones }],
      // ⑤ 순환 금지(기능 간 index 순환 포함). 외부 패키지는 보지 않는다
      'import-x/no-cycle': ['error', { ignoreExternal: true }],
      // 브라우저 alert·confirm·prompt는 쓰지 않는다(P2-42 ⑦): 화면을 멈추고 디자인·테마·키보드 규칙 밖이며 Tauri 웹뷰에서 모양이 제각각이다.
      // 안내는 shared/ui/notify의 showNotice(알림 줄)나 화면 안 Notice, 되돌릴 수 없는 일의 확인은 askConfirm(kit Dialog)으로.
      // no-alert는 부르는 것(window.alert(...) 포함)을, no-restricted-globals는 맨이름 참조(onError={alert})를,
      // no-restricted-properties는 window·globalThis·self에서 꺼내는 것(self.alert(), const f = window.confirm, const { prompt } = window)을 막는다
      'no-alert': 'error',
      'no-restricted-properties': [
        'error',
        ...['window', 'globalThis', 'self'].flatMap((object) =>
          ['alert', 'confirm', 'prompt'].map((property) => ({
            object,
            property,
            message: `브라우저 ${property}() 대신 shared/ui/notify의 showNotice·askConfirm(또는 화면 안 Notice)을 쓴다.`,
          })),
        ),
      ],
      'no-restricted-globals': [
        'error',
        ...['alert', 'confirm', 'prompt'].map((name) => ({
          name,
          message: `브라우저 ${name}() 대신 shared/ui/notify의 showNotice·askConfirm(또는 화면 안 Notice)을 쓴다.`,
        })),
      ],
    },
  },
  {
    // 엔진 커맨드는 native/* 래퍼로만 부른다(#302 리뷰 Low-3). `contract_tests.rs`가 프런트 소스(client/src)에서 커맨드 이름을 찾아
    // Rust 쪽과 대조하고, 지연 묶음 경계도 native 래퍼 단위다 — 기능 쪽에서 `invoke`를 직접 부르면 둘 다 빠져나간다.
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    ignores: ['src/native/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: '@tauri-apps/api/core', importNames: ['invoke'], message: 'Tauri invoke는 native/* 래퍼 안에서만 쓴다.' },
          ],
          patterns: [
            {
              group: ['**/native/engineApi'],
              importNames: ['invoke'],
              message: 'engineApi.invoke는 native/* 래퍼 안에서만 쓴다. 필요한 커맨드는 native에 래퍼 함수를 더해 부른다.',
            },
          ],
        },
      ],
      // 동적 import()는 no-restricted-imports가 보지 않는다(#305 리뷰 L3). Tauri core는 통째로, engineApi는 invoke를 꺼내는 꼴만 막는다
      // (engineApi의 다른 이름을 지연 import하는 것은 허용)
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression[source.value=/^@tauri-apps\\/api\\/core$/]',
          message: 'Tauri core는 native/* 래퍼 안에서만 import한다(동적 import 포함).',
        },
        {
          selector: `MemberExpression[property.name='invoke'] > AwaitExpression.object > ${ENGINE_API_IMPORT}`,
          message: 'engineApi.invoke는 native/* 래퍼 안에서만 쓴다(동적 import 포함).',
        },
        {
          selector: `VariableDeclarator:has(ObjectPattern > Property[key.name='invoke']) > AwaitExpression.init > ${ENGINE_API_IMPORT}`,
          message: 'engineApi.invoke는 native/* 래퍼 안에서만 쓴다(동적 import 포함).',
        },
        {
          selector: `CallExpression[callee.property.name='then'] > MemberExpression.callee > ${ENGINE_API_IMPORT}.object`,
          message: 'engineApi를 동적 import해 .then으로 받지 않는다(invoke 검사를 비켜 간다). await import(...)로 필요한 이름만 꺼낸다.',
        },
      ],
    },
  },
])
