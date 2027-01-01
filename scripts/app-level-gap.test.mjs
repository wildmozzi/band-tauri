// node --test scripts/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ENGINE_CONFIG, FIRST_SEQ, analyze, conditionSpec, flatten, freezeSpec, gapStats, parseArgs, quantile, renderMarkdown, tauriConfig, toCsv } from './app-level-gap.mjs'

test('조건 이름: 엔진 수 · 창 상태 · 부하 · 팔(원격 디버깅 · 다시 그리기 · 구독)', () => {
  const base = { cdp: true, repaint: true, subscribe: true }
  assert.deepEqual(conditionSpec('e2-vis'), { name: 'e2-vis', engines: 2, window: 'vis', load: false, ...base })
  assert.deepEqual(conditionSpec('e6-min+load'), { name: 'e6-min+load', engines: 6, window: 'min', load: true, ...base })
  assert.equal(conditionSpec('e3-occ').window, 'occ')
  assert.deepEqual(conditionSpec('e6-vis~nocdp~norepaint'), { name: 'e6-vis~nocdp~norepaint', engines: 6, window: 'vis', load: false, cdp: false, repaint: false, subscribe: true })
  assert.deepEqual(conditionSpec('e6-vis+load~nosub'), { name: 'e6-vis+load~nosub', engines: 6, window: 'vis', load: true, cdp: true, repaint: true, subscribe: false })
  for (const bad of ['e1-vis', 'e7-vis', 'e2', 'e2-hidden', 'e2-vis+awake', 'room', 'e2-vis~cdp', 'e2-vis~nocdp~nocdp', 'e2-vis~']) assert.throws(() => conditionSpec(bad), /모르는 조건/)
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

test('실행 요약: 구독하지 않은 대조 실행은 기록기의 구간으로 자르고, 감시 기록을 싣는다', () => {
  const page = { levels: [], chunkAt: [], raf: [0, 990, 1010, 1500, 2600, 3100], tick: [1000, 1020, 1400, 2000, 2020], stats: [], rtt: [4, 6], measure0: 1000, measure1: 3000, visibility0: 'visible', visibility1: 'visible' }
  const appMain = { posted: 100, ran: 100, slow: [[5, 60_000]], watchLate: [], listLock: { probes: 90, maxUs: 12_340, slow: [[7, 12_340]] }, stuck: [{ send: 'chunk', detectedAfterUs: 301_000, listLockWaitUs: null, mainLagUs: 320_000, dump: null }] }
  const a = analyze({ page, appLevels: null, appChunks: null, appMain, peers: null })
  assert.equal(a.measuredS, 2)
  assert.deepEqual([a.js.bundles, a.engine, a.path, a.unsubscribe], [0, null, null, null])
  // 구간 안의 프레임 1010 · 1500 · 2600, 타이머 간격 최대 600
  assert.deepEqual([a.raf.frames, a.raf.gapMs.max, a.timer.gapMs.max, a.timer.gapMs.over500], [3, 1100, 600, 1])
  assert.deepEqual(a.appMain.listLock, { probes: 90, maxMs: 12.34, slow: 1 })
  assert.deepEqual([a.appMain.slow, a.appMain.slowMaxMs, a.appMain.stuck.length], [1, 60, 1])
  const f = flatten({ round: 0, condition: 'e6-vis~nosub', cdp: true, repaint: true, subscribe: false, result: a })
  assert.deepEqual([f.subscribe, f.listLockMaxMs, f.listLockSlow, f.stuckSends, f.unsubscribeTimedOut], [0, 12.34, 1, 1, undefined])
})

test('실행 요약: 구독 해제가 안 돌아온 실행, 청크 send는 측정 구간만', () => {
  const levels = Array.from({ length: 5 }, (_, i) => [FIRST_SEQ + i, 1000 + i * 100, 2])
  const page = { levels, chunkAt: [], raf: [], tick: [], stats: [], rtt: [], unsubscribeTimedOut: true, statsAfterUnsubscribeMs: 4.26 }
  const appLevels = { rows: levels.map(([seq, at]) => [seq, at * 1000, 20]) }
  // 구간(1000~1400 ms) 밖의 청크 send 900 ms는 세지 않는다
  const appChunks = { rows: [[0, 500_000, 900_000], [1, 1_100_000, 300], [2, 1_200_000, 700]] }
  const a = analyze({ page, appLevels, appChunks, peers: null })
  assert.deepEqual(a.unsubscribe, { ms: null, timedOut: true, statsAfterMs: 4.3 })
  assert.deepEqual([a.chunks.engine.count, a.chunks.engine.sendUs.max], [2, 700])
  assert.equal(flatten({ round: 0, condition: 'e6-vis+load', result: a }).unsubscribeTimedOut, 1)
})

test('실행 요약: 제품이 스스로 그린 일(초당)과 프로세스 CPU — 기록기가 없던 옛 기록에는 빈칸', () => {
  const page = { levels: [], chunkAt: [], raf: [], tick: [], stats: [], rtt: [], measure0: 1000, measure1: 3000, draw: { styleWrites: 45, animates: 8, minimizedAttr: [true, true] } }
  const a = analyze({ page, appLevels: null, appChunks: null, peers: null })
  assert.deepEqual(a.draw, { styleWritesPerS: 22.5, animatesPerS: 4, minimizedAttr: [true, true] })
  const f = flatten({ round: 0, condition: 'e2-min~nosub', result: a, webviewCpu: { app: 1.234, browser: 0.4, renderer: 2.556, gpu: 0, other: 0 } })
  assert.deepEqual([f.drawStyleWritesPerS, f.drawAnimatesPerS, f.minimizedAttr, f.rendererCpuPct, f.gpuCpuPct, f.appCpuPct], [22.5, 4, '1>1', 2.56, 0, 1.23])
  const old = analyze({ page: { ...page, draw: undefined }, appLevels: null, appChunks: null, peers: null })
  assert.equal(old.draw, null)
  const g = flatten({ round: 0, condition: 'e2-min~nosub', result: old })
  assert.deepEqual([g.drawStyleWritesPerS, g.minimizedAttr, g.rendererCpuPct], [undefined, undefined, null])
})

test('측정용 앱의 TAURI_CONFIG: 미리보기 화면 + connect-src에 127.0.0.1만 더한다', () => {
  const c = JSON.parse(tauriConfig())
  assert.equal(c.build.frontendDist, '../e2e/.dist')
  const conf = JSON.parse(readFileSync(new URL('../client/src-tauri/tauri.conf.json', import.meta.url), 'utf8'))
  assert.equal(c.app.security.csp['connect-src'], `${conf.app.security.csp['connect-src']} http://127.0.0.1:*`)
  assert.deepEqual(Object.keys(c.app.security.csp), ['connect-src'])
})

test('멈춤 실험 인자', () => {
  assert.deepEqual(freezeSpec('browser:1000'), { target: 'browser', ms: 1000 })
  assert.deepEqual(parseArgs(['--freeze', 'gpu:300']).freeze, { target: 'gpu', ms: 300 })
  for (const bad of ['tap:1000', 'browser', 'browser:10', 'renderer:99999']) assert.throws(() => freezeSpec(bad), /--freeze/)
})
