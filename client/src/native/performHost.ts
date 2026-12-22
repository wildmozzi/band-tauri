/**
 * 연주 세션이 하위 객체(`PerformRelay`·`PeerConnector` …)에 넘겨 주는 공통 통로와 조회(형식만 — 런타임 코드 없음).
 * 세션이 한 번 만들어 조각마다 자기 콜백을 얹어 넘긴다(docs/frontend-architecture.md 3절 "연주 세션의 하위 객체").
 * 각 조각의 host 형식은 여기서 자기가 쓰는 것만 고른다(`Pick`) — 세션의 필드는 직접 만지지 않는다.
 */
export interface PerformHost {
  send(payload: Record<string, unknown> & { type: string }): void
  /** 연주 세션의 엔진이 돌고 있는가 */
  isRunning(): boolean
  /** 세션의 start/stop 세대. 기다리는 사이 바뀌었으면 그 결과는 옛 엔진의 것이라 버린다 */
  generation(): number
  /** 세션의 엔진 커맨드 큐(시작·정지와 한 줄로) */
  enqueue<T>(fn: () => Promise<T>): Promise<T>
}
