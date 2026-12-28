/**
 * 연주자별 레벨 막대(P2-32 C2, performer-display-design 2절).
 * - 관람(웹): 연주자 흉내 PC(mocks/viewerRtc)가 방송 소리와 같은 연결의 데이터 채널 `levels`로 틀을 보내면, 연주자 카드에 막대가 생겨
 *   움직인다. 틀이 500 ms 넘게 끊기면 막대 자리가 사라진다(옛 방송 담당 앱과 같은 모습). 틀에 실린 모르는 사람은 아무것도 만들지 못한다.
 * - 방송 담당(데스크톱 앱, 가짜 Tauri): 실제 MixBroadcaster가 offer 전에 채널을 만들고, 엔진의 레벨 묶음(`engine_subscribe_mix`의 onLevels)을
 *   틀로 바꿔 관람자마다 보낸다. 관람자는 같은 페이지의 보조 RTCPeerConnection이다. 받은 틀의 내용과, `getStats`로 잰 전송량(설계 2.3절 표 —
 *   숫자는 annotation `levels-bitrate`에 남긴다)을 본다.
 * 실제 엔진·실제 회선은 돌지 않는다 — 막대가 소리와 맞는지는 [사람] 확인(docs/HUMAN-CHECKS.md).
 */
import type { Page } from '@playwright/test'
import type { EngineStats, MixLevels } from '../src/native/engineApi'
import { parseLevelFrame, peerTag } from '../src/native/levelFrame'
import { engineStatsFixture } from '../src/native/testing/engineStats'
import { BOB, REMOTE_PERFORMER, ROCK_ROOM } from './fixtures'
import type { MockBackend } from './mocks'
import { emitTauriChannel, installFakeTauri } from './mocks/tauri'
import { levelFrame, negotiate, startLevels, stopLevels } from './mocks/viewerRtc'
import { expect, test } from './test'

const BASSIST = { oderId: 'peer-remote-bass', nickname: '원격베이시스트', instrument: 'bass', isPerforming: true, isHost: false }
const GUITAR = REMOTE_PERFORMER.oderId
const BASS = BASSIST.oderId

const cards = (page: Page) => page.getByRole('region', { name: '연주자' }).getByRole('listitem')
const bar = (page: Page, name: string) => cards(page).filter({ hasText: name }).locator('[data-orientation="horizontal"]')
/** 막대 길이(0~100): 켜진 칸을 가리는 창의 translateX(-N%)에서 — 막대가 가는 값이다(내려갈 때 화면은 그 값까지 천천히 내려온다) */
const barLength = (page: Page, name: string) =>
  bar(page, name).locator('[data-part="window"]').evaluate((el) => Math.max(0, 100 - Math.abs(Number(/translateX\((-?[\d.]+)%\)/.exec((el as HTMLElement).style.transform)?.[1] ?? 100))))

