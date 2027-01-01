#!/usr/bin/env bash
# usage: OUT=<결과 폴더> BIN=<바꾼 판 실행 파일 폴더> BIN_BEFORE=<바꾸기 전(develop 화면) 실행 파일 폴더> drive.sh <묶음 이름> <첫 라운드> <끝 라운드> <팔 목록> [대조 팔] [대조 주기]
#   팔 목록 = "이름=조건[@before],…"(@before = 바꾸기 전 실행 파일로) — 라운드마다 순서를 한 칸씩 돌린다(둘이면 ABBA…: 홀수 라운드 A→B, 짝수 라운드 B→A).
#   대조 팔 = "이름=조건" — 대조 주기(기본 4) 라운드마다 한 번, 그 라운드의 끝에.
# 실행 하나 = app-level-gap.mjs --rounds 1 --seconds 120. 끝난 실행은 건너뛴다(다시 돌려 이어 갈 수 있다).
set -u
SET="$1"; FROM="$2"; TO="$3"; ARMS="$4"; CTRL="${5:-}"; EVERY="${6:-4}"
ROOT="$(git rev-parse --show-toplevel)"
OUT="${OUT:?결과 폴더}"
BIN="${BIN:?실행 파일 폴더(…/release/examples)}"
SECONDS_RUN="${SECONDS_RUN:-120}"
STUCK_MS="${STUCK_MS:-200}"
cd "$ROOT" || exit 1
IFS=',' read -r -a ARM <<< "$ARMS"
N=${#ARM[@]}
one() { # 이름=조건 라운드
  local name="${1%%=*}" cond="${1#*=}" r="$2" bin="$BIN"
  if [ "${cond%@before}" != "$cond" ]; then cond="${cond%@before}"; bin="${BIN_BEFORE:?바꾸기 전 실행 파일 폴더}"; fi
  local dir="$OUT/$SET/r$(printf %02d "$r")-$name"
  if [ -f "$dir/runs.jsonl" ]; then echo "skip $dir"; return; fi
  echo "[$(date +%H:%M:%S)] $SET round $r $name ($cond)"
  node scripts/app-level-gap.mjs --rounds 1 --seconds "$SECONDS_RUN" --stuck-ms "$STUCK_MS" --conditions "$cond" \
    --app-exe "$bin/level_probe_app.exe" --peers-exe "$bin/app_mesh_peers.exe" --out "$dir" > "$dir.log" 2>&1 || echo "  FAILED (see $dir.log)"
}
mkdir -p "$OUT/$SET"
for r in $(seq "$FROM" "$TO"); do
  for i in $(seq 0 $((N - 1))); do one "${ARM[$(((i + r - 1) % N))]}" "$r"; done
  if [ -n "$CTRL" ] && [ $((r % EVERY)) -eq 0 ]; then one "$CTRL" "$r"; fi
done
echo "[$(date +%H:%M:%S)] done $SET $FROM..$TO"
