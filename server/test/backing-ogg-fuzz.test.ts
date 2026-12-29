/**
 * 합주실 음원 Ogg 검사기 **차등 퍼징**(P2-38) — 엔진(`band-dsp` `OggOpusStem::parse`)과 서버(`src/lib/backingOgg.ts`)가 같은 변형 바이트에
 * 같은 판정을 내는가.
 *
 * 사례는 `fixtures/backing-ogg/fuzz/corpus.json`에 있다: 바탕 파일(공용 fixture의 `ok/*`) + 변형 명령 목록 + **엔진이 낸 판정**(거부 사유 `r`,
 * 통과면 길이 `fr`). 이 corpus를 만드는 쪽은 `client/src-tauri/crates/band-dsp/tests/ogg_differential.rs`다(명령 뜻·다시 쓰는 법·긴 판이
 * 거기 적혀 있다 — 아래 `applyOps`는 그 파일의 `apply`와 같아야 한다).
 *
 * 사례마다: 서버 검사기 세 판(동기·조각 단위 비동기·파일)이 서로 같고 엔진 판정과 같다(통과/거부, 판정, 사유, 길이). 어느 판도 예외를 던지지 않고,
 * 사례 하나가 시간 상한 안에 끝난다. 다른 corpus(긴 판 출력)는 `BAND_OGG_FUZZ_CORPUS=<경로>`로 준다.
 * 한계: 시간 상한은 검사가 **돌아온 뒤** 잰다. 동기 검사의 무한 루프는 이벤트 루프를 막아 node 안에서 끊을 수 없으므로 CI 잡 시간 한도로
 * 드러난다 — 같은 corpus의 엔진 쪽 감시견(`ogg_differential.rs` `start_watchdog`)이 멈춘 사례 번호를 찍는 쪽이다. 비동기(조각) 판의 멈춤은
 * 이 시험의 `timeout`이 잡는다.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { BACKING_MAX_FRAMES, validateBackingOgg, validateBackingOggFile, validateBackingOggSync, type BackingOggResult } from '../src/lib/backingOgg'

const DIR = join(__dirname, '..', '..', 'fixtures', 'backing-ogg')
const CORPUS = process.env.BAND_OGG_FUZZ_CORPUS || join(DIR, 'fuzz', 'corpus.json')
/** 사례 하나(동기판)의 시간 상한. 정상은 수십 µs다 — 넘으면 "끝나지 않음"으로 본다 */
const CASE_TIME_LIMIT_MS = 500
/** 파일판은 사례마다 임시 파일을 쓰므로 이만큼에 하나만 돌린다(동기·비동기판은 전부) */
const FILE_EVERY = 25

type OpJson =
  | ['x', number, number] | ['s', number, number] | ['t', number] | ['d', number, number] | ['i', number, string]
  | ['r', number, number, number] | ['c', number, number, number] | ['g', number, string] | ['f', number] | ['F']
interface CaseJson { b: number; m: string; o: OpJson[]; r: string; fr?: number }
interface CorpusJson { version: number; seed: number; maxFrames: number; bases: { file: string; bytes: number }[]; cases: CaseJson[] }

// ---- 변형 명령 해석기(Rust `apply`와 같다) ----

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let r = (i << 24) >>> 0
    for (let k = 0; k < 8; k++) r = (r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1) >>> 0
    t[i] = r
  }
  return t
})()

/** `at`에서 시작하는 쪽의 길이(캡처·버전은 보지 않는다). 버퍼 안에 다 있지 않으면 null */
function pageLenAt(b: Buffer, at: number): number | null {
  if (at + 27 > b.length) return null
  const n = b[at + 26]
  if (at + 27 + n > b.length) return null
  let len = 27 + n
  for (let i = 0; i < n; i++) len += b[at + 27 + i]
  return at + len <= b.length ? len : null
}

function fixCrc(b: Buffer, at: number): void {
  const len = pageLenAt(b, at)
  if (len === null) return
  b.fill(0, at + 22, at + 26)
  let crc = 0
  for (let i = at; i < at + len; i++) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ b[i]) & 0xff]) >>> 0
  b.writeUInt32LE(crc, at + 22)
}

function xorshiftBytes(seed: number, n: number): Buffer {
  let x = (seed | 1) >>> 0
  const out = Buffer.alloc(n)
  for (let i = 0; i < n; i++) {
    x = (x ^ (x << 13)) >>> 0
    x = (x ^ (x >>> 17)) >>> 0
    x = (x ^ (x << 5)) >>> 0
    out[i] = x & 0xff
  }
  return out
}

function inRange(cond: boolean, op: OpJson): void {
  if (!cond) throw new Error(`corpus 명령이 버퍼 밖을 가리킨다: ${JSON.stringify(op)}`)
}

