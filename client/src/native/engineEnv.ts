/**
 * 웹 첫 화면 묶음이 쓰는 엔진 쪽 이름: 데스크톱 앱인지, 엔진 상수, invoke 오류 글.
 * engineApi(커맨드 래퍼)와 따로 둔다 — engineApi는 `@tauri-apps/api/core`와 커맨드 래퍼 전부를 싣는데 웹 첫 화면은 그중 이것만 쓴다
 * (모듈 하나가 통째로 묶음에 실리므로, 첫 화면 코드가 engineApi를 import하면 래퍼 전부가 첫 화면 JS에 들어간다 — e2e/bundle-budget).
 * engineApi가 이 이름들을 다시 내보내므로 데스크톱 지연 묶음은 그대로 engineApi에서 가져와도 된다.
 */

/** Tauri 데스크톱 앱에서 실행 중인지 (연주는 앱에서만 가능). `@tauri-apps/api/core`의 isTauri와 같은 판정(전역 isTauri 표시) */
export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return !!(globalThis as { isTauri?: unknown }).isTauri
  } catch {
    return false
  }
}

/**
 * `"코드: "` 머리(설계 문서 4절 "오류 코드"). 엔진 코드는 이 첫 낱말 넷 중 하나로 시작하고, 엔진은 이 꼴의 글을 `Code`로만
 * 만든다(`contract_tests.rs`) — 이 머리가 있으면 코드다. 낱말이 코드 목록과 맞는지는 engineErrors.test가 본다.
 * 이 파일은 웹 첫 묶음에 실린다: 코드 목록·코드로 가르는 함수는 여기 두지 않고 데스크톱 지연 묶음의 engineErrors.ts에 둔다(묶음 예산)
 */
const CODE_HEAD = /^(engine|measure|device|backing)-[a-z-]+: /

/** invoke 에러(Rust `Result<T, String>`의 Err — 문자열·Error·그 밖의 값)의 글 그대로(코드 포함) */
function errorText(err: unknown): string {
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message
  try {
    return JSON.stringify(err)
  } catch {
    return String(err)
  }
}

/** invoke 에러를 사람이 읽을 글로: 코드가 있으면 뗀 설명만(안내·로그용), 없으면 글 그대로 */
export function engineErrorMessage(err: unknown): string {
  return errorText(err).replace(CODE_HEAD, '')
}

export const ENGINE_SAMPLE_RATE = 48000
export const MIX_CHUNK_MS = 20
export const MAX_PERFORMERS = 6
/** 패킷 오디오 페이로드 상한 (설계 1.3) */
export const MAX_PAYLOAD_BYTES = 1200
