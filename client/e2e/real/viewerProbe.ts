/**
 * 관람자 페이지 안의 측정기(real-viewer.e2e.ts). 앱 코드를 바꾸지 않고 페이지에 심는다(`addInitScript`):
 * - 앱이 만든 RTCPeerConnection을 모아 둔다 → `getStats`로 받은 소리 패킷 수를 읽는다.
 * - 받은 소리 트랙에 **시험 전용 AnalyserNode**를 건다(앱의 재생 그래프와 따로) → 시간 영역 RMS와 가장 센 주파수.
 * - 5 ms마다 그 RMS와 연주자 카드의 레벨 막대 길이를 같은 시계(`performance.now()`)로 적는다 → 막대와 소리의 시간 맞음.
 * 막대 길이는 화면이 그리는 값 그대로다(막대를 가리는 창의 `translateX(-N%)` — performer-levels.e2e.ts와 같은 읽기).
 */
import type { Page } from '@playwright/test'

interface ProbeSample {
  /** performance.now() ms */
  t: number
  /** 시험 전용 분석기의 최근 약 10 ms 창 RMS(0..1) */
  rms: number
}

interface BarEvent {
  t: number
  /** 카드의 글자(연주자 이름·악기) */
  card: string
  /** 막대 길이 0..100, 막대가 없으면 null */
  length: number | null
}

interface ProbeWindow {
  __e2eProbe: {
    pcs: RTCPeerConnection[]
    channels: { pc: number; label: string; messages: number; lastAt: number; lastBytes: string }[]
    samples: ProbeSample[]
    bars: BarEvent[]
    analyser: AnalyserNode | null
    spectrum: AnalyserNode | null
    /** 앱이 만든 AudioContext(재생용) — 출력 지연을 읽는다 */
    appContexts: AudioContext[]
    probeContext: AudioContext | null
  }
}

export async function installViewerProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (typeof RTCPeerConnection === 'undefined') return
    const probe: ProbeWindow['__e2eProbe'] = { pcs: [], channels: [], samples: [], bars: [], analyser: null, spectrum: null, appContexts: [], probeContext: null }
    ;(window as unknown as ProbeWindow).__e2eProbe = probe

    const NativeContext = window.AudioContext
    let making = false
    window.AudioContext = new Proxy(NativeContext, {
      construct(target, args: ConstructorParameters<typeof AudioContext>) {
        const ctx = new target(...args)
        if (!making) probe.appContexts.push(ctx)
        return ctx
      },
    })

    const attach = (track: MediaStreamTrack) => {
      if (track.kind !== 'audio') return
      // 연결이 바뀌면(다시 들어옴·방송 다시 시작) 새 트랙으로 갈아 끼운다
      making = true
      const ctx = probe.probeContext ?? new NativeContext({ sampleRate: 48000 })
      making = false
      probe.probeContext = ctx
      void ctx.resume().catch(() => {})
      const source = ctx.createMediaStreamSource(new MediaStream([track]))
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 512
      const spectrum = ctx.createAnalyser()
      spectrum.fftSize = 8192
      spectrum.smoothingTimeConstant = 0
      const silent = ctx.createGain()
      silent.gain.value = 0
      source.connect(analyser)
      source.connect(spectrum)
      // 끝이 출력에 닿아야 그래프가 돈다 — 소리는 내지 않는다
      analyser.connect(silent)
      spectrum.connect(silent)
      silent.connect(ctx.destination)
      probe.analyser = analyser
      probe.spectrum = spectrum
    }

    const NativePc = window.RTCPeerConnection
    window.RTCPeerConnection = new Proxy(NativePc, {
      construct(target, args: ConstructorParameters<typeof RTCPeerConnection>) {
        const pc = new target(...args)
        probe.pcs.push(pc)
        pc.addEventListener('track', (e) => attach(e.track))
        // 실패 진단용: 연결마다 데이터 채널로 받은 틀 수와 마지막으로 받은 때
        const index = probe.pcs.length - 1
        pc.addEventListener('datachannel', (e) => {
          const info = { pc: index, label: e.channel.label, messages: 0, lastAt: 0, lastBytes: '' }
          probe.channels.push(info)
          e.channel.addEventListener('message', (m) => {
            info.messages++
            info.lastAt = performance.now()
            if (m.data instanceof ArrayBuffer) info.lastBytes = Array.from(new Uint8Array(m.data).slice(0, 48)).map((b) => b.toString(16).padStart(2, '0')).join('')
          })
        })
        return pc
      },
    })

    const buf = new Float32Array(512)
    const lastBar = new Map<string, number | null>()
    setInterval(() => {
      const t = performance.now()
      if (probe.analyser) {
        probe.analyser.getFloatTimeDomainData(buf)
        let sum = 0
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
        probe.samples.push({ t, rms: Math.sqrt(sum / buf.length) })
        if (probe.samples.length > 20_000) probe.samples.splice(0, 5_000)
      }
      const seen = new Set<string>()
      for (const li of Array.from(document.querySelectorAll('section[aria-label="연주자"] li'))) {
        const card = li.textContent ?? ''
        seen.add(card)
        const win = li.querySelector('[data-orientation="horizontal"] [data-part="window"]') as HTMLElement | null
        const length = win ? Math.max(0, 100 - Math.abs(Number(/translateX\((-?[\d.]+)%\)/.exec(win.style.transform)?.[1] ?? 100))) : null
        if (lastBar.get(card) !== length || !lastBar.has(card)) {
          lastBar.set(card, length)
          probe.bars.push({ t, card, length })
        }
      }
      for (const card of [...lastBar.keys()]) {
        if (!seen.has(card)) lastBar.delete(card)
      }
      if (probe.bars.length > 20_000) probe.bars.splice(0, 5_000)
    }, 5)
  })
}

