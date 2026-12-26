# 엔진 아키텍처 — 목표 구조와 규칙

데스크톱 엔진(`client/src-tauri/` — 앱 `src/`, 엔진 `crates/band-engine/src/`, 결정적 코어 `crates/band-dsp/src/`)을 어떻게 나누고, 누가 누구를 알아도 되고, 스레드끼리 무엇으로 주고받는지 정한다.

- **결정 기준**: [../ARCHITECTURE-DECISIONS.md](../ARCHITECTURE-DECISIONS.md)(ADR, 코디네이터). 이 문서는 그 결정의 상세 설계다. 다르면 ADR이 맞고 이 문서를 고친다. ADR에 없는 세부는 여기서 정한다.
- 이 문서: **구조**(모듈 지도·계층·의존 방향·스레드·공유 상태·공개 표면)의 기준. 파일 목록은 여기 한 곳에만 둔다.
- [native-engine-design.md](native-engine-design.md): **계약**(패킷 포맷, Tauri 커맨드, `EngineStats` JSON, 지터·믹스 동작 규칙). 이 문서는 계약을 바꾸지 않는다.
- [engine-notes.md](engine-notes.md): 구현 메모·측정 기록.
- 변경 규칙: 모듈 경계·의존 방향·스레드·공유 상태를 바꾸는 PR은 이 문서와 `tests/architecture/`(⑩-2부터 `crates/band-engine/tests/architecture/`)를 같은 PR에서 고친다.
- 상태: R-1(엔진 구조 정리)의 설계. 4절 "목표"는 R-1 ①②가 끝났을 때, 9절은 그 뒤 단계다.

## 1. 계층

| # | 계층 | 하는 일 | 스레드(3절) |
|---|---|---|---|
| 6 | **A 어댑터** | Tauri 커맨드 ↔ 제어 평면 호출 변환. 입력 역직렬화·에러 문자열화만 | Tauri async 런타임 |
| 5 | **B 제어 평면** | 엔진 수명(시작·정지·세대), 측정·녹음·메트로놈 지휘, 통계 조립, 진단 | 커맨드, `band-diag`, 측정, `band-audio`(장치 소유) |
| 4 | **C 워커 파이프라인**(준RT 데이터 평면) | 입력 → 리샘플 → 인코드 → 송신, 지터 → 디코드·은닉 → 소스 링 공급, 로컬 모니터, 메트로놈 박 예약, 에코 프로브 | `band-worker` |
| 3 | **D 네트워크** | UDP 소켓, 피어 테이블·홀펀칭, 릴레이, STUN, QoS | `band-net-recv`, `band-net-ctrl`, `band-stun-dns` |
| 2 | **E 장치 I/O·RT** | 장치 열기·스트림 스레드, RT 콜백(입력 → 링, 소스 링 → 믹스 → 출력), 녹음 RT 링, 메트로놈 클릭, 음원 함께 재생(`engine/backing`, P2-38) | RT 콜백, `band-wasapi*`, `band-record`, `band-backing` |
| 1 | 알고리즘·상태 | 스레드·소켓 없는 로직과 자료구조: 코덱, 리샘플러, 지터 버퍼, 믹서 함수, 코덱 전환 정책, 시계 추정, 암호, 통계 카운터, 히스토그램 칸, 가명화 | (부르는 쪽 스레드) |
| 0 | 공용 기초(플랫폼 호출 포함) | 설정·상수(`config`), 패킷 형식(`packet`), 스레드 우선순위 결과 슬롯(`engine::prio_slot`), OS 호출(`sys::{prio, cpu, time}` — MMCSS·타이머 해상도·스레드 시간·벽시계) | — |

계층은 **노드(파일 단위 모듈) 단위**로 매긴다(5.1절 표). 한 파일이 여러 계층 항목을 가지면(아래 "혼합 파일") 가장 위 계층으로 두고, 그 파일 때문에 생기는 어긋남을 예외로 적은 뒤 9절 ⑥에서 쪼갠다.

| 혼합 파일 | 섞인 계층 | 쪼갤 단계 |
|---|---|---|
| ~~`engine/metronome.rs`~~ | (⑥-3에서 해소) `metronome/{click(2) RT 클릭 생성, plan(1) 계획·상태 DTO·검증, sched(2) 커맨드 ↔ 워커 공유(계획 Mutex·상태 칸·워커 쪽 끝 `MetronomeRt`)·박 스케줄러}`, `mod.rs`는 `pub use`만 | ⑥-3 완료 |
| ~~`engine/record.rs`~~ | (⑥에서 해소) `record/{rt_ring(2) 출력 콜백 녹음 링·핸드오프(RT), writer 쓰기 스레드 `band-record`·`Recorder`, sidecar 계약 DTO·세션 폴더, marks 녹음 마커 큐}`, `mod.rs`는 모듈 설명과 `pub use` | ⑥ 완료 |
| ~~`engine/measure.rs`~~ | (⑥-4에서 해소) `measure/{analysis(1) 신호 처리·분석·판정, loopback(4) 루프백 작업, echo(4) 에코 프로브·큐·작업}`, `mod.rs`는 `pub use`만 | ⑥-4 완료 |
| ~~`engine/stats.rs`~~ | (④에서 해소) 원자 카운터 `stats.rs`(1) · RT 타이밍 `rt_timing.rs`(1) · 보고 DTO와 `stats()` 조립 `report.rs`(5) | ④ 완료 |
| ~~`engine/device.rs`~~ | (⑥에서 해소) `device/{backend `AudioBackend` trait, select 드라이버 선택(`SystemBackend`), cpal cpal 백엔드(RT 콜백), fake 가짜 장치, types(1) 장치 값 타입·순수 함수}`, `mod.rs`는 ASIO 싱글톤 우회 설명과 `pub use` | ⑥ 완료 |
| ~~`net/peer.rs`~~ | (⑥-7에서 해소) `net/peer/`: `mod`(3) `Peer`·송신 경로 스냅샷·가드, `conn`(노드 아님 — `net::peer`로 접힘) 홀펀칭·경로 선택·타이밍, `descriptor`(3) 계약 DTO, `ping`(1) Ping 평문·에코 상태. 미디어 상태는 ③-b·③-a3에서 `engine::peer_media`로 갔고 `Peer`는 수신 큐 생산자(`MediaTx`)만 쥔다 | ⑥-7 완료 |

## 2. 데이터 흐름

```text
송신  장치 입력 ─(RT 입력 콜백)→ 입력 SPSC 링 ─(워커)→ 리샘플 48k ─┬→ 프레임 누적 → 인코드(설정 코덱 / 피어별 자동 Opus)
                                                              │      → net::send_audio(피어별 암호화 → UDP)
                                                              └→ 로컬 FIFO → 로컬 소스 링(모니터·믹스 탭)
수신  UDP ─(net 수신)→ 복호·검증 → 피어별 수신 SPSC 큐(헤더·도착 µs·페이로드, 넘치면 버리고 셈)
      ─(워커, 피어마다 service 직전)→ 큐 비우기 → JitterBuffer::insert → pop(디코드·은닉·보정) → 48k → 장치 레이트 → 피어 소스 SPSC 링
출력  (RT 출력 콜백) 소스 링들 → 게인·팬(원자값) → 마스터·soft clip → 장치 ─┬→ 믹스 탭 링(관객 PA 버스) → band-mix-tap → 관람자 브릿지(+ 연주자별 레벨 묶음)
                                                                     ├→ 녹음 링(소스별 + 개인 믹스 버스) → band-record → 파일
                                                                     └→ 메트로놈 클릭(장치 출력에만)
                                                                        음원(P2-38): band-backing(디코드·섞기·리샘플) → 음원 링 → RT 출력(장치 출력에만, 탭·녹음 제외)
```

**버스 셋(관객 PA, P2-30)**: 출력 콜백은 소스마다 게인 세 벌(`SourceShared` `bus`·`mix`·`pa`)로 버스 셋을 만든다 — `bus`(개인 믹서 → 장치 출력, 항상), `pa_bus`(관객 PA 값 × PA 전체 음량 → soft clip → 믹스 탭 링·`paLevel`, 항상), `mix_bus`(개인 믹서 + 내 입력 1 → soft clip → 녹음 믹스 트랙, 믹스 트랙을 녹음하는 동안만). "관객 소리 듣기"(`MixControls.pa_monitor`)가 켜지면 장치 출력이 `bus`+클릭+음원 대신 `pa_bus`가 된다(256프레임 크로스페이드, 상태는 `OutputRt`의 f32 하나). 계약은 [native-engine-design.md](native-engine-design.md) 1.1절 "버스 셋", 배경은 [audience-pa-design.md](audience-pa-design.md) 4절.

```text
제어  커맨드 → manager → Engine → 원자값(게인·뮤트·모니터·루프백 보정) / 메트로놈 계획(Mutex + 세대, 워커는 `try_lock` 복사, ②b-6b) / 에코 프로브 큐(소유 이전, ②b-5) / net API
통계  RT·워커·net 원자값 + 피어별 미디어 통계 스냅샷·메트로놈 상태(seqlock, 워커 발행) → Engine::stats()가 EngineStats로 조립 → 커맨드·band-diag
```

깊이 측정의 시각 기준(`DeviceClock`)과 은닉 마감 규칙은 계약 문서 1.1·1.2절이 기준이다.

## 3. 스레드

| 스레드 | 만드는 곳 | 소유자·수명 | 우선순위 | 정지 |
|---|---|---|---|---|
| RT 입력·출력 콜백 | cpal/ASIO 드라이버 | 스트림 가드(`band-audio`가 소유) | 드라이버(cpal WASAPI는 TIME_CRITICAL) | 스트림 drop |
| `band-wasapi` | `wasapi/stream.rs` | 자체 WASAPI 스트림, 엔진 수명 | MMCSS Pro Audio | stop 원자값 + 이벤트, join |
| `band-wasapi-watch` | `wasapi/stream.rs` | 기본 장치 변경 감시(0.5초) | 기본 | stop 원자값, join |
| `band-wasapi-enum`, `band-wasapi-probe` | `wasapi/{enumerate, probe}.rs` | 장치 열거·프로브(COM 격리), 호출 동안 | 기본 | 끝나면 join |
| `band-audio` | `engine/startup.rs`(`open_audio`) | 장치 열기·스트림 가드 소유(cpal `Stream`이 `!Send`, ASIO/COM), 엔진 수명 | 기본 | `audio_stop` 원자값, join |
| `band-worker` | `engine/startup.rs`(`spawn_worker`) | 엔진 워커, 엔진 수명 | MMCSS Pro Audio(준RT) | `worker_stop` 원자값, join |
| `band-mix-tap` | `engine/mod.rs`(레벨 묶음은 `engine/levels.rs`) | 믹스 탭 구독 동안. 20 ms 믹스 청크를 내고, 레벨 구독이 있으면 청크 5개마다 연주자별 레벨 묶음도 낸다(P2-32) | 기본 | stop 원자값, join(탭 링 소비자를 돌려받음) |
| `band-record` | `engine/record/writer.rs` | 녹음 중 | 기본 | 핸드오프 닫기, join |
| `band-backing` | `engine/backing/feeder.rs` | 음원 디코드 → 섞기 → 리샘플 → 음원 링(P2-38), 엔진 수명(장치 레이트가 44.1~192 kHz일 때). 재생 중 10 ms, 쉬는 동안 200 ms 주기 | 기본 | stop 원자값 + `unpark`, join(`Engine::stop`에서 워커보다 먼저) |
| `band-backing-convert-io` | `engine/backing/convert/job.rs` | 올릴 파일 변환(P2-38 C1b) 작업자 출력 읽기(열기 응답·진행률·결과). 해독·리샘플·인코드는 **자식 프로세스**(앱 실행 파일 + `--band-backing-convert-worker`, `convert/worker.rs` — 해독기 panic이 앱을 끝내지 않게)에서 돈다. 시험·측정은 같은 작업자를 스레드 `band-backing-convert`로(`ConvertWorker::InProcess`). 엔진과 무관(`EngineManager`의 `Backing` 소유) | 보통(읽기만). 자식 프로세스는 `BELOW_NORMAL_PRIORITY_CLASS` + 스레드 `THREAD_PRIORITY_BELOW_NORMAL` | 자식을 끝내면(취소·새 변환·버릴 때·정지 감시 20초 — `kill` 뒤 거둠) 출력이 닫혀 스스로 끝난다(join하지 않음). 자식은 Job Object(`sys::job`, 닫으면 끝남·1 GiB)에 들어 앱보다 오래 남지 않는다 |
| 녹음 마무리 | `engine/record/writer.rs` | 정지 뒤 파일 마무리 | 기본 | 끝나면 join |
| `band-net-recv` | `net/recv_loop.rs`(시작·정지는 `net/mod.rs`) | 수신·복호·지터 삽입, net 수명 | MMCSS Pro Audio(준RT) | stop 원자값 + 자기 주소로 빈 데이터그램, join |
| `band-net-ctrl` | `net/control_loop.rs`(시작·정지는 `net/mod.rs`) | 홀펀칭·Ping·타임아웃·DSCP·송신 지연 창, net 수명 | 기본 | stop 원자값, join |
| `band-stun-dns` | `net/stun.rs` | STUN 서버 이름 해석, 시작 동안 | 기본 | 시간 제한 뒤 버림 |
| `band-diag` | `diag/mod.rs` | 1초 타임라인 기록, 앱 수명 | 기본 | stop 원자값 + Condvar, join |
| `band-fake-in`, `band-fake-out` | `engine/device/fake.rs`(`device::fake`) | 가짜 장치(통합 테스트·측정 도구), 스트림 수명 | 기본 | stop 원자값, join. 릴리스 제품 빌드에는 없음(②a, 7절) |
| 측정 | `manager.rs`(커맨드 스레드에서 블로킹) | 루프백·에코 측정 동안 | 기본 | 취소 원자값 |
| 커맨드 | Tauri | 요청마다(`spawn_blocking`) | 기본 | — |

