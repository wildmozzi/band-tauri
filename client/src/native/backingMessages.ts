/**
 * 음원 함께 재생(P2-38) 오류 code와 사용자 문구 — 데스크톱 지연 묶음(nativeRuntime) 전용.
 * code의 출처: 엔진(`코드: 설명` 꼴의 커맨드 에러), 서버 WS `error`, HTTP 오류 본문, 이 앱(맨 아래 묶음). 빠진 code가 없는지는
 * backingMessages.test가 서버·엔진 소스와 대조한다.
 */
import type { BackingBy } from './backingLogic'
import type { BackingConvertWarning } from './engineApi'

const MESSAGES: Record<string, string> = {
  // 엔진·서버 공통
  'backing-invalid': '음원 요청이 올바르지 않습니다. 다시 시도해 주세요.',
  'backing-too-large': '음원 파일이 너무 큽니다.',
  'backing-too-long': '10분보다 긴 곡은 넣을 수 없습니다.',
  'backing-unsupported-format': '지원하지 않는 음원 형식입니다. mp3·wav·flac·m4a·ogg 파일을 골라 주세요(예전에 만든 WAV 음원분리 기록은 쓸 수 없습니다).',
  'backing-stale-track': '그사이 곡이 바뀌었습니다.',
  // 엔진
  'backing-unsupported-device': '지금 오디오 장치의 샘플레이트에서는 음원을 재생할 수 없습니다(44.1~192 kHz만). 오디오 설정을 확인해 주세요.',
  'backing-unsynced': '다른 연주자와 시계를 맞추는 중입니다. 잠시 뒤 다시 눌러 주세요.',
  'backing-raw-required': '앱 안쪽 연결에 문제가 생겨 음원을 넘기지 못했습니다. 앱을 다시 시작해 주세요.',
  'backing-unsupported-channels': '채널 구성을 열 수 없는 파일입니다(5.1 같은 다채널 AAC·9채널 이상). 스테레오로 바꾸거나 FLAC·WAV·ALAC 파일을 골라 주세요.',
  'backing-cancelled': '파일 변환을 취소했습니다.',
  'backing-convert-busy': '아직 파일을 변환하는 중입니다.',
  'backing-convert-crashed': '파일을 변환하다 변환기가 멈췄습니다. 손상된 파일일 수 있으니 다른 파일로 해 보세요. 계속되면 보안 프로그램이 변환기를 막고 있는지 확인해 주세요.',
  'backing-stale-convert': '다른 파일의 변환이 시작돼 이 파일의 변환을 멈췄습니다.',
  // 서버
  'backing-not-performer': '연주 중인 사람만 음원을 넣거나 조작할 수 있습니다.',
  'backing-rate-limited': '음원을 너무 자주 조작했습니다. 잠시 뒤 다시 시도해 주세요.',
  'backing-load-busy': '다른 곡을 올리는 중입니다. 끝난 뒤 다시 시도해 주세요.',
  'backing-busy': '지금 서버에서 올리는 곡이 많습니다. 잠시 뒤 다시 시도해 주세요.',
  'backing-upload-timeout': '올리는 중에 연결이 끊겼거나 너무 오래 걸렸습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.',
  'backing-upload-aborted': '올리기가 끊겼습니다. 다시 시도해 주세요.',
  'backing-storage-unavailable': '지금은 파일을 올릴 수 없습니다. 내 음원분리 기록에 있는 곡은 쓸 수 있습니다.',
  'backing-source-not-found': '음원분리 기록을 찾을 수 없습니다. 만료되었거나 삭제되었을 수 있습니다.',
  'backing-source-gone': '곡의 원본(음원분리 기록)이 만료되었거나 삭제되었습니다.',
  'backing-unavailable': '음원 기능을 지금 쓸 수 없습니다. 잠시 뒤 다시 시도해 주세요.',
  'backing-failed': '음원을 처리하지 못했습니다. 다시 시도해 주세요.',
  // 이 앱
  'backing-file-too-large': '50 MB보다 큰 파일은 올릴 수 없습니다.',
  'backing-file-unreadable': '파일을 열 수 없습니다. 손상되지 않은 음원 파일인지 확인해 주세요.',
  'backing-server-unsupported': '서버가 아직 음원 함께 재생을 지원하지 않습니다.',
  'backing-login-required': '로그인이 만료되었습니다. 다시 로그인해 주세요.',
  'backing-network': '서버에 연결할 수 없습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.',
  'backing-download-failed': '음원을 내려받지 못했습니다. 다시 시도해 주세요.',
  'backing-not-delivered': '조작이 전달되지 않았습니다. 연결 상태를 확인해 주세요.',
  'backing-not-ready': '아직 음원을 받는 중입니다. 준비되면 다시 눌러 주세요.',
}

/** 품질 경고(엔진 `engine_backing_convert_open`)의 확인 문구 — 예일 때만 올린다(사용자 결정 2026-12-17) */
const WARNINGS: Record<BackingConvertWarning, string> = {
  'he-aac': '이 파일(HE-AAC)은 고음이 줄어든 소리로 올라갑니다. 그래도 올릴까요?',
  'he-aac-v2': '이 파일(HE-AAC v2)은 고음이 줄어든 소리, 모노로 올라갑니다. 그래도 올릴까요?',
  'low-rate': '이 파일은 샘플레이트가 낮아 고음이 줄어든 소리로 올라갑니다(HE-AAC v2라면 모노). 그래도 올릴까요?',
}

export function backingWarningText(warning: BackingConvertWarning): string {
  return WARNINGS[warning]
}

/** 문구가 있는 code 목록(시험용) */
export const BACKING_ERROR_CODES: readonly string[] = Object.keys(MESSAGES)

export class BackingError extends Error {
  constructor(readonly code: string, detail?: string) {
    super(detail ?? code)
    this.name = 'BackingError'
  }
}

/** 아무 에러에서 code를 꺼낸다. 엔진 커맨드 에러(`backing-x: 설명`)도 읽고, 모르면 `backing-failed` */
export function backingErrorCode(err: unknown): string {
  if (err instanceof BackingError) return err.code
  const text = typeof err === 'string' ? err : err instanceof Error ? err.message : ''
  return /^backing-[a-z-]+/.exec(text)?.[0] ?? 'backing-failed'
}

/** code → 사용자 문구. 모르는 code(새 서버)는 서버 문구를, 그것도 없으면 일반 문구 */
export function backingErrorText(code: string, serverMessage?: unknown): string {
  if (Object.prototype.hasOwnProperty.call(MESSAGES, code)) return MESSAGES[code]
  return typeof serverMessage === 'string' && serverMessage ? serverMessage : MESSAGES['backing-failed']
}

/** 서버가 스스로 멈추거나 내린 이유(`by.reason`)의 문구. 사람이 한 조작이면 null */
export function backingReasonText(by: BackingBy): string | null {
  const who = by.nickname || '기준 연주자'
  switch (by.reason) {
    case 'left':
      return `${who}님이 연주를 멈추거나 나가서 음원이 일시정지되었습니다.`
    case 'engine-restart':
      return `${who}님의 오디오 엔진이 다시 시작되어 음원이 일시정지되었습니다.`
    case 'source-gone':
      return MESSAGES['backing-source-gone']
    default:
      return null
  }
}
