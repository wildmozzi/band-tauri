#!/usr/bin/env node
// 앱 경로의 레벨 묶음 간격(MEASURE.md 11절): 엔진 탭 스레드 → Tauri `Channel<MixLevels>` → 웹뷰 JS 콜백까지를 **실제 앱**
// (`band.exe`, Tauri + WebView2)에서 잰다. `ui_load_probe`(10절)는 엔진이 묶음을 넘겨주는 시각까지만 본다 — 여기는 그 뒤다.
//
// 실행 하나:
//   1. `level-probe` 피처로 빌드한 측정용 앱을 `BAND_LEVEL_PROBE=1`로 띄운다(가짜 장치 + 루프백 UDP — `client/src-tauri/examples/level_probe_app.rs`).
//      화면은 e2e 빌드를 묻은 앱의 합주실 미리보기(`/dev/room?view=performer&levels=live` — 막대가 앱의 빠르기로 움직인다).
//   2. 앱이 페이지 읽기가 끝날 때 이 스크립트가 써 둔 기록기(`<실행>-page.js`)를 그 페이지에서 실행한다(원격 디버깅 없이). 기록기는
//      **실제 커맨드**(`engine_start` · `engine_add_peer`)로 다른 프로세스의 상대 엔진들(`app_mesh_peers` 예제, 가짜 장치)과 풀메시를
//      이루고, `engine_subscribe_mix`를 제품과 같은 모양(믹스 청크 채널 + 레벨 채널)으로 구독한 뒤, 묶음·청크가 JS 콜백에 닿은 시각
//      (`performance.now()`), 프레임 시각(`requestAnimationFrame`), 20 ms 타이머, 500 ms마다의 `engine_stats`(제품의 주기)와 그 왕복
//      시간을 적는다. 이 스크립트와는 `http://127.0.0.1:<포트>`로 말한다(시작·연결·결과 — 재는 동안에는 주고받지 않는다).
//   3. 앱은 같은 묶음을 보낸 시각(단조 시계)과 `Channel::send`가 걸린 시간, 가짜 장치 콜백 늦음, 메인 스레드·웹뷰 목록 락 감시를 파일로 남긴다.
//      보내기가 300 ms 넘게 돌아오지 않으면 그 순간의 미니덤프(`<실행>-stuck-N.dmp`)를 쓴다.
//   측정 구간 = 레벨 묶음 seq 30(구독 뒤 약 3초)부터 구독 해제까지.
//
// 조건 이름: `e<엔진 수>-<창>[+load|+half][~nocdp][~norepaint][~nosub][~keep<ms>]`
//   엔진 수 2(나 + 상대 1명)~6, 창 `vis`(맨 위에 보임) · `min`(최소화) · `occ`(다른 창이 다 덮음),
//   `+load` = 모든 논리 프로세서에 보통 우선순위로 헛도는 프로세스 하나씩(10절의 `+load`와 같은 부하 — 다만 앱을 코어에 묶지 않는다).
//   기본은 원격 디버깅(CDP)을 붙여 두고(재는 동안 아무것도 보내지 않는다) 기록기가 프레임마다 2픽셀 점을 다시 그린다.
//   `~nocdp` = 원격 디버깅 포트를 열지 않는다 · `~norepaint` = 다시 그리기도 프레임 기록도 없다 · `~nosub` = 믹스를 구독하지 않는다(대조).
//   `~keep<ms>` = 기록기가 그 간격마다 2픽셀 점을 한 번 다시 그린다(프레임 하나 — "아주 가끔 그리면 어떤가").
//
// 사용(먼저 `cd client && npm run e2e:build`, 그리고 `cd client/src-tauri`에서 아래 둘 — TAURI_CONFIG는 미리보기 화면을 묻고,
// 페이지가 이 스크립트에 말할 수 있게 CSP의 connect-src에 `http://127.0.0.1:*`를 더한다. MEASURE.md 11절에 PowerShell 꼴도 있다):
//   cargo build --release -p band-engine --example app_mesh_peers
//   TAURI_CONFIG="$(node ../../scripts/app-level-gap.mjs --tauri-config)" cargo build --release -p band --features level-probe --example level_probe_app
//   node scripts/app-level-gap.mjs --rounds 5 --seconds 120 --conditions e2-vis,e2-vis+load,e2-min,e2-min+load,e6-vis,e6-vis+load
//   옵션: --app-exe <level_probe_app.exe> --peers-exe <app_mesh_peers.exe>(기본: cargo target의 release) --out <폴더> --cooldown-s 5 --dry-run
//         --poke <종류>:<ms>(재는 구간 한가운데의 실험 — 락 쥐기 · 세우기 · emit · 창 조작 · 화면 깨우기, `POKES`) --stuck-ms <ms>
//         --power-request <system|display> --bg "<셸 명령>"(배경 작업을 되풀이)
//
// 결과: <out>/runs.jsonl(실행마다 한 줄 요약) · <out>/raw/<실행>.json(묶음마다의 시각) · results.md. CSV는 `--csv <파일> <결과 폴더…>`.
// 한계는 MEASURE.md 11절: 관람자 쪽(데이터 채널 → 관람자 화면)은 재지 않는다. 가짜 장치다.
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import os from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cpuTimes, roundOrder, startSpinners } from './ui-audio-proof.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
/** 이 seq부터 잰다(`level_probe_app.rs`의 `FIRST_MEASURED_SEQ`와 같아야 한다) */
export const FIRST_SEQ = 30
/** 균형 프리셋 — `app_mesh_peers`의 `config()`와 같은 값 */
export const ENGINE_CONFIG = { inputDriver: 'wasapiShared', outputDriver: 'wasapiShared', inputDevice: null, outputDevice: null, bufferSize: 128, frameMs: 5, codec: 'opus', channels: 1, inputChannels: [0], jitterMinMs: 0, jitterMaxMs: 80, jitterProfile: 0.5 }
const PAGE_QUERY = 'view=performer&theme=dark&levels=live'
/** 구독 뒤 재기 시작까지(레벨 묶음 `FIRST_SEQ`개 = 3초) */
const WARMUP_MS = (FIRST_SEQ / 10) * 1000
const FLAGS = ['nocdp', 'norepaint', 'nosub']
const KEEP_FLAG = /^keep([1-9]\d{1,5})$/
/** 이보다 오래 걸린 보내기는 때를 따로 적는다 */
const SLOW_SEND_US = 100_000

// ── 순수 함수(시험: app-level-gap.test.mjs) ──────────────────────────────────────────────────────────────

/** `e2-vis+load~nocdp` → { name, engines, window, load, cdp, repaint, subscribe } */
export function conditionSpec(name) {
  const m = /^e([2-6])-(vis|min|occ)(\+load|\+half)?((?:~[a-z0-9]+)*)$/.exec(name)
  const flags = m ? m[4].split('~').filter(Boolean) : []
  const keep = flags.filter((f) => KEEP_FLAG.test(f))
  if (!m || flags.some((f) => !FLAGS.includes(f) && !KEEP_FLAG.test(f)) || new Set(flags).size !== flags.length || keep.length > 1) throw new Error(`모르는 조건: ${name} (꼴: e<2~6>-<vis|min|occ>[+load|+half][~nocdp][~norepaint][~nosub][~keep<ms>] — 예: e2-vis, e6-min+load, e6-vis~nocdp)`)
  return { name, engines: Number(m[1]), window: m[2], load: m[3] === '+load', half: m[3] === '+half', cdp: !flags.includes('nocdp'), repaint: !flags.includes('norepaint'), subscribe: !flags.includes('nosub'), keepMs: keep.length ? Number(KEEP_FLAG.exec(keep[0])[1]) : 0 }
}

/** 재는 구간 한가운데에서 하는 실험의 종류(`--poke <종류>:<ms>`, 옛 이름 `--freeze`) — 뜻은 MEASURE.md 11절 */
export const POKES = {
  // 세우기(락 없이): WebView2 프로세스 하나를 NtSuspendProcess로, 앱 메인 스레드는 재워서
  browser: 'suspend', gpu: 'suspend', renderer: 'suspend', main: 'hold',
  // 락을 쥔 채 세우기: 웹뷰 목록 락(다른 스레드 · 메인 스레드), 프로세스 힙의 락
  list: 'hold', 'list-main': 'hold', heap: 'hold',
  // 이벤트 emit(페이지의 리스너가 ms 동안 헛돈다): 다른 스레드 · 메인 스레드 · 브라우저 프로세스를 세운 동안 메인 스레드에서
  emit: 'hold', 'emit-main': 'hold', 'emit-main+browser': 'suspend',
  // 화면(모니터) 전원: 꺼져 있는 화면을 깨운다(1픽셀 마우스 움직임). 끄는 것은 Windows의 유휴 시한에 맡긴다(잠긴 세션은 약 40초 뒤) —
  // **스크립트는 화면을 끄지 않는다**: SC_MONITORPOWER로 끄면 이 PC(최신 대기)는 깊은 대기로 들어가 모든 프로세스가 멎었다(12-31 20:29, 13시간).
  // ms는 쓰지 않는다(깨운 뒤 얼마나 지켜볼지는 실행 길이로 정한다)
  'display-on': 'display',
  // 창 조작(옮기기 · 크기 · 최소화/복원)을 ms 동안, 원격 디버깅 호출(스크린샷 · 창 크기 · 평가)을 ms 동안
  winops: 'winops', cdp: 'cdp',
}

/** `browser:1000` → { target, ms, how } */
export function freezeSpec(text) {
  const m = /^([a-z+-]+):(\d+)$/.exec(text)
  if (!m || !Object.hasOwn(POKES, m[1]) || Number(m[2]) < 50 || Number(m[2]) > 60_000) throw new Error(`--poke: <${Object.keys(POKES).join('|')}>:<50~60000 ms> (받은 값: ${text})`)
  return { target: m[1], ms: Number(m[2]), how: POKES[m[1]] }
}

export function parseArgs(argv) {
  const o = { rounds: 5, seconds: 120, conditions: ['e2-vis', 'e2-vis+load', 'e2-min', 'e2-min+load'], appExe: null, peersExe: null, out: null, cooldownS: 5, dryRun: false, csv: null, csvDirs: [], tauriConfig: false, stuckMs: null, freeze: null, powerRequest: null, bg: null }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    const val = () => {
      if (i + 1 >= argv.length) throw new Error(`${k}: 값이 없다`)
      return argv[++i]
    }
    const num = (min) => {
      const v = Number(val())
      if (!Number.isFinite(v) || v < min) throw new Error(`${k}: ${min} 이상의 수`)
      return v
    }
    if (k === '--rounds') o.rounds = Math.floor(num(1))
    else if (k === '--seconds') o.seconds = num(5)
    else if (k === '--cooldown-s') o.cooldownS = num(0)
    else if (k === '--conditions') o.conditions = val().split(',').filter(Boolean)
    else if (k === '--app-exe') o.appExe = resolve(val())
    else if (k === '--peers-exe') o.peersExe = resolve(val())
    else if (k === '--out') o.out = resolve(val())
    else if (k === '--dry-run') o.dryRun = true
    else if (k === '--tauri-config') o.tauriConfig = true
    else if (k === '--stuck-ms') o.stuckMs = num(0)
    else if (k === '--freeze' || k === '--poke') o.freeze = freezeSpec(val())
    else if (k === '--power-request') {
      o.powerRequest = val()
      if (!['system', 'display'].includes(o.powerRequest)) throw new Error('--power-request: system | display')
    } else if (k === '--bg') o.bg = val()
    else if (k === '--csv') o.csv = resolve(val())
    else if (o.csv && !k.startsWith('--')) o.csvDirs.push(resolve(k))
    else throw new Error(`모르는 인자: ${k}`)
  }
  const specs = o.conditions.map(conditionSpec)
  if (o.freeze?.target === 'cdp' && specs.some((s) => !s.cdp)) throw new Error('--poke cdp: 원격 디버깅을 붙이는 조건이어야 한다(~nocdp 없이)')
  if (o.csv && !o.csvDirs.length) throw new Error('--csv <파일> 뒤에 결과 폴더를 하나 이상 준다')
  return o
}

