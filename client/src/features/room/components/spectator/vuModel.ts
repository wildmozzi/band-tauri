/** VU 눈금: [VU dB, 바늘 각도(°, 가운데 위가 0)] — 실제 VU처럼 아래쪽은 촘촘하고 0 근처는 넓다 */
export const VU_MARKS: readonly (readonly [db: number, angle: number])[] = [
  [-20, -44],
  [-10, -27],
  [-7, -14],
  [-5, -3],
  [-3, 8],
  [0, 22],
  [3, 44],
]

/** 소리가 없을 때 바늘이 쉬는 자리 */
export const VU_REST_ANGLE = -50
/** 바늘이 닿는 오른쪽 끝(눈금 +3 조금 너머) */
export const VU_MAX_ANGLE = 48
/** 0 VU로 치는 레벨: −6 dBFS(레벨 막대의 호박색 경계와 같다 — 넘으면 빨간 구간) */
const VU_REF_DBFS = -6
/** 이 아래(−40 VU)는 쉬는 자리 */
const VU_FLOOR = -40

/** 레벨(0~1, 선형)을 바늘 각도로. 눈금 사이는 직선으로 잇고 0.5° 단위로 맞춘다(같은 각도면 다시 그리지 않게) */
export function vuAngle(level: number): number {
  if (!(level > 0)) return VU_REST_ANGLE
  const vu = 20 * Math.log10(level) - VU_REF_DBFS
  return Math.round(angleAt(vu) * 2) / 2
}

function angleAt(vu: number): number {
  const [firstDb, firstAngle] = VU_MARKS[0]
  if (vu <= VU_FLOOR) return VU_REST_ANGLE
  if (vu <= firstDb) return VU_REST_ANGLE + ((vu - VU_FLOOR) / (firstDb - VU_FLOOR)) * (firstAngle - VU_REST_ANGLE)
  for (let i = 1; i < VU_MARKS.length; i++) {
    const [db, angle] = VU_MARKS[i]
    if (vu <= db) {
      const [prevDb, prevAngle] = VU_MARKS[i - 1]
      return prevAngle + ((vu - prevDb) / (db - prevDb)) * (angle - prevAngle)
    }
  }
  const [lastDb, lastAngle] = VU_MARKS[VU_MARKS.length - 1]
  return Math.min(VU_MAX_ANGLE, lastAngle + (vu - lastDb) * 2)
}