test.describe('웹 관람: 연주자별 레벨 막대', () => {
  test('레벨 틀이 오면 연주자 카드에 막대가 생겨 움직이고, 끊기면 막대 자리가 사라진다', async ({ page, mock }) => {
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER, BASSIST] })
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(cards(page)).toHaveCount(2)
    await negotiate(page, mock)
    await expect(page.getByTestId('broadcast-status')).toHaveAttribute('data-status', 'live')
    // 레벨이 아직 오지 않았다(옛 방송 담당 앱과 같은 모습): 막대 자리가 없다
    await expect(bar(page, REMOTE_PERFORMER.nickname)).toHaveCount(0)

    // 기타는 크게·작게 번갈아, 베이스는 관객 PA에서 음소거(0). 틀에 실린 모르는 사람은 버려진다
    await startLevels(page, [
      levelFrame(0, { [GUITAR]: 0.5, [BASS]: 0, 'peer-not-in-room': 1 }),
      levelFrame(0, { [GUITAR]: 0.02, [BASS]: 0, 'peer-not-in-room': 1 }),
      levelFrame(0, { [GUITAR]: 0.02, [BASS]: 0, 'peer-not-in-room': 1 }),
      levelFrame(0, { [GUITAR]: 0.02, [BASS]: 0, 'peer-not-in-room': 1 }),
    ])
    await expect(bar(page, REMOTE_PERFORMER.nickname)).toBeVisible()
    await expect(bar(page, BASSIST.nickname)).toBeVisible()
    await expect(cards(page)).toHaveCount(2)
    // 장식이다 — 읽어 주지 않는다
    await expect(bar(page, REMOTE_PERFORMER.nickname)).toHaveAttribute('aria-hidden', 'true')
    // 움직인다: 큰 값(−6 dB ≈ 90%)과 작은 값(−34 dB ≈ 43%) 사이를 오간다
    const seen = new Set<number>()
    await expect
      .poll(async () => {
        seen.add(Math.round(await barLength(page, REMOTE_PERFORMER.nickname)))
        return [Math.max(...seen) > 80, Math.min(...seen) < 60]
      }, { intervals: [30], timeout: 10_000 })
      .toEqual([true, true])
    // 음소거된 연주자의 막대는 멈춰 있다(따로 표시 없음)
    expect(await barLength(page, BASSIST.nickname)).toBe(0)

    // 끊김(500 ms 넘게 틀 없음): 막대 자리를 그리지 않는다 — 소리 수신은 그대로
    await stopLevels(page)
    await expect(bar(page, REMOTE_PERFORMER.nickname)).toHaveCount(0)
    await expect(bar(page, BASSIST.nickname)).toHaveCount(0)
    await expect(page.getByTestId('broadcast-status')).toHaveAttribute('data-status', 'live')

    // 다시 오면(방송 담당 엔진이 다시 열려 seq가 0부터) 다시 그린다
    await startLevels(page, [levelFrame(0, { [GUITAR]: 0.5, [BASS]: 0.5 })], 0)
    await expect(bar(page, BASSIST.nickname)).toBeVisible()
    await expect.poll(() => barLength(page, BASSIST.nickname)).toBeGreaterThan(80)
  })

  test('연주자가 내려가 방송 연결이 닫히면 막대도 사라진다', async ({ page, mock }) => {
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER, BASSIST] })
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await negotiate(page, mock)
    await startLevels(page, [levelFrame(0, { [GUITAR]: 0.5, [BASS]: 0.5 })])
    await expect(bar(page, BASSIST.nickname)).toBeVisible()
    // 방송 담당(기타)이 내려갔다 — 베이스 카드는 남고, 새 방송 연결이 오기 전까지 막대는 0으로 내려갔다가 사라진다
    mock.signaling.pushToRoom(ROCK_ROOM.id, {
      type: 'performer-updated', oderId: GUITAR, from: GUITAR, nickname: REMOTE_PERFORMER.nickname, instrument: undefined, isPerforming: false,
    })
    await expect(cards(page)).toHaveCount(1)
    await expect(bar(page, BASSIST.nickname)).toHaveCount(0, { timeout: 5_000 })
  })
})

// ── 방송 담당(데스크톱 앱) ──

const stats: EngineStats = engineStatsFixture({
  running: true, sampleRate: 48000, deviceBuffer: 128, inputLevel: 0, outputLevel: 0, xruns: 0, estLatencyMs: 8, devicePeriodMs: 2.7, peers: [],
})

type ViewerWindow = {
  __e2eViewers: Record<string, { pc: RTCPeerConnection; cands: RTCIceCandidateInit[]; frames: number[][]; label: string | null; init: { ordered: boolean; maxRetransmits: number | null } | null }>
  __e2eLevelsTimer?: ReturnType<typeof setInterval>
  __e2eTauriEmit: (cmd: string, arg: string, message: unknown) => boolean
}