/** 최근접 순위 분위수(정렬된 배열). 비었으면 null */
export function quantile(sorted, p) {
  if (!sorted.length) return null
  return sorted[Math.min(sorted.length, Math.max(1, Math.ceil(p * sorted.length))) - 1]
}

const round = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d)

/** 시각 목록(ms, 오름차순) → 이웃 간격의 요약. `over`는 그 값(ms)을 넘은 간격 수 */
export function gapStats(times, over = [200, 500]) {
  const gaps = []
  let maxAt = null
  for (let i = 1; i < times.length; i++) {
    const g = times[i] - times[i - 1]
    if (maxAt === null || g > gaps[maxAt]) maxAt = gaps.length
    gaps.push(g)
  }
  const sorted = [...gaps].sort((a, b) => a - b)
  return {
    n: gaps.length,
    p50: round(quantile(sorted, 0.5), 2),
    p99: round(quantile(sorted, 0.99), 2),
    max: round(sorted.at(-1) ?? null, 2),
    /** 가장 긴 간격이 끝난 때(첫 시각부터 초) */
    maxAtS: maxAt === null ? null : round((times[maxAt + 1] - times[0]) / 1000, 1),
    ...Object.fromEntries(over.map((ms) => [`over${ms}`, gaps.filter((g) => g > ms).length])),
  }
}

function valueStats(values, digits = 2) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  return { n: sorted.length, p50: round(quantile(sorted, 0.5), digits), p99: round(quantile(sorted, 0.99), digits), max: round(sorted.at(-1) ?? null, digits) }
}

/**
 * 실행 하나의 요약.
 * - `page`: 페이지가 적은 것 `{ levels: [[seq, ms, 연주자 수]], chunkAt: [ms], raf: [ms], stats: [[ms, 통계 발췌]], rtt: [ms], … }`
 * - `appLevels` · `appChunks`: 앱이 적은 것 `{ rows: [[seq 또는 순번, 보낸 시각 µs, 보내기 µs]], callbackLateness }` (없으면 null)
 * - `appMain`: 앱의 감시 기록 `{ posted, ran, slow, watchLate, listLock: { probes, maxUs, slow }, stuck }` (없으면 null)
 * - `peers`: `app_mesh_peers`의 결과(없으면 null)
 */
export function analyze({ page, appLevels, appChunks, appMain = null, peers, frameMs = ENGINE_CONFIG.frameMs }) {
  const js = page.levels.filter(([seq]) => seq >= FIRST_SEQ)
  const jsBySeq = new Map(js.map(([seq, at]) => [seq, at]))
  // 측정 구간: 레벨 묶음이 있으면 그 첫·끝 시각, 없으면(구독하지 않은 대조 실행) 기록기가 적은 구간
  const t0 = js[0]?.[1] ?? page.measure0 ?? null
  const t1 = js.at(-1)?.[1] ?? page.measure1 ?? null
  const within = (at) => t0 !== null && at >= t0 && at <= t1
  let seqBreaks = 0
  for (let i = 1; i < js.length; i++) if (js[i][0] !== js[i - 1][0] + 1) seqBreaks++

  const sent = (appLevels?.rows ?? []).filter(([seq]) => seq >= FIRST_SEQ)
  // 같은 묶음의 (JS에 닿은 때 − 앱이 보낸 때). 두 시계는 같은 단조 시계지만 원점이 달라 그 차이의 가장 작은 값을 0으로 둔다:
  // "이 실행에서 가장 빨리 닿은 묶음보다 얼마나 더 걸렸나"
  const raw = sent.filter(([seq]) => jsBySeq.has(seq)).map(([seq, at]) => jsBySeq.get(seq) - at / 1000)
  const base = raw.length ? Math.min(...raw) : 0
  const extra = raw.map((d) => d - base)
  // 앱이 보냈는데 페이지가 못 받은 묶음(측정 구간 안 — 마지막 묶음 뒤에 보낸 것은 구독 해제와 겹친 것이라 뺀다)
  const lastSeq = js.at(-1)?.[0] ?? -1
  const lost = sent.filter(([seq]) => seq <= lastSeq && !jsBySeq.has(seq)).length

  const chunkJs = page.chunkAt.filter(within)
  // 앱 쪽 청크는 seq가 없다 — 앱이 적은 레벨 묶음의 측정 구간(같은 시계)으로 자른다
  const s0 = sent[0]?.[1] ?? null
  const s1 = sent.at(-1)?.[1] ?? null
  const chunkRows = s0 === null ? [] : (appChunks?.rows ?? []).filter(([, at]) => at >= s0 && at <= s1)
  const chunkSent = chunkRows.map(([, at]) => at / 1000)

  const raf = page.raf.filter(within)
  // 벽시계(유닉스 ms)로 옮기기: 앱 기록의 원점이 벽시계로 언제인지 앱이 적는다(`epochUnixUs`). 페이지 시각은 위의 `base`만큼 옮기면 앱 시각이다
  const epochMs = appMain?.epochUnixUs ? appMain.epochUnixUs / 1000 : null
  const wallOfApp = (us) => (epochMs === null ? null : Math.round(epochMs + us / 1000))
  const wallOfPage = (ms) => (epochMs === null || !raw.length ? null : Math.round(epochMs + ms - base))
  const longGaps = (times, over) => times.flatMap((t, i) => (i && t - times[i - 1] > over ? [{ atUnixMs: wallOfPage(times[i - 1]), atS: round((times[i - 1] - t0) / 1000, 1), ms: round(t - times[i - 1], 0) }] : []))
  const slowSends = [...chunkRows.map((r) => ['chunk', r]), ...sent.map((r) => ['level', r])]
    .filter(([, [, , us]]) => us > SLOW_SEND_US)
    .map(([send, [, at, us]]) => ({ send, atUnixMs: wallOfApp(at), atS: s0 === null ? null : round((at - s0) / 1e6, 1), ms: round(us / 1000, 0) }))
    .sort((a, b) => a.atS - b.atS)
  const stats = page.stats.filter(([at]) => within(at))
  const first = stats[0]?.[1] ?? null
  const last = stats.at(-1)?.[1] ?? null
  const sum = (s, k) => (s?.peers ?? []).reduce((acc, p) => acc + (p[k] ?? 0), 0)
  const elapsedS = stats.length > 1 ? (stats.at(-1)[0] - stats[0][0]) / 1000 : 0
  const links = last?.peers?.length ?? 0
  const concealed = first && last ? sum(last, 'concealed') - sum(first, 'concealed') : null
  const buffers = stats.flatMap(([, s]) => s.peers.map((p) => p.bufferMs))
  // 믹스 탭 통계(EngineStats.mixTap — 엔진 시작부터 누적): 구간의 처음과 끝(구독 해제 앞)의 차이가 "재는 동안"의 값이다
  const tap0 = page.mixTap0 ?? null
  const tap1 = page.mixTap1 ?? null
  const tapAfter = page.mixTapAfter ?? null
  const tapDelta = (k) => (tap0 && tap1 ? tap1[k] - tap0[k] : null)

  return {
    measuredS: t0 === null ? 0 : round((t1 - t0) / 1000, 1),
    js: { bundles: js.length, seqBreaks, gapMs: gapStats(js.map(([, at]) => at)) },
    engine: appLevels ? { bundles: sent.length, gapMs: gapStats(sent.map(([, at]) => at / 1000)), sendUs: valueStats(sent.map(([, , us]) => us), 0) } : null,
    path: appLevels ? { matched: raw.length, lost, extraMs: valueStats(extra), over50: extra.filter((d) => d > 50).length, over100: extra.filter((d) => d > 100).length } : null,
    chunks: {
      js: { count: chunkJs.length, gapMs: gapStats(chunkJs, [100, 200]) },
      engine: appChunks ? { count: chunkSent.length, gapMs: gapStats(chunkSent, [100, 200]), sendUs: valueStats(chunkRows.map(([, , us]) => us), 0) } : null,
    },
    raf: { frames: raf.length, fps: t0 === null || t1 === t0 ? null : round(raf.length / ((t1 - t0) / 1000), 1), gapMs: gapStats(raf, [100, 200, 500]) },
    timer: page.tick ? { gapMs: gapStats(page.tick.filter(within), [100, 200, 500]) } : null,
    // 앱 메인 스레드에 부친 빈 일이 50 ms 넘게 밀린 횟수와 가장 길게 밀린 시간, 웹뷰 목록 락을 잡는 데 걸린 시간, 300 ms 넘게 안 돌아온 보내기
    // (측정 구간 밖의 것도 든다 — 앱이 떠 있는 동안 전부)
    appMain: appMain
      ? {
          posted: appMain.posted,
          ran: appMain.ran,
          slow: appMain.slow.length,
          slowMaxMs: round(Math.max(0, ...appMain.slow.map(([, us]) => us / 1000)), 1),
          watchLate: appMain.watchLate?.length ?? null,
          ...Object.fromEntries(['listLock', 'postMsg', 'heap'].map((k) => [k, appMain[k] ? { probes: appMain[k].probes, maxMs: round(appMain[k].maxUs / 1000, 2), slow: appMain[k].slow.length } : null])),
          stuck: appMain.stuck ?? null,
          holds: appMain.holds ?? null,
          foregroundChanges: appMain.foreground?.length ?? null,
        }
      : null,
    // 긴 것들의 때(벽시계 — 시스템 이벤트 로그와 맞춰 본다): 100 ms 넘게 걸린 보내기, 200 ms 넘는 프레임 간격 · JS 레벨 간격
    timeline: { slowSends, frameStalls: longGaps(raf, 200), levelGaps: longGaps(js.map(([, at]) => at), 200) },
    unsubscribe: page.unsubscribeMs === undefined && !page.unsubscribeTimedOut ? null : { ms: round(page.unsubscribeMs ?? null, 1), timedOut: Boolean(page.unsubscribeTimedOut), statsAfterMs: round(page.statsAfterUnsubscribeMs ?? null, 1) },
    statsRttMs: valueStats(page.rtt),
    visibility: [page.visibility0, page.visibility1],
    // 제품이 스스로 그린 일(초당): 인라인 스타일을 쓴 횟수, Web Animations를 건 횟수, 앱이 "창 최소화"를 알고 있었는지(구간의 처음>끝)
    draw:
      page.draw && t0 !== null && t1 > t0
        ? { styleWritesPerS: round(page.draw.styleWrites / ((t1 - t0) / 1000), 1), animatesPerS: round(page.draw.animates / ((t1 - t0) / 1000), 1), minimizedAttr: page.draw.minimizedAttr, keepPaints: page.keepPaints ?? 0 }
        : null,
    audioContext: page.audioContext ?? null,
    // 재는 동안 탭 링이 넘쳐 버린 프레임(장치 레이트) · 넘침 횟수 · 100 ms 넘긴 보내기 수(끝 − 처음), 가장 긴 보내기(엔진 시작부터의
    // 최대 — 처음 값과 같으면 구간 안에서 그보다 긴 것은 없었다), 구독 번호가 구간의 처음 · 끝 두 점에서 기록기의 그 구독이었는지(그사이는 보지 않는다), 떼인 탭 스레드(해제 뒤 값 — 해제 뒤
    // 통계를 못 읽었으면 빈칸이다: 해제 앞 값으로 채우지 않는다).
    // 통계를 못 읽었거나 옛 기록이면 null
    mixTap:
      tap0 || tap1 || tapAfter
        ? {
            droppedFrames: tapDelta('droppedFrames'),
            overflows: tapDelta('overflows'),
            slowSends: tapDelta('slowSends'),
            sendMaxMs: tap1 ? round(tap1.sendMaxMs, 2) : null,
            sendMaxStartMs: tap0 ? round(tap0.sendMaxMs, 2) : null,
            subscriptionId: tap1?.subscriptionId ?? null,
            subscriptionKept: tap0 && tap1 && page.subscriptionId !== undefined ? tap0.subscriptionId === page.subscriptionId && tap1.subscriptionId === page.subscriptionId : null,
            detached: tapAfter?.detached ?? null,
            detachedNow: tapAfter?.detachedNow ?? null,
            start: tap0,
            end: tap1,
            after: tapAfter,
          }
        : null,
    app: {
      links,
      xruns: first && last ? last.xruns - first.xruns : null,
      concealedFrames: concealed,
      concealPct: concealed === null || !elapsedS || !links ? null : round((concealed / ((elapsedS * 1000) / frameMs * links)) * 100, 4),
      concealWinMaxPct: round(Math.max(0, ...stats.flatMap(([, s]) => s.peers.map((p) => p.concealPct))), 2),
      bufferMs: valueStats(buffers),
      callbackP99UsMax: round(Math.max(0, ...stats.map(([, s]) => s.cpu?.callbackP99Us ?? 0)), 0),
      workerWakeMaxUs: round(Math.max(0, ...stats.map(([, s]) => s.cpu?.workerWakeMaxUs ?? 0)), 0),
      disconnectedSamples: stats.reduce((n, [, s]) => n + s.peers.filter((p) => p.state !== 'connected').length, 0),
      callbackLateness: appLevels?.callbackLateness ?? null,
    },
    peers: peers ? { xruns: peers.xruns, fromApp: peers.fromApp, amongPeers: peers.amongPeers, stalls: peers.stall?.count ?? null, stallMaxMs: round(Math.max(0, ...(peers.stall?.stalls ?? []).map((s) => s.lenMs)), 0), watchSleepMaxUs: peers.stall?.watchSleepMaxUs ?? null } : null,
  }
}

