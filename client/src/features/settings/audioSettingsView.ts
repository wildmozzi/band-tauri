/**
 * 오디오 설정 화면(components/*)의 표시·입력 계산 — UI와 분리한 순수 함수 (P3-2 ③-4, vitest로 검증).
 */
import type { CodecKind, EngineConfig, EngineStats, FrameMs, PCoreMode, PeerStats, ThreadPolicyConfig, ThreadPolicyResult } from '../../native/engineApi'
import { isPayloadAllowed, pCoreModeOf } from '../../native/engineConfig'

/** 레벨 막대가 이 값(0~1)을 넘으면 넘침(클립) 색으로 그린다 */
export const LEVEL_CLIP_AT = 0.9

/** 입력 장치 채널 수(모르면 2, 최소 1)만큼 0부터의 채널 번호 */
export function inputChannelOptions(deviceChannels: number | undefined): number[] {
  const n = Math.max(1, deviceChannels ?? 2)
  return Array.from({ length: n }, (_, i) => i)
}

export type PayloadPatch = { codec?: CodecKind; channels?: 1 | 2; frameMs?: FrameMs }

/** 지금 설정에서 코덱·채널·프레임 중 하나를 바꿨을 때 패킷이 한도 안인지 */
export function payloadAllowed(config: Pick<EngineConfig, 'codec' | 'channels' | 'frameMs' | 'opusBitrate'>, patch: PayloadPatch): boolean {
  return isPayloadAllowed(patch.codec ?? config.codec, patch.channels ?? config.channels, patch.frameMs ?? config.frameMs, config.opusBitrate)
}

/** 채널 선택 값 → 1 또는 2 (2가 아니면 모노) */
export function parseChannels(raw: string): 1 | 2 {
  return Number(raw) === 2 ? 2 : 1
}

/** 스테레오 입력 채널: 왼쪽만 바꾼다(오른쪽이 없으면 1) */
export function withLeftInputChannel(current: EngineConfig['inputChannels'], left: number): [number, number] {
  return [left, current[1] ?? 1]
}

/** 스테레오 입력 채널: 오른쪽만 바꾼다 */
export function withRightInputChannel(current: EngineConfig['inputChannels'], right: number): [number, number] {
  return [current[0], right]
}

/** 피어 통계 줄 라벨: 피어 id 앞 8자 */
export function peerLabel(peer: Pick<PeerStats, 'peerId'>): string {
  return peer.peerId.slice(0, 8)
}

/** 테스트 모니터 로컬 처리 지연 표시 */
export function formatTestLatency(ms: number | undefined): string {
  return ms !== undefined ? `${ms.toFixed(1)}ms` : '--'
}

/** 테스트 모니터 장치 표시: "48kHz · 버퍼 128" */
export function formatTestDevice(sampleRate: number, deviceBuffer: number): string {
  return `${sampleRate / 1000}kHz · 버퍼 ${deviceBuffer}`
}

/**
 * 장치 버퍼·네트워크 프레임 조합 안내(P2-17d ③). 2.5ms 프레임은 장치 버퍼 64 이하에서 효과가 크다: 내 입력 콜백이 버퍼 단위로
 * 프레임을 몰아 보내므로, 버퍼가 프레임(120샘플)보다 크면 상대 쪽 지터 버퍼가 그 몰림(≈ 버퍼 길이)만큼 더 기다린다
 * (시뮬레이션: 망 지터 0에서도 입력 128 → 지터 추정 약 2.7ms, 64 → 1.5ms). 안내만 하고 값은 바꾸지 않는다.
 * `inputRates`: 입력 장치가 지원하는 레이트(엔진은 48kHz를 우선하고 없으면 다른 레이트로 열어 리샘플한다) — 버퍼 ms를 그
 * 레이트로 계산한다(#196 리뷰 L4, 44.1k에서 128 = 2.9ms). ASIO는 버퍼가 드라이버 범위 밖이면 드라이버 기본값(제어판)을 쓰므로
 * 제어판도 확인하라고 덧붙인다.
 */
