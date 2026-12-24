import type { Part, PolySynth } from 'tone'
import { Midi } from '@tonejs/midi'
import { loadTone, PlayerDisposedError, type ToneModule } from './toneAudio'

export type InstrumentType = 'piano' | 'guitar' | 'drum'

export interface PlayerState {
  isPlaying: boolean
  currentTime: number
  duration: number
  tempo: number
}

/**
 * Tone.js 기반 음악 플레이어
 * - 멜로디 악기: Tone.PolySynth (피아노 / 기타)
 * - 드럼 악기: SynthDrum(handleMidiInput) + MIDI 드럼 맵
 * - 여러 악기를 동시에 선택해 같은 MIDI를 함께 재생 가능
 * - Tone.Transport / Tone.Part 로 스케줄링 유지
 *
 * Tone.js와 드럼 합성기(SynthDrum — Tone의 컨텍스트를 쓴다)는 MIDI를 처음 올릴 때 받는다(toneAudio) —
 * 만들기만 해서는 오디오 컨텍스트를 열지 않는다. 그 전에 고른 악기는 기억했다가 그때 신스를 만든다.
 */
export class MusicPlayer {
  // 개별 멜로디 신스
  private pianoSynth: PolySynth | null = null
  private guitarSynth: PolySynth | null = null

  private tone: ToneModule | null = null
  private drum: typeof import('./SynthDrum') | null = null
  // dispose 뒤에 끝난 받기가 신스를 다시 만들지 않게
  private disposed = false

  private midi: Midi | null = null
  private parts: Part[] = []
  private onProgressCallback?: (progress: number, measure: number) => void
  private progressInterval?: number

  // 현재 활성화된 악기 목록 (여러 개 가능)
  private activeInstruments: InstrumentType[] = ['piano']

  /**
   * Tone.js와 드럼 합성기를 받고(처음 한 번) 고른 악기의 신스를 만든다. Web Audio가 없으면 AudioUnsupportedError
   */
  private async ensureAudio(): Promise<ToneModule> {
    if (!this.tone) {
      const [Tone, drum] = await Promise.all([loadTone(), import('./SynthDrum')])
      if (this.disposed) throw new PlayerDisposedError()
      this.tone = Tone
      this.drum = drum
    }
    this.activeInstruments.forEach(inst => this.ensureInstrumentInitialized(inst))
    return this.tone
  }

  /**
   * 특정 악기용 신스가 준비되어 있는지 확인하고 없으면 생성 (Tone을 받기 전이면 받은 뒤 ensureAudio가 만든다)
   * - 드럼은 SynthDrum(handleMidiInput) 사용하므로 Tone 쪽 신스는 만들지 않음
   */
  private ensureInstrumentInitialized(instrument: InstrumentType) {
    const Tone = this.tone
    if (!Tone) return
    switch (instrument) {
      case 'piano':
        if (!this.pianoSynth) {
          this.pianoSynth = new Tone.PolySynth(Tone.Synth, {
            oscillator: { type: 'sine' },
            envelope: {
              attack: 0.005,
              decay: 0.1,
              sustain: 0.3,
              release: 1
            }
          }).toDestination()
          this.pianoSynth.volume.value = -8
        }
        break

      case 'guitar':
        if (!this.guitarSynth) {
          this.guitarSynth = new Tone.PolySynth(Tone.Synth, {
            oscillator: { type: 'triangle' },
            envelope: {
              attack: 0.01,
              decay: 0.2,
              sustain: 0.5,
              release: 2
            }
          }).toDestination()
          this.guitarSynth.volume.value = -10
        }
        break

      case 'drum':
        // 드럼은 Web Audio 기반 SynthDrum 사용 → Tone 신스 없음
        break
    }
  }

  /**
   * 단일 악기 변경 (기존 API 유지)
   * - 내부적으로는 해당 악기만 포함된 배열을 설정
   */
  setInstrument(instrument: InstrumentType) {
    this.setInstruments([instrument])
  }