/**
 * 긴 것(`{ atUnixMs, ms }`)마다 그 구간에 가장 가까운 화면 전원 이벤트(`{ atUnixMs, what }`)를 붙인다. `deltaMs` = 이벤트 시각 − 긴 것이
 * 시작한 시각(음수 = 이벤트가 먼저). `withinMs` 안에 없으면 null.
 */
export function matchDisplay(stalls, events, withinMs = 10_000) {
  return stalls.map((s) => {
    let best = null
    for (const e of events) {
      if (s.atUnixMs === null || s.atUnixMs === undefined) continue
      const deltaMs = e.atUnixMs - s.atUnixMs
      if (Math.abs(deltaMs) <= withinMs && (!best || Math.abs(deltaMs) < Math.abs(best.deltaMs))) best = { what: e.what, deltaMs }
    }
    return { ...s, display: best }
  })
}

/** CSV 한 줄에 실을 값(실행 요약 → 평평한 객체) */
export function flatten(run) {
  const a = run.result ?? {}
  return {
    set: run.set ?? '',
    round: run.round + 1,
    condition: run.condition,
    startedAt: run.startedAt,
    engines: run.engines,
    window: run.window,
    load: run.load ? 1 : 0,
    measuredS: a.measuredS,
    cpuBeforePct: round(run.cpuBeforePct, 1),
    systemCpuPct: round(run.systemCpuPct, 1),
    cdp: run.cdp === undefined ? '' : run.cdp ? 1 : 0,
    repaint: run.repaint === undefined ? '' : run.repaint ? 1 : 0,
    subscribe: run.subscribe === undefined ? '' : run.subscribe ? 1 : 0,
    visibility: a.visibility?.join('>'),
    rafFps: a.raf?.fps,
    drawStyleWritesPerS: a.draw?.styleWritesPerS,
    drawAnimatesPerS: a.draw?.animatesPerS,
    minimizedAttr: a.draw?.minimizedAttr.map((m) => (m ? 1 : 0)).join('>'),
    keepMs: run.keepMs ?? 0,
    keepPaints: a.draw?.keepPaints,
    rendererCpuPct: round(run.webviewCpu?.renderer, 2),
    gpuCpuPct: round(run.webviewCpu?.gpu, 2),
    browserCpuPct: round(run.webviewCpu?.browser, 2),
    appCpuPct: round(run.webviewCpu?.app, 2),
    rafGapP99Ms: a.raf?.gapMs.p99,
    rafGapMaxMs: a.raf?.gapMs.max,
    rafOver100: a.raf?.gapMs.over100,
    rafOver500: a.raf?.gapMs.over500,
    timerGapMaxMs: a.timer?.gapMs.max,
    timerOver200: a.timer?.gapMs.over200,
    appMainSlow: a.appMain?.slow,
    appMainSlowMaxMs: a.appMain?.slowMaxMs,
    watchLate: a.appMain?.watchLate,
    listLockProbes: a.appMain?.listLock?.probes,
    listLockMaxMs: a.appMain?.listLock?.maxMs,
    listLockSlow: a.appMain?.listLock?.slow,
    stuckSends: a.appMain?.stuck?.length,
    postMsgMaxMs: a.appMain?.postMsg?.maxMs,
    postMsgSlow: a.appMain?.postMsg?.slow,
    heapMaxMs: a.appMain?.heap?.maxMs,
    heapSlow: a.appMain?.heap?.slow,
    poke: run.freeze ? `${run.freeze.target}:${run.freeze.ms}` : '',
    displayEvents: run.displayEvents?.length,
    slowSends: a.timeline?.slowSends.length,
    slowSendsNearDisplay: a.timeline ? matchDisplay(a.timeline.slowSends, run.displayEvents ?? []).filter((x) => x.display).length : undefined,
    frameStalls: a.timeline?.frameStalls.length,
    frameStallsNearDisplay: a.timeline ? matchDisplay(a.timeline.frameStalls, run.displayEvents ?? []).filter((x) => x.display).length : undefined,
    levelSendMaxMs: a.engine ? round(a.engine.sendUs.max / 1000, 2) : undefined,
    unsubscribeMs: a.unsubscribe?.ms,
    unsubscribeTimedOut: a.unsubscribe ? (a.unsubscribe.timedOut ? 1 : 0) : undefined,
    statsAfterUnsubscribeMs: a.unsubscribe?.statsAfterMs,
    jsBundles: a.js?.bundles,
    jsSeqBreaks: a.js?.seqBreaks,
    jsGapP50Ms: a.js?.gapMs.p50,
    jsGapP99Ms: a.js?.gapMs.p99,
    jsGapMaxMs: a.js?.gapMs.max,
    jsGapMaxAtS: a.js?.gapMs.maxAtS,
    jsOver200: a.js?.gapMs.over200,
    jsOver500: a.js?.gapMs.over500,
    engBundles: a.engine?.bundles,
    engGapP99Ms: a.engine?.gapMs.p99,
    engGapMaxMs: a.engine?.gapMs.max,
    engOver200: a.engine?.gapMs.over200,
    engOver500: a.engine?.gapMs.over500,
    sendP99Us: a.engine?.sendUs.p99,
    sendMaxUs: a.engine?.sendUs.max,
    pathLost: a.path?.lost,
    pathExtraP50Ms: a.path?.extraMs.p50,
    pathExtraP99Ms: a.path?.extraMs.p99,
    pathExtraMaxMs: a.path?.extraMs.max,
    pathOver50: a.path?.over50,
    pathOver100: a.path?.over100,
    chunkJsCount: a.chunks?.js.count,
    chunkJsGapP99Ms: a.chunks?.js.gapMs.p99,
    chunkJsGapMaxMs: a.chunks?.js.gapMs.max,
    chunkEngCount: a.chunks?.engine?.count,
    chunkEngGapMaxMs: a.chunks?.engine?.gapMs.max,
    chunkSendMaxUs: a.chunks?.engine?.sendUs.max,
    chunkSendMaxMs: a.chunks?.engine ? round(a.chunks.engine.sendUs.max / 1000, 2) : undefined,
    tapDroppedFrames: a.mixTap?.droppedFrames,
    tapOverflows: a.mixTap?.overflows,
    tapSlowSends: a.mixTap?.slowSends,
    tapSendMaxMs: a.mixTap?.sendMaxMs,
    tapSendMaxStartMs: a.mixTap?.sendMaxStartMs,
    tapSubscriptionId: a.mixTap?.subscriptionId,
    tapSubscriptionLost: a.mixTap?.subscriptionKept === null || a.mixTap?.subscriptionKept === undefined ? undefined : a.mixTap.subscriptionKept ? 0 : 1,
    tapDetached: a.mixTap?.detached,
    tapDetachedNow: a.mixTap?.detachedNow,
    statsRttP50Ms: a.statsRttMs?.p50,
    statsRttP99Ms: a.statsRttMs?.p99,
    statsRttMaxMs: a.statsRttMs?.max,
    appXruns: a.app?.xruns,
    appConcealedFrames: a.app?.concealedFrames,
    appConcealPct: a.app?.concealPct,
    appConcealWinMaxPct: a.app?.concealWinMaxPct,
    appBufferP50Ms: a.app?.bufferMs.p50,
    appBufferP99Ms: a.app?.bufferMs.p99,
    appBufferMaxMs: a.app?.bufferMs.max,
    appCallbackLateP99Us: a.app?.callbackLateness?.p99Us,
    appCallbackLateMaxUs: a.app?.callbackLateness?.maxUs,
    appCallbackLateOver1ms: a.app?.callbackLateness?.over1ms,
    appWorkerWakeMaxUs: a.app?.workerWakeMaxUs,
    appDisconnectedSamples: a.app?.disconnectedSamples,
    peersXruns: a.peers?.xruns,
    fromAppConcealedFrames: a.peers?.fromApp.concealedFrames,
    fromAppConcealPct: round(a.peers?.fromApp.concealPct, 4),
    fromAppBufferP99Ms: round(a.peers?.fromApp.bufferMs.p99, 2),
    amongPeersConcealedFrames: a.peers?.amongPeers.concealedFrames,
    stalls: a.peers?.stalls,
    stallMaxMs: a.peers?.stallMaxMs,
    watchSleepMaxUs: a.peers?.watchSleepMaxUs,
    error: run.error ?? '',
  }
}

