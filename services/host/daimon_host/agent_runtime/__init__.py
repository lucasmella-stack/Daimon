"""Embedded execution runtime for durable Agent Kernel team runs.

The kernel owns state and scheduling semantics; this module is only a worker.
It claims tasks through the same leases a future remote worker will use, keeps
them alive with heartbeats, executes a capability, and commits artifacts/results
through the store. A host crash therefore leaves recoverable leases instead of
losing an in-memory agent loop.

Este paquete reemplaza al módulo `agent_runtime.py` sin cambiar su superficie:
re-exporta exactamente los mismos nombres que exportaba aquel archivo —
públicos y privados — para que todo `from ...agent_runtime import X` siga
funcionando. El corte interno es por eje: texto para el agente (`prompts`),
piezas compartidas (`_base`), adaptadores de CLIs con suscripción
(`cli_agents`), turnos de modelo y capacidades locales (`model_agents`),
ensamblado del ejecutor (`executor`) y el loop de leases (`worker`).
"""

from __future__ import annotations

# Los `X as X` no son ruido: son re-exportaciones explícitas. Los nombres
# privados eran atributos del módulo `agent_runtime.py` y siguen siéndolo del
# paquete, para no romper a nadie que los haya importado.
from ._base import AgentExecutionResult as AgentExecutionResult
from ._base import AgentHandler as AgentHandler
from ._base import CliRunner as CliRunner
from ._base import RecallFn as RecallFn
from ._base import RememberFn as RememberFn
from ._base import _default_cli_runner as _default_cli_runner
from .cli_agents import (
    _subscription_cli_environment as _subscription_cli_environment,
)
from .cli_agents import (
    _workspace_for_context as _workspace_for_context,
)
from .executor import AgentTaskExecutor
from .prompts import _PERSONAS as _PERSONAS
from .prompts import _execution_prompt as _execution_prompt
from .worker import _PRIVILEGED_ACTIONS as _PRIVILEGED_ACTIONS
from .worker import AgentKernelWorker, embedded_worker_enabled

__all__ = [
    "AgentExecutionResult",
    "AgentKernelWorker",
    "AgentTaskExecutor",
    "embedded_worker_enabled",
]
