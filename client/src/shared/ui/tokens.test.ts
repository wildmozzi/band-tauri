import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { THEME_COLOR } from '../lib/theme'

// 새 토큰(--ui-*)의 확정 값·글자 대비. "새 CSS는 정의된 --ui-* 토큰만 쓴다"는 Stylelint가 본다
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const css = read('./tokens.css')

function block(selector: RegExp): Record<string, string> {
  const body = css.match(new RegExp(`${selector.source}\\s*\\{([^}]*--ui-bg:[^}]*)\\}`))?.[1]
  if (!body) throw new Error(`블록 없음: ${selector}`)
  return Object.fromEntries([...body.matchAll(/--ui-([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))
}
const SELECTORS = { dark: /:root,\s*\[data-theme='dark'\]/, light: /\[data-theme='light'\]/ }
const THEMES = { dark: block(SELECTORS.dark), light: block(SELECTORS.light) }

/**
 * 사용자와 정한 값(UI A+ 시안, 2026-12-28 — docs/overhaul/ui-aplus-design.md). 신호색은 청록 하나(다크 #63e8d3, 라이트 #0a6f66).
 * 시안과 다른 곳은 글자 대비(AA) 때문이다: 라이트의 text-faint(시안 #5f636a)·warn(시안 #8a5a00)을 진하게
 */
const DECIDED = {
  dark: {
    bg: '#141619', panel: '#1b1e22', raised: '#252a2f', line: '#30353b', text: '#ede9e0', 'text-sub': '#aab0b8',
    'text-faint': '#8d939c', primary: '#63e8d3', 'primary-ink': '#03211d', accent: '#63e8d3',
    ok: '#63e8d3', warn: '#f4b740', bad: '#ff7a6b', track: '#0a0b0d',
    edge: '#3c424a', 'sel-bg': '#253a3b', 'sel-ink': '#8ff0e0', cap: '#d5d8db', 'cap-edge': '#0b0c0e',
    glass: '#060b0b', lit: '#63e8d3', 'seg-off': '#16211f', amber: '#f4b740', hot: '#ff5a4a', rec: '#ff4d4d',
  },
  light: {
    bg: '#dad9d3', panel: '#e9e6de', raised: '#f5f3ec', line: '#bdbbb3', text: '#1b1d20', 'text-sub': '#4c5057',
    'text-faint': '#575b62', primary: '#0a6f66', 'primary-ink': '#ffffff', accent: '#0a6f66',
    ok: '#0a6f66', warn: '#7a4f00', bad: '#b3261e', track: '#c9c7c0',
    edge: '#a9a79f', 'sel-bg': '#cad5cd', 'sel-ink': '#07544d', cap: '#2a2d31', 'cap-edge': '#17191c',
    // 표시창(유리)과 켜진 칸은 라이트에서도 어둡고 밝다 — 실제 장비처럼
    glass: '#060b0b', lit: '#63e8d3', 'seg-off': '#16211f', amber: '#f4b740', hot: '#ff5a4a', rec: '#ff4d4d',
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

/** 반투명 덧칠(rgba)을 불투명한 면 위에 겹친 색 */
function over(overlay: string, surface: string): string {
  const m = overlay.match(/^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/)
  if (!m) throw new Error(`rgba()가 아님: ${overlay}`)
  const alpha = Number(m[4])
  const mixed = [1, 2, 3].map((i) => Math.round(Number(m[i]) * alpha + parseInt(surface.slice(i * 2 - 1, i * 2 + 1), 16) * (1 - alpha)))
  return '#' + mixed.map((v) => v.toString(16).padStart(2, '0')).join('')
}
/** 그라디언트 값 안의 색(#rrggbb)들 */
const gradientStops = (value: string): string[] => value.match(/#[0-9a-f]{6}\b/gi) ?? []

/** 글자로 쓰는 조합 — 본문·보조·상태 글자는 세 면 모두 */
const TEXT_PAIRS: [ink: string, surface: string][] = [
  ...['text', 'text-sub', 'text-faint', 'ok-text', 'warn', 'bad'].flatMap((ink) => ['bg', 'panel', 'raised'].map((s): [string, string] => [ink, s])),
  ['text-sub', 'track'], // 아바타 첫 글자
  ['primary-ink', 'primary'],
  ['primary-ink', 'primary-hover'],
  ['bad-ink', 'bad'],
  ['bad-ink', 'bad-hover'],
  ['accent-ink', 'accent'],
  ['sel-ink', 'sel-bg'],
  // 표시창(유리) 위의 글자
  ['lit', 'glass'],
  ['lit', 'glass-hi'],
  ['lit-dim', 'glass'],
  ['lit-dim', 'glass-hi'],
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

  it('레벨 막대: 켜진 칸(신호색·호박색·빨강)은 표시창과 3:1 이상, 꺼진 칸은 표시창과 구분된다', () => {
    for (const seg of ['lit', 'amber', 'hot', 'rec']) expect(contrast(theme[seg], theme.glass), `${seg}/glass`).toBeGreaterThanOrEqual(3)
    // 꺼진 칸은 정보가 아니라 자리 표시다 — 보이기만 하면 된다
    expect(contrast(theme['seg-off'], theme.glass)).toBeGreaterThan(1.1)
    expect(contrast(theme.lit, theme['seg-off'])).toBeGreaterThanOrEqual(3)
  })

  it('포커스·강조색은 세 면과 3:1 이상(글자 아닌 표시)', () => {
    for (const surface of ['bg', 'panel', 'raised']) expect(contrast(theme.accent, theme[surface])).toBeGreaterThanOrEqual(3)
  })

  /**
   * 올리거나 누른 면(면 + --ui-hover·--ui-active 덧칠)과 고른 면(sel-bg) 위에 쓰는 글자색(리뷰 #377 L1).
   * 흐린 글자·경고·실패색은 이 면들 위에서 4.5:1에 못 미치는 조합이 있어(라이트 faint/bg+hover 4.33, bad/bg+active 3.82 등) 쓰지 않는다 —
   * 올린 줄 안의 흐린 글자는 보조 글자색으로 바꾼다(RoomRow·PostRow). 실제 화면은 e2e/contrast가 올려 보고 잰다
   */
  it('올린·누른·고른 면 위의 글자(본문·보조·선택 글자색)는 4.5:1 이상', () => {
    for (const surface of ['bg', 'panel', 'raised']) {
      for (const overlay of ['hover', 'active']) {
        const lifted = over(theme[overlay], theme[surface])
        for (const ink of ['text', 'text-sub']) expect(contrast(theme[ink], lifted), `${ink}/${surface}+${overlay}`).toBeGreaterThanOrEqual(4.5)
      }
      // 신호색을 옅게 깐 면(납작한 단추의 hover, 관객 PA 줄)
      const washed = over(theme.wash, theme[surface])
      for (const ink of ['text', 'text-sub']) expect(contrast(theme[ink], washed), `${ink}/${surface}+wash`).toBeGreaterThanOrEqual(4.5)
    }
    for (const ink of ['text', 'text-sub', 'sel-ink']) expect(contrast(theme[ink], theme['sel-bg']), `${ink}/sel-bg`).toBeGreaterThanOrEqual(4.5)
  })

  /**
   * 사용자가 빛 번짐을 한 번 줄여 달라고 했다: 레벨 막대의 값(흐림 4px · 불투명도 .36)이 상한이고, 2단계에서 더한 빛
   * (주 단추·고리·표시등·표시창 숫자·켜진 칸)도 시안 값이 더 세더라도 그 안에 둔다
   */
  it('새로 더한 빛 번짐은 흐림 4px · 불투명도 .36을 넘지 않는다', () => {
    for (const name of ['glow-primary', 'lit-glow', 'led-amber-glow', 'led-rec-glow', 'lamp-glow', 'text-glow', 'ring-glow', 'ring-glow-sm']) {
      const value = theme[name]
      expect(value, name).toBeDefined()
      if (/transparent$/.test(value)) continue // 라이트: 빛 없음
      const m = value.match(/^0 0 (\d+)px rgba\(\d+, \d+, \d+, ([\d.]+)\)$/)
      expect(m, `${name}: ${value}`).not.toBeNull()
      expect(Number(m![1]), `${name} 흐림`).toBeLessThanOrEqual(4)
      expect(Number(m![2]), `${name} 불투명도`).toBeLessThanOrEqual(0.36)
    }
    // 상태 표시등(StatusDot)의 빛은 제 색(currentColor)을 쓴다 — 다크만
    if (name === 'dark') expect(theme['lamp-shadow']).toMatch(/, 0 0 4px color-mix\(in srgb, currentColor 36%, transparent\)$/)
  })

  it('켜진 스위치의 손잡이(신호색 위의 글자색)는 켜진 홈(신호색)과 3:1 이상', () => {
    expect(contrast(theme['accent-ink'], theme.accent)).toBeGreaterThanOrEqual(3)
  })

  it('단추 면(볼록한 키의 위·아래 색, 눌린 면) 위의 글자는 4.5:1 이상', () => {
    const raised = gradientStops(theme.key)
    expect(raised).toHaveLength(2)
    // 기본 글자, 눌린 토글의 글자(눌린 면에서는 이 색만 쓴다), 보조 글자
    for (const face of [...raised, theme['key-press']]) {
      for (const ink of ['text', 'sel-ink', 'text-sub']) expect(contrast(theme[ink], face), `${ink}/${face}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('파인 홈의 가는 테(groove-edge)는 놓이는 세 면과 3:1 이상, 입력칸 바닥 위의 글자는 4.5:1 이상', () => {
    for (const surface of ['bg', 'panel', 'raised']) expect(contrast(theme['groove-edge'], theme[surface]), `groove-edge/${surface}`).toBeGreaterThanOrEqual(3)
    for (const ink of ['text', 'text-sub', 'text-faint', 'bad']) expect(contrast(theme[ink], theme['field-bg']), `${ink}/field-bg`).toBeGreaterThanOrEqual(4.5)
    // 켜진 체크 칸: 신호색 네모와 그 바닥
    expect(contrast(theme.lit, theme['well-lit'])).toBeGreaterThanOrEqual(3)
  })
})

it('두 테마가 같은 토큰을 정의한다', () => {
  expect(Object.keys(THEMES.light).sort()).toEqual(Object.keys(THEMES.dark).sort())
})

describe.each(['dark', 'light'] as const)('테마에 딸린 값 (%s)', (name) => {
  it('color-scheme을 같이 건다(스크롤바·네이티브 입력 부품)', () => {
    expect(css).toMatch(new RegExp(`${SELECTORS[name].source}\\s*{\\s*color-scheme: ${name};`))
  })

  it('주소창 색(theme.ts THEME_COLOR)은 바탕색이다', () => {
    expect(THEME_COLOR[name]).toBe(THEMES[name].bg)
  })
})

it('옛 토큰(팔레트·의미·크기)은 남아 있지 않다 — 변수는 --ui-* 뿐', () => {
  expect([...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]).filter((v) => !v.startsWith('--ui-'))).toEqual([])
})

it('첫 화면(index.html)의 주소창 색은 기본 테마(다크)의 바탕색이다', () => {
  expect(read('../../../index.html')).toContain(`<meta name="theme-color" content="${THEME_COLOR.dark}" />`)
})
