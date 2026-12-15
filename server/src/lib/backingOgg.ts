/**
 * 합주실 음원(P2-38) Ogg Opus 구조 검사기 — 디코드하지 않는다(설계 docs/overhaul/backing-track-design.md 1.5절 A-5·2.1절).
 *
 * 엔진(`client/src-tauri/crates/band-dsp/src/backing/{ogg,index}.rs`)과 **같은 규칙·같은 검사 순서**다. 두 쪽이 같은 fixture
 * 묶음(`fixtures/backing-ogg/`, 기대 판정 `manifest.json`)을 읽어 판정이 갈라지지 않게 한다(`test/backing-ogg.test.ts`).
 * 규칙을 바꾸면 Rust 쪽·fixture·그 README를 같이 바꾼다. 서버는 libopus가 없어 패킷 안쪽은 보지 않는다(TOC 두 바이트까지).
 *
 * 판정 규칙은 순수 코드다(네트워크·시계 없음, 파일은 `validateBackingOggFile`이 읽기만). 20 MB를 한 번에 훑으면 이벤트 루프(시그널링과 같은 스레드)를 수십~수백 ms
 * 막으므로 요청 처리에서는 `validateBackingOggFile`(파일을 512 KB 조각으로 읽어 훑고 조각마다 양보 — 전체를 메모리에 올리지 않는다)을 쓴다.
 * 시험·작은 입력용 동기판은 `validateBackingOggSync`.
 */
import { promises as fsp } from 'fs'

/** 서버가 받는 가장 긴 곡: 10분 + 0.5초(48 kHz 프레임). 엔진 한도(10분 30초)보다 빡빡하다 */
export const BACKING_MAX_FRAMES = 28_824_000
/** 올리는 변환본의 바이트 상한(설계 1.1절: 160k VBR 10분 ≈ 12 MB에 여유) */
export const BACKING_MAX_UPLOAD_BYTES = 20 * 1024 * 1024
/** `OpusHead` 출력 이득 허용 범위: ±12 dB(Q7.8) */
export const BACKING_MAX_GAIN_Q8 = 12 * 256
/** 어떤 패킷도 넘을 수 없는 바이트 수(120 ms × 20 ms당 1,500바이트) */
export const BACKING_MAX_PACKET_BYTES = 9000
/** 한 패킷이 낼 수 있는 가장 긴 길이(120 ms, 48 kHz 샘플) */
const MAX_PACKET_SAMPLES = 5760

const PAGE_HEADER_BYTES = 27
const FLAG_CONTINUED = 0x01
const FLAG_BOS = 0x02
const FLAG_EOS = 0x04
/** 한 번에 메모리에 올려 훑는 조각 크기. 조각을 바꿀 때마다 이벤트 루프에 양보한다 */
const SCAN_WINDOW_BYTES = 512 * 1024

/** 거부 사유 코드. `band-dsp`의 `OggError::code()`와 같은 문자열이다(manifest의 `rule`) */
export type BackingOggRule =
  | 'truncated' | 'capture' | 'page-version' | 'page-flags' | 'crc' | 'serial' | 'bos' | 'opus-head' | 'channels' | 'mapping'
  | 'output-gain' | 'opus-tags' | 'header-granule' | 'continued' | 'packet' | 'opus-mode' | 'packet-size' | 'granule' | 'eos'
  | 'no-eos' | 'end-trim' | 'pre-skip' | 'zero-length' | 'dangling-packet' | 'trailing-bytes' | 'no-audio' | 'too-long'

/** 계약의 오류 코드에서 `backing-`을 뗀 것: 길이 초과만 `too-long`, 나머지는 `unsupported-format` */
export type BackingOggVerdict = 'unsupported-format' | 'too-long'

export type BackingOggResult =
  | { ok: true; frames: number; channels: number; preSkip: number; gainQ8: number; maxPacketBytes: number }
  | { ok: false; verdict: BackingOggVerdict; rule: BackingOggRule }

const fail = (rule: BackingOggRule): BackingOggResult =>
  ({ ok: false, verdict: rule === 'too-long' ? 'too-long' : 'unsupported-format', rule })

// CRC-32(다항식 0x04C11DB7, 초기값 0, 반사·마지막 XOR 없음 — RFC 3533)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let r = (i << 24) >>> 0
    for (let k = 0; k < 8; k++) r = (r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1) >>> 0
    t[i] = r
  }
  return t
})()

