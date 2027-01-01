// node --test scripts/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { CHROME, METRICS, SPINNER_CODE, conditionSpec, drawnPerLayer, drawnPerSecond, maskCpus, osCounterDelta, resumeMismatch, flatten, layout, median, parseArgs, powerPlanName, renderMarkdown, roundOrder, runSeconds, summarize } from './ui-audio-proof.mjs'

const mesh = (over = {}) => ({
  xruns: 1,
  callback: { latenessUs: { p50: 340, p99: 680, p999: 840, max: 1700 }, intervalDevUs: { p50: 60, p99: 580, p999: 680, max: 1230 }, lateOver1ms: 8, lateOverPeriod: 0 },
  conceal: { allPct: 0.002, winMaxPct: 0.1 },
  bufferMs: { p50: 6.1, p99: 7.6 },
  cpu: { workerPctMean: 14.5, processPctPerEngine: 18.4 },
  workerWake: { p99UsMean: 720, maxUs: 1650 },
  levels: { gapMsP99: 105.8, gapMsMax: 105.9, seqBreaks: 0 },
  ...over,
})
const device = { xruns: 0, perMinute: [{ callbackP99Us: 60, callbackMaxUs: 200, callbackRateMinPct: 100, workerWakeMaxUs: 900 }, { callbackP99Us: 76, callbackMaxUs: 150, callbackRateMinPct: 99.5, workerWakeMaxUs: 1600 }] }
const load = { browserCpuPct: 55, gpuProcCpuPct: 30, mainMsPerS: 100, drawnFps: 60, pages: [{ query: 'a', moving: true, visible: true, width: 960, height: 595, dpr: 1 }, { query: 'b', moving: false, visible: true, width: 1200, height: 695, dpr: 1 }] }

test('조건마다 띄울 화면이 정해져 있다', () => {
  assert.equal(conditionSpec('none').pages, null)
  assert.deepEqual(conditionSpec('ui').pages.map((p) => p.query), ['view=performer&theme=dark&levels=live', 'view=web&theme=dark&levels=live'])
  const heavy = conditionSpec('heavy', { heavyRooms: 4 })
  assert.equal(heavy.pages.length, 6)
  assert.equal(heavy.pages.filter((p) => p.query.includes('view=web')).length, 2)
  assert.equal(conditionSpec('ui4x').throttle, 4)
  // old와 move는 같은 주소를 쓴다(A+ 이전 미리보기에는 levels=live가 없다) — 다른 것은 빌드뿐
  assert.deepEqual(conditionSpec('old').pages, conditionSpec('move').pages)
  assert.deepEqual([conditionSpec('old').dist, conditionSpec('move').dist], ['old', 'new'])
  assert.equal(conditionSpec('edge').browser, 'msedge')
  assert.deepEqual([conditionSpec('tauri').browser, conditionSpec('tauri').pages.length], ['tauri', 1])
  assert.throws(() => conditionSpec('nope'), /모르는 조건/)
})

test('라운드마다 조건 순서를 한 칸씩 돌린다 — 조건마다 모든 자리를 한 번씩', () => {
  const names = ['none', 'ui', 'heavy']
  assert.deepEqual(roundOrder(names, 0), ['none', 'ui', 'heavy'])
  assert.deepEqual(roundOrder(names, 1), ['ui', 'heavy', 'none'])
  assert.deepEqual(roundOrder(names, 2), ['heavy', 'none', 'ui'])
  assert.deepEqual(roundOrder(names, 3), names)
  for (const n of names) assert.deepEqual([0, 1, 2].map((r) => roundOrder(names, r).indexOf(n)).sort(), [0, 1, 2])
})

