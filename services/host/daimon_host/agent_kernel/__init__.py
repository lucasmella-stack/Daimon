"""Durable Agent Kernel: sessions, runs, task DAG, leases and event stream.

SQLite/WAL is the personal Workbench implementation. The HTTP contract and
store methods deliberately avoid UI concepts so a PostgreSQL store and remote
workers can replace it without changing Chat or Editor.

Este paquete reemplaza al módulo `agent_kernel.py` sin cambiar su superficie:
re-exporta exactamente los mismos nombres que exportaba aquel archivo —
públicos y privados — para que todo `from ...agent_kernel import X` siga
funcionando. El corte interno es por eje: contrato (`schemas`), plantillas de
equipo (`presets`), store en capas (`_base` -> `sessions` -> `tasks` ->
`approvals` -> `store`) y transporte HTTP (`routes`).
"""

from __future__ import annotations

# Los `X as X` no son ruido: son re-exportaciones explícitas. Los nombres
# privados eran atributos del módulo `agent_kernel.py` y siguen siéndolo del
# paquete, para no romper a nadie que los haya importado.
from ._base import _KernelBase as _KernelBase
from ._base import _new_id as _new_id
from ._base import _now as _now
from ._base import default_kernel_path
from .approvals import (
    _ApprovalsArtifactsEventsMixin as _ApprovalsArtifactsEventsMixin,
)
from .presets import (
    _coding_team_tasks as _coding_team_tasks,
)
from .presets import (
    _default_team_tasks as _default_team_tasks,
)
from .routes import build_agent_kernel_router
from .schemas import (
    ApprovalClaim,
    ApprovalCreate,
    ApprovalFinish,
    ApprovalResolve,
    ArtifactCreate,
    LeaseRequest,
    RunCreate,
    RunStatus,
    SessionCreate,
    SessionUpdate,
    TaskCreate,
    TaskFailure,
    TaskResult,
    TaskStatus,
)
from .sessions import (
    _SessionsRunsMixin as _SessionsRunsMixin,
)
from .store import AgentKernelStore
from .tasks import _TasksLeasesMixin as _TasksLeasesMixin

__all__ = [
    "AgentKernelStore",
    "ApprovalClaim",
    "ApprovalCreate",
    "ApprovalFinish",
    "ApprovalResolve",
    "ArtifactCreate",
    "LeaseRequest",
    "RunCreate",
    "RunStatus",
    "SessionCreate",
    "SessionUpdate",
    "TaskCreate",
    "TaskFailure",
    "TaskResult",
    "TaskStatus",
    "build_agent_kernel_router",
    "default_kernel_path",
]
