// tuneOpusSdp는 오디오 구역의 Opus fmtp만 고친다 — 연주자별 레벨 데이터 채널(P2-32)의 m=application 구역은 그대로 둔다(offer·answer 양쪽)
import { describe, expect, it } from 'vitest'
import { tuneOpusSdp } from './webrtcAudio'

const AUDIO = [
  'm=audio 9 UDP/TLS/RTP/SAVPF 111 63',
  'c=IN IP4 0.0.0.0',
  'a=mid:0',
  'a=sendonly',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=1',
  'a=rtpmap:63 red/48000/2',
  'a=fmtp:63 111/111',
]
const DATA = ['m=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', 'a=mid:1', 'a=sctp-port:5000', 'a=max-message-size:262144']
const sdp = (...sections: string[][]) => ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0 1', ...sections.flat(), ''].join('\r\n')
const dataSection = (s: string) => s.slice(s.indexOf('m=application'))

describe('tuneOpusSdp', () => {
  it('offer: 오디오 구역의 Opus fmtp만 고치고 데이터 채널 구역은 한 글자도 바꾸지 않는다', () => {
    const offer = sdp(AUDIO, DATA)
    const tuned = tuneOpusSdp(offer, { stereo: true, maxBitrate: 128000 })
    expect(tuned).toContain('a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=128000')
    expect(tuned).toContain('a=fmtp:63 111/111')
    expect(dataSection(tuned)).toBe(dataSection(offer))
    expect(tuned.split('\r\n')).toHaveLength(offer.split('\r\n').length)
  })

  it('answer: fmtp 줄이 없으면 rtpmap 뒤에 더한다 — 데이터 채널 구역은 그대로', () => {
    const answer = sdp(AUDIO.filter((l) => !l.startsWith('a=fmtp:111')).map((l) => l.replace('sendonly', 'recvonly')), DATA)
    const tuned = tuneOpusSdp(answer, { stereo: true })
    expect(tuned).toContain('a=rtpmap:111 opus/48000/2\r\na=fmtp:111 stereo=1;sprop-stereo=1;useinbandfec=1\r\n')
    expect(dataSection(tuned)).toBe(dataSection(answer))
  })

  it('데이터 채널 구역이 오디오보다 앞에 있어도 오디오만 고친다', () => {
    const offer = sdp(DATA, AUDIO)
    const tuned = tuneOpusSdp(offer, { stereo: true })
    expect(tuned.slice(0, tuned.indexOf('m=audio'))).toBe(offer.slice(0, offer.indexOf('m=audio')))
    expect(tuned).toContain('stereo=1')
  })

  it('Opus가 없으면(데이터 채널뿐) 그대로 돌려준다', () => {
    const only = sdp(DATA)
    expect(tuneOpusSdp(only, { stereo: true })).toBe(only)
  })
})
