#!/usr/bin/env bash
# Revisión exploratoria de la app con e2e y DeepSeek Flash, contra un Daimon aislado en :8190.
# Aislado de verdad: el agente toca lo que ve. Pide Node 22.22.3+ o 24.8+.
#   ./e2e-agente/revisar.sh [zona ...]
# Una tanda por zona, una detrás de otra. Los hallazgos quedan en .e2e/revision/<zona>/ y no imprime claves.
set -uo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cache/daimon/node24/bin:$PATH"
# La clave de la conexión DeepSeek de Daimon, si no vino en el entorno. No se imprime.
: "${DEEPSEEK_API_KEY:=$(python3 -I -c "
import json, os
base = os.path.expanduser('~/.config/daimon/')
ids = [c['id'] for c in json.load(open(base + 'provider-connections.json'))['connections'] if c['provider'] == 'deepseek']
print(json.load(open(base + 'provider-connection-secrets.json'))['api_keys'][ids[0]])")}"
export DEEPSEEK_API_KEY

zonas=(
  "chat|Usá el chat como en un día normal: mensajes cortos y largos, varias vueltas, cortar una respuesta, reintentar, editar, copiar, adjuntar una imagen de prueba si se puede. Reportá lo que no ande."
  "recientes|Probá las conversaciones: crear varias, cambiar entre ellas, renombrar, buscar, borrar una creada por vos, recargar la página y ver si todo sigue igual."
  "ajustes|Recorré Ajustes paso por paso: identidad, voz, modelos, aspecto y temas. Cambiá valores, recargá y mirá si quedan. Mirá la legibilidad en tema claro y oscuro."
  "navegacion|Recorré toda la barra lateral y cada sección de la app. Abrí y cerrá paneles, achicá y agrandá lo que se pueda. Reportá pantallas vacías, botones muertos, errores y textos cortados."
  "modelos|Revisá Cerebro → Modelos: los modelos locales, los proveedores, los motores de voz, transcripción y visión, y el Equipo. Mirá si lo que muestra tiene sentido y si los controles responden, sin borrar nada ni conectar cuentas."
  "codigo|Mirá la sección Código sólo por fuera: pestañas, paneles, menús y selectores. No lances ninguna corrida, no mandes tareas y no abras terminales."
  "documentos|Probá la parte de documentos y conocimiento si está: lo que se ve sin subir nada, los estados vacíos y los mensajes de error."
)
for zona in "${zonas[@]}"; do
  nombre="${zona%%|*}"; meta="${zona#*|}"
  [[ $# -gt 0 && " $* " != *" $nombre "* ]] && continue
  echo; echo "=================== $nombre ==================="
  npx --no-install e2e explore "$meta" --max-steps 12 --timeout 900000 --output ".e2e/revision/$nombre"
done
echo; echo "Terminó. Hallazgos en apps/shell/.e2e/revision/"
