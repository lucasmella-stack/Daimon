#!/bin/bash
# Arranca la pantalla virtual, el escritorio, VNC (sólo dentro del contenedor), noVNC y la API.
# Si cualquiera se cae, sale con error y Docker la reinicia (restart unless-stopped).
set -u
# Los secretos llegan por el descriptor 3 (red.sh), nunca por el entorno.
read -r VNC_CLAVE <&3; exec 3<&-
[ -n "$VNC_CLAVE" ] && [ -n "${PC_API_PID:-}" ] || { echo "faltan la clave o la API" >&2; exit 1; }
ANCHO="${PC_ANCHO:-1280}"; ALTO="${PC_ALTO:-800}"

mkdir -p "$HOME/.vnc"
# Con printf (no aparece en la lista de procesos) a un archivo que x11vnc lee y borra (`rm:`).
( umask 077; printf '%s\n' "$VNC_CLAVE" > "$HOME/.vnc/clave" )
unset VNC_CLAVE

Xvfb :1 -screen 0 "${ANCHO}x${ALTO}x24" -nolisten tcp &
for _ in $(seq 1 50); do [ -e /tmp/.X11-unix/X1 ] && break; sleep 0.1; done

/opt/pc/escritorio/aplicar.sh
dbus-launch --exit-with-session startxfce4 >/tmp/xfce.log 2>&1 &
# VNC escucha sólo en loopback del contenedor: desde afuera se entra por noVNC, con clave.
x11vnc -display :1 -passwdfile "rm:$HOME/.vnc/clave" -localhost -forever -shared -rfbport 5900 -quiet -noxdamage >/tmp/x11vnc.log 2>&1 &
websockify --web /usr/share/novnc 0.0.0.0:6080 127.0.0.1:5900 >/tmp/websockify.log 2>&1 &
# La API la arrancó red.sh con su propio grupo; si se cae, la computadora se reinicia como con el resto.
( while kill -0 "$PC_API_PID" 2>/dev/null; do sleep 2; done ) &

wait -n
echo "un proceso de la computadora se cayó: reinicio" >&2
exit 1
