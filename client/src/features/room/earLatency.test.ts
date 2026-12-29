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

  it('예산표(ear_latency_budget_table)와 같은 정의: 균형 프리셋 ASIO 128 / 5ms, RTT 10ms → 표의 "모델 밖 포함" 23.92ms', () => {
    // 표의 행: 상대 입력 2.67 + 프레임 5 + 벽시계 버퍼 6.09 + 출력 2.67 = 앱 표시(코덱 전) 21.42, + Opus 2.5 = 23.92
    const playoutMs = 21.42 - 5 - 128 / 48 - 5
    const est = estimateEarLatencyMs(peer({ rttMs: 10, playoutMs, remoteFrameMs: 5, remoteInputBufferMs: 128 / 48, remoteCodecDelayMs: 2.5 }))
    expect(est.totalMs).toBeCloseTo(23.92, 2)
    expect(earLatencyLevel(est.totalMs)).toBe('good')
  })

  it('내 출력 리샘플러 지연(출력 장치가 48kHz가 아닐 때)을 더한다 — 상대 입력 리샘플러는 상대가 알려 온 입력 값에 들어 있다', () => {
    // 44.1kHz 장치 양쪽(고음질 리샘플러 1.375ms씩): 상대 입력 10 + 1.375, 내 출력 1.375
    const stats = peer({ rttMs: 10, playoutMs: 12, remoteFrameMs: 5, remoteInputBufferMs: 11.375, remoteCodecDelayMs: 2.5 })
    const est = estimateEarLatencyMs(stats, 1.375)
    expect(est.totalMs).toBeCloseTo(5 + 11.375 + 5 + 2.5 + 12 + 1.375)
    expect(est.outResampleMs).toBe(1.375)
    expect(est.approx).toBe(false)
    expect(earLatencyTitleLines(est).join('\n')).toContain('내 출력 리샘플러: 1.4ms')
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
