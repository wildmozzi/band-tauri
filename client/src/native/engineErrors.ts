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
