"""El entorno con el que Daimon lanza un proceso hijo.

Vive suelto, fuera de `agent_runtime/` y de `agents/`, porque lo comparten los
dos caminos que ejecutan procesos: los adaptadores de CLIs con suscripción
(`agent_runtime/cli_agents.py`) y `run_command` de las tools del agente nativo
(`agents/workspace_tools.py`). Tenerlo acá evita tanto la segunda copia de la
lista de secretos — que envejecería sólo de un lado — como el import circular
entre esos dos paquetes.
"""

from __future__ import annotations

import os

_BLOCKED_NAMES = frozenset(
    {
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "CODEX_API_KEY",
        "OPENAI_API_KEY",
        "DAIMON_API_KEY",
        "DAIMON_MISMEM_AUTH",
        "PGPASSWORD",
    }
)
# Hasta el 24/11 sólo se bloqueaban `_API_KEY`, `_ACCESS_TOKEN`, `_AUTH_TOKEN` y `_SECRET`:
# `GITHUB_TOKEN`, `HF_TOKEN`, `AWS_SECRET_ACCESS_KEY` o `DB_PASSWORD` le llegaban a los CLIs y a
# los comandos del agente. Los CLIs por suscripción guardan su sesión en archivos, no en el entorno.
_BLOCKED_SUFFIXES = (
    "_API_KEY",
    "_TOKEN",
    "_SECRET",
    "_SECRET_KEY",
    "_ACCESS_KEY",
    "_PRIVATE_KEY",
    "_PASSWORD",
    "_PASSWD",
    "_CREDENTIALS",
)


def is_secret_name(name: str) -> bool:
    """Si una variable de entorno guarda una credencial (por nombre o por sufijo)."""
    return name in _BLOCKED_NAMES or name.endswith(_BLOCKED_SUFFIXES)


def sanitized_child_environment() -> dict[str, str]:
    """Entorno del host sin secretos, para un hijo que no tiene por qué verlos.

    Se conserva todo lo demás (PATH, HOME, LANG, las cachés de login de los
    CLIs con suscripción): sanear no es vaciar, un entorno vacío no arranca
    ningún comando. Lo que se saca son las credenciales, porque el hijo puede
    imprimirlas y esa salida vuelve al contexto del modelo.

    Returns:
        Copia de `os.environ` sin las claves bloqueadas por nombre ni por
        sufijo.
    """
    return {key: value for key, value in os.environ.items() if not is_secret_name(key)}
