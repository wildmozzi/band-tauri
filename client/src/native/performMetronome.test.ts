/**
 * PerformMetronome 단위 시험 — 세션 없이 가짜 host(통로·조회·세션이 갖는 상태)만으로. 세션에 붙었을 때의 동작(재시작·정지와의 순서)은
 * performSession.test.ts의 "공유 메트로놈"·"겹친 재시작" 절이 바깥 API로 본다.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EngineStats, MetronomeConfig, MetronomePlan } from './engineApi'
import type { MetronomeView } from './metronomeLogic'
import { PerformMetronome, type PerformMetronomeHost } from './performMetronome'
import { NO_RESTART, type RestartState } from './restartLogic'

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

const signal = (from: string, state: Record<string, unknown>) => ({ type: 'metronome', from, state: { running: true, bpm: 100, beatsPerBar: 4, startUs: 5_000, ...state } })
const statsWith = (metronome: Record<string, unknown>) => ({ metronome }) as unknown as EngineStats

function setup() {
  const clock = { now: 0 }
  // 세션이 갖는 것: 엔진이 도는가·세대, 화면의 메트로놈, 재시작 상태
  const world = {
    running: true,
    gen: 1,
    fail: null as string | null,
    view: null as MetronomeView | null,
    restart: NO_RESTART as RestartState,
  }
  const configs: MetronomeConfig[] = []
  const sent: Record<string, unknown>[] = []
  const changes: (MetronomeView | null)[] = []
  const finished: number[] = []
  const errors: string[] = []
  let queue: Promise<unknown> = Promise.resolve()
  /** 다음 setMetronome 응답을 release()까지 늦춘다 */
  const hold = { on: false, release: () => {} }
  const host: PerformMetronomeHost = {
    send: (p) => sent.push(p),
    isRunning: () => world.running,
    generation: () => world.gen,
    enqueue: (fn) => {
      const run = queue.then(fn, fn)
      queue = run.catch(() => {})
      return run
    },
    view: () => world.view,
    onChange: (m) => {
      world.view = m
      changes.push(m)
    },
    onFinished: (planId) => finished.push(planId),
    onError: (e) => errors.push(e),
    restartState: () => world.restart,
    setRestartState: (s) => {
      world.restart = s
    },
  }
  const engine = {
    setMetronome: async (c: MetronomeConfig): Promise<MetronomePlan> => {
      if (hold.on) {
        hold.on = false
        await new Promise<void>((r) => { hold.release = r })
      }
      if (world.fail) throw world.fail
      configs.push(c)
      clock.now += 3 // 엔진 응답에 걸린 시간
      // 엔진처럼 bars·beatUnit은 있을 때만 싣는다
      return { running: c.running, bpm: c.bpm, beatsPerBar: c.beatsPerBar, startUs: c.startUs ?? 777_000, refPeerId: c.refPeerId ?? null, ...(c.bars ? { bars: c.bars } : {}), ...(c.beatUnit === 8 ? { beatUnit: 8 as const } : {}) }
    },
  }
  const metronome = new PerformMetronome(engine, host, { now: () => clock.now })
  return { metronome, clock, world, configs, sent, changes, finished, errors, hold }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('PerformMetronome 방장 계획', () => {
  it('값을 범위 안으로 맞춰 엔진에 넣고, 엔진이 정한 startUs를 방에 알리고, 계획 번호와 걸린 시간을 돌려준다', async () => {
    const { metronome, world, configs, sent } = setup()
    expect(await metronome.setHostPlan(true, 999, 0)).toEqual({ planId: 1, sinceIssuedMs: 3, startUs: 777_000 })
    expect(configs).toEqual([{ running: true, bpm: 300, beatsPerBar: 1 }])
    expect(world.view).toEqual({ running: true, bpm: 300, beatsPerBar: 1, leaderId: null, planId: 1 })
    expect(sent).toEqual([{ type: 'metronome', state: { running: true, bpm: 300, beatsPerBar: 1, startUs: 777_000 } }])
    // 켤 때마다 번호가 오른다. 정지는 번호가 없다
    expect((await metronome.setHostPlan(true, 120, 6, null, 8))?.planId).toBe(2)
    expect(world.view).toEqual({ running: true, bpm: 120, beatsPerBar: 6, leaderId: null, planId: 2, beatUnit: 8 })
    expect(await metronome.setHostPlan(false, 120, 6, 2, 8)).toMatchObject({ planId: null })
    expect(configs[2]).toEqual({ running: false, bpm: 120, beatsPerBar: 6 }) // 정지에는 마디 수·박 단위를 싣지 않는다
    expect(world.view).toBeNull()
    expect(sent[2]).toEqual({ type: 'metronome', state: { running: false, bpm: 120, beatsPerBar: 6, startUs: 777_000 } })
  })

  it('엔진이 돌지 않으면 아무것도 하지 않는다', async () => {
    const { metronome, world, configs, sent, changes } = setup()
    world.running = false
    expect(await metronome.setHostPlan(true, 120, 4)).toBeNull()
    expect([configs, sent, changes]).toEqual([[], [], []])
  })

  it('엔진이 실패하면 세션에 사유를 알리고 null — 화면·방에는 알리지 않는다', async () => {
    const { metronome, world, sent, changes, errors } = setup()
    world.fail = '장치 없음'
    expect(await metronome.setHostPlan(true, 120, 4)).toBeNull()
    expect(errors).toEqual(['메트로놈 설정 실패: 장치 없음'])
    expect([sent, changes]).toEqual([[], []])
  })

  it('엔진을 기다리는 사이 세대가 바뀌면(정지·재시작) 결과를 버린다 — 실패도 알리지 않는다', async () => {
    const { metronome, world, sent, changes, errors, hold } = setup()
    hold.on = true
    const a = metronome.setHostPlan(true, 120, 4)
    await flush()
    world.gen++
    hold.release()
    expect(await a).toBeNull()
    hold.on = true
    const b = metronome.setHostPlan(true, 120, 4)
    await flush()
    world.gen++
    world.fail = '옛 엔진'
    hold.release()
    expect(await b).toBeNull()
    expect([sent, changes, errors]).toEqual([[], [], []])
  })

  it('겹친 호출은 한 줄로: 앞 계획을 다 알린 뒤에 뒤 계획을 엔진에 넣는다', async () => {
    const { metronome, configs, sent, hold } = setup()
    hold.on = true
    const a = metronome.setHostPlan(true, 100, 4)
    const b = metronome.setHostPlan(true, 140, 3)
    await flush()
    expect(configs).toEqual([]) // 뒤 호출은 아직 엔진에 가지 않았다
    hold.release()
    expect([(await a)?.planId, (await b)?.planId]).toEqual([1, 2])
    expect(configs.map((c) => c.bpm)).toEqual([100, 140])
    expect(sent.map((p) => (p.state as { bpm: number }).bpm)).toEqual([100, 140])
  })

  it('방장 계획을 켜면 따르던 방장 메트로놈은 잊는다 — 엔진이 다시 떠도 적용하지 않는다', async () => {
    const { metronome, configs } = setup()
    metronome.handleSignal(signal('host', {}))
    await metronome.setHostPlan(true, 120, 4)
    metronome.engineStarted()
    await flush()
    expect(configs.map((c) => c.refPeerId ?? 'self')).toEqual(['host', 'self'])
  })
})