  /**
   * 여러 악기를 동시에 활성화
   * - 예: ['piano', 'drum'] → 피아노 + 드럼 동시 재생
   */
  setInstruments(instruments: InstrumentType[]) {
    if (!instruments || instruments.length === 0) {
      // 비어 있으면 최소한 피아노 하나는 유지
      this.activeInstruments = ['piano']
      this.ensureInstrumentInitialized('piano')
    } else {
      this.activeInstruments = Array.from(new Set(instruments))
      this.activeInstruments.forEach(inst => this.ensureInstrumentInitialized(inst))
    }

    console.log('[MusicPlayer] Active instruments:', this.activeInstruments.join(', '))
  }

  /**
   * MIDI 파일 로드
   */
  async loadMidi(midiUrl: string): Promise<void> {
    try {
      console.log(`[MusicPlayer] Loading MIDI: ${midiUrl}`)

      // MIDI 파일 다운로드 및 파싱
      const midiData = await Midi.fromUrl(midiUrl)
      await this.loadMidiData(midiData)
    } catch (error) {
      console.error('[MusicPlayer] Failed to load MIDI:', error)
      throw error
    }
  }

  /**
   * Midi 객체에서 직접 로드
   */
  async loadMidiFromObject(midiData: Midi): Promise<void> {
    try {
      console.log(`[MusicPlayer] Loading MIDI from object`)
      await this.loadMidiData(midiData)
    } catch (error) {
      console.error('[MusicPlayer] Failed to load MIDI from object:', error)
      throw error
    }
  }

  /**
   * MIDI 데이터 로드 (공통 로직)
   */
  private async loadMidiData(midiData: Midi): Promise<void> {
    const Tone = await this.ensureAudio()
    this.midi = midiData

    console.log(`[MusicPlayer] MIDI loaded:`, {
      name: midiData.name,
      duration: midiData.duration,
      tracks: midiData.tracks.length,
      tempo: midiData.header.tempos[0]?.bpm || 120
    })

    // Tone.js Transport 설정
    Tone.Transport.bpm.value = midiData.header.tempos[0]?.bpm || 120

    // 기존 파트 제거
    this.clearParts()

    // 모든 트랙의 노트를 하나의 파트로 결합
    const allNotes: Array<{
      time: number
      note: string
      duration: number
      velocity: number
      midi: number
    }> = []

    midiData.tracks.forEach((track, trackIndex) => {
      console.log(`[MusicPlayer] Track ${trackIndex}: ${track.name}, ${track.notes.length} notes`)

      track.notes.forEach(note => {
        allNotes.push({
          time: note.time,
          note: note.name,
          duration: note.duration,
          velocity: note.velocity,
          midi: note.midi
        })
      })
    })

    // 시간순으로 정렬
    allNotes.sort((a, b) => a.time - b.time)

    console.log(`[MusicPlayer] Total notes: ${allNotes.length}`)

    // Tone.Part 생성
    // - 멜로디 악기: 각 활성 악기에 대해 PolySynth.triggerAttackRelease
    // - 드럼 악기: SynthDrum.handleMidiInput (MIDI 노트 기반)
    if (allNotes.length > 0) {
      type NoteEvent = {
        time: number
        note: string
        duration: number
        velocity: number
        midi: number
      }

      const part = new Tone.Part<NoteEvent>((time, event) => {
        const velocity = event.velocity ?? 0.8

        // 드럼이 선택된 경우: 한 번만 SynthDrum 트리거
        if (this.activeInstruments.includes('drum')) {
          const midiVelocity = Math.round(velocity * 127)
          this.drum?.handleMidiInput(event.midi, midiVelocity)
        }

        // 피아노
        if (this.activeInstruments.includes('piano') && this.pianoSynth) {
          this.pianoSynth.triggerAttackRelease(
            event.note,
            event.duration,
            time,
            velocity
          )
        }

        // 기타
        if (this.activeInstruments.includes('guitar') && this.guitarSynth) {
          this.guitarSynth.triggerAttackRelease(
            event.note,
            event.duration,
            time,
            velocity
          )
        }
      }, allNotes as NoteEvent[])

      part.loop = false
      this.parts.push(part)
    }
  }

