import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// CSS Modules의 클래스 이름은 타입 검사가 안 된다(styles.오타는 조용히 undefined) — TSX와 CSS가 서로 맞는지 여기서 본다.
// 모듈은 styles.name으로만 쓴다: styles[변수]는 무엇을 고르는지 알 수 없으므로 실패한다(변형은 satisfies Record 표로, docs/frontend-architecture.md)

const IMPORT = /\.module\.css$/

function classesOf(css: string): Set<string> {
  const selectors = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+(?=\{)/g) ?? []
  return new Set(selectors.filter((s) => !s.trim().startsWith('@')).flatMap((s) => [...s.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((m) => m[1])))
}

/** 한 파일이 모듈별로 쓰는 클래스 이름(주석·문자열은 세지 않는다)과 읽을 수 없는 쓰기 */
function usesOf(code: string): { modules: Map<string, Set<string>>; problems: string[] } {
  const source = ts.createSourceFile('x.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const modules = new Map<string, Set<string>>()
  const ids = new Map<string, string>()
  const problems: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) && IMPORT.test(node.text)) {
      // 모듈 경로는 `import 이름 from './x.module.css'`에만 온다(이름·전체 import, 동적 import, 다시 내보내기 금지)
      const decl = node.parent
      const clause = ts.isImportDeclaration(decl) ? decl.importClause : undefined
      if (clause?.name && !clause.namedBindings) {
        ids.set(clause.name.text, node.text)
        modules.set(node.text, modules.get(node.text) ?? new Set())
      } else problems.push(`기본 import가 아님: ${node.parent.getText()}`)
      return
    }
    if (ts.isIdentifier(node) && ids.has(node.text) && !ts.isImportClause(node.parent)) {
      const parent = node.parent
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) modules.get(ids.get(node.text)!)!.add(parent.name.text)
      // 속성 이름(x.styles, { styles: … }, <C styles={…}>)은 모듈이 아니다
      else if (!isName(node)) problems.push(`${node.text}.name이 아님: ${parent.getText()}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { modules, problems }
}

function isName(node: ts.Identifier): boolean {
  const p = node.parent
  return (
    (ts.isPropertyAccessExpression(p) && p.name === node) ||
    (ts.isPropertyAssignment(p) && p.name === node) ||
    (ts.isPropertySignature(p) && p.name === node) ||
    ts.isJsxAttribute(p)
  )
}

describe('검사 자체', () => {
  const uses = (body: string) => usesOf(`import styles from './A.module.css'\n${body}`)

  it('주석·문자열은 쓴 것으로 치지 않는다', () => {
    const { modules, problems } = uses("// styles.comment\nconst type = 'button'\nconst a = styles.root")
    expect([...modules.get('./A.module.css')!]).toEqual(['root'])
    expect(problems).toEqual([])
  })

  it.each(['styles[size]', "styles['a']", 'styles?.[size]', 'const { root } = styles', 'const s = styles', 'f(styles)', '({ ...styles })', '({ styles })'])(
    '읽을 수 없는 쓰기는 실패한다: %s',
    (body) => expect(uses(body).problems).toHaveLength(1),
  )

  it.each(["import * as s from './A.module.css'", "import { root } from './A.module.css'", "import './A.module.css'", "export * from './A.module.css'", "import('./A.module.css')"])(
    '기본 import만 쓴다: %s',
    (code) => expect(usesOf(code).problems).toHaveLength(1),
  )

  it('CSS에서 클래스 이름만 뽑는다', () => {
    const css = "/* .no */ .a:not(.b) > .c { width: 1.5px; } @media (min-width: 1px) { .d { margin: 0.5em; } } @keyframes k { 12.5% { opacity: 0; } }"
    expect([...classesOf(css)]).toEqual(['a', 'b', 'c', 'd'])
  })
})

const SRC = path.resolve(import.meta.dirname, '..')
const label = (f: string) => path.relative(SRC, f).split(path.sep).join('/')
const all = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).map((f) => path.join(SRC, f))
const sheets = all.filter((f) => IMPORT.test(f))
const files = all
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
  .map((file) => {
    const { modules, problems } = usesOf(readFileSync(file, 'utf8'))
    return { file, problems, modules: [...modules].map(([rel, names]) => ({ css: path.resolve(path.dirname(file), rel), names })) }
  })

it('모듈을 찾고, 모든 파일이 styles.name으로만 쓴다', () => {
  expect(sheets.length).toBeGreaterThan(10)
  expect(files.flatMap((f) => f.problems.map((p) => `${label(f.file)}: ${p}`))).toEqual([])
})

describe.each(sheets.map((s) => [label(s), s]))('%s', (_, css) => {
  const classes = classesOf(readFileSync(css, 'utf8'))
  const used = files.flatMap((f) => f.modules.filter((m) => m.css === css).flatMap((m) => [...m.names].map((name) => ({ name, file: label(f.file) }))))

  it('TSX가 쓰는 클래스가 모두 있다', () => {
    expect(used.filter((u) => !classes.has(u.name))).toEqual([])
  })

  it('쓰지 않는 클래스가 없다', () => {
    const names = new Set(used.map((u) => u.name))
    expect([...classes].filter((c) => !names.has(c))).toEqual([])
  })
})
