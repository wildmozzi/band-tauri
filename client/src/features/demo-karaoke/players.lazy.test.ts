// @vitest-environment jsdom
// 플레이어는 만들기만 해서는 Tone.js를 받지 않는다(오디오 컨텍스트를 열지 않는다) — 스템·MIDI를 올릴 때 받고, 그 전에 정한 값은 그때 반영한다.
// Web Audio가 없으면 받지 않고 AudioUnsupportedError (P2-41 ①②)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const tone = vi.hoisted(() => ({ loaded: 0, gains: [] as { value: number; disposed: boolean }[], synths: [] as string[], bpm: { value: 0 } }))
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
    start: async () => {},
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
import { AUDIO_UNSUPPORTED_MESSAGE, AudioUnsupportedError, hasWebAudio } from './toneAudio'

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
    await expect(loading).rejects.toThrow('Player disposed')
    expect(tone.gains).toHaveLength(0)
  })

  it('MIDI를 올릴 때 Tone.js를 받고, 그 전에 고른 악기의 신스를 만든다', async () => {
    const player = new MusicPlayer()
    player.setInstruments(['piano', 'guitar', 'drum'])
    expect(tone.synths).toEqual([])

    await player.loadMidiFromObject(midi())
    expect(tone.synths).toEqual(['sine', 'triangle'])
    expect(tone.bpm.value).toBe(120)
    player.setTempo(90)
    expect(tone.bpm.value).toBe(90)
    player.dispose()
  })
})
