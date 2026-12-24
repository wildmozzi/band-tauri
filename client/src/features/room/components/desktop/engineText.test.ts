import { describe, expect, it } from 'vitest'
import type { PeerStats } from '../../../../native/engineApi'
import { cpuTitle, formatCpu, formatMs, peerCodecLines, peerStatsTitle } from './engineText'
import { cpuStatsFixture, peerStatsFixture } from '../../../../native/testing/engineStats'

const stats = (over: Partial<PeerStats> = {}): PeerStats => peerStatsFixture({ rttMs: 12.4, jitterMs: 1.26, bufferMs: 10, lossPct: 0.5, late: 1, concealed: 2, ...over })

describe('engineText', () => {
  it('formatCpu/cpuTitle: 첫 창 전은 숨기고, 워커·콜백 사용률·p99·기상 지연·마감 근처 기다림을 보인다', () => {
    const cpu = cpuStatsFixture({
      workerPct: 3.14,
      callbackLoadPct: 0.81,
      callbackP50Us: 20.2,
      callbackP99Us: 41.6,
      callbackMaxUs: 120,
      callbackP99PeriodPct: 1.6,
      inputCallbackMaxUs: 9,
      callbacks: 750,
      windowMs: 2000,
    })
    expect(formatCpu(undefined)).toBeNull()
    expect(formatCpu({ ...cpu, windowMs: 0 })).toBeNull()
    expect(formatCpu(cpu)).toBe('CPU 워커 3.1% · 콜백 0.8% (p99 42µs)')
    expect(formatCpu({ ...cpu, workerPct: null, callbacks: 0 })).toBe('CPU 워커 -- · 콜백 0.8%')
    expect(cpuTitle(cpu)).toContain('20/42/120µs')
    expect(cpuTitle({ ...cpu, workerPct: null })).toContain('측정 불가')
    expect(cpuTitle(cpu)).toContain('앱 전체 CPU가 아닙니다')
    // P2-17c: 워커 기상 지연(엔진이 늘 보낸다). 은닉 마감 여유는 0이면 뺀다
    expect(cpuTitle(cpu)).toContain('워커 기상 지연(수면 초과) p50/p99/최대: 0/0/0µs\n')
    expect(cpuTitle({ ...cpu, workerWakeP50Us: 544.2, workerWakeP99Us: 672, workerWakeMaxUs: 1234, deadlineGuardUs: 1500 })).toContain(
      '워커 기상 지연(수면 초과) p50/p99/최대: 544/672/1234µs · 은닉 마감 여유 1.5ms',
    )
    // P2-17g: 마감 근처 기다림 비율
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
    expect(lines).toContain('늦은 패킷: 1 · 은닉: 2')
  })

  it('peerStatsTitle: 상대 수신 손실과 자동 전환 이유(P1-4e)', () => {
    const lines = peerStatsTitle(stats({ remoteLossPct: 2.46, remoteConcealPct: 2.5, txCodec: 'opus', txCodecAuto: true, txCodecReason: 'lossFeedback' })).split('\n')
    expect(lines).toContain('상대 수신 손실: 2.5% · 은닉 2.5%')
    // 전환 이유는 "내 송신" 줄 하나에 합친다(#250 L3 — 줄이 둘이 되지 않는다)
    expect(lines).toContain('내 송신: Opus (자동 전환: 상대 회선 손실 — 끊김 보정)')
    expect(lines.filter((l) => l.startsWith('내 송신:'))).toHaveLength(1)
    expect(peerCodecLines(stats({ txCodec: 'opus', txCodecAuto: true, txCodecReason: 'relayLoad', remoteLossPct: null }))).toEqual([])
    expect(peerCodecLines(stats())).toEqual([])
  })

  it('peerStatsTitle: 내 송신 코덱·프레임(txFrameMs), 아직 안 보냈으면 그렇다고', () => {
    const lines = peerStatsTitle(stats({ txCodec: 'pcm16', txCodecAuto: false }), 2.5).split('\n')
    expect(lines[2]).toBe('내 송신: PCM16 · 2.5ms')
    expect(peerStatsTitle(stats()).split('\n')[2]).toBe('내 송신: 아직 없음')
  })
})
