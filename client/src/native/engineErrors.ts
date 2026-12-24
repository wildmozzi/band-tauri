/**
 * 엔진 커맨드 오류 읽기(설계 문서 4절 "오류 코드", #309 H1).
 * 엔진은 실패를 `"코드: 설명"` 문자열로 준다(Rust `band-engine/src/error.rs`의 `Code`). 코드는 오류 종류를 가르는 고정 이름,
 * 설명은 사람이 읽는 한국어 문장이다 — **분기는 코드로만 하고 문장을 비교하지 않는다.** 아직 코드가 없는 옛 오류는 설명만 온다.
 *
 * 음원(`backing-…`) 코드와 그 사용자 문구는 backingMessages.ts에 있다. 여기 목록은 그 밖의 코드다
 * (목록이 엔진·설계 문서와 같은지는 `src-tauri/src/contract_tests.rs`가 대조한다).
 *
 * **데스크톱 지연 묶음 전용**이다(nativeSplit.test의 RUNTIME_ONLY) — 웹 첫 묶음 코드가 값으로 import하면 목록이 첫 화면 JS에
 * 실린다(묶음 예산 e2e). 화면에 보일 글만 필요하면 engineApi의 `engineErrorMessage`를 쓴다.
 */
import { engineErrorMessage } from './engineApi'

export const ENGINE_ERROR_CODES = [
  // 엔진 수명
  'engine-not-running',
  'engine-starting',
  'engine-start-cancelled',
  'engine-thread-failed',
  'engine-no-network',
  'engine-worker-unresponsive',
  'engine-internal',
  'engine-jitter-invalid',
  'engine-config-invalid',
  // 네트워크·피어·릴레이
  'engine-bind-failed',
  'engine-peer-unknown',
  'engine-peer-limit',
  'engine-peer-invalid',
  'engine-relay-invalid',
  'engine-relay-unresolved',
  // 녹음·메트로놈
  'engine-record-busy',
  'engine-record-not-running',
  'engine-record-folder-failed',
  'engine-metronome-invalid',
  // 믹스 탭·진단
  'engine-mix-unavailable',
  'engine-diag-busy',
  'engine-diag-failed',
  // 장치
  'device-open-failed',
  'device-list-failed',
  'device-rate-unsupported',
  // 측정
  'measure-busy',
  'measure-cancelled',
  'measure-in-session',
  'measure-rate-mismatch',
  'measure-device-stalled',
  'measure-timeout',
  'measure-peer-stopped',
  'measure-not-requested',
] as const

export type EngineErrorCode = (typeof ENGINE_ERROR_CODES)[number]

/** `"머리: 설명"` 꼴(머리가 소문자 kebab-case) — 머리가 아는 코드일 때만 코드다 */
const CODED = /^([a-z]+(?:-[a-z]+)+): /

/**
 * 오류의 코드. 아는 코드(위 목록이거나 음원 코드 `backing-…`)가 없으면 null — 옛 오류, 엔진 밖에서 난 예외, 우연히
 * `어떤-말: …`로 시작하는 문장. Rust `Code::of`처럼 모르는 머리는 코드로 보지 않는다
 */
export function engineErrorCode(err: unknown): string | null {
  // 코드는 문자열(Tauri invoke의 Err)이나 Error의 글에만 있다
  const text = typeof err === 'string' ? err : err instanceof Error ? err.message : ''
  const head = CODED.exec(text)?.[1]
  return head && ((ENGINE_ERROR_CODES as readonly string[]).includes(head) || head.startsWith('backing-')) ? head : null
}

/** 그 코드의 오류인가 */
export function isEngineError(err: unknown, code: EngineErrorCode): boolean {
  return engineErrorCode(err) === code
}

/** 화면 안내가 따로 있는 코드 — 사용자가 다음에 무엇을 하면 되는지 말한다. 없는 코드는 엔진 설명을 그대로 보인다 */
const NOTICES: Partial<Record<EngineErrorCode, string | ((description: string) => string)>> = {
  'engine-not-running': '오디오 엔진이 꺼져 있습니다. 엔진을 켠 뒤 다시 시도하세요.',
  'engine-starting': '오디오 엔진을 시작하는 중입니다. 잠시 후 다시 시도하세요.',
  'engine-worker-unresponsive': '오디오 엔진이 응답하지 않습니다. 엔진을 다시 시작해 보세요.',
  'engine-internal': (d) => `오디오 엔진 내부 오류입니다. 진단을 내보내 알려 주세요. (${d})`,
  'engine-record-busy': '이전 녹음을 정리하는 중입니다. 잠시 후 다시 시도하세요.',
  'engine-record-folder-failed': (d) => `녹음 폴더를 쓸 수 없습니다. 다른 폴더를 골라 주세요. (${d})`,
  'engine-config-invalid': (d) => `오디오 설정 값이 올바르지 않습니다. 오디오 설정을 확인하세요. (${d})`,
  'engine-diag-busy': '이미 진단을 내보내는 중입니다. 열린 저장 창을 확인하세요.',
  'device-open-failed': (d) => `오디오 장치를 열 수 없습니다. 장치가 연결돼 있는지, 다른 앱이 쓰고 있지 않은지 확인하세요. (${d})`,
  'device-list-failed': (d) => `오디오 장치 목록을 읽지 못했습니다. 장치 연결을 확인한 뒤 다시 시도하세요. (${d})`,
  'measure-in-session': '합주 중에는 루프백 측정을 할 수 없습니다. 합주실을 나간 뒤 측정하세요.',
  'measure-device-stalled': (d) => `오디오 장치에서 소리가 오가지 않습니다. 입력·출력 장치를 확인하세요. (${d})`,
  'measure-timeout': '상대가 제시간에 허용하지 않았습니다. 상대에게 허용을 눌러 달라고 한 뒤 다시 시도하세요.',
  'measure-peer-stopped': '상대가 에코를 멈춰 측정이 중단되었습니다.',
  'measure-not-requested': '상대의 측정 요청이 이미 끝났습니다.',
}

/** 사용자가 고른 중단이라 실패로 보이지 않는 코드 */
const NOT_FAILURES: readonly string[] = ['engine-start-cancelled', 'measure-cancelled', 'backing-cancelled'] satisfies readonly (EngineErrorCode | 'backing-cancelled')[]

/**
 * 오류를 화면에 보일 글로(코드로 가른다 — 문장을 비교하지 않는다). 안내가 있는 코드면 그 안내, 아니면 `fallback(설명)`
 * (기본은 설명 그대로 — 화면이 "녹음을 시작할 수 없습니다: …"처럼 앞말을 붙일 때 쓴다). 사용자가 취소한 것(측정 취소·
 * 시작 취소)은 실패가 아니라 null이다.
 */
export function engineErrorText(err: unknown, fallback: (description: string) => string = (d) => d): string | null {
  const code = engineErrorCode(err)
  if (code && NOT_FAILURES.includes(code)) return null
  const notice = code ? NOTICES[code as EngineErrorCode] : undefined
  const d = engineErrorMessage(err)
  if (notice === undefined) return fallback(d)
  return typeof notice === 'string' ? notice : notice(d)
}