/** 페이지 CRC: CRC 칸(22..26)은 0으로 본다 */
function pageCrc(data: Uint8Array, start: number, end: number): number {
  let crc = 0
  const crcAt = start + 22
  for (let i = start; i < end; i++) {
    const b = i >= crcAt && i < crcAt + 4 ? 0 : data[i]
    crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ b) & 0xff]) >>> 0
  }
  return crc
}

interface Page {
  flags: number
  /** granule. -1(끝나는 패킷 없음)이면 `none`, 2^53 이상(음수 포함)이면 `huge` */
  granule: number
  granuleNone: boolean
  granuleHuge: boolean
  serial: number
  /** 세그먼트 표 시작·개수, 본문 시작 */
  lacingAt: number
  segments: number
  bodyAt: number
  /** 페이지 전체 바이트 수 */
  len: number
}

/** `data[pos..]`의 맨 앞에서 페이지 하나를 읽는다. 검사 순서: 캡처 → 길이 → 버전 → 플래그 → 길이 → CRC (Rust `read_page`와 같다) */
function readPage(data: Buffer, pos: number): Page | BackingOggRule {
  const avail = data.length - pos
  const n = Math.min(avail, 4)
  for (let i = 0; i < n; i++) if (data[pos + i] !== 'OggS'.charCodeAt(i)) return 'capture'
  if (avail < PAGE_HEADER_BYTES) return 'truncated'
  if (data[pos + 4] !== 0) return 'page-version'
  const flags = data[pos + 5]
  if (flags & ~(FLAG_CONTINUED | FLAG_BOS | FLAG_EOS)) return 'page-flags'
  const segments = data[pos + 26]
  const lacingAt = pos + PAGE_HEADER_BYTES
  const bodyAt = lacingAt + segments
  if (bodyAt > data.length) return 'truncated'
  let bodyLen = 0
  for (let i = lacingAt; i < bodyAt; i++) bodyLen += data[i]
  const len = PAGE_HEADER_BYTES + segments + bodyLen
  if (pos + len > data.length) return 'truncated'
  if (pageCrc(data, pos, pos + len) !== data.readUInt32LE(pos + 22)) return 'crc'
  const lo = data.readUInt32LE(pos + 6)
  const hi = data.readUInt32LE(pos + 10)
  const granuleNone = lo === 0xffffffff && hi === 0xffffffff
  // 2^53 이상은 Number로 정확히 못 든다. 그런 값은 음수(> i64::MAX)이거나 패킷 길이 합(20 MB 파일에서 2^37 미만)보다 크다 — 둘 다 거부
  const granuleHuge = !granuleNone && hi >= 0x200000
  return { flags, granule: granuleHuge || granuleNone ? 0 : hi * 0x100000000 + lo, granuleNone, granuleHuge, serial: data.readUInt32LE(pos + 14), lacingAt, segments, bodyAt, len }
}

/**
 * Opus 패킷이 내는 샘플 수(48 kHz)를 TOC로 계산한다(RFC 6716 3.1절). `second`는 둘째 바이트(없으면 undefined — 프레임 수 코드 3일 때만 읽는다).
 * 프레임 수 0, 코드 3인데 둘째 바이트 없음, 합계 120 ms 초과는 null.
 */
export function opusPacketSamples(first: number, second: number | undefined): number | null {
  const config = first >> 3
  const frame = config < 12 ? [480, 960, 1920, 2880][config & 3] : config < 16 ? [480, 960][config & 1] : [120, 240, 480, 960][config & 3]
  const code = first & 3
  let count: number
  if (code === 0) count = 1
  else if (code !== 3) count = 2
  else if (second === undefined) return null
  else count = second & 0x3f
  const total = frame * count
  return count > 0 && total <= MAX_PACKET_SAMPLES ? total : null
}

/** TOC가 CELT 전용 구성(config 16~31)인가. SILK·하이브리드는 seek 뒤 오차 한도를 못 지켜 받지 않는다(설계 2.1절) */
export function opusIsCeltOnly(toc: number): boolean {
  return toc >> 3 >= 16
}

/** 이 TOC의 패킷이 가질 수 있는 가장 긴 바이트 수: RFC 6716 프레임 수 코드별 최대와 20 ms당 1,500바이트 가운데 작은 값. TOC가 틀리면 null */
export function opusPacketByteLimit(first: number, second: number | undefined): number | null {
  const samples = opusPacketSamples(first, second)
  if (samples === null) return null
  const code = first & 3
  const rfc = code === 0 ? 1276 : code === 1 ? 2551 : code === 2 ? 2553 : 1277 * ((second ?? 0) & 0x3f)
  return Math.min(rfc, Math.floor(samples * 25 / 16))
}

