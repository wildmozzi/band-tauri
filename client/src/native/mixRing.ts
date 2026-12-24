/**
 * 관람자 브릿지의 링버퍼와 워크릿 소스(설계 6절, 모아 보기: mixBridge.ts).
 * createMixRing은 순수 로직이다. 워크릿 안에 그대로 넣어 쓰고, 테스트에서도 같은 코드를 쓴다.
 */
import { ENGINE_SAMPLE_RATE } from './engineEnv'

// ============================================================================
// 링버퍼 (워크릿에 문자열로 들어간다: 외부 참조 금지, ES2015 문법만)
// ============================================================================

export interface MixRing {
  push(chunk: Float32Array): void
  pull(left: Float32Array, right: Float32Array): void
  size(): number
  stats(): { underruns: number; trims: number; stretched: number; skipped: number }
  reset(): void
}

/**
 * 스테레오 인터리브 링버퍼.
 * - 시작/언더런 후 prebuffer만큼 찰 때까지 무음
 * - 수위가 highWater를 넘으면 한 번에 target(=prebuffer)까지 오래된 샘플을 버린다(지연 고정 방지)
 * - 수위가 target±drift를 벗어나면 출력 블록마다 1샘플 반복/건너뛰기로 천천히 맞춘다(클럭 드리프트 보정)
 */
export function createMixRing(capacityFrames: number, prebufferFrames: number, highWaterFrames: number, driftFrames: number): MixRing {
  const buf = new Float32Array(capacityFrames * 2)
  let read = 0
  let write = 0
  let size = 0
  let primed = false
  let underruns = 0
  let trims = 0
  let stretched = 0
  let skipped = 0

  function drop(frames: number) {
    const n = Math.min(frames, size)
    read = (read + n) % capacityFrames
    size -= n
  }

  return {
    push: function (chunk: Float32Array) {
      const frames = chunk.length >> 1
      for (let i = 0; i < frames; i++) {
        if (size === capacityFrames) drop(1)
        buf[write * 2] = chunk[i * 2]
        buf[write * 2 + 1] = chunk[i * 2 + 1]
        write = (write + 1) % capacityFrames
        size++
      }
      if (size > highWaterFrames) {
        drop(size - prebufferFrames)
        trims++
      }
    },
    pull: function (left: Float32Array, right: Float32Array) {
      const n = left.length
      if (!primed && size >= prebufferFrames) primed = true
      if (!primed || size < n) {
        if (primed) {
          primed = false
          underruns++
        }
        left.fill(0)
        if (right !== left) right.fill(0)
        return
      }
      // 드리프트 보정: 모자라면 마지막 샘플 1개 반복, 넘치면 1개 건너뛰기
      let consume = n
      if (size < prebufferFrames - driftFrames) {
        consume = n - 1
        stretched++
      } else if (size > prebufferFrames + driftFrames && size > n + 1) {
        consume = n + 1
        skipped++
      }
      // consume개를 n개 출력에 고르게 펼친다 (n-1이면 1샘플 반복, n+1이면 1샘플 건너뜀)
      for (let i = 0; i < n; i++) {
        const idx = (read + Math.floor((i * consume) / n)) % capacityFrames
        left[i] = buf[idx * 2]
        right[i] = buf[idx * 2 + 1]
      }
      read = (read + consume) % capacityFrames
      size -= consume
    },
    size: function () {
      return size
    },
    stats: function () {
      return { underruns: underruns, trims: trims, stretched: stretched, skipped: skipped }
    },
    reset: function () {
      read = 0
      write = 0
      size = 0
      primed = false
    },
  }
}

export const RING_CAPACITY_FRAMES = Math.round(ENGINE_SAMPLE_RATE * 0.2) // 200ms
export const RING_PREBUFFER_FRAMES = Math.round(ENGINE_SAMPLE_RATE * 0.06) // 60ms
export const RING_HIGH_WATER_FRAMES = Math.round(ENGINE_SAMPLE_RATE * 0.12) // 120ms
export const RING_DRIFT_FRAMES = Math.round(ENGINE_SAMPLE_RATE * 0.02) // ±20ms

/** 워크릿 모듈 소스. createMixRing을 식으로 넣어 번들러 이름 변경과 무관하게 동작한다 */
export function buildWorkletSource(): string {
  return `
const createMixRing = (${createMixRing.toString()});
class MixRingProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.ring = createMixRing(o.capacityFrames, o.prebufferFrames, o.highWaterFrames, o.driftFrames);
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d instanceof Float32Array) this.ring.push(d);
      else if (d && d.type === 'reset') this.ring.reset();
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0];
    this.ring.pull(out[0], out[1] || out[0]);
    return true;
  }
}
registerProcessor('mix-ring-processor', MixRingProcessor);
`
}
