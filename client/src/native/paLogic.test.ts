/**
 * 관객 PA 규칙(순수 함수) — 설계 audience-pa-design 8절의 앱 쪽 시험 가운데 `epoch`·`rev`, 내 조작의 메아리, 연결이 바뀔 때,
 * 엔진에 넣을 값, 구독할 때. 타이머·서버 전송·엔진 호출이 얽힌 것은 paSession.test.ts.
 */
import { describe, expect, it } from 'vitest'
import {
  EMPTY_PA_STATE,
  PA_DEFAULT_CHANNEL,
  PA_MASTER,
  PA_SELF,
  applyPaAccess,
  applyPaState,
  dropPaPending,
  localPaReset,
  localPaSet,
  paChannelOf,
  paEngineDiff,
  paMasterOf,
  paSubscribeAction,
  paViewOf,
  parsePaState,
  resetPaOps,
  type PaState,
  type PaStateMsg,
  type PaSubFacts,
} from './paLogic'
import type { PaChannel } from './paView'

const ch = (over: Partial<PaChannel> = {}): PaChannel => ({ ...PA_DEFAULT_CHANNEL, ...over })
const msg = (over: Partial<PaStateMsg> = {}): PaStateMsg => ({
  epoch: 'e1', rev: 1, canControl: true, ackOp: 0, master: 1, channels: { me: ch(), B: ch() }, broadcaster: null, ...over,
})
const withState = (over: Partial<PaStateMsg> = {}): PaState => applyPaState(EMPTY_PA_STATE, msg(over))

describe('parsePaState', () => {
  it('서버 모양(master.gain, channels 배열)을 꺼낸다 — broadcaster·ackOp가 없으면 null·0', () => {
    expect(parsePaState({
      type: 'pa-mix-state', epoch: 'e1', rev: 3, canControl: false, master: { gain: 0.5 },
      channels: [{ peerId: 'B', gain: 0.5, pan: -1, muted: true }],
    })).toEqual({ epoch: 'e1', rev: 3, canControl: false, ackOp: 0, master: 0.5, channels: { B: { gain: 0.5, pan: -1, muted: true } }, broadcaster: null })
  })

  it('모양이 틀리면 버린다', () => {
    const ok = { epoch: 'e1', rev: 1, canControl: true, ackOp: 0, master: { gain: 1 }, channels: [] }
    expect(parsePaState(ok)).not.toBeNull()
    expect(parsePaState({ ...ok, epoch: 1 })).toBeNull()
    expect(parsePaState({ ...ok, rev: '1' })).toBeNull()
    expect(parsePaState({ ...ok, master: 1 })).toBeNull()
    expect(parsePaState({ ...ok, channels: [{ peerId: 'B', gain: NaN, pan: 0, muted: false }] })).toBeNull()
    expect(parsePaState({ ...ok, channels: [{ gain: 1, pan: 0, muted: false }] })).toBeNull()
  })
})

describe('epoch·rev', () => {
  it('더 큰 rev는 적용, 낮은 rev는 버린다(받은 상태 그대로)', () => {
    const st = withState({ rev: 5, master: 2 })
    const next = applyPaState(st, msg({ rev: 6, master: 3 }))
    expect(paMasterOf(next)).toBe(3)
    expect(applyPaState(next, msg({ rev: 4, master: 0 }))).toBe(next)
  })

  it('같은 rev도 적용한다 — 연주자가 들어와 channels만 바뀐 상태(돌아온 연주자의 저장된 음소거·−6 dB)', () => {
    const st = withState({ rev: 7, channels: { me: ch() } })
    const next = applyPaState(st, msg({ rev: 7, channels: { me: ch(), C: ch({ gain: 0.5, muted: true }) } }))
    expect(next).not.toBe(st)
    expect(paChannelOf(next, 'C')).toEqual({ gain: 0.5, pan: 0, muted: true })
  })

  it('같은 rev: broadcaster만 바뀐 상태, 다시 구독·get의 답도 적용한다', () => {
    const st = withState({ rev: 7, broadcaster: 'A' })
    expect(applyPaState(st, msg({ rev: 7, broadcaster: null })).server?.broadcaster).toBeNull()
    expect(applyPaState(st, msg({ rev: 7, broadcaster: 'B' })).server?.broadcaster).toBe('B')
  })

  it('epoch가 다르면 옛 rev 40을 들고 있어도 새 rev 1을 적용한다(서버 재시작·방이 비었다 다시 참)', () => {
    const st = withState({ rev: 40, master: 2 })
    const next = applyPaState(st, msg({ epoch: 'e2', rev: 1, master: 0.25 }))
    expect(next.server).toMatchObject({ epoch: 'e2', rev: 1 })
    expect(paMasterOf(next)).toBe(0.25)
    // 새 epoch 안에서는 다시 낮은 rev를 버린다
    const later = applyPaState(next, msg({ epoch: 'e2', rev: 3 }))
    expect(applyPaState(later, msg({ epoch: 'e2', rev: 2 }))).toBe(later)
  })
})