describe('PerformMetronome 마디 수 제한 계획 (P2-29)', () => {
  // 300bpm 1박자 1마디: 1000 + (1 − 0.5) × 200 = 1100ms 뒤 정지
  it('정한 마디가 끝나면 다 울렸다고 알리고 정지를 방에 알린다', async () => {
    vi.useFakeTimers()
    const { metronome, world, configs, sent, finished } = setup()
    await metronome.setHostPlan(true, 300, 1, 1)
    expect(world.view).toMatchObject({ planId: 1, bars: 1 })
    expect(sent[0]).toEqual({ type: 'metronome', state: { running: true, bpm: 300, beatsPerBar: 1, startUs: 777_000, bars: 1 } })
    await vi.advanceTimersByTimeAsync(1099)
    expect(finished).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(finished).toEqual([1])
    expect(configs[1]).toEqual({ running: false, bpm: 300, beatsPerBar: 1 })
    expect(world.view).toBeNull()
    expect(sent[1]).toMatchObject({ state: { running: false } })
  })

  it('그사이 새 계획을 켰으면 옛 타이머는 그 계획을 끄지 않는다', async () => {
    vi.useFakeTimers()
    const { metronome, world, configs, finished } = setup()
    await metronome.setHostPlan(true, 300, 1, 1)
    await metronome.setHostPlan(true, 300, 1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(finished).toEqual([])
    expect(configs.map((c) => c.running)).toEqual([true, true])
    expect(world.view).toMatchObject({ planId: 2 })
  })

  it('엔진이 멈추거나(stopped) 다른 방장의 계획이 오거나 서버가 거부하면 정지를 알리지 않는다', async () => {
    vi.useFakeTimers()
    for (const interrupt of ['stopped', 'signal', 'rejected', 'dispose'] as const) {
      const { metronome, sent, finished } = setup()
      await metronome.setHostPlan(true, 300, 1, 1)
      if (interrupt === 'stopped') metronome.stopped()
      else if (interrupt === 'signal') metronome.handleSignal(signal('other', {}))
      else if (interrupt === 'rejected') metronome.rejected()
      else metronome.dispose()
      await vi.advanceTimersByTimeAsync(5000)
      expect(finished).toEqual([])
      expect(sent).toHaveLength(1) // 켤 때 알린 것뿐
    }
  })

  it('타이머가 울릴 때 세대가 바뀌었거나 엔진이 돌지 않으면 아무것도 하지 않는다', async () => {
    vi.useFakeTimers()
    for (const change of ['gen', 'idle'] as const) {
      const { metronome, world, configs, finished } = setup()
      await metronome.setHostPlan(true, 300, 1, 1)
      if (change === 'gen') world.gen++
      else world.running = false
      await vi.advanceTimersByTimeAsync(5000)
      expect(finished).toEqual([])
      expect(configs).toHaveLength(1)
    }
  })
})

describe('PerformMetronome 따르기', () => {
  it('방장의 계획을 화면에 올리고 엔진에 적용한다(마디 수·박 단위는 있을 때만)', async () => {
    const { metronome, world, configs } = setup()
    metronome.handleSignal(signal('host', { bars: 2, beatUnit: 8 }))
    await flush()
    expect(world.view).toEqual({ running: true, bpm: 100, beatsPerBar: 4, leaderId: 'host', bars: 2, beatUnit: 8 })
    expect(configs).toEqual([{ running: true, bpm: 100, beatsPerBar: 4, startUs: 5_000, refPeerId: 'host', bars: 2, beatUnit: 8 }])
    metronome.handleSignal(signal('host', { running: false }))
    await flush()
    expect(world.view).toBeNull()
    expect(configs[1]).toMatchObject({ running: false, refPeerId: 'host' })
  })

  it('잘못된 신호는 버린다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { metronome, configs, changes } = setup()
    metronome.handleSignal(signal('host', { bpm: 5 }))
    metronome.handleSignal({ type: 'metronome', state: { running: true, bpm: 100, beatsPerBar: 4, startUs: 0 } }) // from 없음
    await flush()
    expect([configs, changes]).toEqual([[], []])
  })

  it('엔진이 뜨기 전에 받은 계획은 엔진이 뜰 때 적용하고, 엔진이 멈추면 잊는다', async () => {
    const { metronome, world, configs } = setup()
    world.running = false
    metronome.handleSignal(signal('host', {}))
    await flush()
    expect(configs).toEqual([])
    expect(world.view).toMatchObject({ leaderId: 'host' }) // 화면에는 바로 올린다
    world.running = true
    metronome.engineStarted()
    await flush()
    expect(configs).toHaveLength(1)
    metronome.stopped()
    metronome.engineStarted()
    await flush()
    expect(configs).toHaveLength(1)
  })

  it('적용이 큐에서 기다리는 사이 세대가 바뀌면 옛 엔진의 일이라 버린다', async () => {
    const { metronome, world, configs } = setup()
    metronome.handleSignal(signal('host', {}))
    world.gen++
    await flush()
    expect(configs).toEqual([])
  })

  it('방장이 떠나면 화면에서 내리고 엔진의 클릭을 끈다 — 다른 연주자가 떠난 것은 상관없다', async () => {
    const { metronome, world, configs, changes } = setup()
    metronome.handleSignal(signal('host', { bpm: 90, beatsPerBar: 3 }))
    await flush()
    metronome.peerGone('someone')
    expect(changes).toHaveLength(1)
    metronome.peerGone('host')
    await flush()
    expect(world.view).toBeNull()
    expect(configs[1]).toEqual({ running: false, bpm: 90, beatsPerBar: 3 })
    metronome.peerGone('host') // 이미 잊었다
    await flush()
    expect(configs).toHaveLength(2)
  })

  it('엔진이 제한 계획을 다 울렸다고 알리면 화면에서 내린다 — 지금 따르는 계획의 통계일 때만', async () => {
    const { metronome, world } = setup()
    metronome.handleSignal(signal('host', { bars: 2 }))
    await flush()
    const done = { finished: true, startUs: 5_000, bars: 2, refPeerId: 'host' }
    for (const other of [{ ...done, finished: false }, { ...done, startUs: 1 }, { ...done, bars: 3 }, { ...done, refPeerId: 'x' }]) {
      metronome.onStats(statsWith(other))
      expect(world.view).toMatchObject({ leaderId: 'host' })
    }
    metronome.onStats({} as EngineStats) // 메트로놈 조각이 없는 통계
    expect(world.view).toMatchObject({ leaderId: 'host' })
    metronome.onStats(statsWith(done))
    expect(world.view).toBeNull()
  })

  it('계속 울리는 계획은 통계로 내리지 않는다', async () => {
    const { metronome, world } = setup()
    metronome.handleSignal(signal('host', {}))
    await flush()
    metronome.onStats(statsWith({ finished: true, startUs: 5_000, bars: null, refPeerId: 'host' }))
    expect(world.view).toMatchObject({ leaderId: 'host' })
  })
})

