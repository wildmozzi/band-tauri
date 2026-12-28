// 연주자별 레벨 막대(P2-32)의 눈금. 순수 함수. "오를 때는 바로, 내릴 때는 천천히"(설계 2.4절)는 kit Meter가 한다.

/** 가로 막대(연주자 카드)의 바닥: 이보다 작은 소리는 그리지 않는다 */
const CARD_FLOOR_DB = -60

/** 0..1 선형 레벨 → 막대 길이(0..1). `db`: −60 dB..0 dB를 고르게(작은 소리도 보인다), `linear`: 그대로(앱 믹서 채널 막대와 같은 눈금) */
export function levelToBar(level: number, scale: 'db' | 'linear'): number {
  if (!(level > 0)) return 0
  if (scale === 'linear') return Math.min(1, level)
  return Math.max(0, Math.min(1, 1 - (20 * Math.log10(level)) / CARD_FLOOR_DB))
}
