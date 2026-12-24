/**
 * 노래방의 소리 엔진(Tone.js)을 처음 소리가 필요할 때 받는다 (P2-41 ①②).
 *
 * Tone.js는 import되는 순간 AudioContext와 시계용 Worker를 만든다(모듈 최상위의 getContext()). 화면과 같은 묶음에 두면
 * - Web Audio가 없는 브라우저(Windows용 Playwright WebKit 등)에서는 가짜 컨텍스트로 떨어져, 플레이어를 만들 때
 *   `param must be an AudioParam`으로 화면 전체가 멈췄고
 * - 소리를 쓰지 않는 화면(미리보기, 아직 아무것도 올리지 않은 노래방)도 열자마자 오디오 장치를 열었다.
 * 그래서 플레이어(MultiTrackPlayer·MusicPlayer)는 Tone을 정적으로 import하지 않고(타입만), 스템·MIDI를 올릴 때 여기로 받는다.
 */
export const AUDIO_UNSUPPORTED_MESSAGE = '이 브라우저에서는 소리를 재생할 수 없습니다(Web Audio 미지원). 다른 브라우저에서 열어 주세요.'

/** Web Audio가 없어 플레이어를 만들 수 없다 — 안내 글이 그대로 message다 */
export class AudioUnsupportedError extends Error {
  constructor() {
    super(AUDIO_UNSUPPORTED_MESSAGE)
    this.name = 'AudioUnsupportedError'
  }
}

/** Tone.js가 진짜 컨텍스트를 만들 수 있는가(Tone의 판단과 같다: AudioContext 또는 webkitAudioContext) */
export const hasWebAudio = (): boolean => typeof window !== 'undefined' && ('AudioContext' in window || 'webkitAudioContext' in window)

/** 받는 동안 플레이어가 정리됐다(화면·탭을 떠남, 다른 곡을 고름) — 실패가 아니다. 훅은 알리지 않고 조용히 끝낸다 */
export class PlayerDisposedError extends Error {
  constructor() {
    super('Player disposed')
    this.name = 'PlayerDisposedError'
  }
}

export type ToneModule = typeof import('tone')

let loaded: ToneModule | null = null
let loading: Promise<ToneModule> | null = null

/** Tone.js를 받는다(한 번 — 실패하면 다음 호출이 다시 받는다). Web Audio가 없으면 받지 않고 AudioUnsupportedError */
export function loadTone(): Promise<ToneModule> {
  if (!hasWebAudio()) return Promise.reject(new AudioUnsupportedError())
  loading ??= import('tone').then(
    (tone) => (loaded = tone),
    (error) => {
      loading = null
      throw error
    },
  )
  return loading
}

/**
 * 곧 소리를 쓸 것 같을 때(파일을 고름, 분리 기록을 엶) Tone.js를 미리 받아 둔다 — 그 뒤의 누르기(불러오기·분리)가
 * 누르는 그 순간에 오디오 컨텍스트를 깨울 수 있게(startAudioInGesture). 실패는 조용히 넘긴다(쓸 때 다시 받는다).
 */
export function preloadTone(): void {
  if (hasWebAudio()) void loadTone().catch(() => {})
}

/**
 * 사용자의 누르기 안에서 **기다림 없이** 부른다: Tone.js를 받아 두었으면 오디오 컨텍스트 재개를 시작한다(끝나기를 기다리지 않는다).
 * Safari는 사용자 동작 밖에서 부른 resume()을 끝내지 않는다 — 누른 뒤 무엇이든 await한 다음에 Tone.start()를 기다리면
 * 불러오기가 "불러오는 중"에서 멈출 수 있다(#358 리뷰 M1). 아직 받지 못했으면 false — 그때는 재생 버튼의 누르기가 깨운다
 * (play()는 누르기 안에서 start()를 부른다).
 */
export function startAudioInGesture(): boolean {
  if (!loaded) return false
  void loaded.start().catch(() => {})
  return true
}

/** 시험용: 받아 둔 Tone.js를 잊는다 */
export function resetToneForTest(): void {
  loaded = null
  loading = null
}
