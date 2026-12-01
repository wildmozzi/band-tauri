import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// CSS Modules의 클래스 이름은 타입 검사가 안 된다(styles.오타는 조용히 undefined) — TSX와 CSS가 서로 맞는지 여기서 본다
const SRC = path.resolve(import.meta.dirname, '..')
const all = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).map((f) => path.join(SRC, f))
const read = (f: string) => readFileSync(f, 'utf8')
const label = (f: string) => path.relative(SRC, f).split(path.sep).join('/')

function classesOf(css: string): Set<string> {
  const selectors = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+(?=\{)/g) ?? []
  return new Set(selectors.filter((s) => !s.trim().startsWith('@')).flatMap((s) => [...s.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((m) => m[1])))
}

interface Use {
  file: string
  css: string
  /** styles.name */
  names: string[]
  /** styles[변수]로 고를 때 후보가 되는 문자열들(props 타입의 'sm' | 'lg' 등) */
  dynamic: string[]
}

const uses: Use[] = all
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
  .flatMap((file) => {
    const source = read(file)
    const code = source.replace(/^import .*$/gm, '') // import 경로의 'field.module'을 클래스로 읽지 않게
    return [...source.matchAll(/import (\w+) from '(\.[^']+\.module\.css)'/g)].map(([, id, rel]) => ({
      file,
      css: path.resolve(path.dirname(file), rel),
      names: [...code.matchAll(new RegExp(`\\b${id}\\.(\\w+)`, 'g'))].map((m) => m[1]),
      dynamic: new RegExp(`\\b${id}\\[`).test(code) ? [...code.matchAll(/'(\w+)'/g)].map((m) => m[1]) : [],
    }))
  })

const modules = all.filter((f) => f.endsWith('.module.css'))

it('모듈을 찾는다(양성 대조)', () => {
  expect(modules.length).toBeGreaterThan(10)
})

describe.each(modules.map((m) => [label(m), m]))('%s', (_, css) => {
  const classes = classesOf(read(css))
  const users = uses.filter((u) => u.css === css)

  it('TSX가 쓰는 클래스가 모두 있다', () => {
    expect(users.flatMap((u) => u.names.filter((n) => !classes.has(n)).map((n) => `${label(u.file)}: ${n}`))).toEqual([])
  })

  it('쓰지 않는 클래스가 없다', () => {
    const used = new Set(users.flatMap((u) => [...u.names, ...u.dynamic]))
    expect([...classes].filter((c) => !used.has(c))).toEqual([])
  })
})
