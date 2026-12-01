import { useEffect, useRef, useState } from 'react'
import { useRoomPerform, useRoomEngineStats } from '../state/roomHooks'
import { pickRecordStats } from '../state/engineStatsPicks'
import {
  engineRecordFolder,
  engineRecordPickFolder,
  engineRecordSetTrackNames,
  engineRecordStart,
  engineRecordStop,
  engineErrorMessage,
} from '../../../native/engineApi'
import type { RecordFormat, RecordStats } from '../../../native/engineApi'
import { buildRecordOptions, isRecordFormat, recordStatusLine, recordSummaryLine, recordWarning, trackNameMap } from '../../../native/recordLogic'

const FORMAT_KEY = 'band.recordFormat'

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
 */
export function useEngineRecording(peers: RecordingPeer[], roomTitle: string | null | undefined) {
  const { isPerforming } = useRoomPerform()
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

  const start = async () => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const st = await engineRecordStart(buildRecordOptions({ now: new Date(), roomTitle, includeMix, peers, format }))
      setStarted(st)
      setStoppedFolder(null)
      sentNamesRef.current = namesKey // 시작 옵션에 이미 넣었다
    } catch (e) {
      setError(`녹음을 시작할 수 없습니다: ${engineErrorMessage(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const stop = async () => {
    setBusy(true)
    stoppingRef.current = true
    const folderAtStop = rec?.folder ?? null
    try {
      const s = await engineRecordStop()
      setStoppedFolder(s.folder || folderAtStop)
      setStarted(null)
      setNotice(`${recordSummaryLine(s)} · ${s.folder}`)
      if (s.error) setError(`일부 저장 실패: ${s.error}`)
    } catch (e) {
      setError(`녹음 정지 실패: ${engineErrorMessage(e)}`)
      // 이미 끝났거나(엔진 정지 경합) 실패: 이 세션 폴더의 늦은 폴링은 무시한다
      setStoppedFolder(folderAtStop)
      setStarted(null)
    } finally {
      lastFolderRef.current = null
      stoppingRef.current = false
      setBusy(false)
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
      setFolderWarning(`폴더를 고를 수 없습니다: ${engineErrorMessage(e)}`)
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
    /** 시작할 수 있는가(엔진이 켜져 있어야 한다). 정지는 언제나 */
    canToggle: !busy && (recording || isPerforming),
    engineOff: !isPerforming,
    toggle: () => void (recording ? stop() : start()),
    /** 녹음 중·처리 중에는 옵션을 바꿀 수 없다 */
    optionsLocked: recording || busy,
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
