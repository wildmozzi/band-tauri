# 멈춤 재현 원자료 — 둘째 밤 (2026-12-31 06:10 ~ 11:38 KST)

[probe-stall-2026-12-30](../probe-stall-2026-12-30.md) "둘째 밤" 절의 수치가 나온 자료다. 첫 밤([`probe-stall-2026-12-30-data/`](../probe-stall-2026-12-30-data/))과 같은 PC(LG gram 15ZD90T, Core Ultra 5 225H 논리 프로세서 14개, 전원 연결, 하이퍼바이저 켜짐), `ui_load_probe` release 빌드(`develop` 90d559a8), 엔진 6개, 화면·부하 없음, 실행마다 120초.

**첫 밤과 다른 점**: 모든 조건을 같은 길(`cmd /c start /affinity <마스크> /wait /b <프로브>`)로 띄웠다. 라운드마다 `pinned`(마스크 `f`) → `free`(마스크 `3fff` = 14개 전부) → 짝수 라운드에만 `spin`(마스크 `f` + `--stall-spin`) 순서로 60라운드 = 150실행.

| 파일 | 내용 |
|---|---|
| `runs.jsonl` | 실행마다 한 줄(150줄, 돈 순서) |
| `interleaved-log.txt` | 실행마다 한 줄(스크립트의 stdout) |
| `stalled-runs.jsonl` | 감지기가 `watchOnly`가 아닌 사건을 적었거나 바깥 증인이 밀린 6실행의 프로브 JSON에서 `stall`(사건·멈춘 스레드·OS 값) · `callback` · `conceal` · `bufferMs` · `levels` · `xruns` · `workerWake` 절 |
| `<실행>-events.txt` | 그 6실행 구간의 Windows 이벤트 로그(시각 · 로그 · 공급자 · ID). **빈 파일은 기록이 없었다는 뜻이다**(멈춘 pinned-054 · pinned-060, 그리고 free-047) |

`runs.jsonl` 한 줄: `arm`, `mask`, `round`, `startedAt` · `endedAt`(UTC — KST는 +9시간), `systemCpuPct`(PC 전체), `lateMaxUs`(콜백 늦음 최대), `xruns`, `concealPct`, `bufP50` · `bufMax`(ms), `gapMax`(레벨 묶음 간격 최대 ms), `stallMax`(프로브 `stall.maxUs`), `incidents`(프로브가 적은 사건: `cause`, `side`, 시작 Unix ms, 가장 긴 멈춤, 그 사이 OS 값), `outsideBeats`(**바깥 증인** — 실행 스크립트의 10 ms 타이머가 100 ms 넘게 빈 때와 길이).

읽을 때 알아 둘 것:

- 요약은 `node scripts/probe-stall/interleaved-stats.mjs docs/overhaul/probe-stall-2026-12-31-data/runs.jsonl`(조건별 멈춘 실행 수, 정확 이항 95% 구간, Fisher 정확 검정, 사건이 있는 실행, 시간대별 PC CPU).
- **멈춘 실행은 pinned-054(1.67초)와 pinned-060(0.16초) 둘이다.** 둘 다 `sleepersLate` / `idleSystem`.
- spin-030의 `processFrozen` / `unknown`은 **감지기가 잘못 적은 것**이다(감시 스레드만 밀렸다 — 장치 스레드는 최대 3.3 ms 늦었다). 이 자료를 낸 뒤 규칙을 고쳤고(장치 스레드가 멈췄을 때만 `processFrozen`), 자료의 딱지는 그대로 두었다.
- pinned-037 · spin-034 · free-047은 바깥 증인만(또는 감시 스레드와 함께) 102~177 ms 밀린 실행이다 — PC가 바빴고(코어 유휴 최소 0%) 장치 스레드는 제때 깼다.
- **통제하지 않은 것**: 사용자가 아침에 돌아와 PC를 썼다(`systemCpuPct`가 08~10시대에 오른다). 라운드 안 순서는 늘 같다.
- 실행별 프로브 JSON 전체(150개)는 싣지 않았다.