/** 앱이 보낸 offer마다 관람자 흉내 PC로 답하고 모두 연결될 때까지 후보를 옮긴다. 관람자 PC는 받은 데이터 채널과 틀을 적어 둔다 */
async function connectViewers(page: Page, mock: MockBackend, viewerIds: string[]) {
  await expect.poll(() => mock.signaling.messages('offer').length, { timeout: 15_000 }).toBe(viewerIds.length)
  const [perfId] = mock.signaling.clientIdsIn(ROCK_ROOM.id)
  const candsBefore = mock.signaling.messages('ice-candidate').length
  for (const offerMsg of mock.signaling.messages('offer')) {
    const viewerId = String(offerMsg.to)
    const answer = await page.evaluate(async ([id, offer]) => {
      const w = window as unknown as ViewerWindow
      w.__e2eViewers ??= {}
      const pc = new RTCPeerConnection()
      const viewer: ViewerWindow['__e2eViewers'][string] = { pc, cands: [], frames: [], label: null, init: null }
      w.__e2eViewers[id as string] = viewer
      pc.onicecandidate = (e) => { if (e.candidate) viewer.cands.push(e.candidate.toJSON()) }
      pc.ondatachannel = (e) => {
        viewer.label = e.channel.label
        viewer.init = { ordered: e.channel.ordered, maxRetransmits: e.channel.maxRetransmits }
        e.channel.binaryType = 'arraybuffer'
        e.channel.onmessage = (m) => viewer.frames.push([...new Uint8Array(m.data as ArrayBuffer)])
      }
      await pc.setRemoteDescription(offer as RTCSessionDescriptionInit)
      const a = await pc.createAnswer()
      await pc.setLocalDescription(a)
      return { type: 'answer' as const, sdp: a.sdp ?? '' }
    }, [viewerId, offerMsg.offer] as const)
    mock.signaling.pushToRoom(ROCK_ROOM.id, { type: 'answer', from: viewerId, to: perfId, answer })
  }
  const sentViewer: Record<string, number> = {}
  let sentApp = candsBefore
  await expect.poll(async () => {
    const state = await page.evaluate(() => Object.fromEntries(Object.entries((window as unknown as ViewerWindow).__e2eViewers).map(([id, v]) => [id, { cands: v.cands, state: v.pc.connectionState }])))
    for (const [id, v] of Object.entries(state)) {
      for (sentViewer[id] ??= 0; sentViewer[id] < v.cands.length; sentViewer[id]++) {
        mock.signaling.pushToRoom(ROCK_ROOM.id, { type: 'ice-candidate', from: id, to: perfId, candidate: v.cands[sentViewer[id]] as never })
      }
    }
    const appCands = mock.signaling.messages('ice-candidate')
    for (; sentApp < appCands.length; sentApp++) {
      const { to, candidate } = appCands[sentApp]
      await page.evaluate(([id, c]) => (window as unknown as ViewerWindow).__e2eViewers[id as string]?.pc.addIceCandidate(c as RTCIceCandidateInit).catch(() => {}), [String(to), candidate] as const)
    }
    return Object.values(state).every((v) => v.state === 'connected')
  }, { timeout: 20_000 }).toBe(true)
  return perfId
}

/** 가짜 Tauri로 연주를 시작해 방송 담당이 되고, 관람자 n명과 연결한다 */
async function broadcastTo(page: Page, mock: MockBackend, viewerCount: number) {
  const viewers = Array.from({ length: viewerCount }, (_, i) => ({ oderId: `peer-viewer-${i + 1}`, nickname: `관람자${i + 1}` }))
  await installFakeTauri(page, {
    engine_start: { ssrc: 1234, key: 'e2e-key', candidates: [{ kind: 'lan', addr: '192.168.0.10:50000' }] },
    engine_stats: stats,
  })
  mock.signaling.setRoom(ROCK_ROOM.id, { participants: viewers })
  await mock.loginAs(BOB)
  await page.goto(`/rooms/${ROCK_ROOM.id}`)
  await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()
  await page.getByRole('button', { name: /연주 참여하기/ }).click()
  await page.getByRole('dialog', { name: '악기 선택' }).getByRole('button', { name: / 자리$/ }).first().click()
  await expect.poll(() => mock.signaling.messages('start-performing').length).toBe(1)
  const perfId = await connectViewers(page, mock, viewers.map((v) => v.oderId))
  return { perfId, viewerIds: viewers.map((v) => v.oderId) }
}

