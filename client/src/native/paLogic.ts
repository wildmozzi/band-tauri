/**
 * 관객 PA(관람 방송 전용 믹스, P2-30)의 규칙 — 순수 함수(IO·타이머 없음). 설계: docs/overhaul/audience-pa-design.md 1.2·2.3·2.4·3절.
 * 타이머·엔진·서버 전송은 paSession이 이 결과대로 한다. 데스크톱 전용 지연 묶음(nativeRuntime)에만 실린다.
 *
 * - 서버 상태 적용: `epoch`가 다르면 무조건, 같으면 `rev`가 **같거나 크면** 적용(낮은 것만 버린다). 같은 `rev`는 연주자 목록·방송 담당
 *   표시만 바뀐 상태와 `get`·다시 구독의 답이다 — 버리면 새로 들어온 연주자의 저장된 값이 방송에 들어가지 않는다.
 * - 내 조작의 메아리: 채널마다 서버가 아직 반영하지 않은 내 조작(`pending`)이 있으면 그 채널은 서버 값으로 덮지 않는다(화면도 엔진도).
 *   `ackOp`가 그 조작 번호에 닿으면 기록을 지우고 서버 값을 따른다. 다른 `epoch`의 상태는 확인 안 된 채널이 있어도 이긴다.
 * - 조작 번호는 **보내는 순간** 붙인다(`markPaSent`). 서버의 `ackOp`는 연결 단위 최댓값이라, 50 ms 자리를 기다리는 조작에 번호를 먼저
 *   붙이면 다른 채널의 뒤 번호가 먼저 확인될 때 보내지도 않은 조작이 "확인됨"으로 지워진다. 아직 보내지 않은 조작(`op: null`)은
 *   어떤 `ackOp`로도 지워지지 않는다.
 * - 새 연결(재개가 아닌 welcome)에서는 조작 번호를 1로 돌리고 기록을 비운다 — 서버의 `ackOp`가 연결마다 0부터다.
 * - 구독: descriptor를 보낸 연결에서, 방송 중일 때만. 거부는 권한 거부가 아니다(탭을 닫지 않는다).
 */
import type { PaChannel, PaView } from './paView'

export const PA_DEFAULT_CHANNEL: PaChannel = { gain: 1, pan: 0, muted: false }
/** `pending`·`lastOp`에서 전체 음량의 열쇠(채널 열쇠는 peerId — UUID라 겹치지 않는다) */
export const PA_MASTER = 'master'

/** 방송 시작 때 `pa-mix-state`를 기다리는 상한(설계 3절) */
export const PA_START_WAIT_MS = 300
/** 내 조작이 이 시간 안에 확인되지 않으면 서버 값으로 되돌린다(설계 2.4절) */
export const PA_ACK_TIMEOUT_MS = 2000
/** 채널별 전송 간격 — 마지막 값만 보낸다(설계 2.2절) */
export const PA_SEND_INTERVAL_MS = 50
/**
 * 연결 전체의 `pa-mix-set` 전송 상한(토큰 버킷) — 서버의 전용 버킷(초당 40, 순간 60) 아래로 둔다(리뷰 #350 재리뷰 N1).
 * 채널별 50 ms만으로는 채널 셋을 같이 움직이면 초당 60개가 되어 서버가 버리고, 서버는 `pa-rate-limited`를 100 ms에 한 번만 알려 조용히 잃는다.
 * 넘치는 조작은 버리지 않고 자리가 날 때까지 미룬다(채널마다 마지막 값만 남으므로 잃는 값이 없다).
 */
export const PA_SEND_RATE_PER_SEC = 32
export const PA_SEND_BURST = 8
/** `pa-rate-limited` 뒤 마지막 값을 다시 보내기까지 */
export const PA_RATE_RETRY_MS = 200
/** `pa-subscribe-rejected`(`not-broadcaster`) 뒤 한 번 다시 구독하기까지(또 거부되면 타이머로는 다시 하지 않는다) */
export const PA_RESUBSCRIBE_MS = 5000

export const PA_UNDELIVERED_NOTICE = '관객 PA 변경이 전달되지 않았습니다.'
/** `pa-rate-limited`: 되돌리지 않고 다시 보내는 중이다 — 확인되면 지운다 */
export const PA_RATE_LIMITED_NOTICE = '조작이 너무 잦아 관객 PA 변경이 조금 늦게 전달됩니다.'
/** 갖고 있던 조절 권한이 없어졌다(`pa-not-allowed`·`pa-mix-access { canControl: false }`) — 탭이 닫힌 이유 */
export const PA_ACCESS_LOST_NOTICE = '관객 PA 조절 권한이 없어져 관객 PA 탭을 닫았습니다.'

