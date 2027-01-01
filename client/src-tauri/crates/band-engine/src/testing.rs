//! 통합 테스트·예제·측정 도구가 쓰는 내부의 단일 입구(엔진 R-1 ⑨a, engine-stage5-10-scope.md 6.2·6.3절).
//!
//! `tests/*.rs`·`examples/*.rs`는 `band_engine::engine::…`·`band_engine::net::…`을 직접 쓰지 않고 이 모듈만 쓴다.
//! 여기 목록이 곧 "테스트가 기대는 내부 표면"이다. ⑨b-2부터 **항목 단위**로 다시 내보낸다(#156 리뷰 L3): 하위 모듈은 원래
//! 경로 이름을 그대로 따르되(`testing::engine::rt::output_path` 등) 그 안에는 테스트·하네스·예제가 실제로 이름을 부르는 항목만
//! 둔다. 원래 모듈은 대부분 `pub(crate)`이고, 여기 적힌 항목(과 그 항목의 공개 메서드·칸·반환 타입)만 크레이트 밖에 보인다.
//! 제품 빌드(피처 없음)에는 없다: `cargo test`·`--all-targets`는 `Cargo.toml`의 자기 자신 개발 의존이 `test-support`를 켜므로
//! 늘 보인다.
//!
//! 새 테스트가 여기 없는 내부를 써야 하면 해당 줄에 항목을 더한다(원래 경로를 테스트에서 직접 쓰지 않는다). 정의가
//! `pub(crate)`이면 `pub`으로 올려야 한다(E0364) — 이 크레이트의 `unreachable_pub`(`test-support` 구성)은 여기서 다시 내보내지
//! 않는 `pub`을 잡는다(`lib.rs`).
//!
//! 결정적 코어(코덱·지터·믹서·패킷 등)는 ⑩-1부터 `band_dsp` 크레이트다. 그 모듈은 여기서 다시 내보내지 않는다 — 테스트는
//! `band_dsp::jitter`처럼 바로 쓴다(공개 API이고, 경로가 둘이 되지 않게). 시험 전용 훅은 `band-dsp`의 `test-support` 피처
//! 뒤에 있고 이 크레이트의 `test-support`가 켠다.

/// 워커 경로 할당·해제 계수 할당자(엔진 ⑧ 후속). 하네스(`tests/sim`)와 이 크레이트의 단위 테스트가 글로벌 할당자로 건다(⑩-3).
/// 정의는 `sys::alloc`(계층 0)이다 — 워커 루프(계층 4)가 시험 구성에서 반복 하나를 계수 구간으로 감싸므로(엔진 ⑧ 후속) 테스트
/// 표면(7)에 두면 위 계층 사용이 된다. 테스트·하네스는 지금처럼 이 경로로 쓴다.
pub mod alloc {
    pub use crate::sys::alloc::{counted, Counting};
}

/// 오류 코드(#309 H1): 시험은 오류 문장이 아니라 `Code::of(&err)`로 종류를 본다.
pub mod error {
    pub use crate::error::Code;
}

/// 엔진(`crate::engine`)에서 테스트가 쓰는 것. `worker`의 `PeerSources`·`PeerSourcesParts`·`POLL`·`FINE_POLL`은 이 구성
/// (`test-support`)에서만 크레이트 밖에 보인다(하네스 `tests/sim`, ⑩-3).
pub mod engine {
    pub use crate::engine::Engine;