## 4. 공유 상태와 경계 규칙

### 4.1 공유 상태 표

| 상태 | 쓰는 스레드 | 읽는 스레드 | 수단 | 보유·규칙 |
|---|---|---|---|---|
| 입력 샘플 | RT 입력 | 워커 | SPSC 링(사전할당) | RT는 push만, 넘치면 버리고 원자 카운터 |
| 피어·로컬 PCM | 워커 | RT 출력 | 소스별 SPSC 링(`SourceBank`) | 슬롯 `FREE/ACTIVE/DRAIN`(Release/Acquire)로 소유 이전 |
| 게인·팬·모니터·마스터, 관객 PA 게인(소스별 `pa_l/r`)·PA 전체 음량·"듣는 중" | 워커(소스 슬롯), 커맨드(`MixControls`) | RT 출력 | `AtomicF32`·`AtomicBool` | RT는 읽기만 |
| 레벨·xrun·재생 프레임·콜백 시작/끝·실행시간 | RT | 워커, 통계 | `AudioCounters` 원자값 | 워커는 콜백 시작=끝일 때만 링 점유량과 짝지음 |
| 믹스 탭·녹음 샘플 | RT 출력 | `band-mix-tap`, `band-record` | SPSC 링 | 느리면 RT가 버리고 센다 |
| 소스별 누적 레벨(`SourceShared.level_acc` — 게인 전 제곱합 f64·프레임 수, `band_dsp::stats::LevelAcc`, P2-32) | RT 출력(콜백 끝에 슬롯마다 더함) | `band-mix-tap`(`engine/levels.rs` `LevelTap`, 100 ms마다) | 원자값 둘(`AtomicF64`·`AtomicU64`) | 쓰는 쪽이 하나라 `load` → 더하기 → `store`(CAS 없음). 읽는 쪽은 비우지 않고 직전 값과의 차이로 창 RMS를 낸다. 두 값(과 여러 슬롯)은 콜백이 돌지 않는 틈에 읽는다(`AudioCounters::read_between_callbacks` — 콜백 시작·끝 횟수가 같고 읽는 동안 그대로일 때, 읽는 쪽만의 일). 수가 아닌 제곱합은 더하지 않는다 |
| 음원 블록(머리 `{epoch, start, frames}` + 샘플, `engine/backing/rt.rs`) | `band-backing` | RT 출력(`BackingRt::render`) | SPSC 링 2개(엔진 시작 때 할당·미리 들임) + 원자값(현재 epoch, `live_until`, 언더런·늦음 누적) | 쓰는 쪽은 샘플 먼저·머리 나중. 가득 차면 쓰는 쪽이 기다린다(버리지 않음). 콜백은 옛 epoch 블록을 한 번에 버린다 |
| 음원 귀 시각 사상(`engine/backing/sync.rs` `MapCell`) | 워커(`BackingStage`, 5 ms마다) | `band-backing`, 통계 | `SeqCell`(기준 번호 + `EarMap`) | 읽는 쪽은 자기 계획의 기준 번호와 같은 값만 쓴다 |
| 음원 기준 피어(`engine/backing/sync.rs` `RefPlan`) | 커맨드 스레드 | 워커 | 번호 원자값 + `Mutex`(워커는 번호가 바뀔 때만 `try_lock`) | 락을 못 잡으면 다음 반복에 다시 본다 |
| 음원 계획·트랙 켜기/끄기·음량(`engine/backing/ctl.rs`) | 커맨드 스레드 | `band-backing` | `Mutex<Cmd>`(계획·곡 `Arc`) + 세대 원자값(스레드는 세대가 바뀔 때만 락) + 원자값 배열(켜기/끄기·음량) | RT는 읽지 않는다. 전체 음량·뮤트는 `MixControls` 원자값(RT가 읽음) |
| 피어별 수신 큐(`net::media_link`) | net 수신(`MediaTx::push`, `Peer` 안 무경쟁 `Mutex`) | 워커(`PeerMedia::ingest`) | SPSC 링 128 × 1,192B(사전할당) | 가득 차면 새 패킷을 버리고 `rx_dropped`로 센다(③-a3) |
| 피어별 `JitterBuffer` | 워커만(`PeerMedia` 안, `insert`·`pop`·`end_burst`·`restart`·`set_profile`) | 워커만 | 단독 소유(락 없음) | 생성·해제는 제어 평면(명령·반환 큐). 공급 리샘플러도 같은 `PeerMedia`에 실려 오가며 워커가 슬롯을 준 동안만 `PeerFeed`가 쥔다(⑧ 후속). `tests/architecture/`가 `Mutex<JitterBuffer>`를 막는다(③-a3) |
| 피어 미디어 명령: 추가·제거(`MediaCmd`)와 반환 | 커맨드(`add/remove_peer`) / 워커(반환) | 워커 / 커맨드·통계(`reclaim`) | SPSC 링 용량 16(생산자는 `Mutex<HeapProd>`, 제어 평면끼리만) | 소유 이전(`PeerMedia`). 해제는 제어 평면에서(③-a2) |
| 지터 프로필·재시작 요청 | 커맨드(`MediaSettings.profile`), 에코 측정(`restart_req` +1) | 워커(반복마다 비교) | `AtomicF32` / `AtomicU32` 세대 | 응답 없음(③-a2) |
| 피어 미디어 통계 스냅샷(`MediaStatsCell`)·손실 보고(`LossCell`) | 워커(피어마다 `service` 직후) | 통계(`Engine::stats`·`peer_jitter_stats`), net 제어(Ping 손실 보고), 에코 측정(버퍼 깊이) | seqlock(버전 + 필드별 원자값) / `AtomicU64` 하나 | 쓰는 쪽은 워커 하나, 읽는 쪽은 락 없음(③-a1) |
| `NetShared.peers` | 커맨드(`add/remove_peer`) | 워커(복사본 `PeerTableCopy`로만 — 송신·자동 코덱 ③c, 메트로놈 기준 피어 ②b-6b), net 수신·제어, 통계 | `RwLock<Vec<Arc<Peer>>>` + 세대 | 쓰기는 피어 변경 때만. 워커는 세대가 바뀐 반복에 `try_read`만(기다리지 않는다) |
| `Peer.conn`·`echo`·`clock`·`remote_loss` | net 수신·제어 | 워커(자동 코덱: `sends_audio_via_relay`·`remote_loss`, 메트로놈: `clock_estimate`·`clock_unsupported`), 통계(`net_stats` — `clock`은 보지 않는다) | 피어별 Mutex 4개 | ③-0부터 필드 private, 밖에서는 값 반환 메서드로만(가드 반환 접근자는 net 안). `clock`을 잡는 것은 워커와 `band-net-recv`뿐이다(둘 다 MMCSS) |
| `PeerMediaShared.mix`(`PeerMixCtl`) | 커맨드(개인 게인·팬과 관객 PA 게인·팬·음소거, 엔진 등록부 경유) | 워커(→ 소스 슬롯), 통계 | 원자값 | 교체 때 엔진이 옛 값을 복사(③-b, PA 값 포함) |
| `MediaSettings`(지터 최소·최대·프로필) | 커맨드 | 커맨드(새 피어 생성) | 프로필 `AtomicF32` | 엔진 소유(③-b). net은 미디어 설정을 갖지 않는다 |
| `relay` | 커맨드 | net(릴레이 송신) | Mutex | |
| 메트로놈 계획 | 커맨드(`MetronomeCtl::set_plan`) | 워커(`MetronomeRt::refresh_plan`), 통계(`ref_peer_id`만) | `Mutex<(세대, 계획)>` + `plan_gen: AtomicU64` | 워커는 세대가 같으면 원자 읽기 하나, 바뀐 반복에만 `try_lock`으로 복사(바쁘면 옛 계획으로 돌고 다음 반복에 다시). 락은 제어 평면끼리만 기다린다(②b-6b, [engine-stage2b-design.md](engine-stage2b-design.md) 4절) |
| 메트로놈 루프백 보정 | 커맨드 | 워커(반복마다) | `AtomicU64`(`f64` 비트, 없음 = `u64::MAX`) | ②b-6b |
| 메트로놈 상태 보고(`MetroReport`) | 워커(0.1초마다·계획이 바뀐 반복, `MetronomeRt::publish`) | 통계(`MetronomeCtl::stats`) | seqlock 칸 `SeqCell<10>` | 작성자는 워커 하나(`MetronomeRt`는 `Clone`이 아니고 `pair`가 하나만 만든다). `refPeerId`만 제어 쪽 계획에서 읽는다(②b-6b) |
| 에코 프로브 | 측정(`EchoPort`: 만들기·설치·회수·해제) | 워커(`EchoRt`: 반복마다 `poll`) | 명령·반환 SPSC 링 용량 2(`Box<EchoProbe>` 소유 이전) + 측정 번호에 묶인 원자값(`EchoCtl`: 클릭 시작·탭 끝·반환) | 워커는 락·할당 없음. `EchoPort`의 `Mutex` 둘은 측정 스레드만 잡는다(②b-5, [engine-stage2b-design.md](engine-stage2b-design.md) 3절) |
| 녹음 마커 | 워커 | `band-record` | `MarkSink`(Mutex 큐) | 녹음 중에만 |
| 워커 통계 | 워커 | 통계 | 원자값(`WorkerStats`) | |
| 정지 신호 | 제어 | 각 스레드 | `AtomicBool` + join | 수신은 빈 데이터그램으로 깨움 |

**③c 뒤 워커의 송신 경로**(ADR D1·D2 ③c, [engine-stage3-design.md](engine-stage3-design.md) 10·11절): 피어 표는 워커 복사본(`PeerTableCopy`, 세대가 바뀐 반복에만 `try_read` — 바쁘면 옛 복사본), 경로·반사 여부는 `Peer` 스냅샷(`route_snap`·`echo_snap`, `conn()`·`echo()` 가드가 놓을 때 발행), 원격 손실 보고는 seqlock 셀, 릴레이 상한 초과는 `band-net-ctrl`이 발행하는 원자값. **송신·자동 코덱 경로는 어떤 락도 기다리지 않는다.**

| 송신 경로가 보던 것 | ③c 뒤 | 쓰는 쪽 |
|---|---|---|
| `NetShared.peers`(RwLock) | 복사본 + 세대(`peers_gen`), 빠진 항목은 `retired_peers`가 쥐고 제어 스레드가 놓음 | 커맨드 `add_peer`·`remove_peer`(쓰기 락 안에서 세대 +1) |
| `Peer.conn`(경로·송신 가능) | `route_snap: AtomicU64`(IPv4 32 + 포트 16 + 종류 2 + 송신 가능 + 유효). IPv6이면 무효 → `try_lock`, 바쁘면 그 프레임 건너뜀(센다) | `band-net-recv`·`band-net-ctrl`·커맨드 — `ConnGuard` |
| `Peer.echo`(반사 중) | `echo_snap: AtomicU64` = 반사 마감 ns(`enabled`면 `요청 시각 + ECHO_LAPSE`) | 같은 — `EchoGuard` |
| `Peer.remote_loss` | seqlock 셀(단일 작성자 `band-net-recv`) | `band-net-recv` |
| `relay`(상한 초과) | `relay_over_budget: AtomicBool` | `band-net-ctrl` 틱 |