/** 엔진이 100 ms마다 레벨 묶음을 내는 것처럼: 내 입력(null) + 피어 다섯 = 연주자 6명 */
const PEERS = ['3f2a9c10-aaaa-4bbb-8ccc-000000000001', '7b1d44e2-aaaa-4bbb-8ccc-000000000002', 'c0ffee00-aaaa-4bbb-8ccc-000000000003', '0badf00d-aaaa-4bbb-8ccc-000000000004', '9e8d7c6b-aaaa-4bbb-8ccc-000000000005']
function startEngineLevels(page: Page) {
  return page.evaluate((peers) => {
    const w = window as unknown as ViewerWindow
    let seq = 0
    w.__e2eLevelsTimer = setInterval(() => {
      const levels = [{ peerId: null as string | null, level: 0.5 }, ...peers.map((peerId, i) => ({ peerId, level: 0.05 * (1 + ((seq + i) % 7)) }))]
      w.__e2eTauriEmit('engine_subscribe_mix', 'onLevels', { seq: seq++, levels })
    }, 100)
  }, PEERS)
}
const stopEngineLevels = (page: Page) => page.evaluate(() => clearInterval((window as unknown as ViewerWindow).__e2eLevelsTimer))

/** 관람자 PC들의 수신 통계 합: 데이터 채널(내용 바이트·메시지 수)과 전송 계층(UDP 내용 바이트·패킷 수 — 소리 RTP + 레벨 SCTP/DTLS + STUN) */
function viewerTotals(page: Page) {
  return page.evaluate(async () => {
    const total = { dataBytes: 0, messages: 0, transportBytes: 0, transportPackets: 0, at: performance.now() }
    for (const { pc } of Object.values((window as unknown as ViewerWindow).__e2eViewers)) {
      const report = await pc.getStats()
      report.forEach((r) => {
        if (r.type === 'data-channel') {
          total.dataBytes += r.bytesReceived ?? 0
          total.messages += r.messagesReceived ?? 0
        }
        if (r.type === 'transport') {
          total.transportBytes += r.bytesReceived ?? 0
          total.transportPackets += r.packetsReceived ?? 0
        }
      })
    }
    return total
  })
}

