/**
 * 엔진 커맨드 오류 읽기(설계 문서 4절 "오류 코드", #309 H1).
 * 엔진은 실패를 `"코드: 설명"` 문자열로 준다(Rust `band-engine/src/error.rs`의 `Code`). 코드는 오류 종류를 가르는 고정 이름,
 * 설명은 사람이 읽는 한국어 문장이다 — **분기는 코드로만 하고 문장을 비교하지 않는다.** 아직 코드가 없는 옛 오류는 설명만 온다.
 *
 * 음원(`backing-…`) 코드와 그 사용자 문구는 backingMessages.ts에 있다. 여기 목록은 그 밖의 코드다
 * (목록이 엔진·설계 문서와 같은지는 `src-tauri/src/contract_tests.rs`가 대조한다).
 */
export const ENGINE_ERROR_CODES = [
  // 엔진 수명
  'engine-not-running',
  'engine-starting',
  'engine-start-cancelled',
  // 장치
  'device-open-failed',
  'device-rate-unsupported',
  // 측정
  'measure-busy',
  'measure-cancelled',
] as const

export type EngineErrorCode = (typeof ENGINE_ERROR_CODES)[number]

/** `"머리: 설명"` 꼴(머리가 소문자 kebab-case) — 머리가 아는 코드일 때만 코드다(`split`) */
const CODED = /^([a-z]+(?:-[a-z]+)+): ([\s\S]*)$/

/** 아는 코드인가: 위 목록이거나 음원 코드(`backing-…`, 문구는 backingMessages). Rust `Code::of`처럼 모르는 머리는 코드로 보지 않는다 */
function isKnownCode(head: string): boolean {
  return (ENGINE_ERROR_CODES as readonly string[]).includes(head) || head.startsWith('backing-')
}

/** 글을 코드와 설명으로. 아는 코드가 없으면(옛 오류, 우연히 `어떤-말: …`로 시작하는 문장) 코드 없이 글 그대로 */
function split(text: string): { code: string | null; message: string } {
  const m = CODED.exec(text)
  return m && isKnownCode(m[1]) ? { code: m[1], message: m[2] } : { code: null, message: text }
}

/** invoke 에러(문자열·Error·그 밖의 값)의 글 그대로(코드 포함) */
function rawText(err: unknown): string {
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message
  try {
    return JSON.stringify(err)
  } catch {
    return String(err)
  }
}

/** 오류의 코드. 코드 없는 오류(옛 오류, 엔진 밖에서 난 예외)는 null. 음원 코드(`backing-…`)도 그대로 준다 */
export function engineErrorCode(err: unknown): string | null {
  return split(rawText(err)).code
}

/** 그 코드의 오류인가 */
export function isEngineError(err: unknown, code: EngineErrorCode): boolean {
  return engineErrorCode(err) === code
}

/** 사람이 읽을 글: 코드가 있으면 뗀 설명만(안내·로그용). 코드가 없으면 글 그대로 */
export function engineErrorMessage(err: unknown): string {
  return split(rawText(err)).message
}