describe('PerformMetronome 서버 거부', () => {
  it('내가 켠 메트로놈이면 화면에서 내리고 내 클릭도 끈다', async () => {
    const { metronome, world, configs, sent } = setup()
    await metronome.setHostPlan(true, 96, 3)
    metronome.rejected()
    await flush()
    expect(world.view).toBeNull()
    expect(configs[1]).toEqual({ running: false, bpm: 96, beatsPerBar: 3 })
    expect(sent).toHaveLength(1) // 정지를 방에 다시 알리지 않는다(서버가 받지 않은 계획이다)
  })

  it('따르는 중이거나 꺼져 있으면 건드리지 않는다', async () => {
    const { metronome, world, configs, changes } = setup()
    metronome.rejected()
    metronome.handleSignal(signal('host', {}))
    await flush()
    metronome.rejected()
    await flush()
    expect(world.view).toMatchObject({ leaderId: 'host' })
    expect([configs.length, changes.length]).toEqual([1, 1])
  })

  it('엔진이 돌지 않으면 화면에서만 내린다', async () => {
    const { metronome, world, configs } = setup()
    await metronome.setHostPlan(true, 96, 3)
    world.running = false
    metronome.rejected()
    await flush()
    expect(world.view).toBeNull()
    expect(configs).toHaveLength(1)
  })
})

