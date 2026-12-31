#!/usr/bin/env node
// interleaved.mjs가 쓴 runs.jsonl을 조건별로 요약한다: 멈춘 실행 수와 정확 이항 95% 구간(Clopper–Pearson),
// 조건 사이의 Fisher 정확 검정, 멈춘 실행·바깥 증인이 적은 실행의 줄, 시간대별 PC 전체 CPU.
//   node scripts/probe-stall/interleaved-stats.mjs docs/overhaul/probe-stall-2026-12-31-data/runs.jsonl
import fs from 'node:fs';

const rows = fs.readFileSync(process.argv[2], 'utf8').trim().split('\n').map(JSON.parse);
const kst = (s) => new Date(new Date(s).getTime() + 9 * 3600e3).toISOString().slice(11, 19);
const med = (v) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
const logFact = (n) => { let s = 0; for (let i = 2; i <= n; i++) s += Math.log(i); return s; };
const choose = (n, k) => Math.exp(logFact(n) - logFact(k) - logFact(n - k));
const binomCdf = (k, n, p) => { let s = 0; for (let i = 0; i <= k; i++) s += choose(n, i) * p ** i * (1 - p) ** (n - i); return s; };

/** 정확 이항 95% 구간(Clopper–Pearson). */
export function clopperPearson(k, n) {
  const solve = (f) => { let lo = 0, hi = 1; for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (f(m)) lo = m; else hi = m; } return lo; };
  return [k === 0 ? 0 : solve((p) => 1 - binomCdf(k - 1, n, p) < 0.025), k === n ? 1 : solve((p) => binomCdf(k, n, p) > 0.025)];
}

/** Fisher 정확 검정(양쪽: 본 표보다 확률이 크지 않은 표의 합, 한쪽: 첫 조건이 이만큼 이상). */
export function fisher(a, n1, b, n2) {
  const K = a + b, N = n1 + n2;
  const h = (x) => choose(n1, x) * choose(n2, K - x) / choose(N, K);
  let two = 0, ge = 0;
  for (let x = Math.max(0, K - n2); x <= Math.min(K, n1); x++) { if (h(x) <= h(a) * (1 + 1e-9)) two += h(x); if (x >= a) ge += h(x); }
  return { two, oneSided: ge };
}

// 소리에 닿는 멈춤: 감시 스레드만의 사건(watchOnly)은 뺀다. 장치 스레드가 20 ms 넘게 늦게 깬 실행은 따로 센다.
const real = (r) => r.incidents.filter((i) => i.cause !== 'watchOnly');
const arms = new Map();
for (const r of rows) {
  const a = arms.get(r.arm) ?? arms.set(r.arm, { n: 0, labelled: 0, devStall: 0, wake20: 0, beat: 0, watchOnly: 0, goalConceal: 0, goalGap: 0, late: [], conc: [], buf: [], sys: [], first: r.startedAt, last: r.endedAt }).get(r.arm);
  a.n++; a.last = r.endedAt;
  if (real(r).length) a.labelled++;
  if (real(r).length && r.stallMax.deviceWake >= 100000) a.devStall++;
  if (r.stallMax.deviceWake > 20000) a.wake20++;
  if (r.outsideBeats.length) a.beat++;
  if (r.incidents.some((i) => i.cause === 'watchOnly')) a.watchOnly++;
  if (r.concealPct > 0.1) a.goalConceal++;
  if (r.gapMax > 500) a.goalGap++;
  a.late.push(r.lateMaxUs / 1000); a.conc.push(r.concealPct); a.buf.push(r.bufP50); a.sys.push(r.systemCpuPct);
}
const pct = (x) => (100 * x).toFixed(2) + '%';
console.log('조건 | 시각(KST) | 실행 | 장치 스레드가 0.1초 넘게 멈춘 실행(95% 구간) | 감시기가 watchOnly 아닌 사건을 적은 실행 | 20ms 넘게 늦게 깬 실행 | 바깥 증인이 적은 실행 | watchOnly 사건이 있는 실행 | 콜백 늦음 최대 가운데·최대 ms | 은닉률 가운데·최대 % | GOAL 넘음(은닉·레벨) | 버퍼 p50 가운데 ms | PC CPU 가운데·최대 %');
for (const [k, a] of arms) {
  const ci = clopperPearson(a.devStall, a.n).map(pct).join('~');
  console.log(`${k} | ${kst(a.first)}~${kst(a.last)} | ${a.n} | ${a.devStall} (${ci}) | ${a.labelled} | ${a.wake20} | ${a.beat} | ${a.watchOnly} | ${med(a.late).toFixed(1)}·${Math.max(...a.late).toFixed(1)} | ${med(a.conc).toFixed(4)}·${Math.max(...a.conc).toFixed(4)} | ${a.goalConceal}·${a.goalGap} | ${med(a.buf).toFixed(2)} | ${med(a.sys)}·${Math.max(...a.sys)}`);
}
const names = [...arms.keys()];
for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
  const [x, y] = [arms.get(names[i]), arms.get(names[j])];
  const f = fisher(x.devStall, x.n, y.devStall, y.n);
  console.log(`Fisher ${names[i]} ${x.devStall}/${x.n} 대 ${names[j]} ${y.devStall}/${y.n}: 양쪽 p=${f.two.toFixed(4)}, 한쪽 p=${f.oneSided.toFixed(4)}`);
}
console.log('\n사건·바깥 증인이 있는 실행:');
for (const r of rows) {
  if (!r.incidents.length && !r.outsideBeats.length) continue;
  const inc = r.incidents.map((i) => `${i.cause}/${i.side} ${i.maxLenMs.toFixed(0)}ms@${i.startS.toFixed(1)}s${i.os.length ? ` (프로세스 CPU ${Math.max(...i.os.map((o) => o.processCpuPct))}%, 유휴 최소 ${Math.min(...i.os.map((o) => o.idleMinPct))}%, 폴트 ${Math.max(...i.os.map((o) => o.pageFaults))})` : ''}`);
  console.log(`${r.tag} ${kst(r.startedAt)} PC CPU ${r.systemCpuPct}% 장치 늦게 깸 ${(r.stallMax.deviceWake / 1000).toFixed(1)}ms 콜백 실행 ${(r.stallMax.callbackExec / 1000).toFixed(1)}ms 은닉 ${r.concealPct.toFixed(4)}% 레벨 간격 ${r.gapMax.toFixed(0)}ms | ${inc.join('; ') || '-'} | 바깥 증인 ${r.outsideBeats.map((b) => b.gapMs + 'ms').join(',') || '-'}`);
}
console.log('\n시간대(KST)별 PC 전체 CPU:');
const hours = new Map();
for (const r of rows) { const h = kst(r.startedAt).slice(0, 2); hours.set(h, [...(hours.get(h) ?? []), r.systemCpuPct]); }
for (const [h, v] of [...hours].sort()) console.log(`${h}시 실행 ${v.length} 가운데 ${med(v)}% 최대 ${Math.max(...v)}%`);