test('인자: 기본값, 덮어쓰기, 틀린 값', () => {
  const d = parseArgs([])
  assert.deepEqual([d.rounds, d.seconds, d.conditions, d.engines, d.deviceDriver, d.window, d.dryRun, d.resume], [3, 120, ['none', 'ui', 'heavy'], 6, 'wasapi-shared', 'headed', false, false])
  assert.equal(parseArgs(['--resume']).resume, true)
  const o = parseArgs(['--rounds', '2', '--seconds', '30', '--conditions', 'none, old ,move', '--old-dist', 'x', '--device-driver', 'none', '--window', 'headless', '--screen', '-2560,-156,2560,1392', '--cooldown-s', '0', '--dry-run'])
  assert.deepEqual([o.rounds, o.seconds, o.conditions, o.deviceDriver, o.window, o.cooldownS, o.dryRun], [2, 30, ['none', 'old', 'move'], 'none', 'headless', 0, true])
  assert.deepEqual(o.screen, { left: -2560, top: -156, width: 2560, height: 1392 })
  for (const bad of [['--rounds', '0'], ['--seconds', 'x'], ['--conditions', 'none,none'], ['--conditions', 'what'], ['--conditions', 'old'], ['--conditions', 'tauri'], ['--device-driver', 'alsa'], ['--window', 'tiny'], ['--screen', '0,0,0,10'], ['--preset', 'fast'], ['--rounds'], ['--what', '1']]) {
    assert.throws(() => parseArgs(bad), Error, bad.join(' '))
  }
  // 실행 하나: 풀메시 120 + 예열 8 + 장치 120 + 예열 5 + 준비 10 + 쉼 5
  assert.equal(runSeconds(d), 268)
  assert.equal(runSeconds({ ...d, deviceDriver: 'none' }), 143)
})

test('창 늘어놓기: 들어가면 제 크기로 나란히, 넘치면 같은 칸의 격자 — 겹치지 않고 영역 안', () => {
  const screen = { left: -2560, top: -156, width: 2560, height: 1392 }
  const two = layout([{ width: 960, height: 600 }, { width: 1200, height: 700 }], screen)
  assert.deepEqual(two[0], { left: -2560, top: -156, width: 960 + CHROME.width, height: 600 + CHROME.height })
  assert.deepEqual(two[1], { left: -2560 + 976, top: -156, width: 1216, height: 790 })
  const overlap = (a, b) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height
  const inside = (r, s) => r.left >= s.left && r.top >= s.top && r.left + r.width <= s.left + s.width && r.top + r.height <= s.top + s.height
  for (const [views, area] of [
    [conditionSpec('heavy').pages.map((p) => p.viewport), screen],
    [conditionSpec('ui').pages.map((p) => p.viewport), { left: 0, top: 0, width: 1536, height: 816 }], // 작은 화면: 두 장이 나란히 들어가지 않는다
    [conditionSpec('heavy', { heavyRooms: 3 }).pages.map((p) => p.viewport), { left: 0, top: 0, width: 1920, height: 1040 }],
  ]) {
    const rects = layout(views, area)
    assert.equal(rects.length, views.length)
    rects.forEach((r, i) => {
      assert.ok(inside(r, area), `${JSON.stringify(r)} 영역 밖`)
      rects.slice(i + 1).forEach((q) => assert.ok(!overlap(r, q), `${JSON.stringify(r)} × ${JSON.stringify(q)} 겹침`))
    })
  }
  // 줄 바꿈: 두 번째가 옆에 안 들어가지만 아래에는 들어간다
  const wrapped = layout([{ width: 960, height: 400 }, { width: 960, height: 400 }], { left: 0, top: 0, width: 1500, height: 1000 })
  assert.deepEqual([wrapped[1].left, wrapped[1].top], [0, 490])
})

