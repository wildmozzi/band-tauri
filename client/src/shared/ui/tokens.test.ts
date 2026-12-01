import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// 새 토큰(--ui-*)의 확정 값·글자 대비와 "새 부품은 --ui-* 토큰만 쓴다" 규칙
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const css = read('./tokens.css')

function block(selector: RegExp): Record<string, string> {
  const body = css.match(new RegExp(`${selector.source}\\s*\\{([^}]*--ui-bg:[^}]*)\\}`))?.[1]
  if (!body) throw new Error(`블록 없음: ${selector}`)
  return Object.fromEntries([...body.matchAll(/--ui-([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))
}
const THEMES = {
  dark: block(/:root,\s*\[data-theme='dark'\]/),
  light: block(/\[data-theme='light'\]/),
}

/** 사용자와 정한 값(시안, 2026-12-01 라이트 ok는 3:1로 진하게) */
const DECIDED = {
  dark: {
    bg: '#0e0f11', panel: '#151619', raised: '#1d1f23', line: '#272a2f', edge: '#3a3e45', text: '#e7e8eb', 'text-sub': '#a3a6ad',
    'text-faint': '#868a92', primary: '#f0a43a', 'primary-ink': '#1a1204', accent: '#f0a43a', 'sel-bg': '#2b2416', 'sel-ink': '#f2c47e',
    ok: '#3fcf8e', warn: '#f0c04a', bad: '#ff7378', track: '#2a2d33', cap: '#d5d7db', 'cap-edge': '#0e0f11',
  },
  light: {
    bg: '#f6f6fa', panel: '#ffffff', raised: '#ffffff', line: '#e3e3ec', edge: '#c3c4d2', text: '#1b1c22', 'text-sub': '#545766',
    'text-faint': '#686b7b', primary: '#1b1c22', 'primary-ink': '#ffffff', accent: '#6c5ce0', 'sel-bg': '#e7e3ff', 'sel-ink': '#4436b5',
    ok: '#269161', warn: '#96610c', bad: '#c2333a', track: '#e4e4ee', cap: '#ffffff', 'cap-edge': '#8b8da0',
  },
} as const

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** 글자로 쓰는 조합 — 본문·보조·상태 글자는 세 면 모두 */
const TEXT_PAIRS: [ink: string, surface: string][] = [
  ...['text', 'text-sub', 'text-faint', 'warn', 'bad'].flatMap((ink) => ['bg', 'panel', 'raised'].map((s): [string, string] => [ink, s])),
  ['text-sub', 'track'], // 아바타 첫 글자
  ['primary-ink', 'primary'],
  ['primary-ink', 'primary-hover'],
  ['bad-ink', 'bad'],
  ['bad-ink', 'bad-hover'],
  ['accent-ink', 'accent'],
  ['sel-ink', 'sel-bg'],
]

describe.each(['dark', 'light'] as const)('--ui 토큰 (%s)', (name) => {
  const theme = THEMES[name]

  it('정한 값 그대로다', () => {
    expect(theme).toMatchObject(DECIDED[name])
  })

  it.each(TEXT_PAIRS)('글자 대비 %s / %s ≥ 4.5', (ink, surface) => {
    expect(contrast(theme[ink], theme[surface])).toBeGreaterThanOrEqual(4.5)
  })

  it('조작 요소 테두리(edge-strong)와 ok는 놓이는 면과 3:1 이상, 슬라이더 손잡이·채움도 3:1 이상', () => {
    for (const surface of ['bg', 'panel', 'raised']) {
      expect(contrast(theme['edge-strong'], theme[surface]), `edge-strong/${surface}`).toBeGreaterThanOrEqual(3)
      expect(contrast(theme.ok, theme[surface]), `ok/${surface}`).toBeGreaterThanOrEqual(3)
      // 손잡이는 면이나 테두리 중 하나가 바탕과 구분되면 된다
      expect(Math.max(contrast(theme.cap, theme[surface]), contrast(theme['cap-edge'], theme[surface])), `cap/${surface}`).toBeGreaterThanOrEqual(3)
    }
    for (const fill of ['accent', 'text-faint', 'ok']) expect(contrast(theme[fill], theme.track), `${fill}/track`).toBeGreaterThanOrEqual(3)
  })

  it('포커스·강조색은 세 면과 3:1 이상(글자 아닌 표시)', () => {
    for (const surface of ['bg', 'panel', 'raised']) expect(contrast(theme.accent, theme[surface])).toBeGreaterThanOrEqual(3)
  })
})

it('두 테마가 같은 토큰을 정의한다', () => {
  expect(Object.keys(THEMES.light).sort()).toEqual(Object.keys(THEMES.dark).sort())
})

describe('새 부품 CSS', () => {
  const kit = read('./kit/kit.css')
  const defined = new Set([...css.matchAll(/(--[\w-]+)\s*:/g), ...kit.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]))
  /** 쓰는 쪽이 넘기는 값: 슬라이더 비율(컴포넌트 인라인), 막대 굵기(기본값 있음) */
  const fromOutside = new Set(['--ui-slider-ratio', '--ui-meter-size'])

  it('--ui-* 토큰만 쓰고 전부 정의돼 있다', () => {
    const used = [...kit.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1])
    expect(used.length).toBeGreaterThan(50)
    expect(used.filter((v) => !v.startsWith('--ui-'))).toEqual([])
    expect(used.filter((v) => !defined.has(v) && !fromOutside.has(v))).toEqual([])
  })

  it('색을 직접 적지 않고, 모든 선택자가 ui- 클래스로 시작한다', () => {
    expect(kit.match(/#[0-9a-f]{3,8}\b|rgba?\(/gi)).toBeNull()
    const selectors = [...kit.matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1].split(',')).map((s) => s.trim()).filter((s) => !s.startsWith('@'))
    expect(selectors.filter((s) => !s.startsWith('.ui-'))).toEqual([])
  })

  it('부품 TSX의 클래스도 ui- 접두사만 쓴다', () => {
    const dir = new URL('./kit/', import.meta.url)
    const tsx = readdirSync(dir).filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'))
    expect(tsx.length).toBeGreaterThan(10)
    for (const f of tsx) {
      for (const [, cls] of readFileSync(new URL(f, dir), 'utf8').matchAll(/className="([^"]+)"/g)) {
        for (const c of cls.split(/\s+/)) expect(c, f).toMatch(/^ui-/)
      }
    }
  })
})