export function toCsv(rows) {
  if (!rows.length) return ''
  const keys = Object.keys(rows[0])
  const cell = (v) => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v))
  return `${[keys.join(','), ...rows.map((r) => keys.map((k) => cell(r[k])).join(','))].join('\n')}\n`
}

const median = (values) => {
  const v = values.filter((x) => x !== null && x !== undefined && Number.isFinite(x)).sort((a, b) => a - b)
  return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null
}

/** 조건별 표(가운데 [최소~최대], 횟수는 합) */
export function renderMarkdown(runs, conditions) {
  const ok = runs.filter((r) => r.result)
  const cell = (rows, key, digits = 1) => {
    const v = rows.map((r) => flatten(r)[key]).filter((x) => x !== null && x !== undefined && Number.isFinite(x))
    return v.length ? `${round(median(v), digits)} [${round(Math.min(...v), digits)}~${round(Math.max(...v), digits)}]` : '—'
  }
  const total = (rows, key) => {
    const v = rows.map((r) => flatten(r)[key]).filter(Number.isFinite)
    return v.length ? `${v.reduce((a, b) => a + b, 0)} (${v.filter((x) => x > 0).length}실행)` : '—'
  }
  const lines = [
    ['값', ...conditions],
    ['실행 수', ...conditions.map((c) => String(ok.filter((r) => r.condition === c).length))],
    ...[
      ['JS 묶음 간격 p99 ms', 'jsGapP99Ms', cell],
      ['JS 묶음 간격 최대 ms', 'jsGapMaxMs', cell],
      ['JS 200 ms 넘은 간격', 'jsOver200', total],
      ['JS 500 ms 넘은 간격', 'jsOver500', total],
      ['엔진 쪽 간격 p99 ms', 'engGapP99Ms', cell],
      ['엔진 쪽 간격 최대 ms', 'engGapMaxMs', cell],
      ['엔진 쪽 200 ms 넘은 간격', 'engOver200', total],
      ['길이 더한 지연 p99 ms', 'pathExtraP99Ms', cell],
      ['길이 더한 지연 최대 ms', 'pathExtraMaxMs', cell],
      ['못 받은 묶음', 'pathLost', total],
      ['프레임/초(기록기가 프레임마다 다시 그릴 때)', 'rafFps', cell],
      ['제품이 스타일을 쓴 횟수/초', 'drawStyleWritesPerS', cell],
      ['제품이 건 움직임(Web Animations)/초', 'drawAnimatesPerS', cell],
      ['렌더러 CPU %(코어 하나 기준)', 'rendererCpuPct', (r, k) => cell(r, k, 2)],
      ['GPU 프로세스 CPU %', 'gpuCpuPct', (r, k) => cell(r, k, 2)],
      ['WebView2 브라우저 프로세스 CPU %', 'browserCpuPct', (r, k) => cell(r, k, 2)],
      ['앱 프로세스 CPU %', 'appCpuPct', (r, k) => cell(r, k, 2)],
      ['프레임 간격 p99 ms', 'rafGapP99Ms', cell],
      ['프레임 간격 최대 ms', 'rafGapMaxMs', cell],
      ['페이지 타이머(20 ms) 간격 최대 ms', 'timerGapMaxMs', cell],
      ['앱 메인 스레드가 50 ms 넘게 밀린 횟수', 'appMainSlow', total],
      ['앱 메인 스레드가 가장 길게 밀린 ms', 'appMainSlowMaxMs', cell],
      ['웹뷰 목록 락 잡기 최대 ms', 'listLockMaxMs', (r, k) => cell(r, k, 2)],
      ['웹뷰 목록 락 5 ms 넘게 걸린 횟수', 'listLockSlow', total],
      ['PostMessageW 최대 ms', 'postMsgMaxMs', (r, k) => cell(r, k, 2)],
      ['PostMessageW 5 ms 넘게 걸린 횟수', 'postMsgSlow', total],
      ['힙(8 KB 잡기) 최대 ms', 'heapMaxMs', (r, k) => cell(r, k, 2)],
      ['300 ms 넘게 안 돌아온 보내기', 'stuckSends', total],
      ['100 ms 넘게 걸린 보내기', 'slowSends', total],
      ['— 그중 화면 전원 이벤트 10초 안', 'slowSendsNearDisplay', total],
      ['200 ms 넘는 프레임 간격', 'frameStalls', total],
      ['— 그중 화면 전원 이벤트 10초 안', 'frameStallsNearDisplay', total],
      ['화면 전원 이벤트(실행 중)', 'displayEvents', total],
      ['레벨 send 최대 ms', 'levelSendMaxMs', (r, k) => cell(r, k, 2)],
      ['청크 send 최대 ms', 'chunkSendMaxMs', (r, k) => cell(r, k, 2)],
      ['JS 청크 간격 최대 ms', 'chunkJsGapMaxMs', cell],
      ['mixTap: 넘쳐 버린 프레임(재는 동안)', 'tapDroppedFrames', total],
      ['mixTap: 넘침 횟수(재는 동안)', 'tapOverflows', total],
      ['mixTap: 100 ms 넘긴 보내기(재는 동안)', 'tapSlowSends', total],
      ['mixTap: 가장 긴 보내기 ms(엔진 시작부터, 구간 끝)', 'tapSendMaxMs', (r, k) => cell(r, k, 2)],
      ['mixTap: 구독 번호가 구간 처음 · 끝에 내 것이 아님', 'tapSubscriptionLost', total],
      ['mixTap: 떼인 탭 스레드(해제 뒤)', 'tapDetached', total],
      ['mixTap: 아직 안 끝난 떼인 스레드(해제 뒤)', 'tapDetachedNow', total],
      ['통계 왕복 p99 ms', 'statsRttP99Ms', cell],
      ['통계 왕복 최대 ms', 'statsRttMaxMs', cell],
      ['구독 해제 ms', 'unsubscribeMs', cell],
      ['구독 해제가 60초 안에 안 돌아옴', 'unsubscribeTimedOut', total],
      ['앱 은닉 프레임', 'appConcealedFrames', total],
      ['앱 버퍼 지연 p99 ms', 'appBufferP99Ms', (r, k) => cell(r, k, 2)],
      ['앱 콜백 늦음 p99 µs', 'appCallbackLateP99Us', (r, k) => cell(r, k, 0)],
      ['앱 1 ms 넘게 늦은 콜백', 'appCallbackLateOver1ms', (r, k) => cell(r, k, 0)],
      ['앱 xrun', 'appXruns', total],
      ['상대가 은닉한 앱 소리 프레임', 'fromAppConcealedFrames', total],
      ['멈춤(100 ms 넘게, 감시 스레드)', 'stalls', total],
      ['재는 동안 PC 전체 CPU %', 'systemCpuPct', cell],
    ].map(([label, key, fn]) => [label, ...conditions.map((c) => fn(ok.filter((r) => r.condition === c), key))]),
  ]
  const failed = runs.filter((r) => !r.result)
  return [
    '# 앱 경로 레벨 묶음 간격',
    '',
    lines.map((l, i) => `| ${l.join(' | ')} |${i === 0 ? `\n|${l.map(() => '---').join('|')}|` : ''}`).join('\n'),
    '',
    failed.length ? `재지 못한 실행: ${failed.map((r) => `r${r.round + 1}-${r.condition}(${r.error})`).join(', ')}` : '재지 못한 실행 없음',
    '',
  ].join('\n')
}

// ── 실제 실행 ────────────────────────────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const within = (ms, what, promise) => {
  // 시한 타이머는 끝나면 지운다(안 지우면 다 끝난 뒤에도 node가 그만큼 살아 있다)
  let timer
  const limit = new Promise((_, fail) => (timer = setTimeout(() => fail(new Error(`${what}: ${ms / 1000}초 안에 끝나지 않았다`)), ms)))
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer))
}

/**
 * 페이지에서 도는 기록기(앱이 페이지 읽기가 끝날 때 실행한다 — `BAND_LEVEL_PROBE_PAGE`). 제품의 `engineSubscribeMix`(Channel 둘 + invoke)와
 * 같은 호출을 한다. `__CFG__`는 `{ base, query, config, seconds, warmupMs, repaint, subscribe, listen, slowMs }`.
 */