test('그린 프레임: 창·프로세스마다 따로 찍힌 DrawFrame 가운데 가장 많은 하나', () => {
  const ev = (pid, layerTreeId, name = 'DrawFrame') => ({ name, pid, args: { layerTreeId } })
  const events = [...Array.from({ length: 180 }, () => ev(1, 2)), ...Array.from({ length: 90 }, () => ev(2, 2)), ...Array.from({ length: 500 }, () => ev(1, 2, 'BeginFrame'))]
  assert.equal(drawnPerSecond(events, 3), 60)
  assert.equal(drawnPerSecond([], 3), 0)
  assert.deepEqual(drawnPerLayer(events, 3), [60, 30], '창마다 따로 — 덜 그려진 창이 보인다')
})

test('전원 구성표는 GUID로 읽는다(이름은 OS 언어를 탄다)', () => {
  assert.equal(powerPlanName('전원 구성표 GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (균형 조정)'), '균형 조정 (381b4222-f694-41f0-9685-ff5bb260df2e)')
  assert.match(powerPlanName('Power Scheme GUID: 8C5E7FDA-E8BF-4A96-9A85-A6E23A8C635C  (High performance)'), /^고성능/)
  assert.match(powerPlanName('GUID: 11111111-2222-3333-4444-555555555555 (x)'), /^사용자 지정/)
  assert.equal(powerPlanName('nothing'), '?')
})

test('가운데 값', () => {
  assert.equal(median([3, 1, 2]), 2)
  assert.equal(median([4, 1, 2, 3]), 2.5)
  assert.equal(median([]), null)
})

test('실행 기록 → 표 칸: 실제 장치는 분마다의 최악, 화면 없음은 부하 0', () => {
  const f = flatten({ condition: 'ui', mesh: mesh(), device, load, systemCpuPct: 40 })
  assert.deepEqual([f.meshXruns, f.lateP99Us, f.lateMaxUs, f.concealPct, f.bufferP50Ms, f.levelGapMaxMs], [1, 680, 1700, 0.002, 6.1, 105.9])
  assert.deepEqual([f.devXruns, f.devCallbackP99Us, f.devCallbackMaxUs, f.devCallbackRateMinPct, f.devWakeMaxUs], [0, 76, 200, 99.5, 1600])
  assert.deepEqual([f.browserCpuPct, f.mainMsPerS, f.drawnFps, f.systemCpuPct], [55, 100, 60, 40])
  const none = flatten({ condition: 'none', mesh: mesh() })
  assert.deepEqual([none.browserCpuPct, none.drawnFps, none.devXruns, none.devCallbackRateMinPct], [0, 0, null, null])
  // 프로브가 죽어 파일이 없으면 값은 비고(0으로 치지 않는다) 표는 —
  const dead = flatten({ condition: 'ui' })
  assert.deepEqual([dead.meshXruns, dead.concealPct, dead.browserCpuPct], [null, null, null])
  assert.deepEqual(Object.keys(f), METRICS.map(([key]) => key), '표의 칸과 flatten의 칸이 같다')
})

test('조건별 요약과 표: 가운데 값 [최소~최대], 빈 칸은 —', () => {
  const runs = [
    { round: 0, condition: 'none', mesh: mesh({ xruns: 0 }), systemCpuPct: 20 },
    { round: 0, condition: 'ui', mesh: mesh({ xruns: 2 }), load, systemCpuPct: 30 },
    { round: 1, condition: 'ui', mesh: mesh({ xruns: 5 }), load, systemCpuPct: 32 },
    { round: 1, condition: 'none', mesh: mesh({ xruns: 1 }), systemCpuPct: 22 },
    { round: 2, condition: 'none', systemCpuPct: 21 }, // 프로브 실패
  ]
  const conditions = ['none', 'ui']
  const summary = summarize(runs, conditions)
  assert.deepEqual(summary.none.meshXruns, { n: 2, median: 0.5, min: 0, max: 1 })
  assert.deepEqual(summary.ui.meshXruns, { n: 2, median: 3.5, min: 2, max: 5 })
  assert.equal(summary.none.devXruns.n, 0)
  assert.equal(summary.none.systemCpuPct.n, 3)
  const md = renderMarkdown({ opts: { ...parseArgs([]), conditions, deviceDriver: 'none' }, runs, summary, env: { startedAt: 't', cpu: 'c', logicalCpus: 14, os: 'o', powerPlan: 'p', browsers: { chromium: { version: '1', mode: '실제 창(headed)', gpuCompositing: 'enabled', rasterization: 'enabled', glRenderer: 'ANGLE' } } } })
  assert.match(md, /\| xrun \| 1 \[0~1\] \| 4 \[2~5\] \|/)
  assert.match(md, /실제 창\(headed\) · GPU 합성 enabled/)
  assert.ok(!md.split('## 실행별')[0].includes('[실제 장치] xrun |'), '아무 조건에도 값이 없는 줄은 요약 표에서 뺀다')
  assert.match(md, /\| 2 \| 1 \| ui \|.*\| 1\/2 \| 960×595@1 1200×695@1 \|/, '실행별 줄: 움직이고 보이는 장 수와 그려진 크기')
  assert.match(md, /\| 5 \| 3 \| none \| — \|/)
})