describe('PerformMetronome 재시작 때 기억 (#308 H1·H2, #208 리뷰 L-2)', () => {
  it('기억: 내가 켠 메트로놈이면 따르는 쪽에 정지를 알리고 BPM·박자·박 단위를 재시작 상태에 적는다', async () => {
    const { metronome, world, sent } = setup()
    await metronome.setHostPlan(true, 96, 6, null, 8)
    metronome.rememberForRestart()
    expect(sent[1]).toEqual({ type: 'metronome', state: { running: false, bpm: 96, beatsPerBar: 6, startUs: 0 } })
    expect(world.restart).toEqual({ hostedMetronome: { bpm: 96, beatsPerBar: 6, beatUnit: 8 }, owesStopNotice: false })
  })

  it('기억: 마디 수 제한 계획도 정지를 알리고(다시 걸 계획은 아래 시험), 따르는 중·꺼짐이면 아무것도 하지 않는다', async () => {
    const counting = setup()
    await counting.metronome.setHostPlan(true, 120, 4, 2)
    counting.metronome.rememberForRestart()
    expect(counting.sent[1]).toMatchObject({ state: { running: false } })
    expect(counting.world.restart.hostedMetronome?.limited?.bars).toBe(2)

    const following = setup()
    following.metronome.handleSignal(signal('host', {}))
    following.metronome.rememberForRestart()
    setup().metronome.rememberForRestart()
    expect(following.sent).toEqual([])
    expect(following.world.restart).toBe(NO_RESTART)
  })

  it('다시 켜기: 기억한 값으로 새 박 0을 알리고, 켜기 전에 기억을 버린다 — 두 번 켜지 않는다', async () => {
    const { metronome, world, configs, sent, hold } = setup()
    await metronome.setHostPlan(true, 96, 6, null, 8)
    metronome.rememberForRestart()
    metronome.stopped()
    world.view = null // 세션의 재시작 앞 정지
    world.gen++
    hold.on = true
    const restoring = metronome.restoreAfterRestart()
    await flush()
    expect(world.restart.hostedMetronome).toBeNull() // 엔진 응답을 기다리는 사이에도 이미 버렸다
    hold.release()
    await restoring
    expect(configs[1]).toEqual({ running: true, bpm: 96, beatsPerBar: 6, beatUnit: 8 })
    expect(sent[2]).toEqual({ type: 'metronome', state: { running: true, bpm: 96, beatsPerBar: 6, startUs: 777_000, beatUnit: 8 } })
    expect(world.view).toMatchObject({ planId: 2, leaderId: null })
    await metronome.restoreAfterRestart()
    expect(configs).toHaveLength(2)
  })

  it('마디 수 제한 계획: 같은 startUs·마디 수로 다시 걸어 남은 박만 울리고, 정지 알림은 원래 시각에(P2-29 후속)', async () => {
    vi.useFakeTimers()
    const { metronome, world, configs, sent, clock } = setup()
    // 120BPM 4/4 2마디: 정지 알림 = 1000 + 7.5박 × 500 = 4750ms 뒤(엔진 응답 뒤 clock.now = 3)
    await metronome.setHostPlan(true, 120, 4, 2)
    expect(sent[0]).toMatchObject({ state: { startUs: 777_000, bars: 2 } })
    clock.now = 2_000
    await vi.advanceTimersByTimeAsync(2_000)
    metronome.rememberForRestart()
    expect(sent[1]).toMatchObject({ state: { running: false } })
    expect(world.restart.hostedMetronome).toEqual({ bpm: 120, beatsPerBar: 4, beatUnit: undefined, limited: { bars: 2, startUs: 777_000, endsAtMs: 4_753 } })
    metronome.stopped()
    world.view = null
    world.gen++
    clock.now = 2_600
    await metronome.restoreAfterRestart()
    // 같은 계획(startUs·bars)을 새 엔진에 — 엔진 시계가 이어지므로 남은 박만 원래 자리에 울린다
    expect(configs[1]).toEqual({ running: true, bpm: 120, beatsPerBar: 4, bars: 2, startUs: 777_000 })
    expect(sent[2]).toEqual({ type: 'metronome', state: { running: true, bpm: 120, beatsPerBar: 4, startUs: 777_000, bars: 2 } })
    expect(world.view).toMatchObject({ planId: 2, bars: 2, leaderId: null })
    expect(world.restart.hostedMetronome).toBeNull()
    // 정지 알림은 원래 시각(4753)에: 지금(2603)에서 2150ms 뒤
    clock.now = 4_700
    await vi.advanceTimersByTimeAsync(2_100)
    expect(configs).toHaveLength(2)
    clock.now = 4_760
    await vi.advanceTimersByTimeAsync(60)
    expect(configs[2]).toEqual({ running: false, bpm: 120, beatsPerBar: 4 })
  })

  it('마디 수 제한 계획: 다시 뜬 때 이미 다 울렸으면 다시 켜지 않는다', async () => {
    vi.useFakeTimers()
    const { metronome, world, configs, clock } = setup()
    await metronome.setHostPlan(true, 300, 4, 1)
    metronome.rememberForRestart()
    expect(world.restart.hostedMetronome?.limited).toMatchObject({ bars: 1, startUs: 777_000 })
    metronome.stopped()
    world.view = null
    world.gen++
    clock.now = 10_000
    await metronome.restoreAfterRestart()
    expect(configs).toHaveLength(1)
    expect(world.restart.hostedMetronome).toBeNull()
  })

  it('다시 켜기: 기억한 것이 없으면 아무것도 하지 않는다', async () => {
    const { metronome, configs, sent } = setup()
    await metronome.restoreAfterRestart()
    expect([configs, sent]).toEqual([[], []])
  })

  it('버리기: 기억만 지우고 밀린 연주 중단 알림은 그대로 둔다 — 버린 뒤에는 다시 켜지 않는다', async () => {
    const { metronome, world, configs } = setup()
    await metronome.setHostPlan(true, 100, 4)
    metronome.rememberForRestart()
    world.restart = { ...world.restart, owesStopNotice: true }
    metronome.forgetForRestart()
    expect(world.restart).toEqual({ hostedMetronome: null, owesStopNotice: true })
    metronome.forgetForRestart()
    await metronome.restoreAfterRestart()
    expect(configs).toHaveLength(1)
  })
})
