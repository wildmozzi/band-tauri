/**
 * 관람 WebRTC 흉내: 연주자 쪽은 같은 페이지 안의 보조 RTCPeerConnection(window.__e2ePerf)이고, mock 시그널링이 둘 사이 메시지를 옮긴다.
 * web-viewer(관람 화면)와 mini-player(화면 이동 중 수신 유지)가 함께 쓴다.
 */
import { expect, test, type Page } from '@playwright/test'
import { REMOTE_PERFORMER, ROCK_ROOM } from '../fixtures'
import type { MockBackend } from '.'

declare global {
  interface Window {
    __e2ePerf?: RTCPeerConnection
    __e2ePerfCands?: RTCIceCandidateInit[]
  }
}

/** 페이지 안에 연주자 흉내 PC를 만들고 오디오 트랙 하나짜리 offer를 돌려준다 */
export async function performerOffer(page: Page): Promise<{ type: 'offer'; sdp: string }> {
  // Playwright의 Windows용 WebKit 빌드에는 WebRTC가 없다(RTCPeerConnection 미정의). 브라우저 호환 문제가 아니라 테스트 환경 한계라
  // 협상이 필요한 테스트만 건너뛴다 — Linux(CI)의 WebKit·실제 Safari에는 있다 (P3-24)
  // 건너뛰기는 Windows에서만 — CI(Linux)에서 WebRTC가 없어지면(Playwright 업데이트 등) 조용히 건너뛰지 않고 실패한다 (#244 리뷰 L-1)
  const hasWebRtc = await page.evaluate(() => typeof RTCPeerConnection !== 'undefined')
  if (!hasWebRtc) {
    test.skip(process.platform === 'win32', '이 WebKit 빌드(Windows)에는 WebRTC가 없음 — CI(Linux) WebKit에서 검사')
    throw new Error('이 브라우저에 RTCPeerConnection이 없다 — 관람 협상 e2e를 돌릴 수 없음(Windows 밖에서는 건너뛰지 않는다)')
  }
  return page.evaluate(async () => {
    window.__e2ePerf?.close()
    const pc = new RTCPeerConnection()
    const ctx = new AudioContext()
    const osc = ctx.createOscillator()
    const dst = ctx.createMediaStreamDestination()
    osc.connect(dst)
    osc.start()
    for (const t of dst.stream.getAudioTracks()) pc.addTrack(t, dst.stream)
    window.__e2ePerfCands = []
    pc.onicecandidate = (e) => { if (e.candidate) window.__e2ePerfCands!.push(e.candidate.toJSON()) }
    window.__e2ePerf = pc
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    return { type: 'offer' as const, sdp: offer.sdp ?? '' }
  })
}

/**
 * 원격 연주자 → 관람자 협상을 끝까지 옮긴다: offer → (관람자) answer → 양쪽 ICE 후보.
 * 받은 answer·후보는 mock이 서버 중계 규칙으로 이미 검사했다(위반이면 테스트 끝에서 실패).
 */
export async function negotiate(page: Page, mock: MockBackend) {
  // 관람자가 방에 들어온(room-state를 받은) 뒤에 연주자 앱이 offer한다
  await expect.poll(() => mock.signaling.clientIdsIn(ROCK_ROOM.id).length).toBe(1)
  await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()
  const [viewerId] = mock.signaling.clientIdsIn(ROCK_ROOM.id)
  const answersBefore = mock.signaling.messages('answer').length
  const offer = await performerOffer(page)
  mock.signaling.pushToRoom(ROCK_ROOM.id, { type: 'offer', from: REMOTE_PERFORMER.oderId, to: viewerId, offer })
  await expect.poll(() => mock.signaling.messages('answer').length).toBe(answersBefore + 1)
  const answer = mock.signaling.messages('answer').at(-1)!
  expect(answer).toMatchObject({ to: REMOTE_PERFORMER.oderId, answer: { type: 'answer' } })
  // 서버 상한(16KB) 안의 오디오 전용 SDP
  expect(Buffer.byteLength(String((answer.answer as { sdp: string }).sdp))).toBeLessThan(16 * 1024)
  await page.evaluate(a => window.__e2ePerf!.setRemoteDescription(a as RTCSessionDescriptionInit), answer.answer)

  // 후보 교환: 연결될 때까지 양쪽으로 옮긴다
  let sentPerf = 0
  const candsBefore = mock.signaling.messages('ice-candidate').length
  let sentViewer = candsBefore
  await expect.poll(async () => {
    const perfCands = await page.evaluate(() => window.__e2ePerfCands ?? [])
    for (; sentPerf < perfCands.length; sentPerf++) {
      mock.signaling.pushToRoom(ROCK_ROOM.id, { type: 'ice-candidate', from: REMOTE_PERFORMER.oderId, to: viewerId, candidate: perfCands[sentPerf] as never })
    }
    const viewerCands = mock.signaling.messages('ice-candidate')
    for (; sentViewer < viewerCands.length; sentViewer++) {
      await page.evaluate(c => window.__e2ePerf!.addIceCandidate(c as RTCIceCandidateInit).catch(() => {}), viewerCands[sentViewer].candidate)
    }
    return page.evaluate(() => window.__e2ePerf!.connectionState)
  }, { timeout: 15_000 }).toBe('connected')
  // 이번 협상에서 관람자가 보낸 후보 수는 서버의 보낸 사람→대상 버스트(40) 안
  expect(mock.signaling.messages('ice-candidate').length - candsBefore).toBeLessThanOrEqual(40)
}

/**
 * 앱(관람자)이 닫은 RTCPeerConnection 수를 센다(연주자 흉내 PC는 빼고). ICE consent 만료(수 초~)를 기다리지 않고
 * 관람자가 수신 연결을 닫았는지 바로 본다 (#189 리뷰 L-1). goto 전에 부른다
 */
export async function trackViewerCloses(page: Page) {
  await page.addInitScript(() => {
    if (typeof RTCPeerConnection === 'undefined') return // WebRTC 없는 WebKit 빌드 — 협상 단계에서 건너뛴다
    const w = window as unknown as { __e2eViewerCloses: number; __e2ePerf?: RTCPeerConnection }
    w.__e2eViewerCloses = 0
    const close = RTCPeerConnection.prototype.close
    RTCPeerConnection.prototype.close = function (this: RTCPeerConnection) {
      if (this !== w.__e2ePerf && this.connectionState !== 'closed') w.__e2eViewerCloses++
      return close.call(this)
    }
  })
}
export const viewerCloses = (page: Page) => page.evaluate(() => (window as unknown as { __e2eViewerCloses: number }).__e2eViewerCloses)