test.describe('방송 담당 앱: 연주자별 레벨 보내기', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', '데스크톱 앱(WebView2) 경로 — chromium만')

  test('offer 전에 levels 채널을 만들고, 엔진 레벨 묶음을 틀로 바꿔 관람자에게 보낸다 — 방송을 멈추면 끝난다', async ({ page, mock }) => {
    const { perfId, viewerIds } = await broadcastTo(page, mock, 1)
    // 믹스 구독에 레벨 채널이 실렸다(엔진은 이 인자가 있을 때만 레벨을 계산한다)
    expect(await emitTauriChannel(page, 'engine_subscribe_mix', 'onLevels', { seq: 0, levels: [] } satisfies MixLevels)).toBe(true)
    // SDP에 데이터 채널 구역이 실렸고 서버 상한(16 kB) 안이다
    const offerSdp = String((mock.signaling.messages('offer')[0].offer as { sdp: string }).sdp)
    expect(offerSdp).toContain('m=application')
    expect(Buffer.byteLength(offerSdp)).toBeLessThan(16 * 1024)

    const viewer = () => page.evaluate((id) => {
      const v = (window as unknown as ViewerWindow).__e2eViewers[id]
      return { label: v.label, init: v.init, frames: v.frames }
    }, viewerIds[0])
    await expect.poll(async () => (await viewer()).label).toBe('levels')
    expect((await viewer()).init).toEqual({ ordered: false, maxRetransmits: 0 })
    await expect.poll(async () => (await viewer()).frames.length).toBeGreaterThanOrEqual(1) // 위의 빈 묶음(seq 0)

    await emitTauriChannel(page, 'engine_subscribe_mix', 'onLevels', { seq: 65536 + 9, levels: [{ peerId: null, level: 1 }, { peerId: PEERS[0], level: 0.5 }] } satisfies MixLevels)
    await expect.poll(async () => (await viewer()).frames.length).toBeGreaterThanOrEqual(2)
    const frame = parseLevelFrame(new Uint8Array((await viewer()).frames.at(-1)!))!
    expect(frame.seq).toBe(9) // 엔진 seq(u32)의 아래 16비트
    expect(frame.hintMs).toBe(44) // 45 ms를 4 ms 단위로
    // 내 입력에는 내 clientId의 표식 — 관람자는 서버 명단에서 이 앞자리로 사람을 찾는다
    expect(frame.entries.map((e) => e.tag)).toEqual([peerTag(perfId), peerTag(PEERS[0])])
    expect(frame.entries[0].level).toBe(1)

    // 연주를 멈추면 방송도 끝난다: 믹스 구독을 풀고 관람자 연결을 닫는다
    await page.getByRole('button', { name: '관람자로 전환' }).click()
    await expect.poll(() => page.evaluate((id) => (window as unknown as ViewerWindow).__e2eViewers[id].pc.connectionState, viewerIds[0]), { timeout: 15_000 }).not.toBe('connected')
  })

  for (const viewerCount of [1, 5]) {
    test(`전송량 실측: 관람자 ${viewerCount}명, 연주자 6명, 초당 10번`, async ({ page, mock }) => {
      test.setTimeout(90_000)
      await broadcastTo(page, mock, viewerCount)
      const WINDOW_MS = 8_000
      // 레벨 없이(소리만) 한 구간
      const a0 = await viewerTotals(page)
      await page.waitForTimeout(WINDOW_MS)
      const a1 = await viewerTotals(page)
      // 레벨을 보내며 한 구간
      await startEngineLevels(page)
      await page.waitForTimeout(500)
      const b0 = await viewerTotals(page)
      await page.waitForTimeout(WINDOW_MS)
      const b1 = await viewerTotals(page)
      await stopEngineLevels(page)

      const per = (from: typeof a0, to: typeof a0, key: 'dataBytes' | 'messages' | 'transportBytes' | 'transportPackets') => ((to[key] - from[key]) / ((to.at - from.at) / 1000)) / viewerCount
      const messagesPerSec = per(b0, b1, 'messages')
      const payloadBytesPerSec = per(b0, b1, 'dataBytes')
      const addedBytesPerSec = per(b0, b1, 'transportBytes') - per(a0, a1, 'transportBytes')
      const addedPacketsPerSec = per(b0, b1, 'transportPackets') - per(a0, a1, 'transportPackets')
      // 전송 계층 통계는 UDP 내용 바이트다 — 회선 위 크기는 패킷마다 IP·UDP 머리 28바이트를 더한다
      const wireBytesPerSec = addedBytesPerSec + addedPacketsPerSec * 28
      const audioBytesPerSec = per(a0, a1, 'transportBytes') + per(a0, a1, 'transportPackets') * 28
      test.info().annotations.push({
        type: 'levels-bitrate',
        description: `viewers=${viewerCount} msgs/s=${messagesPerSec.toFixed(2)} payload=${payloadBytesPerSec.toFixed(0)} B/s (${(payloadBytesPerSec / messagesPerSec).toFixed(1)} B/frame) ` +
          `added-udp-payload=${addedBytesPerSec.toFixed(0)} B/s added-packets=${addedPacketsPerSec.toFixed(1)}/s wire=${wireBytesPerSec.toFixed(0)} B/s = ${((wireBytesPerSec * 8) / 1000).toFixed(1)} kbps per viewer ` +
          `(broadcaster uplink total ${(((wireBytesPerSec * 8) / 1000) * viewerCount).toFixed(1)} kbps); audio-only(silence)=${((audioBytesPerSec * 8) / 1000).toFixed(1)} kbps per viewer`,
      })
      // 초당 10번, 틀 하나 36바이트(연주자 6명)
      expect(messagesPerSec).toBeGreaterThan(8.5)
      expect(messagesPerSec).toBeLessThan(11.5)
      expect(payloadBytesPerSec / messagesPerSec).toBeCloseTo(36, 0)
      // 회선 위 추가분은 관람자 한 명에 20 kbps 아래(설계 어림 약 10 kbps)
      expect((wireBytesPerSec * 8) / 1000).toBeLessThan(20)
    })
  }
})
