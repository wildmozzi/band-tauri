/**
 * 관객 PA(관람 방송 전용 믹스, P2-30)의 화면용 상태 — 합주실 스토어의 `pa` 슬라이스(설계 audience-pa-design 5절).
 * 형식과 빈 값, 화면이 종류를 알아봐야 하는 안내 문구 하나만 둔다(웹 첫 화면 묶음에 실린다). 규칙은 paLogic, 타이머·엔진·서버는 paSession — 둘 다 데스크톱 전용 지연 묶음이다.
 */

/** 채널 하나의 PA 값. gain 0..4(1 = 0 dB), pan -1..1 */
export interface PaChannel {
  gain: number
  pan: number
  muted: boolean
}

export interface PaView {
  /** 서버가 그 방의 PA 상태를 메모리에 올릴 때마다 새로 만드는 값. 받은 적 없으면 null */
  epoch: string | null
  rev: number
  /** 서버가 준 PA 조절 권한 — 탭은 이것만 본다(`isHost`가 아니다). false면 아래 값은 모두 비어 있다(방송 담당이 받은 값은 화면에 두지 않는다) */
  canControl: boolean
  /** 방송 전체 음량(0..4) */
  master: number
  /** 현재 연주자(peerId — 나 포함)별 값. 내 조작 가운데 서버가 아직 반영하지 않은 것은 내 값이다 */
  channels: Record<string, PaChannel>
  /** 서버가 보기에 지금 값을 받는 방송 담당(peerId). 없으면 null */
  broadcaster: string | null
  /** "관객 소리 듣기"(내 엔진만의 일) */
  listening: boolean
  /** 서버가 아직 반영하지 않은 내 조작 번호 — 확인 안 된 채널만(`master`는 전체 음량) */
  lastOp: Record<string, number>
  /** 세션이 낸 안내(전달되지 않아 되돌림·늦게 전달됨·권한 잃음). 없으면 null */
  notice: string | null
}

/** `pa-rate-limited`: 되돌리지 않고 다시 보내는 중이다 — 확인되면 지운다. 화면은 이 안내만 오류가 아닌 알림으로 그린다(세션과 화면이 같은 값을 본다) */
export const PA_RATE_LIMITED_NOTICE = '조작이 너무 잦아 관객 PA 변경이 조금 늦게 전달됩니다.'

export const EMPTY_PA: PaView = { epoch: null, rev: 0, canControl: false, master: 1, channels: {}, broadcaster: null, listening: false, lastOp: {}, notice: null }