describe('내 조작의 메아리(op·ackOp)', () => {
  it('음소거 켬 → 끔을 연달아 보낸 뒤 첫 조작의 상태(ackOp 1)가 와도 "끔"을 유지한다', () => {
    let st = withState()
    const on = localPaSet(st, 'B', { muted: true })!
    expect(on.op).toBe(1)
    const off = localPaSet(on.state, 'B', { muted: false })!
    expect(off.op).toBe(2)
    st = applyPaState(off.state, msg({ rev: 2, ackOp: 1, channels: { me: ch(), B: ch({ muted: true }) } }))
    expect(paChannelOf(st, 'B')?.muted).toBe(false)
    expect(st.pending.B.op).toBe(2)
    // ackOp가 따라잡으면 기록을 지우고 서버 값으로 맞춘다
    st = applyPaState(st, msg({ rev: 3, ackOp: 2, channels: { me: ch(), B: ch({ muted: false, gain: 0.9 }) } }))
    expect(st.pending).toEqual({})
    expect(paChannelOf(st, 'B')).toEqual({ gain: 0.9, pan: 0, muted: false })
  })

  it('확인 안 된 채널만 지키고 다른 채널은 바로 적용한다', () => {
    const set = localPaSet(withState(), 'B', { gain: 2 })!
    const st = applyPaState(set.state, msg({ rev: 2, ackOp: 0, master: 0.5, channels: { me: ch({ pan: 1 }), B: ch({ gain: 0.1 }) } }))
    expect(paChannelOf(st, 'B')?.gain).toBe(2)
    expect(paChannelOf(st, 'me')?.pan).toBe(1)
    expect(paMasterOf(st)).toBe(0.5)
  })

  it('바뀐 값만 얹는다 — 좌우를 움직여도 음량·음소거는 그대로', () => {
    const st = withState({ channels: { me: ch(), B: ch({ gain: 0.5, muted: true }) } })
    expect(localPaSet(st, 'B', { pan: -0.5 })!.value).toEqual({ gain: 0.5, pan: -0.5, muted: true })
  })

  it('전체 음량도 같은 규칙이다', () => {
    const set = localPaSet(withState(), PA_MASTER, { gain: 3 })!
    expect(paMasterOf(set.state)).toBe(3)
    const echo = applyPaState(set.state, msg({ rev: 2, ackOp: 0, master: 1 }))
    expect(paMasterOf(echo)).toBe(3)
    expect(paMasterOf(applyPaState(echo, msg({ rev: 3, ackOp: 1, master: 3 })))).toBe(3)
  })

  it('권한이 없거나 받은 값이 없거나 그 채널이 없으면 조작을 받지 않는다', () => {
    expect(localPaSet(EMPTY_PA_STATE, 'B', { gain: 2 })).toBeNull()
    expect(localPaSet(withState({ canControl: false }), 'B', { gain: 2 })).toBeNull()
    expect(localPaSet(withState(), 'nobody', { gain: 2 })).toBeNull()
    expect(localPaReset(withState({ canControl: false }))).toBeNull()
  })

  it('2초 안에 확인이 없으면 그 조작만 서버 값으로 되돌린다 — 그새 더 새 조작이 있으면 두지 않는다', () => {
    const first = localPaSet(withState(), 'B', { gain: 2 })!
    const second = localPaSet(first.state, 'B', { gain: 3 })!
    expect(dropPaPending(second.state, 'B', first.op)).toBe(second.state)
    const back = dropPaPending(second.state, 'B', second.op)
    expect(paChannelOf(back, 'B')?.gain).toBe(1)
    expect(dropPaPending(back, 'B')).toBe(back)
  })

  it('초기화: 모든 채널과 전체 음량이 한 조작 번호의 기본값이 되고, 확인되면 기록이 빈다', () => {
    const st = withState({ master: 2, channels: { me: ch({ gain: 0.3 }), B: ch({ muted: true }) } })
    const r = localPaReset(st)!
    expect(paMasterOf(r.state)).toBe(1)
    expect(paChannelOf(r.state, 'me')).toEqual(PA_DEFAULT_CHANNEL)
    expect(paChannelOf(r.state, 'B')).toEqual(PA_DEFAULT_CHANNEL)
    expect(Object.values(r.state.pending).map((p) => p.op)).toEqual([1, 1, 1])
    expect(applyPaState(r.state, msg({ rev: 2, ackOp: 1 })).pending).toEqual({})
  })
})

