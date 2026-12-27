"""Agente de código nativo del host: tools acotadas + loop de tool-calling.

Vive en `services/host` y no en `engines/core` a propósito: el host declara seis
dependencias y arranca con ellas; importar `daimon_core` metería `mcp`, `typer`
y `rich` en el arranque. El diseño sí viene de ahí (y de hermes-agent), la
implementación no.

Ya están la superficie de seguridad (`workspace_tools`), el loop de
tool-calling (`openai_agent`) contra cualquier endpoint OpenAI-compatible, y
la resolución de qué `AgentEndpoint` concreto usa cada turno
(`resolve_agent_endpoint`), a partir de `model_ref` y el registro de
conexiones de proveedor.
"""

from .endpoints import AgentEndpoint, resolve_agent_endpoint
from .openai_agent import AgentOutcome, run_tool_agent
from .tool_schemas import openai_tool_schemas
from .workspace_tools import DEFAULT_COMMAND_ALLOWLIST, WorkspaceToolError, WorkspaceTools

__all__ = [
    "DEFAULT_COMMAND_ALLOWLIST",
    "AgentEndpoint",
    "AgentOutcome",
    "WorkspaceToolError",
    "WorkspaceTools",
    "openai_tool_schemas",
    "resolve_agent_endpoint",
    "run_tool_agent",
]
