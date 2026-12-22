/**
 * DeviceRecovery 단위 시험 — 세션 없이 가짜 host(통로·조회)만으로. 세션에 붙었을 때의 동작(엔진 큐·세대, 서버 알림, 방장 메트로놈,
 * welcome과의 순서)은 performSession.test.ts가 바깥 API로 본다("장치 분실(deviceLost): …" 등).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineConfig, EngineStats } from './engineApi'
import { DEFAULT_ENGINE_CONFIG } from './engineConfig'
import { DeviceRecovery, deviceResetFailedMessage, withDefaultDevices, type DeviceRecoveryHost, type DeviceRecoveryOptions } from './deviceRecovery'
import {
  DEVICE_LOST_FAILED_MESSAGE,
  DEVICE_LOST_REPEAT_MESSAGE,
  DEVICE_RECOVERED_DEFAULT_MESSAGE,
  DEVICE_RECOVERED_MESSAGE,
  DEVICE_RESET_FAILED_MESSAGE,
  DEVICE_RESET_RECOVERED_MESSAGE,
  DEVICE_RESET_REPEAT_MESSAGE,
} from './performMessages'
import { DEVICE_RECOVERING_MESSAGE, DEVICE_RESET_RECOVERING_MESSAGE } from './performSignals'

interface Start {
  instrument: string
  config: EngineConfig
}

const CHOSEN: EngineConfig = { ...DEFAULT_ENGINE_CONFIG, inputDevice: 'in-1', outputDevice: 'out-1' }

const stats = (patch: Partial<EngineStats> = {}): EngineStats => ({
  running: true, sampleRate: 48000, deviceBuffer: 128, inputLevel: 0, outputLevel: 0, xruns: 0, estLatencyMs: 10, peers: [], ...patch,
})
const LOST = stats({ running: false, deviceLost: true })
const RESET = stats({ running: false, deviceLost: true, deviceReset: true })

function setup(opts: Partial<DeviceRecoveryOptions> = {}, config: EngineConfig = DEFAULT_ENGINE_CONFIG) {
  const world = {
    running: true,
    selfId: 'me' as string | null,
    last: { instrument: 'guitar', config } as Start | null,
    now: 0,
    /** 다음 restartWith 결과들(다 쓰면 성공) */
    results: [] as boolean[],
    /** restartWith가 끝나기 전에 부른다(시도 중에 일어나는 일) */
    duringRestart: null as (() => void) | null,
    /** 실패한 시도가 사유를 남기지 않는다 */
    failSilently: false,
  }
  /** 일어난 일을 순서대로 */
  const log: string[] = []
  const restarts: Start[] = []
  const notices: (string | null)[] = []
  const host: DeviceRecoveryHost<Start> = {
    isRunning: () => world.running,
    getSelfId: () => world.selfId,
    lastStart: () => world.last,
    stopForRestart: async () => {
      log.push('stopForRestart')
      world.running = false
    },
    restartWith: async (start) => {
      log.push('restart')
      restarts.push(start)
      await Promise.resolve()
      world.duringRestart?.()
      world.duringRestart = null
      const ok = world.results.length ? world.results.shift()! : true
      if (ok) world.running = true
      else if (!world.failSilently) recovery.startFailed(`실패 ${restarts.length}`) // 세션의 startEngine이 하는 일
      return ok
    },
    stopWithError: async (error) => {
      log.push(`stop:${error}`)
      world.running = false
      recovery.cancel() // 세션의 stop()이 하는 일
    },
    gaveUp: (error) => {
      log.push(`gaveUp:${error}`)
      world.running = false
    },
    onNotice: (notice) => notices.push(notice),
  }
  const recovery: DeviceRecovery<Start> = new DeviceRecovery<Start>(host, {
    now: () => world.now,
    lostPollsToRecover: 2,
    lostDelaysMs: [10, 20],
    lostWindowMs: 60_000,
    lostMaxRecoveries: 3,
    resetWindowMs: 60_000,
    resetMaxRecoveries: 8,
    resetDelaysMs: [10, 20, 30],
    noticeMs: 200,
    ...opts,
  })
  /** 디바운스를 넘겨 장치 분실 재시작을 시작한다 */
  const lose = () => {
    recovery.onStats(LOST)
    recovery.onStats(LOST)
  }
  return { recovery, world, log, restarts, notices, lose }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('DeviceRecovery 통계 가려내기', () => {
  it('deviceLost가 한 번 보이고 풀리면 재시작하지 않는다 — 연속 2번이어야 시작한다(#208 리뷰 L-1)', async () => {
    const { recovery, log, notices } = setup()
    expect(recovery.onStats(LOST)).toBe(true) // 죽은 통계로 세지 않는다
    expect(recovery.onStats(stats())).toBe(false) // 풀렸다: 디바운스 처음부터
    expect(recovery.onStats(LOST)).toBe(true)
    expect(recovery.active).toBe(false)
    expect(recovery.onStats(LOST)).toBe(true)
    expect(recovery.active).toBe(true)
    expect(notices).toEqual([DEVICE_RECOVERING_MESSAGE])
    expect(log).toEqual(['stopForRestart'])
  })

  it('엔진이 새로 뜨면 디바운스를 처음부터 센다', () => {
    const { recovery } = setup()
    recovery.onStats(LOST)
    recovery.engineStarted()
    recovery.onStats(LOST)
    expect(recovery.active).toBe(false)
  })

  it('드라이버 리셋(deviceReset)은 첫 통계에서 바로 시작한다(P1-11)', () => {
    const { recovery, notices } = setup()
    expect(recovery.onStats(RESET)).toBe(true)
    expect(recovery.active).toBe(true)
    expect(notices).toEqual([DEVICE_RESET_RECOVERING_MESSAGE])
  })

  it('복구되지 않는 스트림 오류·원인 모를 정지·정상 통계는 세션에 맡긴다(false)', () => {
    const { recovery, log } = setup()
    for (let i = 0; i < 3; i++) {
      expect(recovery.onStats(stats({ running: false, deviceLost: true, streamFailed: true }))).toBe(false)
      expect(recovery.onStats(stats({ running: false }))).toBe(false)
      expect(recovery.onStats(stats())).toBe(false)
    }
    expect(recovery.active).toBe(false)
    expect(log).toEqual([])
  })

  it('엔진을 연 설정이 없으면(lastStart 없음) 장치 분실로 보지 않는다', () => {
    const { recovery, world } = setup()
    world.last = null
    expect(recovery.onStats(LOST)).toBe(false)
    expect(recovery.onStats(RESET)).toBe(false)
    expect(recovery.active).toBe(false)
  })

  it('재시작이 도는 중에 또 장치 분실을 봐도 두 번째 재시작을 시작하지 않는다', async () => {
    const { world, log, lose } = setup()
    lose()
    world.running = true // (세션은 재시작 중 통계를 넘기지 않지만) 돌고 있다고 해도
    lose()
    await vi.advanceTimersByTimeAsync(10)
    expect(log).toEqual(['stopForRestart', 'restart']) // 엔진을 또 멈추지도, 한 번 더 열지도 않는다
  })
})