    /// 음원 함께 재생(P2-38): 계약 DTO와 음원 링(무할당 시험이 콜백 쪽 끝을 직접 몬다).
    pub mod backing {
        pub use crate::engine::backing::Backing;
        pub use crate::manager::ConvertWorker;
        /// 올릴 파일 변환 작업자 쪽을 이 스레드에서 직접(퍼징·메모리 측정 — panic이 시험에 그대로 보이게).
        pub mod convert {
            pub use crate::engine::backing::convert::testing::{convert_bytes, serve};
        }
        pub mod rt {
            pub use crate::engine::backing::rt::backing_ring;
        }
        pub mod types {
            pub use crate::engine::backing::types::{
                BackingAction, BackingControl, BackingConvertProbe, BackingConvertState, BackingDiag, BackingState, RefClockDiag, BackingStats, BackingStemInfo, BackingTransport,
                SERVO_ERR_BIN_MS, SERVO_ERR_BINS,
            };
            /// 음원 스레드 밀림 계측(P1-14d): soak 리포트가 읽는다.
            pub use crate::engine::backing::types::{FeederDiag, StallHist, STALL_BIN_EDGES_MS};
        }
    }
    pub mod cpuprof {
        pub use crate::engine::cpuprof::CpuStats;
    }
    pub mod device {
        pub use crate::engine::device::types::BACKEND_KIND_STRINGS;
        pub use crate::engine::device::{device_id, AudioBackend};
        pub mod fake {
            pub use crate::engine::device::fake::{FakeBackend, OpenGate, SourceFn};
        }
        #[cfg(feature = "backend-cpal")]
        pub mod system {
            pub use crate::engine::device::select::SystemBackend;
        }
    }
    pub mod measure {
        pub use crate::engine::measure::{EchoReport, LoopbackReport, MeasureVerdict, ECHO_UNSTABLE_SPREAD_MS};
    }
    pub mod media_port {
        pub use crate::engine::media_port::media_port;
    }
    pub mod metronome {
        pub use crate::engine::metronome::{
            measured_hidden_out_us, BeatScheduler, ClickRt, ClickShared, MetroReport, MetronomeConfig, MetronomeCtl, MetronomePlan, OutClock,
            OutputLatencySource,
        };
    }
    pub mod record {
        pub use crate::engine::record::{record_port, MarkSink, RecordAlign, RecordOptions, Recorder, TrackKind};
    }
    pub mod levels {
        pub use crate::engine::levels::MixLevels;
    }
    pub mod report {
        pub use crate::engine::report::{EngineSnapshot, EngineStats, MixTapStats, PeerStats, WorkerLockWaits};
    }
    pub mod rt {
        pub use crate::engine::rt::{
            input_ring, measure_path, output_path, InputRt, OutputRt, LOCAL_SOURCE, MAX_SOURCES, SLOT_ACTIVE, SLOT_DRAIN, SLOT_FREE,
        };
    }
    #[cfg(all(windows, feature = "backend-wasapi"))]
    pub mod wasapi {
        pub use crate::engine::wasapi::{enumerate_endpoints, probe_stream, ShareMode};
    }
    pub mod wav {
        pub use crate::engine::wav::RecordFormat;
    }
    pub mod worker {
        pub use crate::engine::worker::{BackingSyncProbe, CallbackTracker, MetronomeStageProbe, PeerSources, PeerSourcesParts, WorkerStats, Nap, FINE_POLL, POLL};
    }
}

/// 네트워크(`crate::net`)에서 테스트가 쓰는 것.
pub mod net {
    pub use crate::net::{
        clock_payload, parse_clock_payload, Net, NetOptions, PeerTableCopy, RelaySetting, SendPathDiag, AUDIO_SEQ_HANDOVER_GAP, MAX_PEERS,
    };

    pub mod connlog {
        pub use crate::net::connlog::{ConnEvent, ConnOutcome, ConnPhase};
    }
    pub mod crypto {
        pub use crate::net::crypto::KeyPair;
    }
    pub mod peer {
        pub use crate::net::peer::{
            ping_plain, Candidate, CandidateKind, LocalDescriptor, LossReport, ECHO_FLAG_REQUEST, ECHO_TAG, PING_PLAIN_MAX,
        };
    }
    pub mod relay {
        pub use crate::net::relay::TYPE_RELAY_DATA;
    }
    pub mod stun {
        pub use crate::net::stun::query_many;
    }
    pub mod txlat {
        pub use crate::net::txlat::SendQueueStats;
    }
}

/// 시스템(`crate::sys`)에서 테스트가 쓰는 것.
pub mod sys {
    pub mod cpu {
        pub use crate::sys::cpu::{cycle_pct, process_cycles, tsc_now};
    }
    pub mod prio {
        pub use crate::sys::prio::{promote_current_thread, promote_engine_thread, set_engine_promotion, set_engine_promotion_parts, set_feeder_promotion, set_tap_promotion, TapPromotion};
    }
    /// 멈춤 감지: 가짜 장치·감시 스레드가 멈춘 때를 적고 사건으로 묶는다(프로브·soak).
    pub mod stall {
        pub use crate::sys::stall::{describe, incidents, Cause, DeviceStallLog, Incident, OsGap, Side, Stall, StallKind, StallWatch, WatchReport, DEFAULT_THRESHOLD};
    }
    pub mod placement {
        pub use crate::sys::placement::test_hooks::{apply_policy_to_current_thread, current_core_kind, describe_cores, p_core_count, pin_process};
    }
}

/// 진단(`crate::diag`)에서 테스트가 쓰는 것.
pub mod diag {
    pub use crate::diag::Diagnostics;

    pub mod mask {
        pub use crate::diag::mask::pseudonymize;
    }
    /// 진단 내보내기 — 진단 보고서 도구(`band-diag-report`)의 형식 호환 시험이 실제 내보내기로 zip을 만든다(#309 M4).
    pub mod export {
        pub use crate::diag::export::{build, default_file_name, AppInfo};
    }
    pub mod timeline {
        pub use crate::diag::timeline::fixture::{set_produced, stats_with_peer};
        pub use crate::diag::timeline::to_jsonl;
    }
}

/// 앱 경계(`crate::manager`)에서 테스트가 쓰는 것.
pub mod manager {
    pub use crate::manager::EngineManager;
}
