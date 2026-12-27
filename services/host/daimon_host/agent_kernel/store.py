"""Ensamblado del store: `AgentKernelStore` es la clase pública del kernel.

La implementación está partida por eje en cuatro capas encadenadas
(`_base` -> `sessions` -> `tasks` -> `approvals`). La cadena es lineal a
propósito: cada capa sólo llama hacia abajo, así que el orden de resolución de
métodos no depende de cómo se compone la clase final.
"""

from __future__ import annotations

from .approvals import _ApprovalsArtifactsEventsMixin


class AgentKernelStore(_ApprovalsArtifactsEventsMixin):
    """SQLite repository with serialized write transactions and durable cursors."""