export interface AudioReading {
  /** 시험 전용 분석기: 최근 `windowMs`의 RMS(0..1) */
  rms: number
  /** 시험 전용 분석기: 가장 센 주파수(Hz) */
  peakHz: number
  /** 받은 소리 패킷 수(inbound-rtp `packetsReceived`) — 열린 연결의 합 */
  packets: number
  probeState: string
}

/** 지금 관람자가 받고 있는 소리 */
export function readAudio(page: Page, windowMs = 300): Promise<AudioReading> {
  return page.evaluate(async (ms) => {
    const probe = (window as unknown as ProbeWindow).__e2eProbe
    const now = performance.now()
    const recent = probe.samples.filter((s) => s.t >= now - ms)
    const rms = recent.length ? Math.sqrt(recent.reduce((a, s) => a + s.rms * s.rms, 0) / recent.length) : 0
    let peakHz = 0
    if (probe.spectrum) {
      const bins = new Float32Array(probe.spectrum.frequencyBinCount)
      probe.spectrum.getFloatFrequencyData(bins)
      let best = 1
      for (let i = 1; i < bins.length; i++) if (bins[i] > bins[best]) best = i
      peakHz = (best * probe.spectrum.context.sampleRate) / probe.spectrum.fftSize
    }
    let packets = 0
    for (const pc of probe.pcs) {
      if (pc.connectionState === 'closed') continue
      const report = await pc.getStats()
      report.forEach((r: Record<string, unknown>) => {
        if (r.type !== 'inbound-rtp' || r.kind !== 'audio') return
        packets += Number(r.packetsReceived ?? 0)
      })
    }
    return { rms, peakHz, packets, probeState: probe.probeContext?.state ?? 'none' }
  }, windowMs)
}

/** 그 연주자 카드의 지금 막대 길이(0..100). 막대가 없으면 null */
export function barLength(page: Page, name: string): Promise<number | null> {
  return page.evaluate((who) => {
    for (const li of Array.from(document.querySelectorAll('section[aria-label="연주자"] li'))) {
      if (!(li.textContent ?? '').includes(who)) continue
      const win = li.querySelector('[data-orientation="horizontal"] [data-part="window"]') as HTMLElement | null
      return win ? Math.max(0, 100 - Math.abs(Number(/translateX\((-?[\d.]+)%\)/.exec(win.style.transform)?.[1] ?? 100))) : null
    }
    return null
  }, name)
}

export interface SkewReport {
  /** 막대가 소리(시험 분석기)보다 늦은 정도(ms, + = 막대가 늦다) — 상관이 가장 높은 어긋남 */
  lagMs: number
  /** 그 어긋남에서의 상관 계수 */
  correlation: number
  /** 견준 막대 변화 수 */
  points: number
  /** 앱 재생 AudioContext의 출력 지연(ms) — 앱은 막대를 이만큼(없거나 0이면 20) 더 늦춰 스피커에서 나는 때에 맞춘다 */
  appOutputLatencyMs: number | null
  probeBaseLatencyMs: number | null
}

