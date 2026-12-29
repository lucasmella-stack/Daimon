#!/usr/bin/env bash
# Pone Daimon en el Ubuntu de WSL. Lo manda wsl.ps1 por la entrada, como administrador:
#   bash -s -- <usuario> <dirección de los archivos de la versión, o un .deb> <es|en>
# Sale con 10 si tuvo que crear al usuario: ese Ubuntu es nuevo y hay que apagarlo para que lo tome.
# Si falla, el motivo queda en /var/tmp/daimon-wsl.txt y lo muestra wsl.ps1.
set -euo pipefail

motivo=/var/tmp/daimon-wsl.txt
decir() { if [ "$idioma" = es ]; then echo "  $1"; else echo "  $2"; fi; }
fallar() { decir "$1" "$2" >> "$motivo"; exit 1; }

# Corre algo largo sin mostrarlo: un punto cada tanto, y si falla, guarda el final de lo que dijo.
callado() {
  "$@" > "$carpeta/salida" 2>&1 &
  local trabajo=$!
  printf '  '
  while kill -0 "$trabajo" 2> /dev/null; do printf .; sleep 2; done
  echo
  wait "$trabajo" || { tail -15 "$carpeta/salida" >> "$motivo"; return 1; }
}

# Un Ubuntu recién prendido se actualiza solo y tiene tomado apt: se lo espera.
apt_libre() {
  for _ in $(seq 60); do
    LC_ALL=C apt-get -o DPkg::Lock::Timeout=300 "$@" > "$carpeta/apt" 2>&1 && return 0
    grep -q 'Could not get lock' "$carpeta/apt" || break
    sleep 5
  done
  cat "$carpeta/apt"
  return 1
}

principal() {
  local usuario="$1" origen="$2" nuevo=0
  idioma="$3"
  export DEBIAN_FRONTEND=noninteractive
  rm -f "$motivo"
  carpeta="$(mktemp -d)"
  trap 'rm -rf "$carpeta"' EXIT
  chmod 755 "$carpeta" # apt lee el archivo con otro usuario

  if ! id "$usuario" > /dev/null 2>&1; then
    useradd --create-home --shell /bin/bash --groups adm,cdrom,sudo,dip,plugdev "$usuario"
    grep -qs '^\[user\]' /etc/wsl.conf || printf '\n[user]\ndefault=%s\n' "$usuario" >> /etc/wsl.conf
    nuevo=1
  fi

  if [ -f "$origen" ]; then
    cp "$origen" "$carpeta/daimon-amd64.deb"
  else
    decir "Bajándolo: son unos 190 MB…" "Downloading it: about 190 MB…"
    curl -fL --retry 5 --retry-all-errors -# -o "$carpeta/daimon-amd64.deb" "$origen/daimon-amd64.deb" \
      && curl -fsSL --retry 5 --retry-all-errors -o "$carpeta/SHA256SUMS" "$origen/SHA256SUMS" \
      || fallar "Ubuntu no llega a internet. Si usás una VPN, apagala y probá de nuevo." "Ubuntu can't reach the internet. If you use a VPN, turn it off and try again."
    (cd "$carpeta" && grep ' daimon-amd64.deb$' SHA256SUMS | sha256sum --check --status) \
      || fallar "El archivo bajó mal. Probá de nuevo." "The download is damaged. Try again."
  fi
  decir "Instalándolo: un par de minutos…" "Installing it: a couple of minutes…"
  callado apt_libre update || fallar "Ubuntu no pudo leer sus paquetes." "Ubuntu could not read its packages."
  callado apt_libre install -y "$carpeta/daimon-amd64.deb" || fallar "La instalación falló." "The installation failed."
  [ "$nuevo" = 0 ] || exit 10
}

# Adentro de una función: bash lee este archivo entero antes de que curl o apt puedan comerse lo que falta.
principal "$@" < /dev/null
