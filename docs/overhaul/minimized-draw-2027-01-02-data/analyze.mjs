// usage: node analyze.mjs <runsDir> <outDir> [--pair <B>:<A>]…   (기본 --pair pause:draw)
// runsDir/<묶음>/rNN-<팔>/{runs.jsonl,env.json} → outDir/<묶음>.csv, outDir/runs.jsonl, outDir/stats.json, 표준출력에 읽기용 통계.
// 짝 = 같은 라운드의 두 팔(B − A). 팔마다의 요약은 짝이 없는 팔(대조)도 낸다.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const { flatten } = await import(pathToFileURL(join(ROOT, 'scripts/app-level-gap.mjs')).href)

const argv = process.argv.slice(2)
const [runsDir, outDir] = argv
const pairsArg = argv.flatMap((a, i) => (a === '--pair' ? [argv[i + 1].split(':')] : []))
const PAIRS = pairsArg.length ? pairsArg : [['pause', 'draw']]
/** 청크 보내기 하나가 이보다 오래 걸렸으면 그 실행은 "섰다"(앞 문서와 같은 기준) */
const STALL_MS = 200
mkdirSync(outDir, { recursive: true })

const med = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  const n = s.length
  return n === 0 ? NaN : n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2
}
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length
const sd = (xs) => {
  const m = mean(xs)
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1))
}
const r2 = (x, d = 2) => (Number.isFinite(x) ? Number(x.toFixed(d)) : null)
const summary = (xs, d = 2) => (xs.length ? `${r2(med(xs), d)} [${r2(Math.min(...xs), d)}~${r2(Math.max(...xs), d)}]` : '—')

// 결정적 난수(재현되게)
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 짝 차이의 부호 뒤집기 순열 검정(평균 차이, 양쪽). n ≤ 20이면 전부 세고 아니면 20만 번 */
function signFlip(d) {
  const n = d.length
  const obs = Math.abs(mean(d))
  let hit = 0
  let total = 0
  const r = rng(12345)
  const exact = n <= 20
  const iters = exact ? 1 << n : 200000
  for (let m = 0; m < iters; m++) {
    let s = 0
    for (let i = 0; i < n; i++) s += (exact ? m & (1 << i) : r() < 0.5) ? d[i] : -d[i]
    if (Math.abs(s / n) >= obs - 1e-12) hit++
    total++
  }
  return hit / total
}

/** Wilcoxon 부호 순위(양쪽, 0 차이는 뺀다, 동순위 평균 순위) — 정확(n ≤ 20) 또는 몬테카를로 */
function wilcoxon(d0) {
  const d = d0.filter((x) => x !== 0)
  const n = d.length
  if (n === 0) return { n: 0, p: 1 }
  const idx = d.map((x, i) => i).sort((a, b) => Math.abs(d[a]) - Math.abs(d[b]))
  const rank = new Array(n)
  for (let i = 0; i < n; ) {
    let j = i
    while (j + 1 < n && Math.abs(d[idx[j + 1]]) === Math.abs(d[idx[i]])) j++
    for (let k = i; k <= j; k++) rank[idx[k]] = (i + j) / 2 + 1
    i = j + 1
  }
  const wPlus = d.reduce((s, x, i) => s + (x > 0 ? rank[i] : 0), 0)
  const tot = (n * (n + 1)) / 2
  const obs = Math.abs(wPlus - tot / 2)
  let hit = 0
  let total = 0
  const r = rng(777)
  const exact = n <= 20
  const iters = exact ? 1 << n : 200000
  for (let m = 0; m < iters; m++) {
    let w = 0
    for (let i = 0; i < n; i++) if (exact ? m & (1 << i) : r() < 0.5) w += rank[i]
    if (Math.abs(w - tot / 2) >= obs - 1e-9) hit++
    total++
  }
  return { n, p: hit / total }
}

/** 짝 차이 평균의 부트스트랩 95% 구간(백분위, 2만 번) */
function bootstrap(d) {
  const r = rng(2027)
  const n = d.length
  const means = []
  for (let k = 0; k < 20000; k++) means.push(mean(Array.from({ length: n }, () => d[Math.floor(r() * n)])))
  means.sort((a, b) => a - b)
  return [means[Math.floor(0.025 * (means.length - 1))], means[Math.floor(0.975 * (means.length - 1))]]
}

