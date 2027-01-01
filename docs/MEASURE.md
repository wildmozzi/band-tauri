# 지연 측정 절차 (P1-1)

GOAL 1절 지연 지표를 **숫자로** 확인하는 절차다. 도구는 두 가지다.

| 도구 | 어디서 | 무엇을 재나 | GOAL 1절 지표 |
|---|---|---|---|
| 하드웨어 루프백 | 오디오 설정(🎛️) → **지연 측정 (하드웨어 루프백)** | 인터페이스 출력 → 입력 왕복(아날로그 입력 → 아날로그 출력, 소프트웨어 패스스루 기준) | 로컬 처리 지연(`estLatencyMs`) 검증·보정 |
| 에코 피어 | 합주실 → 연주자 행의 **📏** | 네트워크 포함 왕복(클릭 → 상대 → 나) | 입→귀 총 지연, 지터 버퍼 |

엔진 동작과 계산식은 [native-engine-design.md](overhaul/native-engine-design.md) 4절 "지연 측정"에 있다.

## 1. 준비물 (Focusrite Scarlett Solo 4세대 기준)

- Scarlett Solo 4th Gen, USB-C 케이블, Focusrite 드라이버(ASIO 포함)와 **Focusrite Control 2**
- 루프백 케이블 1개: 6.35mm(1/4") 잭 ↔ 6.35mm 잭(TRS 또는 TS)
- ASIO를 쓰려면 `asio` 피처로 빌드한 앱(루트에서 `npm run dev:tauri:asio` — SDK 폴더는 `CPAL_ASIO_DIR`로 지정, 또는 `npm run tauri:build:asio`로 만든 설치본)

Solo 4세대 단자: 앞면 **입력 1**(XLR 마이크), **입력 2**(6.35mm 악기/라인), 헤드폰. 뒷면 **Line Output L/R**(6.35mm TRS), USB-C.

## 2. 인터페이스 설정 (Focusrite Control 2)

화면 이름은 Focusrite Control 2 버전에 따라 조금 다를 수 있다.

1. **샘플레이트 48kHz**: Focusrite Control 2 설정(또는 ASIO 제어판)에서 48kHz로 맞춘다. 앱 내부 레이트가 48kHz라서 리샘플이 없다.
2. **직접 모니터(Direct Monitor) 끄기**: 앞면 Direct Monitor 버튼 또는 Focusrite Control 2에서 끈다. **켜 두면 입력이 하드웨어에서 바로 출력으로 섞여 루프백 결과가 0ms 근처로 틀어지거나 "불안정"이 된다.**
3. **입력 2**: INST(악기) 끄기 = 라인 레벨. Air 끄기. 게인 노브는 **최소**에서 시작한다.
4. 48V(팬텀)는 끈다(입력 1을 쓰지 않으므로 상관없지만 안전하게).
5. 출력(Monitor) 볼륨은 중간(12시)에서 시작한다.

## 3. 케이블 연결

- **권장**: 뒷면 **Line Output L** → 앞면 **입력 2**(6.35mm).
- 대안: 헤드폰 출력 → 입력 2. 헤드폰 볼륨은 낮게 둔다.
- 케이블이 없으면 스피커 앞 10cm에 마이크를 두고 입력 1(XLR)로 받아도 된다. 이 경우 공기 중 전파 지연(약 0.3ms/10cm)이 더해지고, 주변을 조용히 해야 한다.

앱의 **입력 채널**을 연결한 단자로 맞춘다: 입력 2면 오디오 설정 → 입력 → **Ch2**(모노). 루프백 측정은 라우팅된 **첫 번째** 입력 채널을 녹음한다.

## 4. 하드웨어 루프백 측정

1. 앱 → 오디오 설정: 입력/출력 드라이버 **ASIO**, 장치 **Focusrite USB ASIO**, 프레임 2.5ms(프리셋 "초저지연"이면 자동), 버퍼를 아래 표 순서로 바꾼다.
2. **지연 측정 (하드웨어 루프백)** 절 → 반복 8회 → **측정 실행**. 테스트 엔진이 꺼져 있으면 자동으로 켠다. 출력에서 짧은 "삑" 소리가 8번 난다(약 6초).
3. 판정 확인:
   - **정상**: 값을 기록한다.
   - **신호 미검출**: 케이블, 입력 채널(Ch2), 게인을 확인한다. 게인을 조금 올린다.
   - **클리핑**: 게인 또는 출력 볼륨을 내린다(Focusrite 게인 링이 빨간색이면 과다).
   - **불안정**: 직접 모니터가 꺼졌는지, 주변 소음이 없는지 확인하고 다시 잰다.
4. **결과 복사** 또는 **텍스트로 저장**으로 결과를 남긴다. 텍스트 끝의 "백로그 기록" 줄을 그대로 BACKLOG에 붙인다(6절).
5. 버퍼 32 / 64 / 128에서 각각 잰다. WASAPI 독점(내장 장치 또는 Focusrite WASAPI)도 한 번 잰다.

| 버퍼(48kHz) | 장치 버퍼 왕복(입력 + 출력) | 프레임 2.5ms일 때 `estLatencyMs` |
|---|---|---|
| 32 | 1.33ms | 3.83ms |
| 64 | 2.67ms | 5.17ms |
| 128 | 5.33ms | 7.83ms |

GOAL 1절 목표: 로컬 처리 지연 ASIO 128샘플/2.5ms 프레임 ≤ 8ms, WASAPI 독점 ≤ 15ms.

결과 표 읽는 법:
- **실측 왕복**: 출력 → 입력 왕복의 중앙값. 이상적인 장치에서 입력 버퍼 + 출력 버퍼 + 변환기·드라이버 안전 여유다.
- **드라이버 보고 왕복**: ASIO `ASIOGetLatencies` 입력 + 출력. **드라이버 보고 오차**가 크면(±1ms 이상) 드라이버가 안전 여유를 덜 보고하는 것이다.
- **보정값**: 실측 − 장치 버퍼 왕복. `estLatencyMs`에 없는 숨은 지연이다. 입→귀 지연을 계산할 때 입력 몫과 출력 몫을 반씩 더한다고 보면 된다.
- **보정한 로컬 지연**: `estLatencyMs` + 보정값. GOAL 1절 "로컬 처리 지연 ≤ 8ms"와 비교할 때는 `estLatencyMs`(엔진 정의)와 이 값을 함께 적는다.

## 5. 에코 피어 측정 (네트워크 포함 왕복)

두 PC(A = 측정하는 쪽, B = 에코하는 쪽)가 같은 방에서 연주 중이어야 한다.

1. A: 합주실 믹서에서 B 채널 오른쪽 위 **⋯** → **에코 측정** → **측정 시작**.
2. B: 자기 화면의 A 행에 "에코 측정을 요청했습니다"가 뜨면 **허용**. (30초 안에 허용하지 않으면 A의 측정은 "수락하지 않았습니다"로 끝난다.)
3. 측정은 약 4초 걸린다. 그동안 B에게는 A의 소리 대신 클릭이 가고 A는 되돌아온 클릭을 듣는다. 다른 연주자에게는 평소 소리가 간다.
4. 끝나면 B의 에코는 자동으로 멈춘다(B 화면의 "응답 중" 표시가 사라진다).
5. A: 결과를 복사/저장한다. 같은 회선에서 3번 재서 중앙값을 적는다. 가능하면 같은 도시(RTT ≤ 10ms)와 원거리(RTT ≤ 30ms) 각각 잰다.

결과 표 읽는 법:
- **네트워크 포함 왕복** = 프레임 + 망 왕복 + 상대 되돌리기 + 내 지터 버퍼.
- **편도 추정** = (왕복 − 상대 처리 지연) / 2.
- **입→귀 추정** = 입력 버퍼 + 프레임 + 망 편도 + 지터 버퍼 + 출력 버퍼(상대도 나와 같은 설정이라고 가정). GOAL 1절 "같은 도시 ≤ 25ms, 원거리 ≤ 40ms"와 비교한다. 4절의 보정값이 있으면 더해서 적는다.
- **판정**의 클릭 수 옆 "튄 값 1개 제외"는 한 번만 크게 튄 클릭을 통계에서 뺐다는 뜻이다(텍스트의 클릭 목록에 "(튄 값, 통계 제외)"로 표시). 하나만 빼므로 둘 이상 튀거나 전체가 넓게 흩어지면(남은 값의 최대 − 최소 > 5ms) "불안정"이 된다. 기준은 설계 문서 4절 "지연 측정" 에코 판정.
- **잔차**는 통계로 설명되지 않는 몫이다. 클릭이 놓인 입력 버스트 위상만큼(≤ 입력 버퍼) 흩어지는 것은 정상이다. 5ms를 넘으면 숨은 지연을 의심한다.

## 6. BACKLOG 기록 형식

결과 텍스트의 "백로그 기록" 줄을 해당 항목 아래에 붙인다(작업자는 PR/보고에 적고, BACKLOG 파일은 코디네이터가 고친다).

```
[실측 YYYY-MM-DD] 루프백 <장치·드라이버·버퍼·프레임> <레이트>Hz/<입력 버퍼>: 왕복 Xms(σ Sms), 드라이버 보고 Yms, est Zms, 보정 +Wms — <판정>
[실측 YYYY-MM-DD] 에코 <상대>(<경로 lan|public|relay>): 왕복 Xms, 편도 Yms, 입→귀 Zms, 핑 Ams, 지터 버퍼 Bms — <판정>
```

예:

```
[실측 2026-11-12] 루프백 Focusrite USB ASIO (asio), 버퍼 64, 프레임 2.5ms 48000Hz/64: 왕복 6.10ms(σ 0.010ms), 드라이버 보고 5.90ms, est 5.17ms, 보정 +3.43ms — 정상
```

(위 숫자는 형식 예시이며 실측값이 아니다.)

함께 적을 것: Windows 버전, Focusrite 드라이버 버전, 앱 커밋, 케이블(라인 → 라인 / 헤드폰 → 라인 / 스피커 → 마이크).

실합주 진단 zip(지터 버퍼 `bufferMs`, 은닉·손실, 처리 지연 `estLatencyMs`, 첫 소리, 연결 결과)의 수치와 GOAL 판정표는 `diag_report` 도구로 뽑는다 — 명령과 출력은 [TEST-SESSION.md 8절](TEST-SESSION.md#8-결과-기록표)의 "zip을 받은 뒤" 단락.

## 7. 문제 해결

| 증상 | 원인·조치 |
|---|---|
| "입출력 레이트가 달라" | 입력·출력 장치가 다른 레이트로 열렸다. 같은 인터페이스(ASIO 듀플렉스)로 잰다 |
| "입력 콜백이 돌지 않습니다" | 입력 장치가 다른 앱에 잡혀 있거나 분리됐다. 테스트를 껐다 켠다 |
| 루프백이 0~1ms | 직접 모니터가 켜져 있다 |
| 매번 신호 미검출 | 입력 채널이 연결한 단자와 다르다(Ch1/Ch2), 또는 INST/게인 최소 |
| 에코 "수락하지 않았습니다" | 상대가 30초 안에 허용하지 않았다, 또는 상대 앱이 이 기능 이전 버전이다 |
| 에코 "불안정"(흩어짐) | 회선 지터가 크다(튄 값 1개는 이미 빼고 본 결과). 잠시 뒤 다시 재고, 계속되면 지터 버퍼·손실 표시를 함께 적는다 |
| 에코 "불안정"(절반 이하) | 돌아온 클릭이 절반 이하 — 손실이 많다. 연결 상태(손실·은닉)를 적고 다시 잰다 |

## 8. 야간 자동 측정과 알림 (long-sim·soak)

GOAL 1절(지연 누적)·2절(60분 안정성)의 자동 근거는 CI 야간 실행이다: 매일 03:30 KST(`schedule`, cron `30 18 * * *`)에 `.github/workflows/ci.yml`의 `long-sim`(6피어 60분 가상 시간)과 `soak`(6엔진 실시간 60분 × 3 — 기본·초저지연·전체 기능 `soak_full`)만 GitHub 호스팅 Windows 러너에서 돈다(코드는 `develop`, 워크플로는 기본 브랜치 `main`의 것 — main에 반영돼야 동작). 수치는 각 잡 실행 페이지의 **요약(Job summary)** 과 아티팩트(`sim-report-long-*`, `soak-report-*`)에 남는다. **알림은 리포의 GitHub 이슈(라벨 `nightly`)로 온다**: 야간 실행에서 둘 중 하나라도 실패·취소·시간 초과면 `nightly-report` 잡이 "야간 장시간 잡 실패 (long-sim·soak)" 이슈를 열고(이미 열려 있으면 댓글만), 다음 야간 실행이 모두 성공하면 이 두 알림 이슈(같은 라벨의 다른 이슈는 그대로)에 "복구됨" 댓글을 달고 닫는다. 알림을 못 하면(API 오류) `nightly-report` 잡이 실패로 남고 실행 요약에 사유가 적힌다. 야간 실행이 아예 뜨지 않는 경우(main에서 schedule이 빠짐, 워크플로 비활성 — 공개 리포는 60일 무활동이면 자동 비활성)는 develop push마다 도는 `nightly-watch` 잡이 마지막 schedule 실행이 36시간을 넘으면 "야간 장시간 잡이 돌지 않음" 이슈를 연다(기록이 하나도 없으면 schedule이 main에 들어간 2026-11-20 10:55 KST부터 잰다; API 오류는 경고만 하고 push 실행을 실패시키지 않는다). **알림 잡도 워크플로라서 main에 반영된 뒤부터 동작한다**(`nightly-watch`만 develop push에서 먼저 돈다) — develop에만 있는 동안의 야간 실패는 알림이 없고 열린 "돌지 않음" 이슈도 자동으로 닫히지 않는다. 한계: 중복 방지는 "조회 뒤 생성"이라 develop push가 연달아 들어오면 같은 이슈가 둘 열릴 수 있고(다음 성공한 야간 실행이 모두 닫는다), 감시는 push가 있을 때만 돌아 push 없는 주말에는 누락을 그만큼 늦게 안다. 이슈 알림을 받으려면 리포를 Watch(최소 Issues)해 두면 된다. 로직은 `scripts/nightly-issue.mjs`(로컬 확인: `GITHUB_TOKEN=$(gh auth token) GITHUB_REPOSITORY=<owner/repo> node scripts/nightly-issue.mjs stale --dry-run`), 기록은 `gh run list --workflow ci.yml --event schedule`.

**soak 리포트의 멈춤 감시**(2026-12-30 추가, [probe-stall-2026-12-30](overhaul/probe-stall-2026-12-30.md)): 리포트 "측정값" 표의 `멈춤 감시` 줄은 가짜 장치 스레드가 타이머 잠에서 늦게 깬 최대와 콜백 한 번이 걸린 최대(둘은 예열·엔진 시작 구간 포함), 감시 스레드 간격 최대(측정 구간)를 늘 적는다. 스레드가 100 ms 넘게 멈추면 `멈춤 사건` 절에 누가·언제·얼마나 멈췄는지, 모양과 쪽(`[SleepersLate · IdleSystem]`처럼), 그 사이의 프로세스 CPU·코어 유휴 최소가 나오고, 판정이 떨어졌으면 실패 문구 끝에도 붙는다. **판정에는 쓰지 않고, 판정에서 아무것도 빼지 않는다.** 쪽을 읽는 법: `Engine`(콜백이 오래 걸렸다·워커만 늦었다)이면 엔진을 본다. `IdleSystem`은 자는 스레드들이 같이 늦게 깬 사이 모든 코어가 놀았고(유휴 75% 이상) 이 프로세스도 CPU를 거의 쓰지 않았다(50% 이하)는 뜻이다 — 엔진의 스레드가 CPU를 붙잡은 것은 아니지만 무엇이 깨우기를 늦췄는지는 말하지 않는다. `Unknown`은 가를 값이 없다(Linux 러너는 OS 값을 못 읽어 늘 이것이다, 코어가 차 있었다, 장치 스레드만 늦었다) — **엔진 탓이 아니라고 읽지 않는다**: 엔진의 워커·수신 스레드가 CPU를 붙잡아 장치 스레드를 민 회귀도 이 모양으로 나온다. 한 번의 0.6초 멈춤은 은닉 5초 창을 4%대로 올려 판정(2%)을 떨어뜨린다.

## 9. xrun 30분 프로브 (GOAL 2-2)

GOAL 2절 "권장 설정 xrun 30분 동안 0회"를 **앱·서버·방 없이** 재는 도구다. 실제 장치를 앱과 같은 설정으로 열어 두고 xrun을 세어, 작은 JSON 파일과 판정 한 줄을 낸다. 돌려 놓고 30분 뒤 결과 파일만 보내면 된다.

```
cd client/src-tauri
cargo run --release -p band-engine --example xrun_probe
```

- 기본값: 드라이버 **WASAPI 독점**(GOAL의 권장 설정) · 프리셋 **균형**(버퍼 128 · 5ms) · **30분** · 기본 장치. **소리는 나지 않는다**(내 입력을 스피커로 내보내지 않는다 — 모니터 게인을 스트림을 열기 전에 0으로 둔다, 하울링 없음). 독점 모드라 도는 동안 **그 장치로 나가던 다른 앱 소리는 멈춘다**.
- 끝나면 화면 맨 아래에 판정 한 줄과 결과 파일 경로가 나온다. 파일은 실행한 폴더의 `xrun-probe-<시각>.json`이고 1분마다 덮어쓰므로 중간에 꺼도 그때까지가 남는다(`"complete": false`).
- 릴리스로 돌린다(`--release`). 디버그 실행은 xrun이 실제보다 많이 나온다.

| 인자 | 뜻 | 기본 |
|---|---|---|
| `--driver wasapi-exclusive\|wasapi-shared\|asio` | 드라이버. `asio`는 `--features asio`로 빌드해야 한다 | `wasapi-exclusive` |
| `--minutes N` | 측정 시간(분). 30 미만이면 xrun이 0이어도 "판정 불가" | `30` |
| `--preset ultraLow\|balanced\|stable` | 앱의 프리셋과 같은 값(버퍼·프레임·코덱·지터 한계) | `balanced` |
| `--buffer N`, `--frame 2.5\|5\|10` | 프리셋 위에 덮어쓴다 | 프리셋 값 |
| `--list` | 재지 않고 장치 이름을 **방향마다** 보여 준다(`--driver`로 고른 계열 — WASAPI 공유·독점은 같은 목록). 아래 두 인자에 그 이름을 그대로 쓴다 | — |
| `--input-device "이름"`, `--output-device "이름"` | 입력·출력 장치 이름. WASAPI는 방향마다 이름이 다르다(예: "마이크(…)"와 "스피커(…)") — 정확히 같아야 찾는다. 한쪽만 주면 다른 쪽은 기본 장치 | 기본 장치 |
| `--device "이름"` | 입·출력 이름이 같은 장치(ASIO)의 줄임 꼴 — 둘 다에 같은 이름을 쓴다 | — |
| `--warmup-s N` | 스트림을 연 직후 이만큼은 판정에서 뺀다(그동안의 xrun은 `warmupXruns`로 따로 적는다) | `5` |
| `--out 파일.json` | 결과 파일 경로 | `xrun-probe-<시각>.json` |

끝 코드: **0** 통과·판정 불가(재기는 했다) · **1** 실패 · **2** 인자 오류 · **3** 장치를 열지 못해 재지 못했다(이름이 틀렸거나 다른 앱이 독점 중 — `--list`로 이름을 확인한다). `--help`·`--list`는 0.

판정 줄:

| 판정 | 조건 |
|---|---|
| **통과** | 연 장치가 `wasapiExclusive` · 측정 30분 이상 · xrun 0 · 장치 분실·스트림 정지·재시작 없음 |
| **실패** | 연 장치가 `wasapiExclusive`인데 xrun이 1회 이상이거나, 장치를 잃었거나, 스트림이 멈췄거나 재시작했다(짧은 실행이어도 실패) |
| **판정 불가** | 연 장치가 권장 설정이 아니다(공유 `wasapiShared3`·폴백 `cpalWasapi`·ASIO — 숫자는 참고로 남는다), 또는 측정이 30분에 못 미친다 |

예: `판정(GOAL 2-2 권장 설정 xrun 30분 0회): 통과 — 30.0분 동안 xrun 0 [wasapiExclusive 48000Hz 버퍼 144 · 주기 3.00ms]`

파일에 든 것: 요청한 설정(`requested`), 실제로 열린 장치(`opened` — 백엔드·레이트·버퍼·주기·`estLatencyMs`), `xruns`(판정 값)·`warmupXruns`·`inputDiscontinuities`·`streamErrors`·`streamRestarts`·`deviceLost`·`streamFailed`, 분마다(`perMinute`)의 xrun·출력 콜백 실행시간 p99/최대(µs)·p99 ÷ 장치 주기(%)·콜백 수 ÷ 기대의 최소(% — 100 아래면 그 창에 콜백이 덜 불렸다)·워커가 늦게 깬 최대(µs), 판정(`verdict`), 마지막 엔진 통계(`lastStats`). 장치 이름은 인자로 준 것만 들어간다(`requested.inputDevice`·`outputDevice`).

한계: 앱의 테스트 모드와 같은 엔진(입·출력 스트림, RT 콜백, 워커)이라 **피어가 없다** — 수신·디코드·믹스 부하는 들어 있지 않다. 합주 중의 xrun은 진단 zip(`diag_report`)으로 본다. 새 계수를 넣지 않았다: 엔진이 이미 내는 통계를 1초마다 읽을 뿐이라 콜백 경로는 앱과 같다. 판정 논리는 `cargo test`가 가짜 장치로 본다(`examples/xrun_probe.rs`의 `tests`).

## 10. 화면이 연주를 방해하는가 — 화면 부하 × 엔진 프로브 (A22의 자동 대역)

합주실 화면(레벨 막대·빛 효과)을 그리는 일이 **같은 PC의 엔진**을 밀어내는지 재는 도구다. 화면 조건을 번갈아 켜고 그동안 엔진 프로브를 돌려, 조건별 가운데 값과 최소~최대(= 실행 간 흔들림)를 표로 낸다. 판정은 없다 — 사람이 읽는다. 읽을 때 조심할 것: "화면 없음"끼리의 최소~최대는 그날 PC의 다른 부하가 만든 폭이라, 그것을 잡음으로 쓰면 "다른 부하만큼의 효과"보다 작은 것은 모두 차이 없음이 된다. 범위가 겹친다는 것은 차이가 없다는 뜻이 아니다 — 절대값(기준까지의 여유)과 가운데 값의 방향, 같은 라운드 안의 짝 차이를 같이 본다.

```
cd client && npm run e2e:build                      # 미리보기 화면(가짜 주소, 서버 없음)
cd client/src-tauri && cargo build --release -p band-engine --example ui_load_probe --example xrun_probe
node scripts/ui-audio-proof.mjs --rounds 3 --seconds 120 --conditions none,ui,heavy --out <결과 폴더>      # 약 40분
node scripts/ui-audio-proof.mjs --dry-run                                                                  # 계획·예상 시간만
node scripts/ui-audio-proof.mjs ... --out <같은 폴더> --resume                                              # 빠진 실행만(프로브가 실패한 실행 포함). 길이·드라이버 등 재는 조건이 옛 실행과 다르면 거절한다
node scripts/ui-audio-proof.mjs --conditions none,heavy --affinity-mask 0xF --device-driver none --out ..  # 코어가 모자란 PC 흉내: 스크립트·브라우저·앱·프로브를 논리 프로세서 0~3에만 묶는다
node scripts/ui-audio-proof.mjs --conditions heavy+load,heavy+load+tapold --mesh-rate 44100 --device-driver none --out ..  # 가짜 장치를 44.1 kHz로(48 kHz가 아니면 믹스 탭 스레드가 리샘플을 한다. 기본 48000 — 프로브 `--rate`)
```

| 조건 | 무엇을 띄우나 |
|---|---|
| `none` | 화면 없음(브라우저를 띄우지 않는다) |
| `ui` | 합주실 미리보기 1장(`/dev/room?view=performer&levels=live`, 960×600) + 웹 관람 1장(`view=web`, 1200×700) — 막대가 실제 앱의 빠르기로 움직인다 |
| `heavy` | 합주실 6장(`--heavy-rooms`) + 웹 관람 2장 — 화면 일이 여러 배인 경우. 한 모니터에 다 들어가게 칸이 작아진다(그려진 크기는 결과의 실행별 표에 남는다) |
| `ui4x` | `ui`와 같되 페이지마다 CPU 4배 느리게(CDP) |
| `old` / `move` | A+ 이전 커밋의 e2e 빌드(`--old-dist`) / 지금 빌드를 같은 주소(`levels=move`)로 — "화면이 있다"와 "A+ 화면이다"를 가른다. A+ 이전 미리보기는 앱 합주실의 막대를 움직이지 못한다(웹 관람 장만 움직인다) |
| `edge` | `ui`를 Edge(WebView2와 같은 엔진)로 |
| `room` | **제품 모양**: 합주실 창 하나(1280×800 — 실제 앱 창의 기본 크기). 코어를 묶어 재는 측정의 기준 조건 |
| `roomold` | A+ 이전 커밋의 같은 화면·같은 레벨 공급·같은 크기. `--old-dist`에는 **레벨 공급을 맞춘 빌드**를 준다: A+ 이전 커밋(`c15dc885`)을 따로 꺼내 `git apply scripts/ui-audio-proof-old-feed.patch`(미리보기의 레벨 공급만 지금 빌드와 같게 — 화면 코드는 건드리지 않는다) 뒤 `npm run e2e:build` |
| `roomrm` | `room`에 움직임 줄이기(`prefers-reduced-motion`) — 막대가 계단으로 간다. 3단계 자동 낮춤을 강제로 켜는 스위치가 없어 대신 쓴다(다른 움직임도 꺼지므로 조금 더 덜 그린다) |
| `roommin` | `room` 창을 최소화 |
| `roomlow` / `taurilow` | `room` / `tauri`의 브라우저 프로세스 전부를 "보통보다 낮음" 우선순위로 |
| `<조건>+awake` | 같은 조건에 **코어 깨워 두기** — 묶인 코어마다 가장 낮은 우선순위(Idle)로 헛도는 프로세스 하나(프로세스마다 코어 하나에 묶는다 — 2026-12-30의 a4·a2·diag3 묶음은 묶기 전 값이다). 엔진·화면의 CPU를 뺏지 않고 코어가 잠들지만 않게 한다. 화면 없음이 화면 있음보다 늦는 까닭(잠든 코어)을 걷어내고 견줄 때 쓴다. PC 전체 CPU가 그만큼 오른다 |
| `<조건>+load` | 같은 조건에 **보통 우선순위 부하** — 묶인 코어마다 보통 우선순위로 헛도는 프로세스 하나(코어마다 묶는다). 사용자가 다른 프로그램을 같이 돌려 코어가 차 있는 경우의 흉내다. `none+load`가 바탕이고 `room+load`·`tauri+load`·`heavy+load`를 그것과 견준다. CPU만 쓰는 단순한 부하다(메모리·디스크·GPU는 안 쓴다). 헛도는 프로세스는 스크립트가 PID로 끝내고, 스크립트가 강제로 죽어도 부모가 사라지거나 정한 시간이 지나면 스스로 끝난다 |
| `<조건>+tapold` | 같은 조건에서 프로브의 **믹스 탭 스레드(`band-mix-tap` — 레벨 묶음을 낸다)만 예전처럼 보통 우선순위**로 둔다(프로브 `--tap-priority normal`). 제품은 그 스레드를 보통보다 높게 둔다(`sys::prio::tune_tap_thread`) — 올리기 전과 견주는 짝이다(`room+load` ↔ `room+load+tapold`). 화면·부하는 그대로이고, 다른 꼬리 뒤에 붙인다 |
| `<조건>+tap9` | 같은 조건에서 그 스레드를 **한 단계만(9)** 올린다(프로브 `--tap-priority above`) — MMCSS 등록이 실패한 PC에서 제품이 쓰는 높이다. 제품 높이(10)·올리기 전(`+tapold`)과 셋으로 견준다 |
| `tauri` | **실제 데스크톱 앱**(`--app-exe <band.exe>` — `cargo build -p band`의 `debug/band.exe`)을 띄워 그 창(Tauri + WebView2)에 합주실 미리보기 1장을 그린다. 로그인·서버·방이 없어도 된다: WebView2의 원격 디버깅 포트로 창을 미리보기 주소로 보낸다. 프로필은 결과 폴더 안에 따로 둔다(실제 앱 데이터와 섞이지 않는다). 앱 안의 엔진은 돌지 않는다 — 재는 엔진은 따로 도는 프로브다 |

실행 하나 = 조건 하나를 켠 채 ① **가짜 장치 풀메시 프로브**(`ui_load_probe` — 엔진 6개, 실제 시계·실제 UDP, 균형 프리셋, `--seconds`) ② **실제 장치 프로브**(9절의 `xrun_probe`, `--device-driver` — 기본 WASAPI 공유. `wasapi-exclusive`는 도는 동안 그 장치의 다른 소리가 멈춘다, `none`이면 건너뛴다)를 차례로 돌린 것이다. 라운드마다 조건 순서를 한 칸씩 돌린다(A B C → B C A → C A B) — 다른 프로그램의 부하나 열이 한 조건에 몰리지 않게.

**창**: 기본은 실제 창(`--window headed`)이다. 가장 넓은 모니터에 서로 겹치지 않게 늘어놓고(`--screen x,y,너비,높이`로 영역을 정할 수 있다), 재는 도중 다른 창이 덮어도 그리기를 멈추지 않게 창 가림 감지를 끈다. 도는 동안 창이 뜨고 닫히기를 되풀이한다. `--window headless`는 창 없이 하드웨어 GPU로 그린다(화면에 내보내는 단계가 없다). 실행마다 결과에 남는 확인: GPU 합성이 켜졌는지(`gpu_compositing`·GL 렌더러), 재기 전·후에 모든 장이 움직이고 보이는 상태였는지, 재고 난 직후 3초 동안 그린 프레임 수(가장 많이 그린 창의 값 + 창마다의 값 `drawnFpsPerLayer` — 재는 **도중**의 값은 아니다), 실제로 그려진 크기와 화면 배율. 화면이 잠겼는지·모니터가 꺼졌는지는 기록하지 않는다(돌리는 사람이 본다). 이 스크립트는 자기가 띄운 브라우저·앱·프로브만 끝낸다(PID로). 브라우저 조건은 바깥 네트워크를 막지만 `tauri` 조건은 막지 않는다 — 실제 앱이 뜨면서 하는 요청(업데이트 확인 등)이 나갈 수 있다. `tauri`의 WebView2 프로필 폴더(`webview2-profile`)는 결과 폴더 안에 남는다.

`ui_load_probe`가 내는 값(엔진 코드는 건드리지 않는다):

| 값 | 뜻 |
|---|---|
| 콜백 늦음 p50·p99·최대, 1ms·한 주기 넘게 늦은 횟수 | 가짜 장치 입력 스레드(실제 장치 콜백처럼 MMCSS "Pro Audio"로 올린다)가 제 시각보다 늦게 불린 양. 다른 프로세스에 CPU를 뺏기면 여기부터 늘어난다. 가짜 장치의 무작위 지연은 끈다 |
| 콜백 간격 편차 p99·최대 | 이웃한 콜백 사이 간격이 장치 주기(2.67ms)에서 벗어난 양 |
| xrun, 콜백 실행시간, 워커가 늦게 깬 양 | `EngineStats`(1초마다) |
| 은닉률(전체·5초 창 최대), 버퍼 지연 p50·p99 | 30쌍 전체 |
| 워커 CPU, 엔진 1개 몫 프로세스 CPU | 코어 1개 = 100 |
| 스레드 우선순위 상태(`threadPriority`) | 엔진별 워커·수신 스레드가 MMCSS에 등록됐는지, 가짜 장치 콜백 스레드의 OS 우선순위 값, 측정 끝에 같은 승격 경로가 MMCSS에 등록되는지 — 승격이 실패한 채 잰 값인지 가린다(프로브 JSON에만, 표에는 없다) |
| 레벨 묶음 간격 p99·최대, seq 건너뜀 | 엔진 0의 방송 탭(앱과 같은 `subscribe_mix_with_levels`) — 엔진의 믹스 탭 스레드(`band-mix-tap` — 제품은 보통보다 높게 둔다, 조건 꼬리 `+tapold`·`+tap9`로 바꿔 잰다)가 묶음을 넘겨주는 시각을 적는다. 기대 100ms, 500ms를 넘으면 관람자 막대가 빠진다. 프로브 JSON에는 최대 간격이 난 시각(`levels.gapMaxAtS` — 재기 시작부터의 초)과 200ms·500ms를 넘은 횟수(`gapsOver200ms`·`gapsOver500ms`)도 남는다. **seq 건너뜀은 탭 링이 넘쳤는지를 말해 주지 않는다**(seq는 탭 스레드가 묶음을 낼 때 스스로 올린다) — 링이 넘쳐 믹스를 잃었는지는 받은 청크 수 대 기대 수(`levels.mixChunks` 대 `expectedMixChunks`)로 본다(엔진에는 버린 수를 세는 값이 없다) |
| 사건 시각(`events`) | 탭 스레드가 소리를 늦추는지 가르는 용도. `xrunTicks`: xrun이 는 1초 표본([초, 엔진, 는 수] — 1초 해상도). `lateCallbacks`: 1 ms 넘게 늦은 콜백 하나하나([ms, 늦은 µs, 엔진]). `lateAfterTapChunkMs`: 그 늦은 콜백이 직전 탭 청크(20 ms마다)에서 몇 ms 뒤였나의 분포 — 탭 스레드가 콜백을 늦춘다면 0~1 ms 칸이 고른 분포(칸마다 약 5%)보다 많아야 한다. 탭 스레드가 깬 시각은 청크를 낸 반복만 보인다(그 사이의 빈 반복은 엔진 밖에서 볼 수 없다). `levels.tapThreadOsPriority`는 탭 스레드의 OS 우선순위 값(보통 0, 9 = 1, 10 = 2) |
| 멈춤 사건(`stall`) | **늘 켜져 있다**(2026-12-30 추가, [probe-stall-2026-12-30](overhaul/probe-stall-2026-12-30.md)). 스레드가 `--stall-ms`(기본 100 ms) 넘게 멈추면 겹치는 것끼리 한 사건으로 묶어 누가(`dev<i>.in/out.wake` 가짜 장치 스레드가 타이머 잠에서 늦게 깸 · `dev<i>.in/out.callback` 콜백 한 번이 오래 걸림 · `worker<i>` 워커가 늦게 깸(2초 창 값이라 시각은 대략) · `watch.sleep`/`watch.park`/`watch.spin` 엔진과 무관한 감시 스레드 · `tap.chunk`/`tap.levels` · `probe.tick`) 언제 얼마나 멈췄는지, 그 사이 OS 값(`os`: 이 프로세스가 쓴 CPU — 멈춤 뒤 따라잡기 몫이 섞인다, 논리 프로세서별 유휴 비율, 페이지 폴트, 벽시계·절전 제외 시계가 간 양, 끝난 때의 Unix 시각)을 적고 stderr에 `멈춤 감지: …` 한 줄을 낸다. **모양(`cause`)**: `engineCallback`(콜백이 오래 걸림) · `workerOnly`(워커만 늦음) · `sleepersLate`(장치와 감시 스레드가 같이 늦게 깸) · `processFrozen`/`timerWake`(`--stall-spin`으로 헛도는 감시를 켰을 때: 장치 스레드가 멈췄고 헛도는 스레드도 자는 스레드 멈춤의 절반 이상 멈췄으면 앞의 것, 아니면 뒤의 것. 감시 스레드끼리만 밀린 것은 `watchOnly`다 — 헛도는 스레드는 유휴 우선순위라 부하가 없어도 저 혼자 0.1초쯤 밀린다) · `deviceOnly` · `watchOnly`(감시 스레드만 밀림 — 소리와 무관). **쪽(`side`)**: `engine`(엔진을 볼 것) · `idleSystem`(그 사이 모든 코어 유휴 75% 이상 + 프로세스 CPU 50% 이하 — 엔진의 스레드가 CPU를 붙잡은 것이 아니다. 무엇이 깨우기를 늦췄는지는 말하지 않는다) · `unknown`(가를 값이 없다 — **엔진 탓이 아니라고 읽지 않는다**) · `watchOnly`. **멈춤이 있었다고 그 실행을 은닉·xrun 집계에서 빼지 않는다** — 표에 사건을 같이 적는다(`ui-audio-proof.mjs`의 표·CSV에 사건 수·가장 긴 멈춤·모양/쪽 칸이 있다). `maxUs`는 문턱과 상관없이 본 가장 긴 값이다(장치 값은 예열 포함). 감시 스레드(10 ms마다 OS 값 읽기)는 늘 돈다 — #390 앞의 프로브 값과 견줄 때 이 차이가 있다(부하 없는 실행의 값은 앞과 같은 범위였다). 2026-12-30~31 개발 PC 한 대에서, 부하 없는 120초 실행 350번 중 10번에 시스템 전체의 타이머 깨우기가 0.16~1.67초 멈췄다(다른 프로세스의 타이머도 같이 늦었고 코어는 놀았다). 10번 모두 프로브를 논리 프로세서 0~3에 묶은 실행이었지만(헛도는 감시 없이 묶은 160번 중 10번, 묶지 않은 140번 중 0번) 멈춤이 시간에 몰려 났고, 두 조건을 같은 길로 띄워 번갈아 견준 것은 3/80 대 0/80(Fisher 양쪽 p = 0.25)이라 묶음 탓인지 그 시각 탓인지는 가르지 못했다 — 늘 그렇다는 비율로 쓰지 않는다. PC를 쓰는 중이면 감시 스레드와 바깥 프로세스의 타이머가 0.1~0.3초 밀리는 일이 따로 있다(코어가 찬 것 — 장치 스레드는 제때 깬다, `watchOnly`). **앞선 묶은 측정에 미치는 것**: `ui-audio-proof-2026-12-29` · `ui-audio-contention-2026-12-30`의 옛 실행 378개 가운데 콜백이 20 ms 넘게 늦은 것은 #388 `a4` 2라운드 `none` 하나뿐이다 — 나머지 실행은 이 멈춤에 닿지 않았다. 그 도구는 스크립트·브라우저·프로브를 통째로 묶고, 이번 재현은 프로브만 묶었다(조건이 같지 않다) |

화면 쪽 값: 브라우저 전체 CPU(코어 1개 = 100)와 그중 GPU 프로세스, 페이지 메인 스레드 시간(ms/초, `TaskDuration` — trace로 잰 `meter-perf.mjs`의 값과 정의가 달라 더 크게 나온다), PC 전체 CPU(다른 프로그램 몫이 들어 있다 — 실행 사이에 크게 다르면 그 실행은 시끄러웠다).

**코어가 모자란 PC 흉내와 원인 가르기**(2026-12-30 추가): `--engines 2`(나 + 상대 1명)에 `--affinity-mask 0x3`·`0xF`가 제품 모양이다. `--witness`는 프로브 안에 **증인 스레드** 넷을 같이 돌린다 — 콜백과 같은 주기·같은 타이머 잠으로 깨되 우선순위만 다른 스레드(MMCSS · TIME_CRITICAL · 보통)와, 0.5ms 일찍 깨어 헛돌며 기다리는 MMCSS 스레드. 넷의 늦음을 견주면 콜백 늦음이 우선순위 탓인지(MMCSS ≠ TIME_CRITICAL), 타이머 굵기 탓인지(헛도는 증인만 빠르다), 화면이 보통 우선순위 일을 미는지(보통 증인만 느리다) 갈린다. 콜백 스레드의 OS 우선순위도 깰 때마다 표본으로 남는다(`threadPriority.callbackThreadPrioritySamples` — 17이 MMCSS가 올린 값). 증인은 그 자체가 부하라 증인을 켠 실행의 엔진 값을 다른 실행과 견주지 않는다. 실행마다 재기 직전 3초의 PC 전체 CPU(`cpuBeforePct` — 다른 프로그램이 PC를 쓰고 있었는지), 묶인 코어별 사용률·DPC·인터럽트 시간·코어 주차 상태(`osCounters`), 브라우저 프로세스의 우선순위 분포(`load.priority`), 자동 낮춤이 켜졌는지(`pages[].stepped`)가 `results.json`에 남는다.

**가짜 장치의 콜백 늦음·xrun은, 코어가 잠들 수 있는 조건(조용한 PC의 화면 없음)과 견줄 때는 화면이 엔진을 미는지의 증거로 쓰지 않는다.** 2026-12-30 측정([ui-audio-contention-2026-12-30](overhaul/ui-audio-contention-2026-12-30.md))에서 이 값은 윈도우 타이머가 깨워 주는 굵기(p50 약 0.3ms)와 잠든 코어를 깨우는 시간(p99에 약 0.4ms)이 정했다 — 화면이 코어를 깨워 두면 오히려 좋아진다. 화면 조건을 견줄 때는 은닉률·버퍼 지연과, 코어를 깨워 두거나 채운 것끼리의 짝(`none+awake` 대 `room+awake`, `none+load` 대 `room+load`), 증인의 조건 간 차이를 본다. **증인이 보여 주는 것은 스레드 스케줄링뿐이다** — 그래픽 드라이버의 DPC·ISR과 실제 드라이버 이벤트 경로는 타지 않는다. `osCounters`의 DPC·인터럽트는 실행 전체의 평균 비율이고 묶인 코어만 읽는다(긴 DPC 한 번은 보이지 않는다 — 최대 길이는 ETW로 재야 한다). 화면을 띄우지 못해 건너뛴 실행은 `skipped.jsonl`과 `results.md`의 "건너뛴 실행" 줄에 남는다.

결과 폴더: `results.md`(표) · `results.json`(요약 + 실행별 원값) · `runs.jsonl`(실행이 끝날 때마다 한 줄) · 실행별 프로브 JSON. 결과 폴더 여러 개를 실행 한 줄짜리 CSV 하나로 모으려면 `node scripts/ui-audio-proof-csv.mjs <out.csv> <결과 폴더…>`(증인의 우선순위 표본·은닉 건수·자동 낮춤이 켜진 장 수도 열로 나온다).

한계 — 이 도구가 **증명하지 못하는 것**:
- 풀메시 프로브는 가짜 장치다. 가짜 장치는 **타이머 잠으로 깬다** — 보는 것은 스케줄링·타이머 지연뿐이고, 드라이버 이벤트 경로와 그래픽 드라이버의 DPC/ISR 지연(화면이 소리를 끊는 흔한 길), 공유 모드의 `audiodg`는 보지 못한다. 잠자기의 바닥 때문에 콜백 늦음 p50이 어느 조건에서나 0.3ms 언저리다(그보다 작은 효과는 안 보인다). 실제 드라이버(WASAPI 독점·ASIO)의 콜백이 화면 부하에 밀리는지는 `--device-driver wasapi-exclusive`·`asio`로 돌리거나 [사람] A22로 본다. 실제 장치 프로브에는 피어가 없다(수신·디코드·믹스 부하 없음).
- 엔진 6개가 한 프로세스에 있다(제품은 1개) — 스레드끼리 스스로 다투는 몫이 바탕에 깔려 있다.
- 귀로 듣는 끊김은 재지 못한다. 미리보기 화면은 가짜 상태다(엔진 통계를 실제로 읽어 그리는 길 — Tauri 이벤트 — 은 타지 않는다).
- 한 PC의 값이다. 코어가 남는 PC에서 화면이 엔진을 흔들지 않았다는 결과는 **화면과 엔진이 코어를 다투는 PC**(코어 2~4개, 전원 절약)에 대해 아무 말도 하지 않는다 — `--affinity-mask`가 그 경우를 흉내 내지만(코어 수만), 느린 코어·약한 그래픽·열 제한은 흉내 내지 못한다.
- 이 도구의 결과로 사람 확인(A22 ①②: 릴리스 앱 안에서 엔진이 도는 채 10분씩)을 건너뛰지 않는다 — 재는 것이 다르다(조건마다 2분, 실제 장치 프로브에 피어 없음, 엔진이 앱 밖).

## 11. 앱 경로의 레벨 묶음 간격 — 실제 앱 안에서 (탭 스레드 → Tauri 채널 → 웹뷰 JS)

10절의 프로브는 엔진이 레벨 묶음을 **넘겨주는 시각**까지만 본다. 제품에서는 그 뒤에 `engine_subscribe_mix`의 `Channel<MixLevels>`(JSON, `webview.eval`) → 앱 메인 스레드 → WebView2 → 웹뷰 메인 스레드의 JS 콜백이 붙는다. 이 절의 도구는 그 구간을 **실제 앱**(제품과 같은 `band_lib::run()`을 띄우는 릴리스 실행 파일, Tauri + WebView2) 안에서 잰다 — 실제 장치·로그인·서버·사람 없이.

레벨 묶음이 가는 길(코드): `engine::tap`(믹스 탭 스레드, 100 ms마다) → `commands.rs` `engine_subscribe_mix`의 `ch.send` → `engineApi.ts` `engineSubscribeMix`의 `levels.onmessage` → `mixSource.onLevels` → `levelFrameSender`(틀 만들기) → `MixBroadcaster.pushLevels`(관람자마다 WebRTC 데이터 채널) → **관람자 쪽** `viewerLevels`(늦춰 그리기, 500 ms 동안 틀이 없으면 막대를 뺀다) → 스토어 → 막대. **연주하는 사람 자신의 막대는 이 길이 아니다**(엔진 통계 500 ms 폴링). 이 도구가 재는 것은 JS 콜백에 닿는 데까지다 — 데이터 채널과 관람자 화면은 재지 않는다.

```
# 리포 루트에서(Git Bash). PowerShell이면 TAURI_CONFIG 줄만: $env:TAURI_CONFIG = node scripts/app-level-gap.mjs --tauri-config
(cd client && npm run e2e:build)                                  # 앱에 묻을 화면(합주실 미리보기 /dev/room이 들어 있는 빌드)
(cd client/src-tauri && cargo build --release -p band-engine --example app_mesh_peers)    # 상대 연주자 엔진들(가짜 장치)
(cd client/src-tauri && TAURI_CONFIG="$(node ../../scripts/app-level-gap.mjs --tauri-config)" \
   cargo build --release -p band --features level-probe --example level_probe_app)         # 측정용 앱
node scripts/app-level-gap.mjs --rounds 5 --seconds 120 --conditions e2-vis,e2-vis+load,e2-min,e2-min+load --out <결과 폴더>
node scripts/app-level-gap.mjs --dry-run                                           # 계획·예상 시간만
node scripts/app-level-gap.mjs --csv <out.csv> <결과 폴더…>                         # 실행 한 줄짜리 CSV
```

`--tauri-config`가 내는 `TAURI_CONFIG`는 둘을 바꾼다: 화면을 e2e 빌드로(`frontendDist`), 그리고 CSP `connect-src`에 `http://127.0.0.1:*`를 더한다(페이지의 기록기가 측정 스크립트에 말하는 길 — 제품 설정 파일은 바꾸지 않는다). 미니덤프의 스택에 함수 이름이 나오게 하려면 빌드할 때 `CARGO_PROFILE_RELEASE_DEBUG=line-tables-only CARGO_PROFILE_RELEASE_STRIP=none`을 같이 준다(생성 코드는 같고 `.pdb`가 옆에 생긴다).

**시험 전용 실행 파일**: 측정에 쓰는 것은 `band.exe`가 아니라 `level_probe_app.exe`(`client/src-tauri/examples/level_probe_app.rs`)다 — 제품과 같은 `band_lib::run()`(같은 창·커맨드·채널)을 띄우되 그 전에 어댑터의 끼움 자리(`commands::probe`)에 가짜 장치와 시각 기록을 넣는다. 끼움 자리와 이 실행 파일은 앱의 `level-probe` 피처(`client/src-tauri/Cargo.toml`, 기본 꺼짐 — 배포 빌드·`cargo build`·CI의 제품 구성에는 없다) 뒤에 있다. 앱 크레이트(`src`)는 엔진의 시험 표면(`testing`)을 쓰지 못하므로(아키텍처 테스트) 가짜 장치를 만드는 코드는 예제에 있다. 환경변수 `BAND_LEVEL_PROBE=1`이 없으면 이 실행 파일도 평소대로 뜬다. 있으면 장치가 가짜 장치(48 kHz 사인)로, 네트워크가 루프백으로 바뀌고(`BAND_LEVEL_PROBE_PORT` = UDP 포트), 구독을 해제할 때 엔진 쪽 기록을 `BAND_LEVEL_PROBE_OUT` 머리말의 파일로 쓴다. 묶음·청크의 내용과 보내는 길(계약)은 그대로다. **이 실행 파일을 배포하지 않는다**(화면도 e2e 빌드다).

실행 하나: 앱을 띄우면 → 앱이 페이지 읽기가 끝날 때 측정 스크립트가 써 둔 기록기(`BAND_LEVEL_PROBE_PAGE`)를 그 페이지에서 실행한다(**원격 디버깅 없이** — `eval`) → 기록기가 합주실 미리보기(`/dev/room?view=performer&levels=live` — 막대가 앱의 빠르기로 움직인다)로 가서, 다른 프로세스의 상대 엔진 1~5개(`app_mesh_peers`)와 **실제 커맨드**(`engine_start` · `engine_add_peer`)로 풀메시를 이루고 → `engine_subscribe_mix`를 제품과 같은 모양(믹스 청크 채널 + 레벨 채널)으로 구독하고 → 정해진 초를 스스로 기다린 뒤 구독을 해제하고 기록을 스크립트에 보낸다(`http://127.0.0.1:<포트>` — 시작 · 연결 · 구독 · 결과 네 번, **재는 동안에는 주고받지 않는다**). 측정 구간은 레벨 묶음 seq 30(구독 뒤 약 3초)부터 구독 해제까지. 라운드마다 조건 순서를 한 칸씩 돌린다. Ctrl+C로 끊으면 스크립트가 띄운 앱 · 상대 엔진 · 덮는 창 · 부하 프로세스를 끝내고 나간다.

| 조건 | 뜻 |
|---|---|
| `e<N>-…` | 엔진 수 2~6(앱 1 + 상대 N−1). `e2` = 나 + 상대 1명, `e6` = 6명 |
| `…-vis` | 앱 창을 맨 위(topmost)에 둔다 — 다른 창에 덮이지 않게 |
| `…-min` | 앱 창 최소화 |
| `…-occ` | 앱 창을 다 덮는 맨 위 검은 창을 띄운다(앱 창은 보통 창) |
| `…~nocdp` | 원격 디버깅 포트를 열지 않는다. **없으면(기본) 포트를 열고 Playwright를 붙여 두기만 한다**(재는 동안 아무것도 보내지 않는다 — 12-31 첫 측정과 같은 조건) |
| `…~norepaint` | 기록기가 프레임마다 다시 그리지 않는다(프레임 기록도 없다 — `raf`가 빈다). 제품 화면에 가장 가깝다 |
| `…~nosub` | 믹스를 구독하지 않는다(대조): 엔진 · 화면 · 통계 폴링은 같고 채널 둘만 없다 |
| `…~keep<ms>` | `~norepaint`와 같이: 기록기가 그 간격(10 ms 이상)마다 2픽셀 점을 **한 번** 다시 그린다(프레임 하나 — "아주 가끔 그리면 어떤가"를 볼 때. 그린 횟수는 `draw.keepPaints`) |
| `…+half` | 논리 프로세서 **하나 걸러 하나**에만 같은 부하(PC 전체 약 50%) |
| `…+load` | **모든** 논리 프로세서에 보통 우선순위로 헛도는 프로세스 하나씩(10절 `+load`의 부하). 앱·상대 엔진은 코어에 묶지 않는다(`--affinity-mask` 없음 — 묶은 실행에서만 본 시스템 전체 멈춤을 피한다, [probe-stall-2026-12-30](overhaul/probe-stall-2026-12-30.md)) |

| 값(runs.jsonl · CSV) | 뜻 |
|---|---|
| `js.gapMs` p50·p99·최대, `over200`·`over500`, `seqBreaks` | **JS 콜백에 닿은 묶음 사이의 간격**(`performance.now()`). 기대 100 ms. 관람자 화면은 500 ms 동안 틀이 없으면 막대를 뺀다 |
| `engine.gapMs`, `engine.sendUs` | 같은 실행에서 앱(탭 스레드)이 같은 묶음을 **보내기 직전** 시각의 간격, `Channel::send` 한 번이 걸린 시간 |
| `path.extraMs` p50·p99·최대, `over50`·`over100`, `lost` | 묶음마다 (JS에 닿은 때 − 앱이 보낸 때)에서 **그 실행의 가장 작은 값을 뺀 것** — 길이 더한 지연. 두 시각은 같은 단조 시계(QPC)지만 원점이 달라 절대값은 모른다("가장 빨리 닿은 묶음보다 얼마나 더"). `lost` = 앱은 보냈는데 페이지가 못 받은 묶음 |
| `chunks.js` · `chunks.engine` | 믹스 청크(20 ms마다, 7680바이트 — Tauri는 1024바이트를 넘는 raw를 `eval` + 페이지의 fetch로 보낸다)의 같은 값. 레벨 채널과 같은 IPC 줄을 쓴다 |
| `mixTap` | 엔진이 스스로 센 믹스 탭 통계(`EngineStats.mixTap` — 설계 4절)를 기록기가 `engine_stats`로 **재는 구간의 처음 · 끝(구독 해제 앞) · 해제 뒤**에 읽은 것(`start` · `end` · `after`). `droppedFrames` · `overflows` · `slowSends`는 **끝 − 처음**(재는 동안 탭 링이 가득 차 버린 프레임 — 장치 레이트 · 넘침 횟수 · 100 ms를 넘긴 보내기 수), `sendMaxMs`는 끝에서 읽은 "엔진 시작부터 가장 긴 보내기"(`sendMaxStartMs`와 같으면 구간 안에 그보다 긴 것은 없었다 — 구간만의 최대는 `engine.sendUs` · `chunks.engine.sendUs`), `subscriptionKept`는 처음 · 끝의 `subscriptionId`가 기록기가 건 구독 번호였는지, `detached` · `detachedNow`는 해제 뒤 값(해제 때 250 ms 안에 끝나지 않아 떼어 둔 탭 스레드 수 · 그중 아직 안 끝난 수). 통계를 10초 안에 못 읽으면 그 칸이 빈다. `~nosub`에서는 구독이 없어 넘침을 세지 않는다(`subscribed` false). CSV `tapDroppedFrames` · `tapOverflows` · `tapSlowSends` · `tapSendMaxMs` · `tapSendMaxStartMs` · `tapSubscriptionId` · `tapSubscriptionLost`(1 = 내 구독이 아니었다) · `tapDetached` · `tapDetachedNow`. 2027-01-01 전의 기록에는 없다(빈칸). `engine_stats` 호출이 셋 는다(처음 · 끝 · 해제 뒤 — 재는 동안에는 늘지 않는다). 처음 읽기는 구간 시작 바로 앞에서 답을 기다리므로 `끝 − 처음`이 덮는 구간은 잰 구간보다 통계 왕복만큼(수 ms) 넓다. 해제 뒤 통계를 못 읽으면 `detached` · `detachedNow`는 빈칸이다 |
| `raf` | 프레임 간격(`requestAnimationFrame`)·초당 프레임. **기록기가 프레임마다 2픽셀 점의 투명도를 바꾼다**: WebView2는 화면에 바뀐 것이 없으면 rAF를 수백 ms씩 부르지 않는다(막대가 쉬는 동안 — 멈춤이 아니다). 그래서 이 측정에서는 초당 약 60프레임이 늘 돈다(제품보다 화면 일이 조금 많다) |
| `draw` | **제품이 스스로 그린 일**(기록기의 점은 뺀다): 초당 인라인 스타일(`style` · `data-off`)을 쓴 횟수 `styleWritesPerS`, Web Animations를 건 횟수 `animatesPerS`, 앱이 창 최소화를 알고 있었는지 `minimizedAttr`(`<html data-window-minimized>` — 구간의 처음>끝. 이 속성을 붙이는 변경은 제품에 싣지 않았다: [minimized-draw-2027-01-01](overhaul/minimized-draw-2027-01-01.md), 조용한 PC에서 다시 잰 [minimized-draw-2027-01-02](overhaul/minimized-draw-2027-01-02.md)). 프레임을 만들지 않고 센다(MutationObserver · `Element.animate` 감싸기). `raf`는 기록기가 프레임을 늘 돌리므로 "최소화된 창이 그리기를 쉬는가"는 이 값으로 본다. **이 관찰자와 감싸기는 2027-01-01부터 늘 걸려 있다**(다시 그리는 조건에서는 기록기의 점이 초당 약 60번 관찰자를 깨운다 — 걸러서 버린다): 페이지 쪽 값은 2026-12-31 실행과 엄밀히 같은 조건이 아니다. 창을 주기적으로 최소화/복원하며 재려면 `scripts/app-level-gap-toggle.ps1`을 같이 돌린다(바꾼 때를 적어 느린 보내기와 맞춰 보려면 [minimized-draw-2027-01-02-data](overhaul/minimized-draw-2027-01-02-data)의 `toggle-log.ps1` · `toggle-match.mjs`) |
| `webviewCpu` | 구독 직후부터 기록을 받을 때까지(재는 구간 + 앞뒤 몇 초) 앱 프로세스와 그 WebView2 프로세스(브라우저 · 렌더러 · GPU)가 쓴 CPU, 코어 하나 기준 %. CSV `rendererCpuPct` · `gpuCpuPct` · `browserCpuPct` · `appCpuPct` |
| `timer` | 페이지의 20 ms `setInterval` 간격 — 프레임과 따로 JS 메인 스레드가 도는지 |
| `appMain` | 앱 메인 스레드(이벤트 루프)에 20 ms마다 부친 빈 일이 50 ms 넘게 밀린 횟수 · 가장 길게 밀린 시간(`<머리말>-main.json` — 앱이 떠 있는 동안). 감시 스레드는 보통 우선순위라 `+load`에서는 덜 부친다(`posted`) |
| `appMain.listLock` · `postMsg` · `heap` | 감시 스레드 셋이 20 ms마다 **보내기가 지나는 것 하나씩**을 해 보고 걸린 시간의 최대 · 5 ms 넘은 횟수: Tauri의 웹뷰 목록 락(`get_webview_window` — 큰 채널 메시지의 `send`가 `insert_if` 안에서 잡는다), 메인 창에 `PostMessageW`(`WM_NULL` — 모든 `send`의 마지막 걸음이 이 호출이다: `eval` → tao `send_event`), 프로세스 힙(8 KB 잡았다 놓기). 보내기가 서 있을 때 어느 감시가 같이 서 있는지가 "무엇이 막았나"다. 감시는 앱이 떠 있는 내내 잰다(재는 구간 밖도 든다) |
| `appMain.stuck`, `<실행>-stuck-N.dmp` | 보내기(`chunk` · `level`)가 **300 ms**(`--stuck-ms`), 그리고 그 두 배 넘게 돌아오지 않은 것. 그 순간 위의 감시 셋이 기다리던 시간(`listLockWaitUs` · `postMsgWaitUs` · `heapWaitUs`, null = 그쪽은 서 있지 않았다) · 메인 스레드가 마지막으로 돈 뒤 지난 시간(`mainLagUs`) · 맨 앞 창(pid · 창 클래스 · 실행 파일 이름 — 제목은 적지 않는다)과 함께, 프로세스 미니덤프(모든 스레드의 스택, 실행당 4개까지)를 쓴다. 덤프를 쓰는 스레드는 win32k 호출도 메인 스레드에 부치는 일도 하지 않는다(그쪽이 막혀 있으면 같이 선다). 읽기: `node scripts/probe-stall/dump-stacks.mjs <dmp…> --pdb <level_probe_app.pdb가 있는 폴더> --brief`(Windows SDK의 cdb — PDB는 그 덤프를 쓴 바로 그 빌드의 것이어야 한다. `--brief`는 스택을 볼 스레드만 남긴 꼴로, 저장소에는 이 꼴을 싣는다) → 옆에 `<이름>.stacks.md`(스레드마다의 스택, 맨 위에 보내는 스레드 · 메인 스레드가 서 있는 곳). **덤프는 프로세스를 0.1~0.2초 세운다** — 덤프가 쓰인 실행의 소리 값은 쓰지 않는다(소리 값을 보려면 `--stuck-ms 600000`으로 끈다) |
| `timeline`, `displayEvents` | 100 ms 넘게 걸린 보내기(`slowSends`) · 200 ms 넘는 프레임 간격(`frameStalls`) · JS 레벨 간격(`levelGaps`)의 때(벽시계 — 앱이 적는 `epochUnixUs`로 옮긴다)와, 그 실행 동안 시스템 이벤트 로그에 찍힌 **모니터 전원 · 최신 대기 이벤트**(PlatMgr 300 · Kernel-Power 506/507). 긴 것마다 10초 안의 가장 가까운 이벤트(`display: { what, deltaMs }`)를 붙인다. 잠긴 세션의 이 PC에서는 화면이 꺼지는 순서의 한때(로그 줄의 5초 앞)에 보내기가 약 1초 선다 — [display-stall-2027-01-01](overhaul/display-stall-2027-01-01.md) |
| `appMain.watchLate` | 감시 스레드 자신이 50 ms 넘게 늦게 깬 횟수(부하에 굶은 것 — 그동안은 못 본다) |
| `unsubscribe` | `engine_unsubscribe_mix`가 돌아오기까지(ms). 60초 안에 안 돌아오면 `timedOut`, 그 뒤 같은 IPC로 `engine_stats`가 돌아왔는지(`statsAfterMs`, null = 10초 안에 안 옴) — 페이지는 살아 있는데 그 답만 안 온 것인지 가른다 |
| `statsRttMs` | 500 ms마다(제품의 주기) 부른 `engine_stats` 왕복 시간 — IPC 왕복의 크기 참고 |
| `app.*` | 앱 엔진의 소리 값: 은닉 프레임·은닉률(받은 쪽), 버퍼 지연, xrun, 가짜 장치 콜백 늦음(`callbackLateness` — 10절과 같은 정의, 측정 구간만) |
| `peers.fromApp` | 상대 엔진들이 **앱에서 온 소리**를 은닉한 양(앱이 보내는 쪽으로서 밀렸는가). **2027-01-01에 끝내기 순서를 고쳤다**: 그 전의 기록(12-31 arms 묶음부터)은 앱 엔진이 멈춘 뒤 최대 0.1초가 이 값에 들어 링크마다 약 20프레임까지 부풀어 있다 — 앞뒤를 견주지 않는다([app-level-gap-pair-2027-01-01](overhaul/app-level-gap-pair-2027-01-01.md)) |
| `peers.stalls` | 상대 엔진 프로세스의 감시 스레드(보통 우선순위, 타이머 잠)가 100 ms 넘게 멈춘 횟수. **`+load`에서는 부하에 밀린 것과 시스템 전체 멈춤을 가르지 못한다**(감시 스레드가 보통 우선순위라 부하에 굶는다) — 부하 없는 조건에서만 "시스템 멈춤"으로 읽는다 |
| `visibility`, `windowState` | 재기 전·후 `document.visibilityState`, 창이 최소화됐는지·위치 |

실험(`--poke <종류>:<ms>`, 옛 이름 `--freeze`) — 재는 구간 한가운데에서 하나를 한다(실행의 `freeze`에 남는다). 어느 것이 서면 어떤 값이 어떻게 보이는지의 기준표를 만든다:

| 종류 | 하는 일 |
|---|---|
| `browser` · `gpu` · `renderer` | 이 스크립트가 띄운 앱의 WebView2 프로세스 하나를 `NtSuspendProcess`로 그만큼 세웠다 푼다 |
| `main` | 앱 메인 스레드를 재운다(락 없이) |
| `list` · `list-main` | Tauri의 **웹뷰 목록 락을 쥔 채** 잔다(다른 스레드 · 메인 스레드). Tauri 밖에서 그 락을 쥘 길은 `emit_filter`의 필터뿐이라, 기록기가 `level-probe-hold` 이벤트를 대상을 정해 듣는다 |
| `heap` | 프로세스 힙의 락을 쥔 채 잔다(이때 덤프가 쓰이면 앱이 멎는다 — `--stuck-ms`를 크게 준다) |
| `emit` · `emit-main` | 페이지의 리스너가 그만큼 헛도는 이벤트를 emit한다(다른 스레드 · 메인 스레드) |
| `emit-main+browser` | 브라우저 프로세스를 세운 동안 메인 스레드에서 emit한다 |
| `winops` | 앱 창을 그동안 옮기고 크기를 바꾸고 최소화했다 되돌린다 |
| `cdp` | 붙여 둔 원격 디버깅으로 스크린샷 · 창 크기 묻기 · 100 ms 평가를 그동안 되풀이한다(`~nocdp`가 아닌 조건) |
| `display-on` | 꺼져 있는 화면을 깨운다(1픽셀 마우스 움직임). 끝날 때도 화면을 깨워 둔다 |

**화면을 명령으로 끄지 않는다.** `SC_MONITORPOWER`로 끄면 최신 대기(S0) PC는 깊은 대기로 들어가 모든 프로세스가 멎는다(2026-12-31에 13시간). 꺼지는 것은 Windows의 유휴 시한에 맡긴다 — 잠긴 세션은 깨운 뒤 30~46초에 꺼진다. 그 밖의 옵션: `--power-request <system|display>`(도우미 프로세스가 그 전원 요청을 쥔다), `--bg "<셸 명령>"`(끝날 때마다 다시 돌리는 배경 작업 — 예: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/probe-stall/bg-cargo-check.ps1`. 이 예는 추적되는 파일 하나의 고친 시각을 바꾸고(내용은 그대로) `cargo check -j 6`을 되풀이한다 — CLAUDE.md의 "Rust를 빌드하는 작업자는 동시에 3명까지"에 **한 명으로 센다**).

저장소에 싣는 것: 결과 파일의 경로에서 계정 이름은 `<user>`로 바뀌고 덤프는 파일 이름만 적힌다(도구가 그렇게 쓴다). 실행마다 20 ms 넘게 걸린 보내기만 담은 `raw/<실행>-slow-sends.json`이 남는다 — 보낸 기록 전체(`-chunks.json` · `-levels.json`)를 싣지 않아도 `node scripts/probe-stall/send-vs-probe.mjs <묶음 폴더>`(느린 보내기가 어느 감시와 같은 때였나)를 다시 돌릴 수 있다.

결과: [app-level-gap-2026-12-31](overhaul/app-level-gap-2026-12-31.md), 그 1초짜리 막힘의 까닭 [display-stall-2027-01-01](overhaul/display-stall-2027-01-01.md), 최소화된 창의 그리기를 쉬게 해 본 것(싣지 않음) [minimized-draw-2027-01-02](overhaul/minimized-draw-2027-01-02.md)(두 팔을 번갈아 돌리는 셸 스크립트 · 짝 통계 스크립트가 그 자료 폴더에 있다).

한계 — 이 도구가 **재지 않는 것**:
- **관람자까지의 나머지 길**: 틀 만들기 → WebRTC 데이터 채널 → 관람자 브라우저의 늦춰 그리기·500 ms 판정. 기록기의 레벨 콜백은 시각만 적는다(제품의 `levelFrameSender`·`dc.send`는 부르지 않는다). 제품의 믹스 청크 콜백이 하는 AudioWorklet `postMessage`도 없다.
- **실제 장치**(가짜 장치 — 10절의 한계 그대로), 실제 회선, 귀로 듣는 끊김.
- **실제 합주실 화면**: 미리보기는 가짜 상태다(로그인·시그널링·React 쿼리의 실제 일은 없다). 엔진 통계 폴링은 기록기가 제품 주기로 따로 한다.
- 덮는 창이 실제로 다 덮었는지는 기록하지 않는다(창 좌표만 남는다). 모니터가 꺼지고 켜진 때(`displayEvents`)와 맨 앞 창(`appMain.foregroundChanges` — 잠금 화면이면 `LockApp.exe`)은 적는다. 세션이 잠겼는지를 따로 묻지는 않는다(맨 앞 창으로 미루어 본다).
- 이 PC 한 대. 코어가 적은 실제 PC가 아니다. **사람이 없으면 이 PC는 잠겨 있고 화면이 꺼져 있다** — "창 보임" 조건도 화면에 실제로 보이는 것은 아니다. 화면 전원이 실행 중에 바뀌면 그 실행에 약 1초(켜질 때 약 0.5초)의 멈춤이 든다(`displayEvents`로 가른다).
- 기본 조건은 페이지에 원격 디버깅(CDP)이 붙은 채로 잰다(재는 동안은 아무것도 보내지 않는다) — `~nocdp`로 뺀다. 측정용 앱의 CSP는 `connect-src`에 `http://127.0.0.1:*`가 더 있다.
- UDP 포트는 스크립트가 빈 포트를 찾아 닫은 뒤 앱이 다시 연다 — 그 사이 다른 프로그램이 가져가면 그 실행은 실패한다(재지 못한 실행으로 남는다).
- 앱은 뜨면서 평소 하는 요청(업데이트 확인)을 한다. WebView2 프로필은 결과 폴더의 `webview2-profile`에 두었다가 끝나면 지운다.
