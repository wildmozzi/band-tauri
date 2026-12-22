// 릴리스 빌드에서 콘솔 창 숨김
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // 올릴 파일 변환 작업자(P2-38 C1b): 엔진이 이 실행 파일을 이 인자로 다시 띄운다. 창·Tauri 없이 표준 입출력만 쓰고 끝난다 —
    // 해독기가 panic(릴리스는 abort)해도 이 자식만 죽는다(`band_engine::engine::backing::convert::worker` 머리 주석).
    if std::env::args_os().nth(1).is_some_and(|a| a == band_engine::manager::CONVERT_WORKER_ARG) {
        std::process::exit(band_engine::manager::convert_worker_main());
    }
    band_lib::run();
}
