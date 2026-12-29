/**
 * 멤버별 입→귀 추정 지연 표시(P2-8). 데스크톱 앱을 가짜 Tauri IPC(mocks/tauri.ts)로 흉내 내
 * 연주를 시작하고, mock 엔진 통계의 RTT·playoutMs로 계산한 "≈ NN ms"가 상대 연주자 채널에 보이는지 본다.
 */
import type { EngineStats, PeerStats } from '../src/native/engineApi'
import { BOB, REMOTE_PERFORMER, ROCK_ROOM } from './fixtures'
import type { MockBackend } from './mocks'
import { installFakeTauri, tauriCalls } from './mocks/tauri'
import type { Page } from '@playwright/test'
import { expect, test } from './test'
import { engineStatsFixture, peerStatsFixture } from '../src/native/testing/engineStats'

const remote = { ...REMOTE_PERFORMER, isHost: false }

const peerStats: PeerStats = peerStatsFixture({
  peerId: remote.oderId,
  state: 'connected',
  path: 'lan',
  rttMs: 12,
  jitterMs: 0.4,
  bufferMs: 5,
  targetMs: 5,
  concealPct: 0,
  corrTimePct: 0,
  maxCorrCents: 0,
  lossPct: 0,
  late: 0,
  concealed: 0,
  level: 0,
  // 지터 버퍼 + 장치 출력 버퍼 → 12/2 + 9 = 15ms
  playoutMs: 9,
})

const stats: EngineStats = engineStatsFixture({
  running: true,
  sampleRate: 48000,
  deviceBuffer: 128,
  inputLevel: 0,
  outputLevel: 0,
  xruns: 0,
  estLatencyMs: 8,
  devicePeriodMs: 2.7,
  peers: [peerStats],
})

/** 데스크톱 앱으로 방에 들어가 연주를 시작하고 상대 연주자 채널을 돌려준다 */
async function startPerforming(page: Page, mock: MockBackend, engineStats: EngineStats) {
  await installFakeTauri(page, {
    engine_start: { ssrc: 1234, key: 'e2e-key', candidates: [{ kind: 'lan', addr: '192.168.0.10:50000' }] },
    engine_stats: engineStats,
  })
  mock.signaling.setRoom(ROCK_ROOM.id, { participants: [remote] })
  await mock.loginAs(BOB)
  await page.goto(`/rooms/${ROCK_ROOM.id}`)
  await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()

  // 자유참여 방: 악기 선택 → 바로 엔진 시작
  await page.getByRole('button', { name: /연주 참여하기/ }).click()
  await page.getByRole('dialog', { name: '악기 선택' }).getByRole('button', { name: / 자리$/ }).first().click()
  return page.getByRole('group', { name: `${remote.nickname} 채널` })
}

test('연주 중이면 상대 연주자 채널에 입→귀 추정 지연이 보인다', async ({ page, mock }) => {
  const strip = await startPerforming(page, mock, stats)
  const ear = strip.getByTestId('ear-latency')
  await expect(ear).toHaveText('≈ 15 ms')
  await expect(ear).toHaveAttribute('data-level', 'good')
  // 계산식·RTT는 도움말과 채널 메뉴로
  await expect(strip.locator('[title]', { has: page.getByTestId('ear-latency') })).toHaveAttribute('title', /입→귀 추정: ≈ 15\.0ms[\s\S]*RTT: 12ms/)
  await strip.getByRole('button', { name: `${remote.nickname} 메뉴` }).click()
  await expect(page.getByRole('dialog', { name: `${remote.nickname} 메뉴` })).toContainText('RTT: 12ms')

  expect(await tauriCalls(page)).toContain('engine_stats')
  expect(mock.signaling.messages('start-performing')).toHaveLength(1)
})

test('코덱 지연과 리샘플러 지연이 입→귀에 들어간다 — 예산표(ear_latency_budget_table)와 같은 정의', async ({ page, mock }) => {
  // 균형 프리셋의 상대(Opus 5 ms 프레임, 입력 128)와 44.1 kHz 출력 장치(출력 리샘플러 1.375 ms)
  const opusPeer: PeerStats = { ...peerStats, remoteFrameMs: 5, remoteInputBufferMs: 128 / 48, remoteCodecDelayMs: 2.5 }
  const strip = await startPerforming(page, mock, {
    ...stats,
    resampler: { quality: 'highQuality', inDelayMs: 1.375, outDelayMs: 1.375 },
    peers: [opusPeer],
  })
  // 12/2 + 2.67 + 5 + 2.5(Opus) + 9 + 1.375(출력 리샘플러) = 26.54 → 25 ms를 넘어 "보통"(코덱·리샘플러를 빼면 22.67 = "좋음"으로 보였다)
  const ear = strip.getByTestId('ear-latency')
  await expect(ear).toHaveText('27 ms')
  await expect(ear).toHaveAttribute('data-level', 'fair')
  await expect(strip.locator('[title]', { has: page.getByTestId('ear-latency') })).toHaveAttribute(
    'title',
    /입→귀 추정: 26\.5ms[\s\S]*상대 코덱: 2\.5ms[\s\S]*내 출력 리샘플러: 1\.4ms/,
  )
})