describe('연결·epoch가 바뀔 때', () => {
  it('새 연결(재개가 아닌 welcome): op가 1부터이고 기록이 비어 서버 값이 적용된다', () => {
    let st = localPaSet(withState(), 'B', { gain: 2 })!.state
    st = localPaSet(st, 'me', { muted: true })!.state
    expect(st.op).toBe(2)
    st = resetPaOps(st)
    expect(st.pending).toEqual({})
    // 새 연결의 ackOp는 0부터다 — 기록이 남아 있었으면 이 값이 버려졌다
    st = applyPaState(st, msg({ rev: 9, ackOp: 0, channels: { me: ch(), B: ch({ gain: 0.7 }) } }))
    expect(paChannelOf(st, 'B')?.gain).toBe(0.7)
    expect(localPaSet(st, 'B', { gain: 1.5 })!.op).toBe(1)
  })

  it('비울 것이 없으면 받은 상태 그대로', () => {
    const st = withState()
    expect(resetPaOps(st)).toBe(st)
  })

  it('확인 안 된 채널이 있어도 다른 epoch의 상태가 이긴다', () => {
    const set = localPaSet(withState({ rev: 40 }), 'B', { gain: 2 })!
    const st = applyPaState(set.state, msg({ epoch: 'e2', rev: 1, ackOp: 0, channels: { me: ch(), B: ch({ gain: 0.4 }) } }))
    expect(st.pending).toEqual({})
    expect(paChannelOf(st, 'B')?.gain).toBe(0.4)
  })

  it('세션 재개(같은 연결 상태 — ackOp가 이어진다)에서는 기록이 남고, 확인된 채널의 기록만 지워진다', () => {
    let st = localPaSet(withState(), 'B', { gain: 2 })!.state // op 1
    st = localPaSet(st, 'me', { gain: 3 })!.state // op 2
    // 재개 뒤 다시 받은 상태: 서버는 op 1까지 반영했다
    st = applyPaState(st, msg({ rev: 2, ackOp: 1, channels: { me: ch(), B: ch({ gain: 2 }) } }))
    expect(Object.keys(st.pending)).toEqual(['me'])
    expect(paChannelOf(st, 'me')?.gain).toBe(3)
  })

  it('권한을 잃으면 기록과 값을 버린다 — 방송 중이면(구독자) 값은 남긴다', () => {
    const st = localPaSet(withState(), 'B', { gain: 2 })!.state
    expect(applyPaAccess(st, false, false)).toMatchObject({ canControl: false, pending: {}, server: null })
    const kept = applyPaAccess(st, false, true)
    expect(kept.pending).toEqual({})
    expect(kept.server).not.toBeNull()
    expect(paViewOf(kept, false, null)).toMatchObject({ canControl: false, channels: {}, epoch: null })
    expect(applyPaAccess(st, true, false)).toBe(st)
    expect(applyPaAccess(EMPTY_PA_STATE, true, false).canControl).toBe(true)
  })
})

describe('화면에 내보내는 값', () => {
  it('권한자: 내 조작을 얹은 값과 확인 안 된 채널의 조작 번호', () => {
    const st = localPaSet(withState({ broadcaster: 'B' }), 'B', { gain: 2 })!.state
    expect(paViewOf(st, true, null)).toEqual({
      epoch: 'e1', rev: 1, canControl: true, master: 1, channels: { me: ch(), B: ch({ gain: 2 }) }, broadcaster: 'B', listening: true, lastOp: { B: 1 }, notice: null,
    })
  })

  it('권한 없는 방송 담당이 받은 값은 화면에 싣지 않는다', () => {
    const st = withState({ canControl: false, master: 2, channels: { me: ch({ gain: 0.2 }) } })
    expect(paViewOf(st, false, null)).toEqual({ epoch: null, rev: 0, canControl: false, master: 1, channels: {}, broadcaster: null, listening: false, lastOp: {}, notice: null })
  })
})

