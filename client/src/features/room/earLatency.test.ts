import { describe, expect, it } from 'vitest'
import type { PeerStats } from '../../native/engineApi'
import {
  EAR_LATENCY_THRESHOLDS,
  earLatencyLevel,
  earLatencyTitleLines,
  estimateEarLatencyMs,
  earLatencyValueText,
  REMOTE_INPUT_SATURATED_MS,
} from './earLatency'
import { peerStatsFixture } from '../../native/testing/engineStats'

// 기본값: 연결됨·RTT 10ms·재생 전(playoutMs 0). 시험은 필요한 칸만 바꾼다
const peer = (over: Partial<PeerStats> = {}): PeerStats => peerStatsFixture(over)

describe('estimateEarLatencyMs (P2-8)', () => {
  it('RTT/2 + playoutMs. 상대 프레임을 모르면 근사(≈)', () => {
    const est = estimateEarLatencyMs(peer({ rttMs: 10, playoutMs: 12 }))
    expect(est.totalMs).toBe(17)
    expect(est.approx).toBe(true)
    expect(est.oneWayMs).toBe(5)
    expect(est.remoteFrameMs).toBeNull()
    // playoutMs에 출력 장치 버퍼가 이미 들어 있어 devicePeriodMs를 다시 더하지 않는다
    expect(earLatencyValueText(est)).toBe('≈ 17 ms')
  })

  it('RTT null이면 추정 불가 → "—"', () => {
    const est = estimateEarLatencyMs(peer({ rttMs: null, playoutMs: 12 }))
    expect(est.totalMs).toBeNull()
    expect(earLatencyLevel(est.totalMs)).toBeNull()
    expect(earLatencyValueText(est)).toBe('—')
    expect(earLatencyTitleLines(est)[0]).toContain('RTT 없음')
  })

  it('재생 전(playoutMs = 0)이면 RTT/2만으로 과소 표시하지 않고 "—"', () => {
    const est = estimateEarLatencyMs(peer({ rttMs: 10, playoutMs: 0 }))
    expect(est.playing).toBe(false)
    expect(est.totalMs).toBeNull()
    expect(earLatencyValueText(est)).toBe('—')
    expect(earLatencyTitleLines(est)[0]).toContain('재생 전')
  })

  it.each([
    ['PCM16 2.5ms 프레임, 입력 128', 2.5, 128 / 48, 0, 22.17],
    ['Opus 5ms 프레임, 입력 128 — 코덱 지연 2.5ms가 더해진다', 5, 128 / 48, 2.5, 27.17],
    ['Opus 10ms 프레임, 입력 256', 10, 256 / 48, 2.5, 34.83],
  ])('상대 입력·프레임·코덱 지연이 다 있으면 더하고 근사 표시를 뗀다: %s', (_name, frame, input, codec, total) => {
    const est = estimateEarLatencyMs(peer({ rttMs: 10, playoutMs: 12, remoteFrameMs: frame, remoteInputBufferMs: input, remoteCodecDelayMs: codec }))
    expect(est.remoteFrameMs).toBe(frame)
    expect(est.codecDelayMs).toBe(codec)
    expect(est.remoteInputMs).toBeCloseTo(input)
    expect(est.totalMs).toBeCloseTo(total, 2)
    expect(est.approx).toBe(false)
    expect(earLatencyValueText(est)).toBe(`${Math.round(total)} ms`)
    const lines = earLatencyTitleLines(est)
    expect(lines[0]).not.toContain('≈')
    expect(lines.join('\n')).toContain(`상대 입력(버퍼+리샘플러): ${input.toFixed(1)}ms`)
    expect(lines.join('\n')).toContain(`상대 코덱: ${codec.toFixed(1)}ms`)
    // 출력 리샘플러가 없으면 그 줄은 없다
    expect(lines.join('\n')).not.toContain('내 출력 리샘플러')
  })

  // 엔진 예산표(`band-engine/tests/sim/ear_latency.rs`의 `PINNED`)가 항마다 못 박은 두 행을 **항별로** 넣어 같은 합이 나오는지 본다.
  // 숫자는 그 표에서 손으로 옮긴 것이다(두 언어 사이에 공유 코드가 없다) — 표의 값이 바뀌면 Rust 시험이 먼저 실패하고 여기를 같이 고치라고 알린다.
  // 화면이 한 항이라도 빼거나 두 번 더하면 합이 달라져 실패한다(행 둘 사이에서 모든 항이 0이 아닌 값을 한 번은 갖는다).
  const BUDGET_ROWS = [
    {
      name: '균형(기본 프리셋) · ASIO 128 / 5ms (48kHz — 리샘플러 없음)',
      rttHalf: 5, inputBuffer: 128 / 48, inputResampler: 0, frame: 5, codec: 2.5, wallBuffer: 6.08, outputBuffer: 128 / 48, outputResampler: 0,
      total: 23.92,
    },
    {
      name: '균형 · cpal 공유 폴백 44.1k 10ms(441) / 5ms (고음질 리샘플러: 입력 69/48, 출력 58/44.1)',
      rttHalf: 5, inputBuffer: 10, inputResampler: 69 / 48, frame: 5, codec: 2.5, wallBuffer: 8.9, outputBuffer: 10, outputResampler: 58 / 44.1,
      total: 44.15,
    },
  ] as const
  const TERMS = ['rttHalf', 'inputBuffer', 'inputResampler', 'frame', 'codec', 'wallBuffer', 'outputBuffer', 'outputResampler'] as const
  type BudgetTerms = Record<(typeof TERMS)[number], number>
  // 엔진이 주는 꼴로: 입력 버퍼 + 입력 리샘플러 = remoteInputBufferMs, 벽시계 버퍼 + 출력 버퍼 = playoutMs
  const estimateRow = (t: BudgetTerms) =>
    estimateEarLatencyMs(
      peer({ rttMs: t.rttHalf * 2, remoteInputBufferMs: t.inputBuffer + t.inputResampler, remoteFrameMs: t.frame, remoteCodecDelayMs: t.codec, playoutMs: t.wallBuffer + t.outputBuffer }),
      t.outputResampler,
    )

  it.each(BUDGET_ROWS)('예산표(ear_latency_budget_table)와 같은 정의, 항마다: $name → "모델 밖 포함" $total ms', (row) => {
    const est = estimateRow(row)
    expect(est.approx).toBe(false)
    // 0.02: 표의 항이 소수 둘째 자리로 적혀 있다(벽시계 버퍼)
    expect(Math.abs(est.totalMs! - row.total)).toBeLessThan(0.02)
    // 항 하나를 1ms 올리면 합도 꼭 1ms 오른다 — 어느 항이든 화면 계산에 한 번씩 들어 있다(빠지면 0, 두 번이면 2)
    for (const term of TERMS) {
      const bumped = estimateRow({ ...row, [term]: row[term] + (term === 'rttHalf' ? 0.5 : 1) })
      expect(bumped.totalMs! - est.totalMs!, term).toBeCloseTo(term === 'rttHalf' ? 0.5 : 1, 6)
    }
  })

  it('예산표의 구간 판정: 균형 ASIO 128은 초록(≤ 25), 44.1k 공유 폴백은 빨강(> 40)', () => {
    expect(earLatencyLevel(estimateRow(BUDGET_ROWS[0]).totalMs)).toBe('good')
    expect(earLatencyLevel(estimateRow(BUDGET_ROWS[1]).totalMs)).toBe('poor')
  })

  it('옛 버전 상대(입력 단계 표식 없음 — 값이 장치 버퍼뿐)는 더하되 ≈: 44.1kHz 장치면 입력 리샘플러 약 1.44ms가 빠져 있다', () => {
    // 옛 앱이 알리는 값은 장치 버퍼 10ms뿐이다(실제 입력 단계는 10 + 69/48 = 11.44)
    const old = peer({ rttMs: 10, playoutMs: 12, remoteFrameMs: 5, remoteCodecDelayMs: 2.5, remoteInputBufferMs: 10, remoteInputIncludesResampler: false })
    const est = estimateEarLatencyMs(old)
    expect(est.remoteInputPartial).toBe(true)
    expect(est.approx).toBe(true)
    expect(est.totalMs).toBeCloseTo(5 + 10 + 5 + 2.5 + 12)
    expect(earLatencyValueText(est)).toBe('≈ 35 ms')
    expect(earLatencyTitleLines(est).join('\n')).toContain('상대 입력(버퍼+리샘플러): 10.0ms 이상(옛 버전 — 리샘플러 몫 모름)')
    // 칸 자체가 없는 옛 엔진 통계(undefined)도 같다
    const missing = { ...old } as Partial<PeerStats>
    delete missing.remoteInputIncludesResampler
    expect(estimateEarLatencyMs(missing as PeerStats).approx).toBe(true)
    // 지금 버전 상대(표식 있음)는 같은 값이라도 ≈ 없이
    const now = estimateEarLatencyMs({ ...old, remoteInputIncludesResampler: true })
    expect(now.remoteInputPartial).toBe(false)
    expect(now.approx).toBe(false)
    // 입력 값이 아예 없으면 "모름(생략)"이지 "옛 버전"이 아니다
    expect(estimateEarLatencyMs({ ...old, remoteInputBufferMs: null }).remoteInputPartial).toBe(false)
  })

  it('내 출력 리샘플러 지연(출력 장치가 48kHz가 아닐 때)을 더한다 — 상대 입력 리샘플러는 상대가 알려 온 입력 값에 들어 있다', () => {
    // 44.1kHz 장치 양쪽(고음질 리샘플러): 상대 입력 10 + 69/48(1.44), 내 출력 58/44.1(1.32)
    const [inRs, outRs] = [69 / 48, 58 / 44.1]
    const stats = peer({ rttMs: 10, playoutMs: 12, remoteFrameMs: 5, remoteInputBufferMs: 10 + inRs, remoteCodecDelayMs: 2.5 })
    const est = estimateEarLatencyMs(stats, outRs)
    expect(est.totalMs).toBeCloseTo(5 + 10 + inRs + 5 + 2.5 + 12 + outRs)
    expect(est.outResampleMs).toBe(outRs)
    expect(est.approx).toBe(false)
    expect(earLatencyTitleLines(est).join('\n')).toContain('내 출력 리샘플러: 1.3ms')
    // 잘못된 값(NaN·음수)은 0으로
    expect(estimateEarLatencyMs(stats, Number.NaN).outResampleMs).toBe(0)
    expect(estimateEarLatencyMs(stats, -1).outResampleMs).toBe(0)
  })

  it('코덱 지연을 모르면(프레임은 있는데 값이 없음 — 그 칸이 없던 엔진) 생략하고 ≈', () => {
    const est = estimateEarLatencyMs(peer({ rttMs: 10, playoutMs: 12, remoteFrameMs: 5, remoteInputBufferMs: 2.5 }))
    expect(est.codecDelayMs).toBeNull()
    expect(est.totalMs).toBeCloseTo(24.5)
    expect(est.approx).toBe(true)
    expect(earLatencyTitleLines(est).join('\n')).toContain('상대 코덱: 모름(생략)')
  })

  it.each([
    ['프레임만(옛 엔진 상대 — 입력 버퍼 보고 없음)', { remoteFrameMs: 5, remoteCodecDelayMs: 0, remoteInputBufferMs: null }, 22],
    ['입력 버퍼만(아직 오디오 못 받음)', { remoteFrameMs: null, remoteInputBufferMs: 2.5 }, 19.5],
    ['둘 다 없음(옛 엔진)', {}, 17],
  ])('하나라도 없으면 있는 항만 더하고 ≈: %s', (_name, over, total) => {
    const est = estimateEarLatencyMs(peer({ rttMs: 10, playoutMs: 12, ...over }))
    expect(est.totalMs).toBeCloseTo(total)
    expect(est.approx).toBe(true)
    expect(earLatencyValueText(est)).toBe(`≈ ${Math.round(total)} ms`)
    expect(earLatencyTitleLines(est).join('\n')).toContain('모름(생략)')
  })

  it('상대 입력 버퍼 포화값(65.535ms = "그 이상")이면 더하되 ≈, 툴팁에 "이상"', () => {
    const est = estimateEarLatencyMs(peer({ rttMs: 10, playoutMs: 12, remoteFrameMs: 5, remoteCodecDelayMs: 0, remoteInputBufferMs: 65.535 }))
    expect(est.remoteInputSaturated).toBe(true)
    expect(est.approx).toBe(true)
    expect(est.totalMs).toBeCloseTo(5 + 65.535 + 5 + 12)
    expect(earLatencyValueText(est)).toBe('≈ 88 ms')
    expect(earLatencyTitleLines(est).join('\n')).toContain('65.5ms 이상(보고 상한)')
    // f32를 거친 값(65.53500366)도 포화로 본다
    expect(estimateEarLatencyMs(peer({ playoutMs: 12, remoteFrameMs: 5, remoteCodecDelayMs: 0, remoteInputBufferMs: Math.fround(65.535) })).remoteInputSaturated).toBe(true)
    // 바로 아래 값(65534µs)은 정확한 보고
    const below = estimateEarLatencyMs(peer({ playoutMs: 12, remoteFrameMs: 5, remoteCodecDelayMs: 0, remoteInputBufferMs: Math.fround(65.534) }))
    expect(below.remoteInputSaturated).toBe(false)
    expect(below.approx).toBe(false)
    expect(REMOTE_INPUT_SATURATED_MS).toBeGreaterThan(65.534)
    expect(REMOTE_INPUT_SATURATED_MS).toBeLessThan(65.535)
  })

  it('내 에코 측정 중(peerEchoing)이면 받는 프레임은 내 것 — 상대 프레임을 생략하고 ≈', () => {
    const over = { rttMs: 10, playoutMs: 12, remoteFrameMs: 5, remoteInputBufferMs: 2.5, remoteCodecDelayMs: 2.5 }
    const est = estimateEarLatencyMs(peer({ ...over, peerEchoing: true }))
    expect(est.echoMeasuring).toBe(true)
    expect(est.remoteFrameMs).toBeNull()
    // 되돌아온 내 패킷의 코덱 지연도 상대 몫이 아니다
    expect(est.codecDelayMs).toBeNull()
    expect(est.totalMs).toBeCloseTo(19.5)
    expect(est.approx).toBe(true)
    expect(earLatencyTitleLines(est).join('\n')).toContain('에코 측정 중(생략)')
    // 측정이 끝나면(peerEchoing false·없음) 다시 정확한 항으로
    const after = estimateEarLatencyMs(peer({ ...over, peerEchoing: false }))
    expect(after.echoMeasuring).toBe(false)
    expect(after.approx).toBe(false)
    // 내가 상대 소리를 되돌려 주는 중(echoActive)이면 받는 프레임은 여전히 상대 것
    expect(estimateEarLatencyMs(peer({ ...over, echoActive: true })).approx).toBe(false)
  })

  it('≈ 없는 값의 툴팁도 "추정"이라 쓰고 빠진 항을 적는다(정확값으로 읽히지 않게)', () => {
    const est = estimateEarLatencyMs(peer({ rttMs: 10, playoutMs: 12, remoteFrameMs: 5, remoteInputBufferMs: 2.5, remoteCodecDelayMs: 0 }))
    const lines = earLatencyTitleLines(est)
    const note = lines[lines.length - 1]
    expect(note).toContain('추정')
    expect(note).toContain('RTT 비대칭')
  })

  it('잘못된 상대 값(0·NaN·음수)은 무시', () => {
    expect(estimateEarLatencyMs(peer({ playoutMs: 12, remoteFrameMs: 0 })).remoteFrameMs).toBeNull()
    expect(estimateEarLatencyMs(peer({ playoutMs: 12, remoteFrameMs: Number.NaN, remoteInputBufferMs: 2 })).approx).toBe(true)
    expect(estimateEarLatencyMs(peer({ playoutMs: 12, remoteFrameMs: 5, remoteInputBufferMs: -1 })).remoteInputMs).toBeNull()
  })

  it('색 구간은 GOAL 1절 수치(25 / 40ms) 경계 포함', () => {
    expect(EAR_LATENCY_THRESHOLDS).toEqual({ goodMs: 25, fairMs: 40 })
    expect(earLatencyLevel(25)).toBe('good')
    expect(earLatencyLevel(25.1)).toBe('fair')
    expect(earLatencyLevel(40)).toBe('fair')
    expect(earLatencyLevel(40.1)).toBe('poor')
  })
})
