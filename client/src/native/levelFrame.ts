/**
 * 연주자별 레벨 틀(P2-32, performer-display-design 2.2절) — 만들기·풀기·순서 규칙. 순수 함수뿐이다(브라우저·엔진 API 없음).
 * 방송 담당 앱(nativeRuntime 묶음)이 만들고 관람자(웹·앱, 지연 묶음 viewerLevels)가 푼다. 첫 화면 묶음에서 import하지 말 것.
 *
 * ```
 * 바이트 0   판 번호 (1)
 * 바이트 1   연주자 수 N (0..8)
 * 바이트 2-3 seq (u16 빅엔디언 — 엔진 seq(u32)의 아래 16비트)
 * 바이트 4   방송 담당 쪽 지연 힌트 (4 ms 단위)
 * 바이트 5   예약 (0)
 * 이어서 N번: 연주자 표식 4바이트(빅엔디언) + 레벨 1바이트
 * ```
 *
 * 틀에서 신원을 얻지 않는다: 표식은 "서버 명단의 누구인지"를 고르는 데만 쓰고, 명단에 없는 표식은 버린다.
 */

export const LEVEL_FRAME_VERSION = 1
/** 데이터 채널 이름 — 관람자는 이 이름의 채널만 받는다 */
export const LEVELS_CHANNEL = 'levels'
export const LEVEL_FRAME_MAX_ENTRIES = 8
const HEADER_BYTES = 6
const ENTRY_BYTES = 5
/** 레벨 바이트 0이 뜻하는 바닥(이하 무음) */
export const LEVEL_FLOOR_DB = -72
const HINT_UNIT_MS = 4
/** 이만큼 받아들인 틀이 없으면 순서 기준을 버린다(방송 담당 엔진만 다시 열려 seq가 0부터 다시 올 때) */
export const SEQ_RESET_MS = 500

export interface LevelEntry {
  /** 연주자 표식(u32) — `peerTag(clientId)` */
  tag: number
  /** 0..1 선형 */
  level: number
}

export interface LevelFrame {
  /** 0..65535 */
  seq: number
  hintMs: number
  entries: LevelEntry[]
}

/** 0..1 선형 레벨 → 1바이트(dB): 0 = −72 dB 이하, 255 = 0 dBFS 이상. 수가 아니면 0 */
export function levelToByte(level: number): number {
  if (!(level > 0)) return 0
  const db = 20 * Math.log10(level)
  return Math.max(0, Math.min(255, Math.round(((db - LEVEL_FLOOR_DB) / -LEVEL_FLOOR_DB) * 255)))
}

/** 1바이트 → 0..1 선형. 0은 무음(0) */
export function byteToLevel(byte: number): number {
  if (byte <= 0) return 0
  return 10 ** ((LEVEL_FLOOR_DB + (Math.min(255, byte) / 255) * -LEVEL_FLOOR_DB) / 20)
}

/**
 * 연주자 표식: `clientId`(서버가 준 UUID) 앞 8자리 16진수를 u32로. 앞 8자리가 16진수가 아닌 ID(시험·미리보기의 이름 꼴 ID)는
 * 문자열 전체의 FNV-1a 32비트 값을 쓴다 — 양쪽이 같은 함수를 쓰므로 어느 꼴이든 맞는다.
 */
export function peerTag(clientId: string): number {
  if (/^[0-9a-f]{8}/i.test(clientId)) return parseInt(clientId.slice(0, 8), 16)
  let h = 0x811c9dc5
  for (let i = 0; i < clientId.length; i++) {
    h ^= clientId.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** 틀 만들기. 연주자가 8명을 넘으면 앞 8명만 싣는다(엔진 슬롯이 8개라 넘지 않는다) */
export function buildLevelFrame(seq: number, hintMs: number, entries: readonly LevelEntry[]): Uint8Array<ArrayBuffer> {
  const n = Math.min(entries.length, LEVEL_FRAME_MAX_ENTRIES)
  const bytes = new Uint8Array(HEADER_BYTES + ENTRY_BYTES * n)
  const view = new DataView(bytes.buffer)
  bytes[0] = LEVEL_FRAME_VERSION
  bytes[1] = n
  view.setUint16(2, seq & 0xffff)
  bytes[4] = Math.max(0, Math.min(255, Math.round(hintMs / HINT_UNIT_MS)))
  for (let i = 0; i < n; i++) {
    view.setUint32(HEADER_BYTES + ENTRY_BYTES * i, entries[i].tag >>> 0)
    bytes[HEADER_BYTES + ENTRY_BYTES * i + 4] = levelToByte(entries[i].level)
  }
  return bytes
}

/** 틀 풀기. 판 번호·길이(`6 + 5N`)·N ≤ 8이 맞지 않으면 null */
export function parseLevelFrame(data: ArrayBuffer | ArrayBufferView): LevelFrame | null {
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (bytes.length < HEADER_BYTES || bytes[0] !== LEVEL_FRAME_VERSION) return null
  const n = bytes[1]
  if (n > LEVEL_FRAME_MAX_ENTRIES || bytes.length !== HEADER_BYTES + ENTRY_BYTES * n) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const entries: LevelEntry[] = []
  for (let i = 0; i < n; i++) {
    entries.push({ tag: view.getUint32(HEADER_BYTES + ENTRY_BYTES * i), level: byteToLevel(bytes[HEADER_BYTES + ENTRY_BYTES * i + 4]) })
  }
  return { seq: view.getUint16(2), hintMs: bytes[4] * HINT_UNIT_MS, entries }
}

/** `seq`가 `last`보다 새 것인가(16비트 순환): 차이가 1..32767이면 새 것, 그 밖(같음·32768 이상)은 오래된 것 */
export function isNewerSeq(seq: number, last: number): boolean {
  const diff = (seq - last) & 0xffff
  return diff >= 1 && diff <= 0x7fff
}

/**
 * 연결(데이터 채널) 하나의 순서 문지기. `accept(seq, nowMs)`가 true면 그 틀을 받아들인다.
 * 500 ms 넘게 받아들인 틀이 없으면 기준을 버리고 다음 틀을 무조건 받는다.
 */
export function createSeqGate(): (seq: number, nowMs: number) => boolean {
  let last: { seq: number; at: number } | null = null
  return (seq, nowMs) => {
    if (last && nowMs - last.at <= SEQ_RESET_MS && !isNewerSeq(seq, last.seq)) return false
    last = { seq, at: nowMs }
    return true
  }
}

/**
 * 틀의 표식을 서버 명단(연주자 ID 목록)에 맞춘다: 명단에 없는 표식은 버리고, 명단 안에서 표식이 겹치는 연주자들은 그리지 않는다.
 * 같은 표식이 틀에 두 번 실렸으면 뒤의 것이 이긴다.
 */
export function resolveLevels(entries: readonly LevelEntry[], performerIds: readonly string[]): Record<string, number> {
  const byTag = new Map<number, string | null>()
  for (const id of performerIds) {
    const tag = peerTag(id)
    byTag.set(tag, byTag.has(tag) ? null : id)
  }
  const out: Record<string, number> = {}
  for (const e of entries) {
    const id = byTag.get(e.tag >>> 0)
    if (id) out[id] = e.level
  }
  return out
}
