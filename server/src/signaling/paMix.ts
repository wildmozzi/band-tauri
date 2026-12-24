import { randomBytes } from 'crypto'
import type { StoredPaMix } from '../repositories/paMixRepository'
import type { Ctx } from './ctx'
import { PA_GAIN_MAX, PA_MAX_CHANNELS, type Msg, type PaChannel, type PaMixState, type PaSubscribeRejectReason } from './protocol'
import { TokenBucket } from './rateLimit'
import { isLoggedIn, send, type Registry } from './registry'
import type { RoomMetaStore } from './roomMeta'
import type { Client, WsDeps, WsLimits } from './types'

/**
 * 관객 PA — 관람 방송 전용 믹스 (P2-30 S1). 설계 docs/overhaul/audience-pa-design.md 1·2절, 계약 native-engine-design.md 5절.
 * 계층 2, `paMixes`(roomId → 믹스 값 + epoch·rev + 구독자 + 저장 상태)의 소유자. 맵은 내보내지 않는다.
 *
 * - **값은 서버가 방 단위로 가진다**(메모리가 살아 있는 값, DB는 방이 비거나 서버가 재시작한 뒤 다시 채우는 용도).
 * - **권한**: 조작·조회마다 `roomMeta.checkCapability(client, 'pa-control')`(지금은 DB 방장)를 묻는다. 클라이언트가 보낸
 *   isHost·userId·from은 읽지 않는다. 값을 미는 자리는 동기 코드라 수신자는 연결별 권한 캐시(`Client.member.caps`)로 정한다.
 * - **받는 사람**: 권한 있는 로그인 연결과, 구독이 받아들여진 방송 담당 한 명뿐. 서버는 방송 담당을 추측해 밀지 않는다 —
 *   방송을 시작한 앱이 `pa-mix-subscribe`를 보내고, 서버는 자기 연주자 목록에 앱과 같은 규칙(`expectedBroadcasterOf`)을 적용해
 *   그 한 명의 구독만 받는다. 그 밖의 연주자·관람자·익명은 어떤 값도 받지 않는다(거부 응답에도 값이 없다).
 * - 열쇠는 userId(연결마다 바뀌는 clientId는 저장할 수 없다). 내보낼 때 그 방의 지금 연주자 clientId(`peerId`)로 바꿔 싣는다.
 * - 저장소를 import하지 않는다. 읽기·쓰기는 주입된 `deps.fetchPaMix`·`deps.savePaMix`(없으면 메모리로만 돈다).
 */

/** 방송 담당 규칙 — 앱 `client/src/native/broadcastLogic.ts`의 `selectBroadcaster`와 같아야 한다(`fixtures/broadcaster-rule/cases.json`으로 둘 다 시험) */
export function expectedBroadcasterOf(performers: readonly { id: string; isHost: boolean }[]): string | null {
  if (performers.length === 0) return null
  const hosts = performers.filter(p => p.isHost).map(p => p.id).sort()
  if (hosts.length > 0) return hosts[0]
  return performers.map(p => p.id).sort()[0]
}

const DEFAULT_CHANNEL: PaChannel = { gain: 1, pan: 0, muted: false }
const isDefault = (c: PaChannel) => c.gain === 1 && c.pan === 0 && !c.muted
const validGain = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= PA_GAIN_MAX
const validPan = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= -1 && v <= 1
const validOp = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0

interface MixValues {
  master: number
  /** 열쇠 → 값. 기본값인 채널은 없다. 넣은 순서 = 마지막으로 바뀐 순서(상한을 넘으면 앞에서부터 버린다) */
  channels: Map<string, PaChannel>
}

/** 저장된 JSONB를 믿지 않고 다시 읽는다: 범위 밖 값은 기본값으로, 채널은 상한까지 */
export function parseStoredPaMix(raw: unknown): MixValues {
  const out: MixValues = { master: 1, channels: new Map() }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  const r = raw as { master?: unknown; channels?: unknown }
  const master = r.master && typeof r.master === 'object' ? (r.master as { gain?: unknown }).gain : undefined
  if (validGain(master)) out.master = master
  if (r.channels && typeof r.channels === 'object' && !Array.isArray(r.channels)) {
    for (const [key, v] of Object.entries(r.channels)) {
      if (out.channels.size >= PA_MAX_CHANNELS) break
      if (!v || typeof v !== 'object') continue
      const c = v as { gain?: unknown; pan?: unknown; muted?: unknown }
      const channel: PaChannel = { gain: validGain(c.gain) ? c.gain : 1, pan: validPan(c.pan) ? c.pan : 0, muted: c.muted === true }
      if (!isDefault(channel)) out.channels.set(key, channel)
    }
  }
  return out
}