export function bufferFrameHint(
  config: Pick<EngineConfig, 'bufferSize' | 'frameMs' | 'inputDriver'>,
  inputRates?: readonly number[],
): string | null {
  if (config.frameMs !== 2.5 || config.bufferSize <= 64) return null
  const rate = !inputRates || inputRates.length === 0 || inputRates.includes(48_000) ? 48_000 : inputRates[0]
  const ms = ((config.bufferSize * 1000) / rate).toFixed(1)
  const asio = config.inputDriver === 'asio' ? ' ASIO는 드라이버 제어판의 버퍼 크기가 우선할 수 있으니 제어판에서도 64로 맞추세요.' : ''
  return `2.5ms 프레임은 장치 버퍼 64 이하에서 효과가 큽니다. 버퍼 ${config.bufferSize}이면 패킷이 ${ms}ms 단위로 몰려 나가 상대 쪽 지터 버퍼가 그만큼 더 기다리므로, 지연을 줄이려면 버퍼를 64로 낮추세요(끊기면 다시 올리세요).${asio}`
}

/** 장치가 48kHz로 열리는가: 지원 레이트에 48k가 있으면(엔진이 48k를 우선 연다). 모르면(목록 없음) null */
function opensAt48k(rates: readonly number[] | undefined): boolean | null {
  if (!rates || rates.length === 0) return null
  return rates.includes(48_000)
}

/**
 * 엔진 스레드 코어 배치 정책 토글(P1-21, 오디오 설정 "고급"). 설명은 효과 한 줄 + 주의 한 줄.
 * 절전 끄기(HighQoS)는 **기본 켬**(P1-21 3단계, 사용자 결정 2026-11-21) 토글이고, P 코어 정책은 실험 옵션(기본 끔, `experimental`)인
 * 선택 상자다 — 선택지와 방식별 설명은 아래 `P_CORE_MODE_OPTIONS`, 여기 `effect`·`caution`은 공통 안내.
 * 근거·한계: docs/overhaul/core-placement-2026-11-20.md, core-placement-2026-11-24.md
 */
export const THREAD_POLICY_OPTIONS = [
  {
    key: 'highQos',
    label: '엔진 스레드 전원 조절 끄기',
    experimental: false,
    effect: '효과: 기본으로 켜져 있습니다. Windows가 엔진 스레드를 절전 쪽(느린 코어·낮은 속도)으로 미는 일을 줄여 처리 여유가 늡니다.',
    caution: '주의: 전력 소모와 발열이 조금 늘 수 있습니다(배터리 사용 시간은 측정하지 않았습니다). 배터리를 아끼려면 끌 수 있습니다.',
  },
  {
    // 키 이름은 옛 계약 필드(`preferPCores` = 고정)에서 왔다. 지금은 P 코어 정책(끔·고정·선호·조건부 고정) 전체를 가리키는
    // 선택 상자이고, 값은 `pCoreModeOf`/`withPCoreMode`로 읽고 쓴다(끔·고정은 옛 저장 모양 그대로 — #245 재리뷰 L5).
    key: 'preferPCores',
    label: '엔진 스레드를 고성능 코어에 두기',
    experimental: true,
    effect: '효과: 엔진 스레드가 고성능(P) 코어에서 돌면 처리 여유가 늡니다(고정 방식은 측정 기계에서 엔진 CPU가 약 20% 줄었습니다).',
    caution:
      '주의: 방식마다 다릅니다(아래 설명). 고정은 그 코어들이 바쁘면 다른 코어로 넘어가지 못해 끊김이 늘 수 있습니다. 하이브리드 CPU가 아니거나 고성능 코어가 4개 미만이면 어느 방식도 적용되지 않습니다.',
  },
] as const

/**
 * P 코어 정책 선택지(오디오 설정 "고급", 실험 옵션 — P1-21 3단계 ②). 근거·한계: docs/overhaul/core-placement-2026-11-24.md.
 * 기본값은 교차 측정 뒤에 정한다 — 지금은 끔.
 */
export const P_CORE_MODE_OPTIONS: { id: PCoreMode; label: string; desc: string }[] = [
  { id: 'off', label: '끔 (Windows가 고름)', desc: 'Windows가 엔진 스레드를 둘 코어를 고릅니다(기본).' },
  {
    id: 'pin',
    label: '고정 — 고성능 코어에만 묶어 두기',
    desc: '엔진 스레드가 고성능(P) 코어에서만 돕니다. 주의: 그 코어들이 다른 오디오 프로그램(DAW 등)으로 바쁘면 다른 코어로 넘어가지 못해 끊김이 늘 수 있습니다.',
  },
  {
    id: 'prefer',
    label: '선호 — 고성능 코어를 먼저 쓰도록 알리기',
    desc: 'Windows에 선호 코어를 알려 줄 뿐입니다. 그 코어가 바쁘면 다른 코어로 옮겨집니다(효과가 작을 수 있습니다).',
  },
  {
    id: 'adaptive',
    label: '조건부 고정 — 묶어 두되 끊김이 늘면 풀기',
    desc: '고정처럼 묶어 두고, 끊김이나 처리 지연이 늘면 자동으로 풀었다가 안정되면 다시 묶습니다.',
  },
]

