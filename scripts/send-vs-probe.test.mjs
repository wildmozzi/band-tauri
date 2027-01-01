// node --test scripts/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fromLogs, table, tally } from './probe-stall/send-vs-probe.mjs'

const main = {
  postMsg: { slow: [[100_000, 30_000], [500_000, 8_000]] },
  listLock: { slow: [[300_000, 40_000]] },
  heap: { slow: [] },
}

test('느린 보내기마다 같은 때 느렸던 감시를 센다', () => {
  const sends = fromLogs(
    {
      rows: [
        [0, 0, 100], // 빠르다 — 세지 않는다
        [1, 110_000, 25_000], // PostMessageW 감시(100~130 ms)와 겹친다
        [2, 290_000, 30_000], // 목록 락 감시(300~340 ms)와 겹친다
        [3, 700_000, 21_000], // 아무 감시와도 안 겹친다
        [4, 900_000, 100],
      ],
    },
    { rows: [[0, 495_000, 20_000]] }, // 레벨: PostMessageW 감시(500~508 ms)와 겹친다
  )
  const t = tally(sends, main, 20_000)
  assert.deepEqual([t.sends, t.chunk, t.chunkPost, t.chunkList, t.chunkHeap], [5, 3, 1, 1, 0])
  assert.deepEqual([t.level, t.levelPost, t.levelList], [1, 1, 0])
  // 우연히 겹칠 몫: 재는 구간(0~900 ms) 안에서 시작한 느린 PostMessageW 감시의 시간
  assert.deepEqual([t.spanUs, t.postSlowUs], [900_000, 38_000])
})

test('경계: 끝이 닿기만 해도 겹친 것으로, 기준보다 짧은 보내기는 세지 않는다', () => {
  const sends = { chunk: { n: 2, fromUs: 0, toUs: 200_000, rows: [[0, 130_000, 20_000], [1, 131_000, 20_000]] }, level: { n: 0, fromUs: null, toUs: null, rows: [] } }
  const t = tally(sends, main, 20_000)
  assert.deepEqual([t.chunk, t.chunkPost], [2, 1])
  assert.equal(tally(sends, main, 50_000).chunk, 0)
})

test('표: 뺀 실행 수를 알린다', () => {
  const md = table(new Map([['e6-vis', { runs: 1, sends: 5, chunk: 3, chunkPost: 1, chunkList: 1, chunkHeap: 0, level: 1, levelPost: 1, spanUs: 900_000, postSlowUs: 38_000 }]]), 20_000, 36)
  assert.match(md, /\| e6-vis \| 1 \| 5 \| 3 \| 1 \| 1 \| 0 \| 1 \| 1 \| 4\.22% \|/)
  assert.match(md, /뺀 실행: 36/)
  assert.doesNotMatch(table(new Map(), 20_000, 0), /뺀 실행/)
})