interface RoomPa extends MixValues {
  /** 이 상태를 메모리에 올릴 때 만든 무작위 문자열. 서버 재시작·방 비움 뒤에는 달라진다 */
  epoch: string
  /** 1부터, 믹스 값이 바뀔 때마다 +1 */
  rev: number
  /** loading: 처음 읽는 중 · loaded · unloaded: 읽기에 실패해 기본값으로 도는 중(읽기에 성공할 때까지 쓰지 않는다) */
  phase: 'loading' | 'loaded' | 'unloaded'
  /** 처음 읽기가 끝나면(성공이든 실패든) 풀린다. 그동안 온 조작·구독은 이 뒤에 순서대로 처리된다 */
  ready: Promise<void>
  /** 방별 읽기·쓰기 줄(Promise 체인 하나): 읽기는 진행 중인 쓰기 뒤에, 쓰기는 진행 중인 읽기 뒤에 */
  io: Promise<void>
  /** 저장돼 있던 값을 읽는 데 성공했다 — 이런 방만 DB에 쓴다(읽지 못한 채 쓰면 저장돼 있던 믹스를 기본값으로 덮는다) */
  writable: boolean
  dirty: boolean
  /** dirty가 된 때(쓰기 시작·성공 때 지운다): 조작이 쉬지 않고 이어져도 이때부터 paSaveMaxWaitMs 안에 한 번은 쓴다 */
  dirtySince?: number
  /** DB 쓰기가 진행 중이다(dirty는 이미 내려가 있다) — 종료 쓰기가 이것도 기다린다 */
  saving: boolean
  /** 방이 빈 뒤 실패한 쓰기 횟수(실패하면 항목을 남기고 다시 쓴다, 상한 EMPTY_SAVE_ATTEMPTS) */
  emptyAttempts: number
  /** 쓰기가 실패했다: 이때까지는 타이머로 다시 쓰지 않는다(조작이 이어져도 — 실패하는 DB에 조작마다 쓰지 않게). 성공하면 지운다 */
  retryAt?: number
  /** 타이머가 세운 쓰기가 줄에서 기다리는 중이다 — 또 세우지 않는다(느리게 실패하는 DB에서 줄이 쌓이지 않게) */
  saveQueued: boolean
  updatedBy: string | null
  /** unloaded인 동안 만진 것: 다시 읽기에 성공하면 저장 값 위에 이것만 덮는다 */
  touched: Set<string>
  touchedMaster: boolean
  resetWhileUnloaded: boolean
  saveTimer?: ReturnType<typeof setTimeout>
  loadTimer?: ReturnType<typeof setTimeout>
  loadRetryMs: number
  /** 구독이 받아들여진 방송 담당의 clientId (방마다 최대 한 명) */
  subscriber: string | null
  /** 마지막으로 바꾼 사람 */
  by: { clientId: string; nickname: string } | null
  /** 마지막으로 보낸 "연주자 목록 + 구독자" — 바뀌었을 때만 다시 보낸다 */
  sig: string
  lastFailLog: number
}

const WRITE_FAIL_LOG_MS = 60_000
const RATE_NOTICE_MS = 100
/** 빈 방의 쓰기 시도 상한(처음 + 다시 쓰기). 다 실패하면 로그를 남기고 메모리 항목을 버린다 — 빈 방 항목이 끝없이 남지 않게 */
const EMPTY_SAVE_ATTEMPTS = 5