/** S→C `pa-mix-state`(server/src/signaling/protocol.ts `PaMixState`) */
export interface PaStateMsg {
  epoch: string
  rev: number
  canControl: boolean
  ackOp: number
  master: number
  channels: Record<string, PaChannel>
  broadcaster: string | null
}

/** 서버가 아직 반영하지 않은 내 조작 하나(채널 또는 전체 음량). `value`는 그 조작 뒤의 값 전체 */
export interface PaPending {
  /** 서버에 보낸 조작 번호. null이면 지금 값을 아직 보내지 않았다(50 ms 자리 대기·속도 제한 뒤 다시 보낼 것) — 어떤 `ackOp`로도 지워지지 않는다 */
  op: number | null
  value: PaChannel
}

export interface PaState {
  /** 마지막으로 받은 서버 상태. 받은 적 없거나 버렸으면 null */
  server: PaStateMsg | null
  /** 서버가 준 조절 권한(`pa-mix-access`·`pa-mix-state.canControl`) */
  canControl: boolean
  /** 확인 안 된 내 조작 — 열쇠는 peerId 또는 `PA_MASTER`(전체 음량은 `value.gain`만 쓴다) */
  pending: Record<string, PaPending>
  /** 이 연결에서 마지막으로 붙인 조작 번호 */
  op: number
}

export const EMPTY_PA_STATE: PaState = { server: null, canControl: false, pending: {}, op: 0 }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** 받은 `pa-mix-state`를 확인해 꺼낸다. 모양이 틀리면 null(버린다) */
export function parsePaState(p: Record<string, unknown>): PaStateMsg | null {
  if (typeof p.epoch !== 'string' || !num(p.rev) || typeof p.canControl !== 'boolean') return null
  if (!isObj(p.master) || !num(p.master.gain) || !Array.isArray(p.channels)) return null
  const channels: Record<string, PaChannel> = {}
  for (const c of p.channels as unknown[]) {
    if (!isObj(c) || typeof c.peerId !== 'string' || !num(c.gain) || !num(c.pan) || typeof c.muted !== 'boolean') return null
    channels[c.peerId] = { gain: c.gain, pan: c.pan, muted: c.muted }
  }
  return {
    epoch: p.epoch,
    rev: p.rev,
    canControl: p.canControl,
    ackOp: num(p.ackOp) ? p.ackOp : 0,
    master: p.master.gain,
    channels,
    broadcaster: typeof p.broadcaster === 'string' ? p.broadcaster : null,
  }
}

/**
 * 서버 상태를 받는다. 버렸으면(같은 `epoch`의 낮은 `rev`) 받은 상태 객체 그대로 돌려준다.
 * 다른 `epoch`면 확인 안 된 조작을 모두 지운다(서버 값이 이긴다). 같은 `epoch`면 `ackOp`가 닿은 조작만 지운다.
 */
export function applyPaState(st: PaState, msg: PaStateMsg): PaState {
  const prev = st.server
  if (prev && prev.epoch === msg.epoch && msg.rev < prev.rev) return st
  let pending: Record<string, PaPending> = {}
  if (prev?.epoch === msg.epoch && msg.canControl) {
    for (const [key, p] of Object.entries(st.pending)) if (p.op === null || msg.ackOp < p.op) pending[key] = p
    if (Object.keys(pending).length === Object.keys(st.pending).length) pending = st.pending
  }
  return { ...st, server: msg, canControl: msg.canControl, pending }
}

/** `pa-mix-access`. 권한을 잃으면 확인 안 된 조작을 버리고, `keepValues`(방송 중 — 구독자로 계속 받는다)가 아니면 받은 값도 버린다 */
export function applyPaAccess(st: PaState, canControl: boolean, keepValues: boolean): PaState {
  if (canControl) return st.canControl ? st : { ...st, canControl: true }
  return { ...st, canControl: false, pending: {}, server: keepValues ? st.server : null }
}

/** 새 연결(재개가 아닌 welcome): 조작 번호를 1부터, 기록을 비운다. 받은 값은 둔다 — 다음 상태의 `epoch`·`rev` 비교에 맡긴다 */
export function resetPaOps(st: PaState): PaState {
  return st.op === 0 && Object.keys(st.pending).length === 0 ? st : { ...st, op: 0, pending: {} }
}

