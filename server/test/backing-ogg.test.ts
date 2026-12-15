/**
 * 합주실 음원 올리기 검사기(P2-38 S1, src/lib/backingOgg.ts) — 엔진과 같은 fixture 묶음으로 판정을 맞춘다.
 *
 * `fixtures/backing-ogg/manifest.json`(band-dsp 시험 표가 만든다)을 **전부** 돌며 통과/거부·판정·길이·채널·pre-skip을 본다.
 * 거부 사유(`rule`)는 README가 "서버는 맞출 필요 없다"고 하지만, 검사 순서까지 Rust와 같게 옮겼으므로 여기서는 같다고 단언한다 —
 * 어긋나면 두 파서가 갈라졌다는 신호다(설계 2.1절 "서버 검사기는 같은 규칙을 쓴다").
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BACKING_HEAD_BYTES, BACKING_MAX_FRAMES, BACKING_TAIL_BYTES, lastOggGranule, opusIsCeltOnly, opusPacketByteLimit, opusPacketSamples,
  readOpusHead, validateBackingOgg, validateBackingOggFile, validateBackingOggSync,
} from '../src/lib/backingOgg'

const DIR = join(__dirname, '..', '..', 'fixtures', 'backing-ogg')

interface Fixture {
  file: string
  verdict: 'ok' | 'unsupported-format' | 'too-long'
  serverVerdict?: 'ok' | 'unsupported-format' | 'too-long'
  frames?: number
  channels?: number
  preSkip?: number
  rule?: string
}
const manifest = JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8')) as {
  version: number; serverMaxFrames: number; engineMaxFrames: number; fixtures: Fixture[]
}
const load = (file: string) => readFileSync(join(DIR, ...file.split('/')))

describe('backing Ogg validator — shared fixtures (fixtures/backing-ogg)', () => {
  it('the manifest is the one this validator was written against', () => {
    assert.equal(manifest.version, 1)
    assert.equal(manifest.serverMaxFrames, BACKING_MAX_FRAMES, '서버 길이 한도 = 10분 + 0.5초')
    assert.equal(manifest.fixtures.filter(f => f.verdict === 'ok').length, 23)
    assert.equal(manifest.fixtures.filter(f => f.verdict !== 'ok').length, 79)
  })

  it('every file on disk is in the manifest and the other way round', () => {
    const onDisk = ['ok', 'bad'].flatMap(d => readdirSync(join(DIR, d)).map(n => `${d}/${n}`)).sort()
    assert.deepEqual(manifest.fixtures.map(f => f.file).sort(), onDisk)
  })

  for (const f of manifest.fixtures) {
    const want = f.serverVerdict ?? f.verdict
    it(`${f.file} → ${want}${f.rule ? ` (${f.rule})` : ''}`, () => {
      const got = validateBackingOggSync(load(f.file))
      if (want === 'ok') {
        assert.deepEqual(got.ok ? { frames: got.frames, channels: got.channels, preSkip: got.preSkip } : got,
          { frames: f.frames, channels: f.channels, preSkip: f.preSkip })
        return
      }
      assert.equal(got.ok, false, '거부해야 한다')
      if (got.ok) return
      assert.equal(got.verdict, want)
      // serverVerdict가 따로 있는 파일(엔진은 통과)은 엔진 rule이 없다 — 서버는 길이 초과로 거부한다
      assert.equal(got.rule, f.serverVerdict ? 'too-long' : f.rule, 'band-dsp와 같은 사유(검사 순서가 같다)')
    })
  }

  it('with the engine limit, the verdicts equal the engine column (only the length limit differs)', () => {
    for (const f of manifest.fixtures) {
      const got = validateBackingOggSync(load(f.file), manifest.engineMaxFrames)
      assert.equal(got.ok ? 'ok' : got.verdict, f.verdict, f.file)
      if (!got.ok) assert.equal(got.rule, f.rule, f.file)
    }
  })

  it('scanning in windows gives the same result as scanning the whole buffer, for every fixture', async () => {
    // 창을 가장 작게(페이지 하나 크기) 잡아 조각 경계를 최대한 많이 넘긴다
    for (const f of manifest.fixtures) {
      const data = load(f.file)
      assert.deepEqual(await validateBackingOgg(data, undefined, 1), validateBackingOggSync(data), f.file)
    }
  })

  it('validating a file in chunks gives the same result as the buffer (never loads it whole)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'backing-ogg-test-'))
    try {
      const path = join(dir, 'x.ogg')
      for (const f of manifest.fixtures) {
        const data = load(f.file)
        writeFileSync(path, data)
        for (const windowBytes of [1, 512 * 1024]) {
          assert.deepEqual(await validateBackingOggFile(path, undefined, windowBytes), { ...validateBackingOggSync(data), bytes: data.length }, f.file)
        }
      }
      // 조각 여러 개에 걸친 큰 입력: 멀쩡한 곡을 지나 3 MB 뒤의 쓰레기까지 가서 같은 사유로 거부한다
      const big = Buffer.concat([load('ok/app-stereo.ogg'), Buffer.alloc(3 * 1024 * 1024, 7)])
      writeFileSync(path, big)
      assert.deepEqual(await validateBackingOggFile(path), { ok: false, verdict: 'unsupported-format', rule: 'trailing-bytes', bytes: big.length })
      await assert.rejects(validateBackingOggFile(join(dir, 'missing.ogg')))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('yields to the event loop between windows', async () => {
    // 창마다 양보한다: 작은 창으로 훑는 동안 타이머가 돈다
    const data = load('ok/limit-600_5s.ogg')
    let ticks = 0
    const timer = setInterval(() => { ticks++ }, 0)
    try {
      for (let i = 0; i < 40 && ticks === 0; i++) await validateBackingOgg(data, undefined, 1)
    } finally {
      clearInterval(timer)
    }
    assert.ok(data.length <= 65_307 || ticks > 0, '창 하나보다 큰 입력이면 검사 중에 타이머가 돌아야 한다')
  })
})

describe('backing Ogg validator — TOC rules (RFC 6716 3.1)', () => {
  it('counts samples per config and frame-count code', () => {
    assert.equal(opusPacketSamples(0xfc, undefined), 960) // CELT FB 20 ms, code 0
    assert.equal(opusPacketSamples(0xfd, undefined), 1920)
    assert.equal(opusPacketSamples(0xff, 6), 5760)
    assert.equal(opusPacketSamples(0xff, 7), null, '140 ms')
    assert.equal(opusPacketSamples(0xff, 0), null, '프레임 수 0')
    assert.equal(opusPacketSamples(0xff, undefined), null, '코드 3인데 둘째 바이트 없음')
    assert.equal(opusPacketSamples(0xff, 0xc0 | 3), 2880, 'VBR·패딩 비트는 길이와 무관')
    assert.equal(opusPacketSamples(0xe0, undefined), 120)
    assert.equal(opusPacketSamples(0x48, undefined), 960, 'SILK WB 20 ms(길이로는 셀 수 있다)')
  })

  it('accepts CELT-only configs (16..31) and nothing below', () => {
    for (let config = 0; config < 32; config++) assert.equal(opusIsCeltOnly(config << 3), config >= 16, `config ${config}`)
  })

  it('bounds packet bytes by the smaller of the RFC maximum and 1,500 bytes per 20 ms', () => {
    assert.equal(opusPacketByteLimit(0xfc, undefined), 1276)
    assert.equal(opusPacketByteLimit(0xfd, undefined), 2551)
    assert.equal(opusPacketByteLimit(0xfe, undefined), 2553)
    assert.equal(opusPacketByteLimit(0xff, 6), 7662)
    assert.equal(opusPacketByteLimit(0xe0, undefined), 187)
    assert.equal(opusPacketByteLimit(0xe3, 48), 9000)
    assert.equal(opusPacketByteLimit(0xff, 0), null)
  })
})

describe('backing Ogg — length from head and tail only (history stems)', () => {
  const full = (file: string) => {
    const r = validateBackingOggSync(load(file), Number.MAX_SAFE_INTEGER)
    assert.ok(r.ok, file)
    return r
  }

  it('head + last 70 KB give the same length as a full scan, for every passing fixture', () => {
    for (const f of manifest.fixtures.filter(x => x.verdict === 'ok')) {
      const data = load(f.file)
      const head = readOpusHead(data.subarray(0, BACKING_HEAD_BYTES))
      const granule = lastOggGranule(data.subarray(Math.max(0, data.length - BACKING_TAIL_BYTES)))
      assert.ok(head && granule !== null, f.file)
      const want = full(f.file)
      assert.deepEqual({ frames: granule - head.preSkip, channels: head.channels }, { frames: want.frames, channels: want.channels }, f.file)
    }
  })

  it('finds nothing in a tail that does not end on a CRC-valid EOS page', () => {
    const data = load('ok/ffmpeg-stereo.ogg')
    assert.equal(lastOggGranule(data.subarray(0, data.length - 10)), null, '끝이 잘림')
    assert.equal(lastOggGranule(Buffer.concat([data, Buffer.from('garbage-bytes')])), null, '끝에 남는 바이트')
    const flipped = Buffer.from(data)
    flipped[flipped.length - 1] ^= 1
    assert.equal(lastOggGranule(flipped), null, 'CRC 틀림')
    assert.equal(lastOggGranule(load('bad/no-eos-flag.ogg')), null, 'EOS 없음')
    assert.equal(lastOggGranule(Buffer.alloc(0)), null)
    assert.equal(lastOggGranule(Buffer.from('OggS')), null)
  })

  it('looks at no more than 64 OggS candidates from the end (bounded work on hostile tails)', () => {
    const data = load('ok/ffmpeg-stereo.ogg')
    const want = lastOggGranule(data)
    assert.ok(want !== null)
    // 유효한 마지막 페이지 뒤에 가짜 OggS가 63개면 아직 찾고, 64개면 포기한다(그런 꼬리는 어차피 "조각 끝에서 끝나는 페이지"가 아니다)
    const fake = (n: number) => Buffer.concat([data, Buffer.from('OggS'.repeat(n))])
    assert.equal(lastOggGranule(fake(64)), null)
    assert.equal(lastOggGranule(Buffer.from('OggS'.repeat(60_000))), null, '256 KB를 OggS로 채워도 곧 끝난다')
  })

  it('a fake OggS inside the last page body does not fool the tail scan', () => {
    const data = Buffer.from(load('ok/ffmpeg-stereo.ogg'))
    const want = lastOggGranule(data)
    assert.ok(want !== null)
    // 마지막 페이지 본문 끝 4바이트를 OggS로 바꾸고 CRC를 다시 맞추는 대신, 판정이 "CRC가 맞는 페이지"에만 기대는지 본다:
    // 본문을 바꾸면 CRC가 틀려 마지막 페이지 자체가 무효가 된다 → null (가짜 머리를 페이지로 읽지 않는다)
    data.write('OggS', data.length - 4, 'latin1')
    assert.equal(lastOggGranule(data), null)
  })

  it('rejects heads that are not a valid OpusHead page', () => {
    assert.equal(readOpusHead(load('bad/head-vorbis.ogg')), null)
    assert.equal(readOpusHead(load('bad/head-channels-3.ogg')), null)
    assert.equal(readOpusHead(load('bad/gain-over-plus-12db.ogg')), null)
    assert.equal(readOpusHead(load('bad/not-ogg-mp3.ogg')), null)
    assert.equal(readOpusHead(Buffer.from('RIFF....WAVEfmt ')), null, '옛 WAV 스템')
    assert.deepEqual(readOpusHead(load('ok/ffmpeg-mono.ogg')), { channels: 1, preSkip: 312 })
  })
})
