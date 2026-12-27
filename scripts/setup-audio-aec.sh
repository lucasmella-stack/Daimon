#!/usr/bin/env bash
# Cancelación de eco del sistema para Daimon (WebRTC AEC de PipeWire).
#
# Para qué: la cancelación de eco del navegador NO puede quitar la voz de
# Daimon del micrófono — ese audio se arma a mano con Web Audio y para el
# navegador no existe (límite conocido de los asistentes de voz en la web).
# Ésta corre en el servidor de audio y usa lo que realmente sale por los
# parlantes como referencia, así el micrófono entrega la sala SIN Daimon. Eso
# es lo que habilita interrumpirlo mientras habla, como en los asistentes de
# voz avanzados.
#
# Qué NO toca: el dispositivo por defecto. Aparece una fuente extra —
# "Daimon (mic sin eco)" — que sólo elige Daimon, por nombre. El resto del
# sistema sigue con el micrófono de siempre.
#
#   scripts/setup-audio-aec.sh            instala y reinicia PipeWire
#   scripts/setup-audio-aec.sh --status   muestra si está activa
#   scripts/setup-audio-aec.sh --remove   la saca y deja todo como estaba
set -uo pipefail

CONF_DIR="$HOME/.config/pipewire/pipewire.conf.d"
CONF="$CONF_DIR/99-daimon-echo-cancel.conf"
MODULE="/usr/lib/x86_64-linux-gnu/pipewire-0.3/libpipewire-module-echo-cancel.so"

restart_pipewire() {
  systemctl --user restart pipewire pipewire-pulse wireplumber
  sleep 3
}

show_status() {
  if pactl list short sources 2>/dev/null | grep -q daimon_aec_source; then
    echo "  ✓ cancelación de eco activa (fuente: daimon_aec_source)"
    echo "    micrófono por defecto del sistema: $(pactl get-default-source 2>/dev/null)"
    return 0
  fi
  echo "  ✗ cancelación de eco NO activa — el chat de voz funciona por turnos"
  return 1
}

case "${1:-install}" in
  --status)
    show_status ;;

  --remove)
    rm -f "$CONF"
    echo "  config borrada; reiniciando PipeWire…"
    restart_pipewire
    show_status || true ;;

  install)
    if [ ! -f "$MODULE" ]; then
      echo "  falta $MODULE — instalá pipewire-audio (o el paquete equivalente)" >&2
      exit 1
    fi
    mkdir -p "$CONF_DIR"
    cat > "$CONF" <<'PWCONF'
# Cancelación de eco para Daimon. La instala scripts/setup-audio-aec.sh.
#
# `monitor.mode = true` toma la referencia del monitor de la salida real, así
# NO hay que enrutar la reproducción por un sink virtual: el audio del sistema
# sigue igual para todas las demás apps.
context.modules = [
  { name = libpipewire-module-echo-cancel
    args = {
      monitor.mode = true
      capture.props = {
        node.name = "daimon_aec_capture"
        node.passive = true
      }
      source.props = {
        node.name = "daimon_aec_source"
        node.description = "Daimon (mic sin eco)"
      }
      playback.props = {
        node.name = "daimon_aec_playback"
        node.passive = true
      }
      sink.props = {
        node.name = "daimon_aec_sink"
        node.description = "Daimon (referencia de eco)"
      }
      aec.args = {
        # AGC APAGADO a propósito: sube el piso de ruido en las pausas hasta un
        # nivel fijo (medido: RMS 0,12 constante, diez veces el umbral de voz
        # de la app), y entonces el detector de silencio no corta NUNCA — las
        # frases se cortaban por el tope duro de 10s, una tras otra.
        webrtc.gain_control = false
        webrtc.noise_suppression = true
        # Paso-alto: el micrófono interno entrega un zumbido de baja
        # frecuencia enorme (medido: RMS 0,86 en una sala en silencio,
        # casi fondo de escala). Sin filtrarlo, el detector de voz de la
        # app ve ese piso como habla permanente.
        webrtc.high_pass_filter = true
        webrtc.echo_canceller = true
      }
    }
  }
]
PWCONF
    echo "  config escrita en $CONF; reiniciando PipeWire…"
    restart_pipewire
    show_status ;;

  *)
    echo "uso: scripts/setup-audio-aec.sh [install|--status|--remove]" >&2
    exit 2 ;;
esac
