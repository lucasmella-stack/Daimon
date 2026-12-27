#!/usr/bin/env bash
# Arma el instalador de Ubuntu: scripts/paquete/armar-deb.sh [carpeta de salida]
#
# Sale del último commit, no de lo que haya suelto en la carpeta, y se compila dentro de un Ubuntu 24.04 en
# Docker: el paquete no depende de lo que tenga instalado quien lo arma. Lo bajado y lo compilado queda en
# el volumen `daimon-paquete-cache`; la segunda vez tarda mucho menos.
set -euo pipefail
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$AQUI/../.." && pwd)"
SALIDA="$(mkdir -p "${1:-$REPO/dist-paquete}" && cd "${1:-$REPO/dist-paquete}" && pwd)"
NUCLEOS="${DAIMON_PAQUETE_NUCLEOS:-4}"
FUENTE="$(mktemp -d)"
trap 'rm -rf "$FUENTE"' EXIT

git -C "$REPO" archive HEAD | tar -x -C "$FUENTE"
chmod -R a+rX "$FUENTE"
docker build -q -t daimon-paquete "$AQUI" > /dev/null
docker run --rm --init --memory "${DAIMON_PAQUETE_MEMORIA:-8g}" --cpus "$NUCLEOS" \
  -e "NUCLEOS=$NUCLEOS" -e "COMMIT=$(git -C "$REPO" rev-parse --short HEAD)" -e "DUENO=$(id -u):$(id -g)" \
  -v "$FUENTE:/fuente:ro" -v daimon-paquete-cache:/cache -v "$SALIDA:/salida" \
  --user root daimon-paquete bash -ec '
    chown armar /cache
    setpriv --reuid armar --regid armar --init-groups env HOME=/home/armar bash /fuente/scripts/paquete/compilar.sh
    install -o "${DUENO%:*}" -g "${DUENO#*:}" -m 644 /trabajo/*.deb /salida/'
ls -lh "$SALIDA"/*.deb