  /**
   * 재생 시작. 아직 올린 것이 없으면(받는 중 포함) 시작하지 않고 false — 소리 없이 "재생 중"으로 보이면 안 된다
   */
  async play(): Promise<boolean> {
    const Tone = this.tone
    if (!Tone || this.parts.length === 0) {
      console.warn('[MusicPlayer] No MIDI loaded')
      return false
    }

    // Tone.js 컨텍스트 시작 (사용자 제스처 필요)
    await Tone.start()
    console.log('[MusicPlayer] Audio context started')

    // Transport를 처음부터 시작
    Tone.Transport.position = 0

    // 모든 파트 시작
    this.parts.forEach(part => part.start(0))

    // Transport 시작
    Tone.Transport.start()

    // 진행률 업데이트 시작
    this.startProgressTracking()

    console.log('[MusicPlayer] Playback started')
    return true
  }

  /**
   * 일시정지
   */
  pause() {
    this.tone?.Transport.pause()
    this.stopProgressTracking()
    console.log('[MusicPlayer] Playback paused')
  }

  /**
   * 정지
   */
  stop() {
    // Tone을 받기 전(아무것도 올리지 않음)이면 멈출 것이 없다
    if (this.tone) {
      this.tone.Transport.stop()
      this.tone.Transport.position = 0
    }
    this.stopProgressTracking()
    console.log('[MusicPlayer] Playback stopped')
  }

  /**
   * 템포 변경
   */
  setTempo(bpm: number) {
    // MIDI를 올리면 그 파일의 템포로 시작한다 — 그 전의 값은 쓰이지 않는다
    if (this.tone) this.tone.Transport.bpm.value = bpm
    console.log(`[MusicPlayer] Tempo changed to ${bpm} BPM`)
  }

  /**
   * 현재 재생 상태 가져오기
   */
  getState(): PlayerState {
    const transport = this.tone?.Transport
    return {
      isPlaying: transport?.state === 'started',
      currentTime: transport?.seconds ?? 0,
      duration: this.midi?.duration || 0,
      tempo: transport?.bpm.value ?? 120
    }
  }

  /**
   * 진행률 콜백 등록
   */
  onProgress(callback: (progress: number, measure: number) => void) {
    this.onProgressCallback = callback
  }

  /**
   * 진행률 추적 시작
   */
  private startProgressTracking() {
    this.stopProgressTracking()

    const Tone = this.tone
    if (!Tone) return
    this.progressInterval = window.setInterval(() => {
      if (this.midi && this.onProgressCallback) {
        const progress = Tone.Transport.seconds / this.midi.duration

        // Tone.Transport.position은 "bar:beat:sixteenth" 형식 (예: "0:0:0")
        // 첫 번째 값이 마디 번호 (0부터 시작)
        const position = Tone.Transport.position as string
        const measure = parseInt(position.split(':')[0]) || 0

        this.onProgressCallback(Math.min(progress, 1), measure)

        // 재생 완료 시 자동 정지
        if (progress >= 1) {
          this.stop()
        }
      }
    }, 100) // 100ms마다 업데이트
  }

  /**
   * 진행률 추적 중지
   */
  private stopProgressTracking() {
    if (this.progressInterval) {
      clearInterval(this.progressInterval)
      this.progressInterval = undefined
    }
  }

  /**
   * 기존 파트 제거
   */
  private clearParts() {
    this.parts.forEach(part => part.dispose())
    this.parts = []
  }

  /**
   * 리소스 정리
   */
  dispose() {
    this.disposed = true
    this.stop()
    this.clearParts()

    if (this.pianoSynth) {
      this.pianoSynth.dispose()
      this.pianoSynth = null
    }
    if (this.guitarSynth) {
      this.guitarSynth.dispose()
      this.guitarSynth = null
    }

    console.log('[MusicPlayer] Disposed')
  }
}
