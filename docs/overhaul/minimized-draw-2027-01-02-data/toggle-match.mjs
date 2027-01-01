// usage: node toggle-match.mjs <묶음 폴더(…/toggle3)>  — 느린 보내기(20 ms 넘음)마다 바로 앞의 창 바꿈(최소화 · 복원)과 그 뒤 몇 ms인지
// 묶음 폴더에는 rNN-<팔>/raw/*-slow-sends.json · *-main.json(epochUnixUs)과 toggle-log.ps1이 쓴 toggles.csv가 있어야 한다.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const dir = process.argv[2]
const toggles = readFileSync(join(dir, 'toggles.csv'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => l.split(',')).map(([at, pid, what]) => ({ at: Number(at), pid, what }))
const rows = []
const perRun = []
for (const d of readdirSync(dir).filter((x) => /^r\d+-[a-z0-9]+$/.test(x)).sort()) {
  const [, round, arm] = /^r(\d+)-(.+)$/.exec(d)
  const raw = join(dir, d, 'raw')
  const files = readdirSync(raw)
  const main = JSON.parse(readFileSync(join(raw, files.find((f) => f.endsWith('-main.json'))), 'utf8'))
  const slow = JSON.parse(readFileSync(join(raw, files.find((f) => f.endsWith('-slow-sends.json'))), 'utf8'))
  const epochMs = main.epochUnixUs / 1000
  const from = epochMs + slow.chunk.fromUs / 1000
  const to = epochMs + slow.chunk.toUs / 1000
  const mine = toggles.filter((t) => t.at >= from && t.at <= to)
  const run = { round: Number(round), arm, toggles: mine.length, min: mine.filter((t) => t.what === 'min').length, restore: mine.filter((t) => t.what === 'restore').length, over20: 0, over100: 0, over200: 0, afterMin: 0, afterRestore: 0, maxMs: 0 }
  for (const kind of ['chunk', 'level']) {
    for (const [, startUs, durUs] of slow[kind].rows) {
      const at = epochMs + startUs / 1000
      const before = toggles.filter((t) => t.at <= at + 50).at(-1)
      const ms = durUs / 1000
      rows.push({ round: Number(round), arm, kind, ms: Number(ms.toFixed(1)), after: before?.what ?? '', afterMs: before ? Math.round(at - before.at) : '' })
      if (kind !== 'chunk') continue
      run.over20++
      if (ms >= 100) run.over100++
      if (ms >= 200) run.over200++
      if (ms >= 100 && before?.what === 'min') run.afterMin++
      if (ms >= 100 && before?.what === 'restore') run.afterRestore++
      run.maxMs = Math.max(run.maxMs, Number(ms.toFixed(1)))
    }
  }
  perRun.push(run)
}
const csv = (xs) => [Object.keys(xs[0]).join(','), ...xs.map((x) => Object.values(x).join(','))].join('\n') + '\n'
writeFileSync(join(dir, 'slow-sends-vs-toggles.csv'), csv(rows))
writeFileSync(join(dir, 'toggle-runs.csv'), csv(perRun))
console.log(csv(perRun))
for (const arm of [...new Set(perRun.map((r) => r.arm))]) {
  const m = perRun.filter((r) => r.arm === arm)
  const s = (k) => m.reduce((a, r) => a + r[k], 0)
  console.log(`${arm}: runs ${m.length} toggles ${s('toggles')} (min ${s('min')} restore ${s('restore')}) chunk sends ≥100 ms ${s('over100')} (after min ${s('afterMin')} · after restore ${s('afterRestore')}) ≥200 ms ${s('over200')} runs with ≥200 ${m.filter((r) => r.over200).length} max ${Math.max(...m.map((r) => r.maxMs))}`)
}
console.log(csv(rows.filter((r) => r.ms >= 100)))
