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

export type ToneModule = typeof import('tone')

/** Tone.js를 받는다. Web Audio가 없으면 받지 않고 AudioUnsupportedError */
export async function loadTone(): Promise<ToneModule> {
  if (!hasWebAudio()) throw new AudioUnsupportedError()
  return import('tone')
}
