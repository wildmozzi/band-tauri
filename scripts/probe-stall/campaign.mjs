// 멈춤 재현 캠페인: 프로브를 조건 없이(화면·부하 없음) N번 돌리고, 이 스크립트(다른 프로세스)의 10 ms 박동 간격을 바깥 증인으로 적는다.
// node campaign.mjs --arm pinned --mask 15 --runs 60 --out dir [--heat 100] [--extra "--stall-spin"]
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import os from 'node:os'
const cpuNow = () => os.cpus().reduce((a, c) => { const t = Object.values(c.times).reduce((x, y) => x + y, 0); return { busy: a.busy + t - c.times.idle, all: a.all + t } }, { busy: 0, all: 0 })
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d }
const arm = arg('--arm', 'arm'), mask = Number(arg('--mask', '0')), runs = Number(arg('--runs', '60')), out = arg('--out'), heat = Number(arg('--heat', '0')), seconds = arg('--seconds', '120'), extra = arg('--extra', '').split(' ').filter(Boolean)
const exe = arg('--exe')
mkdirSync(out, { recursive: true })
// 바깥 증인: 이 프로세스의 타이머가 100 ms 넘게 비면 적는다
const beats = []
let last = performance.now()
setInterval(() => { const now = performance.now(); if (now - last >= 100) beats.push({ endUnixMs: Date.now(), gapMs: Math.round(now - last) }); last = now }, 10)
const cpus = []; for (let i = 0; i < 53; i++) if (Math.floor(mask / 2 ** i) % 2 === 1) cpus.push(i)
const run = (cmd, args) => new Promise((done) => { const c = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }); let err = ''; c.stderr.on('data', (d) => (err += d)); c.on('exit', (code) => done({ code, err })) })
const pinned = (m, cmd, args) => (m ? ['cmd', ['/c', 'start', '/affinity', m.toString(16), '/wait', '/b', cmd, ...args]] : [cmd, args])
const SPIN = 'const end=Date.now()+Number(process.argv[1])*1000;while(Date.now()<end){}'
const sleep = (ms) => new Promise((d) => setTimeout(d, ms))
for (let r = 1; r <= runs; r++) {
  const tag = `${arm}-${String(r).padStart(3, '0')}`
  const file = join(out, `${tag}.json`)
  if (existsSync(file)) continue
  if (heat > 0) {
    // 앞 조건의 열: 묶인 코어마다(묶지 않았으면 4개) 보통 우선순위로 헛도는 프로세스
    const cores = cpus.length ? cpus : [0, 1, 2, 3]
    await Promise.all(cores.map((c) => run(...pinned(2 ** c, 'node.exe', [new URL('./spin.js', import.meta.url).pathname.slice(1), String(heat)]))))
    await sleep(12_000)
  } else await sleep(3000)
  const b0 = beats.length, startedAt = new Date().toISOString(), c0 = cpuNow()
  const { code, err } = await run(...pinned(mask, exe, ['--seconds', seconds, '--label', tag, '--out', file, ...extra]))
  let j = null
  try { j = JSON.parse(readFileSync(file, 'utf8')) } catch { /* 실패한 실행 */ }
  const c1 = cpuNow()
  const row = { tag, arm, startedAt, code, systemCpuPct: Math.round((c1.busy - c0.busy) / (c1.all - c0.all) * 1000) / 10, lateMaxUs: j?.callback.latenessUs.max, xruns: j?.xruns, concealPct: j?.conceal.allPct, concealed: j?.conceal.concealedFrames, bufMax: j?.bufferMs.max, wakeMaxUs: j?.workerWake.maxUs, gapMax: j?.levels.gapMsMax, stallMax: j?.stall.maxUs, incidents: j?.stall.incidents.map((i) => ({ startS: i.startS, maxLenMs: i.maxLenMs, cause: i.cause, n: i.stalls.length })), outsideBeats: beats.slice(b0) }
  appendFileSync(join(out, 'runs.jsonl'), JSON.stringify(row) + '\n')
  console.log(`${tag} late ${(row.lateMaxUs / 1000).toFixed(1)}ms xrun ${row.xruns} conceal ${row.concealPct?.toFixed(4)} gap ${row.gapMax?.toFixed(0)} incidents ${row.incidents?.length} beats ${row.outsideBeats.length}${code ? ' EXIT ' + code + ' ' + err.slice(-200) : ''}`)
  if (row.incidents?.length || row.outsideBeats.length) {
    // 사건이 있으면 그 실행 구간의 Windows 이벤트 로그를 남긴다
    const ps = `$s=[datetime]'${startedAt}'; $e=(Get-Date); foreach($l in 'System','Application','Microsoft-Windows-Windows Defender/Operational','Microsoft-Windows-Kernel-Power/Thermal-Operational','Microsoft-Windows-WindowsUpdateClient/Operational','Microsoft-Windows-Diagnostics-Performance/Operational'){ try { Get-WinEvent -FilterHashtable @{LogName=$l;StartTime=$s.AddSeconds(-60);EndTime=$e} -ErrorAction Stop | ForEach-Object { '{0:o}|{1}|{2}|{3}|{4}' -f $_.TimeCreated,$l,$_.ProviderName,$_.Id,(($_.Message -replace '\\s+',' ')) } } catch {} }`
    const res = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true })
    writeFileSync(join(out, `${tag}-events.txt`), res.stdout ?? '')
  }
}
console.log('done', arm)
process.exit(0)