export type ThreadPolicyOptionKey = (typeof THREAD_POLICY_OPTIONS)[number]['key']

export interface ThreadPolicyStatus {
  text: string
  /** ok = 적용됨, warn = 켰지만 이 PC에서 적용되지 않음, info = 재시작·확인 중 안내 */
  tone: 'ok' | 'warn' | 'info'
}

/**
 * 스레드 정책 토글 옆 한 줄(#245 재리뷰 L2): 켠 옵션이 실제로 적용됐는지.
 * - `enabled`: 저장된 토글 값. `windows`: 이 PC가 Windows인지(모르면 null).
 * - `live`: 엔진이 돌고 있으면 그 엔진의 통계(첫 응답 전이면 `stats: null`), 꺼져 있으면 null.
 * - `startedWith`: 돌고 있는 엔진을 시작할 때 넘긴 이 항목의 값(모르면 null/생략).
 * 엔진은 시작 때 한 번 정책을 걸므로, 실행 중 결과가 토글과 다르면 "다시 시작하면" 안내를 보인다.
 * 단 시작할 때 넘긴 값과 실행 결과가 다르면 환경변수 `BAND_THREAD_POLICY`가 설정을 덮은 것이다(엔진 resolve_policy:
 * 유효한 환경변수가 설정보다 우선) — 다시 시작해도 그대로이므로 그렇게 알린다(#249 리뷰 Low-1).
 * - `modes`(P 코어 정책만): `want` = 지금 설정의 방식, `started` = 돌고 있는 엔진을 시작할 때 넘긴 방식(모르면 null).
 *   엔진이 실제로 건 방식(`threadPolicy.pCoreMode`)과 견줘 "다시 시작하면 바뀝니다"·환경변수 안내를 낸다.
 * 꺼 둔 옵션이고 엔진도 꺼진 상태는 null(표시 없음).
 * 절전 끄기(`highQos`)는 기본 켬이라, 걸 수 없는 PC(비Windows·API가 없는 Windows)에서는 사용자가 고르지 않았는데도 "적용되지
 * 않음"이 보인다 — 경고(`warn`)가 아니라 안내(`info`)로 낸다(엔진도 조용히 기본 스케줄링으로 돈다).
 */
