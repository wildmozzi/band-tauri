# GOAL 기준별 검증 현황 (2026-11-20 감사, 2026-12-25 갱신, 2026-12-29 재감사)

[GOAL.md](GOAL.md)의 기준마다 **지금 무엇으로 검증되고 있고 무엇이 비어 있는지**를 적은 표다. 코디네이터가 다음 작업을 고를 때 근거로 쓴다.
사람이 해야 하는 확인은 [HUMAN-CHECKS.md](HUMAN-CHECKS.md)에 모았다.

- 기준 시점: 처음 감사는 `origin/develop` `dfd58bd`(2026-11-20). **2026-12-25 갱신**은 `origin/develop` `a06c8fd2`(#367 병합 뒤) 기준이다 — 표의 시험 이름·경로를 이 커밋에서 하나씩 다시 grep했고(크레이트 분리 뒤 `band-dsp`·`band-engine`·`band-diag-report` 위치), 없어진 파일·줄 번호는 고치거나 뺐다. GOAL 목표 문구는 바꾸지 않았다. 날짜는 한국 시간(KST)이다.
- **2026-12-29 재감사**는 `origin/develop` `692fad68`(#377 병합 뒤, `main`보다 151커밋 앞) 기준이다. 한 일과 하지 않은 일:
  - **이름 대조**: 이 문서의 Rust 시험·함수 이름 130여 개와 파일 경로를 스크립트로 코드와 맞췄다(있는지, `#[ignore]`인지). 없어진 이름 1개(이어 붙이기 시험, 아래 4절 음원 행)와 개수 1개(chaos 11 → 12)를 고쳤다. 나머지는 그대로 있다.
  - **직접 돌린 것**(이 PC, 디버그, `-j 4`): `cargo test`(네 크레이트 전체 — CI `rust` 잡과 같은 명령) → **시험 바이너리 37개, 906개 통과·실패 0·ignore 97**(ignore는 realtime·측정·장시간 — 아래 표에 표시). `server`의 `npm run build && npm test` → **1,112개 통과·실패 0·건너뜀 0**.
  - **돌리지 않은 것**: 실시간 시험(`#[ignore = "realtime: …"]`, CI `realtime` 잡), 60분 하네스·soak(야간), client vitest·Playwright(이 PR은 client를 건드리지 않는다 — develop push CI `52380211635`(2026-12-28, `5cdbcb0d`)의 녹색으로 대신한다). 이들은 아래에서 "CI에서 돈다"로만 적고 "이번에 확인"이라 쓰지 않는다.
  - **야간 수치**는 마지막 야간 실행 `52182090988`(2026-12-28 07:35 KST 시작, develop 코드)의 리포트 파일을 내려받아 옮겼다(② 칸에 "야간 12-28").
- 범위: GOAL 한 문장 목표의 웹 관람과 1~4절. 5절(품질 게이트)은 모든 PR의 CI 조건이라 이 표에서 다루지 않는다.
- 수치는 PR 본문을 다시 재지 않고 [BACKLOG.md](BACKLOG.md) 완료 기록에서 옮겼다(출처 칸에 ID·PR 번호).
- 경로 약어: `E/` = `client/src-tauri/crates/band-engine/`, `D/` = `client/src-tauri/crates/band-dsp/`(결정적 코어), `R/` = `client/src-tauri/crates/band-diag-report/`(진단 zip 도구, #309 M4), `A/` = `client/src-tauri/src/`(앱 — Tauri 커맨드·계약 시험), `C/` = `client/src/`, `S/` = `server/`.

## 상태 표기

| 표기 | 뜻 |
|---|---|
| **자동 충족** | CI 또는 하네스가 기준 수치를 판정하고 통과한다. 단, 가짜 장치·시뮬레이션·127.0.0.1 기준이다 |
| **자동 시험만(실장비 미확인)** | 동작을 확인하는 자동 시험은 있지만 GOAL 수치를 실장비·실네트워크로 잰 기록이 없다 |
| **측정 수단 없음** | 기준 수치를 재는 자동·수동 도구가 없거나, 있어도 판정에 쓰이지 않는다 |
| **미구현** | 기능 자체가 코드에 없다(파일 근거) |

2026-12-29 재감사는 맨 아래 "요약" 표에 **네 가지 판정**을 따로 달았다: **자동 증명**(CI가 GOAL 수치를 그대로 판정) / **시뮬레이션만**(가짜 장치·가상 시간·127.0.0.1로만 판정 — 실장비 값 없음) / **사람 필요**(자동으로는 잴 수 없다) / **증명 없음**(자동 시험도 사람 기록도 없다).

## CI에서 도는 곳 (`.github/workflows/ci.yml`)

| 잡 | 언제 | 무엇 |
|---|---|---|
| `rust` (Windows) | 모든 PR(엔진 경로 변경 시) | clippy 4구성 + `backend-wasapi` 단독 컴파일 검사 + `cargo test`(결정적 시험, `tests/sim`의 5분 하네스 `long_sim_6peers_5min` 포함) |
| `realtime` (Windows) | PR | `#[ignore = "realtime: …"]` 시험을 직렬로, 3회까지 재시도(벽시계 의존) |
| `rust-linux`, `loom`, `relay` | PR | 비Windows 구성, SeqCell 메모리 순서, 릴레이 서버 |
| `long-sim` | **야간 schedule** 또는 수동(`long_sim`) | `long_sim_6peers_60min` 6피어 60분 가상 시간 + `long_sim_seed_sweep_5min`(시드 변형 10개·시드 평균 래칫) |
| `soak` | **야간 schedule** 또는 수동(`soak`) | `soak_balanced`·`soak_ultra_low`·`soak_full`(전체 기능) 6엔진 실제 시계 60분 × 3 — 수동 실행은 `soak_only`로 하나만 고를 수 있다. 야간은 아래 주의대로 지금 2개만 돈다 |
| `nightly-report` / `nightly-watch` | 야간 schedule / develop push | 야간 long-sim·soak가 성공이 아니면 `nightly` 라벨 이슈(`scripts/nightly-issue.mjs`) / 마지막 schedule이 36시간을 넘으면 "돌지 않음" 이슈(MEASURE.md 8절) |
| `client`, `server`, `server-docker` | PR | vitest·lint·build·Playwright(chromium + 관람 경로 WebKit, `client` 잡 안), node:test, 서버 이미지 빌드 |

**야간 실행 현황 (2026-12-29 조회 — `gh run list --workflow ci.yml --event schedule`)**: 첫 schedule 실행 2026-11-21부터 거의 매일 돈다 — 37회 중 성공 36, 실패 1(`46609159211`, 2026-12-01 → 이슈 #271, 12-02 닫힘. `nightly` 라벨 이슈는 그 하나뿐). 야간 잡은 `main`의 워크플로로 돌지만 **`develop` 코드를 체크아웃해 잰다**(`ci.yml` long-sim·soak의 `ref`). 마지막 실행 `52182090988`(2026-12-28 07:35 KST 시작 — #374 엔진 레벨 묶음까지 든 develop): `Long sim`·`Soak (… × 2)` 잡 모두 success. 2026-12-29 09:43 KST에 조회했을 때 12-29 새벽 실행은 아직 시작 전이었다(GitHub schedule은 3~6시간 늦게 뜬다 — 12-17·12-22에도 09시대에 시작). 그래서 아래 "자동 충족" 중 60분 기준(1-3·1-4·2-3)은 **매일 develop에서 다시 판정된다**. 단, 야간이 쓰는 잡 정의는 `main`의 것이라 **`soak_full`(P1-14c, #362)은 `ci.yml` 변경이 `main`에 들어간 뒤부터 야간에 든다** — 그 전까지는 수동 실행(`soak_only=full`) 기록뿐이다(잡 이름도 `main`에서는 "× 2").

---

## 0. 웹 관람 (한 문장 목표 "웹 사용자는 그 합주를 관람한다")

| 지표 | ① 자동 검증 | ② 최근 측정값·출처 | ③ 상태 | ④ 빈틈 → 닫는 방법 |
|---|---|---|---|---|
| 웹 브라우저로 합주 관람(소리 듣기, 재연결) | `client/e2e/web-viewer.e2e.ts`(협상·내려짐·서버 재시작·방 종료·390px, P2-18 #189) — **chromium + WebKit**(CI Linux, P3-24 #244) · `client/e2e/mobile-layout.e2e.ts`(390/360/768/1024 넘침·터치 44px) · `C/features/room/state/useViewerAudio.test.tsx`·`viewerHold.test.ts`·`anonResume.test.ts` · `S/test/ws-resume-anon.test.ts` | 운영 웹에서 익명 관람 입장 화면 확인(P3-21, 2026-11-20). 실제 연주 소리를 웹에서 들은 기록 없음 | 자동 시험만(실장비 미확인) | ① 실제 연주자 앱 ↔ Vercel 웹 청취, iOS Safari — [사람] E(P2-18e). ② WebKit e2e — 자동 완료(P3-24 #244, 사파리 엔진 호환·레이아웃만. 자동재생·오디오 잠금 해제는 여전히 [사람] E). ③ 회사망·대칭 NAT 관람은 TURN이 없어 실패할 수 있음(P2-18d 미룸) |

## 1. 지연

| 지표 (목표) | ① 자동 검증 | ② 최근 측정값·출처 | ③ 상태 | ④ 빈틈 → 닫는 방법 |
|---|---|---|---|---|
| **로컬 처리 지연** `estLatencyMs` (ASIO 128/2.5ms ≤ 8ms, WASAPI 독점 ≤ 15ms, 공유 ≤ 30ms) | `E/tests/loopback.rs` `est_latency_budget_table`(결정적, 가짜 장치로 ASIO 128·WASAPI 독점 144/96·IAudioClient3 공유 128·**cpal WASAPI 공유 폴백 10ms(48k 480 / 44.1k 441)** 행을 목표와 비교 — 폴백 48k 2.5/5/10ms 프레임 22.5/25.0/30.0ms, 44.1k 2.5/5ms 22.65/27.75ms ≤ 30, #250) · `impulse_latency_matches_estimate`, `link_end_to_end_latency_128_2_5ms`(realtime) · `E/tests/measure.rs` `loopback_known_delay_within_half_ms`(realtime, 루프백 측정 도구 자체의 정확도) | ASIO 128/2.5 est **7.83ms**(계산), WASAPI 독점 실장치 est **7.50ms** — P1-0(#11). WASAPI 공유 실측 기록 없음 | 자동 시험만(실장비 미확인). ASIO는 실장치로 연 적이 없다 | ① 하드웨어 루프백으로 숨은 지연(보정값) 측정 — [사람] B(P1-1a·P1-11). ② cpal 공유 폴백 행 — 완료(#250). 단 **44.1kHz 장치 + 프레임 10ms(안정 프리셋) 폴백은 32.75ms로 공유 30ms 초과**(리샘플러 고음질 2.75ms 포함, 표에 참고 행) — 목표 범위·프리셋 조정은 [결정] |
| **입→귀 총 지연** (같은 도시 ≤ 25ms, 원거리 ≤ 40ms) | `E/tests/measure.rs` `echo_round_trip_reflects_proxy_delay`(realtime, 지연 프록시로 에코 왕복 검증)·`echo_flow_consent_measure_auto_stop`(기본 시험, 동의·자동 정지 흐름) · `C/features/room/earLatency.test.ts`, `client/e2e/ear-latency.e2e.ts`(화면 추정식) | 실회선 값 없음. 화면 추정식만 완료(P2-8 #112, P2-8b #149) | 자동 시험만(실장비 미확인) | 실제 두 PC 에코 측정 — [사람] C(P1-7, 같은 LAN)·D(P1-8, 원거리). 화면 추정값과 에코값 ±5ms 대조(P2-8)도 같은 세션에서 |
| **지터 버퍼 추가 지연** (안정 회선 중앙값 ≤ 1프레임 + p95 지터) | `E/tests/sim/long.rs` `long_sim_6peers_5min`(PR마다)·`long_sim_6peers_60min`(야간)의 GOAL 1절 판정(`goal_delay_limit` 첫·마지막 창 — 안정 회선 피어 #0·#2·#3·#4·#5에 건다. 분류는 `LineClass` 한 곳: 지터 분포가 유계면 안정, 꼬리 긴 분포(지수·파레토)면 꼬리 지터) · 꼬리 지터 피어 #1은 1절 대상 밖(P1-6d)이라 대신 상한 판정(`TailDelay`·`TailDelayLast`: 늦은 패킷 예산을 뺀 bufferMs ≤ 1F + p95 지터, `TailCap`: 예산 ≤ 1F, 예산을 뺀 누적 ≤ 1ms)과 2절 은닉·언더런, 그리고 **회귀 방지 래칫**(GOAL 기준이 아니다 — 지금 동작의 관측 분포 + 여유. 위 상한은 예산을 지연에서 빼고 `TailCap` 한도는 코드 상한과 같아서 예산이 0~1F 안에서 커지거나 내려오지 않는 회귀를 못 본다, PR #248 리뷰 M1): `TailLevel` 기본 조건 구간 예산 중앙값 ≤ 0.65F, `TailDecay` 지터 계단이 풀린 뒤 그 이하로 내려오기까지 ≤ 60s, `TailTotal`·`TailTotalLast` 예산을 포함한 첫·마지막 창 bufferMs ≤ 1절 한도 + 1.25ms, 시드 스윕에서는 예산 수준 시드 평균 ≤ 0.48F(5개 이상일 때) · 시드 안정성 `long_sim_judgement_is_seed_stable`(PR마다, fixture와 다른 시드 변형 1개 — 변형 0은 `long_sim_6peers_5min`)·`long_sim_seed_sweep_5min`(야간 `long-sim` 잡, 변형 10개 + 시드 평균 래칫)·`_60min`(수동) · 지터 단위 시험 `band_dsp::jitter::tests`(`client/src-tauri/crates/band-dsp/src/jitter/mod.rs`) · `E/tests/sim/chaos.rs` 12개(`chaos_reorder_storm` … `chaos_stale_replays`) | **야간 12-28**(`52182090988`): 60분 하네스 GOAL 전 항목 PASS — 안정 회선 여유 최소 +0.23ms(첫 창)·+0.20ms(마지막 창, 둘 다 #3), 꼬리 지터 #1 예산을 뺀 여유 +2.16·+2.19ms. soak 버퍼 p50/p99 **6.19/8.26ms**(기본)·**4.44/5.50ms**(초저지연). (처음 기록: P1-6c #65, P1-14 #110) | 자동 충족(시뮬레이션·가짜 장치). Known 래칫 예외 없음(P2-16d: 꼬리 지터 피어 #1은 P1-6d 결정대로 1절 대상 밖 — 상한·2절 판정으로 바꿈). 5분 시드 변형 40개 전부 PASS: 안정 회선 1절 여유 최소 +0.02ms(#3, 2.5ms 프레임·지터 5ms), 꼬리 지터 #1은 예산을 뺀 여유 ≥ +1.65ms·은닉 ≤ 1.16%(이전 규칙이면 40개 중 19개 FAIL). **꼬리 지터 #1 회귀 래칫의 근거**(2026-11-20, 5분 40시드 / 60분 10시드): 예산 수준 1.50~2.50ms(시드 평균 2.01ms) / 2.00ms → 한도 3.25ms(0.65F), 시드 평균 한도 2.40ms(0.48F). 감쇠 5~35s / 5~26s → 60s. bufferMs − 1절 한도 첫 창 −1.12~+0.69 / −0.25~+0.10ms, 마지막 창 −0.88~+0.49 / −0.16~+0.17ms → +1.25ms. 변형 실험(5분 변형 0~4, 엔진은 작업 트리에서만 바꿈): 예산 내림 끔(1F 고착, 마지막 창 한도 초과 +2.47~+2.82ms)은 수준·감쇠·총 지연 셋 다 5/5 실패(60분도 실패), 예산 상한 2F는 `TailCap` 5/5 실패, 느린 내림만 끔·내림 문턱 0.6 → 0.3(수준 +0.5ms, 지연 +0.3ms 안팎)은 실행 하나의 한도로는 통과하고 시드 평균(0.53F·0.54F)으로 실패 — 즉 **PR CI(시드 2개)는 큰 회귀(고착·상한)만 잡고, 작은 상승은 야간 스윕이 잡는다.** 엔진을 의도해서 바꿔 분포가 움직이면 스윕을 다시 돌려 한도를 고친다(`long.rs` `TAIL_LEVEL_MAX_F` 위 주석). **안정 회선 #3의 여유가 작은 이유**(40시드 첫 창 +0.11~+0.30ms, 마지막 창 +0.02~+0.31ms, 최소는 변형 30 마지막 창. 60분 2시드 최소 +0.20ms): 한도는 1F 2.5ms + p95 지터 6.28~6.43ms ≈ 8.84ms이고, bufferMs는 목표 8.56ms = 지터 추정 6.75ms(0.25ms 격자, 측정 p95보다 약 0.4ms 위) + 소비자 여유 1.50ms + 삽입 문턱·여유 0.31ms를 따른다. 프레임과 무관한 고정 몫 1.81ms가 2.5ms 프레임 한도의 72%를 써서 구조상 여유가 약 0.28ms뿐이고, 시드에 따라 지터 추정이 한 칸 위(7.00ms, 목표 8.81ms — 변형 1·4·15)거나 bufferMs 중앙값이 목표보다 0.1~0.15ms 위면 +0.0xms가 된다. 조정해서 맞춘 값이 아니라 실측이며, **이 피어의 목표를 격자 한 칸(0.25ms) 올리는 엔진 변경은 시드에 따라 1절 초과로 걸린다** — 5ms 프레임 안정 회선(#0·#2·#4·#5)은 여유 ≥ +0.58ms. **줄일 수 있는 몫 조사**(2026-12-25, [overhaul/jitter-small-frame-margin-2026-12-25.md](overhaul/jitter-small-frame-margin-2026-12-25.md), 5분 40시드·60분 10시드): 안전하게 줄일 몫 없음 — 엔진·래칫 변경 없음. 지터 추정 6.75ms가 늦은 패킷이 0이 되는 경계 바로 위라(6.50ms에서 은닉 +0.045%p, 7.00ms는 이득 없음) 격자·지연 창·삽입 문턱·오름 히스테리시스 어느 것을 줄여도 여유 +0.1ms당 은닉 약 +0.015%p·언더런 0.0008 → 0.003~0.014%의 같은 맞바꿈이고, 은닉 마감 여유 1.5 → 1.25ms는 실측 기상 모델에서 xrun 8 → 20회(프레임과 무관한 몫). 60분 10시드 #3 여유 +0.19~+0.25ms | 실회선 유선 LAN에서 `bufferMs` 기록 — [사람] C |
| **지연 누적** (60분 동안 `bufferMs`가 목표 ±3ms 밖으로 1분 이상 머물지 않음, ±200ppm) | `E/tests/sim/long.rs`: `BAND_MS = 3.0`·`BAND_MAX_S = 60.0`(`band_ok`), `accum_ok`(처음·끝 차 ≤ 1ms), 피어 드리프트 −200~+200ppm · `E/src/engine/worker/tests.rs` `device_clock_recovers_*` · 실제 시계: `soak.rs`(드리프트는 가짜 장치 시계 차) | **야간 12-28**: 띠 밖 최장 연속 4.8초(한도 60초)·총 1.5%(한도 10%)·처음↔끝 창 차 0.08ms(한도 1ms) — 최악 피어 기준. (처음 기록: P1-6a #58) | 자동 충족(시뮬레이션) | 실제 장치 시계 차(USB 인터페이스 ↔ 내장)에서 60분 — 자동 불가, [사람] C의 "60분 합주"에서 진단 zip `timeline.jsonl` 확인 |

## 2. 안정성

| 지표 (목표) | ① 자동 검증 | ② 최근 측정값·출처 | ③ 상태 | ④ 빈틈 → 닫는 방법 |
|---|---|---|---|---|
| **손실 1% 은닉** (≤ 1.5%, 청감상 끊김 없음, Opus PLC/FEC) | `E/tests/sim/long.rs` 피어 #0(무작위 손실 1%, `LossRule::Goal`) · `E/tests/sim/loss_codec.rs` `loss_feedback_sim`·`loss_feedback_sim_music` · `E/tests/loopback.rs` `loopback_loss5_jitter20_drift`(realtime) · `E/tests/loss_feedback.rs`(2개 모두 realtime — `rust` 잡에서는 돌지 않고 `realtime` 잡에서만 돈다) | **야간 12-28**: 손실 1% 회선(#0) 은닉 **0.98%**, 무작위 손실 ≤ 1% 회선 최악 1.07%(꼬리 지터 #1), 언더런 몫 최대 0.03%(한도 0.5%). 단 하네스 코덱은 PCM16이라 **Opus PLC가 실제로 메우는 소리는 모델에 없다**(리포트 "모델 한계") | 수치는 자동 충족(시뮬레이션). **청감은 미확인** | ① "Opus FEC"는 실제로 동작하지 않는다(CELT 전용 모드라 FEC = PLC, P2-17b) — GOAL 문구 정정 또는 RED류 중복 전송은 [결정], P2-17h 실회선 측정 뒤. ② 손실 회선 청취 — [사람] D(P1-4e, P2-17). ③ 실회선 손실 모양 수집 — [사람] C/D 진단 zip → `R/examples/loss_shape_estimate.rs`. ④ 진단 zip(format 3)에 리버퍼 횟수·소리 없던 시간 실측(`rebuffers`·`rebufferMs`)이 남아 결과표 2-1이 기대치 추정 대신 실측으로 가른다(상한 ≤ 1.5%일 때만 충족 유지, #250) |
| **권장 설정 xrun** (WASAPI 독점, 30분 0회) | 실시간 경로 정적 검사 `E/tests/architecture/`(RT 할당·락·syscall 금지) · `E/tests/rt_alloc.rs` · `soak.rs`가 xrun을 **세지만 판정에서 제외**(공유 VM 기상 지연, P1-14 #123) · 하네스 6피어 60분 xrun 0(실측 기상 모델, P2-17g #209) | **야간 12-28**: soak xrun 4(기본)·6(초저지연), 6엔진 합·GitHub VM — 판정 제외(가짜 장치의 기상 지연이라 실제 장치와 무관). 60분 하네스 xrun 0 | **측정 수단은 있으나(진단 줄 `xrun N`, 진단 zip → 결과표 2-2 판정) 실장비 30분 기록 없음** | 자동으로는 닫을 수 없다(실제 장치 콜백이 필요). [사람] A1(내장 장치 WASAPI 독점 30분)·B4(USB 인터페이스) — P1-0, P1-14. **운영 배포를 막는 확인은 아니지만 GOAL 2절에서 숫자가 하나도 없는 유일한 줄이다** |
| **6인 풀메시** (60분, CPU ≤ 15%(4코어), 재연결 없음) | `E/tests/soak.rs` `soak_balanced`·`soak_ultra_low`(야간, 판정: 이탈 0·패닉 0·CPU ≤ 15%·은닉 ≤ 0.1%·5초 창 ≤ 2%·RSS) · `E/tests/cpu_profile.rs` `six_peer_full_mesh_cpu`(수동 측정 도구) · `E/tests/sim/long.rs` 6피어 | **야간 12-28**: 이탈 0·패닉 0, CPU 1명 몫 **2.27%**(기본)/**1.71%**(초저지연), 은닉 0.002%/0.001%(5초 창 최대 0.50%/0.20%), RSS 증가 0.2/0.3MB. (옛 기록: 3.06%/2.38% P1-14 #110; 6인 최악 Opus 2.5ms 3.92% P1-10 #54; 피어 개별 Opus 최악 5.05% P1-4f #69 — 뒤 둘은 수동 도구 값이라 다시 재지 않았다) | 자동 충족(가짜 장치·한 PC·127.0.0.1). **야간 매일 develop에서 판정**(위 "야간 실행 현황", 마지막 `52182090988` 통과) | ① 야간 잡이 실제로 도는지 확인 — 완료(2026-11-21부터 34회, 실패 1회는 이슈 #271로 알림·닫힘). ② 실장비 6명 — 사람 6명이 필요해 당장 어렵다. 2인 값(P1-10 [사람] C)으로 대신 기록하고 6인은 팀이 모일 때 |
| 6인 풀메시 + **전체 기능**(GOAL 수치가 아닌 회귀 감시 — 음원·메트로놈·관객 PA·방송 탭·녹음을 모두 켠 60분, P1-14c) | `E/tests/soak.rs` `soak_full`(야간·수동 `soak_only=full`). 부하: 기본(균형) 프리셋 6엔진 + 6스템 10분 음원을 6엔진이 이어서 재생 + 공유 메트로놈 120BPM(6엔진) + 방장(p0)만 관객 PA 버스·방송 탭·멀티트랙+믹스 녹음(7트랙 24bit, 약 7.3GB). 판정: `soak_balanced`와 같은 이탈 0·패닉 0·CPU ≤ 15%·은닉 ≤ 0.1%·5초 창 ≤ 2%, 메모리는 RSS 대신 **커밋 증가 ≤ 20MB**(러너가 작업 집합을 덜어 내 RSS가 ±15MB 출렁인다), 음원 정렬 엔진 간 벌어짐 ≤ 2ms·끝 1분 − 첫 1분 ≤ 1ms, 음원 언더런 **0**(P1-14d에서 0.1% → 0으로 되돌렸다), 곡을 건 횟수 ≥ ⌊측정 시간 ÷ (곡 길이 + 5초)⌋·정렬을 잰 분 ≥ 90%(곡이 다시 걸리지 않는 빈 통과 막기), 기준 시계 추정 오차 ≤ 1ms·누적 ≤ 0.5ms, 메트로놈 클릭 수 편차 ≤ 2%, 방송 탭 프레임 ≥ 99%, 녹음 버린 프레임 0·길이 − 벽시계 ≤ 1%·파일 무결성(7트랙 열림·길이 같음·처음·끝에 소리) | 수동 실행 `51709510441`(브랜치, 2026-12-25, GitHub VM) 통과: 이탈 0, CPU 1명 몫 **4.42%**, 은닉 0.002%(5초 창 0.50%), 커밋 증가 4.1MB(RSS 끝 − 최소 28.9MB는 판정 제외), 음원 벌어짐 최대 **0.58ms**·누적 최대 **0.33ms**, 언더런 엔진별 최대 0.008%(세 순간, 여러 엔진이 같은 초에 35~115ms — 그 분의 xrun은 0이라 음원 스레드만 밀렸다), 시계 추정 오차 0.006ms, 탭 99.996%, 녹음 3599.85초/7.26GB/버림 0/문제 없음. 앞선 두 실행(`51692542565`·`51701469042`, 옛 판정)은 언더런 0.021%/0, 음원 누적 0.21/0.26ms | 자동 충족(가짜 장치·한 PC·127.0.0.1), **수동 실행 기준 — 그리고 낡았다**. 마지막으로 통과한 실행은 `51767576746`(2026-12-25, #370 브랜치 `c857cec2` — 실행 전체는 "failure"로 보이지만 Soak 잡은 success이고, 빨간 것은 Client `npm test` 흔들림이다: #371에서 고침). **그 뒤 develop에 든 엔진 변경 #374(RT 콜백의 연주자별 레벨 누적)로는 한 번도 돌지 않았다** — 2026-12-29 기준 `main`의 야간 잡 이름은 아직 "× 2"다. 야간은 #362의 `ci.yml` 변경이 `main`에 들어간 뒤부터 돈다 → 아래 "새 빈틈" ①·② | ① 음원 스레드 밀림(#362 리뷰 M1)은 P1-14d에서 재고 고쳤다: 원인은 보통 우선순위라 CPU를 못 받은 것(언더런이 난 초에 늦게 깸·CPU 밖 50ms 이상, 디스크에서 읽은 페이지 0 — 페이지 다시 읽기가 아니다), `band-backing`을 보통보다 높은 우선순위(`HIGHEST`, MMCSS 등록이 실패한 PC에서만 한 단계 아래 `ABOVE_NORMAL`)로 올렸다. 계측만 넣은 CI 60분 `51733811462`: 언더런 두 엔진 36·8.6ms / 올린 뒤(`51735622070`·`51744615572`·`51767576746`): 언더런 0·늦게 깸 최대 19.4~33.3ms·도는 시간 최대 7.4~12.8ms. 늘 `ABOVE_NORMAL`로 두는 것은 모자랐다(`51758125836`: 세 순간에 6엔진 모두 언더런, 늦게 깸 최대 208ms). **기준 0의 여유는 3~5배다**(늦게 깸 최대 20~33ms ÷ 앞서 채운 100ms) — 야간이 이 항목으로 빨개지면 리포트의 "음원 스레드 밀림" 표(늦게 깸·CPU 밖 최대)부터 본다. ② 실장비에서의 같은 조합은 [사람] C |
| **일시적 단절** (WS 30초 안 재연결 시 오디오 끊김 없음, UDP 5초 단절 뒤 자동 복구) | WS: `C/features/room/state/reconnectPolicy.test.ts`·`state/reconnect.test.tsx`·`C/features/room/reconnectUx.test.tsx`, `client/e2e/reconnect.e2e.ts`, `S/test/ws-resume-live.test.ts`·`ws-session.test.ts`·`ws-ping.test.ts`·`ws-resume-anon.test.ts` · UDP: `E/tests/sim/long.rs` 피어 #3·#5 5초 단절(`RECOVER_MAX_S = 5.0`, `recover_ok`), `E/src/net/peer/mod.rs` `state_machine_timeouts`·`falls_back_to_relay_when_direct_goes_quiet`, `E/tests/relay.rs` `direct_blocked_after_connect_demotes_to_relay` | 25초 실패 뒤 재개 시 engine_stop 0회(P1-15 #84), 옛 연결 재개(P1-16 #107), 60분 하네스 복구 PASS | 자동 충족(가짜 소켓·시뮬레이션) | 실네트워크에서 Wi-Fi 5초·20초·40초 끊기 — [사람] C(P1-15, P1-16). 서버 재배포는 세션을 버린다(운영 규칙으로 막음, P1-17①) |

## 3. 연결성

| 지표 (목표) | ① 자동 검증 | ② 최근 측정값·출처 | ③ 상태 | ④ 빈틈 → 닫는 방법 |
|---|---|---|---|---|
| **직접 연결 성공률** (콘형 NAT 쌍 100%, 같은 공유기 LAN 우선) | `E/tests/relay.rs` `port_restricted_cone_pair_connects_direct_and_logs_result`(NAT 흉내 프록시) · `E/src/net/peer/mod.rs` `lan_preferred_over_public` · `E/tests/stun.rs` · 연결 결과 기록 `E/src/net/connlog.rs`(진단 타임라인 `conn`) | 성공률 숫자 없음 — P1-18(#145)이 기록 수단만 만듦 | 자동 시험만(실장비 미확인). 집계 도구는 있다(#246) | ① 성공률 집계 — 완료(#246 `R/examples/diag_report.rs`). ② NAT 종류: 진단 zip(format 3) 세션 첫 줄 `nat`(이미 받는 두 STUN 응답의 공인 주소 비교 — 같으면 매핑 독립 = 콘형, 다르면 대칭형, #250). 결과표 3-1은 같은 시간대에 참가자 모두의 zip이 있고 모두 콘형·NAT 없음인 무리의 시도로 "콘형 쌍 직접 100%"를 가른다(필터링 종류는 모름 — 홀펀칭엔 무관). ③ 실제 공유기 쌍 — [사람] C(LAN)·D(다른 집), **두 PC 모두 진단 zip을 내보내야** 3-1이 판정된다 |
| **직접 실패 시 UDP 릴레이 폴백** (지연 증가 UI 표시, 대칭형/LTE 포함 ≥ 98%) | `E/tests/relay.rs` `symmetric_nat_falls_back_to_relay_and_logs_result`, `direct_blocked_connects_via_relay_then_promotes_to_direct`(realtime), `relay_restart_reregisters_and_audio_resumes`(realtime), `pcm16_relay_budget_switches_to_opus_and_back`(realtime) · `relay/` 크레이트 시험(CI `relay` 잡) · UI: `C/native/relayLogic.ts` `RELAY_PATH_HINT`, `C/features/room/components/desktop/engineText.ts`(`peerStatsTitle`), `PeerStrip.tsx`·`EngineDiagnostics.tsx`(경로 안내) | 직접 차단→릴레이 첫 소리 1.56~1.61초(P1-20 #120) | 자동 시험만. **운영 릴레이 배포는 백로그상 보류**(P1-4: fly 전용 IPv4 유료 [사람]). 이 감사에서 fly 상태는 조회하지 않았다 | ① 운영 릴레이 배포는 비용 결정 — [사람] F. ② 그 전까지는 PC A 로컬 릴레이로 확인 — [사람] D(P1-4d). ③ 릴레이 상태·RTT, 송신 큐 p99, 피어별 송신 코덱·프레임을 진단 줄·툴팁과 결과표 세션 요약에 노출 — 완료(#250, TEST-SESSION 3.2·4.2·4.4의 Console 단계를 화면 읽기로 바꿈. 메트로놈 동기 값만 Console에 남음) |
| **연결 소요 시간** (입장 후 3초 안 소리) | `E/tests/loopback.rs` `first_audio_local_direct_within_1s`(realtime), `first_audio_and_connect_ms_reported` · `E/tests/relay.rs` `direct_blocked_connects_via_relay_then_promotes_to_direct`(`firstAudioMs ≤ 3000` 단언) · `C/native/firstAudio.test.ts` | 로컬 직접 **29ms**, 직접 차단→릴레이 **1.56~1.61초**(P1-20 #120) | 자동 충족(127.0.0.1). 실회선 미확인 | ① 입장 → 피어 추가(`entryLeadMs`, 클라이언트가 `engine_add_peer`로 넘김)를 진단 zip에 남겨 결과표가 "입장 후 첫 소리" = `entryLeadMs + firstAudioMs`로 3-3을 충족·미달로 가른다 — 완료(#250, 옛 zip·옛 앱은 판정 불가 유지). ② 두 회선 PC 직접·릴레이 각 3회 — [사람] D(P1-20), 진단 zip을 결과표 도구로 |

## 4. 사용성 (기능별 코드 근거)

"있음"은 앱에 UI와 엔진/서버 커맨드가 함께 있다는 뜻이다. 실화면 확인 여부는 ④ 칸.

| 기능 | 코드 근거 (UI · 커맨드/서버) | 자동 시험 | 상태 | ④ 빈틈 |
|---|---|---|---|---|
| 오디오 인터페이스 선택 — **WASAPI** | `C/features/settings/components/DeviceSections.tsx`(입력/출력 드라이버·장치 — 화면 조립은 `AudioSettings.tsx` → `components/AudioSettingsView.tsx`) · `engine_list_devices`, `engine_supported_drivers` | `C/features/settings/driverSupport.test.ts`, `audioSettingsView.test.ts`, `components/AudioSettingsView.test.tsx` | 있음 | 실화면은 [사람] A |
| 오디오 인터페이스 선택 — **ASIO** | 같은 화면, `asio` 피처 빌드에서만 활성(`client/src-tauri/Cargo.toml:53` `asio = ["band-engine/asio"]`, 배포본은 "(이 배포본에 없음)" `components/DeviceSections.tsx`). `kAsioResetRequest`는 asio-sys 메시지 콜백으로 받아 엔진만 다시 연다(`engine/device/cpal.rs` `asio_reset_hook`, 디바운스 `worker/device_watch.rs` `ResetWatch`, P1-11) | `device_watch` 단위 시험(디바운스), `loopback.rs` `device_reset_request_restarts_engine_and_peer_audio_resumes`(가짜 장치 리셋 → 재시작 → 피어 소리 재개), `performSession.test.ts` 리셋 2건. CI에 ASIO 빌드가 없다(SDK 재배포 조항 때문에 보류, P1-9). 로컬 `cargo check --features asio`만 기록(#234) | **부분 구현** — 배포본에 없음(P1-12 계약 전), 리셋 요청 처리는 코드·가짜 장치 시험까지(실장치 [사람] B10, asio 피처 빌드 미확인 — 이 PC에 SDK 없음) | P1-11 장치 연결 작업 [사람] B, 배포는 P1-12 [사람] F |
| 입력 채널 선택 | `components/DeviceSections.tsx`(모노 1개 / 스테레오 L·R) | `audioSettingsView.test.ts` | 있음 | — |
| 버퍼/품질 프리셋 | `components/PresetSection.tsx`(프리셋), `C/native/engineConfig.ts` `ENGINE_PRESETS`, 지터 `저지연 ↔ 안정`(`components/JitterSection.tsx`, `engine_set_jitter_profile`) | `C/features/settings/AudioSettingsContext.test.tsx`, `C/native/settingsSync.test.ts`, `C/native/engineConfig.test.ts` | 있음 | — |
| 입력 모니터 | 설정의 테스트 모니터 `components/TestMonitorSection.tsx`(`engine_test_start`), 합주 중 `C/features/room/components/desktop/MyStrip.tsx`(모니터링 켜기·볼륨, `engine_set_monitor`) | `E/tests/loopback.rs` `test_mode_monitor_passthrough`, `monitor_matrix_no_gaps_with_large_device_buffers` | 있음 | — |
| 멤버별 볼륨/뮤트/패닝 | `C/features/room/components/desktop/PeerStrip.tsx`·`StripParts.tsx`(음소거, 세로 페이더, 패닝) · `engine_set_peer_gain`(`pan` 인자, `C/native/engineApi.ts`) | `E/tests/loopback.rs` `peer_pan_and_levels` | 있음 | 청취 [사람] C |
| 멤버별 지연·회선 품질 표시 | `C/features/room/components/desktop/PeerStrip.tsx`(채널 맨 아래 입→귀 추정·연결 상태, 채널 메뉴의 자세한 값) · `EngineDiagnostics.tsx`(RTT·지터·버퍼·손실·경로) | `earLatency.test.ts`, `desktop/engineText.test.ts`, `desktop/PeerStrip.test.tsx`, `desktop/EngineDiagnostics.test.tsx`, `client/e2e/ear-latency.e2e.ts` | 있음 | 에코 측정과 ±5ms 대조 [사람] C(P2-8) |
| 내 입력 레벨 미터 | `C/features/room/components/desktop/MyStrip.tsx`(내 채널 레벨 막대, `engineStats.inputLevel`), 설정 테스트 모니터 `입력 레벨` | `E/tests/loopback.rs` `input_mute_silences_monitor_and_tap_but_keeps_meter` | 있음 | — |
| 방 생성 / 비밀번호 / 공개 여부 | `C/features/rooms/components/CreateRoomView.tsx`(참여 방식·공개 여부·비밀번호 — 입력 상태는 `useCreateRoomForm.ts`) · `S/src/routes`(POST /api/rooms) | `createRoomForm.test.ts`, `CreateRoom.test.tsx`, `S/test/room-password.test.ts`, `room-capacity.test.ts`, `client/e2e/rooms.e2e.ts` | 있음 | 운영 화면 확인 완료(P3-21, 2026-11-20 비공개 방 만들기) |
| 연주 참여 승인 | `C/features/room/state/RoomProvider.tsx`(`approve-perform`), `components/RequestsPopover.tsx`(방장 팝업 — 앱·웹 공용)·`desktop/Participation.tsx`(요청하는 쪽) · `S/src/signaling/dispatch.ts`(`approve-perform` → `handleApprovePerform`) | `performRequestState.test.ts`, `S/test/ws-session.test.ts`·`ws-state-races.test.ts`·`ws-transcript.test.ts` | 있음(내리기 P2-9 포함) | 두 PC 확인 [사람] C(P2-6, P2-9) |
| 합주 녹음(멀티트랙/믹스) | `C/features/room/components/desktop/EngineRecording.tsx`·`hooks/useEngineRecording.ts`(멀티트랙 녹음, `믹스도 저장`) · `engine_record_start/stop/folder/pick_folder` | `E/tests/record.rs` `records_local_and_peer_tracks_aligned` 외, 카운트인 정렬 녹음(#365 — 모든 트랙의 파일 샘플 0 = 마지막 카운트인 마디 첫 박 클릭이 귀에 닿은 순간): `count_in_aligned_recording_starts_on_the_click_in_every_track`·`count_in_align_with_stale_plan_records_unaligned`·`count_in_align_skips_long_past_beats_and_finished_plans`·`count_in_align_hold_keeps_all_audio_on_stop_and_timeout`, 관객 PA와 분리 `E/src/engine/record/tests.rs` `mix_track_is_personal_mix_and_ignores_pa`, `desktop/EngineRecording.test.tsx`, `C/native/recordLogic.test.ts`(`alignedBeat`) · 60분 연속 녹음은 `soak_full`(7트랙 24bit, 버린 프레임 0) | 있음. 카운트인 정렬은 가짜 장치에서 샘플 단위 | 1시간 녹음·DAW 정렬, 카운트인 첫 박 위치 [사람] C(P2-4, TEST-SESSION 3.6) |
| 공유 메트로놈(지연 보정) | `C/features/room/components/desktop/MetronomeSection.tsx`·`hooks/useMetronomeControls.ts` · `engine_set_metronome`, `engine_set_metronome_gain`, `engine_set_loopback_offset` · `S/src/signaling/metronome.ts` | `E/tests/metronome.rs` `two_peers_align_within_2ms_*`(4종), `hidden_output_latency_is_compensated_when_reported` 외, 정한 마디만 울리기·녹음 카운트인(P2-29): `bar_limit_two_peers_ring_exactly_n_bars_within_2ms`·`bar_limit_late_joiner_rings_only_remaining_beats`·`start_lead_covers_slow_signaling_that_old_lead_missed`·`old_follower_without_bars_stops_on_host_stop_message`, `E/tests/record.rs` `metronome_clicks_never_reach_recorded_tracks`, `desktop/EngineRecording.test.tsx`(카운트인), `e2e/desktop-room.e2e.ts`(P2-29 3종), `desktop/MetronomeSection.test.tsx`·`desktop/EngineDiagnostics.test.tsx`(동기 줄), `metronomeLogic.test.ts` · 방장 엔진 재시작 뒤 정한 마디 다시 걸기(#365): `C/native/restartLogic.test.ts`·`performMetronome.test.ts` | 있음. 2피어 시뮬레이션 정렬 ≤ 2ms 자동 충족. 6엔진 60분 클릭 수 편차 ≤ 2%(`soak_full`) | 실장비 2대 클릭 시각 차 [사람] C(P2-3) |
| 음원 함께 재생의 시각 맞춤(P2-38 — 엔진, 화면은 C1 #302·C1b #306·C2 #327) | `E/src/engine/backing/`(이어 붙이기 `feeder.rs`)·`engine/worker/backing_stage.rs`, `D/src/backing/{timeline, plan, servo, varispeed}.rs`, 시계 추정 `D/src/clock.rs`(`ClockSync`) · `engine_set_backing_transport`, `engine_plan_backing_transport` · `S/src/signaling/backing.ts` | `E/tests/backing_sync.rs` `opposite_500ppm_devices_stay_within_two_ms_from_the_first_sound`·`join_waits_for_the_clock_and_lands_within_two_ms`·`device_gaps_recover_quickly`·`e3::`(`drift_does_not_accumulate`·`repeated_joins_land_within_two_ms_every_time`·`a_burst_of_small_gaps_does_not_pile_up`·`the_remaining_player_becomes_the_reference` 외, 긴 판 `ten_minute_drift_scan` 등은 측정)·`controls_from_a_waiting_peer_use_the_shared_position`·`alignment_table`(측정), `E/tests/backing.rs` `follower_plays_on_the_reference_clock_and_holds_when_it_leaves`·`backing_reaches_device_but_never_mix_tap_or_recording` 외 · **시계 맞춤·서보 후속(P2-38-CS, #328·#345·#359)**: `D/src/clock.rs` `a_clock_jump_restarts_after_a_run_of_inconsistent_samples`·`a_small_jump_is_caught_on_a_clean_line`·`a_jump_soon_after_connecting_is_caught`·`a_rough_steady_line_never_restarts_and_is_no_worse_than_before`·`a_steady_clean_line_never_restarts`·`rule_counts_say_which_jump_rule_was_in_force`, `E/tests/backing_sync/e3.rs` `early_jumps_small_jumps_and_delay_drops_recover_without_silence`·`a_wavering_one_way_delay_does_not_cause_resyncs`·`clock_and_route_steps_stay_bounded`(측정 `clock_jump_scan`·`wavering_delay_scan`·`jump_followup_scan`), 이어 붙이기 `E/src/engine/backing/feeder.rs` `a_splice_through_the_real_decoder_is_seamless_and_lands_on_the_new_position`·`a_large_move_is_spliced_early_without_silence`·`a_splice_during_a_stem_toggle_ramp_is_seamless`·`a_splice_near_the_track_end_ends_cleanly`(옛 `a_move_past_the_splice_limit_falls_back_to_a_hard_resync`는 #368에서 없어졌다 — 크기 제한 자체가 사라져 큰 움직임도 이어 붙인다), **서보 후속 3(#368)**: `E/tests/backing_sync/e3.rs` `a_line_whose_directions_change_oppositely_does_not_keep_resyncing`(측정 `rest_scan`·`small_jump_scan`) · **6엔진 60분**: `soak_full`의 음원 정렬 판정 · **실장비 판정 수단(#364·#367)**: 진단 형식 4의 `backing` 줄 → `R/` 결과표 "음원 정렬" 판정, 한 합주의 zip을 합친 `diag_report --pair`(`R/src/pair.rs`, 시험 `R/src/tests.rs` `backing_verdict_traps`·`backing_bins_match_engine`·`pair_reference_and_follower_meet`·`pair_rejects_zips_from_different_sessions`·`pair_aligns_shifted_pc_clocks`·`pair_overall_needs_every_performer` 외) | 있음(엔진). 2피어 시뮬레이션 정렬 1,024회 최대 1.80ms, ≤ 2ms, 합류만 32,768회 중 2회가 넘음(최대 2.08ms) (막 연결한 사람의 첫 소리는 약 1.9초 뒤). 큐잉 평균 4ms 회선에서는 최대 4.07ms. 10분(±500ppm까지) 64회 최대 1.19ms, 공백 5~300ms 0.45초 안, 기준 넘김 최대 1.18ms | (위 값은 #328 이전 측정.) **#328·#345·#359 뒤**(시뮬레이션): 시계 뜀 ±10 ms가 2 ms 안까지 19~27초 → **1.0~1.1초**(연결 2.5~6.5초 뒤 뜀 포함), ±2 ms 뜀 0.5 ms 안까지 약 15초 → 1.0~1.4초(대신 그 사이 오차 최대 1.25~1.58 → 1.99~2.28 ms), 한 방향 지연 −10 ms 2 ms 안까지 4.4초 → 0.8초, 다시 맞추기 무음 97~194 ms → **0 ms**(이어 붙이기). `soak_full` 6엔진 60분 엔진 간 벌어짐 최대 0.58 ms. **#368 뒤**(병합 2026-12-25, PR 본문의 시뮬레이션 값): 다시 시작한 뒤 쉬는 동안의 두 번째 시계 뜀 ±2 ms가 0.5 ms 안까지 평균 15초 → **1.1~1.6초**(최대 2.0~3.1초), 30 ms 넘는 움직임도 무음 97 ms → **0 ms**(이어 붙이기 크기 제한 없앰). 음원 스레드 밀림은 #370에서 고쳐 `soak_full` 언더런 기준이 0이다(위 2절 전체 기능 행 ①). 남은 것: 한 방향 지연 차의 절반(엔진이 알 수 없는 몫 — 휴대폰 녹음으로 대조), **±1 ms 뜀은 큐잉 평균 1 ms 회선에서 그대로**(0.5 ms 안까지 최대 15초 — 문턱 아래라 고치지 못함), 두 방향이 반대로 바뀌는 회선에서 처음 두 번은 시계 뜀으로 읽는다(+3·−3 ms 판 오차 최대 2.95 → 3.84 ms로 **나빠진 칸**). 실장비 2대 — [사람] C·D(진단 zip을 `diag_report --pair`로, 휴대폰 녹음 한 번) |
| 설치 파일(**코드 서명**) | `.github/workflows/release.yml`(NSIS, `v*` 태그 → draft) · 서명은 `WINDOWS_CERTIFICATE` 시크릿이 있을 때만(`release.yml:26·87`) | `node --test scripts/`(`scripts/bump-version.test.mjs` 외) | 설치본 생성은 있음, **코드 서명 미구현(인증서 없음, P2-2 미룸)**. **GitHub 릴리스 0개**(`gh release list` 빈 결과, 2026-12-29에도 같다). 릴리스 시크릿도 비어 있다(P3-27) | 첫 릴리스는 main 태그 = [사람] F |
| 자동 업데이트 | `client/src-tauri/src/lib.rs:109`(`tauri_plugin_updater`) · `C/native/updater.ts`, `C/features/settings/UpdateNotice.tsx`·`UpdateSettingsSection.tsx` | `C/native/updater.test.ts` | 코드 있음, **실제 업데이트 한 번도 안 해 봄**(릴리스 0개) | 옛→새 버전 업데이트 [사람] F(P2-1, P2-10) |
| 로그 내보내기 | `C/features/settings/components/DiagnosticsSection.tsx`(설정 화면)·`DiagnosticsExportButton.tsx`(합주실 엔진 진단, 둘 다 `useDiagnosticsExport.ts`) · `commands::diag_export` | `DiagnosticsExportButton.test.tsx`, `C/native/engineDiagFormat.test.ts`, `E/src/diag/export.rs` 단위 시험(`target_path_never_overwrites_unconfirmed_zip` 외) | 있음 | 대화상자·마스킹 [사람] A(P2-5) |
| 관객 PA(관람 방송 전용 믹스, P2-30 — 설계 [audience-pa-design](overhaul/audience-pa-design.md), #347 서버·#349 엔진·#350 앱 연결·#351 화면) | `C/features/room/components/desktop/PaMixer.tsx`·`Mixer.tsx`(믹서 탭 `내 모니터` \| `관객 PA`, 방장만) · `C/native/paSession.ts`·`paLogic.ts`, `C/features/room/state/usePaWiring.ts` · `engine_set_pa_gain`·`engine_set_pa_master`·`engine_set_pa_monitor`·`engine_reset_pa`, `engine_add_peer`의 `pa` · `S/src/signaling/paMix.ts`(저장: `docs/migrations/017_room_pa_mix.sql`) | `E/src/engine/rt.rs` `personal_mix_and_pa_mix_do_not_touch_each_other`·`tap_carries_pa_gains_times_pa_master_then_soft_clip`·`pa_monitor_crossfades_device_output_to_pa_bus`·`pa_monitor_excludes_click_and_backing_and_yields_to_measure_override`, `E/tests/loopback.rs` `audience_pa_mix_is_independent_of_personal_mix`(#355에서 흔들림 원인 수정), `E/src/manager.rs` `pa_settings_live_in_controls_and_peer_pa_needs_engine`, `C/native/paLogic.test.ts`·`paSession.test.ts`, `desktop/PaMixer.test.tsx`, `client/e2e/audience-pa.e2e.ts`(스크린샷), `S/test/pa-mix.test.ts` · 6엔진 60분 부하는 `soak_full`(방송 탭 프레임 ≥ 99%) | 있음 | 웹 관람으로 실제 청취·방송 담당 바뀜 [사람] C("관객 PA"). 마이그레이션 017은 **운영 DB에 실행됨**(2026-12-27, 백로그 P2-30 기록 — 이 감사에서 운영 DB를 조회하지는 않았다). 운영 서버의 PA 코드는 다음 `main` 배포부터다(아래 "배포 준비 메모") |
| 연주자별 레벨 막대·프로필 사진(P2-32 — 설계 [performer-display-design](overhaul/performer-display-design.md), #372 사진 줄이기·#373 서버·#374 엔진·#375 사진 표시·#376 막대. **2026-11-20 감사 뒤 추가, GOAL 4절 "멤버별 … 표시"에 닿는 기능**) | 엔진: `E/src/engine/levels.rs`(관객 PA 뒤 100 ms 창 RMS 묶음, `subscribe_mix_with_levels`) · 앱: `C/native/levelFrame.ts`(틀)·`mixBroadcaster.ts`(WebRTC 데이터 채널 — 순서 없음·재전송 0), 관람자 `C/features/room/state/viewerLevels.ts`, 화면 `C/features/room/components/PerformerLevelMeter.tsx`·`spectator/PerformerCards.tsx` · 사진: `C/features/profile/avatarDownscale.ts`(256px webp), `S/src/signaling/profilePhoto.ts`·`S/src/lib/avatarStorage.ts` | `E/tests/loopback.rs` `performer_levels_follow_audience_pa_not_personal_mix`, `E/src/engine/levels.rs` `levels_are_post_pa_and_local_has_no_peer_id`, `E/src/engine/rt.rs` `level_acc_accumulates_per_callback_before_gains`, `D/src/mixer.rs` `post_pa_level_follows_pa_gain_master_and_pan`(모두 `rust` 잡), RT 비용 측정 도구 `E/tests/rt_alloc.rs` `callback_cost_level_acc`(**ignore — 판정 없음**) · `C/native/levelFrame.test.ts`, `C/features/room/state/viewerLevels.test.ts`·`useViewerAudioLevelsRetry.test.tsx`, `C/features/room/components/performerLevelModel.test.ts`, `C/features/profile/avatarDownscale.test.ts`·`avatarApi.test.ts`, `client/e2e/performer-levels.e2e.ts`(chromium + WebKit) · `S/test/avatar-signaling.test.ts`·`viewer-relay.test.ts`·`avatars.test.ts` | 있음. 값의 옳음(관객 PA를 따른다·개인 믹서와 무관)은 가짜 장치로 자동 충족 | ① **소리와 막대가 맞는지(설계 기대 ±50 ms)는 자동 판정이 없다** — 시험은 값과 틀만 보고, 관람자 쪽 "수신 버퍼만큼 늦춰 그리기"의 실제 어긋남은 재지 않는다 → [사람] C("연주자별 레벨 막대"), 자동 후보는 "새 빈틈" ⑤. ② `soak_full`은 `subscribe_mix`(레벨 없음)로 방송 탭을 걸어 **제품 경로 `subscribe_mix_with_levels`의 60분 부하는 잰 적이 없다** → "새 빈틈" ②. ③ 앱 창(웹뷰)의 보안 정책이 실제 Supabase 사진 주소를 통과시키는지는 자동 검사가 가짜 주소만 본다 → [사람] C("프로필 사진" ③) |
| 엔진 오류 안내(오류 코드 — GOAL 수치 아님, 사람 확인·진단을 빠르게 하는 기반. #309 H1: #323·#340·#346·#355) | `E/src/error.rs`(`Code`, IPC 꼴 `"코드: 설명"`), 모든 Tauri 커맨드의 오류 형 `Ipc<T>`(`A/commands.rs`, 코드 없는 문장은 `engine-internal`로 감쌈) · `C/native/engineErrors.ts`(`ENGINE_ERROR_CODES`, 코드별 안내 `engineErrorText`) · 계약 표: [native-engine-design.md](overhaul/native-engine-design.md) 4절 "오류 코드" | `E/src/error.rs` `wire_format_is_code_colon_message`·`codes_are_unique_kebab_case` 외, `A/contract_tests.rs` `error_codes_match_frontend_and_design_doc`·`error_codes_are_not_hand_written`, `A/commands.rs` `commands_return_coded_errors`(모든 `#[tauri::command]`가 `Ipc` — `generate_handler!` 등록과 대조), `E/src/engine/tests.rs` `no_network_and_metronome_errors_carry_codes`, `E/src/net/mod.rs` `peer_and_relay_errors_carry_codes`, `C/native/engineErrors.test.ts`, 첫 묶음에 안내 문구가 없는지 `client/e2e/bundle-budget.e2e.ts` | 있음 | 실제 오류 문구를 화면에서 보는 것은 A3·B5·B10 같은 장치 확인 때 함께 |

## 재감사 판정 (2026-12-29) — 기준마다 네 가지 가운데 하나

판정의 뜻은 위 "상태 표기" 아래 단락. **GOAL 1~3절에 "자동 증명"은 하나도 없다** — 자동 판정은 모두 가짜 장치·가상 시간·127.0.0.1에서 낸 것이라 "시뮬레이션만"이다. 이것은 결함이 아니라 한계다(실제 장치·실제 회선은 CI에 없다).

| 기준 | 판정 | 무엇이 증명하나(어느 잡) | 이번 재감사에서 한 확인 | 비어 있는 것 |
|---|---|---|---|---|
| 0 웹 관람 | **시뮬레이션만** + 사람 필요 | `web-viewer.e2e.ts` 등(`e2e` 잡, chromium + WebKit — 시그널링·WebRTC는 브라우저 안 가짜) | 파일 있음만 확인(돌리지 않음) | 실제 앱 → 실제 웹 청취 0회. iOS 자동재생 |
| 1-1 로컬 처리 지연 | **시뮬레이션만** + 사람 필요 | `est_latency_budget_table`(`rust` 잡 — 계산식) | 직접 돌림(통과) | 하드웨어 루프백 0회, ASIO 실장치 0회. 실장치 값은 WASAPI 독점 est 7.50ms(11월, P1-0) 하나 |
| 1-2 입→귀 총 지연 | **증명 없음**(도구 시험만) → 사람 필요 | `echo_round_trip_reflects_proxy_delay`(`realtime` 잡)는 **측정 도구가 맞는지**만 본다. "RTT 10ms에서 ≤ 25ms"를 판정하는 시험은 가짜 장치로도 없다 | 이름·ignore 표시 확인 | GOAL 수치 판정 자체 → "새 빈틈" ③ |
| 1-3 지터 버퍼 추가 지연 | **시뮬레이션만** | `long_sim_6peers_5min`·`long_sim_judgement_is_seed_stable`(`rust` 잡), `_60min`·시드 스윕(야간) | 5분 판 직접 돌림(통과), 야간 12-28 리포트 읽음 | 실회선 `bufferMs` 0회 |
| 1-4 지연 누적 | **시뮬레이션만** | 같은 하네스(`band_ok`·`accum_ok`), 실제 시계는 soak(야간) | 위와 같음 | 실제 장치 시계 차 60분 0회 |
| 2-1 손실 1% 은닉 | **시뮬레이션만**(수치) + 사람 필요(청감) | 하네스 피어 #0, `loss_feedback_sim*`(`rust` 잡) | 직접 돌림(통과) | 청감 0회. FEC 문구는 사실과 다름([결정]) |
| 2-2 xrun 30분 0회 | **증명 없음** → 사람 필요 | 없음(soak는 세기만 하고 판정에서 뺀다). RT 경로 정적 검사 `tests/architecture`는 원인 예방이지 수치가 아니다 | 구조 검사 직접 돌림(통과) | 실장비 30분 0회 — **GOAL 2절에서 숫자가 없는 유일한 줄** |
| 2-3 6인 60분·CPU | **시뮬레이션만** | `soak_balanced`·`soak_ultra_low`(야간 매일) | 야간 12-28 리포트 읽음(CPU 2.27%/1.71%) | 실장비 6인 0회. 전체 기능 판(`soak_full`)은 야간에 없고 마지막 실행이 #374 이전 |
| 2-4 일시 단절 | **시뮬레이션만** | 서버 `ws-resume-*`·`ws-session`(`server` 잡), client `reconnect*`(`client`·`e2e` 잡), UDP는 하네스 #3·#5 | 서버 시험 직접 돌림(1,112개 통과) | 실제 Wi-Fi 끊기 0회 |
| 3-1 직접 연결 100% | **시뮬레이션만**(한 쌍의 흉내) → 성공률은 **증명 없음** | `port_restricted_cone_pair_connects_direct_and_logs_result`(`rust` 잡 — NAT 흉내 프록시 한 쌍) | 직접 돌림(통과) | 실제 공유기 쌍 시도 0회. 판정 도구(진단 zip 3-1)는 준비됨 |
| 3-2 릴레이 폴백 ≥ 98% | **시뮬레이션만** → 성공률은 **증명 없음** | `symmetric_nat_falls_back_to_relay_and_logs_result`(`rust`), 실시간 3종(`realtime`), `relay/`(`relay` 잡) | 결정적 판 직접 돌림(통과) | 운영 릴레이 없음(비용 결정), 실회선 0회 |
| 3-3 3초 안 첫 소리 | **시뮬레이션만** | `first_audio_and_connect_ms_reported`(`rust`), `first_audio_local_direct_within_1s`·릴레이 경유 ≤ 3000ms 단언(`realtime`) | 결정적 판 직접 돌림(통과) | 실회선 0회 |
| 4 사용성 — 기능 있음 | 기능별(위 표) | 기능마다 가짜 장치·화면 시험 | 엔진·서버 쪽 직접 돌림 | ASIO 배포본 없음, 코드 서명 없음, 자동 업데이트 실행 0회(릴리스 0개 — `gh release list` 빈 결과, 2026-12-29) |
| 5 품질 게이트 | **자동 증명** | `ci.yml` 필수 잡 | develop push `52380211635` 녹색 확인 | — |

## 요약 — 기준별 한 줄

| 기준 | 자동 | 실장비/실회선 |
|---|---|---|
| 0 웹 관람 | e2e(chromium + WebKit, 좁은 화면) | 화면만 확인, 청취 없음 |
| 1-1 로컬 처리 지연 | 계산·가짜 장치 충족 | WASAPI 독점 est 7.50ms만, 루프백·ASIO 없음 |
| 1-2 입→귀 | 도구 시험만 | **없음** |
| 1-3 지터 버퍼 지연 | 충족(안정 회선 피어 전부, 시드 40개, 야간 매일 — 2.5ms 프레임 피어 #3은 여유 최소 +0.02ms로 시드 의존, 줄일 몫 없음(#366 조사). 꼬리 지터 피어는 1절 대상 밖 — 상한·2절 판정 + 예산 수준·감쇠·총 지연 회귀 래칫(GOAL 기준 아님)) | 없음 |
| 1-4 지연 누적 | 충족(야간 매일) | 없음 |
| 2-1 손실 1% 은닉 | 수치 충족, FEC 문구는 사실과 다름 | 청감 없음 |
| 2-2 xrun 30분 | 판정 안 함 | **없음** |
| 2-3 6인 60분 | 충족(가짜 장치, 야간 매일 — 전체 기능 판 `soak_full`은 수동 실행 기준) | 없음 |
| 2-4 일시 단절 | 충족 | 없음 |
| 3-1 직접 연결 | 흉내 시험, 집계·콘형 쌍 판정 도구(진단 zip) | **없음** |
| 3-2 릴레이 폴백 | 시험 있음 | 운영 릴레이 보류, 실회선 없음 |
| 3-3 3초 첫 소리 | 충족(로컬), 진단 zip으로 입장 후 판정 가능 | 없음 |
| 4 사용성 | ASIO 부분·코드 서명 미구현, 나머지 있음(관객 PA·카운트인 정렬 녹음·음원 시각 맞춤·오류 코드 추가) — 음원 정렬은 진단 zip(`--pair`)으로 판정 가능 | 대부분 실화면 미확인, 웹 화면은 P3-21에서 확인 |

**결론:** 자동 쪽은 GOAL 1~3절 대부분이 시뮬레이션·가짜 장치로 판정되고 있다. 가장 큰 빈틈은 **실장비·실회선 수치가 (1-1의 WASAPI 독점 est 7.50ms 하나를 빼면) 하나도 없다**는 것(입→귀, xrun 30분, 연결 성공률)이고, 이는 자동으로 닫을 수 없다. 자동으로 할 수 있는 일은 (1) 야간 판정이 실제로 매일 돌게 하기 — **2026-11-21부터 됨**, (2) 사람 측정을 빠르고 틀림없게 만드는 도구(진단 zip → 결과표) — **됨**(#246·#250, 음원 정렬 #364·#367), (3) 남은 하네스 판정 정리였다. 2026-12-25에 남았던 셋 가운데 둘은 끝났다(음원 언더런 한도 0 — #370, 서보 후속 3 — #368). **2026-12-29 기준 남은 자동 일**은 아래 "새 빈틈" 표다 — 가장 먼저 `soak_full`을 지금 develop에서 한 번 돌리고(#374 뒤 기록 없음) `main` 반영으로 야간에 넣는 것. 사람 확인은 [HUMAN-CHECKS.md](HUMAN-CHECKS.md) 맨 위 "한 번에 하기" 순서로 모아서 한다.

---

## 새 빈틈 (2026-12-29 재감사) — 백로그 후보

엔진을 앞에 두었다. 크기: XS(반나절 이하)·S(하루)·M(2~3일). "사람"은 사람 손이 필요한지.

| 순위 | 빈틈(무엇이 비었나) | 만들 것 | 크기 | 사람 | 닿는 기준 |
|---|---|---|---|---|---|
| ① | **`soak_full`이 낡았다**: 마지막 통과가 2026-12-25 브랜치 실행이고, 그 뒤 RT 콜백을 건드린 #374가 들어왔다. 야간에는 아직 없다(`main`의 잡이 "× 2") | 코디네이터가 Actions에서 `ci.yml`을 develop으로 수동 실행(`soak=true`, `soak_only=full`, 약 75분) — **운영 배포 전에 한 번**. `main` 병합 뒤에는 야간이 알아서 돈다(야간 잡이 약 75분 길어진다, 한도 250분 안) | XS | 아니오(실행 버튼만) | 2-3, 음원 정렬 |
| ② | **`soak_full`이 제품 방송 경로를 타지 않는다**: 시험은 `subscribe_mix`(레벨 없음), 앱은 `subscribe_mix_with_levels`(`A/commands.rs`) — 연주자별 레벨 묶음(#374)의 60분 부하·누락률을 잰 적이 없다. RT 비용 도구 `callback_cost_level_acc`는 ignore·판정 없음 | `E/tests/soak.rs` 방송 탭 구독을 레벨 포함으로 바꾸고 판정 추가: 레벨 틀 수 ≥ 기대의 99%, seq 건너뜀, 값이 유한·범위 안, 엔진 CPU 몫이 `soak_balanced` 대비 늘지 않음 | S | 아니오 | 2-3(회귀 감시), 4(레벨 막대) |
| ③ | **1-2 입→귀는 가짜 장치로도 GOAL 수치를 판정하지 않는다**: 지금 시험은 측정 도구의 정확도뿐. RTT 10ms·30ms에서 목표(25·40ms)가 예산상 맞는지조차 CI가 모른다 | 결정적 시험 `ear_latency_budget_table`(`est_latency_budget_table`의 짝): 권장 구성(ASIO 128/2.5ms, WASAPI 독점 144)에서 로컬 처리 + 한 방향 지연(RTT/2) + 상대 프레임 + 지터 버퍼(하네스 안정 회선 중앙값)를 더해 25ms·40ms와 비교하는 표. 넘는 조합은 표에 "초과"로 남긴다(목표를 바꾸지 않는다 — 초과가 나오면 [결정]) | S | 아니오(실회선 값은 여전히 [사람] C·D) | 1-2 |
| ④ | **2-2 xrun 30분은 자동 증명이 없고, 사람 측정도 손이 많이 간다**(A1·B4: 30분 지켜보고 값 적기) | 실제 장치로 도는 수동 도구 예제 `xrun_probe`: 고른 드라이버·버퍼로 30분 열어 두고 xrun·콜백 간격 분포·늦게 깬 횟수를 표와 판정 한 줄로 낸다(앱·서버·방 없이 `cargo run --release -p band-engine --example xrun_probe -- --driver wasapi-exclusive --minutes 30`). 사람은 실행하고 결과 파일만 보낸다 | S | 실행만(30분 방치) | 2-2 |
| ⑤ | **레벨 막대와 소리의 시간 맞음(±50 ms)을 재는 자동 시험이 없다** — 설계가 "실제로 보이는지는 [사람]"이라 적었지만, 관람자 쪽 지연 계산(수신 버퍼 + 방송 담당 힌트)은 순수 함수라 틀릴 수 있는 곳이 시험 밖이다 | `viewerLevels`에 가짜 시계·가짜 수신 통계를 넣어 "틀 도착 → 그려지는 시각"이 소리 재생 시각과 ±50 ms 안인지 보는 단위 시험(지터 버퍼 20·80·200 ms 세 경우) | S | 아니오(눈으로 보는 확인은 그대로 [사람] C) | 4(레벨 막대) |
| ⑥ | **44.1kHz 장치 + 안정 프리셋(10ms 프레임) 공유 폴백이 32.75ms로 GOAL 공유 30ms 초과** — 2026-11-21(#250)부터 [결정]으로 남아 있다 | 결정만: 목표 범위에서 뺄지(44.1k 폴백은 권장 설정이 아니다), 그 조합에서 리샘플러 품질을 낮출지 | XS | 결정 | 1-1 |
| ⑦ | **GOAL 2절 문구 "Opus PLC/FEC"의 FEC는 실제로 꺼져 있다**(CELT 전용 모드, P2-17b) — 실회선 손실 모양을 본 뒤 정하기로 했고 그 측정이 아직 없다 | D 세션의 LTE zip → `loss_shape_estimate` → GOAL 문구 정정 또는 중복 전송 [결정] | XS(결정) | D 세션 뒤 결정 | 2-1 |
| ⑧ | **웹 관람의 "소리가 실제로 나온다"는 자동 증명이 없다** — e2e는 시그널링·WebRTC를 가짜로 바꾼다. 방송 담당 앱(웹뷰) → 관람 브라우저의 실제 WebRTC 소리 경로는 한 번도 자동으로 돌지 않았다 | Playwright 두 페이지(방송 담당 역할은 엔진 대신 가짜 믹스 청크를 넣는 시험용 입구, 관람 페이지는 실제 `RTCPeerConnection`)로 127.0.0.1 루프백 연결 → 관람 쪽 `AnalyserNode`에 소리가 있는지, 레벨 틀이 오는지 | M | 아니오(실제 청취는 [사람] C·E) | 0 웹 관람 |
| ⑨ | **TEST-SESSION.md를 줄마다 다시 맞추지 않았다** — 이번에 그림 글자(🎛️·🎤·👀 등 — 2026-12 UI 개편으로 화면에서 사라짐)만 지웠고, 3절의 값·문구 하나하나는 대조하지 않았다. 관객 PA·레벨 막대·음원 절차는 HUMAN-CHECKS에만 있다 | TEST-SESSION을 HUMAN-CHECKS "한 번에 하기" 순서에 맞춰 다시 쓰기(절 번호 유지), 8절 기록표에 관객 PA·레벨 막대·음원 칸 추가 | S | 아니오 | 사람 확인 C·D 전체 |
| ⑩ | **데스크톱 릴리스 준비물이 그대로 비어 있다**(P3-27, 2026-11-21 확인: Actions 시크릿은 `FLY_API_TOKEN`뿐) — 운영 서버·웹을 배포해도 **연주자가 받을 설치본이 없다**(연주는 개발 모드 실행뿐) | 시크릿 등록([RELEASE.md](RELEASE.md) 1절, 사람 승인) + 태그 없이 빌드만 하는 dry-run 워크플로(P3-27에 "추가 예정"으로 적힌 것) | S | 예(시크릿·승인) | 4(설치 파일·자동 업데이트) |

**낡은 숫자 정리**(코드보다 오래된 값 — 이 문서에서 고친 것): 1-3·1-4·2-1·2-3의 ② 칸을 11월 PR 값에서 야간 12-28 리포트 값으로 바꿨다. 다시 재지 못해 **낡은 채 남은 값**: 1-1 WASAPI 독점 실장치 est 7.50ms(2026-11 P1-0 — 그 뒤 장치 계층이 `backend-wasapi`로 바뀌었다), 3-3 로컬 직접 29ms·릴레이 1.56~1.61초(P1-20 #120 — 판정은 `realtime` 잡이 PR마다 하지만 숫자는 옛 것), 6인 최악 Opus CPU 3.92%·5.05%(수동 도구), 음원 정렬 2피어 표(#328 이전 값이라고 행에 적혀 있다). 사람 세션 A1·B2·D가 앞의 둘을 새 값으로 바꾼다.

---

## 배포 준비 메모 (2026-12-29) — 다음 `main` 병합이 운영에서 바꾸는 것

`origin/main` `d461305d`(2026-12-14 병합 #292) ↔ `origin/develop` `692fad68`: 151커밋. 이 감사는 **운영에 아무것도 실행하지 않았다**(fly·Supabase·Vercel 조회도 하지 않음) — 아래는 리포의 코드·설정·백로그 기록에서 읽은 것이다.

**무엇이 바뀌나**

| 대상 | 바뀌는 것 | 근거 |
|---|---|---|
| **서버(fly, `main` push 즉시 자동 배포)** | ① 관객 PA 시그널링·저장(`signaling/paMix.ts`) — 종료 신호(SIGTERM·SIGINT) 때 바뀐 PA 값을 한 번 쓰고 끝낸다(상한 2초) ② 합주실 음원: 올리기·기록·서명 URL·조작 순서 시그널링(`signaling/backing.ts`, music 라우트) ③ 연주 중인 참가자에 프로필 사진 주소 붙이기(`signaling/profilePhoto.ts`) ④ 공유 메트로놈 마디 수 제한·카운트인·클릭 소리(P2-29·P2-31) ⑤ 구조 정리(#307 묶음: 조립 `composition.ts`, 연결 수명 `signaling/connection.ts`, 환경변수를 조립에서 한 번 읽기, 오류 문구 숨김) ⑥ 음원 분리 저장 실패 503, 가짜 MP3→MIDI는 501(환경변수 `AMT_API_KEY`·`AMT_API_URL`은 더 읽지 않는다) | `git log origin/main..origin/develop -- server`(PR 17개) |
| **서버 환경값** | `server/fly.toml` `[env]`에 **`ROOM_TRACKS_ENV = 'prod'`** 한 줄 추가(비밀값 아님 — 배포와 함께 들어간다). 새 시크릿 **없음**(main과 develop의 `env.*` 이름을 맞춰 봄: 추가는 `ROOM_TRACKS_ENV` 하나, 빠진 것은 `AMT_*` 둘) | `git diff origin/main..origin/develop -- server/fly.toml` |
| **DB 마이그레이션** | **대기 중인 것 없음.** `017_room_pa_mix.sql`은 develop에만 있는 파일이지만 운영에는 이미 실행됐다(2026-12-27, 사용자 승인 — 백로그 P2-30). 014(2026-11-20)·015(2026-12-11)·016(2026-12-14)도 실행됨(백로그 기록) | `docs/migrations/`, [DEPLOY-CUTOVER.md](DEPLOY-CUTOVER.md) 10단계 |
| **저장소** | `room-tracks` 비공개 버킷은 만들어져 있다(2026-12-15 승인·완료, 20MB·audio/ogg — 백로그 P2-38). 배포 뒤 `/health`의 `backingUploads`가 `on`이어야 한다(`off:…`면 버킷·환경값 문제 — 서버는 뜨고 올리기만 503) | `server/src/app.ts` `/health` |
| **웹(Vercel)** | UI 개편 전부(A+ 1단계 #377까지, #378이 먼저 병합되면 2단계도), 웹 관람의 연주자 카드(사진·레벨 막대), 브라우저 alert 대신 앱 안 알림 줄·확인 창(#353). Vercel 설정은 이 감사에서 보지 않았다(`main` push로 배포된다는 것은 RELEASE·백로그 기록) | `client/vercel.json`, 백로그 P3-21 |
| **CI(야간)** | `main`의 `ci.yml`이 바뀌어 야간 soak가 **3개**(`soak_full` 포함)가 된다 — 첫 야간 결과를 다음 날 확인 | 위 "새 빈틈" ① |
| **데스크톱 앱** | **바뀌지 않는다** — 릴리스가 0개라 배포되는 앱이 없다("새 빈틈" ⑩). 연주자는 여전히 개발 모드로 실행한다 | `gh release list` 빈 결과 |

**배포 때 일어나는 일**(알고 누를 것): 머신 재시작으로 **접속자 전원의 세션이 끊긴다**(RELEASE 4절 "합주 중 배포 금지"), 새 인스턴스가 시작하면서 같은 `ROOM_TRACKS_ENV`의 **옛 음원 객체를 지운다**(운영에는 아직 음원 기능이 없었으므로 이번에는 지울 것이 없다), fly 기본 종료 대기(문서상 SIGINT 뒤 5초)는 `fly.toml`에 따로 적지 않았다 — PA 저장 상한 2초가 그 안에 드는지는 **실기 확인이 남아 있다**(백로그 P2-30 [사람], HUMAN-CHECKS F6).

**순서**(체크리스트 — 자세한 명령은 [RELEASE.md](RELEASE.md) 4절 "배포 직전 체크리스트")

1. [ ] 사람 확인 세션에서 **배포를 막는 줄**이 모두 통과(HUMAN-CHECKS "한 번에 하기"의 "배포 전 필수" 표시)
2. [ ] `soak_full` 수동 실행 1회 통과("새 빈틈" ①)
3. [ ] develop CI 녹색(`rust`·`realtime`·`client`·`e2e`·`server`·`server-docker`), 열린 PR(#378 등)을 넣을지 정하기 — 넣는다면 그 PR의 사람 확인도 1에 포함
4. [ ] 마이그레이션: 할 것 없음(017 실행됨). 확인만 하려면 [migrations/README.md](migrations/README.md)의 017 확인 쿼리(읽기 전용)
5. [ ] `fly machines list -a band-server` → `started` 1대(RELEASE 3-1)
6. [ ] `npm run ops:active` → 연주자 0(종료 코드 0)
7. [ ] **사용자 승인** → `develop` → `main` 병합(PR) — push 즉시 fly 배포·Vercel 배포가 시작된다
8. [ ] "Deploy Server to Fly.io" 성공, `GET /health` 200 + **`backingUploads: "on"`**, `npm run ops:active` 응답
9. [ ] `npm run smoke:prod`(종료 코드 0)
10. [ ] 운영에서 한 번(RELEASE 7번의 확장): 웹으로 `[TEST]` 방 만들기·입장이 되는지. 운영 서버에 붙는 데스크톱 앱 실행이 있으면 이어서 연주 참여 → 음원 하나 올리기 → 관객 PA 값을 바꾸고 모두 나갔다 들어와 값이 남는지(017) → 방 지우기
11. [ ] 다음 날: 야간 실행에 `Soak (… × 3)`이 떴고 녹색인지(`gh run list --workflow ci.yml --event schedule --limit 1`)

**되돌리기**: 서버는 이전 이미지로(`fly releases` → 이전 버전 배포 — fly 설정 변경이라 승인 필요), 웹은 Vercel 이전 배포로. 017은 서버를 되돌려도 그대로 둔다(옛 서버는 그 표를 읽지 않는다).


---

## 자동으로 닫을 수 있는 빈틈 (후보)

우선순위는 "사람 측정 세션(HUMAN-CHECKS C·D)을 앞당기거나 그 결과를 바로 숫자로 바꾸는 것"을 먼저 두었다. 크기: XS(반나절 이하)·S(하루)·M(2~3일).

| 순위 | 후보 | 백로그 | 크기 | 앞당기는 GOAL 기준 |
|---|---|---|---|---|
| ① | ~~야간 `long-sim`·`soak`가 schedule로 실제로 도는지 2026-11-21 이후 확인하고, 실패하면 이슈를 자동으로 여는 단계 추가~~ | **완료**(2026-11-21부터 34회 중 33 성공, `nightly-report`·`nightly-watch` 잡 — 12-01 실패는 이슈 #271로 알림) | XS | 1-3, 1-4, 2-3 (판정이 매일 돌게) |
| ② | ~~진단 zip → 결과표 추출 스크립트~~ — **완료**(#246 `R/examples/diag_report.rs`, #250 형식 3, #364 형식 4 음원 정렬, #367 `--pair`): `timeline.jsonl`에서 피어별 `bufferMs` 중앙값/p95, 은닉 %, xrun 증가, `conn` 결과(lan/public/relay/failed·ms), `corePlacement`, 첫 소리를 뽑아 TEST-SESSION 8절 기록표 형식으로 출력. 사람은 zip만 보내면 됨 | 완료(P1-18·P2-17h의 실측표 부분) | M | 1-3, 1-4, 2-2, 3-1, 3-3 |
| ③ | ~~②의 일부로 연결 성공률 집계(여러 zip의 `conn` 기록 → 경로별 성공/실패/소요 ms 표)~~ | **완료**(#246, 콘형 쌍 판정 #250) | S | 3-1, 3-2 |
| ④ | "연주 시작→첫 소리" 값을 진단 zip에 남기기 | **완료**(#250 — `entryLeadMs`, 결과표 3-3 판정) | S | 3-3 |
| ⑤ | 개발자 도구 없이 사람 확인이 되게: `relay.state`·`relay.rttMs`·`sendQueue.p99Ms`·`txCodec`을 진단 줄 툴팁 또는 진단 zip 요약에 노출(TEST-SESSION 3.2·4.2가 지금 Console 명령을 요구) | **완료**(#250 — 진단 줄·툴팁·결과표 요약, NAT 매핑 추정·리버퍼 실측 함께) | S | 3-2 (사람 측정 속도) |
| ⑥ | TEST-SESSION.md 최신화: `git switch overhaul` → `develop`, 0절 "운영 서버는 overhaul 이전 버전"(2026-11-20 컷오버로 사실과 다름), 화면에 생긴 값의 Console 단계 정리, ⑤ 반영 | **완료**(#242 — TEST-SESSION.md를 develop 기준으로) | S | 사람 확인 C·D 전체 |
| ⑦ | ~~하네스 GOAL 1절 판정에서 꼬리 지터 피어 제외(P1-6d 결정의 남은 일) + 꼬리 지터 회선 tail_extra 한도 정리~~ — 완료(P2-16d PR): 회선 분류로 판정 정리, tail_extra는 측정 결과 지연↔은닉 트레이드오프뿐이라 동작 유지 | P1-6d, P2-16d | S | 1-3 |
| ⑧ | `est_latency_budget_table`에 cpal WASAPI 공유 폴백(10ms 주기) 행 추가 — GOAL "공유 ≤ 30ms"를 실제 폴백 경로로도 판정 | **완료**(#250 — 44.1k + 10ms 프레임 32.75ms 초과는 [결정]) | XS | 1-1 |
| ⑨ | Playwright WebKit 프로젝트로 웹 관람 e2e 일부 실행(지금 chromium만). iOS Safari 실기기를 대신하지는 못하지만 WebKit 고유 오류(오디오 잠금 해제 흐름, 레이아웃)는 먼저 잡는다 | **완료**(P3-24 #244 — 관람 경로 스펙 8개 WebKit, iOS Safari 실기기는 [사람] E) | M | 한 문장 목표의 "웹 관람" |
| ⑩ | ASIO `kAsioResetRequest`·버퍼 변경 처리 코드(장치 없이 가능한 부분까지) — 확인은 장치 필요 | **완료**(이 PR — asio-sys 메시지 콜백 → 워커 디바운스 → `deviceReset` → 엔진만 다시 시작. 실장치 확인은 [사람] B10, `--features asio` 빌드는 SDK 있는 PC에서) | M | 1-1, 4(ASIO) |

자동으로 닫을 수 **없는** 것(사람·결정 필요): 실장비 xrun 30분, 실회선 입→귀·연결 성공률, 청감, 6인 실장비, 운영 릴레이 배포(비용), FEC 문구(P2-17b 결정), 코드 서명·ASIO 계약. 절차는 [HUMAN-CHECKS.md](HUMAN-CHECKS.md).
