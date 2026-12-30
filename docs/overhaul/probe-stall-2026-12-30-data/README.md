# 멈춤 재현 원자료 (2026-12-30 20:47 ~ 12-31 04:41 KST)

[probe-stall-2026-12-30](../probe-stall-2026-12-30.md)의 수치가 나온 자료다. 개발 PC 한 대(LG gram 15ZD90T, Core Ultra 5 225H 논리 프로세서 14개, 전원 연결, 하이퍼바이저 켜짐), `ui_load_probe` release 빌드, 엔진 6개, 화면·부하 없음, 실행마다 120초.

| 파일 | 내용 |
|---|---|
| `runs-c-heat.jsonl` | 열 낸 뒤(직전 100초 동안 코어 0~3을 헛돌림), 0~3에 묶음, 20실행 |
| `runs-c-pinned.jsonl` | 0~3에 묶음, 60실행 |
| `runs-c-free.jsonl` | 묶지 않음, 60실행 |
| `runs-d-pinned.jsonl` · `runs-d-free.jsonl` · `runs-d-spin.jsonl` | 번갈아 돌린 20라운드: 묶음 · 묶지 않음 · 묶음 + `--stall-spin` |
| `c-*-log.txt` · `d-interleaved-log.txt` | 실행마다 한 줄(스크립트의 stdout) |
| `stalled-runs.jsonl` | 0.1초 넘게 멈춘 8실행의 프로브 JSON에서 `stall`(사건·멈춘 스레드·OS 값) · `callback` · `conceal` · `bufferMs` · `levels` · `xruns` · `workerWake` 절 |

`runs-*.jsonl` 한 줄 = 실행 하나: `startedAt`(UTC), `lateMaxUs`(콜백 늦음 최대), `concealPct`, `gapMax`(레벨 묶음 간격 최대 ms), `stallMax`(프로브 `stall.maxUs`), `incidents`(프로브가 적은 사건), `outsideBeats`(**바깥 증인** — 재현 스크립트의 10 ms 타이머가 100 ms 넘게 빈 때와 길이), `systemCpuPct`(PC 전체).

읽을 때 알아 둘 것:

- 스크립트는 [`scripts/probe-stall/`](../../../scripts/probe-stall/)에 있다: `campaign.mjs`(실행기 + 바깥 증인), `spin.js`(열 내기), `analyze.mjs`(조건별 요약), `freeze.ps1`(프로브를 밖에서 얼렸다 푸는 견줌 실행).
- 바깥 증인은 프로브의 **부모 프로세스**이고 묶지 않았다. Node `setInterval(10 ms)` + `performance.now()` — 이것도 타이머로 깨는 스레드다.
- **묶은 조건과 묶지 않은 조건은 띄우는 길이 다르다**: 묶은 쪽은 `cmd /c start /affinity f /wait /b <프로브>`, 묶지 않은 쪽은 프로브를 바로 띄웠다.
- 이 자료의 프로브는 사건에 `harness: true/false`를 적던 판이다. 리뷰 뒤 그 칸을 없애고 `side`(`engine` · `idleSystem` · `unknown` · `watchOnly`)로 바꿨다 — 8실행은 지금 규칙으로 모두 `idleSystem`이다(유휴 최소 92.3~97.7%, 프로세스 CPU 8.2~27.5%).
- 실행별 프로브 JSON 전체(200개, 5 MB)와 실행별 Windows 이벤트 로그 발췌는 싣지 않았다.
