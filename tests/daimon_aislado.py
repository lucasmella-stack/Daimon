"""Aislamiento de los tests que corren `scripts/daimon`.

En esta máquina el llama-server del autor vive en :8000 y el núcleo en :8005. Un test que
llame a `restart-one llm` o `stop-one llm` con el entorno real los mata por PID. Por eso
todo test que corra el lanzador pasa por `verificar_aislado`, que FALLA antes de ejecutar
si el entorno no fija puertos de prueba (8090–8099) ni una carpeta de corrida dentro del
tmp del test.
"""

from __future__ import annotations

import os
from pathlib import Path

PUERTOS_DE_PRUEBA = range(8090, 8100)
VARIABLES_DE_PUERTO = ("DAIMON_LLM_PORT", "DAIMON_NUCLEO_PORT")


def verificar_aislado(env: dict[str, str], raiz: Path) -> None:
    """Falla (AssertionError) si `env` podría tocar los servicios reales. No ejecuta nada."""
    for variable in VARIABLES_DE_PUERTO:
        valor = env.get(variable, "")
        assert valor.isdigit() and int(valor) in PUERTOS_DE_PRUEBA, (
            f"{variable}={valor!r}: el test tiene que fijar un puerto de prueba (8090–8099)"
        )
    run = env.get("DAIMON_RUN_DIR", "")
    assert run and Path(run).resolve().is_relative_to(Path(raiz).resolve()), (
        f"DAIMON_RUN_DIR={run!r}: tiene que estar bajo el tmp del test ({raiz})"
    )


def entorno_aislado(raiz: Path, **extra: str) -> dict[str, str]:
    """El entorno de la sesión sin DAIMON_, con puertos y carpeta de corrida de prueba.

    Los puertos de los hosts sólo se fijan si el repo del test no trae su `.env`: con `.env`, el
    test decide los puertos (y el lanzador los lee de ahí).
    """
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(
        DAIMON_LLM_PORT="8095",
        DAIMON_NUCLEO_PORT="8096",
        DAIMON_RUN_DIR=str(Path(raiz) / "run"),
        # Ollama falso: `start_one llm` consulta a Ollama y no debe tocar el de Lucas.
        DAIMON_OLLAMA_URL="http://127.0.0.1:8099",
    )
    if not (Path(raiz) / "services" / "host" / ".env").exists():
        env.update(DAIMON_HOST_PYTHON_PORT="8097", DAIMON_HOST_PORT="8098")
    env.update(extra)
    return env
