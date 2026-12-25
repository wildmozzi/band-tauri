//! 진단 zip → 결과표(GOAL-COVERAGE 후보 ②·③). 사람이 보낸 "진단 내보내기" zip으로 GOAL 판정에 필요한 숫자를 뽑는다.
//!
//! ```text
//! cd client/src-tauri
//! cargo run -p band-diag-report --example diag_report -- <진단.zip> [...]          # Markdown 표
//! cargo run -p band-diag-report --example diag_report -- --json <진단.zip> [...]   # 같은 값을 JSON으로
//! cargo run -p band-diag-report --example diag_report -- --pair <기준.zip> <따르는쪽.zip> [...]  # 같은 합주의 zip을 합친 음원 판정
//! ```
//!
//! `--pair`: 한 합주에서 모은 zip(기준 연주자 + 따르는 쪽 모두)을 함께 준다. 따르는 쪽 세션마다 그 `refPeer`의 zip을 짝지어 기준
//! 피어·타임라인·다시 맞춤 시각을 맞춰 보고 음원 정렬 판정을 한 줄씩, 전체 판정을 한 줄 낸 뒤 보통 보고서를 잇는다. 다른 합주의
//! zip이 섞이면 오류로 거절한다(`band_diag_report::run_paired`).
//!
//! zip마다 세션 요약(앱 버전·시각·길이·백엔드·드라이버·프리셋·프레임·코어 배치·xrun 증가 시점), 피어별 표(bufferMs 중앙/p95/최대,
//! ±3ms 밖 1분+ 구간, 은닉 %(방식별), 손실 %, 손실 모양, 경로, RTT, 연결·첫 소리), 연결 기록, GOAL 1·2절 판정표를 내고, 끝에 모든
//! zip의 연결 성공률 집계와 3절 판정을 낸다. 계산·기준값은 이 크레이트 `src/`(기준은 `goal`, GOAL.md 절 번호 주석).
//! 장치를 열지 않는다.

use band_diag_report as report;

const USAGE: &str = "사용법: cargo run -p band-diag-report --example diag_report -- [--json] [--pair] <진단.zip> [...]";

fn main() {
    let mut json = false;
    let mut pair = false;
    let mut paths = Vec::new();
    for a in std::env::args().skip(1) {
        match a.as_str() {
            "--json" => json = true,
            "--pair" => pair = true,
            "-h" | "--help" => {
                println!("{USAGE}");
                return;
            }
            _ => paths.push(a),
        }
    }
    if paths.is_empty() {
        eprintln!("{USAGE}");
        std::process::exit(2);
    }
    let out = if pair { report::run_paired(&paths, json) } else { report::run(&paths, json) };
    match out {
        Ok(out) => print!("{out}"),
        Err(e) => {
            eprintln!("오류: {e}");
            std::process::exit(1);
        }
    }
}
