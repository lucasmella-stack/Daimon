#!/usr/bin/env bash
# Instalador one-shot del stack daimon (día 1 — solo daimon-core).
# Crecerá conforme se sumen los demás engines.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

echo "==> Instalando daimon-core (engines/core)…"
cd engines/core
uv sync --extra dev
echo
echo "==> Listo. Probá:"
echo "    cd $REPO_ROOT/engines/core"
echo "    uv run daimon doctor"
echo "    uv run daimon chat"
