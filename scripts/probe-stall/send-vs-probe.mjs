// 느린 보내기가 어느 감시와 같은 때였나 — `app-level-gap.mjs`가 남긴 묶음 폴더(`runs.jsonl` + `raw/`)를 읽어,
// 20 ms 넘게 걸린 청크 · 레벨 `send`마다 그 동안 5 ms 넘게 걸린 감시(PostMessageW · 웹뷰 목록 락 · 힙)가 있었는지 센다.
// 보내기와 감시 모두 시작 시각과 걸린 시간을 같은 시계(앱의 단조 시계, µs)로 적는다.
//   node scripts/probe-stall/send-vs-probe.mjs <묶음 폴더> [--over-ms 20]
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2]
if (!dir) throw new Error('묶음 폴더를 준다')
const i = process.argv.indexOf('--over-ms')
const overUs = (i > 0 ? Number(process.argv[i + 1]) : 20) * 1000
const read = (p) => JSON.parse(readFileSync(p, 'utf8'))
const overlaps = (slow, from, to) => slow.some(([at, took]) => at <= to && at + took >= from)

const by = new Map()
for (const line of readFileSync(join(dir, 'runs.jsonl'), 'utf8').trim().split('\n')) {
  const run = JSON.parse(line)
  if (!run.result) continue
  const base = join(dir, 'raw', `r${run.round + 1}-${run.condition}`)
  const main = read(`${base}-main.json`)
  const t = by.get(run.condition) ?? { runs: 0, sends: 0, chunk: 0, chunkPost: 0, chunkList: 0, chunkHeap: 0, level: 0, levelPost: 0, levelList: 0, levelHeap: 0, postSlowUs: 0, spanUs: 0 }
  by.set(run.condition, t)
  t.runs += 1
  for (const [kind, file] of [['chunk', '-chunks.json'], ['level', '-levels.json']]) {
    const rows = read(base + file).rows
    if (kind === 'chunk' && rows.length) {
      const from = rows[0][1]
      const to = rows[rows.length - 1][1]
      t.sends += rows.length
      t.spanUs += to - from
      // 우연히 겹칠 몫: 재는 동안 PostMessageW 감시가 느렸던 시간의 비율
      t.postSlowUs += main.postMsg.slow.filter(([at]) => at >= from && at <= to).reduce((s, [, took]) => s + took, 0)
    }
    for (const [, at, took] of rows) {
      if (took < overUs) continue
      t[kind] += 1
      if (overlaps(main.postMsg.slow, at, at + took)) t[`${kind}Post`] += 1
      if (overlaps(main.listLock.slow, at, at + took)) t[`${kind}List`] += 1
      if (overlaps(main.heap.slow, at, at + took)) t[`${kind}Heap`] += 1
    }
  }
}
console.log(`| 조건 | 실행 | 청크 send | 그중 ${overUs / 1000} ms 이상 | PostMessageW 감시와 겹침 | 목록 락 감시와 겹침 | 힙 감시와 겹침 | 레벨 send ${overUs / 1000} ms 이상 | PostMessageW와 겹침 | PostMessageW 감시가 느렸던 시간 |`)
console.log('|---|---|---|---|---|---|---|---|---|---|')
for (const [cond, t] of by) {
  console.log(`| ${cond} | ${t.runs} | ${t.sends} | ${t.chunk} | ${t.chunkPost} | ${t.chunkList} | ${t.chunkHeap} | ${t.level} | ${t.levelPost} | ${t.spanUs ? ((100 * t.postSlowUs) / t.spanUs).toFixed(2) : '-'}% |`)
}