/** 채널의 지금 값: 확인 안 된 내 조작 > 서버 값 > 기본값. 서버 상태에 없는 채널(연주자가 아니다)이면 null */
export function paChannelOf(st: PaState, peerId: string): PaChannel | null {
  if (!st.server || !(peerId in st.server.channels)) return null
  return st.pending[peerId]?.value ?? st.server.channels[peerId]
}

export function paMasterOf(st: PaState): number {
  return st.pending[PA_MASTER]?.value.gain ?? st.server?.master ?? 1
}

/** 조작 하나를 내 값으로 올린다 — 아직 보내지 않은 것으로(번호는 보낼 때 `markPaSent`). 권한이 없거나 그 채널이 없으면 null */
export function localPaSet(st: PaState, target: string, patch: Partial<PaChannel>): { state: PaState; value: PaChannel } | null {
  if (!st.canControl || !st.server) return null
  const cur = target === PA_MASTER ? { ...PA_DEFAULT_CHANNEL, gain: paMasterOf(st) } : paChannelOf(st, target)
  if (!cur) return null
  const value = { ...cur, ...patch }
  return { state: { ...st, pending: { ...st.pending, [target]: { op: null, value } } }, value }
}

/** 그 채널의 지금 값을 보내는 순간: 다음 조작 번호를 붙인다(전송 순서 = 번호 순서). 확인 안 된 조작이 없으면 null */
export function markPaSent(st: PaState, key: string): { state: PaState; op: number } | null {
  const p = st.pending[key]
  if (!p) return null
  const op = st.op + 1
  return { state: { ...st, op, pending: { ...st.pending, [key]: { ...p, op } } }, op }
}

/** 보낸 조작을 서버가 버렸을 수 있다(`pa-rate-limited`): 확인 안 된 조작을 모두 "아직 보내지 않음"으로 돌려 뒤 번호의 확인에 지워지지 않게 한다 */
export function unsendPaPending(st: PaState): PaState {
  const entries = Object.entries(st.pending)
  if (entries.every(([, p]) => p.op === null)) return st
  return { ...st, pending: Object.fromEntries(entries.map(([key, p]) => [key, { ...p, op: null }])) }
}

/** 보낸 조작이 거부됐다(`pa-invalid`·`pa-unknown-channel` — 어느 것인지 서버가 알려 주지 않는다): 보낸 뒤 확인 안 된 것만 버린다. 아직 보내지 않은 값은 둔다 */
export function dropPaSent(st: PaState): PaState {
  const kept = Object.entries(st.pending).filter(([, p]) => p.op === null)
  return kept.length === Object.keys(st.pending).length ? st : { ...st, pending: Object.fromEntries(kept) }
}

/** 초기화(전원 0 dB·가운데·음소거 해제, 전체 0 dB): 모든 채널과 전체 음량을 같은 조작 번호의 기본값으로 올린다 */
export function localPaReset(st: PaState): { state: PaState; op: number } | null {
  if (!st.canControl || !st.server) return null
  const op = st.op + 1
  const pending: Record<string, PaPending> = { [PA_MASTER]: { op, value: PA_DEFAULT_CHANNEL } }
  for (const peerId of Object.keys(st.server.channels)) pending[peerId] = { op, value: PA_DEFAULT_CHANNEL }
  return { state: { ...st, op, pending }, op }
}

/** 확인되지 않은 조작을 버린다(서버 값으로 되돌린다). `op`를 주면 그 번호 그대로일 때만. 바뀐 것이 없으면 받은 상태 그대로 */
export function dropPaPending(st: PaState, key?: string, op?: number): PaState {
  if (key === undefined) return Object.keys(st.pending).length ? { ...st, pending: {} } : st
  const p = st.pending[key]
  if (!p || (op !== undefined && p.op !== op)) return st
  const pending = { ...st.pending }
  delete pending[key]
  return { ...st, pending }
}

/** 화면에 내보내는 값. 권한이 없으면 값을 싣지 않는다(방송 담당이 받은 값은 화면에 없다 — 설계 2.1절) */
export function paViewOf(st: PaState, listening: boolean, notice: string | null): PaView {
  const s = st.server
  if (!st.canControl || !s) return { epoch: null, rev: 0, canControl: st.canControl, master: 1, channels: {}, broadcaster: null, listening, lastOp: {}, notice }
  const channels: Record<string, PaChannel> = {}
  for (const peerId of Object.keys(s.channels)) channels[peerId] = st.pending[peerId]?.value ?? s.channels[peerId]
  const lastOp: Record<string, number> = {}
  // 아직 보내지 않은 조작은 0(확인 안 된 채널이라는 표시는 열쇠가 있는 것으로 충분하다)
  for (const [key, p] of Object.entries(st.pending)) lastOp[key] = p.op ?? 0
  return { epoch: s.epoch, rev: s.rev, canControl: true, master: paMasterOf(st), channels, broadcaster: s.broadcaster, listening, lastOp, notice }
}

