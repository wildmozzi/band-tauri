// 느린 보내기가 어느 감시와 같은 때였나 — `app-level-gap.mjs`가 남긴 묶음 폴더(`runs.jsonl` + `raw/`)를 읽어,
// 20 ms 넘게 걸린 청크 · 레벨 `send`마다 그 동안 5 ms 넘게 걸린 감시(PostMessageW · 웹뷰 목록 락 · 힙)가 있었는지 센다.
// 보내기와 감시 모두 시작 시각과 걸린 시간을 같은 시계(앱의 단조 시계, µs)로 적는다.
//   node scripts/probe-stall/send-vs-probe.mjs <묶음 폴더> [--over-ms 20]
// 실행마다 `raw/<실행>-slow-sends.json`(느린 보내기만 — 작다)을 읽고, 없으면 보낸 기록 전체(`-chunks.json` · `-levels.json`)를 읽는다.
// 둘 다 없는 실행은 빼고 그 수를 알린다(원자료를 줄여 실은 묶음).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const read = (p) => JSON.parse(readFileSync(p, 'utf8'))
const overlaps = (slow, from, to) => slow.some(([at, took]) => at <= to && at + took >= from)

/** 한 실행: 느린 보내기(`{ chunk, level }` — `slowSendRows` 꼴)와 감시 기록(`-main.json`) → 센 것 */
export function tally(sends, main, overUs) {
  const t = { sends: sends.chunk.n, chunk: 0, chunkPost: 0, chunkList: 0, chunkHeap: 0, level: 0, levelPost: 0, levelList: 0, levelHeap: 0, postSlowUs: 0, spanUs: 0 }
  const { fromUs, toUs } = sends.chunk
  if (fromUs != null && toUs != null) {
    t.spanUs = toUs - fromUs
    // 우연히 겹칠 몫: 재는 동안 PostMessageW 감시가 느렸던 시간
    t.postSlowUs = main.postMsg.slow.filter(([at]) => at >= fromUs && at <= toUs).reduce((s, [, took]) => s + took, 0)
  }
  for (const kind of ['chunk', 'level']) {
    for (const [, at, took] of sends[kind].rows) {
      if (took < overUs) continue
      t[kind] += 1
      if (overlaps(main.postMsg.slow, at, at + took)) t[`${kind}Post`] += 1
      if (overlaps(main.listLock.slow, at, at + took)) t[`${kind}List`] += 1
      if (overlaps(main.heap.slow, at, at + took)) t[`${kind}Heap`] += 1
    }
  }
  return t
}

/** 보낸 기록 전체(`{ rows: [[seq, 시작, 걸림]] }`) → `tally`가 받는 꼴 */
export const fromLogs = (chunks, levels) => {
  const pick = (log) => ({ n: log.rows.length, fromUs: log.rows[0]?.[1] ?? null, toUs: log.rows.at(-1)?.[1] ?? null, rows: log.rows })
  return { chunk: pick(chunks), level: pick(levels) }
}

export function table(by, overUs, skipped) {
  const ms = overUs / 1000
  const lines = [
    `| 조건 | 실행 | 청크 send | 그중 ${ms} ms 이상 | PostMessageW 감시와 겹침 | 목록 락 감시와 겹침 | 힙 감시와 겹침 | 레벨 send ${ms} ms 이상 | PostMessageW와 겹침 | PostMessageW 감시가 느렸던 시간 |`,
    '|---|---|---|---|---|---|---|---|---|---|',
  ]
  for (const [cond, t] of by) lines.push(`| ${cond} | ${t.runs} | ${t.sends} | ${t.chunk} | ${t.chunkPost} | ${t.chunkList} | ${t.chunkHeap} | ${t.level} | ${t.levelPost} | ${t.spanUs ? ((100 * t.postSlowUs) / t.spanUs).toFixed(2) : '-'}% |`)
  if (skipped) lines.push('', `보낸 기록이 실리지 않아 뺀 실행: ${skipped}`)
  return lines.join('\n')
}

function main(argv) {
  const dir = argv[0]
  if (!dir) throw new Error('묶음 폴더를 준다')
  const i = argv.indexOf('--over-ms')
  const overUs = (i > 0 ? Number(argv[i + 1]) : 20) * 1000
  const by = new Map()
  let skipped = 0
  for (const line of readFileSync(join(dir, 'runs.jsonl'), 'utf8').trim().split('\n')) {
    const run = JSON.parse(line)
    if (!run.result) continue
    const base = join(dir, 'raw', `r${run.round + 1}-${run.condition}`)
    const sends = existsSync(`${base}-slow-sends.json`) ? read(`${base}-slow-sends.json`) : existsSync(`${base}-chunks.json`) && existsSync(`${base}-levels.json`) ? fromLogs(read(`${base}-chunks.json`), read(`${base}-levels.json`)) : null
    if (!sends || !existsSync(`${base}-main.json`)) {
      skipped += 1
      continue
    }
    if (sends.overUs > overUs) throw new Error(`${base}-slow-sends.json은 ${sends.overUs / 1000} ms 넘는 것만 담았다 — --over-ms를 그 이상으로 준다`)
    const one = tally(sends, read(`${base}-main.json`), overUs)
    const t = by.get(run.condition) ?? { runs: 0 }
    by.set(run.condition, t)
    t.runs += 1
    for (const [k, v] of Object.entries(one)) t[k] = (t[k] ?? 0) + v
  }
  console.log(table(by, overUs, skipped))
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main(process.argv.slice(2))
  } catch (e) {
    console.error(e.message)
    process.exit(1)
  }
}
