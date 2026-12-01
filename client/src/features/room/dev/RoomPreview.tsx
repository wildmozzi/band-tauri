import { useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
// 화면은 앱과 같은 지연 묶음에서 받는다 — 여기서 정적으로 import하면 화면 코드가 웹 첫 화면과 함께 쓰는 묶음으로 올라간다(e2e/bundle-budget)
import { DesktopRoom } from '../components/desktop/desktopRoomLoader'
import { SpectatorRoom } from '../components/spectator/SpectatorRoom'
import { DEFAULT_MIX } from '../roomDetailModel'
import { RoomRuntimeContext, type RoomActions, type RoomRuntime } from '../state/roomHooks'
import { RoomSessionStore } from '../state/roomSessionStore'
import { PREVIEW_ROOM, PREVIEW_VIEWS, isWebView, previewRoomState, type PreviewView } from './previewState'

/**
 * 조작하면 화면이 따라 바뀌는 명령만 가짜 스토어에 잇는다(믹서·모니터링·마이크·클릭 크기·채팅).
 * 나머지 명령(입장·연주 시작·요청 처리·녹음 등)은 아무 일도 하지 않는다 — 엔진·서버가 없다.
 */
function previewActions(store: RoomSessionStore): RoomActions {
  const mix = (peerId: string, fields: Partial<{ volume: number; pan: number; muted: boolean }>) =>
    store.patch('mixer', (m) => ({ mixSettingsMap: { ...m.mixSettingsMap, [peerId]: { ...(m.mixSettingsMap[peerId] ?? DEFAULT_MIX), ...fields } } }))
  const wired: Partial<RoomActions> = {
    setMixVolume: (peerId, volume) => mix(peerId, { volume }),
    setMixPan: (peerId, pan) => mix(peerId, { pan }),
    setMixMuted: (peerId, muted) => mix(peerId, { muted }),
    setMasterVolume: (masterVolume) => store.patch('mixer', { masterVolume }),
    setMasterPan: (masterPan) => store.patch('mixer', { masterPan }),
    toggleMasterMute: () => store.patch('mixer', (m) => ({ masterMuted: !m.masterMuted })),
    setMonitor: (isMonitoringEnabled, monitorGain) => store.patch('local', { isMonitoringEnabled, monitorGain }),
    toggleInputMuted: () => store.patch('perform', (p) => ({ inputMuted: !p.inputMuted })),
    setMetronomeVolume: (metronomeVolume, metronomeMuted) => store.patch('local', { metronomeVolume, metronomeMuted }),
    sendChatMessage: (message) =>
      store.update((s) => ({ chat: [...s.chat, { id: `chat-${s.chat.length}`, peerId: s.connection.clientId ?? 'me', nickname: s.connection.nickname, message, timestamp: 0 }] })),
  }
  const nothing = () => {}
  return new Proxy(wired, { get: (target, key) => target[key as keyof RoomActions] ?? nothing }) as RoomActions
}

const THEMES = ['dark', 'light'] as const

/**
 * 합주실 미리보기(/dev/room — 개발 서버와 e2e 빌드에만 있다). 엔진·서버 없이 가짜 상태로 화면을 그린다.
 * 데스크톱 앱 화면: ?view=performer(기본: 연주 중인 방장, 참여 요청이 온 모습) | member(연주 중인 일반 연주자) | viewer(앱에서 관람 중)
 * 웹 관람 화면: ?view=web(관람자) | web-host(웹으로 들어온 방장, 참여 요청이 온 모습) — 창을 1200×700(PC)·390×780(휴대폰)으로 본다
 * ?theme=dark(기본) | light — 테마는 이 화면의 바깥 컨테이너에만 건다(웹 화면 위아래의 사이트 내비게이션·바닥글은 옛 모양 그대로다).
 */
export function RoomPreview() {
  const [params] = useSearchParams()
  const view = PREVIEW_VIEWS.find((v) => v === params.get('view')) ?? ('performer' satisfies PreviewView)
  const theme = THEMES.find((t) => t === params.get('theme')) ?? 'dark'
  const runtime = useMemo<RoomRuntime>(() => {
    const store = new RoomSessionStore(previewRoomState(view))
    return { store, actions: previewActions(store) }
  }, [view])

  return (
    <div data-theme={theme} data-testid="room-preview">
      <RoomRuntimeContext.Provider value={runtime}>
        {isWebView(view) ? (
          <SpectatorRoom room={PREVIEW_ROOM} hostNickname="도윤" isHost={view === 'web-host'} onLeave={() => {}} />
        ) : (
          <DesktopRoom room={PREVIEW_ROOM} hostNickname="도윤" isHost={view === 'performer'} onLeave={() => {}} />
        )}
      </RoomRuntimeContext.Provider>
    </div>
  )
}