**②b 뒤 워커가 잡는 락**(ADR D1·D2 ②b). 워커가 **기본 우선순위 스레드와 나누며 기다리는 락은 없다** — 에코 프로브는 ②b-5(소유 이전), 메트로놈 계획·루프백 보정·상태 보고와 기준 피어 시계 조회의 피어 표 읽기 락은 ②b-6b에서 없앴다. 남은 것:

| 락 | 워커가 잡는 곳·빈도 | 기다리는가 | 같은 락을 잡는 스레드 |
|---|---|---|---|
| `Peer.clock`(기준 피어 하나) | `MetronomeStage` → `Peer::clock_estimate`·`clock_unsupported`: 메트로놈이 기준 피어를 따르는 동안 반복마다 | 기다린다 | `band-net-recv`(Pong 표본)뿐 — **둘 다 MMCSS**. 기본 우선순위 스레드(통계 등)가 `clock`을 잡게 되는 변경은 이 규칙을 다시 열어야 한다 |
| 메트로놈 계획 `MetronomeCtl.plan` | 계획 세대가 바뀐 반복에만 | `try_lock` — 못 잡으면 옛 계획으로 돈다 | 커맨드(`set_metronome`), 통계(`ref_peer_id` 참조 복제 — `Arc<str>`라 락 안 할당 없음, #143 L-4) |
| `NetShared.peers` | 피어 표 세대가 바뀐 반복에만(`refresh_copy`) | `try_read` — 못 잡으면 옛 복사본 | 커맨드 `add_peer`·`remove_peer`, net 수신·제어, 통계 |
| `Peer.conn` | IPv6 경로(스냅샷에 못 담는다)일 때 프레임마다 | `try_lock` — 못 잡으면 그 프레임 건너뜀(센다) | net 수신·제어, 커맨드, 통계 |
| 녹음 마커 `MarkSink` | 녹음 중 은닉·버림이 있을 때 | `try_lock` | `band-record` |
| 로그 싱크(`log::`) | 상태가 바뀔 때만: 장치 멈춤·복귀, 스트림 에러, 슬롯 부족, 인코드 실패(레이트 제한) | 기다린다 | 로그를 쓰는 모든 스레드(기본 우선순위 포함) — 드물지만 남아 있다. 없애는 것은 ②b 범위가 아니다 |

지키는 방법 셋([engine-stage2b-design.md](engine-stage2b-design.md) 7.1절): ① `tests/architecture/`의 `worker_dir_waits_for_no_lock` — `src/engine/worker/`(tests.rs 제외)에 `.lock(`·`.read(`·`.write(` 호출이 없다(예외 0. 워커 파일이 **직접** 쓰는 락만 본다 — 재발 방지용. 워커 디렉터리 밖에서 워커·RT 스레드가 도는 `metronome/click.rs`, `metronome/sched.rs`의 `impl MetronomeRt`, `jitter/`는 `worker_thread_code_outside_worker_dir_waits_for_no_lock`이 같은 방식으로 본다), ② 폭주 시험 `send_path_storm_measure`의 락 대기 계측(워커가 부르는 메서드 안의 락까지 잰다 — 주 증거), ③ 이 표. `Peer.clock` 대기는 측정 빌드(`test-support`)에서 반복마다 `WorkerStats.iter_lock_wait`와 자리별 기록(`lock_sites.peer_clock`)으로, 계획 `try_lock` 실패는 `WorkerTiming.sites.plan_retries`로 잰다.

### 4.2 RT 경로 불변 조건

RT 경로 = `engine/rt.rs`의 `process` 함수들, 그것을 부르는 cpal·ASIO 콜백과 `band-wasapi`의 `GetBuffer`~`ReleaseBuffer` 구간(`wasapi::stream`의 이벤트 루프와 `wasapi::format`의 24비트 변환), 그 안에서 부르는 `mixer`·`metronome::click::ClickRt`·`record`의 RT 함수.

1. 힙 할당, 락(Mutex·RwLock·채널), 시스템콜·로그, panic 가능 코드 금지. 인덱스는 사전 검증 또는 `get`.
   예외: `Instant::now`(QPC), `band-wasapi`의 WASAPI 호출·이벤트 대기(계약 문서 1.1절과 같음).
2. 다른 스레드와는 사전할당 SPSC 링과 원자값으로만 주고받는다.
3. 간접 호출(동적 디스패치)·제네릭 계층을 RT 경로에 새로 넣지 않는다. 구조 정리에서 RT 코드는 **이동만** 한다.
4. 회귀 방지: `tests/rt_alloc.rs`(할당 감지 할당자), `tests/cpu_profile.rs`(콜백 사용률·p99).

### 4.3 준RT 경로 규칙(워커, net 수신)

워커는 은닉 마감(다음 출력 콜백 − 1.5ms)을, net 수신은 패킷 도착 시각 기록을 지켜야 한다. RT만큼 엄격하지 않지만 다음을 지킨다.

1. **할당은 시작·재구성 때만**(버퍼는 `Worker::new`에서 사전할당). 반복 중 할당은 이벤트 드문 경로만 허용하고 목록으로 관리한다 — 현재: 메트로놈 계획 적용은 할당·해제 0이다(#143 L-4·#168 M-1: `ref_peer_id`는 `Arc<str>`라 복사는 참조 수 증가. 같은 문자열 재전송은 `set_plan`이 지금의 `Arc`를 재사용하고, 바뀐 문자열의 옛 `Arc`는 `MetronomeCtl::retired`에 두었다가 워커가 그 세대 이상을 적용했다고 보고한 뒤 제어 평면이 놓는다 — 예외: 워커가 16번 넘는 변경을 적용하지 못한 채 쌓이면 가장 옛 것부터 놓아 워커가 마지막 참조일 수 있다. 증거: `tests/rt_alloc.rs`의 `metronome_plan_refresh_does_not_allocate_or_free`). `Net::peers()`의 `Vec` 복제는 측정·통계 경로(제어 평면)다. 에코 측정 시작·끝의 지터 재시작(`JitterBuffer::restart` — ③-a2부터 워커에서 적용, 측정당 2회)은 제자리 초기화라 할당 0이고, 에코 프로브 관련 할당도 0이다(②b-5: 인코더·버퍼는 측정 스레드가 미리 만든다). 자동 코덱(PCM16 설정)의 새 피어 `AutoTx`도 할당 0이다(⑧ 후속 2: 전에는 id `String` 복제 + 페이로드 `Vec`을 워커가 할당하고 제거 때 해제했다 — 이제 에코 대상은 `PeerKey`로 가리고, 페이로드 버퍼는 인코더와 짝으로 시작 때 만든 풀에서 꺼내고 돌려준다. 남은 예외: 피어 `MAX_PEERS`명이 다 있는데 같은 peerId 교체가 겹쳐 풀이 빈 때만 워커가 인코더·버퍼를 새로 만든다). **피어 소스 단계(`PeerSources`)의 피어 추가·제거·정지도 할당·해제 0이다(⑧ 후속)**: 공급 리샘플러(48k → 장치 레이트)는 제어 평면(`PeerMedia::new`, `add_peer`의 커맨드 스레드)이 `StreamInfo.out_rate`로 만들어 `PeerMedia`에 실어 보내고, 워커는 슬롯을 배정할 때 그것을 `PeerFeed`로 옮기기만 한다. 제거 때는 리샘플러를 `PeerMedia`에 되실어 반환 큐로 보내고, 정지 때(`PeerSources::close`)는 표에 남은 피어를 모두 같은 방식으로 반환 큐에 넣는다 — 해제는 제어 평면의 `MediaPort::reclaim`(`add_peer`·`remove_peer`·`stats`·`stop` — `stats`는 프론트가 주기적으로 부르므로 추가·제거가 한동안 없어도 반환 큐가 비워진다)이 한다. 장치 출력 레이트는 엔진 수명 동안 고정이므로(바꾸면 엔진을 다시 시작하고 피어도 다시 추가된다) 실린 리샘플러의 레이트는 워커의 레이트와 같다. 다르면(방어) 워커는 새로 만들지 않고 그 피어에 슬롯을 주지 않는다(수신·통계는 계속, 소리 없음, 에러 로그 한 번). 반환 큐 용량은 32(`MEDIA_RET_CAPACITY` = 명령 큐 16의 2배)다: 제어 호출은 직렬이고 `add_peer`·`remove_peer`는 `reclaim` 뒤에 `Remove`를 많아야 하나 넣으므로(`stats`의 `reclaim`은 점유를 더 줄일 뿐이다) 마지막 `reclaim` 뒤 돌아올 수 있는 것은 17개, 정지 때 표에 남은 것(≤ `MAX_PEERS` + 1)을 더해도 차지 않는다. 그래도 차 있으면 워커에서 해제하고 경고를 남긴다(누수는 없다). 증거: `sim::tune::run_multi`가 `PeerSources::service`·`close` 호출을 계수 할당자(`sys::alloc`)로 감싸 할당·재할당·해제 0을 단언한다 — 5분·60분 하네스와 churn 시험(실행 중 추가 3·제거 4)이 모두 이 단언 아래에서 돈다. **워커 반복 전체도 할당·재할당·해제 0이다(⑧ 후속 2)**: 시험 구성에서 `Worker::run`이 반복 하나 전체(수면 제외: 에코 프로브 → 피어 표 → 캡처·로컬 → 인코드·송신·자동 코덱 → 시각 → 메트로놈 → 피어 공급·녹음 마커·통계 발행 → 로컬 공급 → 장치 감시 → 반복 시간 기록)를 스레드별 계수 구간으로 감싸 `WorkerStats::iter_allocs`에 더하고, `engine/tests.rs`(`worker_iteration_allocates_nothing_{opus,pcm16_with_codec_switch}`)가 가짜 장치 + 실제 net(127.0.0.1)의 엔진으로 시작·워밍업 뒤 정상 구간과 사건(게인·지터 프로필, 메트로놈 시작·기준 피어·변경·정지, 녹음 시작·정지, 에코 측정, 자동 코덱 전환 PCM16 ↔ Opus와 그 중 에코 측정, 피어 추가·교체·제거)마다 0을 단언한다. 로그 줄의 인자(`to_string`·`format!`)도 평가되게 시험 로거를 건다 — 실제 앱 로거 자신의 할당은 범위 밖이다(로그는 사건·레이트 제한 경로뿐, 이 절 4). libopus의 C `malloc`은 Rust 할당자 계수에 안 잡힌다(인코더·디코더는 제어 평면·시작 때 만든다). 계수 할당자는 계층 0(`sys::alloc`, `testing::alloc`으로 다시 내보냄)이다. 이 성질을 유지한다.
2. **락은 짧게**: 잡은 채 블로킹 I/O·로그·할당을 하지 않는다. 예외: 워커의 `send_to`(UDP, 논블로킹에 가까움, 송신 큐 지연으로 잰다).
3. **우선순위 역전**: 워커·net 수신은 MMCSS로 올라가 있고 커맨드·`band-diag`는 기본 우선순위다. `parking_lot`은 우선순위 상속이 없으므로 기본 우선순위 스레드가 준RT와 같은 락을 잡을 때 그 안에서는 복사만 한다(`stats()` 스냅샷). **워커는 기본 우선순위 스레드와 락을 나누며 기다리지 않는다**(ADR D1): 지터 락은 ③(통계 = seqlock 스냅샷, 프로필·재시작 = 원자값, 추가·제거 = 명령 큐, 삽입 = 수신 큐), 송신 경로는 ③c(복사본·스냅샷), 에코 프로브와 메트로놈은 ②b(소유 이전 큐 / 세대 + `try_lock`·원자값·seqlock 칸)에서 없앴다. 새 공유 상태도 같은 기준으로 고른다: 값만 바뀌면 원자값, 한 벌이어야 하면 seqlock 칸(`SeqCell`), 소유권이 넘어가면 큐, 드물게 바뀌는 큰 값이면 세대 + `try_lock` 복사. 남은 것(`Peer.clock` — MMCSS끼리, 로그)은 4.1절 끝 표.
4. 로그는 레이트 제한(1000회에 1번 등).

### 4.4 설정 전파

| 설정 | 소유자 | 전파 수단 | 반영 |
|---|---|---|---|
| 피어 게인·팬·뮤트 | `PeerMediaShared.mix`(`PeerMixCtl`, 엔진 등록부) | 원자값 → 워커가 소스 슬롯 원자값에 복사 | 즉시 |
| 모니터·마스터·입력 뮤트 | `MixControls` | 원자값 | 즉시 |
| 관객 PA(P2-30): 피어별 음량·좌우·음소거 | `PeerMediaShared.mix`(`PeerMixCtl` `pa_*`, 엔진 등록부) | 원자값 → 워커가 소스 슬롯 `pa_l/r`에 복사 | 즉시(다음 워커 반복) |
| 관객 PA: 내 입력 값·전체 음량·"관객 소리 듣기" | `MixControls`(`pa_local_*`·`pa_master`·`pa_monitor`, 엔진 재시작 간 유지) | 원자값(내 입력 값은 워커가 로컬 슬롯에 복사, 나머지는 RT가 읽음) | 즉시 |
| 지터 프로필(0..1) | 엔진 `MediaSettings.profile`(원자값) | 워커가 반복마다 피어별 마지막 적용값과 비교해 `set_profile`(③-a2) | 다음 워커 반복. 추가와 겹쳐도 맞춰진다 |
| 메트로놈 계획 | `MetronomeCtl.plan` | Mutex + 세대 원자값(`plan_gen`). 워커는 세대가 바뀐 반복에 `try_lock`으로 복사 | 다음 워커 반복(제어 스레드가 락을 쥔 채 선점돼 있으면 그만큼 늦게 — 새 계획의 박 0은 지금 + 300ms 뒤라 첫 박을 놓치지 않는다) |
| 메트로놈 볼륨 | `ClickShared` | 원자값 | 즉시 |
| 루프백 보정(숨은 출력 지연) | `manager.loopback_cal` → `MetronomeCtl`(`set_loopback_offset`) | 원자값(`f64` 비트) | 다음 워커 반복(같은 장치 구성일 때만) |
| 릴레이 | net `relay` Mutex | `Engine::set_relay` → net | 즉시 |
| 강제 자동 Opus(측정 도구) | `NetShared.force_auto_opus` | 원자값 | 다음 점검(200ms) |
| 코덱·프레임·채널·장치·버퍼 | `EngineConfig` | 엔진 재시작 | 재시작 |

## 5. 의존 방향

### 5.1 규칙(검사: `tests/architecture/`)

1. 노드는 **자기 계층 이하**만 쓴다(같은 계층 허용). 같은 계층의 순환은 길이와 무관하게 금지(강한 연결 요소로 검사, ADR D2의 "2-순환 금지"보다 강하다). 예외 간선은 "그 단계에서 끊을 간선"으로 보고 빼고 검사한다.
   부모 모듈이 자식을 상대 경로(`use peer::…`)로 쓰는 간선도 센다 — 부모↔자식 순환(③ `Peer` 분해에서 생기기 쉬움)을 잡는다.
2. 어댑터(6)는 제어 평면과 계약 DTO를 가진 노드만 쓴다(`ADAPTER_MAY_USE`). 로직은 제어 평면에서 부른다.
3. **예외 래칫**: 지금 어긋난 간선은 `EXCEPTIONS`에 풀 단계와 함께 고정돼 있다. 목록 밖 위반은 0, 목록 안 항목이 해소되면 실패(지우고 `MAX_EXCEPTIONS`를 내린다), 풀 단계는 열린 단계(`OPEN_STAGES`)만.
   **새 예외 추가는 금지**: 새 어긋남은 고친다. 꼭 필요하면 PR 본문에 사유를 적고 리뷰에서 High로 다룬다(`MAX_EXCEPTIONS`를 올려야 하므로 diff에 드러난다).
4. 단위 테스트 모듈(`#[cfg(test)] mod tests`)은 보지 않는다. 검사기 전제(테스트 모듈은 파일 끝, 원시 문자열 처리)는 `parser_assumptions_hold`가 확인한다.
5. 하위 모듈 사이: 형제 모듈은 서로의 `pub(super)` 항목만 쓴다. 구현이 하나뿐인 trait·제네릭은 만들지 않는다(`AudioBackend`처럼 구현이 둘 이상인 경우만).

노드와 계층(허용 간선 행렬 = 행의 계층 이하 열 전부):

| 계층 | 노드 |
|---|---|
| 0 | `engine::config`, `net::packet`, `engine::prio_slot`(⑩-0), `sys`, `sys::{prio, cpu, time}`(④), `error`(오류 코드 `Code`·`EngineError` — 커맨드 오류의 `"코드: 설명"` 꼴, #309 H1) |
| 1 | `engine::{codec, resample, jitter, relay_codec, mixer, stats, rt_timing, peer_media}`(③), `engine::histo`(⑩-0), `net::{clock, crypto, types, media_link}`(③), `net::connlog`(P1-18), `diag::mask`, `engine::measure::analysis`(⑥-4), `engine::metronome::plan`(⑥-3), `engine::wasapi::format`(⑥-5), `net::peer::ping`(⑥-7) |
| 2 | `engine::{rt, device, wasapi, record, metronome}`, `engine::levels`(P2-32: 연주자별 레벨 묶음 + 계약 DTO `MixLevels`), `engine::{wav, flac}`(⑩-0에서 1 → 2: 파일 I/O), `engine::record::{rt_ring, marks, sidecar, writer}`(⑥-1), `engine::metronome::{click, sched}`(⑥-3), `engine::wasapi::{enumerate, stream, probe}`(⑥-5) |
| 3 | `net`, `net::{peer, relay, stun, qos}`, `net::peer::descriptor`(⑥-7), `net::txlat`(⑩-0에서 1 → 3: `Mutex`·`Instant::now`) |
| 4 | `engine::{worker, measure}`, `engine::measure::{loopback, echo}`(⑥-4) |
| 5 | `engine`(`Engine`), `engine::{cpuprof, report}`, `engine::media_port`(⑩-0, 미디어 명령 큐의 제어 평면 쪽 끝 — ⑩-0~⑩-3에는 하네스가 써서 4, 하네스가 `tests/sim`으로 나간 뒤 ⑨b-2에서 5), `manager`, `settings`, `diag`, `diag::{timeline, export}`, `band-engine` 뿌리 `lib.rs`(모듈 선언뿐, ⑩-2) |
| 6 | 앱 크레이트 `band`(⑩-2, 노드 표 `APP_NODES`): `band_lib::commands`, `band_lib::theme`(창 바탕색, P2-42 ⑥), `band_lib`(`lib.rs`), `band_lib::main`(`main.rs`) — 엔진·dsp 크레이트에는 계층 6이 없다 |
| 7 | 테스트 표면 `testing`(`cfg(any(test, feature = "test-support"))`, ⑨a-1) — 모든 계층의 항목을 **항목 단위로**(⑨b-2) 다시 내보낸다. 맨 위라 제품 노드는 쓸 수 없다(7절) |

`net::peer → engine::jitter`(3 → 1)처럼 **아래로 가는 간선은 의존 규칙상 허용**이다. 그 간선의 문제는 의존이 아니라 공유 상태(4.1절: 여러 계층이 `Peer`의 락을 직접 잡음)이고, ③이 그것을 다룬다.

### 5.2 크레이트 분리

컴파일러가 순환을 막는 유일한 방법은 크레이트 분리다. 마지막 단계 ⑩으로 한다(9절: `band-dsp` · `band-engine` · 앱 3개). 그 전까지는 이 테스트가 막는다.

**`band-dsp`(⑩-1)**: `client/src-tauri/Cargo.toml`이 워크스페이스 루트이자 앱 패키지이고, 멤버 `crates/band-dsp`가 결정적 코어다 — `config`, `prio_slot`, `codec`, `resample`, `jitter`, `relay_codec`, `mixer`, `peer_media`, `stats`, `rt_timing`, `histo`, `packet`, `clock`, `media_link`, `types`(⑩-0의 dsp 예정 노드 15개). P2-38 E1a에서 `backing`(합주실 음원: Ogg·색인·디코더·인코더)이 더해졌고 E2a에서 공개됐다(`pub mod backing` — 엔진이 쓰는 `index`·`decoder`·`encoder`·`varispeed` 항목만 `pub`, `ogg`·`plan`·`timeline`은 `pub(crate)`). 경로는 평평하다(`band_dsp::jitter`, `band_dsp::packet`) — `engine`·`net`이 옛 경로로 다시 내보내지 않는다. 기준은 계층 번호가 아니라 성질이다(스레드를 만들지 않고, 소켓·파일·장치·OS API를 부르지 않고, 벽시계를 읽지 않는다 — `engine-stage5-10-scope.md` 제안 3). 의존은 `opus`·`rubato`·`ringbuf`·`serde`·`log`뿐이다.

`tests/architecture/`는 파서 하나로 두 소스(`src`, `crates/band-dsp/src`)를 각자의 노드 표(`NODES`, `DSP_NODES` — 이름이 `band_dsp::`로 시작)로 본다. 앱 쪽의 `band_dsp::…` 경로는 그 노드로 가는 간선이라 계층과 `FORBIDDEN`("net은 `band_dsp::{jitter, mixer, peer_media}`를 쓰지 않는다")이 크레이트 경계를 넘어서도 선다. 반대 방향(`band-dsp` → 앱)과 `band-dsp`가 쓸 수 있는 외부 크레이트는 **컴파일러가 막는다** — 그래서 ⑩-0의 닫힘 검사(`dsp_planned_nodes_are_closed`)와 소스의 외부 크레이트 검사(`dsp_planned_nodes_use_only_dsp_crates`)는 없애고, `band-dsp/Cargo.toml`의 의존 목록을 고정하는 검사(`dsp_crate_uses_only_dsp_deps`)로 바꿨다. 시험 전용 표면은 `band-dsp`의 `test-support` 피처(`band-engine`의 `test-support`가 켠다 — ⑩-1에서는 앱) 뒤에 있고 `DSP_TEST_SUPPORT`로 고정한다(`dsp_test_support_items_are_listed` — 하위 파일의 `impl` 블록 안까지). 컴파일러가 막지 않는 std(스레드 생성·파일·소켓·`Instant::now`·`SystemTime`)는 `dsp_crate_has_no_thread_io_or_clock`이 막는다(예외: `SeqCell::read`의 `yield_now`). `sys::*`·`net::crypto`·`diag::mask`·`wav`·`flac`·`engine::media_port`·`net::txlat`은 `DSP_EXCLUDED`라 `band-dsp`에 같은 이름의 노드가 생기면 실패한다. 워커는 `engine::media_port`(제어 쪽 끝)를 쓰지 않는다(⑨b-2부터 계층 5라 계층 규칙이 막는다 — 전에는 `FORBIDDEN`). 두 크레이트의 공개 표면은 항목 단위 목록(`tests/surface/*.txt`)으로 고정한다(`public_surface_is_fixed_and_used_outside`, ⑨b-2 — `engine-stage5-10-scope.md` 6.3절). 하네스 분리는 ⑩-3이다.

**`band-engine`(⑩-2)**: 멤버 `crates/band-engine`이 엔진이다 — `engine`·`net`·`sys`·`diag`·`manager`·`settings`·`error`·`testing`(계층 0~5와 7). 앱(`band`, 워크스페이스 루트)에는 `lib.rs`(Tauri 빌더)·`main.rs`·`commands.rs`·`build.rs`·`tauri.conf.json`만 남는다. 경로는 크레이트 이름만 바뀐다(`crate::engine::…` → 앱에서 `band_engine::engine::…`, 옛 경로 재내보내기 없음). 통합 테스트 16개(`architecture.rs` 포함 — 뒤에 #309 L7에서 `tests/architecture/`로 나눔)·예제 2개·fixture는 `crates/band-engine/{tests, examples}`로 옮겼다 — 앱 크레이트에는 앱만 보는 시험만 남는다(프론트 계약 대조 `src/contract_tests.rs`, 앱 실행 파일을 변환 작업자로 띄우는 `tests/convert_worker.rs`). tauri·플러그인은 앱만, `cpal`·`windows`는 `band-engine`의 **백엔드 피처** 뒤다: `backend-cpal`(= `dep:cpal`; `engine::device::{cpal, select}` — `SystemBackend`는 cpal이 폴백이라 이 피처 뒤), `backend-wasapi`(= `dep:windows`; Windows에서 `engine::wasapi`), 기본 피처가 둘 다 켜고 앱은 기본으로 쓴다. `asio`는 앱 → `band-engine/asio` → `cpal/asio`·`band-dsp/asio`로 전달된다. 하네스·시험은 `default-features = false`로 백엔드 없이 빌드된다(가짜 장치 — CI `Clippy (band-engine, 백엔드 없음)`). 자기 자신 개발 의존(⑨a)은 `band-engine`으로 옮겼다(`default-features = false` — 백엔드 피처를 더하지 않는다).

`tests/architecture/`(⑩-2부터 `crates/band-engine/tests/`)는 파서 하나로 세 소스를 본다: `crates/band-engine/src`(`NODES`, 접두 없음, 뿌리 `band_engine`), `crates/band-dsp/src`(`DSP_NODES`), 앱 `src`(`APP_NODES` — `band_lib::commands` 등 계층 6). 앱의 `band_engine::…`·`band_dsp::…` 경로는 그 노드로 가는 간선이라 `ADAPTER_MAY_USE`("어댑터는 제어 평면·계약 DTO만")가 크레이트 경계를 넘어서도 선다. 외부 의존 배치는 `engine_crate_deps_follow_graph`가 고정한다: 앱 `[dependencies]` = `APP_EXTERN_ALLOWED`(tauri·플러그인·serde·log·두 크레이트), `band-engine`에 tauri·빌드 스크립트 없음, `cpal`·`windows`는 선택 의존이고 각 백엔드 피처가 켜며 그 크레이트 경로는 백엔드 파일(`engine/device/cpal.rs`, `engine/wasapi/`)에서만 쓰고 모듈 선언이 피처 게이트 뒤에 있다.

### 5.3 현재 어긋남

`tests/architecture/`가 `use`·`crate::`·`super::`(인라인 모듈 포함) 경로로 만든 간선에서 나온 목록이다(테스트의 `EXCEPTIONS`와 같다).

| 간선 | 원인 | 풀 단계 |
|---|---|---|
| (없음) | ⑥-3에서 마지막 예외(`engine::mixer` → `engine::metronome`, 기본 클릭 게인 상수)를 상수를 `mixer`로 옮겨 해소. `EXCEPTIONS` 0 | — |

간선 그래프에 안 보이는 어긋남:

| 어긋남 | 위치 | 단계 |
|---|---|---|
| `Peer`가 net 상태와 미디어 상태를 함께 가진 공용 구조체(필드 전부 `pub`, Mutex 5개 + 원자값). net·워커·통계·커맨드가 직접 잠근다. single writer가 아니다 | `net/peer/mod.rs` | ③ |
| ~~지터 락 접근자 7곳, 기본 우선순위 스레드가 준RT 락을 잡음~~ | (③-a3에서 해소: 지터 버퍼는 워커 단독 소유) | ③ 완료 |
| 큰 파일: ~~`wasapi.rs` 1.9k~~(⑥-5에서 `wasapi/{format, enumerate, stream, probe}`로 해소), ~~`net/mod.rs` 1.3k(송신 + 수신 루프 + 제어 루프)~~(⑥-6에서 `net/{mod, send, recv_loop, control_loop}`로 나눔), ~~`net/peer.rs` 1.8k~~(⑥-7에서 `net/peer/{mod, descriptor, conn, ping}`으로 나눔) | | ⑥ |

## 6. 모듈 지도 — 현재 → 목표(R-1)

한 파일은 한 가지 이유로 바뀐다. 줄 수가 아니라 **바뀌는 이유**로 나눈다. 경로 기준(⑩-2): `lib.rs`·`commands.rs`는 앱(`client/src-tauri/src`), `crates/band-dsp/…`는 그대로, 나머지 접두 없는 경로는 `crates/band-engine/src` 기준이다.

| 파일(목표) | 책임(한 줄) | 바뀌는 이유 |
|---|---|---|
| `lib.rs` | Tauri 빌더, 커맨드 등록 | 커맨드 추가 |
| `commands.rs` | Tauri 커맨드(얇은 어댑터) | 커맨드 계약 |
| `manager.rs` | 엔진 수명(시작·정지 락 밖, 세대 번호), 측정·녹음 지휘 | 수명 규칙 |
| `engine/mod.rs` | `Engine` 파사드: 스레드 소유, 공개 API, 시작·정지 순서(`start_cancellable`·`stop`) | 엔진 API, 시작·정지 순서 |
| `engine/startup.rs` | 엔진 시작 단계(#309 H2): 링·큐 할당과 끝 나누기(`RtPorts::build` → 콜백·워커·`band-backing`·제어 쪽 묶음), 장치 열기 + 레이트 검사(`open_audio`), 네트워크(`start_network`), 워커(`spawn_worker`) | 링·큐로 이어지는 기능 추가(11절 "시작 순서") |
| `crates/band-dsp/src/config.rs` | `EngineConfig`, 검증, 상수 | 설정 계약 |
| `engine/device/{mod, backend, select, cpal, fake, types}.rs` | `AudioBackend`(`backend`), 드라이버 선택(`select`), cpal 백엔드(ASIO 우회 — `mod.rs` 머리말, `cpal`), 가짜 장치(`fake`), 장치 값 타입(`types`) | 장치 지원 |
| `engine/wasapi/{mod, format, enumerate, stream, probe}.rs` | 자체 WASAPI(이벤트 구동 독점, IAudioClient3): 형식·24비트 변환·오류 분류(`format`), COM 보조·열거(`enumerate`), 스트림·이벤트 루프·엔진용 열기·기본 장치 감시(`stream`, RT 포함), 스모크 프로브(`probe`). `mod.rs`는 옛 경로 `engine::wasapi::…`를 `pub use`로 유지 | WASAPI |
| `engine/rt.rs` | RT 콜백(입력 → 링, 소스 링 → 믹스 → 출력) | RT 믹스 |
| `engine/levels.rs` | 연주자별 레벨 묶음(P2-32): `band-mix-tap` 스레드가 슬롯별 누적 레벨(`SourceShared.level_acc`)의 차이로 100 ms 창 RMS를 내고 관객 PA 게인·전체 음량을 곱해 `MixLevels`로 낸다. RT 아님(콜백 쪽은 `rt.rs`의 더하기뿐). `engine` 파사드·net을 모른다 | 연주자별 레벨(계약 4절 `onLevels`) |
| `crates/band-dsp/src/resample.rs` | 장치 레이트 ↔ 48kHz | 리샘플 |
| `crates/band-engine/src/engine/backing/{mod, types, store, ctl, feeder, rt, encode}.rs` | 음원 함께 재생(P2-38 E2a, [backing-track-design.md](backing-track-design.md) 2.8·2.9절): `Backing`(창구 — `EngineManager`가 `Arc`로 갖고 엔진마다 넘긴다), 계약 DTO·한도(`types`, 순수), 적재·검증 저장소(`store`), 커맨드 ↔ 스레드 공유 상태(`ctl`), `band-backing` 스레드(`feeder`), 음원 링과 콜백 쪽 끝(`rt` — `BackingRt::render`만 RT), 올리기 변환 스레드(`encode`) | 음원 재생 경로·링 규약·커맨드(계약 1.6절·4절) |
| `crates/band-dsp/src/backing/{varispeed, timeline, plan, servo}.rs` | 음원 함께 재생(P2-38 E1b·E2b): 가변 비율 리샘플러(위치를 직접 세는 sinc 다상 보간), 기울기 보정 장치 시간축, 귀 시각 사상·계획 → 트랙 위치 계산, 속도 서보(피드포워드 + PI) | 음원 속도 보정·시간축·시작 자리 규칙(backing-track-design 2.4·2.5절). 이득·`SLOPE_MIN_POINTS`를 바꾸면 `tests/backing_sync.rs`의 `alignment_table`을 다시 돌린다 |
| `crates/band-engine/src/engine/backing/sync.rs`, `engine/worker/backing_stage.rs` | 음원 공통 시간축(P2-38 E2b): 기준 피어 선택(`RefPlan`)·사상 슬롯(`MapCell`)과, 워커 반복에서 관측·발행하는 단계(`BackingStage`) | 기준 시계·숨은 출력 지연을 음원에 넘기는 방법. 관측은 재생 프레임을 읽은 **뒤** 벽시계를 읽는다 |
| `crates/band-dsp/src/codec.rs` | Opus / PCM16 | 코덱 |
| `crates/band-dsp/src/relay_codec.rs` | PCM16 설정의 피어별 Opus 자동 전환 정책(릴레이 부하·손실 피드백) | 전환 정책 |
| `crates/band-dsp/src/jitter/mod.rs` | `JitterBuffer` 상태·수명·공개 API, 패킷 삽입(슬롯 링) | 버퍼 API·슬롯 형식 |
| `crates/band-dsp/src/jitter/tuning.rs` | 설정(`JitterSettings`)과 프로필 → 계수(`JitterTuning`) | 프로필 곡선 |
| `crates/band-dsp/src/jitter/delay.rs` | 지연 통계 `DelayStats`(transit 창, 최소 transit·분위수, RFC 지터) — ⑧(a) | 지터 추정 정책(P1-5) |
| `crates/band-dsp/src/jitter/target.rs` | 목표 깊이 추정 `TargetEst`(짧은 창·버스트·긴 창, 경로 변경)와 목표 합성 — ⑧(a) | 지터 추정 정책(P1-5) |
| `crates/band-dsp/src/jitter/late_budget.rs` | 늦은 패킷 예산 `LateBudget`(`tail_extra`) — ⑧(a) | 은닉 목표 정책(P1-6b/c) |
| `crates/band-dsp/src/jitter/playout.rs` | 재생 시작, 패킷 생산(슬롯 → 디코드/은닉 → 보정 → FIFO), 버림, 언더런 정산 | 은닉·재생 규칙 |
| `crates/band-dsp/src/jitter/conceal.rs` | 디코드·은닉 `Concealer`(디코더 풀, FEC/PLC·PCM 페이드, 버림 크로스페이드, 언더런 빚, 손실·은닉 창) — ⑧(b) | 은닉·재생 규칙 |
| `crates/band-dsp/src/jitter/correction.rs` | 깊이 측정(`end_burst`)·데드밴드 보정 `DepthCtl`(`chase`·재생 시작 여유 포함)·비율 리샘플러, `shift_n` — ⑧(b) | 드리프트·보정 정책(H1) |
| `crates/band-dsp/src/jitter/stats.rs` | `JitterStats`, 비율 창, 통계 스냅샷 | 통계 필드 |
| `crates/band-dsp/src/jitter/tests.rs` | 결정적 단위 시뮬레이션, 지터 trace fixture(`crates/band-dsp/tests/fixtures/jitter-trace.sha256`, ⑧(b), ⑩-1에서 바이트 그대로 옮김) | |
| `engine/worker/mod.rs` | `Worker` 조립·루프(단계를 순서대로 부르는 조정자), 정지 | 단계 순서 |
| `engine/worker/clock.rs` | 출력 콜백 시각 추정(`DeviceClock`, `CallbackTracker`, `FeedTiming`), 워커 폴링 주기(`POLL`·`FINE_POLL`)와 기다림 선택(`Nap::pick`, P2-17g) | 시각 추정 |
| `engine/worker/capture.rs` | `Capture`: 입력 링 → 리샘플 → 48k 블록·프레임 | 입력 장치 형식·리샘플·프레임 크기 |
| `engine/worker/send.rs` | `SendPath`: 프레임 → 인코드 → `send_audio`, 에코 클릭 스트림. 네트워크가 있을 때만 존재 | 코덱·패킷 플래그·송신 API |
| `engine/worker/auto_codec.rs` | `AutoCodec`(`SendPath`의 부속): 피어별 자동 Opus 송신 상태(`relay_codec` 정책 연동) | 자동 전환 |
| `engine/worker/peer_sources.rs` | `PeerSources`: 피어 미디어 표(명령 큐)·슬롯 배정·피어별 공급 순서·녹음 마커 | 피어 수명, 공급 순서 |
| `engine/worker/peer_feed.rs` | `PeerFeed`: 피어 하나의 지터 → 소스 링 공급(리샘플러는 `PeerMedia`가 싣고 온 것) | 콜백 구동 믹스 규칙 |
| `engine/worker/local_path.rs` | `LocalPath`: 로컬 모니터·탭 공급, 여유 적응, 점유 통계 | 모니터 경로 |
| `engine/worker/local.rs` | `LocalFifo`(로컬 입력 FIFO, 수위 제어) | FIFO 수위 규칙 |
| `engine/worker/metronome_stage.rs` | `MetronomeStage`: 메트로놈 박 예약 입력(시계 추정·숨은 출력 지연)·상태 보고 | 메트로놈 스케줄 |
| `engine/worker/device_watch.rs` | `DeviceWatch`: 장치 멈춤 감시·스트림 에러 로그 | 장치 감시 |
| `crates/band-engine/tests/sim/{main,tune,long,loss_codec,chaos}.rs` | 가상 시간 결정적 하네스(테스트 타깃 `sim`, ⑩-3 — 백엔드 없이 `cargo test -p band-engine --no-default-features --features test-support --test sim`): 6피어 5·60분, 손실 피드백, 혼돈 시나리오(순서 뒤바뀜·중복·버스트 손실·지연 급변·분포 급변·재접속·큰 드리프트·6피어 동시, 10분은 `--ignored`) | 하네스 시나리오 |
| `sys/alloc.rs` | 시험 바이너리의 계수 할당자(`cfg(any(test, feature = "test-support"))`, `testing::alloc`으로 다시 내보냄. 단위 테스트 바이너리와 하네스 `sim`이 글로벌 할당자로 건다): 표시 구간 안의 할당·해제를 스레드별로 센다 — 워커 루프가 시험 구성에서 반복 하나 전체를 구간으로 감싸고(`engine/tests.rs`가 0을 단언), 하네스가 워커 단계의 할당·해제 0을 단언(⑧ 후속). 워커(계층 4)가 쓰므로 계층 0 | 워커 무할당 증거 |
| `crates/band-dsp/src/mixer.rs` | 피어 gain/mute/pan, 모니터, 마스터, soft clip | 믹스 |
| `crates/band-dsp/src/{stats, rt_timing, histo, prio_slot}.rs`, `engine/report.rs` | RT·워커 원자 통계 카운터·seqlock 칸, RT 콜백 타이밍, 지연 히스토그램 칸 함수, 스레드 우선순위 결과 슬롯 / 보고 DTO(`EngineStats`)와 `stats()` 조립 | 통계 계약 |
| `crates/band-dsp/src/backing/{ogg, index, decoder, encoder}.rs` | 합주실 음원(P2-38 E1a, [backing-track-design.md](backing-track-design.md) 1.5절 A·2.1절): Ogg 페이지 읽기·쓰기·CRC·Opus TOC 길이(`ogg`), 스템 검증(granule 일치 검사)·색인(`index`), 스템 디코더·seek(`decoder`, 생성 뒤 무할당), 올리기 인코더(`encoder`). 쓰는 곳은 `engine/backing`(E2a)이다. 시험(`backing/tests.rs`)은 서버와 같이 쓰는 fixture `fixtures/backing-ogg/`를 읽고, Ogg 파서·디코더 변이 퍼징은 `tests/fuzz_parsers.rs`에 있다(공개 API) | 음원 파일 형식·검사 규칙(서버 검사기·fixture와 같이 바뀐다) |
| `crates/band-dsp/src/peer_media.rs`, `crates/band-dsp/src/media_link.rs`, `crates/band-dsp/src/types.rs` | 피어 미디어 상태(워커 소유)·명령 링 생성 / 수신 큐(net → 워커) / 경로·릴레이 공용 타입·상수 | 미디어 소유, 수신 큐 |
| `engine/measure/{mod, analysis, loopback, echo}.rs` | 지연 측정: 신호 처리·분석·판정(`analysis`), 하드웨어 루프백 작업(`loopback`), 에코 프로브·측정 스레드 ↔ 워커 큐·작업(`echo`). `mod.rs`는 옛 경로 `engine::measure::…`를 `pub use`로 유지 | 측정 |
| `engine/metronome/{mod, click, plan, sched}.rs` | 공유 메트로놈: 클릭 생성기(`click`, RT), 계획·검증·상태 DTO(`plan`), 커맨드 ↔ 워커 공유·박 스케줄러(`sched`). `mod.rs`는 옛 경로 `engine::metronome::…`를 `pub use`로 유지 | 메트로놈 |
| `engine/record/{mod, rt_ring, writer, sidecar, marks}.rs`, `engine/{wav, flac}.rs` | 합주 녹음: RT 링·핸드오프(`rt_ring`), 쓰기 스레드(`writer`), 계약 DTO·세션 폴더(`sidecar`), 마커 큐(`marks`), WAV/RF64·FLAC | 녹음 |
| `sys/{prio, cpu, time}.rs`, `engine/cpuprof.rs` | 스레드 우선순위·타이머 해상도, 스레드 CPU 시간, 엔진 시계(④에서 `sys/`로) / CPU 측정 | 플랫폼 |
| `net/{mod, send, recv_loop, control_loop}.rs` | UDP 소켓·`Net` 수명·피어 표·에코/피어 조회 API·시계 페이로드(`mod`), 봉인·제어 패킷·Audio 팬아웃·에코 반사(`send`), 수신 스레드·패킷 처리(`recv_loop`), 제어 스레드(`control_loop`). `impl NetShared`를 네 파일에 나눠 쓰므로 노드는 `net` 하나 | 네트워크 |
| `net/{crypto, peer, stun, relay, qos, txlat}.rs`, `crates/band-dsp/src/{clock, packet}.rs` | 암호, 피어 테이블·홀펀칭, STUN, 릴레이, DSCP, 송신 큐 지연(칸 함수는 `band_dsp::histo`) / 시계 오프셋, 패킷 | 각 프로토콜 |
| `diag/{mod, timeline, mask, export}.rs` | 진단 기록 스레드, 링 버퍼, 마스킹, zip | 진단 |
| (`crates/band-diag-report`) | 진단 zip → 결과표·GOAL 판정·연결 성공률. #309 M4에서 엔진 밖 도구 전용 크레이트로 옮겼다(`src/{lib, render, shape}.rs`, `examples/diag_report.rs`·`loss_shape_estimate.rs`). 엔진·앱은 의존하지 않고, 도구가 엔진을 형식 호환 시험용 개발 의존으로만 쓴다(`testing::diag::{export, timeline}`) | 진단 도구 |

워커 하위 모듈(단계) 사이 공유 상태는 **명시적으로** 넘긴다(②b, [engine-stage2b-design.md](engine-stage2b-design.md) 2.2절): 읽기 전용 문맥(설정·장치 정보·카운터·컨트롤·소스 뱅크·통계·epoch·stop)은 조정자만 갖는 `WorkerCtx`이고, **조정자가 거기서 쓰는 값만 꺼내 단계 메서드의 인자로 준다**(단계는 `&WorkerCtx`를 받지 않는다). `WorkerParams`는 `Worker::new`의 입력일 뿐이다 — 소유권이 넘어가는 끝(`WorkerPorts`: `in_cons`·`prods`·`media_port` 등, 엔진 시작의 `RtPorts::build`가 만든다)과 엔진과 나눠 쓰는 값이 함께 들어 있어 단계에 그대로 줄 수 없다. `net`은 쓰는 단계만 생성 때 받아 갖는다. 단계 사이 값은 반환값·인자(`FeedTiming`, 48k 블록·프레임, `PeerRound.deadline_us`, 입력 쪽 대기량). 전역 상태는 없다.

## 7. 공개 표면과 테스트 표면

지금은 `band-engine`의 `lib.rs`가 `diag/engine/manager/net/settings/sys`를 모두 `pub mod`로 열고(⑩-2 전에는 앱 `lib.rs`가 `commands`와 함께), 하위 모듈도 거의 `pub mod`다. 통합 테스트(`tests/*.rs`, 별도 크레이트)와 측정 도구가 내부(`rt::{output_path, SLOT_*}`, `device::fake`, `prio`, `worker::CallbackTracker`, `metronome::{BeatScheduler, ClickRt}` 등)를 쓰기 때문이다. 측정 전용 훅과 `device::fake`는 ⑨a-2부터 `test-support` 뒤에 있다(정책 2).

정책:

1. **공개 표면**: `manager::EngineManager`, `commands`, 계약 DTO(`EngineConfig`, `EngineStats`·`PeerStats`, `LocalDescriptor`, 측정·녹음 보고). 나머지는 `pub(crate)`가 목표다.
2. **테스트 표면**(⑨a-1): 통합 테스트·예제·측정 도구가 쓰는 내부는 `test-support` 피처(`#[cfg(any(test, feature = "test-support"))]`)의 `testing` 모듈(`crates/band-engine/src/testing.rs`, ⑩-2 전에는 앱 `src/testing.rs`) 한 곳에서 다시 내보낸다. 하위 모듈은 원래 경로를 따른다(`band_engine::testing::engine::mixer`, `…::net::peer`, `…::sys::prio`, `…::diag::mask`, `…::manager::EngineManager`). 목록에는 테스트가 실제로 쓰는 것만 둔다 — 새 테스트가 다른 내부를 쓰려면 이 목록에 더한다.
   - 켜기: `band-engine`의 개발 의존성 `band-engine = { path = ".", default-features = false, features = ["test-support"] }`(자기 자신 — 개발 의존이 더하는 피처는 `test-support` 하나, 백엔드 피처는 더하지 않는다. ⑩-2에서 앱에서 옮김 — 앱에는 시험이 없어 `test-support` 피처도 없다). 테스트·예제 타깃이 들어가는 빌드(`cargo test`, `--all-targets`, `cargo run --example`)는 디버그·릴리스 모두 늘 켜진다. 테스트 타깃이 없는 제품 구성(`cargo build`, `cargo tauri build`, `cargo clippy --lib --bins`)에는 합쳐지지 않는다(피처 리졸버 2).
   - 지키는 검사: CI `Clippy (제품 구성, test-support 없음)`(`cargo clippy --lib --bins -- -D warnings` — 제품 코드가 `testing`이나 `test-support` 뒤 항목을 쓰면 여기서만 실패), `tests/architecture/`의 `tests_use_only_testing_surface`(`band-engine`의 tests/·examples/에서 `band_engine`이 나오는 곳은 모두 바로 뒤가 `::testing` — 크레이트 별칭 `use band_engine as x;`는 실패, `testing` 별칭 `use band_engine::testing as t;`는 허용, ⑨a-2·⑩-2)와 계층 7 노드 `testing`(5.1절).
   - **측정·테스트 전용 훅**(⑨a-2): 예전 `#[doc(hidden)] pub` 15개 — `Engine::{force_auto_opus, worker_media_peers, take_worker_timing, take_send_path_diag}`, `NetShared::{set_force_auto_opus, send_audio}`, `Net::take_send_path_diag`, `Peer::{force_path, shares_tx_seq_with}`, `prio::{set_engine_promotion, set_engine_promotion_parts}`, `codec::opus_decoders_created`, `MetronomeCtl`의 `plan_gens`·`take_plan_retries` — 는 `#[cfg(any(test, feature = "test-support"))]` 뒤에 있다. 제품 빌드에는 없다. 훅이 읽고 쓰는 원자값·카운터(`force_auto_opus` 깃발, `ENGINE_PROMOTION`·`ENGINE_TIMER`, 송신 경로 진단·디코더 수·워커 미디어 피어 수 카운터)는 게이트하지 **않는다**: 제품 코드가 읽거나(워커의 `force_auto_opus()` 읽기 — 제품에서는 늘 `false`, `engine_promotion_enabled` — 늘 켬) 갱신하는 자리가 워커·송신 경로 안에 있어, 게이트하면 그 경로에 cfg 분기가 생기고 테스트 빌드와 제품 빌드의 동작이 갈린다. 남는 비용은 원자값 하나씩이다. 예외(의도적인 피처 분기): 워커 반복 시간 기록 `DIAG_TIMING = cfg!(feature = "test-support")`(`worker/mod.rs`, ③c)은 반복마다 시계를 더 읽는 비용이라 제품 빌드에서 일부러 끈다 — 테스트 빌드의 워커는 이 기록만큼 제품과 다르다(fixture 하네스는 워커 스레드를 돌리지 않아 영향 없음). `NetShared::force_auto_opus()`(읽기)는 제품 워커가 쓰므로 훅이 아니라 `pub(crate)`.
   - `device::fake`: `#[cfg(any(test, feature = "test-support"))]`(⑨a-2에서 `debug_assertions` 조건을 뺐다). 예제·측정은 개발 의존이 `test-support`를 켜므로 디버그·릴리스 모두 쓸 수 있고, 제품 디버그 빌드(`npm run dev:tauri`)는 릴리스와 같은 표면이 된다 — 제품 코드가 가짜 장치를 쓰면 디버그에서도 컴파일 실패(`cargo clippy --lib --bins`). `--features test-support`는 이제 어느 명령에도 따로 줄 필요가 없다.
3. **R-1 ①②의 가시성**: 새 하위 모듈은 private, 형제 간에는 `pub(super)`. **기존 공개 경로는 `pub use`로 유지**한다(예: `engine::jitter::{JitterBuffer, JitterSettings, JitterStats, shift_one, MAX_CORR_RATE, TARGET_GRID, correction_*}`, `engine::worker::{CallbackTracker, OUT_CHUNK, …}`). 그래서 ①②는 `tests/`를 바꾸지 않는다. 하네스가 쓰는 워커 내부(폴링 주기 등)는 `pub(in crate::engine)`.
4. ⑨a-1에서 `use`를 바꾼 테스트: `loopback`·`cpu_profile`·`measure`·`record`·`metronome`·`rt_alloc`·`net_recv`·`nonce`·`peer_key`·`send_queue`·`send_column`·`relay`·`loss_feedback`·`soak`·`stun`, 예제 `measure_smoke`·`wasapi_probe`.
5. 이름(⑨a-2 완료): 네트워크 없는 모니터 모드는 제품 기능이라 `EngineManager::start_monitor_only`·`stop_monitor_only`(옛 `test_start`·`test_stop`). Tauri 커맨드 이름 `engine_test_start`·`engine_test_stop`은 계약이라 그대로다.

## 8. 에러 타입

커맨드 오류는 **코드 + 설명**이다(#309 H1, 계약은 [native-engine-design.md](native-engine-design.md) 4절 "오류 코드").

- **코드는 `crates/band-engine/src/error.rs`의 `Code` 하나에서만** 정한다(소문자 kebab-case, 한번 내보낸 코드는 뜻을 바꾸지 않는다). IPC로는 `EngineError`의 `Display`인 `"코드: 설명"` 문자열 하나로 나간다. `"코드: …"`를 손으로 쓰지 않는다 — `Code::X.err("설명")`으로 만든다.
- **화면·시험은 코드로만 가른다.** 설명은 사람이 읽는 한국어 문장이라 언제든 다듬는다. 프론트는 `client/src/native/engineErrors.ts`(코드 목록, 데스크톱 지연 묶음)와 `engineApi.ts`의 `engineErrorMessage`(화면에는 설명만)가 읽는다.
- **엔진 안의 함수는 아직 `Result<_, String>`**이다. 코드가 있는 오류는 `?`·`.into()`로 그 `String`에 IPC 꼴 그대로 싣는다. 코드 없는 옛 오류(설명만)는 그 파일을 건드릴 때 차례로 옮긴다.
- 코드를 더하면 `Code` 목록 + 설계 문서 4절 표 + 프론트 목록을 같이 고친다 — `src/contract_tests.rs`와 프론트 시험(`engineErrors.test.ts`·`backingMessages.test.ts`)이 셋을 대조한다.

## 9. 단계와 증거

동작·성능·계약은 모든 단계에서 그대로다. **이동 PR과 재배치 PR을 나눈다.** 순서는 소유권을 먼저 정하고 그 위에 구조를 얹는다 — 같은 코드를 두 번 손대지 않게.

| 순서 | 단계 | 종류 | 내용 |
|---|---|---|---|
| 1 | ⓪ | 문서·검사 | 이 문서, `tests/architecture/`(의존 규칙), 5분 하네스 기준값 fixture(9.1) |
| 2 | ① | 이동 | `jitter.rs` → `jitter/`(`impl JitterBuffer`를 응집 단위 파일로, 테스트 분리). 하네스 → `engine/sim/`. 필드는 한 구조체에 남는다 |
| 3 | ②a | 이동 | `worker.rs` → `worker/`: 독립 타입(`DeviceClock`·`CallbackTracker`·`FeedTiming` → `clock.rs`, `LocalFifo` → `local.rs`, `PeerFeed` → `peer_feed.rs`)과 테스트 이동. `device::fake`를 `test-support` 피처 뒤로(7절) |
| 4 | ④ | 이동 | 컴파일 결합을 먼저 끊는다(싸다): `stats.rs`를 원자 카운터와 보고 DTO로, `Engine::stats()` 조립을 `engine/report.rs`로. 공용 타입(`PathKind`, `PeerStateKind`, `CodecReason`, 릴레이 상태)을 아래 계층으로. `prio`·`cpuprof`·시간(12절)을 공용 `sys/`로 |
| 5 | ③ | 재배치 + 측정 | **`Peer` 분해, 미디어 상태 워커 단일 소유**(아래) |
| 6 | ②b | 재배치 | ③이 정한 소유권 위에서 `Worker` 필드를 단계별 구조체(`Capture`, `AutoCodec`, `PeerSources`, `LocalPath`, `BeatSched`, `DeviceWatch`)로 나누고 루프를 얇은 조정자로 |
| 7 | ⑤ | 재배치 | `diag`는 `manager` 대신 스냅샷 함수(클로저)를 받는다. `diag::mask`는 계층 1 공용, `record`는 가명화 함수만 (완료: 스냅샷 타입은 `engine::report::EngineSnapshot`, `manager`도 `diag`를 모른다) |
| 8 | ⑥ | 이동 | 혼합·큰 파일 나누기: `metronome` → `{plan, sched, click}`, `record` → `{rt_ring, writer, sidecar}`, `measure` → `{loopback, echo, analysis}`, `device` → `{select, cpal, fake, types}`, `wasapi` → `{enumerate, stream}`, `net/mod.rs` → `{send, recv_loop, control_loop}`, `net/peer.rs` → `{descriptor, conn, ping}`(ADR의 `{table, punch, loss_report}`에서 바꿈, 범위 문서 9절 제안 2) |
| 9 | ⑦ | 재배치 | `commands.rs`의 로직(녹음 폴더 설정, 릴레이 DNS 해석, 게인 자르기)을 `manager`·설정 모듈로. ⑥에서 DTO가 `types` 같은 파일로 갈라지면 `ADAPTER_MAY_USE`를 그 DTO 노드로 좁힌다. |
| 10 | ⑧ | 재배치 | `jitter/`의 필드 묶음을 하위 상태 구조체로(`LateBudget`, `DelayStats` 등, `late_budget`·`target` 결합도를 보고 합칠지 정함). 수명 상태기계(11절)를 `manager`의 명시적 enum으로 — 코드를 문서에 정렬 |
| 11 | ⑨ | 재배치 | 공개·테스트 표면(7절): `pub(crate)`, `testing` 모듈, 측정 훅을 `test-support` 뒤로. 이름 정리는 선택 |
| 12 | ⑩ | 크레이트 분리 | 아래 |

### ③ 목표(확정)

- **종착**: net 수신 → 피어별 SPSC 큐(헤더·페이로드·**도착 µs**) → 워커가 `insert` + `pop`. **지터 `Mutex` 제거**, `JitterBuffer`는 워커 단일 소유.
  - 도착 시각을 큐에 싣고 워커가 **피어마다 `service` 직전에** 큐를 비우므로 지터 버퍼가 겪는 호출 순서·인자가 이전과 같다(지터 추정·늦음 판정·은닉 불변, 추가 지연 없음 — `engine-stage3-design.md` 2.4절). 근거: 5분 하네스 fixture 바이트 동일(하네스가 큐를 거친 상태)과 지연 민감도 표(③-a3 PR).
  - 증거: 5분 하네스 fixture 동일(하네스는 가상 시간에서 삽입 시각 = 도착 시각이라 그대로여야 한다) + 루프백 실시간 은닉률·버퍼 지연 같은 범위 + 폴링 주기를 하네스에 넣은 지연 민감도(삽입을 0/150/500µs 늦췄을 때 은닉 변화) 수치.
  - 큐가 차면(워커 정지 등) 수신이 버리고 센다(RT 링과 같은 규칙).
- **`Peer` 분해**: net 소유(주소·암호·`conn`·`clock`·`echo`·`remote_loss`, 접근은 메서드)와 미디어 소유(`JitterBuffer`·`PeerMixCtl`·지터 설정, 워커).
- **통계**: 워커가 피어별 지터 통계를 원자 스냅샷으로 발행한다. net 제어(Ping 손실 보고)·`Engine::stats()`·에코 측정은 그것만 읽는다 → 기본 우선순위 스레드가 준RT 락을 잡는 경로가 없어진다(4.3절 3).
- **명령**: 프로필 변경·`restart`(에코 모드 전환)는 워커로 가는 명령(원자값·SPSC)으로.
- 중간 단계 (b)(소유만 엔진 쪽 `Arc<PeerMedia>`로 옮기고 Mutex 유지)는 PR 크기를 나누는 데만 쓰고 종착이 아니다.

### ⑩ 크레이트 분리(마지막 단계)

컴파일러가 순환을 막는 유일한 방법이다. 셋만 만든다(과분할 금지).

| 크레이트 | 내용 | 의존 |
|---|---|---|
| `band-dsp` | **⑩-1 완료**(`crates/band-dsp`, 5.2절 `DSP_NODES`): `config`, `packet`, `codec`, `resample`, `jitter`, `mixer`, `net::clock`, `relay_codec`, 통계 카운터(`stats`·`prio_slot`·`rt_timing`·`histo`), `peer_media`(코어), `media_link`, `types`, `backing`(P2-38 E1b). **스레드를 만들지 않고 소켓·파일·장치·OS API를 부르지 않으며 벽시계를 읽지 않는다.** `crypto`(OS 난수)·`sys`·`wav`·`flac`·`diag::mask`는 `band-engine`(⑩-0, `engine-stage5-10-scope.md` 7절) | opus, rubato, ringbuf, serde, log |
| `band-engine` | **⑩-2 완료**(`crates/band-engine`, 5.2절): 계층 0~5와 7(`engine`·`net`·`sys`·`diag`·`manager`·`settings`·`testing`) — RT·장치, 네트워크, 워커, 제어 평면. 통합 테스트·예제·fixture 포함 | `band-dsp`, windows-sys, 암호·zip·flacenc 등, **피처 뒤** cpal(`backend-cpal`)·windows(`backend-wasapi`) |
| 앱(`band`) | 계층 6: Tauri 어댑터(`lib.rs`·`main.rs`·`commands.rs`·`build.rs`·`tauri.conf.json`, ⑩-2) | `band-engine`(기본 피처 = 백엔드 둘), `band-dsp`, tauri·플러그인 |

- 결정적 하네스(`engine/sim`)는 lib 안 `cfg(test)`가 아니라 `band-dsp`(와 워커 공급 로직)를 쓰는 별도 dev 크레이트/tests로 옮긴다 → 60분 하네스가 cpal·tauri 없이 컴파일되어 CI·로컬 메모리 부담이 준다. 워커 공급(`PeerFeed`, `DeviceClock`)이 장치 의존 없이 `band-dsp` 쪽에 설 수 있는지는 ②b·③ 뒤에 정한다. **⑩-3에서 한 것**: `band-engine`의 테스트 타깃 `crates/band-engine/tests/sim`(백엔드 피처 없이 `--no-default-features --features test-support`) — 공급은 `band-dsp`로 내리지 않았고 별도 크레이트도 두지 않았다(빌드 시간이 같았다, `engine-stage5-10-scope.md` 7.4·7.6절).
- 분리 뒤 `tests/architecture/`는 크레이트마다 노드 표를 따로 갖고 파서는 하나다. 위 크레이트 → 아래 크레이트 간선(`band_dsp::…`)은 계속 본다(`FORBIDDEN` "net은 미디어 상태를 모른다"가 그 간선이다). 아래 → 위는 컴파일러가 막는다(5.2절).

### 9.1 단계별 동작 불변 증거(각 단계 PR 본문에 이 표를 전/후 수치로 채운다)

| 범위 | 증거 | 기준 |
|---|---|---|
| 공통 | `cargo clippy --all-targets -- -D warnings`, `cargo test`, `tests/architecture/` | 녹색, 예외 목록이 단계만큼 줄어듦 |
| 지터·워커(①②③⑧) | 5분 하네스: `long_sim_6peers_5min`이 리포트 JSON에서 `wallSeconds`를 뺀 나머지를 **`tests/fixtures/sim-report-short-5min.json`과 비교해 다르면 실패**(자동, 수동 비교 없음) | 바이트 동일. 동작을 의도적으로 바꾸는 PR만 fixture를 갱신하고 본문에 차이를 적는다(`SIM_UPDATE_FIXTURE=1`) |
| | 60분 하네스 | PASS(같은 판정) |
| | 루프백 실시간(`link_matrix_*`, `loopback_loss5_*`) | 버퍼 지연·은닉률이 기준 실행과 같은 범위(실시간이라 잡음 있음) |
| | `cargo test --release --features test-support --test cpu_profile` | 워커 CPU·콜백 사용률 ±5% |
| net(③④⑥) | `tests/net_recv.rs`·`nonce.rs`·`peer_key.rs`·`send_queue.rs`·`relay.rs`·`loss_feedback.rs`·`stun.rs`, 루프백 실시간 | 녹색, 루프백 수치 같은 범위 |
| 녹음(⑥) | `tests/record.rs`, `engine::record` 단위 테스트 | 녹색 |
| 메트로놈(⑥) | `tests/metronome.rs` | 녹색 |
| 측정(⑥) | `tests/measure.rs` | 녹색 |
| WASAPI·장치(⑥) | 자동 테스트 없음 | **[사람] 실장비**: 독점·공유 열기, 장치 분리 감지, ASIO |
| diag(⑤) | `diag` 단위 테스트, 내보내기 zip 비교(같은 타임라인 입력) | 파일 목록·내용 동일 |
| commands(⑦) | `npm run build`(타입), 앱 실행 [사람] | 커맨드 계약 동일 |

## 10. 일반적인 실시간 오디오 구조와 비교한 근거

| 모범 구조 | 출처·사례 | 이 엔진 |
|---|---|---|
| 오디오 스레드는 lock-free 소비자만, 할당·락·I/O 없음 | Ross Bencina "Real-time audio programming 101", JUCE·JACK 관례 | 그대로(4.2절, `rt_alloc` 테스트) |
| 제어 평면과 데이터 평면 분리: 파라미터는 원자값, 구조 변경은 비RT에서 준비 후 상태 하나로 넘김 | JUCE 파라미터, Web Audio control/render 스레드 | 게인·팬은 원자값, 소스 슬롯은 `FREE/ACTIVE/DRAIN`으로 소유 이전, 링은 사전할당 |
| 풀(pull) 모델 믹스 | JACK, CoreAudio, WASAPI 이벤트 구동 | 콜백 구동 믹스(P1-0), 믹스 출력 링 없음 |
| 지터 버퍼 적응(목표 추정·가감속·은닉)은 도착 통계로 | WebRTC NetEQ | 같은 구성. NetEQ는 장치 스레드가 `GetAudio`(10ms)로 당길 때 디코드까지 하지만, 여기서는 디코드·은닉·보정을 워커가 하고 RT 콜백에는 PCM 링만 준다 — RT 실행시간이 코덱·패킷 수와 무관 |
| 상태마다 쓰는 쪽은 하나(single writer) | lock-free 설계 일반 | RT 경계(링·원자값)는 지킨다. 피어 미디어 상태는 ③에서 워커 단일 소유가 됐다. `Peer`의 net 상태는 Mutex로 여러 스레드가 쓰지만, 워커가 보는 값은 ③c에서 가드가 발행하는 스냅샷이다(4.1절 끝 표). 원격 손실 보고는 단일 작성자 seqlock |
| 의존은 정책 → 메커니즘 한 방향, 순환 없음 | Clean Architecture 의존 규칙, 비순환 의존 원칙(ADP) | 5절 규칙을 `tests/architecture/`가 검사, 현재 예외는 단계와 함께 관리 |
| 결정적 시뮬레이션으로 동작 고정 | NetEQ 시뮬레이터, 가상 시간 하네스 | `crates/band-engine/tests/sim`(5분 기본 테스트, 60분 야간), 리포트 숫자가 같으면 동작 불변 |

## 11. 엔진 수명 상태기계

지금 규칙은 `manager.rs`(슬롯·세대 번호), `Engine`(스레드 소유·`deviceLost` 보고), 프론트 `performSession.ts`(시그널링·재시작 판단)에 흩어져 있다. 상태와 전이를 여기 한 곳에 둔다. ⑧부터 `manager`가 전이시키는 상태는 명시적 enum `Phase::{Idle, Starting { cancel, network }, Running(Box<Engine>)}`이다(`Slot { phase, generation, monitor_before_test }`). Degraded는 enum에 없다 — 엔진이 보고하는 값이라 `EngineSnapshot`(`stats.deviceLost`)에서 읽는다. Stopping도 enum에 없다 — `Phase::leave`로 꺼낸 엔진을 락 밖에서 정지하는 지역 변수다(`retire`: join, 합주 엔진이면 마지막 연결 이벤트를 `ended_conn`에 남김, 세션 = 증가 전 세대. `stop_monitor_only`는 net 없는 엔진만 꺼내므로 그냥 drop하고, 테스트 모드 시작(`Starting { network: false }`)이면 세대를 올려 그 시작을 취소한다 — 합주 시작은 건드리지 않는다).

```text
          start(cfg, peer?) / start_monitor_only(cfg)    Engine::start 성공(세대 일치)
  Idle ───────────────────────────────────▶ Starting ─────────────────────────────▶ Running
   ▲  ▲                                     │  │ 실패 / 세대 불일치(stop·다른 start가 끼어듦)   │  ▲
   │  └─────────────────────────────────────┘  └─▶ Idle(결과 버림, 장치 놓은 뒤)               │  │ 장치 복귀(콜백 재개)
   │                                                                                  장치 분실│  │
   │                stop() / stop_monitor_only() / Drop                            (콜백 1초 정지,│  │
   └──────────────────────── Stopping(락 밖 join: 워커→net→오디오→탭·녹음 마무리) ◀── 무효화 HRESULT)▼  │
                                         ▲                                          Degraded(deviceLost)
                                         └──────────────────────────────────────────────┘
```

| 상태 | 뜻 | `manager` 표현 | 보고 |
|---|---|---|---|
| Idle | 엔진 없음 | `Phase::Idle` | 커맨드가 "실행 중이 아님" |
| Starting | 장치 열기·STUN·스레드 시작 중(블로킹, `start_lock` 직렬화) | `Phase::Starting { cancel, network }` | 커맨드가 "시작 중" |
| Running | 정상 | `Phase::Running(Box<Engine>)` | `running = true` |
| Degraded | 장치 분실(콜백 1초 정지·워커 감시 시작(장치 Start·STUN 뒤) 뒤 5초 첫 콜백 없음, WASAPI 무효화 HRESULT, 기본 장치 변경). 엔진 객체는 남음 | `Phase::Running` 그대로(enum 밖, `EngineSnapshot`에서 읽음) | `deviceLost = true`, `running = false` |
| Stopping | 슬롯에서 꺼낸 엔진을 락 밖에서 정지(`retire`: join + 합주 엔진의 마지막 연결 이벤트) | 슬롯 밖 지역 변수(`Phase::leave`가 돌려준 엔진) | — |

- **세대 번호**: `start`/`stop`마다 오른다. 블로킹 시작이 끝났을 때 세대가 다르면 결과를 버리고(`start_lock`을 쥔 채 정지해 장치를 놓은 뒤) "취소됨"을 돌려준다. 이전 시작은 `cancel` 원자값으로 일찍 포기한다.
- **시작 순서**(Starting 안, `Engine::start_cancellable` — 단계 함수는 `engine/startup.rs`, #309 H2). 순서가 계약이다: 설정 검증 → 스레드 정책(`PolicyRequest::for_config`) → 1ms 타이머 → ① `RtPorts::build`(링·큐를 모두 할당하고 끝을 콜백·워커·`band-backing`·제어 쪽 묶음으로 나눔) → ② `open_audio`(`band-audio` 스레드가 장치를 열고, 장치 레이트가 범위 밖이면 여기서 거절) → `Engine` 조립(`start_cancellable` 안의 구조체 리터럴 — 이 뒤로 실패하면 `Engine` drop = `stop`이 시작된 것을 정리) → `band-backing` 스레드 → 〔취소 확인〕 → ③ `start_network`(네트워크가 있을 때만: 소켓·STUN·net 스레드) → 〔취소 확인〕 → ④ `spawn_worker`(리샘플러·인코더 초기화 뒤 `band-worker`). 정지(`Engine::stop`)는 녹음 마무리 → 믹스 탭 → `band-backing` → 워커 → net → 피어 미디어 해제 → 오디오 → 타이머 순이다. **링·큐로 콜백이나 워커와 이어지는 기능을 더할 때는 `RtPorts::build`에서 만들고 그 끝을 쥘 묶음(`WorkerPorts` 등)에 넣는다** — 시작 함수의 순서는 건드리지 않는다. 끝을 쥐는 쪽에 따라 더 고칠 곳: 워커 쪽 끝은 `Worker::new`(묶음을 풀어 단계에 줌), 제어 쪽 끝(`ControlPorts`)은 `Engine` 필드와 `start_cancellable`의 `Engine` 리터럴, 자기 스레드가 있는 기능은 핸들을 `Threads`에 두고 `Engine::stop`의 정지 순서에 자리를 정한다. `Engine`의 필드는 성격별로 묶여 있다: 스레드 핸들(`Threads`), 측정 끝점(`MeasureCtl`), 피어 미디어 등록부(`PeerRegistry`).
- **누가 전이시키는가**: Idle↔Starting↔Running·Stopping은 커맨드(`manager`). Running↔Degraded는 엔진 스레드(워커의 장치 감시, `band-wasapi`)가 원자값으로 보고만 하고, 정지·재시작 결정은 프론트(`performSession`: `running=false`가 이어지면 정지, L7)가 한다. 엔진이 스스로 재시작하지 않는다(자체 WASAPI의 일시 오류 스트림 재시작은 Running 안의 일).
- **사례**:

| 사례 | 전이 | 비고 |
|---|---|---|
| 연주 시작 / 테스트 모드 | Idle → Starting → Running | 테스트 모드는 net 없음, 모니터 강제 켬(끝나면 복원) |
| 시작 중 다시 시작·정지 | Starting → (세대 불일치) → 새 Starting / Idle | 이전 결과 버림. 테스트 모드 시작 중 `stop_monitor_only`도 같다(합주 시작 중이면 무시) |
| 장치 분리 | Running → Degraded → (프론트) stop → Idle | 장치가 돌아오면 Degraded → Running |
| `ssrc-conflict` / `key-conflict` | Running → Stopping → Starting → Running(새 ssrc·키) | 프론트 `performSession.restart`. key-conflict가 30초 안에 반복되면 Idle |
| WS 재연결 실패(새 clientId) | Running → 재시작(위와 같음) | `resumed`면 엔진 유지(전이 없음) |
| 방장 엔진 재시작(메트로놈) | 방장: 위 재시작. 다른 연주자: 엔진 전이 없음, 피어 교체(remove+add) | 기준 피어의 시계 추정(`ClockSync`)이 새로 수렴할 때까지 메트로놈 `synced = false` |
| 앱 종료 | 모든 상태 → Stopping → Idle | `EngineState::shutdown`, `Drop` |

## 12. 시간 기준

지금 네 가지가 섞여 있다.

| 시계 | 단위·기원 | 쓰는 곳 |
|---|---|---|
| `Instant`(QPC) | 단조, 기원 없음 | RT 실행시간, 송신 큐 지연, 타임아웃 |
| net epoch `now_us` | 단조 µs, `NetShared.epoch`(net 시작 시각) | 지터 도착 시각, Ping/Pong, `ClockSync`, 메트로놈 `startUs`, 워커 `FeedTiming.wall_us`(`Engine.epoch` = net epoch) |
| 장치 클럭 추정(`DeviceClock`) | µs, 같은 epoch 위의 **출력 콜백 시각 추정** | 지터 깊이 측정, 은닉 마감, 메트로놈 박 위치 |
| 벽시계 `diag::now_ms` | Unix ms | 진단 타임라인, 녹음 파일 이름·사이드카 |

규칙:

1. 엔진·net 안의 시각은 **단조 µs 하나**: `sys::time`(④)의 엔진 epoch에서 잰 값. 함수 인자·필드 이름에 단위를 붙인다(`_us`, `_frames`). `Instant`는 구간 측정에만, epoch 변환은 `sys::time` 한 곳에서.
2. 장치 클럭 추정은 같은 µs 축 위의 "다른 사건 시각"이다(새 시계가 아님). 깊이 측정·마감 판단은 이것만, 벽시계 기상 시각은 진단(`wall_buffer_ms`)에만.
3. **벽시계(Unix)는 경계에서만**: `diag`(타임라인·내보내기)와 녹음 파일 이름. 엔진·net 로직은 벽시계를 읽지 않는다(시계 조정·NTP 점프에 무관해야 한다). 단, 릴레이 토큰 만료처럼 서버와 맞추는 값은 net이 받는 순간 단조 시각으로 바꿔 둔다.
4. 피어 시계 사이 변환은 `net::clock::ClockSync`만 한다(오프셋·드리프트).
