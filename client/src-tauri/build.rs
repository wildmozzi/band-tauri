fn main() {
    // 측정용 예제(`examples/level_probe_app.rs`, `level-probe` 피처 — MEASURE.md 11절)는 bin이 아니라서 tauri-build가 bin에만 넣는
    // Windows 매니페스트(공용 컨트롤 v6)를 받지 못하고, 그러면 뜨자마자 끝난다(0xC0000139). 그 예제에만 같은 매니페스트를 넣는다.
    // 피처가 꺼진 빌드(배포·기본)에서는 아무것도 하지 않는다.
    let env = |k: &str| std::env::var(k).unwrap_or_default();
    if std::env::var_os("CARGO_FEATURE_LEVEL_PROBE").is_some() && env("CARGO_CFG_TARGET_OS") == "windows" && env("CARGO_CFG_TARGET_ENV") == "msvc" {
        let manifest = std::path::Path::new(&env("CARGO_MANIFEST_DIR")).join("examples").join("level_probe_app.manifest");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg-examples=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-examples=/MANIFESTINPUT:{}", manifest.display());
    }
    tauri_build::build()
}
