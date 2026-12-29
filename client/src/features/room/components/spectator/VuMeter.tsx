import { useContext, useEffect, useRef, type MutableRefObject } from 'react'
import { glide, glideSeen, type Glide } from '../../../../shared/ui/kit/glide'
import { RoomRuntimeContext } from '../../state/roomHooks'
import type { LevelFollower } from '../LevelMeter'
import { VU_MARKS, VU_REST_ANGLE, vuAngle } from './vuModel'
import styles from './VuMeter.module.css'

/** 눈금판 크기와 바늘 축(판 아래 밖에 있다) — VuMeter.module.css의 .dial·.needle과 같은 값 */
const W = 208
const H = 124
const PIVOT_X = 104
const PIVOT_Y = 138
const ARC_R = 112

const point = (angle: number, r: number) => {
  const rad = (angle * Math.PI) / 180
  return [PIVOT_X + r * Math.sin(rad), PIVOT_Y - r * Math.cos(rad)] as const
}
const fixed = (n: number) => n.toFixed(1)
const arc = (from: number, to: number) => {
  const [x1, y1] = point(from, ARC_R)
  const [x2, y2] = point(to, ARC_R)
  return `M${fixed(x1)} ${fixed(y1)}A${ARC_R} ${ARC_R} 0 0 1 ${fixed(x2)} ${fixed(y2)}`
}
/** 바늘이 새 자리까지 가는 시간(실제 VU 바늘의 무게 — 약 0.3초) */
const SWING_MS = 300
const ZERO_ANGLE =VU_MARKS.find(([db]) => db === 0)![1]
const FIRST_ANGLE = VU_MARKS[0][1]
const LAST_ANGLE = VU_MARKS[VU_MARKS.length - 1][1]

/**
 * 방송 카드의 VU 바늘 표시창(장식 — 레벨은 옆의 레벨 막대가 읽어 준다). 눈금판은 한 번 그리고, 움직이는 것은 바늘 하나의 회전뿐이다.
 * 레벨은 스스로 구독하지 않는다: 레벨 막대(LevelMeter)가 그릴 때 sinkRef에 넣어 둔 set()을 같이 부른다. 각도는 0.5° 단위로 맞추고 같으면 쓰지 않는다
 */
export function VuMeter({ sinkRef }: { sinkRef: MutableRefObject<LevelFollower | null> }) {
  const needle = useRef<HTMLSpanElement>(null)
  const store = useContext(RoomRuntimeContext)?.store

  useEffect(() => {
    const shown: Glide = { to: VU_REST_ANGLE, from: VU_REST_ANGLE, at: 0, animation: null }
    const follower: LevelFollower = {
      set: (level: number) => {
        const angle = vuAngle(level)
        const el = needle.current
        if (angle === shown.to || !el) return
        // 바늘에는 무게가 있다: 보이던 자리에서 새 자리까지 SWING_MS에 걸쳐 간다(오를 때도) — 합성 단계에서만 도는 움직임 하나
        const now = performance.now()
        const seen = glideSeen(shown, now, SWING_MS)
        el.style.transform = `rotate(${angle}deg)`
        const animation = glide(el, { transform: `rotate(${seen}deg)` }, SWING_MS)
        shown.animation?.cancel()
        Object.assign(shown, { to: angle, from: animation ? seen : angle, at: now, animation })
      },
    }
    sinkRef.current = follower
    // 레벨 막대는 값이 **바뀔 때만** 그린다 — 이 조각은 막대가 처음 그린 뒤에 붙으므로, 붙는 순간 지금 전체 레벨을 한 번 읽어 그 자리에 선다
    // (구독이 아니다. 리뷰 #378 M2: 소리가 한동안 같으면 바늘이 쉬는 자리에 서 있었다). 값은 useRoomLevel(null)이 그리는 것과 같다
    if (store) follower.set(store.getSnapshot().derived.masterLevel / 100)
    return () => {
      sinkRef.current = null
    }
  }, [sinkRef, store])

  return (
    <span className={styles.dial} data-testid="vu-meter">
      <svg className={styles.scale} viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true" focusable="false">
        <path className={styles.arc} d={arc(FIRST_ANGLE, ZERO_ANGLE)} />
        <path className={styles.arcHot} d={arc(ZERO_ANGLE, LAST_ANGLE)} />
        {VU_MARKS.map(([db, angle]) => {
          const [x1, y1] = point(angle, ARC_R)
          const [x2, y2] = point(angle, ARC_R - 9)
          const [tx, ty] = point(angle, ARC_R - 20)
          const hot = db > 0
          return (
            <g key={db}>
              <path className={hot ? styles.tickHot : styles.tick} d={`M${fixed(x1)} ${fixed(y1)}L${fixed(x2)} ${fixed(y2)}`} />
              <text className={hot ? styles.numHot : styles.num} x={fixed(tx)} y={fixed(ty + 3.5)} textAnchor="middle">
                {db > 0 ? `+${db}` : db}
              </text>
            </g>
          )
        })}
        <text className={styles.unit} x={PIVOT_X} y={84} textAnchor="middle">
          dB
        </text>
      </svg>
      <span ref={needle} className={styles.needle} data-part="needle" />
      <span className={styles.hub} />
    </span>
  )
}
