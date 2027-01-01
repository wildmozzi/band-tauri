#!/usr/bin/env bash
# usage: drive.sh <condition> <firstPair> <lastPair>
# 짝마다 옛·새 실행 파일을 번갈아(홀수 짝 옛→새, 짝수 짝 새→옛) 120초씩 돌린다.
set -u
COND="$1"; FROM="$2"; TO="$3"
ROOT="$(git rev-parse --show-toplevel)"
OUT="${OUT:?결과 폴더}"
TOLD="${TOLD:?옛 실행 파일 폴더(…/release/examples)}"
TNEW="${TNEW:?새 실행 파일 폴더(…/release/examples)}"
cd "$ROOT" || exit 1
one() { # binary pair
  local b="$1" p="$2" t
  if [ "$b" = old ]; then t="$TOLD"; else t="$TNEW"; fi
  local dir="$OUT/$COND/p$(printf %02d "$p")-$b"
  if [ -f "$dir/runs.jsonl" ]; then echo "skip $dir"; return; fi
  echo "[$(date +%H:%M:%S)] $COND pair $p $b"
  node scripts/app-level-gap.mjs --rounds 1 --seconds 120 --conditions "$COND" \
    --app-exe "$t/level_probe_app.exe" --peers-exe "$t/app_mesh_peers.exe" --out "$dir" > "$dir.log" 2>&1 || echo "  FAILED (see $dir.log)"
}
mkdir -p "$OUT/$COND"
for p in $(seq "$FROM" "$TO"); do
  if [ $((p % 2)) -eq 1 ]; then one old "$p"; one new "$p"; else one new "$p"; one old "$p"; fi
done
echo "[$(date +%H:%M:%S)] done $COND $FROM..$TO"
