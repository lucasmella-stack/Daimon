#!/bin/bash
# Primer paso, como root y con NET_ADMIN: la computadora sale a internet pero no a la red de la casa.
# Tira todo lo que va a direcciones privadas (la máquina de la persona por la puerta de Docker, la red
# local, el tailnet, la metadata de una nube) y después suelta root y todas las capacidades para
# siempre: el escritorio y lo que corra el bot no pueden deshacer estas reglas.
set -euo pipefail

iptables -P OUTPUT ACCEPT
iptables -F OUTPUT
# El puerto de depuración de Chromium (9222) sólo para la API, que corre con el grupo `pcapi`: el resto
# de la computadora (la terminal que abre el bot, cualquier programa) no puede leer las páginas por ahí,
# ni la clave que la bóveda acaba de escribir. Va antes del permiso general del loopback.
iptables -A OUTPUT -o lo -p tcp --dport 9222 -m owner ! --gid-owner pcapi -j REJECT
iptables -A OUTPUT -o lo -j ACCEPT
iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
for red in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16 127.0.0.0/8 \
           0.0.0.0/8 192.0.0.0/24 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4; do
  iptables -A OUTPUT -d "$red" -j REJECT
done
# Sin IPv6: la red de Docker no lo da, y así no queda una puerta sin reglas.
if command -v ip6tables >/dev/null && ip6tables -L OUTPUT >/dev/null 2>&1; then
  ip6tables -P OUTPUT DROP; ip6tables -A OUTPUT -o lo -j ACCEPT
fi

# La pantalla virtual necesita esta carpeta con permisos de /tmp; root la crea una vez. Al volver a
# encenderla, /tmp sigue ahí con el candado de la vez anterior y Xvfb no arrancaría: se limpia.
install -d -m 1777 /tmp/.X11-unix
rm -f /tmp/.X1-lock /tmp/.X11-unix/X1

# Los secretos pasan por el descriptor 3 y no por el entorno: el entorno inicial de un proceso se
# lee en /proc/<pid>/environ, y cualquier programa del usuario `bot` podría leerlo.
: "${VNC_PASSWORD:?falta VNC_PASSWORD}"
: "${PC_TOKEN:?falta PC_TOKEN}"
# La API arranca acá, como `bot` pero con el grupo `pcapi` (el único que pasa al 9222). El resto de la
# sesión no tiene ese grupo y no puede tomarlo: sin capacidades no se cambia de grupo. El token le
# llega por la entrada estándar, como antes.
env -u VNC_PASSWORD -u PC_TOKEN HOME=/home/bot USER=bot LOGNAME=bot DISPLAY=:1 \
  setpriv --reuid=bot --regid=pcapi --clear-groups --inh-caps=-all --bounding-set=-all --no-new-privs \
  python3 /opt/pc/api.py <<<"$PC_TOKEN" &
export PC_API_PID=$!
exec 3<<<"$VNC_PASSWORD"
exec env -u VNC_PASSWORD -u PC_TOKEN HOME=/home/bot USER=bot LOGNAME=bot \
  setpriv --reuid=bot --regid=bot --init-groups --inh-caps=-all --bounding-set=-all --no-new-privs \
  /opt/pc/arrancar.sh
