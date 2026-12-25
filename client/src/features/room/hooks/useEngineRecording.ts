import { useEffect, useRef, useState } from 'react'
import { useRoomPerform, useRoomEngineStats, useRoomMetronome } from '../state/roomHooks'
import { pickRecordStats } from '../state/engineStatsPicks'
import {
  engineRecordFolder,
  engineRecordPickFolder,
  engineRecordSetTrackNames,
  engineRecordStart,
  engineRecordStop,
} from '../../../native/engineApi'
import type { RecordFormat, RecordStats } from '../../../native/engineApi'
import { engineErrorText } from '../../../native/engineErrors'
import {
  buildRecordOptions,
  isRecordFormat,
  parseCountInPrefs,
  recordStatusLine,
  recordSummaryLine,
  recordWarning,
  trackNameMap,
  COUNT_IN_MAX_BARS,
  type CountInPrefs,
} from '../../../native/recordLogic'
import {
  DEFAULT_METRONOME_BEATS,
  DEFAULT_METRONOME_BPM,
  clampBeatUnit,
  countInAlignBeat,
  countInRecordDelayMs,
  countInSongStartSec,
} from '../../../native/metronomeLogic'
import { meterLabel } from '../../../native/metronomeMeter'

const FORMAT_KEY = 'band.recordFormat'
const COUNT_IN_KEY_PREFIX = 'band.recordCountIn.'

/** 카운트인 설정은 사용자별(같은 PC의 다른 계정이 앞 사람 설정을 물려받지 않게, PR #294 L-3). 로그인 전이면 'guest' */
export function countInKey(userId: string | null | undefined): string {
  return COUNT_IN_KEY_PREFIX + (userId || 'guest')
}

/** 카운트인이 녹음 전에 끊겼을 때(재시작·정지·다른 계획·서버 거부·엔진 꺼짐) */
export const COUNT_IN_ABORTED_MESSAGE = '카운트인(메트로놈)이 중간에 멈춰 녹음하지 않았습니다.'

function loadCountIn(userId: string | null | undefined): CountInPrefs {
  try {
    return parseCountInPrefs(localStorage.getItem(countInKey(userId)))
  } catch {
    return parseCountInPrefs(null)
  }
}

function loadFormat(): RecordFormat {
  try {
    const v = localStorage.getItem(FORMAT_KEY)
    return isRecordFormat(v) ? v : 'wav24'
  } catch {
    return 'wav24'
  }
}

export interface RecordingPeer {
  /** engine peerId = oderId */
  peerId: string
  /** 트랙 이름으로 쓸 표시 이름 */
  name: string
}

/**
 * 합주 녹음(P2-4, 데스크톱 앱 연주자) 조작 상태. 엔진이 트랙별 WAV/FLAC(내 입력, 연주자별, 선택: 믹스)을 저장 폴더에 쓴다.
 * 상태(시간·용량·트랙 수·버림)는 엔진 통계(`EngineStats.recording`)에서 읽는다. 메트로놈 클릭은 녹음되지 않는다.
 *
 * 녹음 전 카운트인(P2-29 ②): **방장**이 켜 두고 녹음 버튼을 누르면 메트로놈(하나뿐인 공유 메트로놈, 빠르기·박자는 메트로놈 칸의 값)을
 * 카운트인 마디만큼 울린 뒤 녹음을 시작한다 — 카운트인은 모든 연주자에게 들린다. "녹음 중에도 클릭"이면 계속 울리고 녹음을 멈출 때
 * 같이 멈춘다. 방장이 아닌 연주자는 이 설정이 없고, 누르면 메트로놈을 건드리지 않고 바로 자기 PC에 녹음한다.
 */