const lnFact = (n) => {
  let s = 0
  for (let i = 2; i <= n; i++) s += Math.log(i)
  return s
}
const choose = (n, k) => Math.exp(lnFact(n) - lnFact(k) - lnFact(n - k))
/** Fisher 정확 검정(양쪽) — a/n1 대 b/n2 */
function fisher(a, n1, b, n2) {
  const k = a + b
  const p = (x) => (choose(n1, x) * choose(n2, k - x)) / choose(n1 + n2, k)
  const obs = p(a)
  let s = 0
  for (let x = Math.max(0, k - n2); x <= Math.min(n1, k); x++) if (p(x) <= obs + 1e-12) s += p(x)
  return Math.min(1, s)
}
/** 맞지 않는 짝으로 하는 McNemar 정확 검정(양쪽): b = B만 섬, c = A만 섬 */
function mcnemar(b, c) {
  const n = b + c
  if (n === 0) return 1
  let s = 0
  for (let x = 0; x <= Math.min(b, c); x++) s += choose(n, x) * 0.5 ** n
  return Math.min(1, 2 * s)
}
/** Clopper–Pearson 95% 구간(이분법) */
function binomCi(k, n) {
  const cdf = (p, x) => {
    let s = 0
    for (let i = 0; i <= x; i++) s += choose(n, i) * p ** i * (1 - p) ** (n - i)
    return s
  }
  const solve = (f) => {
    let lo = 0
    let hi = 1
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2
      if (f(mid)) lo = mid
      else hi = mid
    }
    return (lo + hi) / 2
  }
  const lower = k === 0 ? 0 : solve((p) => 1 - cdf(p, k - 1) < 0.025)
  const upper = k === n ? 1 : solve((p) => cdf(p, k) > 0.025)
  return [lower, upper]
}
/** A의 참 비율이 0일 때, B의 참 비율이 얼마면 n실행 가운데 한 번 이상 설 확률이 80%인가 */
const detectableRate = (n) => 1 - 0.2 ** (1 / n)

// [열 이름(flatten), 소수 자리, 표시 이름]
const METRICS = [
  ['chunkSendMaxMs', 2, '청크 send 최대 ms(구간)'],
  ['levelSendMaxMs', 2, '레벨 send 최대 ms(구간)'],
  ['tapSendMaxMs', 2, 'mixTap sendMaxMs(엔진 시작부터)'],
  ['tapSlowSends', 0, 'mixTap slowSends(100 ms 넘김)'],
  ['tapDroppedFrames', 0, 'mixTap droppedFrames'],
  ['tapOverflows', 0, 'mixTap overflows'],
  ['chunkJsGapP99Ms', 1, '페이지 청크 간격 p99 ms'],
  ['chunkJsGapMaxMs', 1, '페이지 청크 간격 최대 ms'],
  ['jsGapP99Ms', 1, '페이지 레벨 간격 p99 ms'],
  ['jsGapMaxMs', 1, '페이지 레벨 간격 최대 ms'],
  ['jsOver200', 0, '레벨 간격 200 ms 넘음'],
  ['pathLost', 0, '못 받은 레벨 묶음'],
  ['chunkLost', 0, '못 받은 청크(보낸 수 − 받은 수)'],
  ['pathExtraP99Ms', 1, '길이 더한 지연 p99 ms'],
  ['fromAppConcealedFrames', 0, '상대가 은닉한 앱 소리 프레임'],
  ['appConcealedFrames', 0, '앱 은닉 프레임'],
  ['appXruns', 0, '앱 xrun'],
  ['appBufferP99Ms', 2, '앱 버퍼 지연 p99 ms'],
  ['appCallbackLateP99Us', 0, '앱 콜백 늦음 p99 µs'],
  ['postMsgMaxMs', 2, 'PostMessageW 감시 최대 ms'],
  ['appMainSlowMaxMs', 1, '앱 메인 밀림 최대 ms'],
  ['timerGapMaxMs', 1, '페이지 타이머 간격 최대 ms'],
  ['statsRttP99Ms', 1, 'engine_stats 왕복 p99 ms'],
  ['gpuCpuPct', 2, 'WebView2 GPU 프로세스 CPU %'],
  ['rendererCpuPct', 2, '렌더러 CPU %'],
  ['browserCpuPct', 2, '브라우저 프로세스 CPU %'],
  ['appCpuPct', 2, '앱 프로세스 CPU %'],
  ['webviewTotalCpuPct', 2, '앱 + WebView2 합 CPU %'],
  ['systemCpuPct', 1, 'PC 전체 CPU %'],
  ['cpuBeforePct', 1, '실행 직전 PC CPU %'],
  ['drawStyleWritesPerS', 1, '제품 스타일 쓰기/초'],
  ['drawAnimatesPerS', 1, '제품 움직임 걸기/초'],
]
const EXTRA = ['set', 'round', 'arm', 'order', 'condition', 'startedAt', 'display', 'displayEvents', 'visibility', 'minimizedAttr', 'keepPaints', 'stuckSends', 'stalled', 'error']
const COLS = [...EXTRA, ...METRICS.map((m) => m[0])]

