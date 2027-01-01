// usage: node analyze.mjs <runsDir> <outDir>
// runsDir/<cond>/pNN-(old|new)/{runs.jsonl,env.json} → outDir/<cond>.csv, outDir/runs.jsonl, 표준출력에 통계(JSON + 읽기용)
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [runsDir, outDir] = process.argv.slice(2)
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
const summary = (xs, d = 2) => `${r2(med(xs), d)} [${r2(Math.min(...xs), d)}~${r2(Math.max(...xs), d)}]`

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

/** 짝 차이의 부호 뒤집기 순열 검정(평균 차이, 양쪽) — 짝 검정. n ≤ 20이면 전부 세고 아니면 20만 번 */
function signFlip(d) {
  const n = d.length
  const obs = Math.abs(mean(d))
  let hit = 0
  let total = 0
  if (n <= 20) {
    for (let m = 0; m < 1 << n; m++) {
      let s = 0
      for (let i = 0; i < n; i++) s += m & (1 << i) ? d[i] : -d[i]
      if (Math.abs(s / n) >= obs - 1e-12) hit++
      total++
    }
  } else {
    const r = rng(12345)
    for (let k = 0; k < 200000; k++) {
      let s = 0
      for (let i = 0; i < n; i++) s += r() < 0.5 ? d[i] : -d[i]
      if (Math.abs(s / n) >= obs - 1e-12) hit++
      total++
    }
  }
  return hit / total
}

/** Wilcoxon 부호 순위(양쪽, 0 차이는 뺀다, 동순위 평균 순위) — 부호 뒤집기로 정확/몬테카를로 p */
function wilcoxon(d0) {
  const d = d0.filter((x) => x !== 0)
  const n = d.length
  if (n === 0) return { n: 0, wPlus: 0, p: 1 }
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
  return { n, wPlus, p: hit / total }
}

/** 짝 차이의 평균 · 중앙값 부트스트랩 95% 구간(백분위, 2만 번) */
function bootstrap(d) {
  const r = rng(2027)
  const n = d.length
  const means = []
  const meds = []
  for (let k = 0; k < 20000; k++) {
    const s = Array.from({ length: n }, () => d[Math.floor(r() * n)])
    means.push(mean(s))
    meds.push(med(s))
  }
  const q = (xs, p) => [...xs].sort((a, b) => a - b)[Math.floor(p * (xs.length - 1))]
  return { mean: [q(means, 0.025), q(means, 0.975)], median: [q(meds, 0.025), q(meds, 0.975)] }
}

const METRICS = [
  ['appBufferP99', 2],
  ['appBufferP50', 2],
  ['appBufferMax', 2],
  ['appConcealed', 0],
  ['appXruns', 0],
  ['fromApp', 0],
  ['amongPeers', 0],
  ['peersXruns', 0],
  ['late1ms', 0],
  ['lateP99Us', 0],
  ['workerWakeMaxUs', 0],
  ['jsGapMax', 1],
  ['over200', 0],
  ['cpu', 1],
  ['cpuBefore', 1],
]
const TAP = ['tapDropped', 'tapOverflows', 'tapSlow', 'tapSendMax', 'tapDetached']
const COLS = ['pair', 'order', 'condition', 'binary', 'startedAt', 'display', 'displayEvents', 'visibility', ...METRICS.map((m) => m[0]), ...TAP, 'stuck', 'error']

