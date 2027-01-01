// 노래방 화면 미리보기(/dev/shell — 개발 서버와 e2e 빌드에만 있다). 서버·오디오 없이 가짜 값으로 그린다(악보만 진짜 OSMD가 그린다)
import { useRef, useState } from 'react'
import { KaraokeView, type KaraokeTab } from '../components/KaraokeView'
import { MusicRoomView } from '../components/MusicRoomView'
import { VirtualView } from '../components/VirtualView'
import type { KaraokeStatus } from '../karaokeStatus'
import type { StemSeparation } from '../musicApi'
import type { InstrumentType } from '../MusicPlayer'
import { progressAt } from '../musicRoomLogic'
import { ScoreDisplay } from '../ScoreDisplay'
import type { MusicRoomState } from '../useMusicRoom'
import type { ScoreUploadState } from '../useScoreUpload'
import type { VirtualPlayerState } from '../useVirtualPlayer'

/**
 * 음악재생 방의 상태: idle = 처음, picked = 파일을 고름, separating = 분리 중, failed = 분리 실패,
 * loaded = 스템이 올라옴(멈춤), playing = 재생 중
 */
export type PreviewStems = 'idle' | 'picked' | 'separating' | 'failed' | 'loaded' | 'playing'
/** 분리 기록 목록의 상태 */
export type PreviewList = 'ready' | 'empty' | 'loading' | 'error'
/** 가상음악의 상태: none = 처음, midi = MIDI를 올림(악보 없음), sheet = MusicXML을 올림(악보가 보인다) */
export type PreviewScore = 'none' | 'midi' | 'sheet'

/** 띄어쓰기 없는 50자 파일 이름 — 좁은 화면에서 넘치지 않는지 기준 이미지·배치 시험이 본다 */
export const LONG_FILE_NAME = '2026_겨울정기공연_합주녹음_최종본_마스터링전_리허설테이크3_v2.mp3'

const nothing = () => {}
const DURATION = 215
const STEMS = ['vocals', 'drums', 'bass', 'guitar', 'other']

const separation = (id: string, name: string, created: string, expires: string): StemSeparation => ({
  id,
  user_id: 'preview-member',
  original_filename: name,
  original_file_size: 4_200_000,
  vocals_url: 'preview://vocals',
  drums_url: 'preview://drums',
  bass_url: 'preview://bass',
  piano_url: null,
  guitar_url: 'preview://guitar',
  other_url: 'preview://other',
  storage_folder: `preview/${id}`,
  status: 'completed',
  created_at: created,
  expires_at: expires,
})

const HISTORY: StemSeparation[] = [
  separation('s1', LONG_FILE_NAME, '2026-11-28T08:00:00.000Z', '2026-12-28T08:00:00.000Z'),
  separation('s2', '금요일 합주 - 블루스 셔플.mp3', '2026-11-20T08:00:00.000Z', '2026-12-20T08:00:00.000Z'),
  separation('s3', 'jam-session-take2 (1).mp3', '2026-11-02T08:00:00.000Z', '2026-12-02T08:00:00.000Z'),
]

/** 기록이 많을 때(목록이 정해진 높이 안에서 스크롤되는지) — 40개, 이름은 띄어쓰기 없는 긴 것과 짧은 것이 섞인다 */
const LONG_HISTORY: StemSeparation[] = Array.from({ length: 40 }, (_, i) =>
  separation(`long${i + 1}`, i % 2 === 0 ? `${i + 1}_${LONG_FILE_NAME}` : `합주 녹음 ${i + 1}.mp3`, '2026-11-28T08:00:00.000Z', '2026-12-28T08:00:00.000Z'),
)

const STATUS: Record<PreviewStems, KaraokeStatus | null> = {
  idle: null,
  picked: null,
  separating: { kind: 'busy', text: '음원 분리 중... (시간이 걸릴 수 있습니다)' },
  failed: { kind: 'error', text: '오류: 음원 분리 중 오류가 발생했습니다.' },
  loaded: { kind: 'done', text: '음원 분리 완료!' },
  playing: { kind: 'done', text: `"${LONG_FILE_NAME}" 불러오기 완료` },
}

