import { useEffect, useState } from 'react'
import { useRoomPerform, useRoomMetronome, useRoomEngineStats } from '../state/roomHooks'
import { pickMetronomeSync } from '../state/engineStatsPicks'
import {
  DEFAULT_METRONOME_BARS,
  DEFAULT_METRONOME_BEATS,
  DEFAULT_METRONOME_BPM,
  METRONOME_MAX_BARS,
  METRONOME_MAX_BPM,
  METRONOME_MIN_BPM,
  clampBars,
  clampBeatUnit,
  clampBeats,
  clampBpm,
} from '../../../native/metronomeLogic'
import { METRONOME_CLICK_SOUNDS, beatLevels } from '../../../native/metronomeMeter'
import type { MetronomeBeatUnit } from '../../../native/engineApi'
import { outputLatencyView } from '../../../native/loopbackOffsetStore'

/** 따르기 시작 후 이 시간 안에 시계가 안 맞으면 실패 안내 */
const SYNC_TIMEOUT_MS = 5000

/**
 * 공유 메트로놈(P2-3) 조작 상태. 방장은 BPM·박자·시작/정지, 모든 연주자는 내 클릭 볼륨·뮤트.
 * 클릭은 각자 엔진이 지연을 보정해 로컬에서 만든다(네트워크로 보내지 않음, 방송·녹음에도 없음).
 * "정한 마디만 울리기"(P2-29 ①)를 켜면 시작할 때 그 마디만 울리고 멈춘다(끄면 계속). 녹음 칸의 카운트인 설정과는 별개다.
 */
