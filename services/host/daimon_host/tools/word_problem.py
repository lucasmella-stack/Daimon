"""La cuenta de un enunciado: el modelo la escribe y la calculadora la resuelve.

El disparo directo de la calculadora (`find_calculation`) sólo ve una cuenta ya escrita
(«4387 por 219»). Con un enunciado («compré 37 cajas a 1849 pesos cada una») no actúa y el
modelo chico la hace de cabeza: medido el 18/11/2026 con la charla del núcleo, 24 aciertos
de 60 contra 52 cuando el modelo sólo escribe la expresión y la cuenta la hace la calculadora.

El modelo no decide si usar una herramienta ni cuál: se le pide una sola cosa, con la
salida restringida por esquema. Todo lo que falle (modelo caído, expresión rota, sin
cuenta) devuelve None y el turno sigue como siempre.
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable

import httpx

from ..http_client import HostRsJsonClient, host_rs_url
from ..local_model import local_endpoint
from .calculator import describe, evaluate, plain_numbers
from .registry import ToolError

logger = logging.getLogger(__name__)

#: Segundos que se le da al modelo para escribir la expresión; si no llega, el turno sigue sin ella.
TIMEOUT_S = 12.0
MAX_QUESTION_CHARS = 600

_NUMBER = re.compile(r"\d")
#: Pistas de que se pide una cantidad. Sin alguna, un mensaje con números («abrí el puerto 8080»)
#: no paga el paso extra.
_ASKS_FOR_AMOUNT = re.compile(
    r"cu[aá]nt|porcentaje|por ciento|%|\btotal\b|promedio|descuento|inter[eé]s|\bvuelto\b|\bcambio\b|\bdebo\b",
    re.IGNORECASE,
)

_INSTRUCTIONS = (
    "Leé la pregunta. Si para contestarla hay que hacer una cuenta, devolvé en `expresion` la cuenta "
    "completa con los números de la pregunta, usando sólo + - * / // ** paréntesis y round(x, n). "
    "Los porcentajes van como multiplicaciones (17 % de 200 = 200*17/100; subir 20 % = x*120/100). "
    "Si piden el resultado sin decimales o cuánto le toca entero a cada uno, usá // en vez de /. "
    "Si no hay ninguna cuenta que hacer, devolvé `expresion` vacía."
    # El modelo le aplicaba el porcentaje a un solo factor (`23*7650 - 7650*0.09`). Medido el
    # 20/11/2026 con la charla del núcleo sobre 66 enunciados: 54 bien sin esta regla ni los
    # ejemplos, 66 con las dos cosas. La forma `(total)*(1±N/100)` rindió más que `*(100±N)/100`,
    # donde se le perdía el `/100`.
    " Cuando un porcentaje (descuento, comisión, recargo, impuesto, propina, retención, interés) se aplica "
    "a un total, primero armá el total entre paréntesis y después aplicale el porcentaje entero: para sacarle "
    "5 % a 8 cajas de 1200, (8*1200)*(1-5/100); para sumarle 21 % a 2 camperas de 90000, (2*90000)*(1+21/100). "
    "Si después hay que repartirlo, dividí al final."
)
#: Pregunta y expresión, mostradas al modelo como turnos ya contestados antes de la pregunta real.
_EXAMPLES: tuple[tuple[str, str], ...] = (
    ("Vendí 8 cajas a 1200 cada una y pagué 5 % de comisión. ¿Cuánto me queda?", "(8*1200)*(1-5/100)"),
    ("Compré 2 camperas de 90000 cada una más 21 % de IVA. ¿Cuánto pago?", "(2*90000)*(1+21/100)"),
    ("Tenía 5000 pesos y gasté 1200 y después 800. ¿Cuánto me queda?", "5000-1200-800"),
)
_SCHEMA = {
    "type": "object",
    "properties": {"expresion": {"type": "string"}},
    "required": ["expresion"],
}

Ask = Callable[[str], str]


def looks_like_word_problem(text: str) -> bool:
    """Si el mensaje trae al menos un número y pide una cantidad."""
    return (
        len(text) <= MAX_QUESTION_CHARS
        and _NUMBER.search(text) is not None
        and _ASKS_FOR_AMOUNT.search(text) is not None
    )


def _example_turns() -> list[dict[str, str]]:
    """Los ejemplos como conversación: cada respuesta en el mismo JSON que se le exige al modelo."""
    turns: list[dict[str, str]] = []
    for question, expression in _EXAMPLES:
        turns.append({"role": "user", "content": question})
        turns.append({"role": "assistant", "content": json.dumps({"expresion": expression})})
    return turns


def _ask_local_model(question: str) -> str:
    """La expresión, pedida al modelo local activo con la salida restringida."""
    endpoint = local_endpoint()
    payload = endpoint.payload(
        max_tokens=120,
        temperature=0,
        reasoning_effort="none",
        response_format={
            "type": "json_schema",
            "json_schema": {"name": "cuenta", "strict": True, "schema": _SCHEMA},
        },
        messages=[
            {"role": "system", "content": _INSTRUCTIONS},
            *_example_turns(),
            {"role": "user", "content": question},
        ],
    )
    response = httpx.post(endpoint.chat_url, json=payload, timeout=TIMEOUT_S)
    response.raise_for_status()
    return str(response.json()["choices"][0]["message"].get("content") or "")


Normalize = Callable[[str], dict]

_FIGURE = re.compile(r"\d+(?:\.\d+)?")
_PERCENT = re.compile(r"(\d+(?:\.\d+)?)\s*(?:%|por\s*ciento)")


def _expression(raw: str) -> str:
    return str(json.loads(raw).get("expresion") or "").strip()


def suspicious(question: str, expression: str) -> str | None:
    """Por qué la expresión no cierra con el enunciado, o None si no se ve nada raro.

    Dos señales, las dos sin falsos avisos sobre 438 respuestas del modelo (29/11/2026: avisan en 7
    de las 60 erradas y en ninguna de las 378 correctas):

    - un porcentaje del enunciado que no aparece en la cuenta («sube 9 %» → `720000*120/100`: el
      120 lo copió de un ejemplo de la consigna);
    - un número del enunciado al que le falta o le sobra una cifra («250 encuestados» → `90/25*100`).

    No es una prueba de que la cuenta esté bien: es lo que se puede ver sin entender el enunciado.
    """
    asked = _FIGURE.findall(question)
    used = _FIGURE.findall(expression)
    values = [float(number) for number in used]
    for percent in (float(number) for number in _PERCENT.findall(question)):
        forms = (percent, 100 + percent, 100 - percent, percent / 100, 1 + percent / 100, 1 - percent / 100)
        if not any(abs(value - form) < 1e-9 for value in values for form in forms):
            return f"falta usar el {percent:g} %"
    for number in used:
        if number in asked:
            continue
        for original in asked:
            if original in used or "." in original or len(original) <= len(number):
                continue
            # De una sola cifra, sólo si lo que falta son ceros («80 preguntas» → `68/8*100`): un 2
            # suelto puede ser «el doble» y no un 250 cortado.
            cut = original.startswith(number) or original.endswith(number)
            lost_zeros = original.startswith(number) and set(original[len(number) :]) == {"0"}
            if (cut and len(number) >= 2) or lost_zeros:
                return f"pusiste {number} y en la pregunta dice {original}"
    return None


class _Statements(HostRsJsonClient):
    def normalize(self, text: str) -> dict:
        return self._post(f"{self._base_url}/v1/tools/statement", {"text": text})


#: Causas ya avisadas: se loguea una vez por causa y no una por turno.
_FAILURES: set[str] = set()


def _normalize_with_host_rs(text: str) -> dict:
    """El enunciado con una sola unidad por magnitud (`daimon-tools/src/statement.rs`, por host-rs).

    Si host-rs no contesta o es un binario anterior, vuelve el enunciado como vino (con los números
    en punto decimal) y queda dicho en el log: la cuenta se arma igual, sin las conversiones.
    """
    plain = {"text": plain_numbers(text)}
    base = host_rs_url()
    try:
        data = _Statements(base, timeout=2.0).normalize(text)
    except Exception as exc:  # noqa: BLE001 — el chat nunca se rompe por este paso
        cause = f"{type(exc).__name__}:{exc}"
        if cause not in _FAILURES:
            _FAILURES.add(cause)
            logger.warning(
                "cuenta de enunciado: host-rs en %s no contestó /v1/tools/statement (%s); el enunciado va "
                "sin convertir unidades. Si es anterior al 29/11/2026, recompilalo (cargo build --release).",
                base, exc,
            )  # fmt: skip
        return plain
    _FAILURES.clear()
    return data if isinstance(data, dict) and isinstance(data.get("text"), str) else plain


def calculation_from_statement(text: str, *, ask: Ask | None = None, normalize: Normalize | None = None) -> dict | None:
    """El resultado exacto de la cuenta que pide un enunciado, o None si no hay o no se pudo.

    Args:
        text: El mensaje de la persona.
        ask: Quién escribe la expresión (devuelve el JSON del modelo). Por defecto, el modelo local.
        normalize: Quién deja el enunciado con una sola unidad por magnitud. Por defecto, host-rs.

    Returns:
        Lo mismo que entrega la calculadora (`expresion`, `resultado`, `exacto`...), o None.
    """
    if not looks_like_word_problem(text):
        return None
    # Los números van ya en punto decimal: con «1.500» a la vista el modelo lo copiaba tal cual a la
    # expresión, donde vale 1,5 (20/11/2026). Y con una sola unidad por magnitud: el modelo arma
    # bien la cuenta y no convierte («7 horas por día… en 3 semanas» → `7*3`).
    statement = (normalize or _normalize_with_host_rs)(text)
    question = statement["text"]
    direct = statement.get("direct")
    if isinstance(direct, str) and direct.strip():
        # Sólo había que pasar una cantidad a otra unidad: la cuenta ya la armó el host.
        expression = direct.strip()
    else:
        writer = ask or _ask_local_model
        try:
            expression = _expression(writer(question))
            doubt = suspicious(question, expression)
            if doubt:
                # Un intento más, diciéndole qué se vio. Si insiste, no hay cuenta que afirmar.
                expression = _expression(writer(f"{question}\n(Revisá la cuenta: {doubt}.)"))
                if suspicious(question, expression):
                    logger.warning("cuenta de enunciado: la expresión no cierra con el enunciado (%s)", doubt)
                    return None
        except Exception as exc:  # noqa: BLE001 — el chat nunca se rompe por este paso
            logger.warning("cuenta de enunciado: el modelo no entregó la expresión (%s)", type(exc).__name__)
            return None
    # Una expresión sin operación es un número copiado de la pregunta: no hay cuenta que mostrar.
    if not expression or not re.search(r"[-+*/]", expression):
        return None
    back = statement.get("result")
    if isinstance(back, dict) and back.get("op") in ("/", "*") and re.fullmatch(r"\d+(?:\.\d+)?", str(back.get("by"))):
        # La pregunta se hizo en la unidad de la tasa: el resultado vuelve a la que se pidió.
        expression = f"({expression}){back['op']}{back['by']}"
    try:
        value = evaluate(expression)
    except ToolError as exc:
        logger.warning("cuenta de enunciado: expresión inválida (%s)", exc)
        return None
    notes = [str(note) for note in statement.get("notes") or []]
    return {"expresion": expression, **describe(value), **({"conversiones": notes} if notes else {})}
