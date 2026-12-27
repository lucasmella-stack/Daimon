#!/bin/bash
# El escritorio de Daimon (tema oscuro, íconos, letra, fondo y un dock centrado abajo). La carpeta del
# bot vive en su volumen y ahí la configuración de cada usuario le gana a la del sistema: por eso se
# copia al arrancar, UNA vez por versión. Si después alguien lo cambia a mano, se respeta.
set -u
# La versión es la huella de estos archivos: cambiar uno lo vuelve a aplicar sin acordarse de un número
# (con un número a mano, subir la imagen y olvidarlo dejaba el escritorio viejo en silencio).
VERSION=$(cat /opt/pc/escritorio/* | sha256sum | cut -c1-16)
marca="$HOME/.config/daimon-escritorio"
[ "$(cat "$marca" 2>/dev/null)" = "$VERSION" ] && exit 0

# Si algo no se copia, no se marca: el próximo arranque lo vuelve a intentar.
falla=0
xml="$HOME/.config/xfce4/xfconf/xfce-perchannel-xml"
mkdir -p "$xml"
cp /opt/pc/escritorio/*.xml "$xml/" || falla=1
# Xfce lee cada lanzador de su propia carpeta, como copia del .desktop del sistema.
rm -rf "$HOME/.config/xfce4/panel"
for par in 3:chromium 4:xfce4-terminal 5:thunar; do
  n="${par%%:*}"; app="${par#*:}"
  mkdir -p "$HOME/.config/xfce4/panel/launcher-$n"
  cp "/usr/share/applications/$app.desktop" "$HOME/.config/xfce4/panel/launcher-$n/" || falla=1
done
# En Papirus el ícono de Thunar es el del renombrado en lote: en la barra va la carpeta personal.
sed -i 's/^Icon=.*/Icon=user-home/' "$HOME/.config/xfce4/panel/launcher-5/thunar.desktop" || falla=1
cp /opt/pc/escritorio/whiskermenu-1.rc "$HOME/.config/xfce4/panel/" || falla=1
mkdir -p "$HOME/.config/gtk-3.0"
cp /opt/pc/escritorio/gtk.css "$HOME/.config/gtk-3.0/gtk.css" || falla=1
if [ "$falla" = 0 ]; then
  printf '%s\n' "$VERSION" > "$marca"
else
  echo "escritorio: no se pudo aplicar entero; se reintenta al próximo arranque" >&2
fi