const all = []
const report = {}
for (const cond of readdirSync(runsDir).filter((c) => existsSync(join(runsDir, c)) && !c.includes('.'))) {
  const rows = []
  for (const dir of readdirSync(join(runsDir, cond)).filter((d) => /^p\d+-(old|new)$/.test(d))) {
    const [, pair, binary] = /^p(\d+)-(old|new)$/.exec(dir)
    const file = join(runsDir, cond, dir, 'runs.jsonl')
    if (!existsSync(file)) continue
    const envFile = join(runsDir, cond, dir, 'env.json')
    const env = existsSync(envFile) ? JSON.parse(readFileSync(envFile, 'utf8')) : {}
    for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
      const run = JSON.parse(line)
      const a = run.result ?? {}
      const t = a.mixTap
      all.push({ ...run, set: 'p99-followup', pair: Number(pair), binary })
      rows.push({
        pair: Number(pair),
        condition: cond,
        binary,
        startedAt: run.startedAt,
        display: env.displayAtStart ?? '',
        displayEvents: run.displayEvents?.length ?? '',
        visibility: a.visibility?.join('>') ?? '',
        appBufferP99: a.app?.bufferMs?.p99,
        appBufferP50: a.app?.bufferMs?.p50,
        appBufferMax: a.app?.bufferMs?.max,
        appConcealed: a.app?.concealedFrames,
        appXruns: a.app?.xruns,
        fromApp: a.peers?.fromApp?.concealedFrames,
        amongPeers: a.peers?.amongPeers?.concealedFrames,
        peersXruns: a.peers?.xruns,
        late1ms: a.app?.callbackLateness?.over1ms,
        lateP99Us: a.app?.callbackLateness?.p99Us,
        workerWakeMaxUs: a.app?.workerWakeMaxUs,
        jsGapMax: a.js?.gapMs?.max,
        over200: a.js?.gapMs?.over200,
        cpu: run.systemCpuPct === undefined ? undefined : Number(run.systemCpuPct.toFixed(1)),
        cpuBefore: run.cpuBeforePct === undefined ? undefined : Number(run.cpuBeforePct.toFixed(1)),
        tapDropped: t?.droppedFrames ?? '',
        tapOverflows: t?.overflows ?? '',
        tapSlow: t?.slowSends ?? '',
        tapSendMax: t?.sendMaxMs ?? '',
        tapDetached: t?.detached ?? '',
        stuck: a.appMain?.stuck?.length ?? '',
        error: run.error ?? (run.result ? '' : 'no result'),
      })
    }
  }
  rows.sort((x, y) => x.startedAt.localeCompare(y.startedAt))
  rows.forEach((r, i) => {
    r.seq = i + 1
  })
  for (const r of rows) {
    const mate = rows.find((x) => x.pair === r.pair && x.binary !== r.binary)
    r.order = mate ? (r.startedAt < mate.startedAt ? 1 : 2) : 1
  }
  writeFileSync(join(outDir, `${cond}.csv`), [COLS.join(','), ...rows.map((r) => COLS.map((c) => r[c] ?? '').join(','))].join('\n') + '\n')

  const ok = rows.filter((r) => !r.error && r.appBufferP99 !== undefined)
  const pairs = [...new Set(ok.map((r) => r.pair))].filter((p) => ok.filter((r) => r.pair === p).length === 2).sort((a, b) => a - b)
  const of = (b, p) => ok.find((r) => r.pair === p && r.binary === b)
  const rep = { runs: rows.length, measured: ok.length, pairs: pairs.length, failed: rows.filter((r) => r.error).map((r) => `${r.pair}-${r.binary}: ${r.error}`), display: {}, metrics: {} }
  for (const r of rows) rep.display[r.display] = (rep.display[r.display] ?? 0) + 1
  rep.displayEventsTotal = rows.reduce((s, r) => s + (Number(r.displayEvents) || 0), 0)
  rep.visibility = [...new Set(rows.map((r) => r.visibility))]
  rep.span = [rows[0]?.startedAt, rows.at(-1)?.startedAt]
  for (const [m, dgt] of METRICS) {
    const o = pairs.map((p) => of('old', p)[m])
    const n = pairs.map((p) => of('new', p)[m])
    if (o.some((x) => x === undefined) || n.some((x) => x === undefined)) continue
    const d = n.map((x, i) => x - o[i])
    const half = Math.floor(pairs.length / 2)
    const w = wilcoxon(d)
    const bs = bootstrap(d)
    const first = ok.filter((r) => r.order === 1 && pairs.includes(r.pair)).map((r) => r[m])
    const second = ok.filter((r) => r.order === 2 && pairs.includes(r.pair)).map((r) => r[m])
    rep.metrics[m] = {
      old: summary(o, dgt),
      new: summary(n, dgt),
      oldMean: r2(mean(o), 3),
      newMean: r2(mean(n), 3),
      oldSum: r2(o.reduce((a, b) => a + b, 0), 2),
      newSum: r2(n.reduce((a, b) => a + b, 0), 2),
      diffMean: r2(mean(d), 3),
      diffMedian: r2(med(d), 3),
      diffSd: r2(sd(d), 3),
      newHigher: d.filter((x) => x > 0).length,
      oldHigher: d.filter((x) => x < 0).length,
      same: d.filter((x) => x === 0).length,
      wilcoxonP: r2(w.p, 4),
      signFlipP: r2(signFlip(d), 4),
      bootMean95: bs.mean.map((x) => r2(x, 3)),
      bootMedian95: bs.median.map((x) => r2(x, 3)),
      // 이 n · 이 흩어짐에서 80% 확률로 잡았을 평균 차이(양쪽 5%, 정규 근사): 2.8 × sd / √n
      mde80: r2((2.8 * sd(d)) / Math.sqrt(d.length), 3),
      firstHalf: { old: summary(o.slice(0, half), dgt), new: summary(n.slice(0, half), dgt), diffMean: r2(mean(d.slice(0, half)), 3) },
      secondHalf: { old: summary(o.slice(half), dgt), new: summary(n.slice(half), dgt), diffMean: r2(mean(d.slice(half)), 3) },
      // 시간 흐름: 두 실행 파일을 합쳐 앞 절반 · 뒤 절반
      drift: { firstHalfAll: summary([...o.slice(0, half), ...n.slice(0, half)], dgt), secondHalfAll: summary([...o.slice(half), ...n.slice(half)], dgt) },
      // 짝 안의 순서(먼저 돈 실행 · 나중에 돈 실행)
      order: { ranFirst: summary(first, dgt), ranSecond: summary(second, dgt) },
      perPairOld: o,
      perPairNew: n,
    }
  }
  const tapRows = ok.filter((r) => r.binary === 'new')
  rep.mixTap = {
    runs: tapRows.length,
    read: tapRows.filter((r) => r.tapDropped !== '').length,
    droppedSum: tapRows.reduce((s, r) => s + (Number(r.tapDropped) || 0), 0),
    overflowsSum: tapRows.reduce((s, r) => s + (Number(r.tapOverflows) || 0), 0),
    slowSum: tapRows.reduce((s, r) => s + (Number(r.tapSlow) || 0), 0),
    detachedSum: tapRows.reduce((s, r) => s + (Number(r.tapDetached) || 0), 0),
    sendMax: summary(tapRows.filter((r) => r.tapSendMax !== '').map((r) => Number(r.tapSendMax)), 2),
  }
  rep.stuck = ok.reduce((s, r) => s + (Number(r.stuck) || 0), 0)
  report[cond] = rep
}
writeFileSync(join(outDir, 'runs.jsonl'), all.map((r) => JSON.stringify(r)).join('\n') + '\n')
writeFileSync(join(outDir, 'stats.json'), JSON.stringify(report, null, 1) + '\n')
for (const [cond, rep] of Object.entries(report)) {
  console.log(`\n== ${cond}: runs ${rep.runs}, measured ${rep.measured}, pairs ${rep.pairs}, display ${JSON.stringify(rep.display)}, displayEvents ${rep.displayEventsTotal}, vis ${rep.visibility}, stuck ${rep.stuck}, failed ${rep.failed.length}`)
  console.log(`   span ${rep.span.join(' → ')}`)
  for (const [m, s] of Object.entries(rep.metrics)) {
    console.log(`${m.padEnd(16)} old ${s.old.padEnd(22)} new ${s.new.padEnd(22)} d̄ ${s.diffMean} med ${s.diffMedian} sd ${s.diffSd} (+${s.newHigher}/-${s.oldHigher}/=${s.same}) W p ${s.wilcoxonP} flip p ${s.signFlipP} CI95 mean [${s.bootMean95}] mde ${s.mde80} | halves d̄ ${s.firstHalf.diffMean} / ${s.secondHalf.diffMean} | drift ${s.drift.firstHalfAll} → ${s.drift.secondHalfAll} | order ${s.order.ranFirst} vs ${s.order.ranSecond}`)
  }
  console.log('mixTap', JSON.stringify(rep.mixTap))
}