const PAGE_PROBE = `(() => {
  if (window.__levelProbe) return
  const CFG = __CFG__
  if (!location.pathname.startsWith('/dev/room')) { location.replace('/dev/room?' + CFG.query); return }
  window.__levelProbe = true
  const { invoke, Channel } = window.__TAURI__.core
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
  const post = (path, body) => fetch(CFG.base + path, { method: 'POST', body: JSON.stringify(body ?? null) }).then((r) => r.json())
  const race = (ms, p) => Promise.race([p.then((v) => ({ ok: true, v }), (e) => ({ ok: true, error: String(e) })), sleep(ms).then(() => ({ ok: false }))])
  const S = { levels: [], chunkAt: [], chunkBytes: 0, raf: [], tick: [], stats: [], rtt: [], visibilityChanges: [] }
  let running = false
  // 프레임마다 2픽셀 점의 투명도를 바꾼다: WebView2는 화면에 바뀐 것이 없으면 rAF를 수백 ms씩 부르지 않는다(막대가 쉬는 동안 —
  // 멈춤이 아니다). 바뀐 것이 늘 있게 해야 프레임 간격이 "그리기가 밀렸다"를 뜻한다. 그만큼 화면 일이 조금 는다(초당 60프레임이 늘 돈다)
  const dot = document.createElement('div')
  dot.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;background:#888;z-index:99999;pointer-events:none'
  let flip = 0
  const frame = () => {
    if (!running) return
    S.raf.push(performance.now())
    dot.style.opacity = flip++ % 2 ? '0.5' : '0.6'
    requestAnimationFrame(frame)
  }
  // 제품이 스스로 그리는 일(기록기의 점은 뺀다): 인라인 스타일·data-off를 쓴 횟수와 Web Animations를 건 횟수. 프레임을 만들지 않고 센다 —
  // 위의 다시 그리기는 프레임을 늘 돌리므로 "프레임/초"로는 제품이 그리기를 쉬는지 알 수 없다(최소화 때 그리기를 쉬는지 볼 때 쓴다)
  const draw = { styleWrites: 0, animates: 0, on: false }
  new MutationObserver((records) => {
    if (draw.on) for (const r of records) if (r.target !== dot) draw.styleWrites++
  }).observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ['style', 'data-off'] })
  const animate = Element.prototype.animate
  Element.prototype.animate = function (...args) {
    if (draw.on) draw.animates++
    return animate.apply(this, args)
  }
  const minimizedAttr = () => document.documentElement.hasAttribute('data-window-minimized')
  const pick = (s) => ({ xruns: s.xruns, cpu: s.cpu && { callbackP99Us: s.cpu.callbackP99Us, callbackMaxUs: s.cpu.callbackMaxUs, workerWakeP99Us: s.cpu.workerWakeP99Us, workerWakeMaxUs: s.cpu.workerWakeMaxUs }, peers: s.peers.map((p) => ({ peerId: p.peerId, state: p.state, concealed: p.concealed, late: p.late, bufferMs: p.bufferMs, concealPct: p.concealPct })) })
  document.addEventListener('visibilitychange', () => S.visibilityChanges.push([performance.now(), document.visibilityState]))
  ;(async () => {
    let started = false
    try {
      for (let i = 0; i < 150 && !document.querySelector('[data-testid="room-preview"]'); i++) await sleep(100)
      if (!document.querySelector('[data-testid="room-preview"]')) throw new Error('미리보기 화면이 뜨지 않았다(' + location.href + ') — 앱을 e2e 빌드(frontendDist)로 빌드했는가')
      const descriptor = await invoke('engine_start', { config: CFG.config, peerId: 'app' })
      started = true
      const { peers } = await post('/started', { descriptor })
      for (const p of peers) await invoke('engine_add_peer', { peerId: p.peerId, descriptor: p.descriptor, entryLeadMs: null, pa: null })
      for (let i = 0; ; i++) {
        const s = await invoke('engine_stats')
        if (s.peers.length === peers.length && s.peers.every((p) => p.state === 'connected')) break
        if (i > 100) throw new Error('앱 엔진이 상대와 이어지지 않았다(20초)')
        await sleep(200)
      }
      // 스크립트가 창 상태·부하를 차린 뒤에 답한다
      await post('/connected')
      running = true
      S.visibility0 = document.visibilityState
      // 같은 정책이 걸리는 AudioContext가 도는가(제품의 믹스 그래프는 여기서 만들지 않는다 — 참고 값)
      try { const ctx = new AudioContext(); S.audioContext = ctx.state; ctx.close() } catch (e) { S.audioContext = String(e) }
      if (CFG.repaint) { document.body.appendChild(dot); requestAnimationFrame(frame) }
      // ~keep<ms>: 그 간격마다 점을 한 번 다시 그린다(프레임 하나)
      let keeper = null
      S.keepPaints = 0
      if (CFG.keepMs && !CFG.repaint) { document.body.appendChild(dot); keeper = setInterval(() => { dot.style.opacity = flip++ % 2 ? '0.5' : '0.6'; S.keepPaints++ }, CFG.keepMs) }
      // 20 ms 타이머: 프레임(rAF)과 따로, 페이지의 JS 메인 스레드가 도는지 본다
      const ticker = setInterval(() => S.tick.push(performance.now()), 20)
      const timer = setInterval(async () => {
        const at = performance.now()
        try { const s = await invoke('engine_stats'); S.rtt.push(performance.now() - at); S.stats.push([at, pick(s)]) } catch {}
      }, 500)
      // 락을 쥐는 실험용 리스너(실험할 때만 — 제품 화면은 Tauri 이벤트를 듣지 않는다): 대상을 정한 것(emit_filter의 필터가 불리게)과
      // 불리면 slowMs 동안 헛도는 것
      if (CFG.listen) {
        const { listen } = window.__TAURI__.event
        await listen('level-probe-hold', () => {}, { target: { kind: 'Webview', label: 'main' } })
        await listen('level-probe-slow', () => { const t = performance.now(); S.slowListenerAt = t; while (performance.now() - t < CFG.slowMs); })
      }
      if (CFG.subscribe) {
        const chunks = new Channel()
        chunks.onmessage = (data) => {
          S.chunkAt.push(performance.now())
          // 제품의 toFloat32와 같은 일(뷰 만들기)
          if (data instanceof ArrayBuffer && data.byteLength % 4 === 0) S.chunkBytes += new Float32Array(data).byteLength
        }
        const levels = new Channel()
        levels.onmessage = (l) => S.levels.push([l.seq, performance.now(), l.levels.length])
        S.subscriptionId = Date.now()
        await invoke('engine_subscribe_mix', { subscriptionId: S.subscriptionId, onChunk: chunks, onLevels: levels })
      }
      await post('/subscribed')
      // 여기서부터 결과를 보낼 때까지 스크립트와 주고받지 않는다
      await sleep(CFG.warmupMs)
      // 믹스 탭 통계(EngineStats.mixTap)를 재는 구간의 처음 · 끝(구독 해제 앞) · 해제 뒤에 읽는다: 구간 동안 탭 링이 넘쳤는지 · 보내기가
      // 느렸는지 · 구독이 그대로였는지, 해제 때 탭 스레드를 떼었는지. 통계가 안 돌아와도(10초) 측정은 간다 — 그 칸이 빈다
      const tapNow = async () => { const r = await race(10000, invoke('engine_stats')); return r.ok && !r.error && r.v.mixTap ? r.v.mixTap : null }
      S.mixTap0 = await tapNow()
      S.measure0 = performance.now()
      draw.on = true
      const minimized0 = minimizedAttr()
      await sleep(CFG.seconds * 1000)
      S.measure1 = performance.now()
      draw.on = false
      S.draw = { styleWrites: draw.styleWrites, animates: draw.animates, minimizedAttr: [minimized0, minimizedAttr()] }
      S.mixTap1 = await tapNow()
      if (CFG.subscribe) {
        // 구독 해제가 안 돌아오면(60초) 같은 IPC로 engine_stats가 돌아오는지 본다 — 페이지는 살아 있는데 답만 안 오는지 가른다
        const at = performance.now()
        const r = await race(60000, invoke('engine_unsubscribe_mix', { subscriptionId: S.subscriptionId }))
        if (r.ok) S.unsubscribeMs = performance.now() - at
        else {
          S.unsubscribeTimedOut = true
          const at2 = performance.now()
          const st = await race(10000, invoke('engine_stats'))
          S.statsAfterUnsubscribeMs = st.ok && !st.error ? performance.now() - at2 : null
        }
      }
      S.mixTapAfter = await tapNow()
      running = false
      clearInterval(timer)
      clearInterval(ticker)
      if (keeper) clearInterval(keeper)
      S.visibility1 = document.visibilityState
      await post('/result', S)
    } catch (e) {
      await post('/error', { message: String((e && e.message) || e) }).catch(() => undefined)
    } finally {
      if (started) invoke('engine_stop').catch(() => undefined)
    }
  })()
})()`

/** 측정용 앱을 빌드할 때의 `TAURI_CONFIG`: 미리보기가 든 화면 빌드를 묻고, 페이지가 이 스크립트(127.0.0.1)에 말할 수 있게 한다 */
export function tauriConfig() {
  const conf = JSON.parse(readFileSync(join(ROOT, 'client/src-tauri/tauri.conf.json'), 'utf8'))
  const connect = conf.app?.security?.csp?.['connect-src']
  if (typeof connect !== 'string') throw new Error('tauri.conf.json의 app.security.csp.connect-src를 찾지 못했다')
  return JSON.stringify({ build: { frontendDist: '../e2e/.dist' }, app: { security: { csp: { 'connect-src': `${connect} http://127.0.0.1:*` } } } })
}

/** 페이지의 기록기와 말하는 작은 HTTP 서버(127.0.0.1). `next(경로)` = 그 경로로 온 다음 요청 `{ body, reply }` */
async function startControl() {
  const inbox = new Map()
  const waiters = new Map()
  const server = createHttpServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    if (req.method !== 'POST') {
      res.writeHead(204, { 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST' }).end()
      return
    }
    let text = ''
    req.setEncoding('utf8')
    req.on('data', (d) => (text += d))
    req.on('end', () => {
      const msg = { body: text ? JSON.parse(text) : null, reply: (obj) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(obj ?? {})) }
      const w = waiters.get(req.url)
      if (w) {
        waiters.delete(req.url)
        w(msg)
      } else inbox.set(req.url, msg)
    })
  })
  await new Promise((done, fail) => server.on('error', fail).listen(0, '127.0.0.1', done))
  const get = (path) => new Promise((done) => {
    const m = inbox.get(path)
    if (m) {
      inbox.delete(path)
      done(m)
    } else waiters.set(path, done)
  })
  const failed = get('/error').then((m) => {
    m.reply()
    throw new Error(`페이지: ${m.body?.message}`)
  })
  failed.catch(() => undefined)
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    next: (path, ms, what) => within(ms, what, Promise.race([get(path), failed])),
    close: () => {
      server.closeAllConnections?.()
      server.close()
    },
  }
}

const freePort = (udp) => new Promise((done, fail) => {
  if (udp) {
    import('node:dgram').then(({ createSocket }) => {
      const s = createSocket('udp4')
      s.on('error', fail)
      s.bind(0, '127.0.0.1', () => {
        const { port } = s.address()
        s.close(() => done(port))
      })
    })
    return
  }
  const s = createServer()
  s.on('error', fail)
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address()
    s.close(() => done(port))
  })
})

const WIN32 = `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r); [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }'`

function ps(script) {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', windowsHide: true })
  if (r.status !== 0) throw new Error(`powershell: ${r.stderr.trim().split('\n')[0]}`)
  return r.stdout.trim()
}

/** 앱 창을 그 상태로 두고 `{ iconic, rect }`를 돌려준다. vis = 맨 위(다른 창에 덮이지 않게), min = 최소화, occ = 보통 창 그대로 */
function setWindow(pid, state) {
  const act = state === 'min' ? '[void][W.U]::ShowWindowAsync($h, 6)' : `[void][W.U]::ShowWindowAsync($h, 9); [void][W.U]::SetWindowPos($h, [IntPtr]${state === 'vis' ? -1 : -2}, 0, 0, 0, 0, 0x13)`
  const out = ps(`${WIN32}; $h = (Get-Process -Id ${pid}).MainWindowHandle; if ($h -eq 0) { throw 'no window' }; ${act}; Start-Sleep -Milliseconds 800; $r = New-Object W.U+RECT; [void][W.U]::GetWindowRect($h, [ref]$r); "$([W.U]::IsIconic($h))|$($r.L),$($r.T),$($r.R),$($r.B)"`)
  const [iconic, rect] = out.split('|')
  return { iconic: iconic === 'True', rect: rect.split(',').map(Number) }
}

/**
 * 이 스크립트가 띄운 앱과 그 WebView2 프로세스들이 지금까지 쓴 CPU 시간(초) — `{ at(ms), app, browser, renderer, gpu, other }`.
 * WebView2 브라우저 프로세스는 앱의 자식, 렌더러·GPU는 그 자식이다(`--type=`으로 가른다). 두 번 재서 빼면 그 구간의 CPU다
 */
