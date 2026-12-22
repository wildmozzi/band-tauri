/**
 * 합주실 입장·재입장·재연결의 상태와 명령 — React 비의존 (#308 H3, docs/frontend-architecture.md 4절 "입장·재연결").
 *
 * RoomProvider가 하나 만들어 갖고, 명령 6개(입장·비밀번호·재시도·퇴장·방 사라짐 확인·다시 입장)와 시그널링 이벤트 3개
 * (ready·closed·gaveUp)를 그대로 넘긴다. 방 메시지는 Provider가 분배하되, 이 객체가 먼저 "방 사라짐 확인의 답"인지 보고
 * (`handleGoneCheckReply`), 리듀서에 넘길 재입장 문맥(`signalContext`)과 리듀서가 돌려준 입장 쪽 효과(`runEffect`)를 맡는다.
 *
 * 화면에 보이는 값은 스토어(connection 등)에 쓰고, 화면이 모르는 값(다음 ready에서 보낼 join, 재입장 응답 대기,
 * 방 사라짐 확인, 자동 재시도, 끊긴 동안 유지해 둔 관람·방송, 재연결용 비밀번호)은 여기 지역 변수로 갖는다 — 전에는 Provider의
 * ref 10개였다. 엔진 세션·방송·관람 수신·웹 믹서는 host로 시키기만 한다(연주 세션의 하위 객체와 같은 방식).
 *
 * 클래스가 아니라 클로저(`createJoinLifecycle`)인 이유: 이 모듈은 웹 첫 화면 묶음에 실린다(RoomProvider). 클래스 필드 이름은
 * 빌드가 줄이지 못해 첫 화면 JS 상한(e2e/bundle-budget 185 kB)을 넘겼다 — 지역 변수는 한 글자로 줄어든다.
 *
 * 판단 조각은 순수 함수 그대로다: `viewerHold`(끊긴 동안 유지), `reduceGoneCheckReply`(사라짐 확인의 답), `canReenter`.
 */
import { rememberRoomPassword } from '../../rooms'
import type { PerformSessionApi } from '../../../native/idleSession'
import { initialPerformRequestState } from './performRequestState'
import { canReenter } from './reconnectBanner'
import type { RequestsSlice, RoomSessionStore } from './roomSessionStore'
import { reduceGoneCheckReply, type RoomEffect, type SignalContext } from './signalReducer'
import type { SignalPayload } from './useSignaling'
import { holdBroadcastOnClose, holdViewerOnClose, keepHeldViewer } from './viewerHold'

const JOINING_FEEDBACK = '룸 입장 시도 중...'
const NOT_CONNECTED_FEEDBACK = '시그널링 서버에 연결 중입니다. 잠시 후 다시 시도해주세요.'

/** 방 안 요청 상태를 비운 값 (퇴장·다시 입장) */
const EMPTY_REQUESTS: RequestsSlice = {
  perform: initialPerformRequestState,
  pendingInstrumentChanges: [],
  myInstrumentChangeStatus: 'none',
  myNewInstrument: null,
  hostActionError: null,
}

/** RoomProvider가 넘겨 주는 통로와 조회. JoinLifecycle은 Provider·React를 모른다 */
export interface JoinLifecycleHost {
  /** 시그널링으로 보낸다 (ready 전이면 큐에 들어간다) */
  send(payload: SignalPayload): void
  isOpen(): boolean
  /** 연결이 없으면 재개 없이 새로 연다. 연결(시도)이 살아 있으면 아무것도 하지 않는다 */
  restartSignaling(): void
  /** 로그인 사용자 id (join의 구 서버 호환 필드) */
  userId(): string | null
  /** 끊긴 뒤 같은 clientId로 세션 재개를 요청할 수 있는가 (로그인, 또는 익명 재개 토큰 보유) */
  canResume(): boolean
  /** 끊기기 직전 내가 방송 담당이었는가 — 화면에 마지막으로 그려진 값(끊기면 clientId가 먼저 비어 스토어 값은 이미 꺼져 있다) */
  wasBroadcaster(): boolean
  session(): Pick<PerformSessionApi, 'getState' | 'setInputMuted' | 'welcome' | 'connectionLost' | 'stop' | 'clearError'>
  stopBroadcast(): void
  closeViewers(): void
  hasViewer(): boolean
  /** 퇴장: 웹 믹서를 초기화하고 브라우저 녹음을 멈춘다 */
  resetRoomMedia(): void
}