export function useEngineRecording(peers: RecordingPeer[], roomTitle: string | null | undefined, isHost = false, userId: string | null = null) {
  const { isPerforming } = useRoomPerform()
  const { metronome, metronomeDraft, metronomeFinishedPlanId, engineRestarting: restarting, setHostMetronome, setHostMetronomePlan } = useRoomMetronome()
  // 녹음 통계만 구독: 녹음하지 않을 때(null)는 통계 틱에 다시 그리지 않는다
  const polled = useRoomEngineStats(pickRecordStats)
  // 시작 응답(다음 통계 폴링 전까지 녹음 중으로 보이게)과 내가 정지한 세션 폴더(정지 전에 출발한 폴링 응답이
  // 늦게 와도 다시 녹음 중으로 보이지 않게) — PR #49 M2
  const [started, setStarted] = useState<RecordStats | null>(null)
  const [stoppedFolder, setStoppedFolder] = useState<string | null>(null)
  const live = polled && polled.folder !== stoppedFolder ? polled : null
  const rec = live ?? started
  const recording = rec != null
  const [folder, setFolder] = useState<string | null>(null)
  const [includeMix, setIncludeMix] = useState(false)
  const [format, setFormatState] = useState<RecordFormat>(loadFormat)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // 폴더 고르기·저장 경고(녹음 결과 오류와 따로 — 다음에 폴더를 잘 고르면 지운다, #214 리뷰 L3)
  const [folderWarning, setFolderWarning] = useState<string | null>(null)
  // 내가 정지하지 않았는데 녹음이 사라지면(엔진 정지·장치 분리) 엔진이 이미 마무리했다
  const lastFolderRef = useRef<string | null>(null)
  const stoppingRef = useRef(false)
  // 카운트인(방장): 설정, 세는 중인지, 녹음 시작 타이머, 이 녹음이 메트로놈을 켰는지(멈출 때 같이 끈다)
  const [countIn, setCountInState] = useState<CountInPrefs>(() => loadCountIn(userId))
  const [countInUser, setCountInUser] = useState(userId)
  if (countInUser !== userId) {
    setCountInUser(userId)
    setCountInState(loadCountIn(userId))
  }
  const [countingIn, setCountingIn] = useState(false)
  const countInTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 세는 중인 카운트인 계획 번호(MetronomeView.planId) — 이 계획이 끝나기 전에 사라지거나 바뀌면 녹음하지 않는다(PR #294 M-2)
  const countInPlanRef = useRef<number | null>(null)
  const startedMetronomeRef = useRef(false)
  // 카운트인 정렬로 시작한 녹음이면 노래 첫 박의 파일 위치(초) — 정지 안내에 붙인다
  const alignedSongStartRef = useRef<number | null>(null)
  const countInOn = isHost && countIn.enabled
  // 메트로놈 칸에서 고른 값(켜져 있으면 방의 값과 같다). 칸을 한 번도 안 건드렸으면 기본값
  // 박 단위(P2-31)는 강조 자리만 바꾼다 — 녹음 시작 시각 계산은 박 수·BPM만 본다
  const tempo = {
    bpm: metronomeDraft?.bpm ?? metronome?.bpm ?? DEFAULT_METRONOME_BPM,
    beats: metronomeDraft?.beats ?? metronome?.beatsPerBar ?? DEFAULT_METRONOME_BEATS,
    beatUnit: clampBeatUnit(metronomeDraft ? metronomeDraft.beatUnit : metronome?.beatUnit),
  }
  const hostingMetronome = metronome?.running === true && metronome.leaderId === null

  const clearCountInTimer = () => {
    if (countInTimerRef.current) clearTimeout(countInTimerRef.current)
    countInTimerRef.current = null
    countInPlanRef.current = null
  }
  useEffect(() => clearCountInTimer, [])
  // 내가 켠 메트로놈이 끝났으면(정한 마디를 다 울림·정지) 더는 이 녹음의 것이 아니다 — 뒤에 방장이 따로 켠 메트로놈을 녹음 정지가 끄지 않게
  useEffect(() => {
    if (!hostingMetronome) startedMetronomeRef.current = false
  }, [hostingMetronome])
  // 세는 중에 엔진이 꺼지면(연주 중단·장치 문제) 녹음을 시작하지 않는다: 화면은 바로, 타이머는 효과에서 지운다
  if (countingIn && !isPerforming) setCountingIn(false)
  useEffect(() => {
    if (isPerforming) return
    if (countInTimerRef.current) clearTimeout(countInTimerRef.current)
    countInTimerRef.current = null
    countInPlanRef.current = null
    startedMetronomeRef.current = false
  }, [isPerforming])
  // 세는 중에 카운트인 계획이 끝나기 전에 사라지거나(엔진 재시작·메트로놈 칸에서 정지·서버의 방장 전용 거부) 다른 계획으로 바뀌면
  // (메트로놈 칸에서 다시 시작) 녹음하지 않는다. 정한 마디를 다 울려 끝난 것(metronomeFinishedPlanId)은 정상 — 150BPM 아래에서는
  // 정지 알림(마지막 박 + 반 박)이 녹음 시작(다음 첫 박 − 200ms)보다 먼저 온다(PR #294 M-2)
  useEffect(() => {
    const planId = countInPlanRef.current
    if (!countingIn || planId === null) return
    const alive = !restarting && metronome?.leaderId === null && metronome.planId === planId
    if (alive || (!restarting && metronomeFinishedPlanId === planId)) return
    clearCountInTimer()
    setCountingIn(false)
    // 끝난(또는 다른 계획으로 바뀐) 메트로놈은 더는 이 녹음의 것이 아니다 — 녹음 정지·취소가 끄지 않는다
    startedMetronomeRef.current = false
    setError(COUNT_IN_ABORTED_MESSAGE)
  }, [countingIn, restarting, metronome, metronomeFinishedPlanId])

  useEffect(() => {
    engineRecordFolder().then(setFolder).catch(() => setFolder(null))
  }, [])

  // 통계 폴링이 녹음을 보이기 시작하면 시작 응답은 더 필요 없다
  if (live && started) setStarted(null)

  // 녹음 중에 들어오거나 연주를 시작한 사람도 닉네임 트랙이 되게 이름을 엔진에 더한다(PR #49 M1)
  const namesKey = JSON.stringify(Object.entries(trackNameMap(peers)).sort())
  const sentNamesRef = useRef<string | null>(null)
  useEffect(() => {
    if (!recording) {
      sentNamesRef.current = null
      return
    }
    if (sentNamesRef.current === namesKey) return
    sentNamesRef.current = namesKey
    engineRecordSetTrackNames(Object.fromEntries(JSON.parse(namesKey) as [string, string][])).catch(() => {
      sentNamesRef.current = null // 다음 변경 때 다시 보낸다(정지 경합이면 무시)
    })
  }, [recording, namesKey])

  useEffect(() => {
    if (rec) {
      lastFolderRef.current = rec.folder
      return
    }
    if (lastFolderRef.current && !stoppingRef.current) {
      setNotice(`녹음이 끝났습니다(엔진 정지) · ${lastFolderRef.current}`)
    }
    lastFolderRef.current = null
  }, [rec])

  /**
   * 카운트인을 건 뒤 녹음: 메트로놈을 켜고(모두에게 들린다) 카운트인 마지막 마디 첫 박 조금 앞에서 녹음을 시작한다. 엔진이 그 박의
   * 클릭 프레임에 모든 트랙을 맞춘다(P2-29 후속 — 파일 첫 샘플 = 그 클릭, 노래 첫 박 = 정확히 한 마디 뒤)
   */
  const startWithCountIn = async () => {
    setBusy(true)
    setError(null)
    setNotice(null)
    // "녹음 중에도 클릭"이면 계속 울리는 계획, 아니면 카운트인 마디만 울리고 멈추는 계획
    const ticket = await setHostMetronomePlan(true, tempo.bpm, tempo.beats, countIn.clickDuring ? null : countIn.bars, tempo.beatUnit).catch(
      () => null,
    )
    setBusy(false)
    if (!ticket || ticket.planId === null) {
      setError('카운트인(메트로놈)을 시작하지 못해 녹음하지 않았습니다.')
      return
    }
    startedMetronomeRef.current = true
    setCountingIn(true)
    clearCountInTimer()
    const planId = ticket.planId
    countInPlanRef.current = planId
    const align = typeof ticket.startUs === 'number' ? { startUs: ticket.startUs, beat: countInAlignBeat(tempo.beats, countIn.bars) } : null
    const songStartSec = countInSongStartSec(tempo.bpm, tempo.beats)
    // 엔진이 박 0을 정한 것은 명령을 넘긴 직후라, 응답까지 걸린 시간만큼 빼고 잰다(PR #294 L-2)
    countInTimerRef.current = setTimeout(() => {
      countInTimerRef.current = null
      if (countInPlanRef.current !== planId) return
      countInPlanRef.current = null
      setCountingIn(false)
      void start(align, songStartSec)
    }, Math.max(0, countInRecordDelayMs(tempo.bpm, tempo.beats, countIn.bars) - ticket.sinceIssuedMs))
  }

  /** 세는 중에 버튼을 다시 누름: 녹음하지 않고 카운트인 메트로놈도 끈다 */
  const cancelCountIn = () => {
    clearCountInTimer()
    setCountingIn(false)
    if (startedMetronomeRef.current) void setHostMetronome(false, tempo.bpm, tempo.beats).catch(() => false)
    startedMetronomeRef.current = false
  }

  /** `align`: 카운트인 정렬(카운트인 뒤 녹음만). `songStartSec`: 그때 노래 첫 박의 파일 위치(정지 안내에 쓴다) */
  const start = async (align: { startUs: number; beat: number } | null = null, songStartSec: number | null = null) => {
    setBusy(true)
    setError(null)
    setNotice(null)
    alignedSongStartRef.current = align ? songStartSec : null
    try {
      const st = await engineRecordStart(buildRecordOptions({ now: new Date(), roomTitle, includeMix, peers, format, align }))
      setStarted(st)
      setStoppedFolder(null)
      sentNamesRef.current = namesKey // 시작 옵션에 이미 넣었다
    } catch (e) {
      setError(engineErrorText(e, (d) => `녹음을 시작할 수 없습니다: ${d}`))
      stopOwnMetronome()
    } finally {
      setBusy(false)
    }
  }

  /** 이 녹음의 카운트인이 켠 메트로놈이 아직 울리고 있으면("녹음 중에도 클릭") 끈다. 정한 마디만 울린 계획은 이미 스스로 끝났다 */
  const stopOwnMetronome = () => {
    if (startedMetronomeRef.current) void setHostMetronome(false, tempo.bpm, tempo.beats).catch(() => false)
    startedMetronomeRef.current = false
  }

  const stop = async () => {
    setBusy(true)
    stoppingRef.current = true
    const folderAtStop = rec?.folder ?? null
    try {
      const s = await engineRecordStop()
      setStoppedFolder(s.folder || folderAtStop)
      setStarted(null)
      // 카운트인 정렬이 됐으면 노래 첫 박의 파일 위치를 알린다(DAW에 놓을 때 — 파일 첫 샘플은 그 한 마디 앞 클릭)
      const song = s.alignedBeat != null && alignedSongStartRef.current !== null ? ` · 첫 박 ${alignedSongStartRef.current.toFixed(2)}초` : ''
      setNotice(`${recordSummaryLine(s)}${song} · ${s.folder}`)
      if (s.error) setError(`일부 저장 실패: ${s.error}`)
    } catch (e) {
      setError(engineErrorText(e, (d) => `녹음 정지 실패: ${d}`))
      // 이미 끝났거나(엔진 정지 경합) 실패: 이 세션 폴더의 늦은 폴링은 무시한다
      setStoppedFolder(folderAtStop)
      setStarted(null)
    } finally {
      lastFolderRef.current = null
      stoppingRef.current = false
      setBusy(false)
      stopOwnMetronome()
    }
  }

  const setCountIn = (patch: Partial<CountInPrefs>) => {
    const next = { ...countIn, ...patch }
    setCountInState(next)
    try {
      localStorage.setItem(countInKey(userId), JSON.stringify(next))
    } catch {
      // 저장 못 해도 이번 선택은 쓴다
    }
  }

  const pickFolder = async () => {
    try {
      const p = await engineRecordPickFolder()
      if (!p) return
      setFolder(p.folder)
      setFolderWarning(null)
      // 고른 폴더는 이번 실행 동안 쓰지만 설정에 남지 않았다(#212: 전에는 로그에만 남아 다음 실행에 말없이 이전 폴더로 돌아갔다).
      // 경고 줄로 보이고, 직전 녹음 안내("저장됨 · 세션 폴더")는 지우지 않는다(#212 리뷰 L4 — 방금 녹음한 위치를 잃지 않게).
      if (p.saveError) setFolderWarning(`이 폴더를 설정에 저장하지 못했습니다(이번 실행 동안만 사용): ${p.saveError}`)
    } catch (e) {
      setFolderWarning(engineErrorText(e, (d) => `폴더를 고를 수 없습니다: ${d}`))
    }
  }

  const setFormat = (next: RecordFormat) => {
    setFormatState(next)
    try {
      localStorage.setItem(FORMAT_KEY, next)
    } catch {
      // 저장 못 해도 이번 선택은 쓴다
    }
  }

  return {
    recording,
    /** 녹음 중이면 "1:05 · 37.0 MB · 3트랙" */
    statusLine: rec ? recordStatusLine(rec) : null,
    /** 시작할 수 있는가(엔진이 켜져 있어야 한다). 정지·카운트인 취소는 언제나 */
    canToggle: !busy && (recording || countingIn || isPerforming),
    engineOff: !isPerforming,
    toggle: () => {
      if (recording) void stop()
      else if (countingIn) cancelCountIn()
      else if (countInOn) void startWithCountIn()
      else void start(null)
    },
    /** 녹음 중·카운트인 중·처리 중에는 옵션을 바꿀 수 없다 */
    optionsLocked: recording || countingIn || busy,
    /** 카운트인 설정은 방장에게만 보인다(다른 연주자는 누르면 바로 자기 PC에 녹음) */
    canCountIn: isHost,
    countIn,
    setCountIn,
    countInMaxBars: COUNT_IN_MAX_BARS,
    /** 카운트인을 세는 중(녹음 시작 전) */
    countingIn,
    /** 세는 중이면 "카운트인 2마디 · 92 BPM 4/4" */
    countInLine: countingIn ? `카운트인 ${countIn.bars}마디 · ${tempo.bpm} BPM ${meterLabel(tempo.beats, tempo.beatUnit)}` : null,
    includeMix,
    setIncludeMix,
    format: rec?.format ?? format,
    setFormat,
    /** 녹음 중이면 세션 폴더, 아니면 저장 폴더(확인 전이면 null) */
    folder: rec?.folder ?? folder,
    pickFolder: () => void pickFolder(),
    /** 버림·쓰기 실패, 시작/정지 실패, 폴더 경고 — 있는 것만 */
    warnings: [rec ? recordWarning(rec) : null, error, folderWarning].filter((w): w is string => w !== null),
    /** 정지 뒤 안내("저장됨 · …" / "녹음이 끝났습니다(엔진 정지) · …") */
    notice: recording ? null : notice,
  }
}