function webviewCpuTimes(appPid) {
  const out = ps(
    `$all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,KernelModeTime,UserModeTime; $browsers = @($all | Where-Object { $_.ParentProcessId -eq ${appPid} -and $_.Name -eq 'msedgewebview2.exe' }); $ids = @($browsers | ForEach-Object { $_.ProcessId }); $all | Where-Object { $_.ProcessId -eq ${appPid} -or $ids -contains $_.ProcessId -or $ids -contains $_.ParentProcessId } | ForEach-Object { $t = if ($_.ProcessId -eq ${appPid}) { 'app' } elseif ($_.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'browser' }; "$t|$([uint64]$_.KernelModeTime + [uint64]$_.UserModeTime)" }`,
  )
  const sum = { at: Date.now(), app: 0, browser: 0, renderer: 0, gpu: 0, other: 0 }
  for (const line of out.split(/\r?\n/).filter(Boolean)) {
    const [type, ticks] = line.split('|')
    const key = type === 'gpu-process' ? 'gpu' : type in sum && type !== 'at' ? type : 'other'
    sum[key] += Number(ticks) / 1e7
  }
  return sum
}

/** 앱 창을 다 덮는 맨 위 창(검은 판)을 띄운다 — 이 스크립트가 끝낸다 */
function coverWindow([l, t, r, b]) {
  const script = `Add-Type -AssemblyName System.Windows.Forms; $f = New-Object Windows.Forms.Form; $f.FormBorderStyle = 'None'; $f.StartPosition = 'Manual'; $f.Left = ${l - 20}; $f.Top = ${t - 20}; $f.Width = ${r - l + 40}; $f.Height = ${b - t + 40}; $f.TopMost = $true; $f.ShowInTaskbar = $false; $f.BackColor = 'Black'; [Windows.Forms.Application]::Run($f)`
  return spawn('powershell', ['-NoProfile', '-Command', script], { stdio: 'ignore' })
}

/**
 * 멈춤 실험: 이 스크립트가 띄운 앱(`appPid`)의 WebView2 프로세스 하나(브라우저 · GPU · 렌더러)를 `ms` 동안 세웠다가 푼다
 * (NtSuspendProcess — 남의 프로세스는 건드리지 않는다: 앱의 자식인 브라우저 프로세스와 그 자식만 찾는다). 끝나면 `{ pids }`.
 */
