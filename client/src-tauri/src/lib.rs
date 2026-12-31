//! 앱 크레이트(엔진 R-1 ⑩-2): Tauri 진입점과 커맨드 어댑터(`commands`)만 둔다. 엔진은 `band_engine`, 결정적 코어는
//! `band_dsp`(`docs/overhaul/engine-stage5-10-scope.md` 7.2절).

pub mod commands;
// 창 바탕색을 저장된 테마로(웹뷰가 그리기 전, P2-42 ⑥)
pub mod theme;
// 프론트 계약 대조(커맨드 목록·계약 타입 필드 vs engineApi.ts·설계 문서) — 시험 전용
#[cfg(test)]
mod contract_tests;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                // 진단 내보내기(P2-5)에 담을 만큼 남긴다(기본 40KB·1개는 몇 분 분량뿐)
                .max_file_size(1_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(2))
                .build(),
        )
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(commands::EngineState::default())
        .manage(commands::DiagState::default())
        // 테마 저장 순서(#361 리뷰 L-3)
        .manage(theme::ThemeSaves::default())
        // 페이지를 다시 읽으면(F5·Ctrl+R 등) 앞 페이지의 엔진을 정지한다(`EngineState::stop_orphaned`, 발굴 3차). 콜백은 메인
        // 스레드라 정지(join·녹음 마무리)는 별도 스레드에서.
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                let engine = webview.state::<commands::EngineState>().inner().clone();
                // 세대는 지금 뜬다: 정지 스레드가 늦게 돌아도 그 사이 새 페이지가 띄운 엔진은 건드리지 않는다(#212)
                let gen = engine.reload_generation();
                // 관객 PA 설정(듣는 중 포함)은 새 페이지가 모르는 값이라 기본값으로 돌린다(P2-30, 원자값만 — 여기서 바로)
                engine.reset_pa_on_reload();
                std::thread::spawn(move || engine.stop_orphaned(gen));
            }
            // 시험 전용 끼움 자리(`level-probe` 피처 — 배포 빌드에는 없다, `commands::probe`)
            #[cfg(feature = "level-probe")]
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                commands::probe::page_loaded(webview, payload.url().as_str());
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::engine_list_devices,
            commands::engine_supported_drivers,
            commands::engine_start,
            commands::engine_stop,
            commands::engine_test_start,
            commands::engine_test_stop,
            commands::engine_add_peer,
            commands::engine_remove_peer,
            commands::engine_set_relay,
            commands::engine_set_peer_gain,
            commands::engine_set_pa_gain,
            commands::engine_set_pa_master,
            commands::engine_set_pa_monitor,
            commands::engine_reset_pa,
            commands::engine_set_input_muted,
            commands::engine_set_jitter_profile,
            commands::engine_safety_code,
            commands::engine_set_monitor,
            commands::engine_set_master_gain,
            commands::engine_set_metronome,
            commands::engine_set_metronome_gain,
            commands::engine_set_metronome_sound,
            commands::engine_set_loopback_offset,
            commands::engine_stats,
            commands::engine_subscribe_mix,
            commands::engine_unsubscribe_mix,
            commands::engine_measure_loopback,
            commands::engine_set_echo_mode,
            commands::engine_measure_echo_peer,
            commands::engine_cancel_measure,
            commands::engine_record_folder,
            commands::engine_record_pick_folder,
            commands::engine_record_start,
            commands::engine_record_stop,
            commands::engine_backing_begin,
            commands::engine_backing_load_stem,
            commands::engine_backing_commit,
            commands::engine_backing_unload,
            commands::engine_set_backing_transport,
            commands::engine_plan_backing_transport,
            commands::engine_set_backing_stems,
            commands::engine_set_backing_gain,
            commands::engine_backing_convert_begin,
            commands::engine_backing_convert_push,
            commands::engine_backing_convert_open,
            commands::engine_backing_convert_start,
            commands::engine_backing_convert_status,
            commands::engine_backing_convert_finish,
            commands::engine_backing_convert_cancel,
            commands::engine_record_set_track_names,
            commands::diag_export,
            commands::app_set_theme,
        ])
        .setup(|_app| {
            // 창은 설정(`create: false`)이 아니라 여기서 만든다 — 첫 그리기 전 바탕색을 저장된 테마로(라이트 사용자가 검은 창을, 다크가 흰 창을 한 번 보지 않게)
            theme::create_main_window(_app)?;
            // 시험 전용 끼움 자리(`level-probe` 피처 — 배포 빌드에는 없다, `commands::probe`)
            #[cfg(feature = "level-probe")]
            commands::probe::setup(_app.handle());
            // 녹음 폴더 설정(P2-4): 설정 파일 경로는 앱 설정 폴더 — AppHandle이 있어야 찾는다
            _app.manage(commands::RecordDirState::new(_app.handle()));
            // 엔진 통계 타임라인 기록(P2-5): 1초 간격, 최근 60분
            let engine = _app.state::<commands::EngineState>().manager();
            if let Err(e) = _app.state::<commands::DiagState>().spawn_recorder(engine) {
                log::warn!("진단 기록 스레드 시작 실패: {e}");
            }
            // 자동 업데이트 (P2-1): 엔드포인트·공개키는 tauri.conf.json plugins.updater, 절차는 docs/RELEASE.md
            #[cfg(desktop)]
            _app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            // ASIO Host는 여기서(백그라운드로) 미리 만들지 않는다 — band_engine::engine::device 참고.
            #[cfg(debug_assertions)]
            {
                if let Some(window) = _app.get_webview_window("main") {
                    window.open_devtools();
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Tauri 앱 초기화 실패")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // 종료 시 Bye 송신과 스레드 join
                app.state::<commands::DiagState>().shutdown();
                app.state::<commands::EngineState>().shutdown();
            }
        });
}
