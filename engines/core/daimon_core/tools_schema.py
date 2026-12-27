"""Catálogo declarativo de las tools locales (JSON Schema que ve el LLM).

Separado de la implementación: acá vive SOLO el contrato que se le publica al
modelo. Cambiar una descripción no debería obligar a tocar el código que ejecuta.
"""

from __future__ import annotations

from .mcp_tools import McpTool


def build_tool_schemas() -> tuple[McpTool, ...]:
    """Devuelve el catálogo de tools locales en el mismo shape que las MCP."""
    return (
        McpTool(
            name="shell_exec",
            description=(
                "Ejecuta un comando shell en la cwd-lock. Solo prefijos en allowlist. "
                "Devuelve exit code + stdout + stderr (cap 100KB)."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "command": {
                        "type": "string",
                        "description": (
                            "Comando completo a ejecutar (ej. 'git status')."
                        ),
                    }
                },
                "required": ["command"],
            },
        ),
        McpTool(
            name="file_read",
            description=(
                "Lee un archivo dentro de cwd-lock. Devuelve texto (cap 100KB)."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": (
                            "Ruta relativa a la cwd o absoluta dentro del subtree."
                        ),
                    }
                },
                "required": ["path"],
            },
        ),
        McpTool(
            name="file_write",
            description=(
                "Escribe un archivo dentro de cwd-lock (sobrescribe). Crea "
                "directorios padre. Cap 100KB."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "content": {"type": "string"},
                },
                "required": ["path", "content"],
            },
        ),
        McpTool(
            name="grep_search",
            description=(
                "Busca regex/texto dentro de cwd-lock sin shell. "
                "Devuelve path:linea:texto."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "pattern": {"type": "string"},
                    "path": {"type": "string", "default": "."},
                    "max_matches": {
                        "type": "integer",
                        "default": 50,
                        "minimum": 1,
                        "maximum": 200,
                    },
                },
                "required": ["pattern"],
            },
        ),
        McpTool(
            name="pytest_run",
            description="Ejecuta pytest -q sobre un path/nodeid dentro de cwd-lock.",
            input_schema={
                "type": "object",
                "properties": {"target": {"type": "string", "default": "tests"}},
            },
        ),
        McpTool(
            name="http_get",
            description="GET HTTP/HTTPS a hosts permitidos por DAIMON_HTTP_ALLOWLIST.",
            input_schema={
                "type": "object",
                "properties": {"url": {"type": "string"}},
                "required": ["url"],
            },
        ),
    )
