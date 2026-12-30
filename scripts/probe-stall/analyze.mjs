import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
const q = (v, p) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : NaN }
for (const dir of process.argv.slice(2)) {
  const f = join(dir, 'runs.jsonl'); if (!existsSync(f)) continue
  const rows = readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.code === 0)
  const col = (k) => rows.map(k)
  const line = (name, v, d = 1) => `${name} p50 ${q(v, 0.5).toFixed(d)} p90 ${q(v, 0.9).toFixed(d)} max ${Math.max(...v).toFixed(d)}`
  console.log(`\n== ${dir.split(/[\\/]/).pop()}: ${rows.length} runs, ${rows[0].startedAt} .. ${rows.at(-1).startedAt}`)
  console.log(line('callback late max ms', col((r) => r.lateMaxUs / 1000)))
  console.log(line('device wake max ms', col((r) => r.stallMax.deviceWake / 1000)))
  console.log(line('callback exec max ms', col((r) => r.stallMax.callbackExec / 1000), 2))
  console.log(line('worker wake max ms', col((r) => r.wakeMaxUs / 1000)))
  console.log(line('watch sleep max ms', col((r) => r.stallMax.watchSleep / 1000)))
  console.log(line('watch park max ms', col((r) => r.stallMax.watchPark / 1000)))
  console.log(line('conceal %', col((r) => r.concealPct), 4))
  console.log(line('level gap max ms', col((r) => r.gapMax)))
  console.log(line('buffer max ms', col((r) => r.bufMax)))
  console.log(line('xruns', col((r) => r.xruns), 0))
  console.log(line('system cpu %', col((r) => r.systemCpuPct)))
  const inc = rows.flatMap((r) => r.incidents.map((i) => ({ tag: r.tag, ...i })))
  const by = {}; for (const i of inc) by[i.cause] = (by[i.cause] ?? 0) + 1
  console.log('incidents', inc.length, JSON.stringify(by), 'runs with outside-beat gaps', rows.filter((r) => r.outsideBeats.length).length)
  for (const i of inc.filter((i) => i.cause !== 'watchOnly')) console.log('  ', JSON.stringify(i))
  for (const r of rows.filter((r) => r.outsideBeats.length)) console.log('  beats', r.tag, JSON.stringify(r.outsideBeats))
  console.log('over GOAL: conceal>0.1%', rows.filter((r) => r.concealPct > 0.1).length, ' level gap>500', rows.filter((r) => r.gapMax > 500).length, ' late>20ms', rows.filter((r) => r.lateMaxUs > 20000).length)
}