function applyOps(base: Buffer, ops: OpJson[]): Buffer {
  let b = Buffer.from(base)
  for (const op of ops) {
    switch (op[0]) {
      case 'x': inRange(op[1] < b.length, op); b[op[1]] ^= op[2]; break
      case 's': inRange(op[1] < b.length, op); b[op[1]] = op[2]; break
      case 't': inRange(op[1] <= b.length, op); b = b.subarray(0, op[1]); break
      case 'd': inRange(op[1] + op[2] <= b.length, op); b = Buffer.concat([b.subarray(0, op[1]), b.subarray(op[1] + op[2])]); break
      case 'i': inRange(op[1] <= b.length, op); b = Buffer.concat([b.subarray(0, op[1]), Buffer.from(op[2], 'hex'), b.subarray(op[1])]); break
      case 'r': inRange(op[1] <= b.length, op); b = Buffer.concat([b.subarray(0, op[1]), xorshiftBytes(op[3], op[2]), b.subarray(op[1])]); break
      case 'c': {
        inRange(op[1] + op[2] <= b.length && op[3] <= b.length, op)
        const piece = Buffer.from(b.subarray(op[1], op[1] + op[2]))
        b = Buffer.concat([b.subarray(0, op[3]), piece, b.subarray(op[3])])
        break
      }
      case 'g': inRange(op[1] + 14 <= b.length, op); b.writeBigUInt64LE(BigInt(op[2]), op[1] + 6); break
      case 'f': fixCrc(b, op[1]); break
      case 'F': {
        let at = 0
        for (let len = pageLenAt(b, at); len !== null; len = pageLenAt(b, at)) {
          fixCrc(b, at)
          at += len
        }
        break
      }
      default: throw new Error(`모르는 corpus 명령: ${JSON.stringify(op)}`)
    }
  }
  return b
}

// ---- 판정 비교 ----

/** 사례의 기대(엔진) 판정을 서버 결과 모양으로: 판정은 사유에서 정해진다(`too-long`만 `too-long`, 나머지 `unsupported-format`) */
function expected(c: CaseJson): string {
  if (c.r === 'ok') return `ok frames=${c.fr}`
  return `${c.r === 'too-long' ? 'too-long' : 'unsupported-format'}/${c.r}`
}
function describeResult(r: BackingOggResult): string {
  return r.ok ? `ok frames=${r.frames}` : `${r.verdict}/${r.rule}`
}

describe('backing Ogg validator — differential fuzz against the engine (fixtures/backing-ogg/fuzz)', () => {
  const corpus = JSON.parse(readFileSync(CORPUS, 'utf8')) as CorpusJson
  const bases = corpus.bases.map(f => readFileSync(join(DIR, ...f.file.split('/'))))

  it('the corpus is the one this test reads (format, length limit, base files)', () => {
    assert.equal(corpus.version, 1)
    assert.equal(corpus.maxFrames, BACKING_MAX_FRAMES, '두 쪽을 서버 길이 한도로 견준다')
    corpus.bases.forEach((f, i) => assert.equal(bases[i].length, f.bytes, `${f.file}: 바탕 파일이 corpus를 만들 때와 다르다`))
    // 긴 판 corpus(경로를 잘못 준 빈 파일 포함)도 0개를 대조하고 녹색이 되지 않게 늘 본다
    assert.ok(corpus.cases.length > 0, '사례가 없다')
    if (!process.env.BAND_OGG_FUZZ_CORPUS) assert.ok(corpus.cases.length >= 4000, `사례 ${corpus.cases.length}개`)
  })

  it('every case: same verdict, rule and length as the engine; sync, windowed and file scans agree; no throw; bounded time', { timeout: process.env.BAND_OGG_FUZZ_CORPUS ? Infinity : 120_000 }, async () => {
    const t0 = performance.now()
    const mismatches: string[] = []
    const dir = mkdtempSync(join(tmpdir(), 'band-ogg-fuzz-'))
    let slowest = 0
    let fileRuns = 0
    try {
      for (let i = 0; i < corpus.cases.length; i++) {
        const c = corpus.cases[i]
        const bytes = applyOps(bases[c.b], c.o)
        const t = performance.now()
        let sync: BackingOggResult
        try {
          sync = validateBackingOggSync(bytes, corpus.maxFrames)
        } catch (e) {
          assert.fail(`사례 ${i}(${c.m}): 동기판이 예외를 던졌다: ${e instanceof Error ? e.stack : e}`)
        }
        const took = performance.now() - t
        slowest = Math.max(slowest, took)
        assert.ok(took < CASE_TIME_LIMIT_MS, `사례 ${i}(${c.m}): 동기판이 ${took.toFixed(1)} ms 걸렸다`)
        const want = expected(c)
        const got = describeResult(sync)
        if (got !== want) mismatches.push(`사례 ${i}(${c.m}, 바탕 ${corpus.bases[c.b].file}, ${bytes.length} B): 엔진 ${want} / 서버 ${got}`)
        // 조각 단위 판(창 = 쪽 하나 최대 크기 — 바탕이 65 KB를 넘지 않아도 창 경계를 지나게 작게 준다)
        const windowed = await validateBackingOgg(bytes, corpus.maxFrames, 1)
        assert.deepEqual(windowed, sync, `사례 ${i}(${c.m}): 조각 단위 판이 동기판과 다르다`)
        if (i % FILE_EVERY === 0) {
          const path = join(dir, `case-${i}.ogg`)
          writeFileSync(path, bytes)
          const { bytes: size, ...file } = await validateBackingOggFile(path, corpus.maxFrames, 1)
          assert.equal(size, bytes.length)
          assert.deepEqual(file, sync, `사례 ${i}(${c.m}): 파일판이 동기판과 다르다`)
          rmSync(path)
          fileRuns++
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    const total = performance.now() - t0
    console.log(`  ogg 차등 퍼징(서버): 사례 ${corpus.cases.length}개(파일판 ${fileRuns}개), ${(total / 1000).toFixed(2)}초, 동기판 사례당 최대 ${slowest.toFixed(2)} ms`)
    assert.deepEqual(mismatches.slice(0, 20), [], `엔진과 판정이 다른 사례 ${mismatches.length}개`)
  })
})
