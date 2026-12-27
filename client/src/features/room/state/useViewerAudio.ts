/**
 * 관람자 수신 WebRTC (설계 6절).
 *
 * - 관람자는 offer를 보내지 않는다. 방송 담당 연주자 앱이 보낸 offer에 answer만 한다(Glare 없음).
 * - offer는 서버가 붙인 `from`이 현재 연주자일 때만 받는다(아무나 관람자에게 소리를 밀어 넣지 못하게).
 * - 방송 담당은 한 명이므로 다른 연주자의 offer가 오면(인계) 이전 연결을 닫는다.
 * - 수신 스트림·상태·회선 통계는 스토어의 viewer 슬라이스에 쓴다(화면은 선택자로 읽는다).
 * - 연주자별 레벨(P2-32): 방송 담당이 같은 연결에 단 데이터 채널 `levels`를 받아 지연 묶음(viewerLevels)에 넘긴다 — 이 파일에는 넘기는 자리만 있다.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { ICE_SERVERS, tuneOpusSdp } from '../../../shared/lib/webrtcAudio'
import type { RoomSessionStore } from './roomSessionStore'
import type { SignalPayload } from './useSignaling'
import type { ViewerLevels } from './viewerLevels'

export type RtcStatus = 'idle' | 'connecting' | 'live' | 'error'

export interface PeerNetworkStats {
  audioLatency: number | null
  jitter: number | null
  packetsLost: number
  packetLossRate: number
  quality: 'excellent' | 'good' | 'fair' | 'poor' | 'unknown'
}

export function getNetworkQuality(audioLatency: number | null, packetLossRate: number): PeerNetworkStats['quality'] {
  if (audioLatency === null) return 'unknown'
  if (audioLatency < 30 && packetLossRate < 1) return 'excellent'
  if (audioLatency < 50 && packetLossRate < 3) return 'good'
  if (audioLatency < 100 && packetLossRate < 5) return 'fair'
  return 'poor'
}

interface Incoming {
  pc: RTCPeerConnection
  pending: RTCIceCandidateInit[]
}

const UNKNOWN_STATS: PeerNetworkStats = { audioLatency: null, jitter: null, packetsLost: 0, packetLossRate: 0, quality: 'unknown' }

export function useViewerAudio(opts: {
  send: (p: SignalPayload) => void
  /** offer를 받아도 되는 발신자인지 (현재 연주자) */
  isAllowedSender: (peerId: string) => boolean
  store: RoomSessionStore
  /** 재생에 쓰는 AudioContext의 출력 지연(초) — 연주자별 레벨을 그만큼 늦춰 그린다 */
  outputLatency?: () => number | undefined
}) {
  const optsRef = useRef(opts)
  optsRef.current = opts
  const pcsRef = useRef<Map<string, Incoming>>(new Map())

  const { store } = opts
  // 연주자별 레벨 수신(P2-32)은 지연 묶음에 있다. 한 번 받아 만든 뒤 일을 차례대로 넘긴다. 묶음을 받지 못했으면(회선이 잠깐 끊김)
  // 3초 뒤 한 번 더 받아 그 일을 다시 한다 — 같은 연결에서는 채널이 다시 오지 않으므로. 그래도 못 받으면 막대 없이 본다(다음 offer에서 다시)
  const levelsRef = useRef<Promise<ViewerLevels | null> | null>(null)
  const withLevels = useCallback((run: (levels: ViewerLevels) => void) => {
    const attempt = (retry: boolean) => {
      levelsRef.current ??= import('./viewerLevels').then(
        (m) => new m.ViewerLevels(store, () => optsRef.current.outputLatency?.()),
        () => (levelsRef.current = null),
      )
      void levelsRef.current.then((levels) => (levels ? run(levels) : retry && setTimeout(attempt, 3000, false)))
    }
    attempt(true)
  }, [store])
  const { setRemoteAudioMap, setStatus, setError, setNetworkStats } = useMemo(() => ({
    setRemoteAudioMap: store.fieldSetter('viewer', 'remoteAudioMap'),
    setStatus: store.fieldSetter('viewer', 'status'),
    setError: store.fieldSetter('viewer', 'error'),
    setNetworkStats: store.fieldSetter('viewer', 'networkStats'),
  }), [store])

  const refreshStatus = useCallback(() => {
    const states = [...pcsRef.current.values()].map((i) => i.pc.connectionState)
    if (states.length === 0) setStatus('idle')
    else if (states.includes('connected')) setStatus('live')
    else setStatus('connecting')
  }, [setStatus])

  const closeFrom = useCallback((peerId: string) => {
    const incoming = pcsRef.current.get(peerId)
    if (incoming) {
      pcsRef.current.delete(peerId)
      incoming.pc.ontrack = null
      incoming.pc.onicecandidate = null
      incoming.pc.onconnectionstatechange = null
      incoming.pc.ondatachannel = null
      incoming.pc.close()
      // 방송 담당 교체: 옛 연결에서 받아 그릴 차례를 기다리던 레벨을 버린다
      if (levelsRef.current) withLevels((levels) => levels.detach(incoming.pc))
    }
    setRemoteAudioMap((prev) => {
      if (!(peerId in prev)) return prev
      const next = { ...prev }
      delete next[peerId]
      return next
    })
    setNetworkStats((prev) => {
      if (!(peerId in prev)) return prev
      const next = { ...prev }
      delete next[peerId]
      return next
    })
    refreshStatus()
  }, [refreshStatus, setRemoteAudioMap, setNetworkStats, withLevels])

  const closeAll = useCallback(() => {
    for (const id of [...pcsRef.current.keys()]) closeFrom(id)
    setRemoteAudioMap({})
    setNetworkStats({})
    setStatus('idle')
    // 닫은 연결의 실패 안내를 남기지 않는다(퇴장 뒤 다른 방·연주 시작 뒤에 옛 안내가 보이지 않게)
    setError(null)
    if (levelsRef.current) withLevels((levels) => levels.clear())
  }, [closeFrom, setRemoteAudioMap, setNetworkStats, setStatus, setError, withLevels])

  const hasPeer = useCallback((peerId: string) => pcsRef.current.has(peerId), [])

  /** 수신 연결이 하나라도 있는지 (시그널링이 끊겼을 때 유지할 것이 있는지) */
  const hasAny = useCallback(() => pcsRef.current.size > 0, [])

  /** keep에 없는 발신자의 수신 연결을 닫는다 */
  const closeExcept = useCallback((keep: readonly string[]) => {
    for (const id of [...pcsRef.current.keys()]) if (!keep.includes(id)) closeFrom(id)
  }, [closeFrom])

  const handleOffer = useCallback(async (from: string, offer: RTCSessionDescriptionInit) => {
    if (!optsRef.current.isAllowedSender(from)) {
      console.warn('[Viewer] 연주자가 아닌 클라이언트의 offer 무시:', from.slice(0, 8))
      return
    }
    // 방송 담당 인계 또는 재협상: 기존 연결을 모두 닫고 새로 받는다
    for (const id of [...pcsRef.current.keys()]) closeFrom(id)

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    const incoming: Incoming = { pc, pending: [] }
    pcsRef.current.set(from, incoming)
    setStatus('connecting')
    setError(null)

    pc.ontrack = (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track])
      setRemoteAudioMap((prev) => ({ ...prev, [from]: stream }))
    }
    pc.onicecandidate = (event) => {
      if (event.candidate) optsRef.current.send({ type: 'ice-candidate', to: from, candidate: event.candidate.toJSON() })
    }
    // 레벨 채널(이름은 native/levelFrame의 LEVELS_CHANNEL — 첫 화면 묶음이라 글자로 둔다). 다른 이름의 채널은 받지 않는다
    pc.ondatachannel = (event) => {
      // 묶음을 늦게 받았을 때(다시 시도) 그 사이 닫힌 연결에는 붙이지 않는다
      if (event.channel.label === 'levels') withLevels((levels) => pcsRef.current.get(from)?.pc === pc && levels.attach(pc, event.channel))
    }
    withLevels(() => {}) // 채널이 열리기 전에 묶음을 받아 둔다
    pc.onconnectionstatechange = () => {
      if (pcsRef.current.get(from)?.pc !== pc) return
      if (pc.connectionState === 'failed') {
        setError('방송 연결에 실패했습니다. 잠시 후 다시 연결됩니다.')
        closeFrom(from)
        setStatus('error')
        return
      }
      if (pc.connectionState === 'closed') {
        closeFrom(from)
        return
      }
      refreshStatus()
    }

    // 협상 중에 새 offer(재협상·방송 인계)나 퇴장으로 이 연결이 닫혔는지. 닫혔으면 조용히 그만둔다 —
    // 실패 처리(closeFrom)가 같은 발신자의 새 연결을 닫거나 새 연결에 실패 안내를 덮어쓰지 않게
    const superseded = () => pcsRef.current.get(from)?.pc !== pc
    try {
      await pc.setRemoteDescription(offer)
      for (const c of incoming.pending) await pc.addIceCandidate(c).catch(() => {})
      incoming.pending = []
      const answer = await pc.createAnswer()
      if (superseded()) return
      const tuned = { type: answer.type, sdp: tuneOpusSdp(answer.sdp ?? '', { stereo: true }) }
      await pc.setLocalDescription(tuned)
      if (superseded()) return
      optsRef.current.send({ type: 'answer', to: from, answer: tuned })
    } catch (err) {
      if (superseded()) return
      console.error('[Viewer] offer 처리 실패:', err)
      setError('방송 연결 협상에 실패했습니다.')
      closeFrom(from)
      setStatus('error')
    }
  }, [closeFrom, refreshStatus, setStatus, setError, setRemoteAudioMap, withLevels])

  const handleCandidate = useCallback(async (from: string, candidate: RTCIceCandidateInit) => {
    const incoming = pcsRef.current.get(from)
    if (!incoming || !candidate?.candidate) return
    if (!incoming.pc.remoteDescription) {
      incoming.pending.push(candidate)
      return
    }
    await incoming.pc.addIceCandidate(candidate).catch(() => {})
  }, [])

  // 방송 수신 품질 측정 (2초마다)
  useEffect(() => {
    const measure = async () => {
      const update: Record<string, PeerNetworkStats> = {}
      /** 측정한 연결 — 같은 발신자가 재협상하면 id는 같고 연결만 바뀌므로 id가 아니라 연결로 대조한다 */
      const measured = new Map<string, RTCPeerConnection>()
      // 측정 시작 시점의 연결 목록으로 돈다(측정 도중 새로 생긴·바뀐 연결은 다음 틱에 잰다). 옛 연결 값이 새지 않게 하는 것은
      // 아래 연결 대조다 — 살아 있는 Map을 돌면 재협상으로 맨 끝에 다시 넣은 같은 id를 우연히 한 번 더 만나 새 연결 값으로
      // 덮이던 것이 그 역할을 대신했을 뿐이다(#186 리뷰).
      for (const [peerId, { pc }] of [...pcsRef.current.entries()]) {
        measured.set(peerId, pc)
        if (pc.connectionState !== 'connected') {
          update[peerId] = UNKNOWN_STATS
          continue
        }
        try {
          const report = await pc.getStats()
          let rtt: number | null = null
          let jitter: number | null = null
          let jitterBufferMs: number | null = null
          let lost = 0
          let received = 0
          report.forEach((r) => {
            if (r.type === 'candidate-pair' && (r.state === 'succeeded' || r.nominated) && typeof r.currentRoundTripTime === 'number') {
              rtt = r.currentRoundTripTime * 1000
            }
            if (r.type === 'inbound-rtp' && r.kind === 'audio') {
              if (typeof r.jitter === 'number') jitter = Math.round(r.jitter * 1000)
              if (typeof r.packetsLost === 'number') lost = r.packetsLost
              if (typeof r.packetsReceived === 'number') received = r.packetsReceived
              if (typeof r.jitterBufferDelay === 'number' && r.jitterBufferEmittedCount > 0) {
                jitterBufferMs = (r.jitterBufferDelay / r.jitterBufferEmittedCount) * 1000
              }
            }
          })
          const total = lost + received
          const lossRate = total > 0 ? (lost / total) * 100 : 0
          const latency = rtt !== null ? Math.round((rtt as number) / 2 + (jitterBufferMs ?? 0) + 5) : null
          update[peerId] = {
            audioLatency: latency,
            jitter,
            packetsLost: lost,
            packetLossRate: Math.round(lossRate * 10) / 10,
            quality: getNetworkQuality(latency, lossRate),
          }
        } catch {
          update[peerId] = UNKNOWN_STATS
        }
      }
      // getStats를 기다리는 사이 닫히거나(방송 인계·퇴장) 같은 발신자의 새 연결로 바뀐(재협상) 연결의 통계는 넣지 않는다
      for (const peerId of Object.keys(update)) {
        if (pcsRef.current.get(peerId)?.pc !== measured.get(peerId)) delete update[peerId]
      }
      if (Object.keys(update).length > 0) setNetworkStats((prev) => ({ ...prev, ...update }))
    }
    // getStats가 2초 넘게 걸리면 다음 틱을 건너뛴다: 겹쳐 돌면 앞 측정이 뒤 측정보다 늦게 끝나 같은 연결의 더 오래된 값으로 덮는다
    let measuring = false
    const timer = setInterval(() => {
      if (measuring || pcsRef.current.size === 0) return
      measuring = true
      void measure().finally(() => {
        measuring = false
      })
    }, 2000)
    return () => clearInterval(timer)
  }, [setNetworkStats])

  // 언마운트 정리
  useEffect(() => {
    const pcs = pcsRef.current
    return () => {
      pcs.forEach(({ pc }) => pc.close())
      pcs.clear()
      if (levelsRef.current) withLevels((levels) => levels.clear())
    }
  }, [withLevels])

  return { handleOffer, handleCandidate, closeFrom, closeAll, closeExcept, hasAny, hasPeer }
}