/** 세그먼트 표가 "패킷 하나, 페이지 안에서 끝남"인가 */
function singlePacket(data: Buffer, p: Page): boolean {
  if (p.segments === 0) return false
  for (let i = 0; i < p.segments - 1; i++) if (data[p.lacingAt + i] !== 255) return false
  return data[p.lacingAt + p.segments - 1] < 255
}

/** 페이지 하나의 최대 바이트 수(머리 27 + 세그먼트 표 255 + 본문 255 × 255) */
const MAX_PAGE_BYTES = PAGE_HEADER_BYTES + 255 + 255 * 255

/**
 * 훑기가 보는 창: 입력의 `[base, base + buf.length)` 조각. 훑기는 페이지를 읽기 전에 "이 위치부터 페이지 하나가 다 들어오는가"를
 * 확인하고, 아니면 그 위치를 `yield`한다 — 몰이꾼(driver)이 그 위치에서 시작하는 새 조각으로 창을 바꾼다. 그래서 입력 전체를
 * 메모리에 올리지 않고(파일이면 조각 하나만) 훑을 수 있고, 조각을 바꾸는 자리가 곧 이벤트 루프에 양보하는 자리다.
 */
interface ScanWindow { buf: Buffer; base: number }

/** `pos`부터 페이지 하나(또는 입력 끝까지)가 창 안에 있게 한다 */
function* need(w: ScanWindow, size: number, pos: number): Generator<number, void, void> {
  const end = Math.min(size, pos + MAX_PAGE_BYTES)
  if (pos < w.base || end > w.base + w.buf.length) yield pos
}

