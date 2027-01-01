# 바쁜 PC 흉내의 배경 작업 하나(`app-level-gap.mjs --bg "powershell -NoProfile -ExecutionPolicy Bypass -File scripts/probe-stall/bg-cargo-check.ps1"`):
# band-dsp의 고친 시각만 바꿔(내용은 그대로) 워크스페이스를 다시 `cargo check`한다. 스크립트가 끝날 때마다 다시 돌린다.
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
(Get-Item (Join-Path $root 'client/src-tauri/crates/band-dsp/src/lib.rs')).LastWriteTime = Get-Date
Set-Location (Join-Path $root 'client/src-tauri')
cargo check -j 6 --all-targets