test('코어 제한 마스크와 --resume 조건 맞춤', () => {
  assert.deepEqual(maskCpus(0xf), [0, 1, 2, 3])
  assert.deepEqual(maskCpus(0b101), [0, 2])
  assert.equal(parseArgs(['--affinity-mask', '0x3']).affinityMask, 3)
  assert.throws(() => parseArgs(['--affinity-mask', '0']), /affinity-mask/)
  assert.throws(() => parseArgs(['--affinity-mask', 'x']), /affinity-mask/)
  const now = parseArgs(['--seconds', '120'])
  assert.deepEqual(resumeMismatch({ ...now }, now), [])
  assert.deepEqual(resumeMismatch({ ...now, seconds: 60, deviceDriver: 'none' }, now), ['seconds', 'deviceDriver'], '길이·드라이버가 다른 실행은 한 표에 섞지 않는다')
  assert.deepEqual(resumeMismatch({ ...now, affinityMask: 15 }, now), ['affinityMask'])
  // 옛 결과에 없던 항목(코어 제한 이전 버전)은 "없음"으로 본다
  const { affinityMask: _, ...old } = now
  assert.deepEqual(resumeMismatch(old, now), [])
})

test('제품 모양 조건: 창 하나, 한 가지씩만 다르다', () => {
  const room = conditionSpec('room')
  assert.equal(room.pages.length, 1)
  assert.deepEqual(room.pages[0].viewport, { width: 1280, height: 800 })
  for (const [name, key] of [['roomrm', 'reducedMotion'], ['roommin', 'minimized'], ['roomlow', 'lowPriority']]) {
    const s = conditionSpec(name)
    assert.equal(s[key], true)
    assert.deepEqual(s.pages, room.pages, `${name}: 같은 화면·같은 크기`)
  }
  // 자동 낮춤(계단)을 억지로 켠 화면: 주소에 스위치가 붙는 것 말고는 같다(움직임 줄이기는 켜지 않는다)
  const step = conditionSpec('roomstep')
  assert.equal(step.pages[0].query, `${room.pages[0].query}&motion=step`)
  assert.deepEqual(step.pages[0].viewport, room.pages[0].viewport)
  assert.equal(step.reducedMotion, undefined)
  assert.equal(conditionSpec('roomold').dist, 'old')
  assert.deepEqual(conditionSpec('roomold').pages, room.pages, 'A+ 이전: 같은 화면·같은 레벨 공급·같은 크기')
  assert.equal(conditionSpec('taurilow').browser, 'tauri')
  assert.equal(parseArgs(['--witness']).witness, true)
})

