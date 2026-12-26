// 연주자별 레벨 틀(P2-32, performer-display-design 2.2절·6절 "틀")
import { describe, expect, it } from 'vitest'
import {
  buildLevelFrame,
  byteToLevel,
  createSeqGate,
  isNewerSeq,
  LEVEL_FLOOR_DB,
  LEVEL_FRAME_VERSION,
  LEVELS_CHANNEL,
  levelToByte,
  parseLevelFrame,
  peerTag,
  resolveLevels,
} from './levelFrame'

const A = '1a2b3c4d-0000-4000-8000-000000000001'
const B = 'ffffffff-0000-4000-8000-000000000002'
const db = (level: number) => 20 * Math.log10(level)

describe('레벨 틀: 만들기 ↔ 풀기', () => {
  it('왕복: seq·힌트·표식·레벨이 그대로 나온다(레벨은 한 칸 약 0.28 dB 안)', () => {
    const frame = buildLevelFrame(513, 45, [{ tag: peerTag(A), level: 0.5 }, { tag: peerTag(B), level: 0.05 }])
    expect(frame.length).toBe(6 + 5 * 2)
    expect([...frame.slice(0, 6)]).toEqual([LEVEL_FRAME_VERSION, 2, 2, 1, 11, 0]) // seq 513 = 0x0201, 힌트 45 ms → 4 ms 단위 11칸
    const parsed = parseLevelFrame(frame.buffer)!
    expect(parsed.seq).toBe(513)
    expect(parsed.hintMs).toBe(44)
    expect(parsed.entries.map((e) => e.tag)).toEqual([0x1a2b3c4d, 0xffffffff])
    expect(Math.abs(db(parsed.entries[0].level) - db(0.5))).toBeLessThan(0.15)
    expect(Math.abs(db(parsed.entries[1].level) - db(0.05))).toBeLessThan(0.15)
  })

  it('연주자 6명이면 36바이트, 0명도 된다', () => {
    expect(buildLevelFrame(0, 45, Array.from({ length: 6 }, (_, i) => ({ tag: i, level: 0.1 }))).length).toBe(36)
    expect(parseLevelFrame(buildLevelFrame(7, 45, []))).toEqual({ seq: 7, hintMs: 44, entries: [] })
  })

  it('엔진 seq(u32)는 아래 16비트만 싣는다', () => {
    expect(parseLevelFrame(buildLevelFrame(65536 + 5, 0, []))!.seq).toBe(5)
    expect(parseLevelFrame(buildLevelFrame(0xffff_ffff, 0, []))!.seq).toBe(65535)
  })

  it('연주자가 8명을 넘으면 앞 8명만 싣는다', () => {
    const frame = buildLevelFrame(1, 45, Array.from({ length: 10 }, (_, i) => ({ tag: i + 1, level: 1 })))
    expect(parseLevelFrame(frame)!.entries.map((e) => e.tag)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('Uint8Array의 일부(byteOffset이 있는 뷰)도 푼다', () => {
    const frame = buildLevelFrame(9, 45, [{ tag: 0xdeadbeef, level: 1 }])
    const padded = new Uint8Array(frame.length + 4)
    padded.set(frame, 4)
    expect(parseLevelFrame(padded.subarray(4))!.entries[0].tag).toBe(0xdeadbeef)
  })
})

describe('레벨 틀: dB 양자화', () => {
  it('끝값: 0·음수·NaN → 0, 1 이상 → 255, −72 dB 이하 → 0', () => {
    expect(levelToByte(0)).toBe(0)
    expect(levelToByte(-1)).toBe(0)
    expect(levelToByte(NaN)).toBe(0)
    expect(levelToByte(1)).toBe(255)
    expect(levelToByte(4)).toBe(255)
    expect(levelToByte(10 ** (LEVEL_FLOOR_DB / 20))).toBe(0)
    expect(levelToByte(10 ** ((LEVEL_FLOOR_DB - 10) / 20))).toBe(0)
    expect(byteToLevel(0)).toBe(0)
    expect(byteToLevel(255)).toBe(1)
  })

  it('그 밖: −6 dB·−36 dB·−60 dB가 한 칸(0.28 dB) 안에서 돌아온다', () => {
    for (const target of [-6, -36, -60]) {
      const back = db(byteToLevel(levelToByte(10 ** (target / 20))))
      expect(Math.abs(back - target)).toBeLessThanOrEqual(0.15)
    }
    expect(levelToByte(0.5)).toBe(234) // −6.02 dB
  })
})

describe('레벨 틀: 검증', () => {
  const good = buildLevelFrame(1, 45, [{ tag: 1, level: 1 }])
  const edit = (change: (b: Uint8Array) => Uint8Array) => parseLevelFrame(change(new Uint8Array(good)))

  it('판 번호가 다르면 버린다', () => {
    expect(edit((b) => (b.fill(2, 0, 1), b))).toBeNull()
  })
  it('길이가 6 + 5N이 아니면 버린다(짧다·길다·머리보다 짧다)', () => {
    expect(edit((b) => b.subarray(0, b.length - 1))).toBeNull()
    expect(parseLevelFrame(new Uint8Array([...good, 0]))).toBeNull()
    expect(parseLevelFrame(new Uint8Array([1, 0, 0]))).toBeNull()
    expect(parseLevelFrame(new ArrayBuffer(0))).toBeNull()
  })
  it('N이 8을 넘으면 버린다(길이가 맞아도)', () => {
    const big = new Uint8Array(6 + 5 * 9)
    big[0] = LEVEL_FRAME_VERSION
    big[1] = 9
    expect(parseLevelFrame(big)).toBeNull()
  })
})

describe('레벨 틀: seq 순서', () => {
  it('순환 비교: 차이 1..32767은 새 것, 같음·32768 이상은 오래된 것', () => {
    expect(isNewerSeq(1, 0)).toBe(true)
    expect(isNewerSeq(0, 65535)).toBe(true) // 넘침
    expect(isNewerSeq(32767, 0)).toBe(true)
    expect(isNewerSeq(32768, 0)).toBe(false)
    expect(isNewerSeq(5, 5)).toBe(false)
    expect(isNewerSeq(4, 5)).toBe(false)
    expect(isNewerSeq(65535, 0)).toBe(false)
  })

  it('문지기: 늦게 온 옛 틀·같은 틀은 버리고 새 틀만 받는다', () => {
    const accept = createSeqGate()
    expect(accept(10, 0)).toBe(true)
    expect(accept(9, 100)).toBe(false)
    expect(accept(10, 100)).toBe(false)
    expect(accept(12, 200)).toBe(true) // 하나 빠져도 받는다
    expect(accept(11, 210)).toBe(false)
  })

  it('500 ms 넘게 받아들인 틀이 없으면 기준을 버린다 — 엔진만 다시 열려 작은 seq가 와도 받는다', () => {
    const accept = createSeqGate()
    expect(accept(4000, 0)).toBe(true)
    expect(accept(0, 400)).toBe(false) // 아직 500 ms 안: 오래된 것
    expect(accept(1, 500)).toBe(false) // 딱 500 ms: 아직
    expect(accept(2, 501)).toBe(true) // 넘었다: 무조건 받는다
    expect(accept(3, 601)).toBe(true)
    expect(accept(4001, 700)).toBe(true) // 새 기준에서는 4001도 "새 것"(차이 32767 안)이다
  })

  it('버린 틀은 기준 시각을 늦추지 않는다(옛 틀이 계속 와도 500 ms 뒤에는 풀린다)', () => {
    const accept = createSeqGate()
    expect(accept(100, 0)).toBe(true)
    for (let t = 100; t <= 500; t += 100) expect(accept(1, t)).toBe(false)
    expect(accept(1, 600)).toBe(true)
  })

  it('연결마다 따로 센다', () => {
    const a = createSeqGate()
    const b = createSeqGate()
    expect(a(500, 0)).toBe(true)
    expect(b(1, 10)).toBe(true)
    expect(a(1, 20)).toBe(false)
  })
})

describe('레벨 틀: 표식 → 명단', () => {
  it('표식은 clientId(UUID) 앞 8자리 16진수', () => {
    expect(peerTag(A)).toBe(0x1a2b3c4d)
    expect(peerTag(A.toUpperCase())).toBe(0x1a2b3c4d)
    expect(peerTag(B)).toBe(0xffffffff)
  })

  it('앞 8자리가 16진수가 아닌 ID는 문자열 해시를 쓴다(양쪽이 같은 값)', () => {
    expect(peerTag('peer-remote-guitar')).toBe(peerTag('peer-remote-guitar'))
    expect(peerTag('peer-remote-guitar')).not.toBe(peerTag('peer-remote-bass'))
    expect(peerTag('doyun')).toBeGreaterThanOrEqual(0)
    expect(peerTag('doyun')).toBeLessThanOrEqual(0xffffffff)
  })

  it('명단에 없는 표식은 버린다 — 틀이 사람을 만들지 못한다', () => {
    const levels = resolveLevels([{ tag: peerTag(A), level: 0.5 }, { tag: 0x12345678, level: 1 }], [A])
    expect(levels).toEqual({ [A]: 0.5 })
    expect(resolveLevels([{ tag: peerTag(A), level: 0.5 }], [])).toEqual({})
  })

  it('명단 안에서 앞자리가 겹치는 두 연주자는 그리지 않는다', () => {
    const twin = '1a2b3c4d-9999-4000-8000-000000000009'
    expect(resolveLevels([{ tag: peerTag(A), level: 0.5 }, { tag: peerTag(B), level: 0.2 }], [A, twin, B])).toEqual({ [B]: 0.2 })
  })

  it('채널 이름은 levels', () => {
    expect(LEVELS_CHANNEL).toBe('levels')
  })
})
