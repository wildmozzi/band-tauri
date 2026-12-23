/**
 * 음원 함께 재생(P2-38) 화면이 쓰는 상태와 명령 — 화면(C2)은 이 훅(과 고르기 대화상자의 `useBackingPicker`)만 본다.
 * 값은 모두 서버가 돌려준 상태와 엔진 통계에서 나온다. 누른 조작은 서버 답이 올 때까지 `pending`으로만 보인다.
 */
import { useEffect, useState } from 'react'
import { BACKING_RATE, backingStatusOf } from '../../../native/backingLogic'
import { backingReasonText } from '../../../native/backingMessages'
import type { BackingStemName } from '../../../native/engineApi'
import { backingByText, backingReadiness, backingStatusLabel, backingTime, backingUploadLabel, BACKING_STEM_LABELS } from '../backingModel'
import { performerName } from '../roomDetailModel'
import { pickBacking } from '../state/engineStatsPicks'
import { useRoomBacking, useRoomEngineStats } from '../state/roomHooks'

/** 곡이 걸린 뒤 이 시간이 지나도 준비를 알리지 않은 연주자는 음원을 모르는 옛 앱으로 본다 */
const SILENT_AFTER_MS = 5000
/** 조작이 반영된 뒤 "누가 무엇을 했는지"를 눈에 띄게 두는 시간 */
const BY_FRESH_MS = 3000
/** 아직 맞추는 중이라 조작을 못 한 것 — 실패가 아니라 기다리면 되는 안내로 보인다 */
const UNSYNCED = 'backing-unsynced'

export type BackingControls = ReturnType<typeof useBackingControls>

