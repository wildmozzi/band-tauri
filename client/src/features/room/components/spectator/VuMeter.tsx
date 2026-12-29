import { useContext, useEffect, useRef, type MutableRefObject } from 'react'
import { glide, glideSeen, type Glide } from '../../../../shared/ui/kit/glide'
import { levelFallsOn } from '../../../../shared/ui/kit/levelMotion'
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
const SWING_MS = 320
/**
 * 바늘이 가는 곳을 바꾸는 가장 짧은 간격. 값은 초당 10번 넘게 오지만 바늘은 그보다 느린 것이라(무게) 그때마다 움직임을 새로 걸 까닭이 없다 —
 * 새로 걸 때마다 메인 스레드 프레임이 더 생긴다(2단계 측정: 방송 막대와 바늘이 초당 13~17 ms). 기기가 느려 레벨 막대가 계단으로 바뀐 동안에는 더 드물게
 */
const RETARGET_MS = 180
const RETARGET_SLOW_MS = 320
/** 값이 끊겼을 때 마지막 값으로 가게 하는 타이머의 여유(보통은 다음 값이 올 때 같이 움직인다 — 프레임을 따로 만들지 않게) */
const TRAIL_MS = 150
const ZERO_ANGLE =VU_MARKS.find(([db]) => db === 0)![1]
const FIRST_ANGLE = VU_MARKS[0][1]
const LAST_ANGLE = VU_MARKS[VU_MARKS.length - 1][1]

/**
 * 방송 카드의 VU 바늘 표시창(장식 — 레벨은 옆의 레벨 막대가 읽어 준다). 눈금판은 한 번 그리고, 움직이는 것은 바늘 하나의 회전뿐이다.
 * 레벨은 스스로 구독하지 않는다: 레벨 막대(LevelMeter)가 그릴 때 sinkRef에 넣어 둔 set()을 같이 부른다. 각도는 1° 단위로 맞추고 같으면 쓰지 않는다.
 * 가는 곳은 RETARGET_MS에 한 번만 바꾸고(그사이 온 값은 마지막 것만 기억), 표시창이 화면 밖이면 움직이지 않다가 다시 보일 때 그 자리에 선다
 */
export function VuMeter({ sinkRef }: { sinkRef: MutableRefObject<LevelFollower | null> }) {
  const dial = useRef<HTMLSpanElement>(null)
  const needle = useRef<HTMLSpanElement>(null)
  const store = useContext(RoomRuntimeContext)?.store

  useEffect(() => {
    const shown: Glide = { to: VU_REST_ANGLE, from: VU_REST_ANGLE, at: -Infinity, animation: null }
    let want = VU_REST_ANGLE
    let trail: ReturnType<typeof setTimeout> | null = null
    let onScreen = true
    /** 바늘을 want로 보낸다. swing이면 보이던 자리에서 SWING_MS에 걸쳐(바늘의 무게 — 오를 때도), 아니면 바로 */
    const go = (swing: boolean) => {
      if (trail !== null) clearTimeout(trail)
      trail = null
      const el = needle.current
      if (want === shown.to || !el) return
      const now = performance.now()
      const seen = glideSeen(shown, now, SWING_MS)
      el.style.transform = `rotate(${want}deg)`
      // 합성 단계에서만 도는 움직임 하나
      const animation = swing ? glide(el, { transform: `rotate(${seen}deg)` }, SWING_MS) : null
      shown.animation?.cancel()
      Object.assign(shown, { to: want, from: animation ? seen : want, at: now, animation })
    }
    const follower: LevelFollower = {
      set: (level: number) => {
        want = Math.round(vuAngle(level))
        if (!onScreen) return
        const wait = shown.at + (levelFallsOn() ? RETARGET_MS : RETARGET_SLOW_MS) - performance.now()
        if (wait <= 0) return go(true)
        // 아직 이르다: 다음 값이 올 때 같이 움직인다. 값이 끊기면 타이머가 마지막 값으로 보낸다
        if (trail === null) trail = setTimeout(() => go(true), wait + TRAIL_MS)
      },
    }
    sinkRef.current = follower
    // 레벨 막대는 값이 **바뀔 때만** 그린다 — 이 조각은 막대가 처음 그린 뒤에 붙으므로, 붙는 순간 지금 전체 레벨을 한 번 읽어 그 자리에 선다
    // (구독이 아니다. 리뷰 #378 M2: 소리가 한동안 같으면 바늘이 쉬는 자리에 서 있었다). 값은 useRoomLevel(null)이 그리는 것과 같다
    if (store) follower.set(store.getSnapshot().derived.masterLevel / 100)
    // 표시창이 화면 밖(스크롤해 올라감)이면 움직임을 걸지 않는다 — 보이지 않는 요소에 거는 움직임도 프레임을 만든다
    const watcher =
      typeof IntersectionObserver === 'function' && dial.current
        ? new IntersectionObserver(([entry]) => {
            onScreen = entry.isIntersecting
            if (onScreen) go(false)
          })
        : null
    if (watcher && dial.current) watcher.observe(dial.current)
    return () => {
      sinkRef.current = null
      watcher?.disconnect()
      if (trail !== null) clearTimeout(trail)
    }
  }, [sinkRef, store])

  return (
    <span ref={dial} className={styles.dial} data-testid="vu-meter">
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
