// @vitest-environment jsdom
// 플레이어는 만들기만 해서는 Tone.js를 받지 않는다(오디오 컨텍스트를 열지 않는다) — 스템·MIDI를 올릴 때 받고, 그 전에 정한 값은 그때 반영한다.
// Web Audio가 없으면 받지 않고 AudioUnsupportedError (P2-41 ①②)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const tone = vi.hoisted(() => ({
  loaded: 0,
  gains: [] as { value: number; disposed: boolean }[],
  synths: [] as string[],
  bpm: { value: 0 },
  /** Tone.start() — 기본은 바로 끝난다. Safari의 누르기 밖 재개처럼 끝나지 않게도 바꾼다 */
  start: vi.fn(async () => {}),
}))
vi.mock('tone', () => {
  tone.loaded += 1
  class Gain {
    gain: { value: number }
    state: { value: number; disposed: boolean }
    constructor(value: number) {
      this.gain = { value }
      this.state = { value, disposed: false }
      tone.gains.push(this.state)
    }
    toDestination() { return this }
    connect() { return this }
    disconnect() { return this }
    dispose() { this.state.disposed = true }
  }
  class ToneAudioBuffer {
    duration = 0
    set(buffer: { duration: number }) { this.duration = buffer.duration }
    dispose() {}
  }
  class PolySynth {
    volume = { value: 0 }
    constructor(_voice: unknown, options: { oscillator: { type: string } }) { tone.synths.push(options.oscillator.type) }
    toDestination() { return this }
    dispose() {}
  }
  class Part {
    loop = true
    start() {}
    dispose() {}
  }
  return {
    Gain,
    ToneAudioBuffer,
    PolySynth,
    Part,
    Synth: class {},
    start: () => tone.start(),
    now: () => 0,
    getContext: () => ({ rawContext: {} }),
    Transport: { bpm: tone.bpm, stop() {}, pause() {}, start() {}, position: 0, seconds: 0, state: 'stopped' },
  }
})
vi.mock('./SynthDrum', () => ({ handleMidiInput: vi.fn() }))
vi.mock('./stemAudio', () => ({ fetchAndDecodeStem: vi.fn(async () => ({ duration: 12 })) }))

import { Midi } from '@tonejs/midi'
import { MultiTrackPlayer } from './MultiTrackPlayer'
import { MusicPlayer } from './MusicPlayer'
import { AUDIO_UNSUPPORTED_MESSAGE, AudioUnsupportedError, hasWebAudio, loadTone, PlayerDisposedError, preloadTone, resetToneForTest, startAudioInGesture } from './toneAudio'

const midi = () => {
  const m = new Midi()
  m.addTrack().addNote({ midi: 60, time: 0, duration: 0.5 })
  return m
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetToneForTest()
  tone.start.mockReset()
  tone.start.mockImplementation(async () => {})
  tone.gains.length = 0
  tone.synths.length = 0
})

describe('Web Audio가 없는 브라우저 (jsdom·Windows용 Playwright WebKit)', () => {
  it('플레이어를 만들고 조작해도 Tone.js를 받지 않고 오류도 없다', () => {
    expect(hasWebAudio()).toBe(false)
    const stems = new MultiTrackPlayer()
    stems.setMasterVolume(0.4)
    stems.setTempo(1.5)
    stems.setPitch(2)
    stems.toggleStem('vocals')
    stems.stop()
    stems.pause()
    expect(stems.getState()).toMatchObject({ isPlaying: false, duration: 0, tempo: 1.5, pitch: 2 })
    stems.dispose()

    const virtual = new MusicPlayer()
    virtual.setInstruments(['piano', 'guitar', 'drum'])
    virtual.setTempo(140)
    virtual.pause()
    virtual.stop()
    expect(virtual.getState()).toEqual({ isPlaying: false, currentTime: 0, duration: 0, tempo: 120 })
    virtual.dispose()

    expect(tone.loaded).toBe(0)
  })

  it('스템·MIDI를 올리면 Tone.js를 받지 않고 "소리를 재생할 수 없습니다"로 거절한다', async () => {
    await expect(new MultiTrackPlayer().loadStems({ vocals: 'https://stems.test/v.ogg' })).rejects.toBeInstanceOf(AudioUnsupportedError)
    await expect(new MusicPlayer().loadMidiFromObject(midi())).rejects.toThrow(AUDIO_UNSUPPORTED_MESSAGE)
    expect(tone.loaded).toBe(0)
  })
})