export function useMetronomeControls() {
  const { isPerforming } = useRoomPerform()
  const {
    metronome,
    setHostMetronome,
    metronomeVolume,
    metronomeMuted,
    setMetronomeVolume,
    metronomeSound,
    metronomeAccent,
    setMetronomeSound,
    metronomeDraft,
    setMetronomeDraft,
  } = useRoomMetronome()
  const { synced, latencyFields, outputLatencyMs, outputLatencySource } = useRoomEngineStats(pickMetronomeSync)
  // 방장이 고치는 값. 쓰는 동안의 빈칸·범위 밖 글자는 입력칸(kit NumberField)이 갖고, 여기에는 범위 안의 정수만 온다(PR #36 L4)
  // 고른 값은 방 상태(metronomeDraft)에도 남긴다: 칸이 다시 떠도 남고, 녹음 칸의 카운트인이 같은 빠르기·박자를 쓴다(P2-29 ②)
  const [bpm, setBpmState] = useState(metronome?.bpm ?? metronomeDraft?.bpm ?? DEFAULT_METRONOME_BPM)
  const [beats, setBeatsState] = useState(metronome?.beatsPerBar ?? metronomeDraft?.beats ?? DEFAULT_METRONOME_BEATS)
  // 박 단위(P2-31): 박자표 분모. BPM은 클릭 하나의 빠르기 그대로다
  const [beatUnit, setBeatUnitState] = useState<MetronomeBeatUnit>(clampBeatUnit(metronome ? metronome.beatUnit : metronomeDraft?.beatUnit))
  const setBpm = (v: number) => {
    setBpmState(v)
    setMetronomeDraft?.(v, beats, beatUnit)
  }
  /** 박자(박 수/박 단위)를 한 번에 고른다 */
  const setMeter = (b: number, u: MetronomeBeatUnit) => {
    setBeatsState(b)
    setBeatUnitState(u)
    setMetronomeDraft?.(bpm, b, u)
  }
  // 정한 마디만 울리기(P2-29 ①): 켬/끔과 마디 수(기본 1)
  const [limitBars, setLimitBars] = useState(Boolean(metronome?.bars))
  const [bars, setBars] = useState(metronome?.bars ?? DEFAULT_METRONOME_BARS)
  // 방의 메트로놈이 바뀌면(따르는 쪽·방장의 다른 조작) 그 값을 그대로 보여 준다
  const [seenMetronome, setSeenMetronome] = useState(metronome)
  if (metronome !== seenMetronome) {
    setSeenMetronome(metronome)
    if (metronome) {
      setBpmState(metronome.bpm)
      setBeatsState(metronome.beatsPerBar)
      setBeatUnitState(clampBeatUnit(metronome.beatUnit))
      setLimitBars(Boolean(metronome.bars))
      if (metronome.bars) setBars(metronome.bars)
    }
  }
  // 방의 값을 따라 바뀐 것도 방 상태에 남긴다(그리는 중에는 저장소를 건드리지 않는다)
  useEffect(() => {
    if (metronome) setMetronomeDraft?.(metronome.bpm, metronome.beatsPerBar, clampBeatUnit(metronome.beatUnit))
  }, [metronome, setMetronomeDraft])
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
      if (on && limitBars) await setHostMetronome(true, clampBpm(bpm), clampBeats(beats), clampBars(bars), beatUnit)
      else await setHostMetronome(on, clampBpm(bpm), clampBeats(beats), null, beatUnit)
    } finally {
      setBusy(false)
    }
  }

  return {
    running,
    /** 화면에 보일 빠르기·박자: 켜져 있으면 방의 값, 꺼져 있으면 방장이 고치는 값 */
    shownBpm: running ? (metronome?.bpm ?? bpm) : bpm,
    shownBeats: running ? (metronome?.beatsPerBar ?? beats) : beats,
    shownBeatUnit: running ? clampBeatUnit(metronome?.beatUnit) : beatUnit,
    /** 박 칸마다의 강조(2 = 마디 첫 박, 1 = /8 묶음 첫 박, 0 = 보통). 첫 박 강조를 껐으면 모두 0 */
    shownLevels: (running ? beatLevels(metronome?.beatsPerBar ?? beats, metronome?.beatUnit) : beatLevels(beats, beatUnit)).map((l) =>
      metronomeAccent ? l : 0,
    ),
    /** 켜진 메트로놈이 정한 마디만 울리는 중이면 그 마디 수(아니면 null) */
    shownBars: running ? (metronome?.bars ?? null) : null,
    /** 방장 시계를 기다리는 중이면 그 안내(없으면 null) */
    syncNotice: waitingSync ? (syncTimedOut ? '방장과 시계를 맞추지 못했습니다(연결·앱 버전 확인)' : '방장 시계 맞추는 중…') : null,
    syncFailed: waitingSync && syncTimedOut,
    // 방장 입력
    bpm,
    setBpm,
    bpmRange: { min: METRONOME_MIN_BPM, max: METRONOME_MAX_BPM },
    beats,
    beatUnit,
    setMeter,
    limitBars,
    setLimitBars,
    bars,
    setBars,
    barsRange: { min: 1, max: METRONOME_MAX_BARS },
    /** 켜진 채 방장이 값을 고쳤다(적용 전) */
    dirty:
      running &&
      (bpm !== metronome?.bpm ||
        beats !== metronome?.beatsPerBar ||
        beatUnit !== clampBeatUnit(metronome?.beatUnit) ||
        (limitBars ? bars : null) !== (metronome?.bars ?? null)),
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
    // 내 클릭 소리·첫 박 강조(나만, P2-31)
    sound: metronomeSound,
    soundOptions: METRONOME_CLICK_SOUNDS,
    setSound: (v: typeof metronomeSound) => setMetronomeSound(v, metronomeAccent),
    accent: metronomeAccent,
    setAccent: (on: boolean) => setMetronomeSound(metronomeSound, on),
    /** 출력 지연 보정 상태(P2-3c): 드라이버 보고 / 루프백 측정 / 없음. 옛 엔진(필드 없음)이면 null */
    latency: latencyFields ? outputLatencyView({ outputLatencyMs, outputLatencySource }) : null,
  }
}