describe('DeviceRecovery 장치 분실 사다리', () => {
  it('엔진을 멈추고 기다린 뒤 같은 설정으로 다시 연다 — 성공 안내는 잠시 뒤 사라진다', async () => {
    const { recovery, world, log, restarts, notices, lose } = setup()
    lose()
    expect(log).toEqual(['stopForRestart'])
    await vi.advanceTimersByTimeAsync(9)
    expect(log).toEqual(['stopForRestart']) // 아직 대기(10ms) 중
    await vi.advanceTimersByTimeAsync(1)
    expect(log).toEqual(['stopForRestart', 'restart'])
    expect(restarts).toEqual([world.last])
    expect(recovery.active).toBe(false)
    expect(notices).toEqual([DEVICE_RECOVERING_MESSAGE, DEVICE_RECOVERED_MESSAGE])
    await vi.advanceTimersByTimeAsync(199)
    expect(notices).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(notices).toEqual([DEVICE_RECOVERING_MESSAGE, DEVICE_RECOVERED_MESSAGE, null])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('지정한 장치를 다시 열지 못하면 마지막 시도는 기본 장치로 — 안내도 기본 장치 문구', async () => {
    const { world, log, restarts, notices, lose } = setup({}, CHOSEN)
    world.results = [false]
    lose()
    await vi.advanceTimersByTimeAsync(10 + 20)
    expect(restarts.map((r) => r.config)).toEqual([CHOSEN, withDefaultDevices(CHOSEN)])
    expect(restarts[1].instrument).toBe('guitar') // 나머지 시작 설정은 그대로
    // 엔진은 처음 한 번만 멈춘다(실패한 시도 뒤에는 이미 멈춰 있다)
    expect(log).toEqual(['stopForRestart', 'restart', 'restart'])
    expect(notices).toEqual([DEVICE_RECOVERING_MESSAGE, DEVICE_RECOVERED_DEFAULT_MESSAGE])
  })

  it('장치를 지정하지 않았으면 마지막 시도도 같은 설정이다', async () => {
    const { world, restarts, notices, lose } = setup()
    world.results = [false]
    lose()
    await vi.advanceTimersByTimeAsync(30)
    expect(restarts.map((r) => r.config)).toEqual([DEFAULT_ENGINE_CONFIG, DEFAULT_ENGINE_CONFIG])
    expect(notices).toEqual([DEVICE_RECOVERING_MESSAGE, DEVICE_RECOVERED_MESSAGE])
  })

  it('모든 시도가 실패하면 안내 띠를 내리고 세션에 포기를 알린다', async () => {
    const { recovery, world, log, notices, lose } = setup({}, CHOSEN)
    world.results = [false, false]
    lose()
    await vi.advanceTimersByTimeAsync(30)
    expect(log).toEqual(['stopForRestart', 'restart', 'restart', `gaveUp:${DEVICE_LOST_FAILED_MESSAGE}`])
    expect(notices).toEqual([DEVICE_RECOVERING_MESSAGE, null])
    expect(recovery.active).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(log).toHaveLength(4) // 더 시도하지 않는다
  })

  it('60초 안에 상한(3번)을 넘으면 다시 열지 않고 세션에 정지를 시킨다 — 오래된 분실은 창에서 빠진다', async () => {
    const { recovery, world, log, lose } = setup()
    for (let i = 0; i < 3; i++) {
      world.now = i * 1000
      lose()
      await vi.advanceTimersByTimeAsync(10)
    }
    expect(log.filter((l) => l === 'restart')).toHaveLength(3)
    world.now = 3000
    lose()
    await vi.advanceTimersByTimeAsync(100)
    expect(log[log.length - 1]).toBe(`stop:${DEVICE_LOST_REPEAT_MESSAGE}`)
    expect(log.filter((l) => l === 'restart')).toHaveLength(3)
    expect(recovery.active).toBe(false)

    // 창(60초)이 지나면 다시 재시작한다
    world.running = true
    world.now = 3000 + 60_000
    lose()
    await vi.advanceTimersByTimeAsync(10)
    expect(log.filter((l) => l === 'restart')).toHaveLength(4)
  })
})

describe('DeviceRecovery 드라이버 리셋 사다리', () => {
  it('같은 장치로만 간격을 두고 다시 시도한다 — 기본 장치로 넘어가지 않는다(#261 재리뷰 M1)', async () => {
    const { recovery, world, log, restarts, notices } = setup({}, CHOSEN)
    world.results = [false, false]
    recovery.onStats(RESET)
    await vi.advanceTimersByTimeAsync(10)
    expect(restarts).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(20)
    expect(restarts).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(29)
    expect(restarts).toHaveLength(2) // 세 번째 대기(30ms) 중
    await vi.advanceTimersByTimeAsync(1)
    expect(restarts.map((r) => r.config)).toEqual([CHOSEN, CHOSEN, CHOSEN])
    expect(log).toEqual(['stopForRestart', 'restart', 'restart', 'restart'])
    expect(notices).toEqual([DEVICE_RESET_RECOVERING_MESSAGE, DEVICE_RESET_RECOVERED_MESSAGE])
    expect(recovery.active).toBe(false)
  })

  it('모두 실패하면 마지막 엔진 시작 실패 사유를 붙여 포기를 알린다 — 사유가 없으면 고정 문구만', async () => {
    const { recovery, world, log, restarts, notices } = setup({}, CHOSEN)
    world.results = [false, false, false]
    recovery.onStats(RESET)
    await vi.advanceTimersByTimeAsync(60)
    expect(restarts.map((r) => r.config)).toEqual([CHOSEN, CHOSEN, CHOSEN])
    expect(log[log.length - 1]).toBe(`gaveUp:${deviceResetFailedMessage('실패 3')}`)
    expect(notices).toEqual([DEVICE_RESET_RECOVERING_MESSAGE, null])
    expect(deviceResetFailedMessage('실패 3')).toBe(`${DEVICE_RESET_FAILED_MESSAGE} (실패 3)`)
    expect(deviceResetFailedMessage(null)).toBe(DEVICE_RESET_FAILED_MESSAGE)
  })

  it('앞 재시작의 실패 사유는 새 재시작으로 넘어가지 않는다', async () => {
    const { recovery, world, log } = setup({ resetDelaysMs: [10] }, CHOSEN)
    recovery.startFailed('옛 사유')
    world.results = [false]
    world.failSilently = true // 사유 없이 실패한 시도(엔진 오류가 아니라 버려진 시작 등 — 세션이 startFailed를 부르지 않는 길)
    recovery.onStats(RESET)
    await vi.advanceTimersByTimeAsync(10)
    expect(log[log.length - 1]).toBe(`gaveUp:${DEVICE_RESET_FAILED_MESSAGE}`)
  })

  it('리셋 반복 상한은 장치 분실과 따로 센다(60초에 8번, #261 리뷰 M1)', async () => {
    const { recovery, world, log, lose } = setup({ resetDelaysMs: [10] })
    // 장치 분실 3번(분실 상한을 다 썼다)
    for (let i = 0; i < 3; i++) {
      world.now = i
      lose()
      await vi.advanceTimersByTimeAsync(10)
    }
    // 그래도 리셋은 8번까지 다시 연다
    for (let i = 0; i < 8; i++) {
      world.now = 100 + i
      recovery.onStats(RESET)
      await vi.advanceTimersByTimeAsync(10)
    }
    expect(log.filter((l) => l === 'restart')).toHaveLength(11)
    expect(log.filter((l) => l.startsWith('stop:'))).toEqual([])
    world.now = 200
    recovery.onStats(RESET)
    await vi.advanceTimersByTimeAsync(10)
    expect(log[log.length - 1]).toBe(`stop:${DEVICE_RESET_REPEAT_MESSAGE}`)
    expect(log.filter((l) => l === 'restart')).toHaveLength(11)
  })
})

describe('DeviceRecovery 취소·옛 세대', () => {
  it('대기 중 바깥 정지(cancel): 안내 띠를 내리고 그 뒤로 다시 열지 않는다(#263 리뷰 L-4)', async () => {
    const { recovery, log, notices } = setup()
    recovery.onStats(RESET)
    await vi.advanceTimersByTimeAsync(5)
    recovery.cancel()
    expect(recovery.active).toBe(false)
    expect(notices).toEqual([DEVICE_RESET_RECOVERING_MESSAGE, null])
    await vi.advanceTimersByTimeAsync(1000)
    expect(log).toEqual(['stopForRestart'])
    expect(notices).toHaveLength(2)
  })

  it('대기 중 정지 → 다시 시작 → 새 재시작: 깨어난 옛 반복문(옛 세대)이 끼어들지 않는다(#263 리뷰 L-4)', async () => {
    const { recovery, world, log, restarts, notices } = setup({ resetDelaysMs: [50, 50, 50] })
    recovery.onStats(RESET) // 옛 반복문: t=0에 첫 대기(50ms)
    await vi.advanceTimersByTimeAsync(10)
    recovery.cancel() // 사용자가 멈췄다
    const other: Start = { instrument: 'bass', config: { ...DEFAULT_ENGINE_CONFIG, bufferSize: 256 } }
    world.last = other // 다른 설정으로 다시 시작했다
    world.running = true
    recovery.engineStarted()
    world.now = 10
    recovery.onStats(RESET) // 새 반복문: t=10에 첫 대기(t=60에 깬다) — active가 다시 true
    expect(recovery.active).toBe(true)

    await vi.advanceTimersByTimeAsync(45) // t=55: 옛 반복문만 깼다 — 제 세대가 아니라 그만둔다
    expect(restarts).toEqual([])
    expect(recovery.active).toBe(true)

    await vi.advanceTimersByTimeAsync(10) // t=65: 새 반복문이 새 설정으로 한 번 연다
    expect(restarts).toEqual([other])
    expect(notices[notices.length - 1]).toBe(DEVICE_RESET_RECOVERED_MESSAGE)

    await vi.advanceTimersByTimeAsync(1000)
    expect(log.filter((l) => l === 'restart')).toHaveLength(1)
  })

  it('다시 여는 중에 바깥 정지가 오면 그 결과(성공이든 실패든)를 버린다 — 성공 안내도 포기 알림도 없다', async () => {
    for (const ok of [true, false]) {
      const { recovery, world, log, notices, lose } = setup({ lostDelaysMs: [10] })
      world.results = [ok]
      world.duringRestart = () => recovery.cancel()
      lose()
      await vi.advanceTimersByTimeAsync(1000)
      expect(log).toEqual(['stopForRestart', 'restart'])
      expect(notices).toEqual([DEVICE_RECOVERING_MESSAGE, null])
      expect(recovery.active).toBe(false)
    }
  })

  it('시도 중에 clientId가 바뀌어(재연결) 버려진 시도는 세지 않고 한 번 더 한다 — 두 번째부터는 센다(#208 재리뷰 L-6)', async () => {
    const { world, log, restarts, lose } = setup({}, CHOSEN)
    world.results = [false, false, false]
    world.duringRestart = () => { world.selfId = 'me2' }
    lose()
    await vi.advanceTimersByTimeAsync(10) // 첫 시도: 새 id 때문에 버려짐 → 세지 않는다
    world.duringRestart = () => { world.selfId = 'me3' }
    await vi.advanceTimersByTimeAsync(10) // 같은 시도(첫 대기 10ms)를 한 번 더 — 또 id가 바뀌어도 이번에는 센다
    expect(restarts.map((r) => r.config)).toEqual([CHOSEN, CHOSEN])
    await vi.advanceTimersByTimeAsync(20) // 마지막 시도(기본 장치)
    expect(restarts.map((r) => r.config)).toEqual([CHOSEN, CHOSEN, withDefaultDevices(CHOSEN)])
    expect(log[log.length - 1]).toBe(`gaveUp:${DEVICE_LOST_FAILED_MESSAGE}`)
  })

  it('반복 상한으로 멈춘 뒤에는 재시작 중이 아니다(세션의 정지가 cancel을 부른다)', async () => {
    const { recovery, world, log, notices, lose } = setup({ lostMaxRecoveries: 0 })
    lose()
    await vi.advanceTimersByTimeAsync(100)
    expect(log).toEqual([`stop:${DEVICE_LOST_REPEAT_MESSAGE}`])
    expect(notices).toEqual([])
    expect(recovery.active).toBe(false)
    expect(world.running).toBe(false)
  })

  it('dispose: 성공 안내를 지우려던 타이머를 정리한다', async () => {
    const { recovery, notices, lose } = setup()
    lose()
    await vi.advanceTimersByTimeAsync(10)
    expect(notices[notices.length - 1]).toBe(DEVICE_RECOVERED_MESSAGE)
    recovery.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(notices[notices.length - 1]).toBe(DEVICE_RECOVERED_MESSAGE)
  })
})

describe('withDefaultDevices', () => {
  it('장치 id를 비우고 입력 채널을 처음부터 잡는다(스테레오면 0·1)', () => {
    const mono = withDefaultDevices({ ...CHOSEN, channels: 1, inputChannels: [3] })
    expect(mono).toMatchObject({ inputDevice: null, outputDevice: null, inputChannels: [0], bufferSize: CHOSEN.bufferSize })
    expect(withDefaultDevices({ ...CHOSEN, channels: 2, inputChannels: [2, 3] }).inputChannels).toEqual([0, 1])
  })
})
