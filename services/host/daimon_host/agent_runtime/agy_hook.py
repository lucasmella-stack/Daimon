"""El gancho que encierra la consola de Gemini (Antigravity CLI, `agy`): cambia cada comando.

`agy` lo llama antes de cada `run_command` (`PreToolUse`, lo instala `cli_agents.ensure_agy_hook`
en el archivo global de ganchos, `~/.gemini/config/hooks.json`), con la llamada en JSON por la
entrada. Devuelve el comando cambiado por `<lanzador> '<comando>'`: el lanzador de al lado
(`encierro/daimon-encierro`), que lo corre adentro del encierro de Daimon (`agents/sandbox.py`).

Como el archivo es el global de la persona, el gancho sólo actúa en las corridas de Daimon: las
reconoce por `DAIMON_AGY_SANDBOX` en el entorno (el encierro ya armado, que lee el lanzador). Sin
eso contesta `{}` y su `agy` de todos los días sigue igual.

Probado con el programa real (1.5.30, 13/12): el permiso se revisa contra el comando original y
después corre el gancho, que lo reemplaza; corre en cada comando permitido. Un gancho que se cae
sin contestar deja pasar el comando («fail open»), así que ante cualquier cosa que no entiende
contesta «deny» explícito, que `agy` sí respeta.

Archivo suelto a propósito, sin importar nada de Daimon: corre una vez por comando.
"""

from __future__ import annotations

import json
import os
import shlex
import sys
from pathlib import Path

LAUNCHER = Path(__file__).resolve().parent / "encierro" / "daimon-encierro"
SANDBOX_ENV = "DAIMON_AGY_SANDBOX"


def answer(call: object) -> dict:
    """Lo que se le contesta a `agy`: nada fuera de Daimon; dentro, el comando detrás del lanzador."""
    if not os.environ.get(SANDBOX_ENV):
        return {}
    tool = call.get("toolCall") if isinstance(call, dict) else None
    if not isinstance(tool, dict):
        raise ValueError("la llamada no trae la herramienta")
    if tool.get("name") != "run_command":
        return {}
    args = tool.get("args")
    command = args.get("CommandLine") if isinstance(args, dict) else None
    if not isinstance(command, str):
        raise ValueError("la llamada a la consola no trae un comando")
    # El comando entero es UN argumento: nada de lo que escribió el modelo queda afuera.
    return {"decision": "allow", "overwrite": {"CommandLine": shlex.join([str(LAUNCHER), command])}}


def main() -> int:
    try:
        reply = answer(json.load(sys.stdin))
    except Exception as exc:  # noqa: BLE001 — cualquier falla niega el comando; nunca corre abierto
        reply = {"decision": "deny", "reason": f"Daimon no pudo encerrar el comando y no lo corrió: {exc}"}
    print(json.dumps(reply))
    return 0


if __name__ == "__main__":
    sys.exit(main())
