"""Contrato de datos del Agent Kernel: estados y modelos pydantic de request.

Nada de esto toca SQLite ni HTTP: son las formas que cruzan la frontera
(cliente -> store) y los alias de estado que documentan las máquinas de estados.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

RunStatus = Literal[
    "queued",
    "running",
    "paused",
    "waiting_approval",
    "completed",
    "failed",
    "cancelled",
]
TaskStatus = Literal[
    "blocked",
    "ready",
    "leased",
    "running",
    "waiting_approval",
    "completed",
    "failed",
    "cancelled",
]


class SessionCreate(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    workspace: str = Field(default="", max_length=2000)
    surface: str = Field(default="editor", max_length=40)
    tenant_id: str = Field(default="personal", min_length=1, max_length=100)
    metadata: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = Field(default=None, max_length=200)


class SessionUpdate(BaseModel):
    """Rail actions: rename, pin, archive, unread, manual order. Flags live in metadata (no migration)."""

    title: str | None = Field(default=None, max_length=300)
    pinned: bool | None = None
    archived: bool | None = None
    # Marcar como no leída y el orden manual de la lista: no cambian la fecha.
    unread: bool | None = None
    order: float | None = None


class TaskCreate(BaseModel):
    client_id: str | None = Field(default=None, max_length=100)
    title: str = Field(min_length=1, max_length=300)
    instructions: str = Field(default="", max_length=50_000)
    agent_id: str = Field(default="coordinator", max_length=100)
    parent_id: str | None = None
    depends_on: list[str] = Field(default_factory=list)
    write_scopes: list[str] = Field(default_factory=list)
    mandatory: bool = True


class RunCreate(BaseModel):
    session_id: str
    objective: str = Field(min_length=1, max_length=50_000)
    surface: str = Field(default="editor", max_length=40)
    workspace: str = Field(default="", max_length=2000)
    mode: Literal["copilot", "team"] = "copilot"
    policy: dict[str, Any] = Field(default_factory=dict)
    tasks: list[TaskCreate] = Field(default_factory=list)
    tenant_id: str = Field(default="personal", min_length=1, max_length=100)
    idempotency_key: str | None = Field(default=None, max_length=200)


class LeaseRequest(BaseModel):
    worker_id: str = Field(min_length=1, max_length=200)
    lease_seconds: int = Field(default=60, ge=5, le=3600)


class TaskResult(BaseModel):
    worker_id: str = Field(min_length=1, max_length=200)
    result: dict[str, Any] = Field(default_factory=dict)


class TaskFailure(BaseModel):
    worker_id: str = Field(min_length=1, max_length=200)
    error: str = Field(min_length=1, max_length=10_000)


class ApprovalCreate(BaseModel):
    action_type: str = Field(min_length=1, max_length=100)
    rationale: str = Field(default="", max_length=10_000)
    payload: dict[str, Any] = Field(default_factory=dict)
    #: La acción sale de la máquina (mandar, publicar, aceptar, borrar): el pedido
    #: guarda la huella de su contenido, vence y se ejecuta una sola vez.
    external: bool = False


class ApprovalResolve(BaseModel):
    decision: Literal["approved", "rejected"]
    resolved_by: str = Field(default="user", min_length=1, max_length=200)
    #: La huella de lo que la persona vio. Para aprobar un pedido externo es obligatoria.
    payload_hash: str | None = Field(default=None, max_length=64)


class ApprovalClaim(BaseModel):
    payload_hash: str = Field(min_length=64, max_length=64)


class ApprovalFinish(BaseModel):
    outcome: Literal["done", "failed", "outcome_unknown"]


class ArtifactCreate(BaseModel):
    task_id: str | None = None
    agent_id: str = Field(default="", max_length=100)
    kind: str = Field(min_length=1, max_length=80)
    name: str = Field(default="", max_length=300)
    uri: str = Field(default="", max_length=4000)
    checksum: str = Field(default="", max_length=200)
    metadata: dict[str, Any] = Field(default_factory=dict)
