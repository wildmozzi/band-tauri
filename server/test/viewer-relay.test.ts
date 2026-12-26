/**
 * 관람 WebRTC 중계와 데이터채널 구역 (P2-32 연주자별 레벨, 설계 docs/overhaul/performer-display-design.md 2.1절).
 * 레벨은 방송 담당 → 관람자의 기존 WebRTC 연결에 데이터 채널로 실려 서버를 거치지 않는다. 서버가 할 일은 `m=application` 구역이
 * 든 offer·answer를 지금처럼 그대로 넘기는 것뿐이다 — 서버는 SDP 내용을 보지 않고 크기만 본다. 동작은 바뀌지 않았다(이 시험은 고정용).
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_SDP_LENGTH } from '../src/signaling/protocol'
import { buildViewerSignal } from '../src/signaling/viewerRelay'
import { authJoin } from './helpers'
import { PROBE_ROOM, settle } from './wsSettle'
import { wsHarness } from './wsHarness'

const h = wsHarness()

/** 브라우저가 만드는 것과 같은 꼴: 오디오 구역 + 데이터채널 구역(BUNDLE) */
const AUDIO = [
  'v=0', 'o=- 4611731400430051336 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0 1', 'a=msid-semantic: WMS',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'c=IN IP4 0.0.0.0', 'a=rtcp:9 IN IP4 0.0.0.0', 'a=ice-ufrag:abcd', 'a=ice-pwd:0123456789abcdef01234567',
  'a=fingerprint:sha-256 ' + Array(32).fill('AB').join(':'), 'a=setup:actpass', 'a=mid:0', 'a=sendonly', 'a=rtcp-mux',
  'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;maxaveragebitrate=128000',
]
const DATA = [
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', 'a=ice-ufrag:abcd', 'a=ice-pwd:0123456789abcdef01234567',
  'a=fingerprint:sha-256 ' + Array(32).fill('AB').join(':'), 'a=setup:actpass', 'a=mid:1', 'a=sctp-port:5000', 'a=max-message-size:262144',
]
const sdp = (lines: string[]) => lines.join('\r\n') + '\r\n'

describe('관람 중계: 데이터채널 구역이 든 offer·answer (P2-32)', () => {
  it('m=application 구역이 든 offer·answer를 한 글자도 바꾸지 않고 넘긴다', async () => {
    const url = await h.startWs({
      limits: { joinBurst: 100, joinPerSec: 100 },
      deps: { fetchRoomMeta: async (roomId) => (roomId === PROBE_ROOM ? null : { hostId: 'host', freeJoin: true }) },
    })
    const performer = await h.client(url)
    const viewer = await h.client(url)
    await authJoin(performer, 'tok:host', 'r')
    await authJoin(viewer, null, 'r')

    const offer = sdp([...AUDIO, ...DATA])
    assert.ok(offer.includes('m=application') && Buffer.byteLength(offer) < MAX_SDP_LENGTH / 4, `offer ${Buffer.byteLength(offer)} B`)
    performer.send({ type: 'offer', to: viewer.id, offer: { type: 'offer', sdp: offer } })
    assert.ok(await viewer.waitFor(m => m.type === 'offer'))
    assert.deepEqual(viewer.inbox.find(m => m.type === 'offer'), { type: 'offer', to: viewer.id, from: performer.id, offer: { type: 'offer', sdp: offer } })

    const answer = offer.replace(/a=setup:actpass/g, 'a=setup:active').replace('a=sendonly', 'a=recvonly')
    viewer.send({ type: 'answer', to: performer.id, answer: { type: 'answer', sdp: answer } })
    assert.ok(await performer.waitFor(m => m.type === 'answer'))
    assert.deepEqual(performer.inbox.find(m => m.type === 'answer'), { type: 'answer', to: performer.id, from: viewer.id, answer: { type: 'answer', sdp: answer } })

    // 크기 한도는 그대로다: 16 kB까지는 넘기고, 넘으면 버린다(데이터채널 구역이 있어도 같다)
    const pad = (bytes: number) => sdp([...AUDIO, ...DATA]) + 'a=x:' + 'p'.repeat(bytes - Buffer.byteLength(offer) - 6) + '\r\n'
    assert.equal(Buffer.byteLength(pad(MAX_SDP_LENGTH)), MAX_SDP_LENGTH)
    const before = viewer.inbox.filter(m => m.type === 'offer').length
    performer.send({ type: 'offer', to: viewer.id, offer: { type: 'offer', sdp: pad(MAX_SDP_LENGTH + 1) } })
    performer.send({ type: 'offer', to: viewer.id, offer: { type: 'offer', sdp: pad(MAX_SDP_LENGTH) } })
    await settle(performer)
    assert.ok(await viewer.waitFor(m => m.type === 'offer' && Buffer.byteLength(m.offer.sdp) === MAX_SDP_LENGTH))
    assert.equal(viewer.inbox.filter(m => m.type === 'offer').length, before + 1, '16 kB를 넘는 offer는 버려진다')
  })

  it('buildViewerSignal은 SDP 내용을 보지 않는다(구역 종류와 무관, 크기만)', () => {
    const body = sdp([...AUDIO, ...DATA])
    assert.deepEqual(buildViewerSignal({ type: 'offer', offer: { type: 'offer', sdp: body } }, 'a', 'b'), { type: 'offer', to: 'b', from: 'a', offer: { type: 'offer', sdp: body } })
    assert.deepEqual(buildViewerSignal({ type: 'answer', answer: { type: 'answer', sdp: body } }, 'b', 'a'), { type: 'answer', to: 'a', from: 'b', answer: { type: 'answer', sdp: body } })
    assert.equal(buildViewerSignal({ type: 'offer', offer: { type: 'offer', sdp: body + 'x'.repeat(MAX_SDP_LENGTH) } }, 'a', 'b'), null)
  })
})
