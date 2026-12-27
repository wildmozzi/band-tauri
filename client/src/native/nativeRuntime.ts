/**
 * 데스크톱 전용 엔진 런타임 묶음 — 연주 세션 본체(PerformSession)와 관람 방송(mixBridge).
 * runtimeLoader가 데스크톱 앱에서만 동적 import한다(앱 첫 그리기 전에 미리 로드). 웹 관람 첫 묶음에는 실리지 않는다.
 * 이 파일을 정적으로 import하지 말 것 — runtimeLoader로만 쓴다.
 */
import { engineAddPeer, engineRemovePeer, engineResetPa, engineSetPaGain, engineSetPaMaster, engineSetPaMonitor, engineSetInputMuted, engineSetMasterGain, engineSetMetronome, engineSetMonitor, engineSetPeerGain, engineSetRelay, engineStart, engineStats, engineStop } from './engineApi'
import { tauriBackingEngine } from './backingEngine'
import { reapplyLoopbackOffsetInBackground } from './loopbackOffsetStore'
import { levelFrameSender, MixBroadcaster, MixSource } from './mixBridge'
import { PaSession, type PaHost } from './paSession'
import { PerformSession, type EngineBackend, type SessionEnv } from './performSession'

export const tauriEngineBackend: EngineBackend = {
  start: async (config, peerId) => {
    const descriptor = await engineStart(config, peerId)
    // 앱 재시작 뒤에도 같은 장치 구성이면 메트로놈 출력 지연 보정값을 다시 넣는다(P2-3c)
    reapplyLoopbackOffsetInBackground(config)
    return descriptor
  },
  stop: engineStop,
  addPeer: engineAddPeer,
  setRelay: engineSetRelay,
  removePeer: engineRemovePeer,
  setPeerGain: engineSetPeerGain,
  setInputMuted: engineSetInputMuted,
  setMonitor: engineSetMonitor,
  setMasterGain: engineSetMasterGain,
  setMetronome: engineSetMetronome,
  stats: engineStats,
  backing: tauriBackingEngine,
}

export function createPerformSession(env: SessionEnv): PerformSession {
  return new PerformSession(tauriEngineBackend, env)
}

/**
 * `hooks`: 실제 방송 시작·정지에 걸 일(관객 PA 구독·해제 — MixBroadcasterOptions.onStart·onStop),
 * `selfId`: 지금 내 clientId(끊겨 있으면 null) — 연주자별 레벨 틀(P2-32)에서 내 입력의 표식이 된다
 */
export function createMixBridge(
  send: (payload: Record<string, unknown> & { type: string }) => void,
  onViewerCountChange: (connected: number) => void,
  hooks: { onStart?: () => Promise<unknown> | void; onStop?: () => void; selfId?: () => string | null } = {},
) {
  const mixSource = new MixSource()
  const broadcaster = new MixBroadcaster(mixSource, send, onViewerCountChange, hooks)
  // 엔진 레벨 묶음 → 틀 → 관람자 데이터 채널. 스토어·React를 거치지 않는다. 레벨 채널이 열린 관람자가 없으면 틀을 만들지 않는다
  mixSource.onLevels = levelFrameSender(hooks.selfId ?? (() => null), (frame) => broadcaster.pushLevels(frame), () => broadcaster.hasLevelViewers())
  return { mixSource, broadcaster }
}

/** 관객 PA 세션(P2-30) */
export function createPaSession(host: PaHost): PaSession {
  const pa = new PaSession({ setPaGain: engineSetPaGain, setPaMaster: engineSetPaMaster, setPaMonitor: engineSetPaMonitor, resetPa: engineResetPa, stats: engineStats }, host)
  // 보통은 방에 들어가기 전에 만들어진다. 이미 방 안이면(엔진 런타임을 늦게 불러왔다) 서버가 먼저 보낸 권한·상태를 놓쳤다 — 한 번 묻는다
  // (권한이 없으면 `pa-not-allowed`가 오고 세션은 아무것도 하지 않는다)
  if (host.isOpen()) host.send({ type: 'pa-mix-get' })
  return pa
}
