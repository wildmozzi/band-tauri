/**
 * 화면에 실제로 그려진 글자·아이콘·레벨 막대의 색 대비를 잰다(WCAG 2.x 대비 공식).
 * 토큰 값끼리의 대비는 단위 시험(shared/ui/tokens.test.ts)이 보지만, "어느 글자가 어느 면 위에 놓였는지"는 화면에서만 알 수 있다 —
 * 라이트 테마에서 바탕과 같은 색의 아이콘이 기준 이미지를 통과한 일이 있었다(#284).
 *
 * 재는 법: 요소에서 문서 뿌리까지 올라가며 배경색을 알파로 겹쳐 실제 바탕을 구하고(opacity는 그 묶음 전체를 뒤 배경과 섞는다),
 * 글자·아이콘 색도 같은 방법으로 겹친 뒤 비교한다.
 * 기준: 글자 4.5:1, 큰 글자(24px 이상, 또는 18.66px 이상이면서 굵게) 3:1, 아이콘·레벨 막대 채움 3:1.
 * 그라디언트 면(UI A+의 단추·채널 판·표시창) 위의 글자는 그라디언트의 모든 색 멈춤을 바탕 후보로 놓고 가장 낮은 대비로 판정한다.
 * 재지 않는 것(뺀 수를 돌려준다): 꺼진 조작 요소(WCAG가 뺀다), 그림(배경 이미지) 위에 놓여 바탕색을 알 수 없는 것,
 * 열지 않은 대화상자. 눌러야 나오는 상태(hover·눌림)는 contrast.e2e.ts가 몇 화면에서 따로 눌러 보고 잰다.
 */
import type { Locator } from '@playwright/test'

export interface ContrastFinding {
  /** text = 글자, icon = 아이콘(svg), fill = 레벨 막대·슬라이더의 채움 */
  kind: 'text' | 'icon' | 'fill'
  /** 무엇인지 알아볼 글(글자의 앞부분, 아이콘·막대는 가까운 이름) */
  what: string
  ratio: number
  required: number
  /** 겹친 뒤의 색 */
  ink: string
  surface: string
}

export interface ContrastReport {
  /** 잰 것의 수(종류별) */
  checked: Record<ContrastFinding['kind'], number>
  failures: ContrastFinding[]
  /** 꺼져 있어서 재지 않은 수 */
  disabled: number
  /** 그림 위에 놓여 바탕을 알 수 없어 재지 않은 것 */
  unknown: string[]
}

