# La computadora de un bot: un escritorio Linux (Xfce) que el bot opera con mouse y teclado, y que la
# persona ve y toma desde Daimon por noVNC. Basada en la idea del computer-use-demo de Anthropic,
# pero propia y chica: usuario sin sudo, sin servicios hacia afuera (los puertos se publican sólo en
# loopback), y la clave de VNC y el token de la API llegan por variables al crearla.
FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive LANG=es_AR.UTF-8 LC_ALL=es_AR.UTF-8 DISPLAY=:1 TZ=UTC

# Debian slim tira todas las traducciones al instalar: se dejan las de castellano, así el escritorio
# (menús, Thunar, la terminal) sale en el idioma de quien lo mira.
# El archivo va con zz-: dpkg lee estos filtros en orden y el include tiene que ir después del exclude.
RUN printf 'path-include /usr/share/locale/es/*\npath-include /usr/share/locale/es_AR/*\n' > /etc/dpkg/dpkg.cfg.d/zz-castellano \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      xvfb x11vnc novnc websockify \
      xfce4-session xfwm4 xfdesktop4 xfce4-panel xfce4-terminal thunar dbus-x11 \
      xfce4-whiskermenu-plugin arc-theme papirus-icon-theme fonts-inter \
      chromium xdotool scrot \
      fonts-dejavu-core fonts-noto-color-emoji locales tzdata ca-certificates \
      python3 procps tini iptables \
 && sed -i 's/^# *es_AR.UTF-8/es_AR.UTF-8/' /etc/locale.gen && locale-gen \
 && apt-get clean && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 1000 --shell /bin/bash bot \
 && groupadd --system pcapi

COPY red.sh arrancar.sh api.py secreto.py /opt/pc/
# El escritorio de Daimon: se aplica al arrancar, una vez por versión (escritorio/aplicar.sh).
COPY escritorio /opt/pc/escritorio
COPY chromium-daimon /etc/chromium.d/daimon
# Sin gestor de contraseñas: las claves viven en la bóveda de Daimon, no en la carpeta
# del bot (que entra en las copias y sobrevive a «Actualizar»).
COPY politicas/daimon.json /etc/chromium/policies/managed/daimon.json
RUN chmod 0755 /opt/pc/red.sh /opt/pc/arrancar.sh /opt/pc/escritorio/aplicar.sh \
 && ln -sf /usr/share/novnc/vnc.html /usr/share/novnc/index.html

# Arranca como root sólo para poner las reglas de red (red.sh) y enseguida pasa a `bot` sin
# capacidades. Docker le da NET_ADMIN, SETUID y SETGID y nada más (bot_computers.py).
WORKDIR /home/bot
EXPOSE 6080 8090
HEALTHCHECK --interval=20s --timeout=5s --start-period=30s --retries=3 \
  CMD python3 -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8090/health',timeout=3).status==200 else 1)"
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/pc/red.sh"]
