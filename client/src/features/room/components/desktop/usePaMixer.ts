// 관객 PA 탭(P2-30)의 화면 훅: 탭 고르기와 "탭을 떠나면 듣기 끄기", 끄는 동안 값 지키기, 5초 넘게 이어진 어긋남.
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { useRoomPa } from '../../state/roomHooks'
import { PA_MISMATCH_NOTICE_MS, type MixerTab, type PaMismatch } from './paMixerModel'

/**
 * 믹서 탭. 관객 PA 탭은 서버가 준 조절 권한(`canControl`)이 있을 때만 고를 수 있다 — 권한이 없어지면 내 모니터로 돌아간다.
 * "관객 소리 듣기"는 관객 PA 탭을 보는 동안만 켜 둔다(결정 3): 탭을 떠나거나, 권한을 잃거나, 화면을 나가면 끈다.
 */
export function useMixerTab(initial: MixerTab = 'monitor') {
  const { pa, commands } = useRoomPa()
  const [picked, setPicked] = useState<MixerTab>(initial)
  const canControl = pa.canControl
  const tab: MixerTab = canControl ? picked : 'monitor'

  // 권한을 잃었다가 다시 얻어도 관객 PA 탭이 저절로 열리지 않는다: 권한이 없는 동안 고른 탭을 내 모니터로 돌려 둔다(그리는 중에 맞춘다)
  if (!canControl && picked !== 'monitor') setPicked('monitor')

  const listening = pa.listening
  useEffect(() => {
    if (tab !== 'pa' && listening) commands()?.setListening(false)
  }, [tab, listening, commands])
  useEffect(() => () => commands()?.setListening(false), [commands])

  return { canControl, tab, setTab: setPicked }
}

/** 어긋남(`missing`·`other`)이 그대로 5초 넘게 이어지면 그 값을, 아니면 'none'을 준다 — 방송 담당이 바뀌는 순간은 지나간다 */
export function useSustainedMismatch(mismatch: PaMismatch, delayMs = PA_MISMATCH_NOTICE_MS): PaMismatch {
  const [shown, setShown] = useState<PaMismatch>('none')
  // 어긋남이 바뀌면(풀렸다 다시 생긴 것 포함) 처음부터 다시 센다 — 한 번 알린 뒤의 짧은 교체 순간에 안내가 바로 뜨지 않게(리뷰 M1)
  const [watched, setWatched] = useState(mismatch)
  if (watched !== mismatch) {
    setWatched(mismatch)
    setShown('none')
  }
  useEffect(() => {
    if (mismatch === 'none') return
    const timer = setTimeout(() => setShown(mismatch), delayMs)
    return () => clearTimeout(timer)
  }, [mismatch, delayMs])
  return watched === mismatch && shown === mismatch ? shown : 'none'
}

/**
 * 손잡이를 잡고 있는 동안에는 밖에서 온 값(서버·다른 권한자)으로 덮지 않는다 — 잡은 손잡이가 손 밑에서 튀지 않게.
 * 누른 순간의 값부터 잡는다(아직 움직이지 않았어도). 놓으면 지금 값(내 조작이 확인되기 전에는 세션이 내 값을 준다)을 따른다.
 * 돌려주는 `bind`는 슬라이더를 감싼 요소에 건다.
 */
export function useHeldValue(value: number): { shown: number; hold: (next: number) => void; bind: { onPointerDownCapture: (e: PointerEvent) => void } } {
  const [held, setHeld] = useState<number | null>(null)
  const holding = useRef(false)
  const release = useRef<(() => void) | null>(null)
  useEffect(() => () => release.current?.(), [])

  const onPointerDownCapture = (e: PointerEvent) => {
    // 슬라이더는 네이티브 range가, 노브는 몸통(range는 포인터를 받지 않는다)이 포인터를 받는다
    if (holding.current || !(e.target as HTMLElement).closest('input, [data-held-control]')) return
    holding.current = true
    setHeld(value)
    const done = () => {
      window.removeEventListener('pointerup', done, true)
      window.removeEventListener('pointercancel', done, true)
      release.current = null
      holding.current = false
      setHeld(null)
    }
    release.current = done
    window.addEventListener('pointerup', done, true)
    window.addEventListener('pointercancel', done, true)
  }
  return {
    shown: held ?? value,
    hold: (next) => {
      if (holding.current) setHeld(next)
    },
    bind: { onPointerDownCapture },
  }
}
