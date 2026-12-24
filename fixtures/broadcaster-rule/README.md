# broadcaster-rule — 방송 담당 규칙 공용 예시

관람 방송을 내보내는 연주자("방송 담당")를 정하는 규칙의 예시 묶음이다. **서버와 앱이 같은 파일로 시험한다** — 둘의 답이 다르면
관객 PA(P2-30) 구독이 거부된다(설계 [audience-pa-design.md](../../docs/overhaul/audience-pa-design.md) 2.1절).

규칙: 연주 중인 방장이 있으면 방장, 없으면 연주 중인 연결 가운데 id 사전순(UTF-16 코드 유닛 — JS 기본 `sort()`) 최소. 연주자가 없으면 `null`.

| 쓰는 곳 | 함수 | 시험 |
|---|---|---|
| 서버 | `server/src/signaling/paMix.ts` `expectedBroadcasterOf` | `server/test/pa-mix.test.ts` |
| 앱 | `client/src/native/broadcastLogic.ts` `selectBroadcaster` | `client/src/native/broadcasterRule.test.ts` |

`cases.json`: `[{ name, performers: [{ id, isHost }], expected }]`. 규칙을 바꾸면 이 파일과 두 구현을 같은 PR에서 고친다.