export function useBackingControls() {
  const { view, performerIds, performers, selfId, commands: getCommands } = useRoomBacking()
  const stats = useRoomEngineStats(pickBacking)
  const commands = getCommands()
  const server = view?.server ?? null
  const track = server?.track ?? null
  const trackId = track?.trackId ?? null
  const seq = server?.seq ?? null

  // 곡이나 연주자가 바뀌면 다시 센다
  const waitKey = trackId && `${trackId}/${performerIds}`
  const [waitedKey, setWaitedKey] = useState<string | null>(null)
  useEffect(() => {
    if (!waitKey) return
    const timer = setTimeout(() => setWaitedKey(waitKey), SILENT_AFTER_MS)
    return () => clearTimeout(timer)
  }, [waitKey])
  const silent = server && waitKey !== null && waitedKey === waitKey ? performerIds.split(',').filter((id) => id && !(id in server.ready)) : []

  // 마지막 조작은 반영된 뒤 잠깐만 눈에 띄게 둔다. 처음 받은 상태(늦게 들어온 사람이 받는 예전 조작)는 새것이 아니다
  const [firstSeq, setFirstSeq] = useState(seq)
  if (firstSeq === null && seq !== null) setFirstSeq(seq)
  const [agedSeq, setAgedSeq] = useState<number | null>(null)
  useEffect(() => {
    if (seq === null) return
    const timer = setTimeout(() => setAgedSeq(seq), BY_FRESH_MS)
    return () => clearTimeout(timer)
  }, [seq])

  // 위치 막대: 끄는 동안(`seq: null`)과 놓은 뒤 서버 답이 오기 전(`seq` = 보낼 때의 순서)에는 고른 위치를 보인다
  const [scrub, setScrub] = useState<{ sec: number; seq: number | null } | null>(null)
  const scrubbing = scrub !== null && (scrub.seq === null || (scrub.seq === seq && !view?.error))

  const status = backingStatusOf(view, stats)
  const playback = stats && stats.trackId === trackId ? stats : null
  const durationFrames = playback?.durationFrames ?? view?.load.durationFrames ?? track?.durationFrames ?? 0
  const posFrames = scrubbing ? scrub.sec * BACKING_RATE : (playback?.playPosFrames ?? server?.transport.posFrames ?? 0)
  // 엔진에 실렸고 답을 기다리는 조작이 없을 때만 누를 수 있다
  const loaded = status === 'ready' || status === 'playing' || status === 'paused' || status === 'ended' || status === 'waiting-sync'
  const canOperate = loaded && !view?.pending
  const playing = status === 'playing' || status === 'waiting-sync'
  const gain = view?.gain ?? { gain: 1, muted: false, stems: {} }
  const error = view?.error ?? null

  return {
    /** 연주 중인 데스크톱 앱에서만 true(웹·관람 중이면 화면을 그리지 않는다) */
    available: commands != null && view !== null,
    status,
    track,
    /** 내가 곡을 넣는 중이면 그 단계와 글("변환 중 42%") */
    adding: view?.upload ? { ...view.upload, label: backingUploadLabel(view.upload) } : null,
    /** 지금 위치·곡 길이(초)와 글("1:23", "4:05") */
    posSec: Math.floor(posFrames / BACKING_RATE),
    durationSec: Math.floor(durationFrames / BACKING_RATE),
    posText: backingTime(posFrames),
    durationText: backingTime(durationFrames),
    /** 시간 대신 보일 상태("받는 중 60%", "맞추는 중"). 없으면 null */
    statusLabel: backingStatusLabel(status, view?.load.progress ?? 0),
    playing,
    canOperate,
    /** 마지막 조작("서연님이 재생함")과 방금 반영됐는지 */
    byText: server ? backingByText(server.by, selfId) : null,
    byFresh: seq !== null && seq !== firstSeq && seq !== agedSeq,
    /** 준비 상태("준비 3/4"와 아직인 사람). 곡이 없으면 null */
    readiness: server && track
      ? backingReadiness(server.ready, Object.values(performers).map((p) => ({ id: p.peerId, name: performerName(p.nickname, p.peerId) })), silent)
      : null,
    /** 서버가 스스로 멈추거나 내린 이유(사람이 한 조작이면 null) */
    notice: server ? backingReasonText(server.by) : null,
    /** 다른 연주자와 시계를 맞추는 중이라 조작하지 못했다는 안내(없으면 null) */
    syncHint: error?.code === UNSYNCED ? error.message : null,
    /** 보일 오류(없으면 null). `retry`면 내려받기를 다시 할 수 있다 */
    error: error && error.code !== UNSYNCED ? { message: error.message, retry: view?.load.status === 'error' } : null,
    /** 내 음량(나만) */
    volume: gain.gain,
    muted: gain.muted,
    /** 트랙별 켜기/끄기(모두에게)와 내 음량(나만) */
    stems: (track?.stems ?? []).map((name) => ({ name, label: BACKING_STEM_LABELS[name], on: server?.stemsOn[name] !== false, volume: gain.stems[name] ?? 1 })),

    togglePlay: () => void (playing ? commands?.pause() : commands?.play()),
    /** 막대를 끄는 동안: 화면만 바뀐다 */
    scrubTo: (sec: number) => setScrub({ sec, seq: null }),
    /** 막대를 놓았을 때: 그 위치로 옮긴다(모두에게) */
    seekTo: (sec: number) => {
      setScrub({ sec, seq })
      void commands?.seek(Math.min(sec * BACKING_RATE, durationFrames))
    },
    restart: () => void commands?.seek(0),
    setVolume: (volume: number) => commands?.setGain({ ...gain, gain: volume }),
    toggleMuted: () => commands?.setGain({ ...gain, muted: !gain.muted }),
    setStem: (name: BackingStemName, on: boolean) => commands?.setStem(name, on),
    setStemVolume: (name: BackingStemName, volume: number) => commands?.setGain({ ...gain, stems: { ...gain.stems, [name]: volume } }),
    unload: () => commands?.unload(),
    retryLoad: () => commands?.retryLoad(),
    cancelAdding: () => commands?.cancelUpload(),
    dismissError: () => {
      setScrub(null)
      commands?.clearError()
    },
  }
}
