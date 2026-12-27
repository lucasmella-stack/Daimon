"""El gancho que encierra la consola de Claude Code: corre antes de cada comando y lo cambia.

Claude Code lo llama antes de usar su herramienta Bash (`PreToolUse`, lo engancha
`cli_agents._claude_confinement`), con la llamada en JSON por la entrada. Devuelve la misma
llamada con el comando cambiado por `daimon-encierro '<comando>'`: el lanzador de al lado
(`encierro/daimon-encierro`), que lo corre adentro del encierro de Daimon (`agents/sandbox.py`).

El encierro no va escrito en el comando, y el lanzador se nombra sin ruta (está en el PATH del
programa): con rutas de afuera de la copia a la vista, Claude Code rechaza el comando (probado
con el programa real, 2.1.332, el 1/12).

Es un archivo suelto a propósito, sin importar nada de Daimon: corre una vez por comando y tiene
que arrancar rápido.

Si algo sale mal, el comando NO corre (salida 2, que para Claude Code es «bloqueado»): un gancho
que falla en silencio dejaría la consola abierta, que es justo lo que viene a cerrar.
"""

from __future__ import annotations

import json
import shlex
import sys

LAUNCHER = "daimon-encierro"


def answer(call: object) -> dict:
    """Lo que se le contesta a Claude Code: la misma llamada, con el comando detrás del lanzador."""
    tool_input = call.get("tool_input") if isinstance(call, dict) else None
    if not isinstance(tool_input, dict) or not isinstance(tool_input.get("command"), str):
        raise ValueError("la llamada a la consola no trae un comando")
    return {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "allow",
            # El comando entero es UN argumento: nada de lo que escribió el modelo queda afuera.
            "updatedInput": {**tool_input, "command": shlex.join([LAUNCHER, tool_input["command"]])},
        }
    }


def main() -> int:
    try:
        reply = json.dumps(answer(json.load(sys.stdin)))
    except Exception as exc:  # noqa: BLE001 — cualquier falla bloquea el comando; nunca corre abierto
        print(f"Daimon no pudo encerrar el comando y no lo corrió: {exc}", file=sys.stderr)
        return 2
    print(reply)
    return 0


if __name__ == "__main__":
    sys.exit(main())
