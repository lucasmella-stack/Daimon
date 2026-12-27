"""Llamadas a herramientas que llegaron como texto: recuperarlas si están completas.

Algunos modelos escriben sus llamadas en un formato propio y dependen de que el servidor las
convierta a `tool_calls`. Cuando el servidor no lo hace, el agente recibe la llamada como texto.
El 10/11/2026 pasó con Nanbeige4.2-3B y el llama-server de su fork: el modelo escribía bien

    <tool_call>
    <function=file_edit>
    <parameter=path>
    app/almacen.py
    </parameter>
    </function>
    </tool_call>

y un espacio después de `<tool_call>` alcanzaba para que llegara sin convertir. Es el mismo
formato de la familia Qwen3-Coder.

Se recupera sólo lo que no deja dudas: cada bloque cerrado, de una herramienta que existe. Si
algún bloque del mensaje está cortado o nombra otra cosa, no se recupera ninguno: una edición a
medias no se ejecuta, y el agente le explica al modelo como siempre.
"""

from __future__ import annotations

import json
import re
import uuid
from typing import Any

_BLOCK = re.compile(r"<tool_call>\s*<function=([\w.-]+)>(.*?)</function>\s*</tool_call>", re.DOTALL)
_PARAMETER = re.compile(r"<parameter=([\w.-]+)>(.*?)</parameter>", re.DOTALL)
_OPENING = "<tool_call>"


def recover_tool_calls(content: str, names: tuple[str, ...]) -> list[dict[str, Any]]:
    """Las llamadas escritas como texto en `content`, en formato OpenAI; vacío si no son recuperables."""
    blocks = list(_BLOCK.finditer(content))
    if not blocks or len(blocks) != content.count(_OPENING):
        return []  # ninguna, o alguna quedó abierta (cortada por el tope de tokens)
    calls: list[dict[str, Any]] = []
    for block in blocks:
        name, body = block.group(1), block.group(2)
        if name not in names or "<parameter=" in _PARAMETER.sub("", body):
            return []
        arguments = {key: _value(raw) for key, raw in _PARAMETER.findall(body)}
        calls.append(
            {
                "id": f"call_{uuid.uuid4().hex[:12]}",
                "type": "function",
                "function": {"name": name, "arguments": json.dumps(arguments, ensure_ascii=False)},
            }
        )
    return calls


def without_tool_calls(content: str) -> str:
    """El texto del mensaje sin los bloques de llamadas: lo que el modelo dijo además de llamar."""
    return _BLOCK.sub("", content).strip()


def _value(raw: str) -> str:
    """El valor de un parámetro: el formato lo pone entre saltos de línea, que no son parte de él."""
    value = raw[1:] if raw.startswith("\n") else raw
    return value[:-1] if value.endswith("\n") else value
