#!/usr/bin/env bash
# Installed development entry: bring up the local host before it is needed.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RUN="${DAIMON_RUN_DIR:-$REPO/.daimon-runtime/run}"
BIN="${DAIMON_DESKTOP_BIN:-$REPO/apps/desktop/src-tauri/target/release/daimon-desktop}"
[[ -x "$BIN" ]] || { echo "Falta compilar Daimon Desktop: $BIN" >&2; exit 1; }
mkdir -p "$RUN"
# `-o`: los servicios que deja `daimon up` no heredan el candado. Con él, si uno se caía, volver a
# abrir la ventana no lo levantaba mientras viviera cualquiera de los otros.
nohup flock -n -o "$RUN/desktop-start.lock" bash "$REPO/scripts/daimon" up \
  > "$RUN/desktop-start.log" 2>&1 < /dev/null &
exec "$BIN" "$@"
