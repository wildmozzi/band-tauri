// 멈춤 재현(둘째 밤): 조건들을 **같은 길로 띄워** 엄격히 번갈아 돌린다. 모든 조건이 `cmd /c start /affinity <마스크> /wait /b <프로브>`를
// 거친다 — 묶지 않은 조건은 모든 논리 프로세서를 켠 마스크다. 이 스크립트(프로브의 부모, 묶지 않음)의 10 ms 타이머가 바깥 증인이다.
//
// node interleaved.mjs --exe <ui_load_probe.exe> --out <dir> --rounds 60 --arms "pinned=f;free=all;spin=f,--stall-spin,every2"
//   조건 = 이름=마스크(16진, all = 전부)[,프로브 인자…][,everyN — N라운드마다 한 번]
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import os from 'node:os'

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d }
const exe = arg('--exe'), out = arg('--out'), rounds = Number(arg('--rounds', '60')), seconds = arg('--seconds', '120')
const allMask = (2n ** BigInt(os.cpus().length) - 1n).toString(16)
const arms = arg('--arms', 'pinned=f;free=all').split(';').map((a) => {
  const [head, ...rest] = a.split(',')
  const [name, mask] = head.split('=')
  const every = Number(rest.find((x) => x.startsWith('every'))?.slice(5) ?? 1)
  return { name, mask: mask === 'all' ? allMask : mask, extra: rest.filter((x) => !x.startsWith('every')), every }
})
mkdirSync(out, { recursive: true })

const cpuNow = () => os.cpus().reduce((a, c) => { const t = Object.values(c.times).reduce((x, y) => x + y, 0); return { busy: a.busy + t - c.times.idle, all: a.all + t } }, { busy: 0, all: 0 })
// 바깥 증인: 이 프로세스의 타이머가 100 ms 넘게 비면 적는다
const beats = []
let last = performance.now()
setInterval(() => { const now = performance.now(); if (now - last >= 100) beats.push({ endUnixMs: Date.now(), gapMs: Math.round(now - last) }); last = now }, 10)
const run = (cmd, args) => new Promise((done) => { const c = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }); let err = ''; c.stderr.on('data', (d) => (err += d)); c.on('exit', (code) => done({ code, err })) })
const sleep = (ms) => new Promise((d) => setTimeout(d, ms))

for (let r = 1; r <= rounds; r++) {
  for (const arm of arms) {
    if (r % arm.every !== 0) continue
    const tag = `${arm.name}-${String(r).padStart(3, '0')}`
    const file = join(out, `${tag}.json`)
    if (existsSync(file)) continue
    await sleep(3000)
    const b0 = beats.length, startedAt = new Date().toISOString(), c0 = cpuNow()
    const { code, err } = await run('cmd', ['/c', 'start', '/affinity', arm.mask, '/wait', '/b', exe, '--seconds', seconds, '--label', tag, '--out', file, ...arm.extra])
    const endedAt = new Date().toISOString(), c1 = cpuNow()
    let j = null
    try { j = JSON.parse(readFileSync(file, 'utf8')) } catch { /* 실패한 실행 */ }
    const row = {
      tag, arm: arm.name, mask: arm.mask, round: r, startedAt, endedAt, code,
      systemCpuPct: Math.round((c1.busy - c0.busy) / (c1.all - c0.all) * 1000) / 10,
      lateMaxUs: j?.callback.latenessUs.max, xruns: j?.xruns, concealPct: j?.conceal.allPct, concealed: j?.conceal.concealedFrames, bufP50: j?.bufferMs.p50, bufMax: j?.bufferMs.max,
      wakeMaxUs: j?.workerWake.maxUs, gapMax: j?.levels.gapMsMax, stallMax: j?.stall.maxUs,
      incidents: j?.stall.incidents.map((i) => ({ startS: i.startS, startUnixMs: Math.round(i.startUnixMs), maxLenMs: i.maxLenMs, cause: i.cause, side: i.side, n: i.stalls.length, os: i.os.map((o) => ({ gapMs: o.gapMs, processCpuPct: o.processCpuPct, idleMinPct: o.idlePctPerCpu.length ? Math.min(...o.idlePctPerCpu) : null, pageFaults: o.pageFaults })) })),
      outsideBeats: beats.slice(b0),
    }
    appendFileSync(join(out, 'runs.jsonl'), JSON.stringify(row) + '\n')
    console.log(`${tag} ${startedAt} late ${(row.lateMaxUs / 1000).toFixed(1)}ms xrun ${row.xruns} conceal ${row.concealPct?.toFixed(4)} gap ${row.gapMax?.toFixed(0)} incidents ${row.incidents?.map((i) => `${i.cause}/${i.side}/${Math.round(i.maxLenMs)}`).join(' ') || 0} beats ${row.outsideBeats.length}${code ? ' EXIT ' + code + ' ' + err.slice(-200) : ''}`)
    if (row.incidents?.some((i) => i.cause !== 'watchOnly') || row.outsideBeats.length) {
      // 사건이 있으면 그 실행의 `stall` 절과 그 구간의 Windows 이벤트 로그를 남긴다
      appendFileSync(join(out, 'stalled-runs.jsonl'), JSON.stringify({ tag, stall: j?.stall, callback: j?.callback, conceal: j?.conceal, bufferMs: j?.bufferMs, levels: j?.levels, xruns: j?.xruns, workerWake: j?.workerWake }) + '\n')
      const ps = `$s=[datetime]'${startedAt}'; $e=(Get-Date); foreach($l in 'System','Application','Microsoft-Windows-Windows Defender/Operational','Microsoft-Windows-Kernel-Power/Thermal-Operational','Microsoft-Windows-WindowsUpdateClient/Operational','Microsoft-Windows-Diagnostics-Performance/Operational'){ try { Get-WinEvent -FilterHashtable @{LogName=$l;StartTime=$s.AddSeconds(-60);EndTime=$e} -ErrorAction Stop | ForEach-Object { '{0:o}|{1}|{2}|{3}' -f $_.TimeCreated,$l,$_.ProviderName,$_.Id } } catch {} }`
      const res = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true })
      writeFileSync(join(out, `${tag}-events.txt`), res.stdout ?? '')
    }
  }
}
console.log('done')
process.exit(0)