/**
 * 지난 `spanMs` 동안 막대가 바뀐 순간들의 값과, 그 순간에서 `lag`만큼 앞선 때를 가운데로 한 100 ms 창의 소리 크기(dB)를 견준다.
 * 틀 하나는 100 ms 창의 크기이고 그 창 **가운데** 소리가 날 때 그려져야 한다(viewerLevelsTiming.test.ts의 "어긋남" 정의).
 * 상관이 가장 높은 `lag`를 5 ms 걸음으로 찾는다(−400..+400 ms)
 */
export function measureSkew(page: Page, name: string, spanMs: number): Promise<SkewReport> {
  return page.evaluate(
    ([who, span]) => {
      const probe = (window as unknown as ProbeWindow).__e2eProbe
      const now = performance.now()
      const from = now - (span as number)
      const samples = probe.samples.filter((s) => s.t >= from - 600)
      const events = probe.bars.filter((b) => b.t >= from && b.card.includes(who as string) && b.length !== null) as { t: number; length: number }[]
      // 100 ms 창의 소리 크기(dB): 누적 합으로 빠르게
      const prefix = new Float64Array(samples.length + 1)
      for (let i = 0; i < samples.length; i++) prefix[i + 1] = prefix[i] + samples[i].rms * samples[i].rms
      const lower = (t: number) => {
        let lo = 0
        let hi = samples.length
        while (lo < hi) {
          const mid = (lo + hi) >> 1
          if (samples[mid].t < t) lo = mid + 1
          else hi = mid
        }
        return lo
      }
      const windowDb = (center: number): number | null => {
        const a = lower(center - 50)
        const b = lower(center + 50)
        if (b - a < 5) return null
        return 10 * Math.log10(Math.max(1e-9, (prefix[b] - prefix[a]) / (b - a)))
      }
      let best = { lagMs: 0, correlation: -2, points: 0 }
      for (let lag = -400; lag <= 400; lag += 5) {
        const xs: number[] = []
        const ys: number[] = []
        for (const e of events) {
          const db = windowDb(e.t - lag)
          if (db === null) continue
          xs.push(db)
          ys.push(e.length)
        }
        if (xs.length < 10) continue
        const mx = xs.reduce((a, v) => a + v, 0) / xs.length
        const my = ys.reduce((a, v) => a + v, 0) / ys.length
        let sxy = 0
        let sxx = 0
        let syy = 0
        for (let i = 0; i < xs.length; i++) {
          sxy += (xs[i] - mx) * (ys[i] - my)
          sxx += (xs[i] - mx) ** 2
          syy += (ys[i] - my) ** 2
        }
        const r = sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : -2
        if (r > best.correlation) best = { lagMs: lag, correlation: r, points: xs.length }
      }
      const app = probe.appContexts.filter((c) => c.state !== 'closed').at(-1)
      return {
        ...best,
        appOutputLatencyMs: app ? app.outputLatency * 1000 : null,
        probeBaseLatencyMs: probe.probeContext ? probe.probeContext.baseLatency * 1000 : null,
      }
    },
    [name, spanMs] as const,
  )
}

/** 관람자 앱이 지금까지 만든 RTCPeerConnection 수(= 받아들인 방송 offer 수) */
export function probePeerConnections(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as ProbeWindow).__e2eProbe.pcs.length)
}

/** 실패했을 때 붙이는 관람자 쪽 상태: 연결별 상태, 데이터 채널로 받은 틀 수, 지금 카드별 막대 */
export function probeDiagnostics(page: Page): Promise<string> {
  return page
    .evaluate(() => {
      const probe = (window as unknown as ProbeWindow).__e2eProbe
      return JSON.stringify(
        {
          now: performance.now(),
          pcs: probe.pcs.map((pc) => ({ connection: pc.connectionState, ice: pc.iceConnectionState, signaling: pc.signalingState })),
          channels: probe.channels,
          lastBars: probe.bars.slice(-12),
          cards: Array.from(document.querySelectorAll('section[aria-label="연주자"] li')).map((li) => li.textContent),
        },
        null,
        1,
      )
    })
    .catch((err: unknown) => `(읽지 못함: ${String(err)})`)
}