export function threadPolicyStatus(
  key: ThreadPolicyOptionKey,
  enabled: boolean,
  windows: boolean | null,
  live: { stats: Pick<EngineStats, 'threadPolicy'> | null } | null,
  startedWith: boolean | null = null,
  modes: { want: PCoreMode; started: PCoreMode | null } | null = null,
): ThreadPolicyStatus | null {
  const NOT_HERE = '이 PC에서는 적용되지 않음: '
  // 기본 켬인 항목이 적용되지 않는 것은 경고가 아니다
  const notHereTone = key === 'highQos' ? 'info' : 'warn'
  if (!live) {
    if (!enabled) return null
    if (windows === false) return { text: `${NOT_HERE}Windows 전용입니다.`, tone: notHereTone }
    return { text: '엔진을 시작하면 적용됩니다(연주 또는 테스트 모니터).', tone: 'info' }
  }
  if (!live.stats) return enabled ? { text: '적용 결과를 확인하는 중입니다.', tone: 'info' } : null
  const tp = live.stats.threadPolicy
  if (!tp) {
    // 실행 중인데 결과가 없음 = 비Windows(엔진이 정책을 다루지 않음)
    return enabled ? { text: `${NOT_HERE}Windows 전용입니다.`, tone: notHereTone } : null
  }
  const field = key === 'highQos' ? 'highQos' : 'pCores'
  const results: ThreadPolicyResult[] = [tp.worker[field]]
  if (tp.netRecv) results.push(tp.netRecv[field])
  const has = (r: ThreadPolicyResult) => results.includes(r)
  if (has('pending')) return { text: '적용하는 중입니다.', tone: 'info' }
  // 조건부 고정이 풀어 둔 상태도 "걸려 있는" 것으로 본다(엔진이 관리 중)
  const active = has('applied') || has('released')
  // 엔진이 이 항목을 걸려고 했는지(적용·실패·건너뜀·풀림). 시작 때 넘긴 값과 다르면 환경변수가 덮었다
  const attempted = !results.every((r) => r === 'off')
  // 엔진이 실제로 건 P 코어 방식(옛 엔진은 모른다 → 고정)
  const running: PCoreMode | null = key === 'preferPCores' && attempted ? (tp.pCoreMode ?? 'pin') : null
  const modeLabel = (m: PCoreMode) => ({ off: '끔', pin: '고정', prefer: '선호', adaptive: '조건부 고정' })[m]
  const overriddenMode = running !== null && modes?.started != null && modes.started !== 'off' && running !== modes.started
  if ((startedWith !== null && attempted !== startedWith) || overriddenMode) {
    const now = overriddenMode
      ? `"${modeLabel(running)}" 방식으로 걸려 있습니다`
      : attempted
        ? active
          ? '켜져 있습니다'
          : '켜려 했지만 적용되지 않았습니다'
        : '꺼져 있습니다'
    return {
      text: `환경변수 BAND_THREAD_POLICY가 이 설정보다 우선합니다 — 지금 엔진에는 ${now}. 다시 시작해도 환경변수를 지우기 전에는 이 토글이 적용되지 않습니다.`,
      tone: 'warn',
    }
  }
  if (results.every((r) => r === 'off')) {
    return enabled
      ? { text: '지금 엔진에는 꺼져 있습니다 — 연주(또는 테스트 모니터)를 다시 시작하면 적용됩니다.', tone: 'info' }
      : null
  }
  if (!enabled) {
    // 실제로 걸린 스레드가 없으면(건너뜀·실패만) 꺼진 것과 같다 — "켜져 있습니다"라고 하지 않는다(#249 리뷰 N1)
    return active ? { text: '지금 엔진에는 켜져 있습니다 — 다시 시작하면 꺼집니다.', tone: 'info' } : null
  }
  if (running !== null && modes && modes.want !== 'off' && running !== modes.want) {
    // 실행 중에 방식만 바꿨다(고정 ↔ 선호 ↔ 조건부 고정)
    return {
      text: `지금 엔진에는 "${modeLabel(running)}" 방식으로 걸려 있습니다 — 연주(또는 테스트 모니터)를 다시 시작하면 "${modeLabel(modes.want)}"(으)로 바뀝니다.`,
      tone: 'info',
    }
  }
  if (has('skipped')) {
    return { text: `${NOT_HERE}하이브리드 CPU가 아니거나 쓸 수 있는 고성능 코어가 4개 미만입니다.`, tone: 'warn' }
  }
  if (has('failed')) {
    const partial = has('applied') ? '일부 엔진 스레드에만 적용됨: ' : NOT_HERE
    return { text: `${partial}Windows 설정 호출이 실패해 기본 스케줄링으로 돕니다.`, tone: has('applied') ? 'warn' : notHereTone }
  }
  if (key === 'highQos') return { text: '적용됨 — 엔진 스레드의 전원 조절(EcoQoS)이 꺼져 있습니다.', tone: 'ok' }
  if (has('released')) {
    const a = tp.adaptive
    const count = a ? ` (이번 연주에서 ${a.releases}번 풀고 ${a.rebinds}번 다시 묶음)` : ''
    return { text: `지금은 풀려 있습니다 — 끊김이나 처리 지연이 늘어 고성능 코어 묶기를 잠시 풀었습니다. 안정되면 다시 묶습니다${count}.`, tone: 'info' }
  }
  if (running === 'prefer') return { text: '적용됨 — 고성능 코어를 선호 코어로 알렸습니다(바쁘면 Windows가 다른 코어로 옮깁니다).', tone: 'ok' }
  if (running === 'adaptive') {
    const a = tp.adaptive
    const count = a && a.releases > 0 ? ` 이번 연주에서 ${a.releases}번 풀었다가 다시 묶었습니다.` : ''
    return { text: `적용됨 — 엔진 스레드를 고성능 코어 집합에 묶어 두었습니다(끊김이 늘면 자동으로 풉니다).${count}`, tone: 'ok' }
  }
  return { text: '적용됨 — 엔진 스레드가 고성능 코어 집합 안에서만 돕니다.', tone: 'ok' }
}

/** "고급" 절의 한 줄: 설정 값과 지금 엔진에 적용된 결과 */
export interface ThreadPolicyRow {
  option: (typeof THREAD_POLICY_OPTIONS)[number]
  /** 입력·상태 줄·설명 id의 앞부분(`thread-policy-highQos`) */
  id: string
  /** P 코어 정책의 지금 방식(절전 끄기 줄에서는 쓰지 않는다) */
  mode: PCoreMode
  status: ThreadPolicyStatus | null
}