export function createJoinLifecycle(store: RoomSessionStore, host: JoinLifecycleHost) {
  /** 비밀번호 방 입장용 (재연결 시 다시 보낸다). 화면 상태가 아니라 스토어에 두지 않는다 */
  let roomPassword: string | null = null
  /** 재연결 후 보낸 rejoin의 응답(room-state 또는 입장 거부)을 기다리는 중 (PR #23 M3) */
  let rejoining = false
  /** 재개 직후 room-state 하나에서만 내 연주 상태를 서버와 맞춘다 */
  let verifySelf = false
  /** password-busy 자동 재시도 */
  let busyRetry: { count: number; timer: ReturnType<typeof setTimeout> | null } = { count: 0, timer: null }
  /**
   * 다음 ready(연결·인증 완료)에서 보낼 join.
   * - rejoin: 방 안에서 끊긴 뒤 재연결 (isRejoin, 서버 세션 재개 대상)
   * - fresh: 포기 뒤 "다시 입장"(reenter)으로 연 연결 — 서버 세션이 없으므로 일반 입장 (P1-15b)
   * - none: 보내지 않음 (첫 연결의 입장 join은 join()이 보낸다)
   */
  let joinOnReady: 'none' | 'rejoin' | 'fresh' = 'none'
  /**
   * 방 조회가 "없음"이라고 한 방(P2-34 ①) — 세션을 끝내기 전에 보낸 join의 서버 답을 기다린다. room-not-found면 떠나고,
   * room-state면(방이 있다) 세션을 그대로 둔다. 조회의 0건만으로는 끝내지 않는다(조회와 서버가 다르게 볼 수 있다).
   * live: 끊김 없는 연결에 보낸 확인 — 끊긴 채면 재연결 rejoin이 답을 받고, 그 rejoin의 일시 오류·재시도 소진은 평소대로 다룬다
   */
  let goneCheck: { roomId: string; live: boolean } | null = null
  /** 마지막으로 ready가 된 내 clientId (끊긴 뒤 시그널링이 clientId를 비워도 남는다) */
  let selfId: string | null = null
  /**
   * 끊길 때 방송(관람자 PC)을 유지해 둔 clientId. 끊긴 동안은 clientId가 비어 isBroadcaster가 꺼지지만 방송을 멈추지 않고,
   * 다음 ready가 같은 id의 재개면 그대로, 아니면 관람자 PC를 닫고 새 id로 다시 offer한다
   */
  let heldBroadcastId: string | null = null
  /** 끊길 때 관람 수신을 유지해 둔 clientId — 다음 ready가 같은 id의 재개면 유지, 아니면 닫는다 */
  let heldViewerId: string | null = null
  /** 이 합주실 입장(세션)에서 이미 띄운 폴백 알림 — 입장·퇴장 때 비운다. 테스트 모니터와는 따로 센다(#251 리뷰 Low-5) */
  const shownFallbackNotices = new Set<string>()

  // ---------------------------------------------------------------- 조회

  /** 지금 방의 join 메시지 (방 밖이면 null). isRejoin: 재연결 재입장 — 서버 세션 재개 대상 */
  function joinMessage(isRejoin: boolean): SignalPayload | null {
    const c = store.getSnapshot().connection
    if (!c.currentRoomId) return null
    // isHost/userId는 구 서버 호환용. 새 서버는 무시하고 auth 토큰과 DB로 판정한다.
    return {
      type: 'join',
      roomId: c.currentRoomId,
      nickname: c.nickname,
      isHost: c.isRoomHost,
      userId: host.userId(),
      ...(roomPassword ? { password: roomPassword } : {}),
      ...(isRejoin ? { isRejoin: true } : {}),
    }
  }

  /** 끊겨 재개를 기다리며 방송을 유지하는 중인가 (그동안 방송 효과는 isBroadcaster=false여도 멈추지 않는다) */
  function holdsBroadcast(): boolean {
    return heldBroadcastId !== null
  }

  /** 유지해 둔 방송을 놓는다 (연주 중단 — 방송은 부르는 쪽이 멈춘다) */
  function dropBroadcastHold(): void {
    heldBroadcastId = null
  }

  /**
   * 같은 폴백 알림은 합주실 입장마다 한 번만: 이번 입장에서 처음이면 그 알림을, 이미 띄웠거나 알릴 것이 없으면 null
   * (연주를 멈췄다 다시 시작하면 다시 띄우지 않는다)
   */
  function fallbackNoticeOnce(notice: string | null): string | null {
    if (!notice || shownFallbackNotices.has(notice)) return null
    shownFallbackNotices.add(notice)
    return notice
  }

  // ---------------------------------------------------------------- 명령

  function join(roomId: string, isHost?: boolean, password?: string | null): void {
    if (!host.isOpen()) {
      store.patch('connection', { joinFeedback: NOT_CONNECTED_FEEDBACK })
      return
    }
    roomPassword = password || null
    rejoining = false
    goneCheck = null
    // 새로 들어가면 앞 세션이 끝난 이유(로그인 만료 등)의 안내는 내린다
    if (store.getSnapshot().local.sessionEnded) store.patch('local', { sessionEnded: null })
    // 새 입장 = 새 세션: 폴백 알림을 다시 띄운다
    shownFallbackNotices.clear()
    // 음소거(마스터·내 입력)는 앞 방에서 이어지지 않는다(사용자 결정 2026-12-01). 볼륨·모니터·클릭 설정은 그대로.
    // 미니 플레이어 복귀·재연결·"다시 입장"은 여기를 지나지 않아 유지된다
    store.patch('mixer', { masterMuted: false })
    const session = host.session()
    if (session.getState().inputMuted) session.setInputMuted(false)
    // 이 연결에서 직접 join을 보낸다 (ready 전이면 큐에 넣었다가 보낸다)
    joinOnReady = 'none'
    clearBusyRetry()
    store.patch('connection', { currentRoomId: roomId, joinError: null, roomJoined: false, isRoomHost: isHost === true })
    sendJoin(false)
    store.patch('connection', { joinFeedback: JOINING_FEEDBACK })
  }

  function submitPassword(password: string): void {
    if (!store.getSnapshot().connection.currentRoomId || !password) return
    roomPassword = password
    store.patch('connection', { joinError: null })
    if (host.isOpen()) sendJoin(false)
    store.patch('connection', { joinFeedback: JOINING_FEEDBACK })
  }

  /** 정원 초과 등으로 거부된 입장을 같은 조건으로 다시 시도 (PR #23 L3) */
  function retryJoin(): void {
    if (!store.getSnapshot().connection.currentRoomId) return
    if (!host.isOpen()) {
      store.patch('connection', { joinFeedback: NOT_CONNECTED_FEEDBACK })
      return
    }
    store.patch('connection', { joinError: null })
    // 수동 재시도는 자동 재시도 횟수를 처음부터 다시 쓴다 (#189 리뷰 L-6)
    clearBusyRetry()
    sendJoin(false)
    store.patch('connection', { joinFeedback: JOINING_FEEDBACK })
  }

  function leave(): void {
    // 이미 나왔다(나가기 연타, 나가기 뒤 화면이 내려갈 때의 정리): leave를 다시 보내지 않는다. 연결만 살려 둔다
    if (store.getSnapshot().connection.currentRoomId === null) {
      host.restartSignaling()
      return
    }
    host.send({ type: 'leave' })
    goneCheck = null
    roomPassword = null
    joinOnReady = 'none'
    shownFallbackNotices.clear()
    clearBusyRetry()
    // 방 id를 먼저 비워야 시작 중인 엔진이 완료 시 "퇴장함"을 보고 스스로 내려간다 (H2)
    store.patch('connection', { currentRoomId: null, joinError: null, roomJoined: false })
    heldBroadcastId = null
    heldViewerId = null
    host.stopBroadcast()
    const session = host.session()
    // leave가 participant-left로 전파되므로 native-leave/stop-performing은 따로 보내지 않는다
    void session.stop({ notify: false })
    // 이미 멈춘 엔진의 안내(내려짐·엔진 멈춤·시작 실패·재연결 시간 초과)를 다음 방으로 끌고 가지 않는다
    session.clearError()
    host.closeViewers()
    host.resetRoomMedia()
    store.update((st) => ({
      chat: [],
      requests: EMPTY_REQUESTS,
      connection: { ...st.connection, isRoomHost: false, peers: [], joinFeedback: '' },
      roster: {},
      local: { ...st.local, localError: null },
      miniPlayer: { active: false },
    }))
    // 연결이 없는 채(재연결 대기 중·포기·밀려남) 나가면 방 밖에서는 아무도 다시 연결하지 않으므로 여기서 다시 연다.
    // restart는 연결(시도)이 살아 있으면 아무것도 하지 않는다 (P1-15b 리뷰 M-2)
    host.restartSignaling()
  }

  /**
   * 방 조회가 이 방이 없다고 했다(P2-34 ①): 바로 떠나지 않고 join을 다시 보내 서버 답으로 정한다 — room-not-found면 떠나고
   * (handleGoneCheckReply), room-state면 세션을 그대로 둔다. 재연결 중이면 ready 때 나가는 rejoin이 같은 답을 받는다.
   * 연결을 포기했거나(gave-up) 밀려났으면 서버에 물을 길이 없고 서버 세션도 이미 끝났으므로 바로 떠난다. 응답을 기다리는 동안은
   * 재연결 rejoin처럼 다룬다 — 방 조회 일시 실패(room-unavailable)는 화면을 바꾸지 않고 조용히 다시 묻는다
   */
  function confirmGone(roomId: string): void {
    const c = store.getSnapshot().connection
    if (c.currentRoomId !== roomId || goneCheck?.roomId === roomId) return
    if (canReenter(c.signalStatus)) {
      leave()
      return
    }
    const live = host.isOpen()
    goneCheck = { roomId, live }
    if (!live) return
    rejoining = true
    clearBusyRetry()
    sendJoin(true)
  }

  /**
   * 재연결 포기(gave-up)나 다른 창·기기에 밀려난(replaced) 뒤 같은 방에 새로 입장 (P1-15b).
   * replaced에서 부르면 서버가 이번엔 다른 쪽 연결을 닫는다(확인은 화면이 받는다). 서버 세션은 이미 정리됐고 엔진도 멈췄으므로
   * 방 안 상태(참가자·요청)를 비우고 시그널링을 다시 열어, ready가 되면 일반 입장 join을 한 번 보낸다.
   * 방 id·비밀번호·방장 여부·채팅·믹서 설정은 그대로 둔다.
   */
  function reenter(): void {
    const c = store.getSnapshot().connection
    if (!c.currentRoomId || !canReenter(c.signalStatus)) return
    rejoining = false
    goneCheck = null
    clearBusyRetry()
    heldBroadcastId = null
    heldViewerId = null
    host.stopBroadcast()
    host.closeViewers()
    joinOnReady = 'fresh'
    store.update((st) => ({
      connection: { ...st.connection, peers: [], roomJoined: false, joinError: null, joinFeedback: JOINING_FEEDBACK },
      roster: {},
      requests: EMPTY_REQUESTS,
    }))
    host.restartSignaling()
  }

  // ---------------------------------------------------------------- 시그널링 이벤트

  /** 연결·인증이 끝났다. resumed면 서버가 이전 세션(같은 clientId)을 이어 붙였다 */
  function ready(id: string, resumed: boolean): void {
    // 재연결: 이전 방에 다시 입장 (resumed면 서버는 이미 방에 있는 것으로 보고 상태만 다시 보낸다).
    // 포기 뒤 "다시 입장"이면 일반 입장 join (서버 세션이 없으므로 rejoin이 아니다)
    // 첫 연결이면 보내지 않는다: 입장 join은 join()이 이미 보냈다(ready 전이면 큐에 있다가 방금 나갔다)
    const mode = joinOnReady
    joinOnReady = 'none'
    const join = mode === 'none' ? null : joinMessage(mode === 'rejoin')
    rejoining = !!join && mode === 'rejoin'
    // 재개면 다음 room-state(서버가 재개 알림으로 보냄)에서 내 연주 상태를 서버 기준으로 맞춘다 (#180 리뷰 M-1)
    verifySelf = resumed
    if (join) host.send(join)
    // 끊길 때 유지해 둔 관람 수신(로그인 관람자): 같은 clientId로 재개됐으면 그대로 둔다 — 연주자 앱은 재개를 모르므로
    // (participant-left/joined 없음) 다시 offer하지 않고, 미디어(P2P)는 시그널링과 무관하게 이어진다. 재개가 아니면(새 clientId)
    // 연주자 앱이 새 id에 새로 offer하므로 옛 연결을 닫는다
    const heldViewer = heldViewerId
    heldViewerId = null
    if (heldViewer !== null && !keepHeldViewer(heldViewer, id, resumed)) host.closeViewers()
    // 방송 담당이 끊겼다 돌아옴: 같은 id로 재개면 관람자 PC를 그대로 둔다(peers도 유지해 두었으므로 syncViewers가 아무것도 바꾸지 않고,
    // room-state가 그 사이 나간 관람자만 뺀다).
    // 참고(#195 리뷰 L-2): 서버 재개는 welcome(임시 id) → welcome(재개 id) 순이라, 임시 id 동안 broadcasterOf가 나를 담당으로 보고
    // 방송 효과가 start()(이미 active라 syncViewers no-op)를 한 번 부를 수 있다. 유지 중이라 stop()은 막혀 있어 무해하다.
    // 새 id(재개 실패)나 그 사이 연주가 멈춤·담당이 바뀜이면 방송을 멈추기만 한다. 새 id면 아래 session.welcome이 엔진을
    // 다시 시작하고(phase idle → running, start-performing), 그때 방송 효과가 start()로 새 id에서 다시 offer한다.
    // 여기서 바로 offer하면 서버가 아직 연주자가 아닌(start-performing 전) 새 id의 offer를 버린다 (#195 리뷰 L-1)
    const heldBroadcast = heldBroadcastId
    heldBroadcastId = null
    if (heldBroadcast !== null && (!store.getSnapshot().derived.isBroadcaster || !keepHeldViewer(heldBroadcast, id, resumed))) {
      host.stopBroadcast()
    }
    selfId = id
    // resumed && 같은 id → 엔진 유지 + descriptor 재전송, 아니면 새 id로 엔진 재시작
    void host.session().welcome(id, resumed)
  }

  /** 연결이 끊겼다 (재연결 여부와 무관) */
  function closed(): void {
    // 방 안에서 끊겼으면 다음 ready에서 다시 입장한다 ("다시 입장"으로 연 연결이면 일반 입장 그대로)
    if (store.getSnapshot().connection.currentRoomId !== null && joinOnReady === 'none') joinOnReady = 'rejoin'
    // 보낸 사라짐 확인의 답은 이제 재연결 rejoin이 받는다 — 그 rejoin의 일시 오류는 평소대로 다룬다
    if (goneCheck) goneCheck = { ...goneCheck, live: false }
    // 방송 담당이면 재개를 기다리며 방송을 유지한다(방송 효과가 isBroadcaster=false여도 멈추지 않음). 관람자 목록(peers)도
    // 비우지 않는다 — 비우면 재개 직후 room-state 전에 syncViewers([])가 관람자 PC를 모두 닫는다
    heldBroadcastId = holdBroadcastOnClose({ isBroadcaster: host.wasBroadcaster(), selfId: selfId })
    if (heldBroadcastId === null) store.patch('connection', { peers: [] })
    // 로그인 관람자, 그리고 재개 토큰을 받은 익명 관람자(P2-18c)는 세션 재개(같은 clientId)를 요청하므로 관람 수신 연결을 유지해 둔다
    // (재개되면 재협상 없이 소리가 이어진다). 재개 수단이 없으면(구 서버 등) 지금 닫는다. 재개 여부는 ready에서 판정한다
    heldViewerId = holdViewerOnClose({ canResume: host.canResume(), selfId: selfId, hasViewer: host.hasViewer() })
    if (heldViewerId === null) host.closeViewers()
    // 엔진(UDP 메시)은 유지한다. 재연결/세션 재개 여부는 ready에서 결정 (M6)
    host.session().connectionLost()
  }

  /**
   * 재연결 예산(35초, 서버 세션 유예 30초 + 여유)을 넘겼다: 서버 쪽 세션은 이미 정리됐으므로 엔진도 멈춘다.
   * 다른 창·기기에 밀려났을 때(replaced)도 같다. 화면은 signalStatus='gave-up'/'replaced'를 보고 "다시 입장" 안내를 띄운다.
   */
  function gaveUp(): void {
    heldBroadcastId = null
    host.stopBroadcast()
    heldViewerId = null
    host.closeViewers()
    void host.session().stop({ notify: false })
    goneCheck = null
  }

  // ---------------------------------------------------------------- 방 메시지

  /**
   * 방 조회가 "없음"이라고 해 보낸 join의 답(P2-34 ①)이면 여기서 끝낸다(true) — 서버가 없다고 하면 떠나고, 일시 오류면 조용히
   * 다시 묻고, 재시도를 다 쓰면(방 조회 장애) 네트워크 오류처럼 세션을 그대로 두고 "다시 입장" 화면을 띄우지 않는다(#293 리뷰 L-2).
   * 어떤 답으로 끝나든 확인 상태를 푼다 — 그래야 다음 "없음" 조회가 다시 묻는다.
   * false면 평소 처리로 간다: 이 확인과 무관한 메시지, room-state, 끊긴 뒤의 rejoin이 받은 답(재시도·소진)
   */
  function handleGoneCheckReply(p: SignalPayload): boolean {
    const check = goneCheck
    if (check === null) return false
    const reply = reduceGoneCheckReply(p, check.roomId, busyRetry.count)
    if (!reply) return false
    const roomId = check.roomId
    if (reply.kind === 'retry' && check.live) {
      scheduleBusyRetry(roomId, reply.delayMs)
      return true
    }
    if (reply.kind !== 'retry') goneCheck = null
    if (reply.kind === 'leave' && store.getSnapshot().connection.currentRoomId === roomId) {
      console.log('[ROOM] 서버도 방이 없다고 함 — 퇴장:', roomId.slice(0, 8))
      leave()
      return true
    }
    if (reply.kind === 'keep' && p.type !== 'room-state' && check.live) {
      // 답을 못 받은 채 끝난 확인: 입장 오류 화면 없이 그대로 둔다
      clearBusyRetry()
      rejoining = false
      return true
    }
    return false
  }

  /**
   * 이 메시지를 리듀서(reduceRoomSignal)에 넘길 때의 재입장 문맥. 재개 직후의 내 연주 상태 확인은 room-state 하나에만 쓰므로
   * room-state를 넘기면 그 표시를 내린다
   */
  function signalContext(p: SignalPayload): Pick<SignalContext, 'rejoining' | 'busyRetryCount' | 'verifySelfPerforming'> {
    const ctx = { rejoining, busyRetryCount: busyRetry.count, verifySelfPerforming: verifySelf }
    if (p.type === 'room-state') verifySelf = false
    return ctx
  }

  /** 리듀서가 돌려준 효과 중 입장 쪽(비밀번호 사본·재입장 대기·자동 재시도)이면 실행하고 true. 나머지는 false — RoomProvider가 실행한다 */
  function runEffect(e: RoomEffect): boolean {
    switch (e.type) {
      case 'clear-password': roomPassword = null; return true
      case 'remember-password':
        if (roomPassword) rememberRoomPassword(e.roomId, roomPassword)
        return true
      case 'set-rejoining': rejoining = e.value; return true
      case 'clear-busy-retry': clearBusyRetry(); return true
      case 'schedule-busy-retry': scheduleBusyRetry(e.roomId, e.delayMs); return true
      default: return false
    }
  }

  /** 자동 재입장 예약을 지운다 (언마운트 뒤 join을 보내지 않게) */
  function dispose(): void {
    clearBusyRetry()
  }

  // ---------------------------------------------------------------- 내부

  function sendJoin(isRejoin: boolean): void {
    const join = joinMessage(isRejoin)
    if (join) host.send(join)
  }

  function clearBusyRetry(): void {
    if (busyRetry.timer) clearTimeout(busyRetry.timer)
    busyRetry = { count: 0, timer: null }
  }

  /** 일시 오류(password-busy·room-unavailable): 같은 조건으로 다시 입장 시도를 예약한다 */
  function scheduleBusyRetry(roomId: string, delayMs: number): void {
    const retry = busyRetry
    retry.count++
    if (retry.timer) clearTimeout(retry.timer)
    retry.timer = setTimeout(() => {
      retry.timer = null
      if (store.getSnapshot().connection.currentRoomId !== roomId) return
      // 재연결 중이면 rejoin 그대로 다시 보낸다(방 조회 실패 room-unavailable 재시도)
      const join = joinMessage(rejoining)
      if (join && host.isOpen()) host.send(join)
    }, delayMs)
  }

  return {
    // 조회
    joinMessage, holdsBroadcast, dropBroadcastHold, fallbackNoticeOnce,
    // 명령
    join, submitPassword, retryJoin, leave, confirmGone, reenter,
    // 시그널링 이벤트
    ready, closed, gaveUp,
    // 방 메시지
    handleGoneCheckReply, signalContext, runEffect,
    dispose,
  }
}

/** 입장·재입장·재연결 컨트롤러 (`createJoinLifecycle`이 만든다) */
export type JoinLifecycle = ReturnType<typeof createJoinLifecycle>