/** 훑기 본체. Rust `index::scan`과 줄 단위로 대응한다. `size` = 입력 전체 바이트 수 */
function* scan(w: ScanWindow, size: number, maxFrames: number): Generator<number, BackingOggResult, void> {
  // 머리 1: `OpusHead` 패킷 하나만 든 BOS 페이지
  yield* need(w, size, 0)
  let data = w.buf
  const head = readPage(data, 0 - w.base)
  if (typeof head === 'string') return fail(head)
  if (!(head.flags & FLAG_BOS)) return fail('bos')
  if (head.flags & FLAG_CONTINUED) return fail('continued')
  const h = head.bodyAt
  const headLen = head.len - (head.bodyAt - (0 - w.base))
  if (!singlePacket(data, head) || headLen < 19 || data.toString('latin1', h, h + 8) !== 'OpusHead' || data[h + 8] !== 1) return fail('opus-head')
  const channels = data[h + 9]
  if (channels < 1 || channels > 2) return fail('channels')
  if (data[h + 18] !== 0) return fail('mapping')
  const preSkip = data.readUInt16LE(h + 10)
  const gainQ8 = data.readInt16LE(h + 16)
  if (gainQ8 < -BACKING_MAX_GAIN_Q8 || gainQ8 > BACKING_MAX_GAIN_Q8) return fail('output-gain')
  if (head.granuleNone || head.granuleHuge || head.granule !== 0) return fail('header-granule')
  if (head.flags & FLAG_EOS) return fail('no-audio')
  const serial = head.serial
  let pos = head.len

  // 머리 2: `OpusTags` 패킷 하나만 든 페이지
  if (pos >= size) return fail('no-eos')
  yield* need(w, size, pos)
  data = w.buf
  const tags = readPage(data, pos - w.base)
  if (typeof tags === 'string') return fail(tags)
  if (tags.serial !== serial) return fail('serial')
  if (tags.flags & FLAG_BOS) return fail('bos')
  if (tags.flags & FLAG_CONTINUED) return fail('continued')
  const tagsLen = tags.len - (tags.bodyAt - (pos - w.base))
  if (!singlePacket(data, tags) || tagsLen < 8 || data.toString('latin1', tags.bodyAt, tags.bodyAt + 8) !== 'OpusTags') return fail('opus-tags')
  if (tags.granuleNone || tags.granuleHuge || tags.granule !== 0) return fail('header-granule')
  if (tags.flags & FLAG_EOS) return fail('no-audio')
  pos += tags.len

  // 오디오 페이지
  let cum = 0 // 끝난 패킷들의 길이 합
  let lastGranule = 0
  let eos = false
  // 진행 중인 패킷: 지금까지 바이트 수, 앞 두 바이트
  let pktLen = 0
  let pkt0 = 0
  let pkt1 = 0
  let inPacket = false
  let maxPacketBytes = 0

  while (pos < size) {
    yield* need(w, size, pos)
    data = w.buf
    if (eos) {
      // EOS 뒤: 온전한 페이지면 "마지막이 아닌 EOS", 아니면 남는 바이트
      return fail(typeof readPage(data, pos - w.base) === 'string' ? 'trailing-bytes' : 'eos')
    }
    const page = readPage(data, pos - w.base)
    if (typeof page === 'string') return fail(page)
    if (page.serial !== serial) return fail('serial')
    if (page.flags & FLAG_BOS) return fail('bos')
    if (!!(page.flags & FLAG_CONTINUED) !== inPacket) return fail('continued')
    let endedSamples = 0
    let ended = 0
    let at = page.bodyAt
    for (let seg = 0; seg < page.segments; seg++) {
      const l = data[page.lacingAt + seg]
      if (!inPacket) {
        inPacket = true
        pktLen = 0
      }
      // 길이를 세는 데는 패킷의 앞 두 바이트(TOC, 프레임 수)만 있으면 된다
      if (pktLen === 0 && l > 0) pkt0 = data[at]
      if (pktLen < 2 && pktLen + l >= 2) pkt1 = data[at + (1 - pktLen)]
      pktLen += l
      at += l
      // 끝나지 않은 패킷도 여기서 끊는다(수천 쪽에 걸친 패킷 하나를 끝까지 따라가지 않는다)
      if (pktLen > BACKING_MAX_PACKET_BYTES) return fail('packet-size')
      if (l < 255) {
        inPacket = false
        const second = pktLen >= 2 ? pkt1 : undefined
        const samples = pktLen === 0 ? null : opusPacketSamples(pkt0, second)
        if (samples === null) return fail('packet')
        endedSamples += samples
        if (!opusIsCeltOnly(pkt0)) return fail('opus-mode')
        const limit = opusPacketByteLimit(pkt0, second)
        if (limit === null || pktLen > limit) return fail('packet-size')
        ended++
        if (pktLen > maxPacketBytes) maxPacketBytes = pktLen
      }
    }
    cum += endedSamples
    const isEos = !!(page.flags & FLAG_EOS)
    if (ended === 0) {
      if (isEos) return fail('end-trim')
      if (!page.granuleNone) return fail('granule')
    } else {
      // -1(끝나는 패킷이 있는데 값 없음)·음수·합보다 큼 → granule. 마지막 페이지만 합보다 작을 수 있다(끝 자르기)
      if (page.granuleNone || page.granuleHuge || page.granule > cum || (!isEos && page.granule !== cum)) return fail('granule')
      if (cum - page.granule >= endedSamples) return fail('end-trim')
      lastGranule = page.granule
    }
    if (isEos) {
      if (inPacket) return fail('dangling-packet')
      eos = true
    }
    pos += page.len
  }
  if (!eos) return fail('no-eos')
  // 여기까지 왔으면 granule이 있는 오디오 페이지가 하나 이상이다(EOS 페이지는 끝나는 패킷이 있어야 한다)
  const frames = lastGranule - preSkip
  if (frames < 0) return fail('pre-skip')
  if (frames === 0) return fail('zero-length')
  if (frames > maxFrames) return fail('too-long')
  return { ok: true, frames, channels, preSkip, gainQ8, maxPacketBytes }
}

/** 끝까지 한 번에 검사한다(시험·작은 입력). 큰 입력을 요청 처리 중에 부르지 말 것 — `validateBackingOggFile`을 쓴다 */
export function validateBackingOggSync(data: Buffer, maxFrames = BACKING_MAX_FRAMES): BackingOggResult {
  // 창이 입력 전체라 훑기가 조각을 달라고 하지 않는다
  const step = scan({ buf: data, base: 0 }, data.length, maxFrames).next()
  if (!step.done) throw new Error('backing ogg scan asked for a window it already has')
  return step.value
}

/** 메모리의 입력을 `SCAN_WINDOW_BYTES` 조각으로 훑으며 조각마다 이벤트 루프에 양보한다. 판정은 동기판과 같다 */
export async function validateBackingOgg(data: Buffer, maxFrames = BACKING_MAX_FRAMES, windowBytes = SCAN_WINDOW_BYTES): Promise<BackingOggResult> {
  const span = Math.max(windowBytes, MAX_PAGE_BYTES)
  const w: ScanWindow = { buf: data.subarray(0, span), base: 0 }
  const it = scan(w, data.length, maxFrames)
  for (;;) {
    const step = it.next()
    if (step.done) return step.value
    await new Promise<void>(resolve => setImmediate(resolve))
    w.base = step.value
    w.buf = data.subarray(step.value, step.value + span)
  }
}

