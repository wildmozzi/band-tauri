// node --test scripts/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ENGINE_CONFIG, FIRST_SEQ, analyze, conditionSpec, flatten, gapStats, parseArgs, quantile, renderMarkdown, toCsv } from './app-level-gap.mjs'

test('조건 이름: 엔진 수 · 창 상태 · 부하', () => {
  assert.deepEqual(conditionSpec('e2-vis'), { name: 'e2-vis', engines: 2, window: 'vis', load: false })
  assert.deepEqual(conditionSpec('e6-min+load'), { name: 'e6-min+load', engines: 6, window: 'min', load: true })
  assert.equal(conditionSpec('e3-occ').window, 'occ')
  for (const bad of ['e1-vis', 'e7-vis', 'e2', 'e2-hidden', 'e2-vis+awake', 'room']) assert.throws(() => conditionSpec(bad), /모르는 조건/)
})

test('인자', () => {
  const o = parseArgs(['--rounds', '3', '--seconds', '30', '--conditions', 'e2-vis,e6-vis+load', '--cooldown-s', '0'])
  assert.deepEqual([o.rounds, o.seconds, o.conditions, o.cooldownS], [3, 30, ['e2-vis', 'e6-vis+load'], 0])
  assert.deepEqual([parseArgs([]).rounds, parseArgs([]).seconds], [5, 120])
  for (const bad of [['--rounds', '0'], ['--seconds'], ['--conditions', 'x'], ['--nope'], ['--csv', 'a.csv']]) assert.throws(() => parseArgs(bad))
  assert.equal(parseArgs(['--csv', 'a.csv', 'dir1', 'dir2']).csvDirs.length, 2)
})

test('간격 요약: 분위수는 최근접 순위, 넘은 횟수는 초과만', () => {
  assert.equal(quantile([], 0.5), null)
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2)
  assert.equal(quantile([1, 2, 3, 4], 0.99), 4)
  const g = gapStats([0, 100, 200, 400, 1000, 1100])
  assert.deepEqual([g.n, g.p50, g.max, g.over200, g.over500, g.maxAtS], [5, 100, 600, 1, 1, 1])
  // 딱 200은 넘은 것이 아니다
  assert.equal(gapStats([0, 200]).over200, 0)
  assert.deepEqual(gapStats([5]), { n: 0, p50: null, p99: null, max: null, maxAtS: null, over200: 0, over500: 0 })
})

/** 100 ms마다 묶음 `n`개(seq 0부터). `late`(seq → 더 걸린 ms)만큼 JS에 늦게 닿는다. 앱 시계는 페이지 시계보다 7000 ms 앞선다 */
function fakeRun(n, late = {}, dropJs = []) {
  const sent = Array.from({ length: n }, (_, seq) => [seq, (7000 + seq * 100) * 1000, 40 + seq])
  const levels = sent.filter(([seq]) => !dropJs.includes(seq)).map(([seq, at]) => [seq, at / 1000 - 7000 + 2 + (late[seq] ?? 0), 2])
  const stat = (at, concealed, xruns) => [at, { xruns, cpu: { callbackP99Us: 50, workerWakeMaxUs: 900 }, peers: [{ peerId: 'p1', state: 'connected', concealed, late: 0, bufferMs: 6 + concealed / 10, concealPct: concealed / 10 }] }]
  const t = (seq) => seq * 100 + 2
  return {
    page: { levels, chunkAt: Array.from({ length: n * 5 }, (_, i) => i * 20 + 3), raf: Array.from({ length: n * 6 }, (_, i) => i * 16.7), stats: [stat(t(FIRST_SEQ) + 10, 4, 1), stat(t(n - 1) - 10, 7, 3)], rtt: [1, 2, 9], visibility0: 'visible', visibility1: 'visible' },
    appLevels: { rows: sent, callbackLateness: { count: 100, p50Us: 300, p99Us: 900, maxUs: 1500, over1ms: 2 } },
    appChunks: { rows: Array.from({ length: n * 5 }, (_, i) => [i, (7000 + i * 20) * 1000, 30]) },
    peers: { xruns: 2, fromApp: { concealedFrames: 3, concealPct: 0.0125, bufferMs: { p50: 6, p99: 7.5, max: 8 } }, amongPeers: { concealedFrames: 0 }, stall: { count: 1, watchSleepMaxUs: 250000, stalls: [{ who: 'watch.sleep', startS: 3, lenMs: 250 }] } },
  }
}

