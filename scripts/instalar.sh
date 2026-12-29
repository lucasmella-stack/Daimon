#!/usr/bin/env bash
# Daimon entero, instalado y andando con un comando (Linux x86_64).
#
# Desde cualquier lado (a un archivo, y no por tubería: así se puede leer antes de correrlo):
#   curl -fsSL https://raw.githubusercontent.com/lucasmella-stack/Daimon/main/scripts/instalar.sh -o instalar-daimon.sh
#   bash instalar-daimon.sh
# Y desde un clon ya bajado:  bash scripts/instalar.sh
#
# Qué hace, en orden, y cada paso se puede repetir sin romper nada:
#   1. revisa que estén las herramientas (no instala nada con sudo: dice qué falta y cómo ponerlo)
#   2. baja Daimon de GitHub a DAIMON_HOME (si se corrió sin clon)
#   3. dependencias del shell, host de Rust y host de Python
#   4. configuración local (services/host/.env: clave interna y puertos libres)
#   5. el modelo local Daimon-O (scripts/daimon-o instalar: evalúa el equipo, baja lo que falte)
#   6. la app de escritorio y su entrada en el menú
#   7. levanta todo (scripts/daimon up)
#
# La voz de Daimon baja sola lo suyo (Piper) en el primer `daimon up`. El oído y el buscador de documentos
# no se instalan: `daimon up` los levanta si ya están en la máquina y, si no, dice cuál falta.
#
# Variables:
#   DAIMON_HOME                 Dónde se clona (default: ~/daimon). Sin efecto desde un clon.
#   DAIMON_REPO                 Repo de GitHub (default: lucasmella-stack/Daimon)
#   DAIMON_REF                  Rama o etiqueta a instalar (default: main)
#   DAIMON_GITHUB_CLIENT_ID     Client ID de la OAuth App para «Continuar con GitHub» (opcional)
#   DAIMON_INSTALAR_MODELO      0 = no instala Daimon-O (default: 1)
#   DAIMON_INSTALAR_ESCRITORIO  0 = no compila la app de escritorio; queda la del navegador (default: 1)
#   DAIMON_INSTALAR_ARRANCAR    0 = no levanta los servicios al terminar (default: 1)
#   DAIMON_INSTALAR_MENU        1 = la entrada del menú pasa a esta instalación aunque ya abra otra
#   CARGO_BUILD_JOBS            Cuántos núcleos usa la compilación de Rust (default: los de cargo)

set -euo pipefail

REPO_SLUG="${DAIMON_REPO:-lucasmella-stack/Daimon}"
REF="${DAIMON_REF:-main}"
MIN_NODE=22

paso() { echo; echo "==> $*"; }
falla() { echo "ERROR: $*" >&2; exit 1; }

# Dónde está este script si se corrió desde un clon; vacío si llegó por una tubería.
clon_propio() {
  local fuente="${BASH_SOURCE[0]:-}" dir
  [[ -n "$fuente" && -f "$fuente" ]] || return 0
  dir="$(cd "$(dirname "$fuente")/.." && pwd)"
  [[ -f "$dir/scripts/daimon" && -d "$dir/services/host" ]] && echo "$dir"
  return 0
}

