/**
 * 시그널링 WebSocket 연결의 React 쪽 (설계 5절). 연결·인증·생존 확인·재연결·익명 재개·신원 변경은
 * React 없는 `signalingClient.ts`(#308 M3)가 갖고, 이 훅은 클라이언트를 만들고 해제하며
 * 연결 상태(signalStatus)·clientId를 스토어에, 인증 판정을 React 상태에 옮기기만 한다.
 * 브라우저 이벤트(supabase 인증 변화, pagehide)는 여기서 받아 클라이언트에 넘긴다.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RoomSessionStore } from './roomSessionStore'
import { supabase } from '../../../shared/lib/supabaseClient'
import { getSignalingUrl } from '../../../shared/lib/apiUrl'
import { createSignalingClient, type SignalingClient, type SignalingHandlers, type SignalPayload } from './signalingClient'

export type { SignalStatus, SignalPayload, SignalingHandlers, IdentityLostCause } from './signalingClient'

/** 'auto'면 현재 접속한 호스트의 8080 포트 (shared/lib/apiUrl과 같은 규칙) */
export { getSignalingUrl }

async function getAccessToken(): Promise<string | null> {
  if (!supabase) return null
  try {
    const { data } = await supabase.auth.getSession()
    return data.session?.access_token ?? null
  } catch {
    return null
  }
}

export interface Signaling {
  clientIdRef: React.MutableRefObject<string | null>
  /** auth 완료 전이면 큐에 넣고, 연결이 없으면 버린다 */
  send: (payload: SignalPayload) => void
  isOpen: () => boolean
  /** 서버가 인증된 사용자로 판정했는지 (구 서버면 null) */
  authenticated: boolean | null
  /**
   * 익명인데 지금 clientId로 받은 재개 토큰이 있다(P2-18c) — 끊기면 같은 clientId로 재개를 요청한다.
   * 끊길 때 관람 수신을 유지할지 판단에 쓴다(onClosed 안에서 불러도 되게 마지막 clientId 기준)
   */
  hasAnonResume: () => boolean
  /**
   * 연결이 없을 때(포기·밀려남·재연결 대기 중·방 밖 끊김) 다시 연결: 대기 중인 재연결 타이머를 지우고 예산을 리셋한 뒤,
   * 이전 clientId로 재개를 요청하지 않는 새 연결을 연다.
   * 연결(시도)이 살아 있으면(CONNECTING/OPEN) 아무것도 하지 않는다. 연결되면 평소처럼 onReady가 불린다.
   */
  restart: () => void
}

/** 연결 상태(signalStatus)와 clientId는 스토어의 connection 슬라이스에 쓴다 */
export function useSignaling(handlers: SignalingHandlers, store: RoomSessionStore): Signaling {
  const [authenticated, setAuthenticated] = useState<boolean | null>(null)
  const clientIdRef = useRef<string | null>(null)
  const clientRef = useRef<SignalingClient | null>(null)
  const handlersRef = useRef(handlers)
  handlersRef.current = handlers

  useEffect(() => {
    // 주소는 연결할 수 있을 때만 읽는다('auto'면 window.location을 본다)
    const canConnect = typeof window !== 'undefined' && typeof WebSocket !== 'undefined'
    const url = canConnect ? getSignalingUrl() : ''
    if (import.meta.env.DEV && canConnect) console.log('[WS] 서버', url)
    const client = createSignalingClient({
      createSocket: () => new WebSocket(url),
      getAccessToken,
      handlers: () => handlersRef.current,
      setStatus: (signalStatus) => store.patch('connection', { signalStatus }),
      setClientId: (clientId) => {
        clientIdRef.current = clientId
        store.patch('connection', { clientId })
      },
      setAuthenticated,
    })
    clientRef.current = client
    // 토큰 갱신/로그인 시 재인증. 서버는 토큰 만료 후 유예시간 안에 재인증이 없으면 4001로 끊는다.
    const auth = supabase?.auth.onAuthStateChange((event, session) =>
      client.authChanged(event, session?.user?.id ?? null, session?.access_token)).data.subscription
    if (!canConnect) {
      // 연결하지 않는다: 신원 변경은 onIdentityLost만 알리고, 재시작·신원 버리기는 아무것도 하지 않는다
      client.dispose()
      return () => auth?.unsubscribe()
    }
    client.start()
    // 페이지를 내릴 때(새로고침·탭 닫기·다른 사이트로 이동) 연결을 1000으로 닫는다: 새 페이지는 재개하지 않으므로 서버가 익명을
    // 유예해 30초 동안 방 자리를 잡지 않게 한다(#228 리뷰 M-1). 브라우저도 보통 1001로 닫지만 보장되지 않는다.
    // bfcache로 보관되는 경우(persisted)는 그대로 둔다(돌아오면 이어서 쓴다)
    const onPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) client.pageHidden()
    }
    window.addEventListener('pagehide', onPageHide)
    return () => {
      auth?.unsubscribe()
      window.removeEventListener('pagehide', onPageHide)
      client.dispose()
    }
  }, [store])

  const send = useCallback((payload: SignalPayload) => clientRef.current?.send(payload), [])
  const isOpen = useCallback(() => !!clientRef.current?.isOpen(), [])
  const restart = useCallback(() => clientRef.current?.restart(), [])
  const hasAnonResume = useCallback(() => !!clientRef.current?.hasAnonResume(), [])

  return { clientIdRef, send, isOpen, authenticated, restart, hasAnonResume }
}
