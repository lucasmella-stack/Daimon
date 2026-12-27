"""Daimon tool registry: deterministic, schema-validated actions for the host.

The registry is the Python-side sibling of host-rs's procedural spores: tools
are declared with a schema and an executor, listed over HTTP, runnable
directly, and offered to the chat via cheap keyword triggers — the model never
decides alone whether to touch the outside world.
"""

from .registry import Tool, ToolError, ToolRegistry, build_default_registry

__all__ = ["Tool", "ToolError", "ToolRegistry", "build_default_registry"]