revisar_herramientas() {
  paso "Herramientas"
  [[ "$(uname -s)-$(uname -m)" == "Linux-x86_64" ]] || falla "por ahora sólo Linux x86_64 (en Windows: scripts/install-daimon-prod.ps1)."
  local faltan=() ayuda=()
  local -A como=(
    [git]="sudo apt install git"
    [curl]="sudo apt install curl"
    [python3]="sudo apt install python3"
    [node]="https://nodejs.org (versión $MIN_NODE o más nueva)"
    [pnpm]="npm install -g pnpm   (o: corepack enable)"
    [cargo]="curl https://sh.rustup.rs -sSf | sh"
    [uv]="curl -LsSf https://astral.sh/uv/install.sh | sh"
  )
  local herramienta
  for herramienta in git curl python3 node pnpm cargo uv; do
    command -v "$herramienta" >/dev/null 2>&1 && continue
    faltan+=("$herramienta")
    ayuda+=("  $herramienta: ${como[$herramienta]}")
  done
  if (( ${#faltan[@]} )); then
    echo "Faltan en el sistema: ${faltan[*]}" >&2
    printf '%s\n' "${ayuda[@]}" >&2
    exit 1
  fi
  python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))' \
    || falla "hace falta Python 3.11 o más nuevo (hay $(python3 -V 2>&1))."
  local node_major
  node_major="$(node -p 'process.versions.node.split(".")[0]')"
  (( node_major >= MIN_NODE )) || falla "hace falta Node $MIN_NODE o más nuevo (hay $(node -v))."
  if [[ "${DAIMON_INSTALAR_ESCRITORIO:-1}" != "0" ]]; then
    # La app de escritorio (Tauri) se enlaza contra estas bibliotecas del sistema.
    if ! command -v pkg-config >/dev/null 2>&1 || ! pkg-config --exists webkit2gtk-4.1 gtk+-3.0; then
      echo "Faltan las bibliotecas de la app de escritorio. En Ubuntu/Debian:" >&2
      echo "  sudo apt install pkg-config build-essential libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev" >&2
      echo "O instalá sin la app de escritorio: DAIMON_INSTALAR_ESCRITORIO=0" >&2
      exit 1
    fi
  fi
  if ! command -v bwrap >/dev/null 2>&1; then
    echo "  AVISO: sin bubblewrap, los comandos de un agente corren sin encierro. Se pone con: sudo apt install bubblewrap"
  elif ! bwrap --unshare-pid --unshare-net --ro-bind / / -- true 2>/dev/null; then
    echo "  AVISO: este sistema no deja encerrar los comandos de un agente, y así no corren. En Ubuntu 24.04 se habilita con:"
    echo "    sudo apt install apparmor-profiles && sudo cp /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/ && sudo systemctl reload apparmor"
  fi
  echo "  todo en su lugar"
}

# Baja el repo a DAIMON_HOME (o lo pone al día si ya es un clon limpio) y devuelve la carpeta.
bajar_repo() {
  local destino="${DAIMON_HOME:-$HOME/daimon}"
  paso "Daimon ($REPO_SLUG, $REF) en $destino" >&2
  if [[ -d "$destino/.git" ]]; then
    if [[ -n "$(git -C "$destino" status --porcelain)" ]]; then
      falla "$destino tiene cambios sin guardar: no lo toco. Guardalos o elegí otra carpeta con DAIMON_HOME."
    fi
    git -C "$destino" fetch --quiet origin "$REF" >&2
    git -C "$destino" checkout --quiet "$REF" >&2
    git -C "$destino" merge --quiet --ff-only FETCH_HEAD >&2
    echo "  ya estaba: puesto al día" >&2
  elif [[ -e "$destino" && -n "$(ls -A "$destino" 2>/dev/null)" ]]; then
    falla "$destino existe y no es un clon de Daimon. Elegí otra carpeta con DAIMON_HOME."
  elif command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    # Con sesión de gh se puede bajar aunque el repo sea privado.
    gh repo clone "$REPO_SLUG" "$destino" -- --branch "$REF" --quiet >&2
  else
    git clone --quiet --branch "$REF" "https://github.com/$REPO_SLUG.git" "$destino" >&2 \
      || falla "no pude bajar $REPO_SLUG. Si el repo es privado, entrá antes con: gh auth login"
  fi
  echo "$destino"
}

# Agrega CLAVE=valor al .env del host sólo si la clave no está: lo que ya hay es de quien lo puso.
agregar_al_env() {
  local archivo="$1" clave="$2" valor="$3"
  grep -qE "^[[:space:]]*${clave}=" "$archivo" 2>/dev/null && return 0
  printf '%s=%s\n' "$clave" "$valor" >> "$archivo"
}

instalar_dependencias() {
  local repo="$1"
  paso "Dependencias del shell"
  ( cd "$repo" && pnpm install --frozen-lockfile )
  paso "Host de Rust"
  ( cd "$repo/services/host-rs" && cargo build --release && cargo build --release -p daimon-traje )
  paso "Host de Python"
  ( cd "$repo/services/host" && uv sync --extra workbench && uv run playwright install chromium )
}

configurar() {
  local repo="$1" env_file="$1/services/host/.env" voz="$1/.daimon-runtime/voice.env"
  paso "Configuración local"
  python3 "$repo/scripts/setup-workbench.py" --no-prompt
  # La voz de Daimon es de Piper: habla en el procesador y se baja sola en el primer arranque. El motor que clona
  # voces (XTTS) pesa varios gigas y tiene su propia licencia: queda para quien lo pida (`voice:serve:cpu`).
  if [[ ! -f "$voz" ]]; then
    mkdir -p "$(dirname "$voz")"
    printf '%s\n' "# Escrito por scripts/instalar.sh: sólo la voz de Daimon, en el procesador." \
      "DAIMON_VOICE_SCRIPT=voice:serve:piper" > "$voz"
  fi
  if [[ -n "${DAIMON_GITHUB_CLIENT_ID:-}" ]]; then
    agregar_al_env "$env_file" DAIMON_GITHUB_CLIENT_ID "$DAIMON_GITHUB_CLIENT_ID"
    echo "[OK] cuenta de GitHub: Client ID anotado"
  else
    echo "[OK] se entra sin cuenta (la de GitHub es opcional: DAIMON_GITHUB_CLIENT_ID)"
  fi
}

instalar_modelo() {
  local repo="$1" env_file="$1/services/host/.env"
  if [[ "${DAIMON_INSTALAR_MODELO:-1}" == "0" ]]; then
    paso "Modelo local: omitido (DAIMON_INSTALAR_MODELO=0)"
    return 0
  fi
  paso "Modelo local (Daimon-O)"
  if ! bash "$repo/scripts/daimon-o" instalar; then
    echo "AVISO: Daimon-O no quedó instalado en este equipo. Daimon anda igual con un modelo de la nube;"
    echo "       desde la app (Cerebro → Modelos) se puede bajar el que el equipo sí aguante."
    return 0
  fi
  # Con esto `daimon up` levanta las dos puertas de Daimon-O y el host conversa con la charla.
  agregar_al_env "$env_file" DAIMON_LOCAL_NUCLEO 1
}

instalar_escritorio() {
  local repo="$1"
  if [[ "${DAIMON_INSTALAR_ESCRITORIO:-1}" == "0" ]]; then
    paso "App de escritorio: omitida (DAIMON_INSTALAR_ESCRITORIO=0); se compila la del navegador"
    ( cd "$repo" && pnpm --filter @daimon/shell build )
    return 0
  fi
  paso "App de escritorio"
  # La compilación deja gigas de temporales: en disco, no en /tmp (que suele ser memoria).
  local temporales="${TMPDIR:-$HOME/.cache/daimon/tmp}"
  mkdir -p "$temporales"
  ( cd "$repo" && TMPDIR="$temporales" pnpm --filter @daimon/desktop build --bundles deb )
  local binario="$repo/apps/desktop/src-tauri/target/release/daimon-desktop"
  [[ -x "$binario" && "$binario" -nt "$repo/apps/shell/dist/index.html" ]] \
    || falla "la app de escritorio no quedó compilada (o quedó más vieja que el shell): $binario"
  poner_en_el_menu "$repo"
}

# La entrada del menú es una sola por usuario. Si ya abre otra instalación de Daimon que sigue en
# el disco, no se cambia: quien tiene dos elige cuál abre el menú (la corrida del 25/11 se la cambió
# a quien sólo quería probar el instalador).
poner_en_el_menu() {
  local repo="$1" entrada="$HOME/.local/share/applications/daimon.desktop" lanzador otra
  if [[ -f "$entrada" && "${DAIMON_INSTALAR_MENU:-}" != "1" ]]; then
    lanzador="$(grep -m1 '^Exec=' "$entrada" | grep -oE '"[^"]*/scripts/desktop/launch-workbench\.sh"' | tr -d '"' || true)"
    otra="${lanzador%/scripts/desktop/launch-workbench.sh}"
    if [[ -n "$lanzador" && "$otra" != "$repo" && -f "$lanzador" ]]; then
      echo "  El menú ya abre el Daimon de $otra: no lo cambio."
      echo "  Para que abra este: bash $repo/scripts/desktop/install-desktop-entry.sh"
      return 0
    fi
  fi
  bash "$repo/scripts/desktop/install-desktop-entry.sh"
}

arrancar() {
  local repo="$1" registro="$1/.daimon-runtime/run/instalar-up.log"
  if [[ "${DAIMON_INSTALAR_ARRANCAR:-1}" == "0" ]]; then
    paso "Listo. Para prenderlo: $repo/scripts/daimon up"
    return 0
  fi
  mkdir -p "$(dirname "$registro")"
  # Antes de levantar nada: si ya corre otro Daimon (otra carpeta), este no comparte sus puertos y
  # levantarlo a medias dejaría dos hosts vivos. `status` sabe reconocerlo y nombrar su carpeta.
  local vecino
  vecino="$(bash "$repo/scripts/daimon" status 2>/dev/null | grep -oE 'lo ocupa otro Daimon \(PID [0-9]+, en [^)]+\)' | head -1 | sed -E 's/.*, en ([^)]+)\)/\1/' || true)"
  if [[ -n "$vecino" ]]; then
    paso "Daimon quedó instalado en $repo, pero no lo levanté: ya hay otro Daimon corriendo desde $vecino."
    echo "  Para pasar a este:  $vecino/scripts/daimon down  &&  $repo/scripts/daimon up"
    echo "  Los chats, proyectos y bots son los mismos en las dos: viven en la carpeta de datos del usuario."
    return 0
  fi
  paso "Levantando Daimon"
  # A un archivo y no a una tubería: los servicios heredarían la tubería y este script no terminaría nunca.
  bash "$repo/scripts/daimon" up > "$registro" 2>&1 || true
  cat "$registro"
  echo
  # `up` sale mal si falta cualquier servicio, también la voz, el oído o el buscador de documentos,
  # que este instalador no pone. Acá sólo cuenta lo que instaló: los dos hosts, la app y el modelo.
  local esenciales="hostrs,host,shell"
  grep -qE '^[[:space:]]*DAIMON_LOCAL_NUCLEO=1' "$repo/services/host/.env" 2>/dev/null && esenciales="llm,nucleo,$esenciales"
  if ! DAIMON_SERVICES="$esenciales" bash "$repo/scripts/daimon" status > /dev/null 2>&1; then
    echo "Daimon quedó instalado, pero no levantó entero (arriba dice qué servicio falta)."
    echo "  Estado: $repo/scripts/daimon status    Registros: $repo/scripts/daimon logs <servicio>"
    return 1
  fi
  local donde="desde el menú de aplicaciones"
  [[ "${DAIMON_INSTALAR_ESCRITORIO:-1}" != "0" ]] || donde="en http://localhost:${DAIMON_SHELL_PORT:-5273}"
  echo "Listo: Daimon está instalado y andando. Abrilo $donde."
  if [[ "$esenciales" != llm,* ]] && ! grep -qE '^[[:space:]]*DAIMON_CLOUD_API_KEY=.' "$repo/services/host/.env" 2>/dev/null; then
    echo "  Sin modelo local: para que te conteste, conectá uno de la nube en Cerebro → Modelos."
  fi
  if grep -q '✗' "$registro"; then
    echo "  Los servicios marcados con ✗ son opcionales y no los instala este comando (ver el README)."
  fi
}

main() {
  local repo
  repo="$(clon_propio)"
  revisar_herramientas
  if [[ -z "$repo" ]]; then
    repo="$(bajar_repo)"
    # Lo que sigue lo hace el instalador del clon: es el de la versión que se bajó.
    # En una terminal sigue pudiendo preguntar (sin placa, si querés el modelo igual); por tubería no.
    if [[ -t 0 ]]; then exec bash "$repo/scripts/instalar.sh"; fi
    exec bash "$repo/scripts/instalar.sh" < /dev/null
  fi
  instalar_dependencias "$repo"
  configurar "$repo"
  instalar_modelo "$repo"
  instalar_escritorio "$repo"
  arrancar "$repo"
}

# Sólo si se ejecuta (o llega por una tubería); con `source` quedan las funciones para probarlas.
if [[ -z "${BASH_SOURCE[0]:-}" || "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
