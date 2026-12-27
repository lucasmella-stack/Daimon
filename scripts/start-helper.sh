#!/usr/bin/env bash
# Optional Qwen helper. It has its own KV cache; no primary slots are reused.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODEL_CONFIG="${DAIMON_LOCAL_MODEL_CONFIG:-$REPO/.daimon-runtime/local-model.env}"
if [[ -f "$MODEL_CONFIG" ]]; then
  set -a
  source "$MODEL_CONFIG"
  set +a
fi
HELPER_BIN="${DAIMON_HELPER_BIN:-${DAIMON_LLAMA_BIN:-}}"
if [[ -z "$HELPER_BIN" ]]; then
  for candidate in "$(command -v llama-server 2>/dev/null || true)" \
    "$HOME/.local/src/llama.cpp/build/bin/llama-server" "$HOME/llama.cpp/build/bin/llama-server"; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then HELPER_BIN="$candidate"; break; fi
  done
fi
HELPER_GGUF="${DAIMON_HELPER_GGUF:-$HOME/models/daimon/assistants/qwen3-0.6b-q8.gguf}"
[[ -x "$HELPER_BIN" && -f "$HELPER_GGUF" ]] || { echo "Auxiliar no instalado: revisá DAIMON_HELPER_BIN y DAIMON_HELPER_GGUF" >&2; exit 1; }
exec "$HELPER_BIN" --model "$HELPER_GGUF" --alias daimon-helper \
  --host 127.0.0.1 --port "${DAIMON_HELPER_PORT:-8002}" \
  --ctx-size 8192 --threads "${DAIMON_HELPER_THREADS:-2}" --parallel 1 \
  --n-gpu-layers "${DAIMON_HELPER_GPU_LAYERS:-0}" --jinja \
  --chat-template-kwargs '{"enable_thinking":false}'