export function createPaMix(registry: Registry, roomMeta: RoomMetaStore, deps: Pick<WsDeps, 'fetchPaMix' | 'savePaMix'>, limits: WsLimits, insecureDevMode: boolean, tableClock: () => number = Date.now) {
  const paMixes = new Map<string, RoomPa>()
  /** `room_pa_mix`가 없다(마이그레이션 017 전): 이 프로세스의 저장을 끈다. paTableRecheckMs마다 새 방을 올릴 때 다시 확인한다 */
  let tableMissing = false
  let tableCheckedAt = 0
  /** 권한 확인이 DB 오류로 끝난(마지막으로 읽은 값으로 판단한) 연결: PA 상태가 없는 방이어도 하트비트가 다시 묻는다 */
  const recheck = new Set<string>()

  const loggedIn = (c: Client) => isLoggedIn(c, insecureDevMode)
  /** 채널 열쇠: userId(개발 모드는 서버가 정한 dev-<clientId>, DB에 쓰지 않는다). userId 없는 연결은 개발 모드에서만 clientId */
  const keyOf = (c: Client): string | undefined => c.auth.userId ?? (insecureDevMode ? c.id : undefined)
  const canControl = (c: Client) => loggedIn(c) && c.member.caps?.paControl === true
  const own = (c: Client) => (c.pa ??= { set: new TokenBucket(limits.paSetBurst, limits.paSetPerSec), ackOp: 0, lastRateNotice: 0 })
  /** 비동기 처리 뒤: 이 연결이 아직 그 Client이고 그 방에 있는가 (server-architecture 1.2-9) */
  const still = (c: Client, roomId: string) => registry.getClient(c.id) === c && c.member.roomId === roomId

  /** 현재 연주자 = 서버의 `perform.isPerforming`이 true인 연결(연주하지 않는 방장은 아니다) */
  const performersOf = (roomId: string) => registry.roomMembers(roomId).filter(c => c.perform.isPerforming && keyOf(c) !== undefined)
  const expectedBroadcaster = (roomId: string) =>
    expectedBroadcasterOf(performersOf(roomId).map(c => ({ id: c.id, isHost: c.member.isHost })))

  // ---------- 보내기 ----------

  /** 받는 사람 하나에게 줄 상태. `broadcaster`·`by`는 권한자에게만, `ackOp`는 그 연결의 값 */
  function stateFor(room: RoomPa, roomId: string, c: Client): { type: 'pa-mix-state' } & PaMixState {
    const control = canControl(c)
    return {
      type: 'pa-mix-state',
      epoch: room.epoch,
      rev: room.rev,
      canControl: control,
      ackOp: c.pa?.ackOp ?? 0,
      master: { gain: room.master },
      channels: performersOf(roomId).map(p => ({ peerId: p.id, ...(room.channels.get(keyOf(p)!) ?? DEFAULT_CHANNEL) })),
      ...(control ? { broadcaster: room.subscriber, ...(room.by ? { by: { ...room.by } } : {}) } : {}),
    }
  }

  const signature = (room: RoomPa, roomId: string) => `${performersOf(roomId).map(c => c.id).join(',')}|${room.subscriber ?? ''}`

  /** 수신자 전원(권한자 + 구독자)에게 현재 상태 */
  function broadcast(room: RoomPa, roomId: string) {
    room.sig = signature(room, roomId)
    for (const c of registry.roomMembers(roomId)) {
      if (canControl(c) || c.id === room.subscriber) send(c.conn.ws, stateFor(room, roomId, c))
    }
  }

  // ---------- 읽기·쓰기 ----------

  function noteNoTable() {
    tableCheckedAt = tableClock()
    if (tableMissing) return
    tableMissing = true
    console.warn('[PA] room_pa_mix table is missing (migration 017 not applied) - audience PA mixes are kept in memory only')
  }

  function logFailure(room: RoomPa, what: string, err: unknown) {
    const now = Date.now()
    if (now - room.lastFailLog < WRITE_FAIL_LOG_MS) return
    room.lastFailLog = now
    console.warn(`[PA] ${what}:`, err instanceof Error ? err.message : err)
  }

  /** 줄 뒤에 세운다. 실패해도 줄은 이어진다 */
  function enqueue(room: RoomPa, task: () => Promise<void> | void): Promise<void> {
    room.io = room.io.then(task).catch(err => console.error('[PA] io task failed:', err))
    return room.io
  }

  /** 처음 읽기. 저장소가 없거나 테이블이 없으면 기본값으로 메모리에서만 돈다(writable=false) */
  async function load(roomId: string, room: RoomPa): Promise<void> {
    if (!deps.fetchPaMix || insecureDevMode || (tableMissing && tableClock() - tableCheckedAt < limits.paTableRecheckMs)) {
      room.phase = 'loaded'
      return
    }
    try {
      const r = await deps.fetchPaMix(roomId)
      if (r.status === 'no-table') {
        noteNoTable()
      } else {
        if (tableMissing) console.log('[PA] room_pa_mix table found - audience PA mixes are saved again')
        tableMissing = false
        const stored = parseStoredPaMix(r.mix)
        room.master = stored.master
        room.channels = stored.channels
        room.writable = true
      }
      room.phase = 'loaded'
    } catch (err) {
      // "행 없음"이 아니다: 기본값으로 돌되 읽기에 성공할 때까지 쓰지 않는다
      room.phase = 'unloaded'
      logFailure(room, `failed to read the mix of room ${roomId.slice(0, 8)} - using defaults, not saving until it can be read`, err)
      scheduleReload(roomId, room)
    }
  }

  function scheduleReload(roomId: string, room: RoomPa) {
    if (room.loadTimer) clearTimeout(room.loadTimer)
    room.loadTimer = setTimeout(() => {
      room.loadTimer = undefined
      void enqueue(room, () => reload(roomId, room))
    }, room.loadRetryMs)
    room.loadTimer.unref?.()
    room.loadRetryMs = Math.min(room.loadRetryMs * 2, limits.paLoadRetryMaxMs)
  }

  /** 읽기 실패 뒤 다시 읽기: 성공하면 저장돼 있던 값을 바탕에 깔고 그동안 만진 채널(과 전체 음량)만 덮는다 */
  async function reload(roomId: string, room: RoomPa): Promise<void> {
    if (paMixes.get(roomId) !== room || room.phase !== 'unloaded' || !deps.fetchPaMix) return
    let r: Awaited<ReturnType<NonNullable<WsDeps['fetchPaMix']>>>
    try {
      r = await deps.fetchPaMix(roomId)
    } catch (err) {
      logFailure(room, `still cannot read the mix of room ${roomId.slice(0, 8)}`, err)
      if (paMixes.get(roomId) === room) scheduleReload(roomId, room)
      return
    }
    if (paMixes.get(roomId) !== room) return
    if (r.status === 'no-table') {
      noteNoTable()
      room.phase = 'loaded'
      return
    }
    const base: MixValues = room.resetWhileUnloaded ? { master: 1, channels: new Map() } : parseStoredPaMix(r.mix)
    for (const key of room.touched) {
      const mine = room.channels.get(key)
      base.channels.delete(key)
      if (mine) base.channels.set(key, mine)
    }
    if (room.touchedMaster) base.master = room.master
    room.master = base.master
    room.channels = base.channels
    trim(room, roomId)
    room.touched.clear()
    room.touchedMaster = false
    room.resetWhileUnloaded = false
    room.phase = 'loaded'
    room.writable = true
    room.rev++
    console.log(`[PA] read the mix of room ${roomId.slice(0, 8)} after a failure - merged and saving again`)
    broadcast(room, roomId)
    if (room.dirty) scheduleSave(roomId, room)
  }

  const savable = (room: RoomPa) => room.dirty && room.phase === 'loaded' && room.writable && !!deps.savePaMix && !tableMissing

  function serialize(room: RoomPa): StoredPaMix {
    const channels: StoredPaMix['channels'] = {}
    for (const [key, c] of room.channels) channels[key] = { ...c }
    return { v: 1, master: { gain: room.master }, channels }
  }

  /**
   * 쓰기 한 번(줄 안에서). 실패하면 dirty를 남기고 다시 쓸 수 있는 때(`retryAt`)를 적는다 — 다시 거는 것은 부른 쪽(`runSave`)이 한다.
   * "테이블 없음"도 쓰지 못한 것이다: dirty를 남긴다(테이블이 돌아오면 다음 쓰기에서 나간다). 합주를 막지 않는다
   */
  async function save(roomId: string, room: RoomPa): Promise<void> {
    if (!savable(room)) return
    const since = room.dirtySince
    room.dirty = false
    room.dirtySince = undefined
    room.saving = true
    const unsaved = () => {
      room.dirty = true
      room.dirtySince ??= since ?? Date.now()
    }
    try {
      if (await deps.savePaMix!(roomId, serialize(room), room.updatedBy) === 'no-table') {
        noteNoTable()
        unsaved()
      } else {
        room.retryAt = undefined
      }
    } catch (err) {
      unsaved()
      room.retryAt = Date.now() + limits.paSaveRetryMs
      logFailure(room, `failed to save the mix of room ${roomId.slice(0, 8)}`, err)
    } finally {
      room.saving = false
    }
  }

  /**
   * 타이머·방 비움이 세우는 쓰기(줄 안에서): 쓰고, 그 뒤의 일을 **한 곳에서** 정한다.
   * - 방에 사람이 있다: 쓰지 못한 값이 남았으면 paSaveRetryMs 뒤 다시 쓴다.
   * - 방이 비었다: 썼으면(또는 쓸 것이 없으면) 항목을 지운다. 실패했으면 항목(값·dirty)을 남기고 다시 쓰되 EMPTY_SAVE_ATTEMPTS번까지 —
   *   다 실패하면 로그를 남기고 버린다(빈 방 항목이 끝없이 남지 않게). 방이 비기 전에 시작한 쓰기가 빈 뒤에 실패해도 같은 길이다.
   *   그 사이 누가 들어오면 메모리 값을 그대로 쓴다(옛 DB 값을 읽어 마지막 조작을 잃지 않게, epoch도 그대로).
   */
  async function runSave(roomId: string, room: RoomPa): Promise<void> {
    await save(roomId, room)
    if (paMixes.get(roomId) !== room) return
    const unsaved = savable(room)
    if (registry.roomSize(roomId) > 0) {
      if (unsaved && !room.saveTimer) scheduleSave(roomId, room, limits.paSaveRetryMs)
      return
    }
    if (unsaved) {
      if (++room.emptyAttempts < EMPTY_SAVE_ATTEMPTS) return scheduleSave(roomId, room, limits.paSaveRetryMs)
      console.warn(`[PA] giving up saving the mix of empty room ${roomId.slice(0, 8)} after ${room.emptyAttempts} attempts - the last operations are lost`)
    }
    clearRoomTimers(room)
    paMixes.delete(roomId)
  }

  /** runSave를 줄에 세운다. 이미 서 있으면 또 세우지 않는다(그 쓰기가 돌 때의 값을 쓴다) */
  function queueSave(roomId: string, room: RoomPa) {
    if (room.saveQueued) return
    room.saveQueued = true
    void enqueue(room, () => {
      room.saveQueued = false
      return runSave(roomId, room)
    })
  }

  /**
   * 쓰기를 건다(있던 타이머는 바꾼다). delayMs를 주지 않으면 디바운스 — 단 dirty가 된 뒤 paSaveMaxWaitMs를 넘기지 않고(조작이 쉬지 않고
   * 이어져도 쓴다), 쓰기가 실패한 뒤에는 `retryAt` 전으로 당기지 않는다(조작마다 실패하는 쓰기를 보내지 않는다)
   */
  function scheduleSave(roomId: string, room: RoomPa, delayMs?: number) {
    if (room.saveTimer) clearTimeout(room.saveTimer)
    const now = Date.now()
    const debounce = Math.max(0, Math.min(limits.paSaveDebounceMs, (room.dirtySince ?? now) + limits.paSaveMaxWaitMs - now))
    const delay = delayMs ?? Math.max(debounce, (room.retryAt ?? 0) - now)
    room.saveTimer = setTimeout(() => {
      room.saveTimer = undefined
      queueSave(roomId, room)
    }, delay)
    room.saveTimer.unref?.()
  }

  function clearRoomTimers(room: RoomPa) {
    if (room.saveTimer) clearTimeout(room.saveTimer)
    if (room.loadTimer) clearTimeout(room.loadTimer)
    room.saveTimer = room.loadTimer = undefined
  }

  /** 그 방의 PA 상태(없으면 올린다 — 읽기 시작). 권한자 입장·조회·조작·방송 구독에서만 부른다 */
  function entry(roomId: string): RoomPa {
    let room = paMixes.get(roomId)
    if (room) return room
    const idle = Promise.resolve()
    room = {
      epoch: randomBytes(9).toString('base64url'), rev: 1, master: 1, channels: new Map(),
      phase: 'loading', ready: idle, io: idle, writable: false, dirty: false, saving: false, emptyAttempts: 0, saveQueued: false, updatedBy: null,
      touched: new Set(), touchedMaster: false, resetWhileUnloaded: false, loadRetryMs: limits.paLoadRetryMinMs,
      subscriber: null, by: null, sig: '', lastFailLog: 0,
    }
    const created = room
    room.ready = room.io = load(roomId, created).catch(err => {
      created.phase = 'loaded'
      console.error('[PA] load failed:', err)
    })
    paMixes.set(roomId, room)
    return room
  }

  /** 상태를 올리고 처음 읽기가 끝날 때까지 기다린다. 그 뒤 이어지는 코드는 동기로 반영한다 */
  async function ready(roomId: string): Promise<RoomPa> {
    const room = entry(roomId)
    await room.ready
    return room
  }

  /** 채널 수 상한: 넘으면 방에 없는 사람의 가장 오래된 값부터 버린다 */
  function trim(room: RoomPa, roomId: string) {
    if (room.channels.size <= PA_MAX_CHANNELS) return
    const present = new Set(registry.roomMembers(roomId).map(keyOf))
    for (const key of room.channels.keys()) {
      if (room.channels.size <= PA_MAX_CHANNELS) break
      if (!present.has(key)) room.channels.delete(key)
    }
  }

  /** 값이 바뀌었다: rev를 올리고 수신자 전원(보낸 사람 포함)에게 보내고 쓰기를 건다 */
  function changed(room: RoomPa, roomId: string, client: Client) {
    room.rev++
    room.by = { clientId: client.id, nickname: client.member.nickname }
    if (!room.dirty) room.dirtySince = Date.now()
    room.dirty = true
    room.updatedBy = client.auth.userId ?? null
    if (room.phase === 'loaded') scheduleSave(roomId, room)
    broadcast(room, roomId)
  }

  // ---------- 권한 캐시 ----------

  /**
   * 이 연결의 PA 조절 권한을 DB로 다시 묻고(조작과 같은 짧은 캐시) 연결별 캐시를 갱신한다. 바뀌었으면 `pa-mix-access`로 알린다 —
   * 얻은 사람에게는 상태도 보낸다(탭이 없어 스스로 물을 수 없다). `announce`(입장·세션 재개)면 바뀌지 않았어도 권한자에게 다시 보낸다.
   * 권한을 가진 적 없는 사람에게는 아무것도 보내지 않는다(PA가 있는지도 모른다). 돌려주는 값 = 지금 권한이 있는가
   */
  async function refreshCaps(client: Client, announce = false): Promise<boolean> {
    const roomId = client.member.roomId
    if (!roomId || !loggedIn(client)) return false
    const { allowed, stale } = await roomMeta.checkCapability(client, 'pa-control', limits.metronomeHostCheckMs)
    if (!still(client, roomId)) {
      recheck.delete(client.id)
      return false
    }
    // DB를 읽지 못했다: 하트비트에서 다시 묻는다(입장 때 실패하면 방장인데도 탭이 없다). 개발 모드는 늘 stale이라 제외
    if (stale && !insecureDevMode) recheck.add(client.id)
    else recheck.delete(client.id)
    const before = client.member.caps?.paControl ?? false
    client.member.caps = { paControl: allowed, checkedAt: Date.now() }
    if (allowed !== before || (announce && allowed)) {
      send(client.conn.ws, { type: 'pa-mix-access', canControl: allowed })
      if (allowed) void pushState(roomId, client)
    }
    return allowed
  }

  async function pushState(roomId: string, client: Client) {
    const room = await ready(roomId)
    if (!still(client, roomId) || !canControl(client)) return
    send(client.conn.ws, stateFor(room, roomId, client))
    // 아직 아무에게도 보낸 적 없는 상태(방금 올렸다)면 지금 모양을 기억한다 — 바로 뒤의 sync가 같은 상태를 한 번 더 보내지 않게.
    // 그때 다른 수신자는 없다: 권한자는 저마다 여기로 받고, 구독자는 broadcast 없이 생기지 않는다
    if (!room.sig) room.sig = signature(room, roomId)
  }

  /** 입장·세션 재개 뒤(room-state 다음): 권한자면 `pa-mix-access` + `pa-mix-state` */
  function onMemberJoined(client: Client) {
    if (!client.member.roomId || !loggedIn(client)) return
    refreshCaps(client, true).catch(err => console.error('[PA] capability check failed:', err))
  }

  // ---------- 구독 ----------

  /**
   * 연주자·방장·엔진 상태가 바뀌었다: 구독자가 더는 방송 담당이 아니면 구독을 풀고(그 사람에게는 더 보내지 않는다),
   * 연주자 목록이나 구독자가 달라졌으면 수신자에게 새 상태(`channels`·`broadcaster`)를 보낸다. rev는 그대로다.
   */
  function sync(roomId: string) {
    const room = paMixes.get(roomId)
    if (!room) return
    if (room.phase === 'loading') {
      // 읽는 중: 끝난 뒤에 한 번 맞춘다(그 사이 방송은 기본 믹스)
      void room.ready.then(() => { if (paMixes.get(roomId) === room) syncNow(room, roomId) })
      return
    }
    syncNow(room, roomId)
  }

  function syncNow(room: RoomPa, roomId: string) {
    if (room.subscriber) {
      const s = registry.getClient(room.subscriber)
      if (!s || s.member.roomId !== roomId || !s.perform.isPerforming || !s.native.active || expectedBroadcaster(roomId) !== s.id) {
        room.subscriber = null
      }
    }
    // sig가 비어 있으면 아직 아무도 이 상태를 받지 않았다(수신자는 pushState·구독으로 처음 받는다): 여기서 먼저 보내면 같은 상태가 두 번 간다
    if (room.sig && signature(room, roomId) !== room.sig) broadcast(room, roomId)
  }

  /** 퇴장 정리 6단계 (membership.handleLeave): 나간 사람은 이미 방 멤버가 아니다 */
  function onMemberLeft(roomId: string, _clientId: string) {
    sync(roomId)
  }

  /** 연주 시작·중단(performers)·관람자로 내려짐(requests) */
  function onPerformersChanged(roomId: string) {
    sync(roomId)
  }

  /** 엔진이 내려갔다(native-leave): 그 연결이 구독자였으면 풀린다 */
  function onEngineDown(roomId: string, _clientId: string) {
    sync(roomId)
  }

  /**
   * 방이 비었다(퇴장 정리 7단계): 구독을 지우고, 바뀐 값이 있으면 바로 쓴다(`runSave`). 항목은 쓰기가 끝난 뒤 **그때도 방이 비어 있을 때만**
   * 지운다 — 그 전에 누가 다시 들어오면 메모리 값을 그대로 쓴다.
   */
  function onRoomEmpty(roomId: string) {
    const room = paMixes.get(roomId)
    if (!room) return
    room.subscriber = null
    room.sig = ''
    if (room.saveTimer) clearTimeout(room.saveTimer)
    room.saveTimer = undefined
    room.emptyAttempts = 0
    queueSave(roomId, room)
  }

  // ---------- 핸들러 본체 ----------

  const deny = (ws: Client['conn']['ws']) =>
    send(ws, { type: 'error', code: 'pa-not-allowed', message: '관객 PA를 조절할 권한이 없습니다.' })

  /**
   * 조회·조작의 앞부분: 로그인 → 권한(DB, await) → 방 재확인 → 상태 읽기(await) → 다시 확인.
   * 통과하면 상태를 돌려준다(그 뒤는 동기). 거부면 `pa-not-allowed`를 보내고(값 없음) null. 방을 옮겼으면 조용히 null
   */
  async function authorize(ws: Client['conn']['ws'], client: Client, roomId: string): Promise<RoomPa | null> {
    if (!loggedIn(client)) {
      deny(ws)
      return null
    }
    const allowed = await refreshCaps(client)
    if (!still(client, roomId)) return null
    if (!allowed) {
      deny(ws)
      return null
    }
    const room = await ready(roomId)
    if (!still(client, roomId)) return null
    if (!canControl(client)) {
      deny(ws)
      return null
    }
    return room
  }

  /** `pa-mix-get` — 권한자만. 보낸 사람에게만 답하고 rev를 올리지 않는다 */
  async function get(ws: Client['conn']['ws'], client: Client, roomId: string) {
    const room = await authorize(ws, client, roomId)
    if (room) send(ws, stateFor(room, roomId, client))
  }

  /** `pa-mix-set { op, target: { peerId } | 'master', gain?, pan?, muted? }` — 바뀐 값만 */
  async function set(ws: Client['conn']['ws'], client: Client, roomId: string, msg: Msg) {
    const room = await authorize(ws, client, roomId)
    if (!room) return
    const invalid = () => send(ws, { type: 'error', code: 'pa-invalid', message: '관객 PA 값이 올바르지 않습니다.' })
    const { op, target, gain, pan, muted } = msg
    if (!validOp(op)) return invalid()
    if ((gain !== undefined && !validGain(gain)) || (pan !== undefined && !validPan(pan)) || (muted !== undefined && typeof muted !== 'boolean')) return invalid()

    let differs = false
    if (target === 'master') {
      if (gain === undefined) return invalid()
      differs = gain !== room.master
      room.master = gain as number
      if (differs && room.phase === 'unloaded') room.touchedMaster = true
    } else {
      const peerId = target && typeof target === 'object' && !Array.isArray(target) ? (target as { peerId?: unknown }).peerId : undefined
      if (typeof peerId !== 'string') return invalid()
      if (gain === undefined && pan === undefined && muted === undefined) return invalid()
      // 대상은 그 방의 현재 연주자여야 한다(연주하지 않는 방장·관람자·다른 방 사람은 채널이 없다)
      const peer = registry.getClient(peerId)
      const key = peer && peer.member.roomId === roomId && peer.perform.isPerforming ? keyOf(peer) : undefined
      if (key === undefined) {
        send(ws, { type: 'error', code: 'pa-unknown-channel', message: '그 연주자의 채널이 없습니다.' })
        return
      }
      const cur = room.channels.get(key) ?? DEFAULT_CHANNEL
      const next: PaChannel = {
        gain: (gain as number | undefined) ?? cur.gain,
        pan: ((pan as number | undefined) ?? cur.pan) || 0, // -0 → 0
        muted: (muted as boolean | undefined) ?? cur.muted,
      }
      differs = next.gain !== cur.gain || next.pan !== cur.pan || next.muted !== cur.muted
      if (differs) {
        room.channels.delete(key)
        if (!isDefault(next)) room.channels.set(key, next)
        trim(room, roomId)
        if (room.phase === 'unloaded') room.touched.add(key)
      }
    }
    const mine = own(client)
    mine.ackOp = Math.max(mine.ackOp, op)
    if (differs) changed(room, roomId, client)
    else send(ws, stateFor(room, roomId, client)) // 같은 값: rev는 그대로, 보낸 사람에게 ackOp만 알린다
  }

  /** `pa-mix-reset { op }` — 전원 0 dB·가운데·음소거 없음, 전체 0 dB */
  async function reset(ws: Client['conn']['ws'], client: Client, roomId: string, msg: Msg) {
    const room = await authorize(ws, client, roomId)
    if (!room) return
    if (!validOp(msg.op)) {
      send(ws, { type: 'error', code: 'pa-invalid', message: '관객 PA 값이 올바르지 않습니다.' })
      return
    }
    // 읽지 못한 방은 저장돼 있던 값을 모른다: 초기화는 늘 "바뀜"이고, 다시 읽어도 저장 값을 깔지 않는다
    const differs = room.master !== 1 || room.channels.size > 0 || room.phase === 'unloaded'
    room.master = 1
    room.channels.clear()
    if (room.phase === 'unloaded') {
      room.resetWhileUnloaded = true
      room.touched.clear()
      room.touchedMaster = false
    }
    const mine = own(client)
    mine.ackOp = Math.max(mine.ackOp, msg.op)
    if (differs) changed(room, roomId, client)
    else send(ws, stateFor(room, roomId, client))
  }

  /**
   * `pa-mix-subscribe` — "내가 방송 중이다". 받아 주는 조건(설계 2.1절): ① 로그인한 이 방의 연결 ② 연주 중 ③ 엔진 켬
   * ④ 서버가 아는 연주자 목록에 앱과 같은 규칙을 적용한 결과가 이 연결(확인 직전에 방장 여부를 DB로 다시 읽는다).
   * ④가 없으면 연주자는 누구든 이 한 줄로 값을 읽는다. 거부(`pa-subscribe-rejected`)에는 값을 싣지 않는다.
   * 받아들이면 그 사람에게 상태를, 권한자에게 `broadcaster`가 바뀐 상태를 보낸다(rev는 그대로). 여러 번 보내도 된다
   */
  async function subscribe(ws: Client['conn']['ws'], client: Client, roomId: string) {
    const reject = (reason: PaSubscribeRejectReason) =>
      send(ws, { type: 'error', code: 'pa-subscribe-rejected', reason, message: '방송 담당만 관객 PA 값을 받을 수 있습니다.' })
    const notReady = (): PaSubscribeRejectReason | null =>
      !loggedIn(client) || !client.perform.isPerforming || keyOf(client) === undefined ? 'not-performing' : !client.native.active ? 'engine-off' : null
    const early = notReady()
    if (early) return reject(early)
    await refreshCaps(client) // checkHost(짧은 캐시): member.isHost와 권한 캐시를 함께 새로 읽는다
    if (!still(client, roomId)) return
    const room = await ready(roomId)
    if (!still(client, roomId)) return
    const why = notReady() ?? (expectedBroadcaster(roomId) !== client.id ? 'not-broadcaster' : null)
    if (why) return reject(why)
    const replaced = room.subscriber !== client.id
    room.subscriber = client.id
    if (replaced) {
      console.log(`[PA] ${client.id.slice(0, 8)} subscribed as the broadcaster of room ${roomId.slice(0, 8)}`)
      broadcast(room, roomId) // 구독자 자신과 권한자(broadcaster가 바뀜). 앞선 구독자는 수신자에서 빠진다
    } else {
      send(ws, stateFor(room, roomId, client))
    }
  }

  /** `pa-mix-unsubscribe` — 방송을 그만뒀다. 구독이 없어도 오류가 아니다 */
  function unsubscribe(client: Client, roomId: string) {
    const room = paMixes.get(roomId)
    if (!room || room.subscriber !== client.id) return
    room.subscriber = null
    if (room.phase === 'loading') return
    broadcast(room, roomId)
  }

  // ---------- 연결·서버 단위 ----------

  /**
   * `pa-mix-set` 속도 제한(연결당, signaling/connection이 부른다). 전용 버킷은 **권한이 확인된 연결만** 쓴다(연결별 권한 캐시 — DB를 묻지 않는다).
   * 그 밖의 연결(익명·관람자·방 밖·권한 없는 연주자)은 null → 일반 버킷으로 간다: 거부될 메시지에 한도를 더 주지 않는다
   */
  function takeSet(client: Client): boolean | null {
    if (!client.member.roomId || !canControl(client)) return null
    return own(client).set.take()
  }

  /** 속도 제한에 걸렸음을 알린다(100 ms에 한 번). 앱은 되돌리지 않고 마지막 값을 잠시 뒤 한 번 더 보낸다 */
  function noteRateLimited(ws: Client['conn']['ws'], client: Client) {
    const mine = own(client)
    const now = Date.now()
    if (now - mine.lastRateNotice < RATE_NOTICE_MS) return
    mine.lastRateNotice = now
    send(ws, { type: 'error', code: 'pa-rate-limited', message: '관객 PA 조작을 너무 자주 보냈습니다.' })
  }

  /**
   * 하트비트: PA 상태가 올라와 있는 방의 로그인 연결 권한을 다시 묻고(권한 회수가 최대 약 한 주기 안에 반영된다),
   * 방장 여부가 조용히 바뀌어 방송 담당이 달라졌으면 구독을 맞춘다. 유예 중인 연결은 건너뛴다
   */
  function sweep(now: number, isSuspended: (clientId: string) => boolean) {
    const due = (c: Client) => loggedIn(c) && !isSuspended(c.id) && now - (c.member.caps?.checkedAt ?? 0) >= limits.heartbeatMs / 2
    const again = (c: Client, roomId: string) =>
      refreshCaps(c).then(() => sync(roomId), err => console.error('[PA] capability check failed:', err))
    for (const roomId of paMixes.keys()) {
      for (const c of registry.roomMembers(roomId)) if (due(c)) again(c, roomId)
    }
    // PA 상태가 없는 방: 권한 확인이 DB 오류로 끝난 연결만 다시 묻는다(입장 때 실패한 방장이 탭을 얻도록). 방마다 조회하지 않는다
    for (const id of recheck) {
      const c = registry.getClient(id)
      const roomId = c?.member.roomId
      if (!c || !roomId) recheck.delete(id)
      else if (!paMixes.has(roomId) && due(c)) again(c, roomId)
    }
  }

  /**
   * 서버 정상 종료: 바뀐 방 전부를 한 번 쓰고, **이미 진행 중인 쓰기**(디바운스·방 비움 쓰기가 DB에 가 있는 방 — dirty는 내려가 있다)도
   * 끝날 때까지 기다린다. 진행 중이던 쓰기가 실패했으면 그 뒤에 세운 쓰기가 한 번 더 시도한다.
   * timeoutMs를 넘으면 기다리지 않고 돌아온다(호출부가 로그를 남기고 끝낸다).
   * rooms = 쓰려고 한 방 수, failed = 그 가운데 쓰기가 끝났지만 저장되지 않은 방 수(시간 초과로 끝을 보지 못한 방은 세지 않는다)
   */
  async function flush(timeoutMs: number): Promise<{ rooms: number; failed: number; timedOut: boolean }> {
    const pending: Promise<void>[] = []
    let failed = 0
    for (const [roomId, room] of paMixes) {
      if (!savable(room) && !room.saving) continue
      if (room.saveTimer) clearTimeout(room.saveTimer)
      room.saveTimer = undefined
      pending.push(enqueue(room, async () => {
        await save(roomId, room)
        if (room.dirty) failed++
      }))
    }
    if (pending.length === 0) return { rooms: 0, failed: 0, timedOut: false }
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(true), timeoutMs) })
    const timedOut = await Promise.race([Promise.all(pending).then(() => false), timeout])
    if (timer) clearTimeout(timer)
    return { rooms: pending.length, failed, timedOut }
  }

  /** 서버 종료: 타이머 정리 */
  function clearTimers() {
    for (const room of paMixes.values()) clearRoomTimers(room)
  }

  /** 테스트·관측용: PA 상태가 올라와 있는 방 수 */
  function size(): number {
    return paMixes.size
  }

  return {
    get, set, reset, subscribe, unsubscribe,
    onMemberJoined, onMemberLeft, onPerformersChanged, onEngineDown, onRoomEmpty,
    takeSet, noteRateLimited, sweep, flush, clearTimers, size,
  }
}

