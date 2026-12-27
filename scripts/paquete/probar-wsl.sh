#!/usr/bin/env bash
# Prueba Daimon en Windows con WSL: lo instala, lo abre y deja un informe para mandar.
# El informe no lleva tu nombre, tus carpetas ni tus charlas.
#   bash probar-wsl.sh [ruta/al/daimon-amd64.deb]
set -uo pipefail

DEB_URL=https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-amd64.deb
DATOS=$HOME/.local/share/daimon-app
INFORME=$HOME/informe-daimon.txt
APP=/usr/lib/daimon

fail() { echo "$*" >&2; exit 1; }
anotar() { echo "$1: $2" | tee -a "$INFORME"; }
hay() { command -v "$1" > /dev/null 2>&1; }
puerto() { sed -n "s/^$1=\\([0-9]*\\)$/\\1/p" "$DATOS/programa/services/host/.env" 2> /dev/null | tail -1; }
preguntar() {
  local r=""
  if [ -t 0 ]; then read -rp "$2 (s/n) " r; fi
  case "$r" in [sS]*) anotar "$1" "sí" ;; [nN]*) anotar "$1" "NO" ;; *) anotar "$1" "sin contestar" ;; esac
}

[ "$(id -u)" != 0 ] || fail "Corrélo con tu usuario, sin sudo."
[ "$(dpkg --print-architecture)" = amd64 ] || fail "Hace falta una PC de 64 bits (x86)."
grep -qi microsoft /proc/version || echo "Esto no parece WSL: sigo igual."

: > "$INFORME"
echo "Informe de Daimon en WSL · $(date +%F)" | tee -a "$INFORME"
. /etc/os-release
anotar "Ubuntu" "$VERSION_ID"
anotar "Kernel" "$(uname -r)"
hay cmd.exe && anotar "Windows" "$(cd /mnt/c && cmd.exe /c ver 2> /dev/null | tr -d '\r\n')"
hay wsl.exe && anotar "WSL" "$(wsl.exe --version 2> /dev/null | tr -d '\0\r' | grep -oE '[0-9]+(\.[0-9]+)+' | head -1)"
anotar "Memoria" "$(awk '/MemTotal/ {printf "%.0f GB", $2/1048576}' /proc/meminfo)"
anotar "Procesadores" "$(nproc)"
anotar "Placa NVIDIA" "$(nvidia-smi --query-gpu=name,memory.total --format=csv,noheader 2> /dev/null | head -1 | grep . || echo no)"
anotar "Pantalla" "$([ -n "${WAYLAND_DISPLAY:-}${DISPLAY:-}" ] && echo sí || echo 'NO: actualizá WSL con «wsl --update»')"

deb=${1:-}
if [ -z "$deb" ]; then
  deb=$(mktemp -d)/daimon-amd64.deb
  echo "Bajando Daimon (180 MB)…"
  curl -fL --retry 3 -# -o "$deb" "$DEB_URL" || fail "No se pudo bajar."
fi
# apt lee el archivo con otro usuario: tiene que poder entrar a la carpeta.
chmod 755 "$(dirname "$deb")" 2> /dev/null
echo "Instalando: te va a pedir la clave de Ubuntu…"
inicio=$SECONDS
if sudo apt-get update -qq && sudo apt-get install -y "$(realpath "$deb")" > /tmp/daimon-instalar.log 2>&1; then
  anotar "Instalar" "bien, $((SECONDS - inicio)) s"
else
  anotar "Instalar" "FALLÓ: $(grep -m1 '^E:' /tmp/daimon-instalar.log)"
  fail "Mandá $INFORME y /tmp/daimon-instalar.log"
fi

nohup daimon > /tmp/daimon-abrir.log 2>&1 &
ventana=$!
inicio=$SECONDS
until p=$(puerto DAIMON_HOST_PORT) && [ -n "$p" ] && curl -s -o /dev/null -m 2 "http://127.0.0.1:$p/health"; do
  [ $((SECONDS - inicio)) -lt 90 ] || break
  sleep 1
done
sleep 5
anotar "Daimon contesta" "$([ $((SECONDS - inicio)) -lt 90 ] && echo "sí, $((SECONDS - inicio - 5)) s" || echo NO)"
anotar "La app sigue abierta" "$(kill -0 "$ventana" 2> /dev/null && echo sí || echo NO)"
anotar "Voz" "$(curl -s -m 40 -o /tmp/daimon-voz -w '%{http_code}, %{size_download} bytes' -H 'content-type: application/json' \
  -d '{"text":"Hola, soy Daimon.","voice_id":"marvin-piper"}' "http://127.0.0.1:$(puerto DAIMON_VOICE_PORT)/v1/tts/stream")"
anotar "Encierro del agente" "$(PATH=$APP/encierro:$PATH bwrap --unshare-pid --unshare-net --ro-bind / / -- true 2> /dev/null && echo sí || echo NO)"
anotar "Atajos Alt+Z/X/C" "$(grep -q 'atajos' /tmp/daimon-abrir.log && echo NO || echo 'sin error')"
anotar "Audio" "$([ -n "${PULSE_SERVER:-}" ] && echo sí || echo NO)"

echo; echo "Ahora mirá la ventana de Daimon y contestá:"
preguntar "Se ve la ventana" "¿Se abrió y se lee bien?"
preguntar "Charla" "Elegí Nube o En mi PC y escribile. ¿Te contestó?"
preguntar "Se escucha" "Tocá el parlante de una respuesta. ¿Lo escuchaste?"
preguntar "Micrófono" "Tocá el micrófono y hablale. ¿Te entendió?"
motor=$(ps -eo args= | grep '[l]lama-server' | head -1)
[ -z "$motor" ] || anotar "Modelo en la PC" "$(nvidia-smi --query-compute-apps=used_memory --format=csv,noheader 2> /dev/null | grep -q . && echo 'en la placa' || echo 'prendido')"

{ echo; echo "--- errores al abrir"; grep -iE 'error|warn|atajos|panic' /tmp/daimon-abrir.log | tail -15; } >> "$INFORME"
sed -i "s#$HOME#~#g; s#\\b$(id -un)\\b#(usuario)#g; s#\\b$(hostname)\\b#(equipo)#g" "$INFORME"
hay clip.exe && iconv -f UTF-8 -t UTF-16LE "$INFORME" | clip.exe && echo "El informe quedó copiado: pegalo en el chat."
echo "Está en $INFORME"
