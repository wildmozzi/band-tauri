#!/usr/bin/env node
// ui-audio-proof.mjs가 남긴 결과 폴더 여러 개(results.json)를 실행 한 줄짜리 CSV 하나로 모은다.
// docs/overhaul/ui-audio-contention-2026-12-30-runs.csv를 만든 스크립트다.
//
//   node scripts/ui-audio-proof-csv.mjs <out.csv> <결과 폴더> [<결과 폴더> ...]
//
// 묶음 이름(set 열)은 폴더 이름이다. 준 순서대로 쓴다.
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { METRICS, flatten, stallIncidents } from './ui-audio-proof.mjs'

const WITNESS = ['mmcss', 'timeCritical', 'normal', 'mmcssSpin']
// 멈춤 칸은 뒤에 따로 붙인다(앞 칸의 자리를 옛 CSV와 같게 둔다)
const M = METRICS.filter(([k]) => !k.startsWith('dev') && !k.startsWith('stall'))
const num = (v, d) => (v == null ? '' : String(Number(Number(v).toFixed(d === 4 ? 5 : d))))
/** 우선순위 표본 `{값: 횟수}` → "17" 또는 "15|17"(본 값들). */
const prioKeys = (o) => Object.keys(o ?? {}).sort().join('|')

export const HEADER = [
  'set', 'engines', 'cpusAllowed', 'witness', 'round', 'condition', 'startedAtUtc', ...M.map(([k]) => k),
  'bufferMaxMs', 'pagesMovingVisible', 'pages', 'pagesStepped', 'drawnSize', 'browserPriorities', 'keepAwakeProcs',
  'coreBusyPct', 'coreDpcPct', 'coreIrqPct', 'coreParkedBeforeAfter', 'callbackPrioritySamples',
  ...WITNESS.flatMap((k) => [`w_${k}_p50Us`, `w_${k}_p99Us`, `w_${k}_maxUs`, `w_${k}_over1ms`]),
  'concealedFrames', 'levelGapMaxAtS', 'levelGapsOver200ms', 'levelGapsOver500ms', 'bgLoadProcs',
  ...WITNESS.map((k) => `w_${k}_priority`),
  'sampleRate', 'tapPriority', 'tapThreadOsPriority', 'levelBundles', 'mixChunks', 'expectedMixChunks', 'xrunTicks', 'lateAfterTapChunkMs',
  'stallIncidents', 'stallMaxMs', 'stallKinds', 'stallDeviceWakeMaxUs', 'stallCallbackExecMaxUs',
]

/** 실행 하나 → CSV 한 줄(칸 배열). */
export function row(set, results, r) {
  const f = flatten(r), p = r.load?.pages, oc = r.osCounters ? Object.values(r.osCounters) : null, w = r.mesh.witness, lv = r.mesh.levels, ev = r.mesh.events
  const cbPrio = [...new Set(r.mesh.threadPriority?.callbackThreadPrioritySamples?.flatMap((o) => Object.keys(o ?? {})) ?? [])].join('|')
  return [
    set, results.opts.engines, results.env.affinityCpus?.length ?? results.env.logicalCpus, results.opts.witness ? 1 : 0, r.round + 1, r.condition, r.startedAt,
    ...M.map(([k, , d]) => num(f[k], d)), num(r.mesh.bufferMs.max, 1),
    p ? p.filter((x) => x.moving && x.visible).length : '', p ? p.length : '', p ? p.filter((x) => x.stepped).length : '',
    p ? [...new Set(p.map((x) => `${x.width}x${x.height}@${x.dpr}`))].join(' ') : '',
    r.load?.priority ? Object.entries(r.load.priority).sort().map(([k, v]) => `${k}:${v}`).join(' ') : '', r.keepAwake ?? '',
    oc ? oc.map((c) => c.busyPct).join(' ') : '', oc ? oc.map((c) => c.dpcPct).join(' ') : '', oc ? oc.map((c) => c.irqPct).join(' ') : '', oc ? oc.map((c) => c.parked.join('')).join(' ') : '', cbPrio,
    ...WITNESS.flatMap((k) => (w?.[k] ? [w[k].latenessUs.p50, w[k].latenessUs.p99, w[k].latenessUs.max, w[k].lateOver1ms] : ['', '', '', ''])),
    r.mesh.conceal.concealedFrames ?? '', lv.gapMaxAtS == null ? '' : num(lv.gapMaxAtS, 1), lv.gapsOver200ms ?? '', lv.gapsOver500ms ?? '', r.bgLoad ?? '',
    ...WITNESS.map((k) => (w?.[k] ? prioKeys(w[k].priority) : '')),
    // 믹스 탭 스레드 높이와 사건 시각(#389부터 프로브가 남긴다 — 그 전 결과에서는 빈 칸).
    // xrunTicks: "초:엔진:건수"들, lateAfterTapChunkMs: 1ms 넘게 늦은 콜백이 직전 탭 조각 뒤 몇 ms에 났는지(1ms 칸 20개 + 그 뒤).
    ev?.sampleRate ?? '', lv.tapPriority ?? '', lv.tapThreadOsPriority ?? '', lv.bundles ?? '', lv.mixChunks ?? '', lv.expectedMixChunks ?? '',
    ev ? ev.xrunTicks.map((t) => t.join(':')).join(' ') : '', ev ? ev.lateAfterTapChunkMs.join(' ') : '',
    // 멈춤 사건(#390부터 — 그 전 결과에서는 빈 칸). stallKinds: "모양/쪽"들(쪽: engine · idleSystem · unknown).
    f.stallIncidents ?? '', f.stallMaxMs == null ? '' : num(f.stallMaxMs, 0), stallIncidents(r.mesh)?.map((i) => `${i.cause}/${i.side}`).join(' ') ?? '',
    r.mesh.stall?.maxUs.deviceWake ?? '', r.mesh.stall?.maxUs.callbackExec ?? '',
  ]
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [out, ...dirs] = process.argv.slice(2)
  if (!out || dirs.length === 0) {
    console.error('쓰는 법: node scripts/ui-audio-proof-csv.mjs <out.csv> <결과 폴더> [<결과 폴더> ...]')
    process.exit(2)
  }
  const rows = [HEADER.join(',')]
  for (const dir of dirs) {
    const results = JSON.parse(readFileSync(resolve(dir, 'results.json'), 'utf8'))
    for (const r of results.runs) rows.push(row(basename(resolve(dir)), results, r).join(','))
  }
  writeFileSync(out, `${rows.join('\n')}\n`)
  console.log(`${rows.length - 1}줄 → ${out}`)
}