/** 그 요소 안에 보이는 글자·아이콘·막대 채움을 모두 잰다 */
export function measureContrast(scope: Locator): Promise<ContrastReport> {
  return scope.evaluate((root) => {
    type Rgba = [number, number, number, number]
    type Kind = ContrastFinding['kind']

    const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    /** 계산된 색 문자열(rgb·rgba·color() 등)을 캔버스로 풀어 0~1 값으로 */
    const parse = (value: string): Rgba => {
      const m = value.match(/^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/)
      if (m) return [Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255, m[4] === undefined ? 1 : Number(m[4])]
      probe.clearRect(0, 0, 1, 1)
      probe.fillStyle = value
      probe.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data
      return [r / 255, g / 255, b / 255, a / 255]
    }
    /** 위 색을 불투명한 아래 색 위에 겹친다 */
    const over = (top: Rgba, under: Rgba): Rgba => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1) as Rgba
    const mix = (from: Rgba, to: Rgba, amount: number): Rgba => [0, 1, 2].map((i) => from[i] + (to[i] - from[i]) * amount).concat(1) as Rgba
    const luminance = (c: Rgba) => {
      const [r, g, b] = c.slice(0, 3).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const ratioOf = (a: Rgba, b: Rgba) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
      return (hi + 0.05) / (lo + 0.05)
    }
    const hex = (c: Rgba) => '#' + c.slice(0, 3).map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')

    /**
     * 요소 하나의 그리기 정보(한 번만 읽는다 — 글자마다 조상을 다시 읽으면 화면 하나에 getComputedStyle을 수천 번 부른다).
     * layers: 배경 그림이 그라디언트뿐이면 겹(위에서 아래 순서)마다 색 멈춤들, 그림(url)이 섞였으면 'picture', 없으면 null
     */
    interface NodeInfo {
      opacity: number
      hidden: boolean
      color: Rgba
      layers: Rgba[][] | 'picture' | null
    }
    const infos = new Map<Element, NodeInfo>()
    const COLOR = /rgba?\([^()]*\)|color\([^()]*\)|#[0-9a-f]{3,8}\b/gi
    /** 맨 바깥 쉼표로 겹을 나눈다(그라디언트 안의 쉼표는 괄호 안이다) */
    const splitLayers = (image: string): string[] => {
      const layers: string[] = []
      let depth = 0
      let start = 0
      for (let i = 0; i < image.length; i++) {
        if (image[i] === '(') depth += 1
        else if (image[i] === ')') depth -= 1
        else if (image[i] === ',' && depth === 0) {
          layers.push(image.slice(start, i))
          start = i + 1
        }
      }
      layers.push(image.slice(start))
      return layers.map((l) => l.trim())
    }
    const infoOf = (node: Element): NodeInfo => {
      let info = infos.get(node)
      if (!info) {
        const style = getComputedStyle(node)
        const image = style.backgroundImage
        let layers: NodeInfo['layers'] = null
        if (image !== 'none') {
          // 빈 겹(none — 다크의 알루미늄 결)은 뺀다. 고르는 칸(select)의 화살표는 오른쪽 끝에 한 번만 그리는 작은 그림이라 글자 바탕이 아니다
          const arrow = node.tagName === 'SELECT' && style.backgroundRepeat === 'no-repeat'
          const parts = splitLayers(image).filter((p) => p !== 'none' && !(arrow && p.startsWith('url(')))
          // 그라디언트만이면 색 멈춤을 모두 바탕 후보로 본다. 그림(url)·알 수 없는 것이 하나라도 있으면 바탕을 알 수 없다
          layers = parts.every((p) => /^(repeating-)?(linear|radial|conic)-gradient\(/.test(p)) ? parts.map((p) => (p.match(COLOR) ?? []).map(parse)) : 'picture'
          if (layers !== 'picture' && layers.some((stops) => stops.length === 0)) layers = 'picture'
          // 읽지 못하는 색 표기(oklch()·lab()·currentcolor·색 이름…)가 멈춤에 있으면 그 멈춤만 조용히 빠지지 않게 "알 수 없음"(→ 실패)으로 둔다:
          // 그라디언트의 인자는 방향·모양(첫 인자), 색 멈춤(읽은 색이 꼭 하나), 색 없는 자리 표시(50%)뿐이어야 한다
          if (layers !== 'picture') {
            const known = parts.every((p) =>
              splitLayers(p.slice(p.indexOf('(') + 1, -1)).every((arg, i) => {
                if ((arg.match(COLOR) ?? []).length === 1) return arg.replace(COLOR, '').trim() === '' || /^[\d.\s%pxdeg-]+$/.test(arg.replace(COLOR, '').trim())
                if (/^[\d.]+(%|px)$/.test(arg)) return true
                // 방향·모양: "90deg", "to right", "circle at 50% 0px", "120% 90% at 50% 0px", "from 0deg at …" — 수·길이나 정해진 낱말로 시작한다(색 이름은 아니다)
                return i === 0 && /^(-?[\d.]+(deg|turn|rad|grad|%|px)|(to|from|at|circle|ellipse|closest-side|closest-corner|farthest-side|farthest-corner)\b)[a-z\d\s.%-]*$/.test(arg)
              }),
            )
            if (!known) layers = 'picture'
          }
          if (parts.length === 0) layers = null
        }
        info = {
          opacity: Number(style.opacity),
          hidden: style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0,
          color: parse(style.backgroundColor),
          layers,
        }
        infos.set(node, info)
      }
      return info
    }
    const sameColor = (a: Rgba, b: Rgba) => a.every((v, i) => Math.abs(v - b[i]) < 0.002)
    const unique = (colors: Rgba[]) => colors.filter((c, i) => colors.findIndex((d) => sameColor(c, d)) === i)

    /**
     * 요소가 놓인 실제 바탕과, 그 위에 그려진 색(ink)의 실제 값. 그림 위라 알 수 없으면 null.
     * 뿌리에서 요소까지 내려오며 배경을 겹치고, opacity가 걸린 조상은 그 안쪽 전체를 그 조상 뒤의 바탕과 섞는다.
     * 그라디언트 면은 색 멈춤마다 바탕 후보가 된다(글자가 그라디언트의 어느 자리에 놓였는지는 보지 않는다 — 모든 후보에서 기준을 넘어야 한다).
     * 돌려주는 것은 후보마다의 (글자색, 바탕색) 쌍
     */
    const resolve = (el: Element, ink: Rgba): { ink: Rgba; surface: Rgba }[] | null => {
      const chain: Element[] = []
      for (let node: Element | null = el; node; node = node.parentElement) chain.unshift(node)
      let surfaces: Rgba[] = [[1, 1, 1, 1]] // 브라우저의 빈 바탕
      const groups: { behind: Rgba[]; opacity: number }[] = []
      let pictured = false
      for (const node of chain) {
        const info = infoOf(node)
        if (info.opacity < 1) groups.push({ behind: surfaces, opacity: info.opacity })
        if (info.color[3] > 0) {
          surfaces = unique(surfaces.map((s) => over(info.color, s)))
          if (info.color[3] === 1) pictured = false // 불투명한 면이 뒤의 그림을 덮었다
        }
        if (info.layers === 'picture') pictured = true
        else if (info.layers) {
          // 아래 겹부터 겹친다. 투명한 멈춤은 뒤의 바탕이 그대로 보인다
          for (const stops of [...info.layers].reverse()) surfaces = unique(stops.flatMap((stop) => surfaces.map((s) => over(stop, s))))
          if (surfaces.length > 64) return null // 후보가 터무니없이 많으면 재지 않는다(알 수 없음으로 알린다)
        }
      }
      if (pictured) return null
      let pairs = surfaces.map((surface) => ({ ink: over(ink, surface), surface }))
      for (const { behind, opacity } of groups.reverse()) {
        pairs = behind.flatMap((b) => pairs.map((p) => ({ ink: mix(b, p.ink, opacity), surface: mix(b, p.surface, opacity) })))
        if (pairs.length > 256) return null
      }
      return pairs
    }

    const visible = (el: Element) => {
      const rect = el.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) return false // 화면 낭독기 전용 글(1px로 잘라 둔 것)
      for (let node: Element | null = el; node; node = node.parentElement) if (infoOf(node).hidden) return false
      return true
    }
    /** 꺼진 조작 요소인가. 직접 그린 부품(슬라이더)은 네이티브 input이 형제라서, 가까운 조상에 꺼진 input이 붙어 있는지도 본다 */
    const disabled = (el: Element) => {
      if (el.closest(':disabled, [aria-disabled="true"], [data-disabled]')) return true
      const part = el.closest('[data-part]')
      return part !== null && (part.parentElement?.querySelector(':scope > input:disabled') ?? part.parentElement?.parentElement?.querySelector(':scope > input:disabled')) != null
    }
    const nameOf = (el: Element) => {
      const named = el.closest('[aria-label], button, a, [role]')
      return (named?.getAttribute('aria-label') ?? named?.textContent ?? el.parentElement?.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 30) || el.tagName.toLowerCase()
    }

    const report: ContrastReport = { checked: { text: 0, icon: 0, fill: 0 }, failures: [], disabled: 0, unknown: [] }
    const worst = new Map<Element, ContrastFinding>() // svg마다 가장 낮은 도형
    const seen = new Set<string>()
    const judge = (kind: Kind, el: Element, inkValue: string, required: number, what: string, surfaceOf: Element = el) => {
      if (!visible(el)) return
      if (disabled(el)) {
        report.disabled += 1
        return
      }
      const resolved = resolve(surfaceOf, parse(inkValue))
      if (!resolved) {
        report.unknown.push(`${kind} ${what}`)
        return
      }
      report.checked[kind] += 1
      // 바탕 후보(그라디언트의 색 멈춤) 가운데 가장 낮은 대비로 판정한다
      let ratio = Infinity
      let worstPair = resolved[0]
      for (const pair of resolved) {
        const r = ratioOf(pair.ink, pair.surface)
        if (r < ratio) {
          ratio = r
          worstPair = pair
        }
      }
      if (ratio >= required) return
      const finding = { kind, what, ratio: Math.round(ratio * 100) / 100, required, ink: hex(worstPair.ink), surface: hex(worstPair.surface) }
      if (kind === 'icon') {
        const before = worst.get(surfaceOf)
        if (!before || finding.ratio < before.ratio) worst.set(surfaceOf, finding)
        return
      }
      add(finding)
    }
    const add = (finding: ContrastFinding) => {
      const key = JSON.stringify(finding)
      if (!seen.has(key)) report.failures.push(finding)
      seen.add(key)
    }

    // ===== 글자: 글자 노드를 직접 가진 요소, 값이나 안내 글이 보이는 입력 =====
    const required = (style: CSSStyleDeclaration) => {
      const size = parseFloat(style.fontSize)
      return size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const texts = new Map<Element, string>()
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim()
      const parent = node.parentElement
      if (!text || !parent || parent.closest('svg, script, style, option')) continue
      texts.set(parent, `${texts.get(parent) ?? ''} ${text}`.trim())
    }
    for (const [el, text] of Array.from(texts)) {
      const style = getComputedStyle(el)
      judge('text', el, style.color, required(style), text.slice(0, 30))
    }
    for (const input of Array.from(root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select'))) {
      if (input instanceof HTMLInputElement && ['checkbox', 'radio', 'range', 'file', 'hidden'].includes(input.type)) continue
      const style = getComputedStyle(input)
      const shown = input instanceof HTMLSelectElement ? (input.selectedOptions[0]?.textContent ?? '') : input.value
      if (shown) judge('text', input, style.color, required(style), `입력값 ${shown.slice(0, 24)}`)
      else if ('placeholder' in input && input.placeholder) judge('text', input, getComputedStyle(input, '::placeholder').color, required(style), `안내 글 ${input.placeholder.slice(0, 24)}`)
    }

    // ===== 아이콘·그림(svg): 그려진 도형마다 선(없으면 채움)의 색, 그 안의 글자는 글자 기준. svg마다 가장 낮은 것 하나만 알린다 =====
    // 보이는지·꺼졌는지는 svg로 가린다(가는 선 하나는 크기가 0에 가깝다)
    for (const svg of Array.from(root.querySelectorAll('svg'))) {
      const what = `아이콘 ${nameOf(svg)}`
      for (const shape of Array.from(svg.querySelectorAll<SVGGraphicsElement>('path, circle, rect, line, polyline, polygon, ellipse, text'))) {
        const style = getComputedStyle(shape)
        if (shape.tagName === 'text') judge('text', svg, style.fill, required(style), (shape.textContent ?? '').trim().slice(0, 30))
        else if (style.stroke !== 'none' && parseFloat(style.strokeWidth) > 0) judge('icon', svg, style.stroke, 3, what)
        else if (style.fill !== 'none') judge('icon', svg, style.fill, 3, what)
      }
    }

    // ===== 레벨 막대·슬라이더의 채움: 채움 색과 그 뒤 홈(track)의 색 =====
    for (const fill of Array.from(root.querySelectorAll<HTMLElement>('[data-part="fill"]'))) {
      const track = fill.parentElement
      if (!track) continue
      judge('fill', fill, getComputedStyle(fill).backgroundColor, 3, `채움 ${nameOf(fill)}`, track)
    }

    for (const finding of Array.from(worst.values())) add(finding)
    return report
  })
}

/** 실패를 한 줄씩 읽기 좋게 */
export function describeFindings(findings: readonly ContrastFinding[]): string[] {
  return findings.map((f) => `${f.kind} "${f.what}" ${f.ratio}:1 (${f.ink} / ${f.surface}, 기준 ${f.required}:1)`)
}