test('OS 카운터: 두 원값 사이의 코어별 평균', () => {
  const at = (ts, dpc, idle, parked) => ({ dpc, irq: 0, priv: dpc * 2, idle, parked, ts })
  const a = { 0: at(0, 0, 0, 0), 1: at(0, 0, 0, 1), 5: at(0, 0, 0, 0) }
  const b = { 0: at(1000, 50, 600, 0), 1: at(1000, 0, 1000, 1), 5: at(1000, 10, 0, 0) }
  const d = osCounterDelta(a, b, [0, 1])
  assert.deepEqual(Object.keys(d), ['0', '1'], '묶은 코어만')
  assert.deepEqual(d[0], { dpcPct: 5, irqPct: 0, kernelPct: 10, busyPct: 40, parked: [0, 0] })
  assert.equal(d[1].busyPct, 0)
  assert.deepEqual(d[1].parked, [1, 1])
  assert.equal(osCounterDelta(null, b), null)
})

test('+awake: 같은 조건에 코어 깨워 두기만 더한다', () => {
  const { name: _n, ...heavy } = conditionSpec('heavy', { heavyRooms: 3 })
  const { name, keepAwake, ...rest } = conditionSpec('heavy+awake', { heavyRooms: 3 })
  assert.equal(name, 'heavy+awake')
  assert.equal(keepAwake, true)
  assert.deepEqual(rest, heavy)
  assert.equal(conditionSpec('none+awake').pages, null)
  assert.equal(conditionSpec('none').keepAwake, undefined)
  assert.throws(() => conditionSpec('nope+awake'), /모르는 조건/)
})

test('+load: 같은 조건에 보통 우선순위 부하만 더한다', () => {
  const { name: _n, ...room } = conditionSpec('room')
  const { name, bgLoad, ...rest } = conditionSpec('room+load')
  assert.equal(name, 'room+load')
  assert.equal(bgLoad, true)
  assert.deepEqual(rest, room)
  assert.equal(conditionSpec('none+load').keepAwake, undefined)
})

test('+tapold: 같은 조건에 프로브의 믹스 탭 스레드만 예전 우선순위로 — 다른 꼬리와 같이 붙는다', () => {
  const { name: _n, ...load } = conditionSpec('room+load')
  const { name, tapOld, ...rest } = conditionSpec('room+load+tapold')
  assert.equal(name, 'room+load+tapold')
  assert.equal(tapOld, true)
  assert.deepEqual(rest, load)
  assert.equal(conditionSpec('room+load').tapOld, undefined)
})

test('+tap9: 같은 조건에 프로브의 믹스 탭 스레드만 한 단계(9) 올림으로', () => {
  const { name: _n, ...load } = conditionSpec('heavy+load')
  const { name, tap9, ...rest } = conditionSpec('heavy+load+tap9')
  assert.equal(name, 'heavy+load+tap9')
  assert.equal(tap9, true)
  assert.deepEqual(rest, load)
  assert.equal(conditionSpec('heavy+load+tapold').tap9, undefined)
})

test('헛도는 프로세스는 정한 시간이 지나면 스스로 끝난다', () => {
  const t = Date.now()
  const r = spawnSync(process.execPath, ['-e', SPINNER_CODE, '0.3'], { timeout: 20000 })
  assert.equal(r.status, 0)
  assert.ok(Date.now() - t < 15000)
})

