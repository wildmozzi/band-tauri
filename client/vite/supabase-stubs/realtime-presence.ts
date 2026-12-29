/**
 * @supabase/realtime-js RealtimePresence 빈 구현 (vite/supabaseSlim.ts, UI A+ 3단계 — 첫 화면 gzip 약 0.6 kB).
 * 앱이 쓰는 Realtime은 DB 변경 알림(postgres_changes — 방 목록) 하나다. "누가 접속해 있는지"(presence)는 쓰지 않는다 —
 * 합주실의 접속자는 자체 시그널링 서버가 알린다. RealtimeChannel은 생성자에서 이것을 만들고 presenceState()에서 state만 읽는다.
 * 쓰면(track·untrack·presenceState) 바로 오류.
 */
function removed(): never {
  throw new Error('Supabase Realtime presence는 이 앱 번들에서 뺐습니다(vite/supabaseSlim.ts).')
}

export enum REALTIME_PRESENCE_LISTEN_EVENTS {
  SYNC = 'sync',
  JOIN = 'join',
  LEAVE = 'leave',
}

export default class RealtimePresence {
  state = {}

  constructor(channel: { track: unknown; untrack: unknown; presenceState: unknown }) {
    channel.track = removed
    channel.untrack = removed
    channel.presenceState = removed
  }
}