// ---------------------------------------------------------------- 엔진에 넣을 값

/** 엔진 커맨드 하나: `peerId: null` = 내 입력(engine_set_pa_gain), `master`는 engine_set_pa_master */
export type PaEngineCall =
  | { kind: 'gain'; key: string; peerId: string | null; gain: number; muted: boolean; pan: number }
  | { kind: 'master'; gain: number }

export const PA_SELF = 'self'
const sig = (c: PaChannel) => `${c.gain}:${c.muted}:${c.pan}`

/**
 * 지금 상태를 엔진에 맞추는 데 필요한 커맨드(이미 넣은 값 `applied`와 다른 것만). 받은 상태가 없으면 아무것도 넣지 않는다.
 * - 피어는 엔진에 붙어 있는 것만(`enginePeers`) — 모르는 피어는 `engine-peer-unknown`이라 붙을 때 다시 넣는다.
 * - 내 입력과 전체 음량은 엔진이 꺼져 있어도 넣는다(엔진 재시작 사이에 유지된다).
 * `applied`를 그 자리에서 고친다(넣은 값 기록, 엔진에서 빠진 피어는 지워 다시 붙을 때 다시 넣게).
 */
export function paEngineDiff(st: PaState, selfId: string | null, enginePeers: ReadonlySet<string>, applied: Map<string, string>): PaEngineCall[] {
  for (const key of [...applied.keys()]) if (key !== PA_SELF && key !== PA_MASTER && !enginePeers.has(key)) applied.delete(key)
  if (!st.server) return []
  const calls: PaEngineCall[] = []
  const master = paMasterOf(st)
  if (applied.get(PA_MASTER) !== String(master)) {
    applied.set(PA_MASTER, String(master))
    calls.push({ kind: 'master', gain: master })
  }
  for (const peerId of Object.keys(st.server.channels)) {
    const self = peerId === selfId
    if (!self && !enginePeers.has(peerId)) continue
    const key = self ? PA_SELF : peerId
    const c = paChannelOf(st, peerId)!
    if (applied.get(key) === sig(c)) continue
    applied.set(key, sig(c))
    calls.push({ kind: 'gain', key, peerId: self ? null : peerId, gain: c.gain, muted: c.muted, pan: c.pan })
  }
  return calls
}

// ---------------------------------------------------------------- 구독

/** 구독에 걸린 사실들(paSession이 갖는다) */
export interface PaSubFacts {
  /** 실제로 방송 중(관람자 브릿지가 켜져 있다 — WS가 끊겨 유지하는 동안 포함) */
  broadcasting: boolean
  /** 이 연결에서 엔진 descriptor를 보냈다(서버가 연주자·엔진을 안다). 세션 재개는 이어지고, 새 연결·엔진 정지에서 꺼진다 */
  descriptorSent: boolean
  /** 이 방에서 구독을 보낸 적이 있고 해제를 서버에 전하지 못했을 수 있다 */
  mayBeSubscribed: boolean
  /** 시그널링이 열려 있다 */
  open: boolean
}

export type PaSubEvent =
  /** 방송을 시작했다 */
  | 'broadcast-start'
  /** `room-state`(입장·세션 재개·재연결) */
  | 'room-state'
  /** descriptor를 보낸 직후(엔진 시작·재시작, 새 연결에서 다시 연 뒤) */
  | 'descriptor'
  /** 거부(`not-broadcaster`) 뒤 연주자 목록이 바뀌었거나 5초가 지났다 */
  | 'retry'

/** 그 일에서 서버에 보낼 것. 방송 중이 아닌데 `room-state`를 받으면 남았을지 모를 옛 구독을 지운다 */
export function paSubscribeAction(event: PaSubEvent, f: PaSubFacts): 'subscribe' | 'unsubscribe' | null {
  if (!f.open) return null
  if (f.broadcasting) return f.descriptorSent ? 'subscribe' : null
  return event === 'room-state' && f.mayBeSubscribed ? 'unsubscribe' : null
}
