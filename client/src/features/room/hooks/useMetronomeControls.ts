import { useEffect, useState } from 'react'
import { useRoomPerform, useRoomMetronome, useRoomEngineStats } from '../state/roomHooks'
import { pickMetronomeSync } from '../state/engineStatsPicks'
import {
  DEFAULT_METRONOME_BEATS,
  DEFAULT_METRONOME_BPM,
  METRONOME_MAX_BPM,
  METRONOME_MIN_BPM,
  clampBeats,
  clampBpm,
} from '../../../native/metronomeLogic'
import { outputLatencyView } from '../../../native/loopbackOffsetStore'

/** 따르기 시작 후 이 시간 안에 시계가 안 맞으면 실패 안내 */
const SYNC_TIMEOUT_MS = 5000

/**
 * 공유 메트로놈(P2-3) 조작 상태. 방장은 BPM·박자·시작/정지, 모든 연주자는 내 클릭 볼륨·뮤트.
 * 클릭은 각자 엔진이 지연을 보정해 로컬에서 만든다(네트워크로 보내지 않음, 방송·녹음에도 없음).
 */
export function useMetronomeControls() {
  const { isPerforming } = useRoomPerform()
  const { metronome, setHostMetronome, metronomeVolume, metronomeMuted, setMetronomeVolume } = useRoomMetronome()
  const { synced, latencyFields, outputLatencyMs, outputLatencySource } = useRoomEngineStats(pickMetronomeSync)
  // 방장이 고치는 값. 쓰는 동안의 빈칸·범위 밖 글자는 입력칸(kit NumberField)이 갖고, 여기에는 범위 안의 정수만 온다(PR #36 L4)
  const [bpm, setBpm] = useState(metronome?.bpm ?? DEFAULT_METRONOME_BPM)
  const [beats, setBeats] = useState(metronome?.beatsPerBar ?? DEFAULT_METRONOME_BEATS)
  // 방의 메트로놈이 바뀌면(따르는 쪽·방장의 다른 조작) 그 값을 그대로 보여 준다
  const [seenMetronome, setSeenMetronome] = useState(metronome)
  if (metronome !== seenMetronome) {
    setSeenMetronome(metronome)
    if (metronome) {
      setBpm(metronome.bpm)
      setBeats(metronome.beatsPerBar)
    }
  }
  const [busy, setBusy] = useState(false)
  const running = metronome?.running ?? false
  const following = running && metronome?.leaderId != null
  // 따르기 시작한 뒤 한참 지나도 시계 표본이 없으면(옛 엔진 방장·연결 문제) 안내를 바꾼다(PR #36 L2)
  const [syncTimedOut, setSyncTimedOut] = useState(false)
  const waitingSync = following && !synced
  // 기다리기 시작하거나 끝나면 처음부터 다시 잰다
  const [wasWaitingSync, setWasWaitingSync] = useState(waitingSync)
  if (waitingSync !== wasWaitingSync) {
    setWasWaitingSync(waitingSync)
    setSyncTimedOut(false)
  }
  useEffect(() => {
    if (!waitingSync) return
    const t = setTimeout(() => setSyncTimedOut(true), SYNC_TIMEOUT_MS)
    return () => clearTimeout(t)
  }, [waitingSync])

  const apply = async (on: boolean) => {
    setBusy(true)
    try {
      await setHostMetronome(on, clampBpm(bpm), clampBeats(beats))
    } finally {
      setBusy(false)
    }
  }

  return {
    running,
    /** 화면에 보일 빠르기·박자: 켜져 있으면 방의 값, 꺼져 있으면 방장이 고치는 값 */
    shownBpm: running ? (metronome?.bpm ?? bpm) : bpm,
    shownBeats: running ? (metronome?.beatsPerBar ?? beats) : beats,
    /** 방장 시계를 기다리는 중이면 그 안내(없으면 null) */
    syncNotice: waitingSync ? (syncTimedOut ? '방장과 시계를 맞추지 못했습니다(연결·앱 버전 확인)' : '방장 시계 맞추는 중…') : null,
    syncFailed: waitingSync && syncTimedOut,
    // 방장 입력
    bpm,
    setBpm,
    bpmRange: { min: METRONOME_MIN_BPM, max: METRONOME_MAX_BPM },
    beats,
    setBeats,
    /** 켜진 채 방장이 값을 고쳤다(적용 전) */
    dirty: running && (bpm !== metronome?.bpm || beats !== metronome?.beatsPerBar),
    /** 엔진이 켜져 있고 처리 중이 아니어야 시작·정지·적용할 수 있다 */
    canOperate: isPerforming && !busy,
    engineOff: !isPerforming,
    start: () => void apply(true),
    stop: () => void apply(false),
    // 내 클릭 소리(나만)
    volume: metronomeVolume,
    muted: metronomeMuted,
    setVolume: (v: number) => setMetronomeVolume(v, metronomeMuted),
    toggleMuted: () => setMetronomeVolume(metronomeVolume, !metronomeMuted),
    /** 출력 지연 보정 상태(P2-3c): 드라이버 보고 / 루프백 측정 / 없음. 옛 엔진(필드 없음)이면 null */
    latency: latencyFields ? outputLatencyView({ outputLatencyMs, outputLatencySource }) : null,
  }
}