describe('엔진에 넣을 값', () => {
  const calls = (st: PaState, peers: string[], applied = new Map<string, string>()) =>
    paEngineDiff(st, 'me', new Set(peers), applied).map((c) => (c.kind === 'master' ? `master:${c.gain}` : `${c.peerId}:${c.gain}:${c.muted}:${c.pan}`))

  it('받은 값이 없으면 아무것도 넣지 않는다', () => {
    expect(calls(EMPTY_PA_STATE, ['B'])).toEqual([])
  })

  it('전체 음량·내 입력(peerId null)·붙어 있는 피어에 넣고, 같은 값은 다시 넣지 않는다', () => {
    const applied = new Map<string, string>()
    const st = withState({ master: 0.5, channels: { me: ch({ pan: -1 }), B: ch({ gain: 0.5, muted: true }), C: ch() } })
    expect(calls(st, ['B'], applied)).toEqual(['master:0.5', 'null:1:false:-1', 'B:0.5:true:0'])
    expect([...applied.keys()]).toEqual([PA_MASTER, PA_SELF, 'B'])
    expect(calls(st, ['B'], applied)).toEqual([])
    // C가 엔진에 붙으면 그때 넣는다
    expect(calls(st, ['B', 'C'], applied)).toEqual(['C:1:false:0'])
  })

  it('엔진에서 빠졌다 다시 붙은 피어(재접속·엔진 재시작)에는 다시 넣는다', () => {
    const applied = new Map<string, string>()
    const st = withState({ channels: { me: ch(), B: ch({ gain: 0.5 }) } })
    calls(st, ['B'], applied)
    expect(calls(st, [], applied)).toEqual([])
    expect(calls(st, ['B'], applied)).toEqual(['B:0.5:false:0'])
  })

  it('확인 안 된 내 조작이 있는 채널은 서버 값이 아니라 내 값을 넣는다', () => {
    const applied = new Map<string, string>()
    let st = localPaSet(withState(), 'B', { muted: true })!.state
    expect(calls(st, ['B'], applied)).toContain('B:1:true:0')
    st = applyPaState(st, msg({ rev: 2, ackOp: 0, channels: { me: ch(), B: ch({ muted: false }) } }))
    expect(calls(st, ['B'], applied)).toEqual([])
  })

  it('같은 rev로 들어온 새 연주자의 저장된 값이 엔진으로 나간다', () => {
    const applied = new Map<string, string>()
    let st = withState({ rev: 7, channels: { me: ch() } })
    calls(st, [], applied)
    st = applyPaState(st, msg({ rev: 7, channels: { me: ch(), C: ch({ gain: 0.5, muted: true }) } }))
    expect(calls(st, ['C'], applied)).toEqual(['C:0.5:true:0'])
  })
})

describe('구독할 때', () => {
  const facts = (over: Partial<PaSubFacts> = {}): PaSubFacts => ({ broadcasting: true, descriptorSent: true, mayBeSubscribed: false, open: true, ...over })

  it('방송 중이고 그 연결에서 descriptor를 보냈으면: 방송 시작·room-state·descriptor 직후·재시도에서 구독', () => {
    for (const e of ['broadcast-start', 'room-state', 'descriptor', 'retry'] as const) expect(paSubscribeAction(e, facts())).toBe('subscribe')
  })

  it('descriptor 전에는 구독을 보내지 않는다(새 연결의 room-state — 서버가 아직 연주자·엔진을 모른다)', () => {
    expect(paSubscribeAction('room-state', facts({ descriptorSent: false }))).toBeNull()
    expect(paSubscribeAction('broadcast-start', facts({ descriptorSent: false }))).toBeNull()
  })

  it('방송 중이 아닌데 room-state를 받으면 구독한 적이 있을 때만 해제를 보낸다', () => {
    expect(paSubscribeAction('room-state', facts({ broadcasting: false, mayBeSubscribed: true }))).toBe('unsubscribe')
    expect(paSubscribeAction('room-state', facts({ broadcasting: false }))).toBeNull()
    expect(paSubscribeAction('descriptor', facts({ broadcasting: false, mayBeSubscribed: true }))).toBeNull()
  })

  it('시그널링이 닫혀 있으면 아무것도 보내지 않는다(방송 유지 중)', () => {
    expect(paSubscribeAction('room-state', facts({ open: false }))).toBeNull()
    expect(paSubscribeAction('room-state', facts({ open: false, broadcasting: false, mayBeSubscribed: true }))).toBeNull()
  })
})
