"""Tool registry: declared schemas, validated params, seam-injected executors.

Pattern absorbed from deepsproxy's tool engine: a dynamic registry where each
tool carries a JSON-schema-shaped param spec and an executor. Validation here
is deliberately small (required + type checks) — enough to fail fast and
honestly without pulling a jsonschema dependency into the host.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, field

from ..http_client import PostFn

# An executor takes validated params and returns a JSON-serializable result.
Executor = Callable[[dict], dict]

_TYPE_CHECKS: dict[str, type | tuple[type, ...]] = {
    "string": str,
    "number": (int, float),
    "integer": int,
    "boolean": bool,
    "object": dict,
    "array": list,
}


class ToolError(Exception):
    """A tool failed in a way the caller should see (bad params, upstream down)."""


@dataclass(frozen=True)
class Tool:
    """One registered tool.

    Attributes:
        name: Unique registry key (e.g. ``idott_locate``).
        description: What it does — shown to UIs and, later, to models.
        parameters: JSON-schema-like dict: ``{"properties": {...}, "required": [...]}``.
        executor: Callable that performs the action with validated params.
        keywords: Cheap trigger terms for the chat's deterministic tool router.
        detect: Content trigger for the same router: text -> params, or None (no keyword needed).
        say: How the result is told to the model, in words (default: the raw JSON).
    """

    name: str
    description: str
    parameters: dict
    executor: Executor
    keywords: tuple[str, ...] = field(default=())
    # Disparo determinista por contenido (la calculadora): del texto a los parámetros, o None.
    detect: Callable[[str], dict | None] | None = None
    # Cómo se le cuenta el resultado al modelo, en palabras; sin esto va el JSON crudo.
    say: Callable[[dict], str] | None = None

    def card(self) -> dict:
        """The serializable face of the tool (no executor)."""
        return {
            "name": self.name,
            "description": self.description,
            "parameters": self.parameters,
            "keywords": list(self.keywords),
        }


class ToolRegistry:
    """Name → Tool map with validation at the execution boundary."""

    def __init__(self) -> None:
        self._tools: dict[str, Tool] = {}

    def register(self, tool: Tool) -> None:
        if tool.name in self._tools:
            raise ValueError(f"tool {tool.name!r} already registered")
        self._tools[tool.name] = tool

    def cards(self) -> list[dict]:
        return [t.card() for t in self._tools.values()]

    def get(self, name: str) -> Tool | None:
        return self._tools.get(name)

    def match(self, text: str) -> Tool | None:
        """First tool whose keyword appears in `text` as a whole word.

        Deterministic chat trigger: tool keywords are chosen distinctive
        (`idott`, `itag`), so a single whole-word hit is decisive and no hit
        means no tool — the model never decides alone to touch the world.
        """
        hay = text.lower()
        for tool in self._tools.values():
            for kw in tool.keywords:
                if re.search(rf"(?<![a-z0-9]){re.escape(kw.lower())}(?![a-z0-9])", hay):
                    return tool
        return None

    def detect(self, text: str) -> tuple[Tool, dict] | None:
        """The first tool whose content trigger fires on `text`, with the params it found."""
        for tool in self._tools.values():
            if tool.detect is not None:
                params = tool.detect(text)
                if params is not None:
                    return tool, params
        return None

    def execute(self, name: str, params: dict) -> dict:
        """Validate `params` against the tool's spec and run it."""
        tool = self._tools.get(name)
        if tool is None:
            raise ToolError(f"unknown tool: {name!r}")
        self._validate(tool, params)
        return tool.executor(params)

    @staticmethod
    def _validate(tool: Tool, params: dict) -> None:
        props: dict = tool.parameters.get("properties", {})
        for required in tool.parameters.get("required", []):
            if required not in params:
                raise ToolError(f"missing required param {required!r} for {tool.name}")
        for key, value in params.items():
            spec = props.get(key)
            if spec is None:
                raise ToolError(f"unexpected param {key!r} for {tool.name}")
            expected = _TYPE_CHECKS.get(spec.get("type", ""))
            # bool is an int subclass in Python; an explicit integer spec must
            # still reject True/False.
            if expected and (
                not isinstance(value, expected)
                or (spec.get("type") in ("number", "integer") and isinstance(value, bool))
            ):
                raise ToolError(f"param {key!r} for {tool.name} must be {spec.get('type')}")


def build_default_registry(*, clock_post: PostFn | None = None, calc_post: PostFn | None = None) -> ToolRegistry:
    """Las herramientas con su servicio configurado en el entorno, más la calculadora y el reloj, que no piden nada.

    Args:
        clock_post: Para probar el reloj sin host-rs vivo (ver `build_clock_tool`).
        calc_post: Lo mismo para la calculadora del chat (ver `build_calculator_tool`).
    """
    from .awesome import build_awesome_tool
    from .calculator import build_calculator_tool
    from .clock import build_clock_tool
    from .idott import build_idott_tool

    registry = ToolRegistry()
    # El reloj va después de la calculadora: «¿cuánto es 3 por 8?» es una cuenta, no una hora.
    for tool in (
        build_idott_tool(),
        build_awesome_tool(),
        build_calculator_tool(calc_post),
        build_clock_tool(clock_post),
    ):
        if tool is not None:
            registry.register(tool)
    return registry