interface MusicRoomPreviewProps {
  stems: PreviewStems
  signedIn: boolean
  historyOpen: boolean
  /** 기록 40개 */
  longHistory?: boolean
  list: PreviewList
}

/** 음악재생 방: 켜기/끄기·볼륨·재생 버튼·재생 위치·기록 여닫기는 화면 안에서만 움직인다(소리·서버 없음) */
function MusicRoomPreview({ stems, signedIn, historyOpen, longHistory, list }: MusicRoomPreviewProps) {
  const hasStems = stems === 'loaded' || stems === 'playing'
  const [open, setOpen] = useState(historyOpen)
  const [currentId, setCurrentId] = useState<string | null>(stems === 'playing' ? 's1' : null)
  const [loaded, setLoaded] = useState(hasStems)
  const [enabled, setEnabled] = useState<Record<string, boolean>>({ bass: false })
  const [volumes, setVolumes] = useState<Record<string, number>>({ drums: 70 })
  const [playing, setPlaying] = useState(stems === 'playing')
  const [paused, setPaused] = useState(false)
  const [progress, setProgress] = useState(stems === 'playing' ? 0.37 : 0)
  const [tempo, setTempo] = useState(1)
  const [pitch, setPitch] = useState(stems === 'playing' ? 2 : 0)
  const [masterVolume, setMasterVolume] = useState(100)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const progressBarRef = useRef<HTMLDivElement>(null)

  const room: MusicRoomState = {
    isLoggedIn: signedIn,
    upload: {
      fileInputRef,
      selectedFile: stems === 'picked' || stems === 'separating' || stems === 'failed' ? new File([], LONG_FILE_NAME) : null,
      status: STATUS[stems],
      isSeparating: stems === 'separating',
      busy: stems === 'separating',
      onFileChange: nothing,
      onSeparate: async () => {},
    },
    history: {
      open,
      loading: list === 'loading',
      error: list === 'error',
      items: list === 'ready' ? (longHistory ? LONG_HISTORY : HISTORY) : [],
      currentId,
      loadingStems: false,
      onToggle: () => setOpen((o) => !o),
      onRefresh: async () => {},
      onLoad: async (s) => {
        setOpen(false)
        setCurrentId(s.id)
        setLoaded(true)
      },
      onDelete: async () => {},
    },
    stems: {
      names: loaded ? STEMS : [],
      enabled,
      volumes,
      onToggle: (name) => setEnabled((prev) => ({ ...prev, [name]: prev[name] === false })),
      onVolumeChange: (name, value) => setVolumes((prev) => ({ ...prev, [name]: value })),
      onDownload: nothing,
      onDownloadAll: nothing,
    },
    transport: {
      progressBarRef,
      isPlaying: playing,
      isPaused: paused,
      progress,
      currentTime: progress * DURATION,
      duration: DURATION,
      isDragging: false,
      tempo,
      pitch,
      masterVolume,
      onPlay: async () => {
        setPlaying(true)
        setPaused(false)
      },
      onPause: () => {
        setPlaying(false)
        setPaused(true)
      },
      onStop: () => {
        setPlaying(false)
        setPaused(false)
        setProgress(0)
      },
      onSeekStart: (e) => {
        if (progressBarRef.current) setProgress(progressAt(e.clientX, progressBarRef.current.getBoundingClientRect()))
      },
      onSeekKey: () => {},
      onSeekKeyEnd: () => {},
      onTempoChange: setTempo,
      onPitchChange: setPitch,
      onMasterVolumeChange: setMasterVolume,
    },
  }
  return <MusicRoomView room={room} />
}