export type PaMixStore = ReturnType<typeof createPaMix>

/** 관객 PA 핸들러가 쓰는 공용 서비스 조각 (전체 모양은 dispatch.ts SignalingServices) */
export interface PaMixSvc {
  paMix: PaMixStore
}

/** `pa-mix-get {}` — 방 밖이면 무시 */
export async function handlePaMixGet(ctx: Ctx<PaMixSvc>, _msg: Msg): Promise<void> {
  const roomId = ctx.client.member.roomId
  if (roomId) await ctx.svc.paMix.get(ctx.ws, ctx.client, roomId)
}

/** `pa-mix-set { op, target, gain?, pan?, muted? }` */
export async function handlePaMixSet(ctx: Ctx<PaMixSvc>, msg: Msg): Promise<void> {
  const roomId = ctx.client.member.roomId
  if (roomId) await ctx.svc.paMix.set(ctx.ws, ctx.client, roomId, msg)
}

/** `pa-mix-reset { op }` */
export async function handlePaMixReset(ctx: Ctx<PaMixSvc>, msg: Msg): Promise<void> {
  const roomId = ctx.client.member.roomId
  if (roomId) await ctx.svc.paMix.reset(ctx.ws, ctx.client, roomId, msg)
}

/** `pa-mix-subscribe {}` */
export async function handlePaMixSubscribe(ctx: Ctx<PaMixSvc>, _msg: Msg): Promise<void> {
  const roomId = ctx.client.member.roomId
  if (roomId) await ctx.svc.paMix.subscribe(ctx.ws, ctx.client, roomId)
}

/** `pa-mix-unsubscribe {}` */
export function handlePaMixUnsubscribe(ctx: Ctx<PaMixSvc>, _msg: Msg): void {
  const roomId = ctx.client.member.roomId
  if (roomId) ctx.svc.paMix.unsubscribe(ctx.client, roomId)
}
