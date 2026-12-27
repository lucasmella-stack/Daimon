#!/usr/bin/env bash
# Deja Daimon en el menú de aplicaciones (y anclable al dock) SIN sudo:
# un `.desktop` de usuario en ~/.local/share/applications más el icono en el
# tema de iconos del usuario. Apunta al binario compilado del repo, así lo que
# se abre desde el menú es lo mismo que recompilás acá.
#
#   scripts/desktop/install-desktop-entry.sh            # apunta al build release
#   scripts/desktop/install-desktop-entry.sh --remove
#
# Para congelar una versión instalable de verdad está el .deb que genera
# `tauri build`; esto es para el ciclo de trabajo.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BIN="${DAIMON_DESKTOP_BIN:-$REPO/apps/desktop/src-tauri/target/release/daimon-desktop}"
APPS="$HOME/.local/share/applications"
ICONS="$HOME/.local/share/icons/hicolor"
ENTRY="$APPS/daimon.desktop"

if [[ "${1:-}" == "--remove" ]]; then
  rm -f "$ENTRY" "$ICONS"/*/apps/daimon.png
  update-desktop-database "$APPS" 2>/dev/null || true
  gtk-update-icon-cache -f -t "$ICONS" 2>/dev/null || true
  echo "entrada quitada"; exit 0
fi

[[ -x "$BIN" ]] || { echo "No existe el binario: $BIN" >&2; echo "Compilá con: cd apps/desktop && npx tauri build" >&2; exit 1; }

# Un tema de iconos de usuario SIN index.theme es inválido: gtk-update-icon-cache
# falla en silencio y `Icon=daimon` no resuelve (la app sale con el icono
# genérico). Se copia el del tema del sistema si está, o se escribe uno mínimo.
mkdir -p "$ICONS"
if [[ ! -f "$ICONS/index.theme" ]]; then
  if [[ -f /usr/share/icons/hicolor/index.theme ]]; then
    cp /usr/share/icons/hicolor/index.theme "$ICONS/index.theme"
  else
    cat > "$ICONS/index.theme" <<'THEME'
[Icon Theme]
Name=Hicolor
Comment=Fallback icon theme
Directories=32x32/apps,64x64/apps,128x128/apps,512x512/apps

[32x32/apps]
Size=32
Context=Applications
Type=Threshold

[64x64/apps]
Size=64
Context=Applications
Type=Threshold

[128x128/apps]
Size=128
Context=Applications
Type=Threshold

[512x512/apps]
Size=512
Context=Applications
Type=Threshold
THEME
  fi
fi

# Iconos en los tamaños que GNOME busca; el .desktop referencia el NOMBRE
# ("daimon"), no una ruta, que es lo que hace que el dock lo encuentre.
for size in 32 64 128; do
  src="$REPO/apps/desktop/src-tauri/icons/${size}x${size}.png"
  [[ -f "$src" ]] || continue
  install -Dm644 "$src" "$ICONS/${size}x${size}/apps/daimon.png"
done
install -Dm644 "$REPO/apps/desktop/src-tauri/icons/icon.png" "$ICONS/512x512/apps/daimon.png"

mkdir -p "$APPS"
cat > "$ENTRY" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Daimon
GenericName=Asistente local
Comment=Tu daimon, corriendo entero en tu máquina
Exec=env DAIMON_DESKTOP_BIN="$BIN" "$REPO/scripts/desktop/launch-workbench.sh" %U
Icon=daimon
Terminal=false
Categories=Utility;
Keywords=daimon;asistente;ia;local;
StartupNotify=true
StartupWMClass=daimon-desktop
Actions=Summon;

[Desktop Action Summon]
Name=Llamar a Daimon
Exec=env DAIMON_DESKTOP_BIN="$BIN" "$REPO/scripts/desktop/launch-workbench.sh" --summon
DESKTOP

update-desktop-database "$APPS" 2>/dev/null || true
gtk-update-icon-cache -f -t "$ICONS" 2>/dev/null || true
echo "listo: Daimon está en el menú de aplicaciones."
echo "  binario: $BIN"
echo "  entrada: $ENTRY"
echo "  Para anclarlo: abrilo, click derecho en el dock -> 'Añadir a favoritos'."