/**
 * "고급" 절의 줄들. `live`는 엔진이 돌고 있을 때 그 엔진의 통계(테스트 모니터 또는 합주, 첫 응답 전이면 `stats: null`), 꺼져 있으면 null.
 * `started`는 돌고 있는 엔진을 시작할 때 넘긴 정책 — 환경변수 BAND_THREAD_POLICY가 덮었는지 판단한다(#249 리뷰 Low-1). 모르면 null.
 */
export function threadPolicyRows(
  policy: ThreadPolicyConfig,
  windows: boolean | null,
  live: { stats: Pick<EngineStats, 'threadPolicy'> | null } | null,
  started: ThreadPolicyConfig | null,
): ThreadPolicyRow[] {
  const mode = pCoreModeOf(policy)
  const startedMode = live && started ? pCoreModeOf(started) : null
  return THREAD_POLICY_OPTIONS.map((option) => {
    const isMode = option.key === 'preferPCores'
    const enabled = isMode ? mode !== 'off' : policy.highQos
    const startedWith = live && started ? (isMode ? startedMode !== 'off' : started.highQos) : null
    const status = threadPolicyStatus(option.key, enabled, windows, live, startedWith, isMode ? { want: mode, started: startedMode } : null)
    return { option, id: `thread-policy-${option.key}`, mode, status }
  })
}

/** 측정 결과를 저장할 파일 이름: "loopback-2026-11-10-12-00-00.txt" */
export function measureFileName(kind: 'loopback' | 'echo', measuredAt: string): string {
  return `${kind}-${measuredAt.slice(0, 19).replace(/[:T]/g, '-')}.txt`
}

/** 이 PC가 Windows인지(WebView2의 UA에 "Windows"가 들어 있다). 알 수 없으면 null */
export function isWindowsUserAgent(ua: string | undefined): boolean | null {
  if (!ua) return null
  return /Windows/i.test(ua)
}

/**
 * 리샘플러 품질 안내(P2-17e). 입·출력 장치가 모두 48kHz로 열리면 리샘플러가 돌지 않아 설정 영향이 없다고 알린다.
 * 아니면 실제로 쓰일 품질(auto면 풀어서)과 맞교환을 알린다. 장치 레이트를 모르면 일반 설명.
 */
export function resampleQualityHint(
  resolved: 'lowLatency' | 'highQuality',
  auto: boolean,
  inputRates?: readonly number[],
  outputRates?: readonly number[],
  frameMs?: number,
): string {
  const inOk = opensAt48k(inputRates)
  const outOk = opensAt48k(outputRates)
  if (inOk === true && outOk === true) {
    return '지금 장치는 48kHz로 열려 리샘플러가 돌지 않습니다 — 이 설정은 영향이 없습니다.'
  }
  const now = auto ? `자동: 지금 프리셋에서는 ${resolved === 'lowLatency' ? '저지연' : '고음질'}. ` : ''
  const where = inOk === false || outOk === false
    ? `${[inOk === false ? '입력' : null, outOk === false ? '출력' : null].filter(Boolean).join('·')} 장치가 48kHz가 아니라 엔진(48kHz)과 변환합니다. `
    : '장치가 48kHz가 아니면(예: 44.1kHz) 엔진(48kHz)과 변환합니다. '
  // 초저지연 프레임에 고음질을 직접 고른 경우(#229): 프레임(2.5ms)보다 큰 지연이 더해지고 CPU도 더 쓴다
  const ultra = !auto && resolved === 'highQuality' && frameMs !== undefined && frameMs < 3
    ? ' 2.5ms 프레임(초저지연)에서 고음질은 프레임 하나보다 큰 지연을 더하고 CPU도 더 씁니다 — 저사양 PC에서 끊기면 자동(저지연)으로 두세요.'
    : ''
  return `${now}${where}고음질은 18kHz까지 평탄하지만 변환 단계마다 약 +1.4ms(입·출력 합 약 +2.8ms), 저지연은 지연이 거의 없지만 고역이 깎이고 18kHz 위에서 잡음(에일리어싱)이 생길 수 있습니다.${ultra}`
}

/** 테스트 모니터 리샘플러 표시: "고음질 · +2.8ms" / "없음 (48kHz)" */
export function formatTestResampler(r: { quality: 'lowLatency' | 'highQuality'; inDelayMs: number; outDelayMs: number } | null | undefined): string {
  if (!r) return '없음 (48kHz)'
  return `${r.quality === 'lowLatency' ? '저지연' : '고음질'} · +${(r.inDelayMs + r.outDelayMs).toFixed(1)}ms`
}