/** 미리보기 악보: 한 줄에 네 마디씩 스무 줄(여러 페이지가 되도록) — MusicXML 글자를 그대로 넘기면 OSMD가 받아 오지 않고 바로 그린다 */
const SAMPLE_SCORE = (() => {
  const pitches = ['C', 'E', 'G', 'E']
  const measures = Array.from({ length: 80 }, (_, i) => {
    const first = i === 0 ? '<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>' : ''
    const system = i > 0 && i % 4 === 0 ? '<print new-system="yes"/>' : ''
    const notes = pitches.map((step) => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>`).join('')
    return `<measure number="${i + 1}">${system}${first}${notes}</measure>`
  }).join('')
  return `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1"><work><work-title>미리보기 악보</work-title></work><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">${measures}</part></score-partwise>`
})()

interface VirtualPreviewProps {
  score: PreviewScore
  uploading: boolean
}

/** 가상음악: 악기·재생 버튼·템포는 화면 안에서만 움직인다. sheet면 미리보기 악보를 진짜로 그린다 */
function VirtualPreview({ score, uploading }: VirtualPreviewProps) {
  const [instruments, setInstruments] = useState<InstrumentType[]>(['piano'])
  const [playing, setPlaying] = useState(false)
  const [paused, setPaused] = useState(false)
  const [tempo, setTempo] = useState(120)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const virtual: VirtualPlayerState = {
    musicXmlUrl: score === 'sheet' ? SAMPLE_SCORE : undefined,
    midiUrl: score === 'none' ? undefined : 'preview://midi',
    currentFileName: score === 'none' ? undefined : score === 'midi' ? '금요일 합주 - 블루스 셔플.mid' : LONG_FILE_NAME.replace('.mp3', '.musicxml'),
    instruments,
    isPlaying: playing,
    isPaused: paused,
    tempo,
    progress: score === 'none' ? 0 : 0.37,
    currentMeasure: 0,
    onUploadSuccess: async () => {},
    onUploadError: nothing,
    onPlay: async () => {
      setPlaying(true)
      setPaused(false)
    },
    onPause: () => {
      setPlaying(false)
      setPaused(true)
    },
    onStop: () => {
      setPlaying(false)
      setPaused(false)
    },
    onToggleInstrument: (inst) =>
      setInstruments((prev) => {
        const next = prev.includes(inst) ? prev.filter((i) => i !== inst) : [...prev, inst]
        return next.length === 0 ? ['piano'] : next
      }),
    onTempoChange: setTempo,
    onScoreError: nothing,
  }
  const upload: ScoreUploadState = {
    fileInputRef,
    selectedFile: uploading ? new File([new Uint8Array(1_572_864)], LONG_FILE_NAME.replace('.mp3', '.musicxml')) : null,
    isUploading: uploading,
    status: uploading ? { kind: 'busy', text: '파일 업로드 중...' } : score === 'none' ? null : { kind: 'done', text: '업로드 성공!' },
    onFileChange: nothing,
    onUpload: async () => {},
    onClear: nothing,
  }
  return (
    <VirtualView
      virtual={virtual}
      upload={upload}
      score={<ScoreDisplay musicXmlUrl={virtual.musicXmlUrl} currentProgress={virtual.progress} currentMeasure={virtual.currentMeasure} onError={virtual.onScoreError} />}
    />
  )
}

export interface KaraokePreviewProps extends MusicRoomPreviewProps, VirtualPreviewProps {
  /** 처음 고른 탭 — 탭은 실제처럼 옮겨진다 */
  tab: KaraokeTab
}

export function KaraokePreview({ tab: initialTab, stems, signedIn, historyOpen, longHistory, list, score, uploading }: KaraokePreviewProps) {
  const [tab, setTab] = useState(initialTab)
  return (
    <KaraokeView tab={tab} onTabChange={setTab}>
      {tab === 'music-room' ? <MusicRoomPreview stems={stems} signedIn={signedIn} historyOpen={historyOpen} longHistory={longHistory} list={list} /> : <VirtualPreview score={score} uploading={uploading} />}
    </KaraokeView>
  )
}
