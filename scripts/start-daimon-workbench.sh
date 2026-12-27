#!/usr/bin/env bash
# Linux/macOS launcher for the initial Workbench profile.
set -euo pipefail

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
host_dir="$repo_dir/services/host"
rust_dir="$repo_dir/services/host-rs"
shell_dir="$repo_dir/apps/shell"
runtime_dir="$repo_dir/.daimon-runtime"
env_file="$host_dir/.env"
mkdir -p "$runtime_dir"
started_pidfiles=()

cleanup_partial_start() {
  local pidfile pid
  for pidfile in "${started_pidfiles[@]}"; do
    [[ -f "$pidfile" ]] || continue
    pid="$(<"$pidfile")"
    if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
      kill -TERM "$pid" 2>/dev/null || true
    fi
    rm -f "$pidfile"
  done
}
trap cleanup_partial_start ERR INT TERM

if [[ ! -f "$env_file" ]]; then
  python3 "$repo_dir/scripts/setup-workbench.py" --no-prompt
fi

set -a
# setup-workbench writes simple KEY=VALUE records and mode 0600.
source "$env_file"
set +a

export DAIMON_PROFILE="${DAIMON_PROFILE:-workbench}"
export VITE_DAIMON_PROFILE="${VITE_DAIMON_PROFILE:-workbench}"
export DAIMON_HOST_BIND="${DAIMON_HOST_BIND:-127.0.0.1}"
export DAIMON_HOST_PORT="${DAIMON_HOST_PORT:-8180}"
export DAIMON_HOST_PYTHON_PORT="${DAIMON_HOST_PYTHON_PORT:-8082}"
# El preview vive hasta que lo paren: en el 5173 (default de Vite) le robaba el
# puerto a cualquier otro proyecto de la máquina (issue #265).
shell_port="${DAIMON_SHELL_PORT:-5273}"

cargo_bin="${CARGO_BIN:-$HOME/.cargo/bin/cargo}"
if [[ ! -x "$cargo_bin" ]]; then
  echo "[FAIL] cargo missing; install Rust with https://rust-lang.org/tools/install" >&2
  exit 1
fi

port_is_free() {
  python3 - "$1" <<'PY'
import socket, sys
sock = socket.socket()
sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
try:
    sock.bind(("127.0.0.1", int(sys.argv[1])))
except OSError:
    raise SystemExit(1)
finally:
    sock.close()
PY
}

start_managed() {
  local name="$1" port="$2" workdir="$3"
  local log="$runtime_dir/$name.log" pidfile="$runtime_dir/$name.pid"
  shift 3
  if ! port_is_free "$port"; then
    echo "[FAIL] $name cannot start: port $port is occupied" >&2
    exit 1
  fi
  (cd "$workdir" && exec "$@") >"$log" 2>&1 &
  local pid=$!
  printf '%s\n' "$pid" >"$pidfile"
  started_pidfiles+=("$pidfile")
  echo "[OK] $name pid=$pid port=$port"
}

wait_http() {
  local name="$1" url="$2"
  for _ in $(seq 1 80); do
    if curl -fsS --max-time 1 "$url" >/dev/null 2>&1; then
      echo "[OK] $name ready"
      return 0
    fi
    sleep 0.25
  done
  echo "[FAIL] $name did not become ready; see $runtime_dir/$name.log" >&2
  return 1
}

# Se compila si falta el binario o si su código es más nuevo: con uno viejo arrancaría el viejo sin
# que nada lo diga (la misma cuenta que hostrs_stale_source en scripts/daimon).
host_rs_stale() {
  local bin="$rust_dir/target/release/host-rs"
  [[ -x "$bin" ]] || return 0
  [[ -n "$(find "$rust_dir" -path "$rust_dir/target" -prune -o -type f \( -name '*.rs' -o -name 'Cargo.toml' -o -name 'Cargo.lock' \) \
    -newer "$bin" -print -quit 2>/dev/null)" ]]
}

if host_rs_stale; then
  (cd "$rust_dir" && "$cargo_bin" build --release)
fi

if [[ "${DAIMON_SKIP_BUILD:-0}" != "1" ]]; then
  (cd "$repo_dir" && VITE_DAIMON_PROFILE=workbench pnpm --filter @daimon/shell build)
fi

start_managed "host-python" "$DAIMON_HOST_PYTHON_PORT" "$host_dir" \
  "$host_dir/.venv/bin/python" -m daimon_host.server
wait_http "host-python" "http://127.0.0.1:$DAIMON_HOST_PYTHON_PORT/health"

start_managed "host-rs" "$DAIMON_HOST_PORT" "$rust_dir" \
  "$rust_dir/target/release/host-rs"
wait_http "host-rs" "http://127.0.0.1:$DAIMON_HOST_PORT/health"

start_managed "shell" "$shell_port" "$shell_dir" \
  node "$shell_dir/node_modules/vite/bin/vite.js" preview --host 127.0.0.1 --port "$shell_port"
wait_http "shell" "http://127.0.0.1:$shell_port/"

readiness="$(curl -fsS -H "X-Daimon-Key: $DAIMON_API_KEY" \
  "http://127.0.0.1:$DAIMON_HOST_PORT/v1/capabilities")"
python3 - "$readiness" <<'PY'
import json, sys
payload = json.loads(sys.argv[1])
release = payload.get("readiness", {})
print(f"[{'OK' if release.get('ready') else 'PENDING'}] release_ready={release.get('ready')}")
for name, ready in release.get("requirements", {}).items():
    print(f"  - {name}: {'ok' if ready else 'pending'}")
PY

echo "Daimon Workbench: http://127.0.0.1:$shell_port/"
echo "Logs/PIDs: $runtime_dir"
trap - ERR INT TERM
