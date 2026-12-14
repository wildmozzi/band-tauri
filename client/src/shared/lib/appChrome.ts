/**
 * 앱 틀(위 내비게이션·아래 바닥글) 숨김 요청. 창 전체를 쓰는 화면(데스크톱 앱 합주실)이 떠 있는 동안 요청하고, 앱 셸(app/App)이 구독해 틀을 숨긴다.
 * 기능은 app을 import할 수 없으므로(경계 규칙 ④) 요청과 구독을 여기서 잇는다. 요청은 개수로 센다 — 화면이 겹쳐 바뀌는 순간에도 맞다.
 */
import { useEffect, useSyncExternalStore } from 'react'

let requests = 0
const listeners = new Set<() => void>()

function change(delta: number) {
  requests += delta
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const isHidden = () => requests > 0

/** 이 훅을 쓴 화면이 떠 있는 동안 앱 틀을 숨긴다 */
export function useHideAppChrome(): void {
  useEffect(() => {
    change(1)
    return () => change(-1)
  }, [])
}

/** 앱 셸: 지금 앱 틀을 숨겨야 하는가 */
export function useAppChromeHidden(): boolean {
  return useSyncExternalStore(subscribe, isHidden)
}