function freezeWebview(appPid, { target, ms }, during = '') {
  const pick = target === 'browser' ? '@($b)' : `@($all | Where-Object { $_.ParentProcessId -eq $b.ProcessId -and $_.CommandLine -match '--type=${target === 'gpu' ? 'gpu-process' : 'renderer'}' })`
  const script = `Add-Type -Namespace W -Name N -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint a, bool i, int p); [DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h); [DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr h); [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);'; $all = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'"; $b = $all | Where-Object { $_.ParentProcessId -eq ${appPid} } | Select-Object -First 1; if (-not $b) { throw 'no webview2 browser process' }; $t = ${pick}; if ($t.Count -eq 0) { throw 'no target process' }; $hs = $t | ForEach-Object { [W.N]::OpenProcess(0x0800, $false, $_.ProcessId) }; $sw = [Diagnostics.Stopwatch]::StartNew(); $hs | ForEach-Object { [void][W.N]::NtSuspendProcess($_) }; ${during} Start-Sleep -Milliseconds ${ms}; $hs | ForEach-Object { [void][W.N]::NtResumeProcess($_); [void][W.N]::CloseHandle($_) }; "$($sw.ElapsedMilliseconds)|$(($t | ForEach-Object { $_.ProcessId }) -join ',')"`
  return new Promise((done) => {
    const child = spawn('powershell', ['-NoProfile', '-Command', script], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('exit', (code) => {
      const [heldMs, pids] = out.trim().split('|')
      done(code === 0 ? { heldMs: Number(heldMs), pids: (pids ?? '').split(',').map(Number) } : { error: err.trim().split('\n')[0] })
    })
  })
}

/**
 * 화면 전원 · 전원 요청 · 시스템 이벤트 로그를 다루는 PowerShell 도우미 하나(오래 떠 있는다 — 명령마다 새로 띄우면 1초씩 늦는다).
 * 줄 명령: `on`(1픽셀 마우스 움직임을 넣어 화면을 깨운다) · `state`(마지막 모니터 전원 이벤트) ·
 * `events <유닉스 ms> <유닉스 ms>`(그 사이의 모니터 전원 · 최신 대기 이벤트) · `req <system|display|none>`(이 도우미가 전원 요청을 쥔다).
 */
const DISPLAY_HELPER = `$ErrorActionPreference = 'Stop'
Add-Type -Namespace W -Name D -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, uint d, UIntPtr e); [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
$epoch = [DateTime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
function Events($from, $to) {
  $f = @{ LogName = 'System'; ProviderName = 'PlatMgr', 'Microsoft-Windows-Kernel-Power'; StartTime = $epoch.AddMilliseconds($from).ToLocalTime(); EndTime = $epoch.AddMilliseconds($to).ToLocalTime() }
  $list = @(Get-WinEvent -FilterHashtable $f -ErrorAction SilentlyContinue | Sort-Object TimeCreated | ForEach-Object {
    $what = if ($_.ProviderName -eq 'PlatMgr') { if ($_.Message -match 'Monitor Power (On|Off)') { 'monitor-' + $Matches[1].ToLower() } else { $null } } elseif ($_.Id -eq 506) { 'standby-enter' } elseif ($_.Id -eq 507) { 'standby-exit' } else { $null }
    if ($what) { @{ atUnixMs = [long]($_.TimeCreated.ToUniversalTime() - $epoch).TotalMilliseconds; what = $what } }
  })
  ConvertTo-Json -Compress -InputObject $list
}
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $a = $line.Trim().Split(' ')
  $out = 'ok'
  try {
    if ($a[0] -eq 'on') { [W.D]::mouse_event(1, 0, 1, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [W.D]::mouse_event(1, 0, -1, 0, [UIntPtr]::Zero) }
    elseif ($a[0] -eq 'state') { $e = Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'PlatMgr'; Id = 300 } -MaxEvents 20 -ErrorAction SilentlyContinue | Where-Object { $_.Message -match 'Monitor Power (On|Off)' } | Select-Object -First 1; $out = if ($e -and $e.Message -match 'Monitor Power Off') { 'off' } elseif ($e) { 'on' } else { 'unknown' } }
    elseif ($a[0] -eq 'events') { $out = Events ([double]$a[1]) ([double]$a[2]) }
    elseif ($a[0] -eq 'req') { $flags = 0x80000000; if ($a[1] -eq 'system') { $flags = $flags -bor 1 } elseif ($a[1] -eq 'display') { $flags = $flags -bor 3 }; [void][W.D]::SetThreadExecutionState([uint32]$flags) }
  } catch { $out = 'error ' + ($_.Exception.Message -replace '\s+', ' ') }
  [Console]::Out.WriteLine(([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()).ToString() + ' ' + $out)
}`

function startDisplayHelper() {
  const child = spawn('powershell', ['-NoProfile', '-Command', DISPLAY_HELPER], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let queue = Promise.resolve()
  /** 명령 하나 → `{ atUnixMs(도우미가 답한 때), text }`. 차례로 한다 */
  const ask = (cmd) => {
    const job = queue.then(async () => {
      child.stdin.write(`${cmd}\n`)
      const { value, done } = await within(60_000, `화면 도우미(${cmd.split(' ')[0]})`, lines.next())
      if (done) throw new Error('화면 도우미가 끝났다')
      const i = value.indexOf(' ')
      const text = value.slice(i + 1)
      if (text.startsWith('error ')) throw new Error(`화면 도우미(${cmd.split(' ')[0]}): ${text.slice(6)}`)
      return { atUnixMs: Number(value.slice(0, i)), text }
    })
    queue = job.catch(() => undefined)
    return job
  }
  return {
    ask,
    events: async (from, to) => JSON.parse((await ask(`events ${from} ${to}`)).text || '[]') ?? [],
    kill: () => child.exitCode === null && child.kill(),
  }
}

/** 창 조작 실험: 앱 창을 `ms` 동안 옮기고 크기를 바꾸고 2초에 한 번 최소화했다 되돌린다(메인 스레드에 창 이벤트를 일으킨다) */
function winOps(pid, ms, topmost) {
  const script = `${WIN32}; $h = (Get-Process -Id ${pid}).MainWindowHandle; $sw = [Diagnostics.Stopwatch]::StartNew(); $i = 0; while ($sw.ElapsedMilliseconds -lt ${ms}) { $i++; [void][W.U]::SetWindowPos($h, [IntPtr]0, 100 + ($i % 5) * 20, 30 + ($i % 3) * 15, 1200 + ($i % 4) * 30, 800 + ($i % 2) * 20, 0x14); Start-Sleep -Milliseconds 150; if ($i % 8 -eq 0) { [void][W.U]::ShowWindowAsync($h, 6); Start-Sleep -Milliseconds 300; [void][W.U]::ShowWindowAsync($h, 9); Start-Sleep -Milliseconds 300 } }; [void][W.U]::ShowWindowAsync($h, 9); [void][W.U]::SetWindowPos($h, [IntPtr]${topmost ? -1 : -2}, 0, 0, 0, 0, 0x13); "$i"`
  return new Promise((done) => {
    const child = spawn('powershell', ['-NoProfile', '-Command', script], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    // 스크립트가 중간에 죽으면 `killLive`가 이것도 끝낸다(안 그러면 `ms`가 다 갈 때까지 창을 계속 옮긴다)
    const kill = () => child.kill()
    live.add(kill)
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.on('exit', (code) => {
      live.delete(kill)
      done(code === 0 ? { ops: Number(out.trim()) } : { error: `powershell ${code}` })
    })
  })
}

/** 원격 디버깅 실험: `ms` 동안 스크린샷 · 창 크기 묻기 · 100 ms 헛도는 평가를 번갈아 부른다 */
async function cdpOps(pg, ms) {
  const cdp = await pg.context().newCDPSession(pg)
  const end = Date.now() + ms
  let calls = 0
  let failed = 0
  while (Date.now() < end) {
    for (const call of [
      () => cdp.send('Page.captureScreenshot', { format: 'png' }),
      () => cdp.send('Browser.getWindowForTarget').then(({ windowId }) => cdp.send('Browser.getWindowBounds', { windowId })),
      () => pg.evaluate(() => { const t = performance.now(); while (performance.now() - t < 100); }),
    ]) {
      calls++
      await within(10_000, 'CDP 호출', call()).catch(() => failed++)
    }
  }
  await cdp.detach().catch(() => undefined)
  return { calls, failed }
}

/** 배경 작업(`--bg`): 셸 명령을 끝날 때마다 다시 돌린다. `stop`은 그 프로세스 나무를 PID로 끝낸다 */
function startBackground(cmd) {
  let child = null
  let stopped = false
  let runs = 0
  const loop = () => {
    if (stopped) return
    runs++
    child = spawn(cmd, { shell: true, stdio: 'ignore', windowsHide: true, cwd: ROOT })
    child.on('exit', () => setTimeout(loop, 1000))
  }
  loop()
  return {
    runs: () => runs,
    stop: () => {
      stopped = true
      if (child?.pid && child.exitCode === null) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    },
  }
}

function defaultTargetDir() {
  const r = spawnSync('cargo', ['metadata', '--format-version', '1', '--no-deps'], { cwd: join(ROOT, 'client/src-tauri'), encoding: 'utf8', maxBuffer: 64 << 20 })
  if (r.status !== 0) throw new Error(`cargo metadata 실패 — --app-exe·--peers-exe를 준다\n${r.stderr}`)
  return JSON.parse(r.stdout).target_directory
}

/** 상대 엔진 프로세스: 줄 단위 JSON을 읽는다 */
function startPeers(exe, n) {
  const child = spawn(exe, ['--peers', String(n)], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let err = ''
  child.stderr.on('data', (d) => (err += d))
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const next = async (what) => {
    const { value, done } = await within(60_000, `상대 엔진: ${what}`, lines.next())
    if (done) throw new Error(`상대 엔진이 끝났다(${what}): ${err.slice(-500)}`)
    return JSON.parse(value)
  }
  return { pid: child.pid, say: (line) => child.stdin.write(`${line}\n`), next, kill: () => child.exitCode === null && child.kill() }
}

/** 보낸 기록에서 `overUs` 넘게 걸린 것만: `{ overUs, chunk: { n, fromUs, toUs, rows: [[seq, 시작 µs, 걸린 µs]] }, level: … }` */
export function slowSendRows(appChunks, appLevels, overUs = 20_000) {
  const pick = (log) => {
    const rows = log?.rows ?? []
    return { n: rows.length, fromUs: rows[0]?.[1] ?? null, toUs: rows.at(-1)?.[1] ?? null, rows: rows.filter((r) => r[2] >= overUs) }
  }
  return { overUs, chunk: pick(appChunks), level: pick(appLevels) }
}

/**
 * 저장소에 실리는 파일에 Windows 계정 이름이 들어가지 않게: 글(JSON이든 아니든) 안의 `…/Users/<이름>/…` · `/home/<이름>/…`의
 * 이름을 `<user>`로 바꾼다(역슬래시가 겹쳐 적힌 JSON 글도 그대로 맞는다).
 */
export function redactPaths(text) {
  return text.replace(/((?:[A-Za-z]:)?(?:\\+|\/)(?:Users|home)(?:\\+|\/))[^\\/"'\s<>]+/g, '$1<user>')
}
const writeRedacted = (file, text) => writeFileSync(file, redactPaths(text))

/** 지금 떠 있는, 이 스크립트가 띄운 것들을 끝내는 함수들(Ctrl+C·예외로 죽을 때 `killLive`가 부른다 — 동기 함수만) */
const live = new Set()
function killLive() {
  for (const f of [...live].reverse()) {
    try {
      f()
    } catch {
      // 이미 끝난 것
    }
  }
  live.clear()
}

async function runOne(spec, o, out, tag, chromium, display) {
  const run = { condition: spec.name, engines: spec.engines, window: spec.window, load: spec.load, half: spec.half, cdp: spec.cdp, repaint: spec.repaint, subscribe: spec.subscribe, keepMs: spec.keepMs, startedAt: new Date().toISOString() }
  const startedMs = Date.now()
  const cdpPort = spec.cdp ? await freePort(false) : null
  const udpPort = await freePort(true)
  const prefix = join(out, 'raw', tag)
  const cleanup = []
  // 프로세스·창: 평소에는 `finally`가, 스크립트가 죽을 때는 `killLive`가 끝낸다(이 스크립트가 띄운 것만, 핸들로)
  const track = (kill) => {
    live.add(kill)
    cleanup.push(() => {
      live.delete(kill)
      kill()
    })
  }
  const read = async (suffix, tries = 50) => {
    for (let i = 0; i < tries && !existsSync(prefix + suffix); i++) await sleep(100)
    return existsSync(prefix + suffix) ? JSON.parse(readFileSync(prefix + suffix, 'utf8')) : null
  }
  let pg = null
  let stage = '앱 띄우기'
  try {
    // 화면 전원 실험: 켜진 채로 시작한다(꺼져 있으면 깨우고 가라앉기를 기다린다)
    if (o.freeze?.how === 'display') {
      run.displayAtRunStart = (await display.ask('state')).text
    }
    const ctl = await startControl()
    cleanup.push(ctl.close)
    const pageJs = `${prefix}-page.js`
    writeFileSync(pageJs, PAGE_PROBE.replace('__CFG__', JSON.stringify({ base: ctl.base, query: PAGE_QUERY, config: ENGINE_CONFIG, seconds: o.seconds, warmupMs: WARMUP_MS, repaint: spec.repaint, subscribe: spec.subscribe, keepMs: spec.keepMs, listen: ['list', 'list-main', 'emit', 'emit-main', 'emit-main+browser'].includes(o.freeze?.target), slowMs: o.freeze?.ms ?? 0 })))
    const app = spawn(o.appExe, [], {
      stdio: 'ignore',
      env: {
        ...process.env,
        BAND_LEVEL_PROBE: '1',
        BAND_LEVEL_PROBE_PORT: String(udpPort),
        BAND_LEVEL_PROBE_OUT: prefix,
        BAND_LEVEL_PROBE_PAGE: pageJs,
        ...(o.stuckMs !== null ? { BAND_LEVEL_PROBE_STUCK_MS: String(o.stuckMs) } : {}),
        WEBVIEW2_USER_DATA_FOLDER: join(out, 'webview2-profile'),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${spec.cdp ? `--remote-debugging-port=${cdpPort} ` : ''}--autoplay-policy=no-user-gesture-required`,
      },
    })
    track(() => app.exitCode === null && app.kill())
    const exited = new Promise((_, fail) => app.once('exit', (code) => fail(new Error(`앱이 끝났다(끝 코드 ${code}, ${stage}) — 이미 떠 있는 Band 앱이 있으면 닫는다`))))
    exited.catch(() => undefined)
    const step = (path, ms, what) => Promise.race([ctl.next(path, ms, (stage = what)), exited])
    const peers = startPeers(o.peersExe, spec.engines - 1)
    track(peers.kill)
    const { peers: list } = await peers.next('descriptor')
    // 원격 디버깅을 붙여 두는 조건: 붙이기만 한다(페이지에 아무것도 보내지 않는다 — 기록기는 앱이 심는다)
    const attach = async () => {
      for (let i = 0; i < 12; i++) {
        const browser = await within(8000, 'CDP 붙기', chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`, { timeout: 5000 })).catch(() => null)
        if (browser) {
          cleanup.push(() => browser.close().catch(() => undefined))
          const context = browser.contexts()[0]
          return context.pages()[0] ?? (await context.waitForEvent('page', { timeout: 15_000 }))
        }
        await sleep(500)
      }
      throw new Error('앱의 WebView2에 붙지 못했다(약 100초)')
    }
    const attached = spec.cdp ? attach() : null
    attached?.catch(() => undefined)

    const started = await step('/started', 60_000, '엔진 시작(페이지의 기록기가 말을 걸지 않았다 — 측정용 앱을 `--tauri-config`의 TAURI_CONFIG로 빌드했는가)')
    peers.say(`app ${JSON.stringify(started.body.descriptor)}`)
    started.reply({ peers: list })
    await peers.next('연결')
    const connected = await step('/connected', 40_000, '연결')
    if (attached) pg = await within(120_000, 'CDP 붙기', Promise.race([attached, exited]))

    const win = setWindow(app.pid, spec.window)
    run.windowState = win
    if (spec.window === 'occ') {
      const cover = coverWindow(win.rect)
      track(() => cover.exitCode === null && cover.kill())
    }
    await sleep(5000) // 연결·화면이 가라앉은 뒤
    const pre0 = cpuTimes()
    await sleep(3000)
    const pre1 = cpuTimes()
    run.cpuBeforePct = (1 - (pre1.idle - pre0.idle) / (pre1.total - pre0.total)) * 100
    if (spec.load || spec.half) {
      // +half: 논리 프로세서 하나 걸러 하나에만(PC 전체 약 50%)
      const spinners = startSpinners(os.cpus().map((_, i) => i).filter((i) => spec.load || i % 2 === 0), { low: false, seconds: o.seconds + 150 })
      track(spinners.stop)
      run.loadProcesses = spinners.pids.length
      await sleep(2000)
    }
    const sys0 = cpuTimes()
    connected.reply()
    ;(await step('/subscribed', 30_000, '구독')).reply()
    // 앱·WebView2 프로세스의 CPU(구독 직후 ~ 기록을 받은 직후 — 재는 구간과 앞뒤 몇 초). 재지 못해도 실행은 계속한다
    const cpuAt = () => {
      try {
        return webviewCpuTimes(app.pid)
      } catch {
        return null
      }
    }
    const cpu0 = cpuAt()
    await sleep(Math.max(0, WARMUP_MS - (cpu0 ? Date.now() - cpu0.at : 0)))
    peers.say('measure')
    await peers.next('재기 시작')
    // 실험(`--poke`): 재는 구간 한가운데에서 하나를 한다
    let freezing = null
    if (o.freeze) {
      const { target, ms, how } = o.freeze
      const holdFile = `${prefix}-hold`
      const timer = setTimeout(() => {
        // hold: 측정용 앱이 한다(파일로 알린다 — 락 쥐기 · 메인 스레드 재우기 · emit)
        if (how === 'hold') {
          writeFileSync(holdFile, `${target}:${ms}`)
          freezing = Promise.resolve({})
        } else if (how === 'suspend') {
          // 브라우저 프로세스를 세운 동안 메인 스레드에서 emit: 세운 직후에 실험 파일을 쓴다
          const during = target === 'emit-main+browser' ? `Start-Sleep -Milliseconds 150; Set-Content -NoNewline -Path '${holdFile.replaceAll("'", "''")}' -Value 'emit-main:0';` : ''
          freezing = freezeWebview(app.pid, { target: target === 'emit-main+browser' ? 'browser' : target, ms }, during)
        } else if (how === 'display') {
          freezing = (async () => {
            const a = await display.ask('on')
            return { onAskedUnixMs: a.atUnixMs }
          })()
        } else if (how === 'winops') freezing = winOps(app.pid, ms, spec.window === 'vis')
        else if (how === 'cdp') freezing = cdpOps(pg, ms)
        freezing?.catch(() => undefined)
      }, o.seconds * 500)
      cleanup.push(() => clearTimeout(timer))
    }
    // 페이지가 스스로 seconds를 기다리고, 구독을 해제하고(안 돌아오면 60초 + engine_stats 10초), 기록을 보낸다
    let page
    let peerResult
    try {
      const result = await step('/result', o.seconds * 1000 + 60_000 + 10_000 + 30_000, '기록 받기')
      page = result.body
      // 상대 엔진의 마지막 표본을 **페이지에 답하기 전에** 받는다: 페이지는 답을 받자마자 앱 엔진을 멈추는데(`engine_stop`), 상대 쪽
      // 표본기는 끝내라는 말을 0.1초 안에 듣고 마지막 값을 읽는다. 전에는 답한 뒤에 끝내라고 해, 멈춘 앱의 소리 최대 0.1초(링크마다
      // 5 ms 프레임 약 20개)가 "상대가 은닉한 앱 소리"에 들었다(2027-01-01 — docs/overhaul/app-level-gap-pair-2027-01-01.md)
      if (!o.freeze) {
        peers.say('finish')
        peerResult = await peers.next('결과')
      }
      const cpu1 = cpuAt()
      if (cpu0 && cpu1) {
        const wallS = (cpu1.at - cpu0.at) / 1000
        run.webviewCpu = Object.fromEntries(['app', 'browser', 'renderer', 'gpu', 'other'].map((k) => [k, ((cpu1[k] - cpu0[k]) / wallS) * 100]))
      }
      result.reply()
    } catch (e) {
      // 페이지가 아무 말도 없다: 엔진 쪽 기록이 쓰였는지(= 구독은 엔진 안에서 풀렸는지), 원격 디버깅이 붙어 있으면 페이지가 답하는지 남긴다
      const wrote = existsSync(`${prefix}-levels.json`) ? '엔진 쪽 기록은 쓰였다' : '엔진 쪽 기록도 없다'
      const alive = pg ? await within(10_000, '페이지 응답', pg.evaluate(() => 1)).then(() => ' · 페이지는 CDP에 답한다', () => ' · 페이지는 CDP에도 답하지 않는다') : ''
      throw new Error(`${e.message} — ${wrote}${alive}`)
    }
    if (o.freeze) run.freeze = { ...o.freeze, atS: o.seconds / 2, ...(freezing ? await freezing.catch((e) => ({ error: String(e.message ?? e) })) : { error: '하기 전에 끝났다' }) }
    if (!peerResult) {
      peers.say('finish')
      peerResult = await peers.next('결과')
    }
    const sys1 = cpuTimes()
    run.systemCpuPct = (1 - (sys1.idle - sys0.idle) / (sys1.total - sys0.total)) * 100
    // 앱이 쓴 기록: 보낸 기록은 구독 해제 때, 감시 기록은 `-flush` 파일을 보면 쓴다
    const appLevels = spec.subscribe ? await read('-levels.json') : null
    const appChunks = spec.subscribe ? await read('-chunks.json') : null
    writeFileSync(`${prefix}-flush`, '')
    const appMain = await read('-main.json')
    if (appMain) {
      // 덤프는 파일 이름만 남긴다(전체 경로에는 계정 이름 · 임시 폴더가 든다). 저장소에 실리는 것은 이렇게 고친 것이다.
      for (const st of appMain.stuck ?? []) if (st.dump) st.dump = basename(st.dump)
      writeRedacted(`${prefix}-main.json`, JSON.stringify(appMain))
    }
    // 20 ms 넘게 걸린 보내기만 따로(작다) — 보낸 기록 전체(`-chunks.json` · `-levels.json`)를 싣지 않아도
    // `probe-stall/send-vs-probe.mjs`가 감시 기록과 맞춰 볼 수 있게
    if (appChunks || appLevels) writeFileSync(`${prefix}-slow-sends.json`, JSON.stringify(slowSendRows(appChunks, appLevels)))
    writeFileSync(`${prefix}.json`, JSON.stringify({ tag, condition: spec.name, page: { ...page, stats: undefined, tick: undefined }, tickGapsOver50: (page.tick ?? []).flatMap((t, i, a) => (i && t - a[i - 1] > 50 ? [[a[i - 1], t]] : [])), peers: peerResult }))
    run.result = analyze({ page, appLevels, appChunks, appMain, peers: peerResult })
    // 이 실행 동안의 화면 전원 · 최신 대기 이벤트(시스템 이벤트 로그 — 로그에 적히기를 잠깐 기다린다)
    await sleep(1500)
    run.displayEvents = await display.events(startedMs, Date.now()).catch((e) => {
      run.displayEventsError = String(e.message ?? e)
      return []
    })
    for (const k of ['slowSends', 'frameStalls', 'levelGaps']) run.result.timeline[k] = matchDisplay(run.result.timeline[k], run.displayEvents)
    if (spec.subscribe && !appLevels) run.error = '앱 쪽 기록 없음(level-probe 피처로 빌드한 앱인가)'
    else if (page.unsubscribeTimedOut) run.error = `구독 해제가 60초 안에 돌아오지 않았다 — 페이지는 살아 있다(이 기록을 보냈다), 그 뒤 engine_stats는 ${page.statsAfterUnsubscribeMs === null ? '10초 안에 안 돌아왔다' : `${Math.round(page.statsAfterUnsubscribeMs)} ms에 돌아왔다`}`
  } catch (e) {
    run.error = String(e.message ?? e).split('\n')[0]
  } finally {
    for (const f of cleanup.reverse()) await Promise.resolve().then(f).catch(() => undefined)
    for (const suffix of ['-flush', '-page.js', '-hold']) rmSync(prefix + suffix, { force: true })
  }
  return run
}

async function main(o) {
  const specs = Object.fromEntries(o.conditions.map((c) => [c, conditionSpec(c)]))
  console.log(`계획: 라운드 ${o.rounds} × 조건 ${o.conditions.join(',')} — 실행 ${o.rounds * o.conditions.length}번, 약 ${Math.round((o.rounds * o.conditions.length * (o.seconds + 35 + o.cooldownS)) / 60)}분`)
  for (let r = 0; r < o.rounds; r++) console.log(`  라운드 ${r + 1}: ${roundOrder(o.conditions, r).join(' → ')}`)
  if (o.dryRun) return
  if (process.platform !== 'win32') throw new Error('Windows에서만 돈다(WebView2 · 창 상태)')
  const exe = (name) => join(defaultTargetDir(), 'release', name)
  o.appExe ??= exe('examples/level_probe_app.exe')
  o.peersExe ??= exe('examples/app_mesh_peers.exe')
  for (const p of [o.appExe, o.peersExe]) if (!existsSync(p)) throw new Error(`실행 파일이 없다: ${p} — 이 파일 머리의 빌드 명령을 본다`)
  const out = o.out ?? resolve(`app-level-gap-${new Date().toISOString().replace(/[:.]/g, '-')}`)
  mkdirSync(join(out, 'raw'), { recursive: true })
  const { chromium } = createRequire(pathToFileURL(join(ROOT, 'client/package.json')))('@playwright/test')
  const env = { startedAt: new Date().toISOString(), cpu: os.cpus()[0]?.model ?? '?', logicalCpus: os.cpus().length, os: `${os.type()} ${os.release()}`, seconds: o.seconds, appExe: o.appExe }
  writeRedacted(join(out, 'env.json'), JSON.stringify(env, null, 2))
  // Ctrl+C·종료 신호·잡지 못한 예외: 띄운 앱·상대 엔진·덮는 창·부하 프로세스를 끝내고 나간다(#392 리뷰 M6)
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'])
    process.on(sig, () => {
      killLive()
      process.exit(130)
    })
  process.on('exit', killLive)
  const display = startDisplayHelper()
  live.add(display.kill)
  const displayAtStart = (await display.ask('state')).text
  env.displayAtStart = displayAtStart
  if (o.powerRequest) await display.ask(`req ${o.powerRequest}`)
  env.powerRequest = o.powerRequest
  let bg = null
  if (o.bg) {
    bg = startBackground(o.bg)
    live.add(bg.stop)
    env.bg = o.bg
  }
  if (o.freeze) env.poke = o.freeze
  writeRedacted(join(out, 'env.json'), JSON.stringify(env, null, 2))
  const runs = []
  for (let r = 0; r < o.rounds; r++) {
    for (const cond of roundOrder(o.conditions, r)) {
      const tag = `r${r + 1}-${cond}`
      // 실행 하나가 끝없이 서지 않게(정리까지 포함한 상한)
      const run = { round: r, ...(await within((o.seconds + 420) * 1000, '실행', runOne(specs[cond], o, out, tag, chromium, display)).catch((e) => {
        killLive()
        return { condition: cond, ...specs[cond], name: undefined, startedAt: new Date().toISOString(), error: String(e.message ?? e) }
      })) }
      runs.push(run)
      appendFileSync(join(out, 'runs.jsonl'), redactPaths(`${JSON.stringify(run)}\n`))
      writeFileSync(join(out, 'results.md'), renderMarkdown(runs, o.conditions))
      const f = flatten(run)
      console.log(run.result ? `${tag}: JS 간격 p99 ${f.jsGapP99Ms} 최대 ${f.jsGapMaxMs}ms(200 넘음 ${f.jsOver200} · 500 넘음 ${f.jsOver500}) · 엔진 쪽 최대 ${f.engGapMaxMs}ms · 더한 지연 p99 ${f.pathExtraP99Ms} 최대 ${f.pathExtraMaxMs}ms · 프레임 ${f.rafFps}/초 간격 최대 ${f.rafGapMaxMs}ms · 타이머 최대 ${f.timerGapMaxMs}ms · 메인 밀림 ${f.appMainSlow}(${f.appMainSlowMaxMs}ms) · 락 최대 ${f.listLockMaxMs}ms · 청크 send 최대 ${f.chunkSendMaxMs}ms · PostMessage 최대 ${f.postMsgMaxMs}ms · 안 돌아온 보내기 ${f.stuckSends} · 화면 전원 이벤트 ${f.displayEvents}(느린 보내기 ${f.slowSends} 중 ${f.slowSendsNearDisplay} · 프레임 멈춤 ${f.frameStalls} 중 ${f.frameStallsNearDisplay}이 그 10초 안) · 은닉 ${f.appConcealedFrames} · 콜백 늦음 p99 ${f.appCallbackLateP99Us}µs · 멈춤 ${f.stalls} · ${f.visibility} · PC ${f.systemCpuPct}%${run.error ? ` · ${run.error}` : ''}` : `${tag}: 재지 못함 — ${run.error}`)
      await sleep(o.cooldownS * 1000)
    }
  }
  if (bg) {
    env.bgRuns = bg.runs()
    bg.stop()
    live.delete(bg.stop)
  }
  // 화면 전원 실험을 했으면 화면을 켜 두고 끝낸다(꺼진 채로 두지 않는다)
  if (o.freeze?.how === 'display') {
    if ((await display.ask('state').catch(() => ({ text: '?' }))).text !== 'on') await display.ask('on').catch(() => undefined)
    await sleep(3000)
    env.displayAtEnd = (await display.ask('state').catch(() => ({ text: '?' }))).text
  }
  env.finishedAt = new Date().toISOString()
  writeRedacted(join(out, 'env.json'), JSON.stringify(env, null, 2))
  display.kill()
  live.delete(display.kill)
  // WebView2 프로필(실행마다 다시 쓴다)은 결과가 아니다 — 지운다
  rmSync(join(out, 'webview2-profile'), { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  console.log(`\n${renderMarkdown(runs, o.conditions)}\n결과: ${out}`)
}

/** 결과 폴더들의 runs.jsonl → CSV 하나(`set` = 폴더 이름) */
function writeCsv(file, dirs) {
  const rows = dirs.flatMap((dir) => readFileSync(join(dir, 'runs.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => flatten({ set: dir.split(/[\\/]/).at(-1), ...JSON.parse(l) })))
  writeFileSync(file, toCsv(rows))
  console.log(`${file}: ${rows.length}실행`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (e) {
    console.error(e.message)
    process.exit(2)
  }
  if (opts.tauriConfig) console.log(tauriConfig())
  else if (opts.csv) writeCsv(opts.csv, opts.csvDirs)
  else
    main(opts).catch((e) => {
      console.error(e)
      process.exit(1)
    })
}