const all = []
const report = {}
for (const set of readdirSync(runsDir).filter((c) => !c.includes('.') && existsSync(join(runsDir, c)))) {
  const rows = []
  for (const dir of readdirSync(join(runsDir, set)).filter((d) => /^r\d+-[a-z0-9]+$/.test(d))) {
    const [, round, arm] = /^r(\d+)-([a-z0-9]+)$/.exec(dir)
    const file = join(runsDir, set, dir, 'runs.jsonl')
    if (!existsSync(file)) continue
    const envFile = join(runsDir, set, dir, 'env.json')
    const env = existsSync(envFile) ? JSON.parse(readFileSync(envFile, 'utf8')) : {}
    for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
      const run = JSON.parse(line)
      const f = flatten(run)
      const w = run.webviewCpu
      all.push({ ...run, set, pairRound: Number(round), arm, displayAtStart: env.displayAtStart })
      rows.push({
        ...f,
        set,
        round: Number(round),
        arm,
        display: env.displayAtStart ?? '',
        chunkLost: f.chunkEngCount === undefined || f.chunkJsCount === undefined ? undefined : f.chunkEngCount - f.chunkJsCount,
        webviewTotalCpuPct: w ? r2(w.app + w.browser + w.renderer + w.gpu + (w.other ?? 0), 2) : undefined,
        stalled: f.chunkSendMaxMs === undefined ? '' : f.chunkSendMaxMs >= STALL_MS ? 1 : 0,
        error: run.error ?? (run.result ? '' : 'no result'),
      })
    }
  }
  rows.sort((x, y) => x.startedAt.localeCompare(y.startedAt))
  for (const r of rows) r.order = 1 + rows.filter((x) => x.round === r.round && x.startedAt < r.startedAt).length
  writeFileSync(join(outDir, `${set}.csv`), [COLS.join(','), ...rows.map((r) => COLS.map((c) => r[c] ?? '').join(','))].join('\n') + '\n')

  const ok = rows.filter((r) => !r.error && r.chunkSendMaxMs !== undefined)
  const arms = [...new Set(rows.map((r) => r.arm))]
  const rep = { runs: rows.length, measured: ok.length, failed: rows.filter((r) => r.error).map((r) => `r${r.round}-${r.arm}: ${r.error}`), span: [rows[0]?.startedAt, rows.at(-1)?.startedAt], display: {}, arms: {}, pairs: {} }
  for (const r of rows) rep.display[r.display] = (rep.display[r.display] ?? 0) + 1
  rep.displayEventsTotal = rows.reduce((s, r) => s + (Number(r.displayEvents) || 0), 0)
  for (const arm of arms) {
    const mine = ok.filter((r) => r.arm === arm)
    const stalled = mine.filter((r) => r.stalled === 1).length
    rep.arms[arm] = {
      condition: mine[0]?.condition,
      runs: mine.length,
      stalled,
      stalledCi95: mine.length ? binomCi(stalled, mine.length).map((x) => r2(x, 3)) : null,
      stuckDumps: mine.reduce((s, r) => s + (Number(r.stuckSends) || 0), 0),
      visibility: [...new Set(mine.map((r) => r.visibility))],
      minimizedAttr: [...new Set(mine.map((r) => r.minimizedAttr))],
      metrics: Object.fromEntries(
        METRICS.map(([m, d]) => {
          const xs = mine.map((r) => r[m]).filter((x) => x !== undefined && x !== '')
          return [m, { n: xs.length, summary: summary(xs, d), mean: r2(mean(xs), 3), sum: r2(xs.reduce((a, b) => a + b, 0), 2), values: xs }]
        }),
      ),
    }
  }
  for (const [B, A] of PAIRS) {
    if (!arms.includes(A) || !arms.includes(B)) continue
    const rounds = [...new Set(ok.map((r) => r.round))].filter((p) => ok.some((r) => r.round === p && r.arm === A) && ok.some((r) => r.round === p && r.arm === B)).sort((a, b) => a - b)
    const of = (arm, p) => ok.find((r) => r.round === p && r.arm === arm)
    const sa = rounds.map((p) => of(A, p).stalled)
    const sb = rounds.map((p) => of(B, p).stalled)
    const onlyB = sb.filter((x, i) => x && !sa[i]).length
    const onlyA = sa.filter((x, i) => x && !sb[i]).length
    const ka = sa.filter(Boolean).length
    const kb = sb.filter(Boolean).length
    const pr = {
      pairs: rounds.length,
      stalled: { [A]: ka, [B]: kb, onlyA, onlyB, both: sa.filter((x, i) => x && sb[i]).length, fisherP: r2(fisher(ka, rounds.length, kb, rounds.length), 4), mcnemarP: r2(mcnemar(onlyB, onlyA), 4), detectableRateIfOtherIsZero: r2(detectableRate(rounds.length), 3) },
      metrics: {},
    }
    const half = Math.floor(rounds.length / 2)
    for (const [m, dgt] of METRICS) {
      const a = rounds.map((p) => of(A, p)[m])
      const b = rounds.map((p) => of(B, p)[m])
      if (rounds.length < 2 || a.some((x) => x === undefined || x === '') || b.some((x) => x === undefined || x === '')) continue
      const d = b.map((x, i) => x - a[i])
      const first = rounds.flatMap((p) => [of(A, p), of(B, p)]).filter((r) => r.order === 1).map((r) => r[m])
      const second = rounds.flatMap((p) => [of(A, p), of(B, p)]).filter((r) => r.order === 2).map((r) => r[m])
      pr.metrics[m] = {
        [A]: summary(a, dgt),
        [B]: summary(b, dgt),
        meanA: r2(mean(a), 3),
        meanB: r2(mean(b), 3),
        diffMean: r2(mean(d), 3),
        diffMedian: r2(med(d), 3),
        diffSd: r2(sd(d), 3),
        bHigher: d.filter((x) => x > 0).length,
        aHigher: d.filter((x) => x < 0).length,
        same: d.filter((x) => x === 0).length,
        wilcoxonP: r2(wilcoxon(d).p, 4),
        signFlipP: r2(signFlip(d), 4),
        bootMean95: bootstrap(d).map((x) => r2(x, 3)),
        // 이 n · 이 흩어짐에서 80% 확률로 잡았을 평균 차이(양쪽 5%, 정규 근사): 2.8 × sd / √n
        mde80: r2((2.8 * sd(d)) / Math.sqrt(d.length), 3),
        halves: { diffMeanFirst: r2(mean(d.slice(0, half)), 3), diffMeanSecond: r2(mean(d.slice(half)), 3), allFirst: summary([...a.slice(0, half), ...b.slice(0, half)], dgt), allSecond: summary([...a.slice(half), ...b.slice(half)], dgt) },
        order: { ranFirst: summary(first, dgt), ranSecond: summary(second, dgt) },
      }
    }
    rep.pairs[`${B}-${A}`] = pr
  }
  report[set] = rep
}
writeFileSync(join(outDir, 'runs.jsonl'), all.map((r) => JSON.stringify(r)).join('\n') + '\n')
writeFileSync(join(outDir, 'stats.json'), JSON.stringify(report, null, 1) + '\n')
const name = Object.fromEntries(METRICS.map(([m, , n]) => [m, n]))
for (const [set, rep] of Object.entries(report)) {
  console.log(`\n== ${set}: runs ${rep.runs}, measured ${rep.measured}, display ${JSON.stringify(rep.display)}, displayEvents ${rep.displayEventsTotal}, failed ${rep.failed.length} ${rep.failed.join(' | ')}`)
  console.log(`   span ${rep.span.join(' → ')}`)
  for (const [arm, a] of Object.entries(rep.arms)) {
    console.log(`\n-- arm ${arm} (${a.condition}) n ${a.runs}: stalled(≥${STALL_MS} ms) ${a.stalled} CI95 [${a.stalledCi95}] dumps ${a.stuckDumps} vis ${a.visibility} minAttr ${a.minimizedAttr}`)
    for (const [m, s] of Object.entries(a.metrics)) console.log(`   ${name[m].padEnd(34)} ${s.summary.padEnd(26)} mean ${s.mean} sum ${s.sum}`)
  }
  for (const [k, pr] of Object.entries(rep.pairs)) {
    console.log(`\n-- pair ${k} n ${pr.pairs}: stalled ${JSON.stringify(pr.stalled)}`)
    for (const [m, s] of Object.entries(pr.metrics)) console.log(`   ${name[m].padEnd(34)} d̄ ${s.diffMean} med ${s.diffMedian} sd ${s.diffSd} (+${s.bHigher}/-${s.aHigher}/=${s.same}) W p ${s.wilcoxonP} flip p ${s.signFlipP} CI95 [${s.bootMean95}] mde ${s.mde80} | halves d̄ ${s.halves.diffMeanFirst} / ${s.halves.diffMeanSecond} | drift ${s.halves.allFirst} → ${s.halves.allSecond} | order ${s.order.ranFirst} vs ${s.order.ranSecond}`)
  }
}
