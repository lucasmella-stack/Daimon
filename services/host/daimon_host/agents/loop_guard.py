# Adapted from Cline (Apache-2.0) — original: sdk/packages/core/src/runtime/safety/loop-detection.ts,
# sdk/packages/core/src/runtime/safety/mistake-tracker.ts, y el patrón de markup de
# sdk/packages/core/src/session/services/message-builder.ts
"""Que el agente no dé vueltas.

Un modelo chico se traba de tres maneras que el loop no veía:

- repite la misma llamada con lo mismo, esperando otro resultado;
- encadena errores (un `file_edit` que no encuentra el texto, otro, otro...);
- escribe la llamada a la herramienta como texto en vez de hacerla, y el loop lo
  tomaba como respuesta final: la tarea quedaba "completada" sin haber hecho nada.

Las dos primeras se cuentan acá: primero se le avisa al modelo, en el mismo
resultado de la herramienta, y si sigue se corta la corrida con el motivo. Igual
que el resto del loop, falla ruidoso: dar vueltas hasta agotar los pasos se ve
igual que trabajar.

Diferencias con Cline: el aviso de errores seguidos es nuevo (Cline sólo corta), y
la cuenta vive en una instancia por corrida, no en la sesión.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any

#: Llamadas idénticas seguidas: a la tercera se avisa, a la quinta se corta (los de Cline).
REPEAT_WARN = 3
REPEAT_STOP = 5
#: Errores de herramienta seguidos: al tercero se sugiere otro enfoque, al sexto se corta.
ERRORS_WARN = 3
ERRORS_STOP = 6
#: Respuestas con la llamada escrita como texto que se le corrigen antes de cortar.
TEXT_CALLS_TOLERATED = 2

# El markup con que los modelos sin tool-calling nativo (o con la plantilla rota)
# escriben una llamada: el de Qwen/Hermes, el de Anthropic, el de DeepSeek (DSML).
_DSML_BAR = r"[|｜]"
_TOOL_CALL_MARKUP = re.compile(
    rf"<\s*(?:{_DSML_BAR}\s*)*DSML\s*(?:{_DSML_BAR}\s*)*(?:tool_calls|function_calls|calls|invoke)\b[^>]*>"
    r"|<\s*/?\s*(?:tool_calls?|function_calls?|invoke)\b[^>]*>"
    r"|<\|tool_call",
    re.IGNORECASE,
)

TEXT_CALL_HINT = (
    "Escribiste la llamada a la herramienta como texto: así no se ejecuta nada. "
    "Si necesitás una herramienta, llamala de verdad; si ya terminaste, respondé sin ese markup."
)


class AgentLoopError(RuntimeError):
    """La corrida se cortó porque el agente estaba dando vueltas."""


def writes_tool_calls_as_text(content: str) -> bool:
    """True si el texto trae una llamada a herramienta escrita en vez de hecha."""
    return bool(_TOOL_CALL_MARKUP.search(content))


def call_signature(name: str, args: dict[str, Any]) -> str:
    """La misma llamada con los argumentos en otro orden da la misma firma."""
    try:
        return f"{name}:{json.dumps(args, sort_keys=True, ensure_ascii=False)}"
    except (TypeError, ValueError):
        return f"{name}:{args!r}"


@dataclass
class LoopGuard:
    """Cuenta, en una corrida, las repeticiones y los errores seguidos."""

    _last: str = ""
    _repeats: int = 0
    _errors: int = 0
    _text_calls: int = field(default=0)

    def after_call(self, name: str, args: dict[str, Any], result: str) -> str:
        """Registra una llamada ya ejecutada y devuelve el resultado con el aviso que toque.

        Raises:
            AgentLoopError: Quinta llamada idéntica seguida, o sexto error seguido.
        """
        signature = call_signature(name, args)
        self._repeats = self._repeats + 1 if signature == self._last else 1
        self._last = signature
        # Sin distinguir mayúsculas: las herramientas del bot responden "Error:" y eso también es un error.
        self._errors = self._errors + 1 if result.lower().startswith("error:") else 0

        if self._repeats >= REPEAT_STOP:
            raise AgentLoopError(
                f"el agente hizo {self._repeats} veces seguidas la misma llamada a `{name}`: se cortó para no dar vueltas"
            )
        if self._errors >= ERRORS_STOP:
            raise AgentLoopError(
                f"el agente encadenó {self._errors} errores seguidos de herramientas; el último: {result[:300]}"
            )
        notes: list[str] = []
        if self._repeats >= REPEAT_WARN:
            notes.append(
                f"Es la {self._repeats}.ª vez seguida que hacés esta misma llamada con lo mismo: el resultado no "
                "va a cambiar. Probá otra cosa o cerrá con lo que tenés."
            )
        if self._errors >= ERRORS_WARN:
            notes.append(
                f"Van {self._errors} errores seguidos de herramientas. Pará y cambiá de enfoque: releé el archivo "
                "antes de editarlo, revisá la ruta y los argumentos."
            )
        if not notes:
            return result
        return f"{result}\n\n[aviso de Daimon] " + " ".join(notes)

    def text_call(self) -> None:
        """Registra una respuesta con la llamada escrita como texto.

        Raises:
            AgentLoopError: Pasó más veces de las que se le corrigen.
        """
        self._text_calls += 1
        if self._text_calls > TEXT_CALLS_TOLERATED:
            raise AgentLoopError(
                f"el modelo escribió la llamada a la herramienta como texto {self._text_calls} veces: "
                "no la está haciendo de verdad (¿la plantilla del modelo soporta tool-calling?)"
            )