test('CSV: 머리줄과 줄의 칸 수가 같고, 증인 우선순위·은닉 건수·간격 시각이 들어간다', async () => {
  const { HEADER, row } = await import('./ui-audio-proof-csv.mjs')
  const results = { opts: { engines: 2, witness: true }, env: { affinityCpus: [0, 1], logicalCpus: 14 } }
  const witness = Object.fromEntries(['mmcss', 'timeCritical', 'normal', 'mmcssSpin'].map((k, i) => [k, { latenessUs: { p50: 20, p99: 60, max: 900 }, lateOver1ms: 0, priority: { [[17, 15, 0, 17][i]]: 100 } }]))
  const m = mesh({ witness, conceal: { allPct: 0.0042, winMaxPct: 0.1, concealedFrames: 2 }, levels: { gapMsP99: 105.8, gapMsMax: 327.5, seqBreaks: 0, gapMaxAtS: 55.17, gapsOver200ms: 4, gapsOver500ms: 0 }, threadPriority: { callbackThreadPrioritySamples: [{ 17: 5 }, null] } })
  const cells = row('l2', results, { round: 1, condition: 'heavy+load', startedAt: 't', mesh: m, load, bgLoad: 2, systemCpuPct: 18 })
  assert.equal(cells.length, HEADER.length)
  const get = (k) => cells[HEADER.indexOf(k)]
  assert.deepEqual([get('set'), get('round'), get('cpusAllowed'), get('bgLoadProcs'), get('concealedFrames')], ['l2', 2, 2, 2, 2])
  assert.deepEqual([get('levelGapMaxAtS'), get('levelGapsOver200ms'), get('levelGapsOver500ms')], ['55.2', 4, 0])
  assert.deepEqual([get('callbackPrioritySamples'), get('w_mmcss_priority'), get('w_timeCritical_priority'), get('w_normal_priority')], ['17', '17', '15', '0'])
  // 예전 프로브 JSON(간격 시각·증인 없음)은 빈 칸
  const old = row('p2', { opts: { engines: 2 }, env: { logicalCpus: 14 } }, { round: 0, condition: 'none', mesh: mesh() })
  assert.equal(old.length, HEADER.length)
  assert.deepEqual([old[HEADER.indexOf('cpusAllowed')], old[HEADER.indexOf('levelGapMaxAtS')], old[HEADER.indexOf('w_mmcss_priority')]], [14, '', ''])
  assert.deepEqual(['tapPriority', 'mixChunks', 'xrunTicks', 'stallIncidents', 'stallKinds', 'stallDeviceWakeMaxUs'].map((k) => old[HEADER.indexOf(k)]), ['', '', '', '', '', ''])
  // 멈춤 사건(#390): 감시 스레드만 밀린 것은 세지 않는다
  const stall = { maxUs: { deviceWake: 566000, callbackExec: 6500 }, incidents: [{ cause: 'sleepersLate', side: 'idleSystem', maxLenMs: 583.4 }, { cause: 'watchOnly', side: 'watchOnly', maxLenMs: 900 }] }
  const st = row('s1', results, { round: 0, condition: 'none', mesh: mesh({ stall }) })
  assert.equal(st.length, HEADER.length)
  assert.deepEqual(['stallIncidents', 'stallMaxMs', 'stallKinds', 'stallDeviceWakeMaxUs', 'stallCallbackExecMaxUs'].map((k) => st[HEADER.indexOf(k)]), [1, '583', 'sleepersLate/idleSystem', 566000, 6500])
  assert.equal(HEADER.indexOf('bufferMaxMs'), HEADER.indexOf('levelSeqBreaks') + 7, '멈춤 칸은 앞 칸의 자리를 밀지 않는다')
  // 믹스 탭 높이와 사건 시각(#389)
  const ev = { sampleRate: 48000, xrunTicks: [[26.161, 0, 1], [77.467, 1, 2]], lateAfterTapChunkMs: [0, 3, 1] }
  const tap = row('m1', results, { round: 0, condition: 'heavy+load+tap9', mesh: mesh({ events: ev, levels: { gapMsP99: 106, gapMsMax: 117, seqBreaks: 0, tapPriority: 'above', tapThreadOsPriority: 1, bundles: 1200, mixChunks: 5999, expectedMixChunks: 6000 } }) })
  assert.equal(tap.length, HEADER.length)
  assert.deepEqual(['sampleRate', 'tapPriority', 'tapThreadOsPriority', 'levelBundles', 'mixChunks', 'expectedMixChunks', 'xrunTicks', 'lateAfterTapChunkMs'].map((k) => tap[HEADER.indexOf(k)]),
    [48000, 'above', 1, 1200, 5999, 6000, '26.161:0:1 77.467:1:2', '0 3 1'])
})