/**
 * 파일을 **조각 단위로 읽어** 검사한다(설계 1.5절 A-5) — 메모리에는 조각 하나(`SCAN_WINDOW_BYTES`)만 올라온다. 조각을 읽는 자리가
 * 이벤트 루프에 양보하는 자리다. 판정은 동기판과 같다. 반환의 `bytes`는 파일 크기
 */
export async function validateBackingOggFile(path: string, maxFrames = BACKING_MAX_FRAMES, windowBytes = SCAN_WINDOW_BYTES): Promise<BackingOggResult & { bytes: number }> {
  const file = await fsp.open(path, 'r')
  try {
    const size = (await file.stat()).size
    const chunk = Buffer.allocUnsafe(Math.max(windowBytes, MAX_PAGE_BYTES))
    const w: ScanWindow = { buf: chunk.subarray(0, 0), base: 0 }
    const it = scan(w, size, maxFrames)
    for (;;) {
      const step = it.next()
      if (step.done) return { ...step.value, bytes: size }
      let filled = 0
      while (filled < chunk.length) {
        const { bytesRead } = await file.read(chunk, filled, chunk.length - filled, step.value + filled)
        if (bytesRead === 0) break
        filled += bytesRead
      }
      w.base = step.value
      w.buf = chunk.subarray(0, filled)
    }
  } finally {
    await file.close()
  }
}

// ---------------------------------------------------------------------------
// 음원분리 기록 곡의 길이 — 전체를 받지 않고 앞·뒤 조각만 본다(설계 1.1절 "길이 확인")
// ---------------------------------------------------------------------------

/** 기록 곡 길이 확인에 읽는 꼬리 크기: Ogg 페이지는 최대 65,307바이트라 70 KB면 마지막 페이지 머리가 반드시 든다 */
export const BACKING_TAIL_BYTES = 70 * 1024
/** 70 KB 안에서 CRC가 맞는 마지막 페이지를 못 찾았을 때 한 번 더 읽는 크기 */
export const BACKING_TAIL_RETRY_BYTES = 256 * 1024
/** 꼬리에서 뒤에서부터 살펴보는 `OggS` 후보 수 상한 */
export const BACKING_TAIL_MAX_CANDIDATES = 64
/** 머리(`OpusHead` 페이지) 확인에 읽는 크기. `OpusHead` 페이지는 47바이트 안팎이다 */
export const BACKING_HEAD_BYTES = 512

/** 파일 앞 조각에서 `OpusHead`를 읽는다(채널 1~2, 매핑 0, 이득 ±12 dB — 올리기 검사와 같은 규칙). 아니면 null */
export function readOpusHead(head: Buffer): { channels: number; preSkip: number } | null {
  const page = readPage(head, 0)
  if (typeof page === 'string' || !(page.flags & FLAG_BOS) || page.flags & (FLAG_CONTINUED | FLAG_EOS)) return null
  const h = page.bodyAt
  if (!singlePacket(head, page) || page.len - h < 19 || head.toString('latin1', h, h + 8) !== 'OpusHead' || head[h + 8] !== 1) return null
  const channels = head[h + 9]
  const gainQ8 = head.readInt16LE(h + 16)
  if (channels < 1 || channels > 2 || head[h + 18] !== 0 || gainQ8 < -BACKING_MAX_GAIN_Q8 || gainQ8 > BACKING_MAX_GAIN_Q8) return null
  return { channels, preSkip: head.readUInt16LE(h + 10) }
}

/**
 * 파일 뒤 조각에서 **조각 끝에서 끝나는**, CRC가 맞고 EOS이며 granule이 있는 마지막 페이지의 granule을 찾는다. 없으면 null.
 * 뒤에서부터 `OggS`를 찾는다 — 본문 안에 우연히 `OggS`가 있어도 CRC·"조각 끝에서 끝남"이 걸러 낸다.
 */
export function lastOggGranule(tail: Buffer): number | null {
  let from = tail.length - PAGE_HEADER_BYTES
  // 후보마다 CRC를 계산하므로 수를 묶는다(본문을 `OggS`로 채운 꼬리가 이벤트 루프를 오래 막지 못하게). 정상 파일은 첫 후보가 답이다
  for (let tries = 0; from >= 0 && tries < BACKING_TAIL_MAX_CANDIDATES; tries++) {
    const at = tail.lastIndexOf('OggS', from, 'latin1')
    if (at < 0) return null
    const page = readPage(tail, at)
    if (typeof page !== 'string' && at + page.len === tail.length && page.flags & FLAG_EOS && !page.granuleNone && !page.granuleHuge) return page.granule
    from = at - 1
  }
  return null
}
