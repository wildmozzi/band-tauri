/**
 * 방송 담당 규칙 — 서버와 같은 공용 예시 묶음(`fixtures/broadcaster-rule/cases.json`)으로 본다.
 * 서버(`signaling/paMix.ts` expectedBroadcasterOf)와 답이 다르면 관객 PA(P2-30) 구독이 거부된다(설계 audience-pa-design 2.1절).
 */
import { describe, expect, it } from 'vitest'
import cases from '../../../fixtures/broadcaster-rule/cases.json'
import { selectBroadcaster } from './broadcastLogic'

describe('selectBroadcaster — shared broadcaster-rule fixtures', () => {
  it('has cases to run', () => {
    expect(cases.length).toBeGreaterThanOrEqual(10)
  })

  for (const c of cases) {
    it(c.name, () => {
      expect(selectBroadcaster(c.performers)).toBe(c.expected)
      expect(selectBroadcaster([...c.performers].reverse())).toBe(c.expected)
    })
  }
})