test('실행 요약: 재는 구간은 seq 30부터, 길이 더한 지연은 가장 빠른 묶음 기준', () => {
  const a = analyze(fakeRun(130, { 60: 150, 61: 60 }))
  assert.equal(a.js.bundles, 100)
  assert.equal(a.js.seqBreaks, 0)
  // seq 60이 150 ms 늦게 닿았다: 앞 간격 250, 그 뒤 seq 61(60 ms 늦음)까지 10, 다음까지 40
  assert.deepEqual([a.js.gapMs.max, a.js.gapMs.over200, a.js.gapMs.over500], [250, 1, 0])
  assert.deepEqual([a.engine.bundles, a.engine.gapMs.max, a.engine.gapMs.over200], [100, 100, 0])
  assert.deepEqual([a.path.matched, a.path.lost, a.path.extraMs.max, a.path.over50, a.path.over100], [100, 0, 150, 2, 1])
  assert.equal(a.path.extraMs.p50, 0)
  assert.equal(a.engine.sendUs.max, 40 + 129)
  // 통계 두 표본 사이: 은닉 3프레임, xrun 2
  assert.deepEqual([a.app.concealedFrames, a.app.xruns, a.app.links], [3, 2, 1])
  assert.ok(Math.abs(a.app.concealPct - (3 / (((a.measuredS - 0.02) * 1000) / ENGINE_CONFIG.frameMs)) * 100) < 0.001, String(a.app.concealPct))
  assert.equal(a.app.callbackLateness.over1ms, 2)
  assert.deepEqual([a.peers.stalls, a.peers.stallMaxMs, a.peers.xruns], [1, 250, 2])
  assert.deepEqual([a.statsRttMs.p50, a.statsRttMs.max], [2, 9])
  assert.equal(a.raf.gapMs.over100, 0)
  assert.ok(a.raf.fps > 55 && a.raf.fps < 62, String(a.raf.fps))
  assert.ok(a.chunks.js.count >= 495 && a.chunks.js.count <= 500)
  assert.ok(a.chunks.engine.count >= 495 && a.chunks.engine.count <= 500)
})

test('실행 요약: 페이지가 못 받은 묶음은 seq 건너뜀과 lost로 보인다', () => {
  const a = analyze(fakeRun(60, {}, [40, 41]))
  assert.deepEqual([a.js.bundles, a.js.seqBreaks, a.path.lost, a.js.gapMs.max], [28, 1, 2, 300])
  // 앱 쪽 기록이 없으면(피처 없는 앱) JS 쪽 값만 낸다
  const { page } = fakeRun(60)
  const b = analyze({ page, appLevels: null, appChunks: null, peers: null })
  assert.deepEqual([b.engine, b.path, b.peers, b.js.bundles], [null, null, null, 30])
  // 숨은 창: 프레임이 하나도 없다
  const c = analyze({ page: { ...page, raf: [] }, appLevels: null, appChunks: null, peers: null })
  assert.deepEqual([c.raf.frames, c.raf.fps, c.raf.gapMs.max], [0, 0, null])
})

test('표와 CSV', () => {
  const run = (round, condition, late) => ({ round, condition, engines: 2, window: 'vis', load: false, startedAt: '2026-12-31T00:00:00Z', cpuBeforePct: 3.21, systemCpuPct: 12.34, result: analyze(fakeRun(130, late)) })
  const runs = [run(0, 'e2-vis', {}), run(1, 'e2-vis', { 60: 450 }), { round: 0, condition: 'e2-min', error: '앱이 바로 끝났다' }]
  const md = renderMarkdown(runs, ['e2-vis', 'e2-min'])
  assert.match(md, /\| 실행 수 \| 2 \| 0 \|/)
  assert.match(md, /\| JS 묶음 간격 최대 ms \| 325 \[100~550\] \| — \|/)
  assert.match(md, /\| JS 200 ms 넘은 간격 \| 1 \(1실행\) \| — \|/)
  assert.match(md, /재지 못한 실행: r1-e2-min\(앱이 바로 끝났다\)/)
  const rows = runs.map((r) => flatten({ set: 's1', ...r }))
  const csv = toCsv(rows).trim().split('\n')
  assert.equal(csv.length, 4)
  assert.equal(csv[0].split(',').length, csv[1].split(',').length)
  assert.deepEqual([rows[1].jsGapMaxMs, rows[1].jsOver200, rows[1].jsOver500, rows[1].pathExtraMaxMs, rows[2].error], [550, 1, 1, 450, '앱이 바로 끝났다'])
  assert.equal(toCsv([]), '')
})

test('재는 구간의 첫 seq와 엔진 설정이 Rust 쪽과 같다', () => {
  const rs = readFileSync(new URL('../client/src-tauri/examples/level_probe_app.rs', import.meta.url), 'utf8')
  assert.match(rs, new RegExp(`FIRST_MEASURED_SEQ: u32 = ${FIRST_SEQ};`))
  const peers = readFileSync(new URL('../client/src-tauri/crates/band-engine/examples/app_mesh_peers.rs', import.meta.url), 'utf8')
  assert.match(peers, new RegExp(`buffer_size: ${ENGINE_CONFIG.bufferSize}, frame_ms: ${ENGINE_CONFIG.frameMs}\\.0, codec: CodecKind::Opus`))
  assert.match(peers, new RegExp(`jitter_max_ms: Some\\(${ENGINE_CONFIG.jitterMaxMs}\\.0\\), jitter_profile: Some\\(${ENGINE_CONFIG.jitterProfile}\\)`))
})
