import { describe, expect, it } from 'vitest'
import type { PeerStats } from '../../../../native/engineApi'
import { cpuTitle, formatCpu, formatMs, peerCodecLines, peerStatsTitle } from './engineText'

const stats = (over: Partial<PeerStats> = {}): PeerStats => ({
  state: 'connected', path: 'direct', rttMs: 12.4, jitterMs: 1.26, bufferMs: 10, lossPct: 0.5, late: 1, concealed: 2,
  ...over,
} as PeerStats)

describe('engineText', () => {
  it('formatCpu/cpuTitle: 첫 창 전·옛 엔진은 숨기고, 워커·콜백 사용률·p99를 보인다', () => {
    const cpu = {
      workerPct: 3.14,
      callbackLoadPct: 0.81,
      callbackP50Us: 20.2,
      callbackP99Us: 41.6,
      callbackMaxUs: 120,
      callbackP99PeriodPct: 1.6,
      inputCallbackMaxUs: 9,
      callbacks: 750,
      windowMs: 2000,
    }
    expect(formatCpu(undefined)).toBeNull()
    expect(formatCpu({ ...cpu, windowMs: 0 })).toBeNull()
    expect(formatCpu(cpu)).toBe('CPU 워커 3.1% · 콜백 0.8% (p99 42µs)')
    expect(formatCpu({ ...cpu, workerPct: null, callbacks: 0 })).toBe('CPU 워커 -- · 콜백 0.8%')
    expect(cpuTitle(cpu)).toContain('20/42/120µs')
    expect(cpuTitle({ ...cpu, workerPct: null })).toContain('측정 불가')
    expect(cpuTitle(cpu)).toContain('앱 전체 CPU가 아닙니다')
    // P2-17c: 워커 기상 지연은 새 엔진만(옛 엔진은 줄 없음)
    expect(cpuTitle(cpu)).not.toContain('워커 기상 지연')
    expect(cpuTitle({ ...cpu, workerWakeP50Us: 544.2, workerWakeP99Us: 672, workerWakeMaxUs: 1234, deadlineGuardUs: 1500 })).toContain(
      '워커 기상 지연(수면 초과) p50/p99/최대: 544/672/1234µs · 은닉 마감 여유 1.5ms',
    )
    // P2-17g: 마감 근처 기다림 비율도 새 엔진만
    expect(cpuTitle(cpu)).not.toContain('마감 근처 기다림')
    expect(cpuTitle({ ...cpu, workerFineNapPct: 2.234, workerSpinPct: 0.5 })).toContain('워커 마감 근처 기다림: 짧은 수면 2.2% · 돌기 0.50%')
  })

  it('formatMs: 유한값만 ms로, 나머지는 --', () => {
    expect(formatMs(12.44)).toBe('12ms')
    expect(formatMs(1.26, 1)).toBe('1.3ms')
    expect(formatMs(null)).toBe('--')
    expect(formatMs(undefined)).toBe('--')
    expect(formatMs(Infinity)).toBe('--')
  })

  it('peerStatsTitle: 상태·경로·지연·손실을 줄마다', () => {
    const lines = peerStatsTitle(stats()).split('\n')
    expect(lines[0]).toBe('상태: 연결됨')
    expect(lines).toContain('RTT: 12ms')
    expect(lines).toContain('손실: 0.5%')
    expect(lines[lines.length - 1]).toBe('늦은 패킷: 1 · 은닉: 2')
  })

  it('peerStatsTitle: 상대 수신 손실과 자동 전환 이유(P1-4e), 옛 엔진이면 줄 없음', () => {
    const lines = peerStatsTitle(stats({ remoteLossPct: 2.46, remoteConcealPct: 2.5, txCodec: 'opus', txCodecAuto: true, txCodecReason: 'lossFeedback' })).split('\n')
    expect(lines).toContain('상대 수신 손실: 2.5% · 은닉 2.5%')
    // 전환 이유는 "내 송신" 줄 하나에 합친다(#250 L3 — 줄이 둘이 되지 않는다)
    expect(lines).toContain('내 송신: Opus (자동 전환: 상대 회선 손실 — 끊김 보정)')
    expect(lines.filter((l) => l.startsWith('내 송신:'))).toHaveLength(1)
    // txCodec이 없는 엔진(전환 이유만 있음)은 따로 한 줄
    expect(peerCodecLines(stats({ txCodecReason: 'relayLoad', remoteLossPct: null }))).toEqual(['내 송신: Opus 자동 전환 (서버 경유 대역 절약)'])
    expect(peerCodecLines(stats({ txCodec: 'opus', txCodecAuto: true, txCodecReason: 'relayLoad', remoteLossPct: null }))).toEqual([])
    expect(peerCodecLines(stats())).toEqual([])
  })

  it('peerStatsTitle: 내 송신 코덱·프레임(txFrameMs), 옛 엔진(txCodec 없음)이면 줄 없음', () => {
    const lines = peerStatsTitle(stats({ txCodec: 'pcm16', txCodecAuto: false }), 2.5).split('\n')
    expect(lines[2]).toBe('내 송신: PCM16 · 2.5ms')
    expect(peerStatsTitle(stats()).split('\n').some((l) => l.startsWith('내 송신: PCM16') || l.startsWith('내 송신: Opus ·'))).toBe(false)
  })
})