describe('Web Audio가 있는 브라우저', () => {
  beforeEach(() => vi.stubGlobal('AudioContext', class {}))

  it('스템을 올릴 때 Tone.js를 받고, 그 전에 정한 마스터 볼륨으로 시작한다. 정리하면 노드를 버린다', async () => {
    const player = new MultiTrackPlayer()
    player.setMasterVolume(0.4)
    expect(tone.gains).toHaveLength(0)

    await player.loadStems({ vocals: 'https://stems.test/v.ogg', drums: 'https://stems.test/d.ogg' })
    expect(tone.loaded).toBe(1)
    // 받아 두지 않았으면 올리는 동안에는 컨텍스트를 깨우지 않는다(누르기 밖이다) — 재생 버튼의 누르기가 깨운다
    expect(tone.start).not.toHaveBeenCalled()
    // 마스터 + 스템 둘
    expect(tone.gains.map((g) => g.value)).toEqual([0.4, 1, 1])
    expect(player.getState().duration).toBe(12)
    expect(player.getLoadedStems()).toEqual(['vocals', 'drums'])

    player.dispose()
    expect(tone.gains.every((g) => g.disposed)).toBe(true)
  })

  it('받는 동안 정리된 플레이어는 노드를 만들지 않는다 (화면을 떠남·다른 곡을 고름)', async () => {
    const player = new MultiTrackPlayer()
    const loading = player.loadStems({ vocals: 'https://stems.test/v.ogg' })
    player.dispose()
    await expect(loading).rejects.toBeInstanceOf(PlayerDisposedError)
    expect(tone.gains).toHaveLength(0)
  })

  it('디코딩하는 동안 정리된 플레이어도 PlayerDisposedError로 끝난다(올린 것이 없다)', async () => {
    await loadTone()
    const player = new MultiTrackPlayer()
    const loading = player.loadStems({ vocals: 'https://stems.test/v.ogg' })
    // Tone은 받아 두었으니 지금은 스템을 받는 중이다
    await Promise.resolve()
    player.dispose()
    await expect(loading).rejects.toBeInstanceOf(PlayerDisposedError)
    expect(player.getLoadedStems()).toEqual([])
  })

  it('M1: Tone을 받아 두었으면 loadStems는 첫 await 전에(부른 그 자리에서) 컨텍스트 재개를 시작하고, 재개가 끝나지 않아도(Safari의 누르기 밖) 올리기를 끝낸다', async () => {
    preloadTone()
    await loadTone()
    // 끝나지 않는 재개
    tone.start.mockImplementation(() => new Promise<void>(() => {}))
    const player = new MultiTrackPlayer()

    const loading = player.loadStems({ vocals: 'https://stems.test/v.ogg' })
    // 여기까지 await가 없다 — 누르기 안에서 불렸다
    expect(tone.start).toHaveBeenCalledTimes(1)

    await loading
    expect(player.getLoadedStems()).toEqual(['vocals'])
    // 올리는 동안 다시 부르거나 기다리지 않는다
    expect(tone.start).toHaveBeenCalledTimes(1)
  })

  it('M1: startAudioInGesture는 받아 두기 전에는 false(아무것도 하지 않음), 받은 뒤에는 그 자리에서 재개를 시작한다. 재개가 거절돼도 던지지 않는다', async () => {
    expect(startAudioInGesture()).toBe(false)
    expect(tone.start).not.toHaveBeenCalled()
    await loadTone()
    tone.start.mockRejectedValueOnce(new Error('not allowed'))
    expect(startAudioInGesture()).toBe(true)
    expect(tone.start).toHaveBeenCalledTimes(1)
    await Promise.resolve()
  })

  it('M1: 재생은 누른 그 자리에서(첫 await 전에) 컨텍스트 재개를 부른다', async () => {
    const player = new MultiTrackPlayer()
    await player.loadStems({ vocals: 'https://stems.test/v.ogg' })
    expect(tone.start).not.toHaveBeenCalled()
    const playing = player.play()
    expect(tone.start).toHaveBeenCalledTimes(1)
    await playing.catch(() => {})
    player.dispose()
  })

  it('MIDI를 올릴 때 Tone.js를 받고, 그 전에 고른 악기의 신스를 만든다', async () => {
    const player = new MusicPlayer()
    player.setInstruments(['piano', 'guitar', 'drum'])
    expect(tone.synths).toEqual([])

    // 올리기 전의 재생은 시작하지 않는다(false) — 소리 없이 "재생 중"이 되지 않게
    expect(await player.play()).toBe(false)
    expect(tone.start).not.toHaveBeenCalled()

    await player.loadMidiFromObject(midi())
    expect(tone.synths).toEqual(['sine', 'triangle'])
    expect(tone.bpm.value).toBe(120)
    player.setTempo(90)
    expect(tone.bpm.value).toBe(90)
    player.dispose()
  })
})
