"""Que el número de una cuenta resuelta llegue bien a la respuesta, aunque la escriba un modelo.

El modelo chico hace cuentas de cabeza aunque tenga la calculadora, y cuando se le entrega el
resultado lo copia mal una de cada cinco veces (medido el 19/11/2026: 57 de 72 con una consigna,
60 de 72 con la mejor). En una respuesta que mezcla la cuenta con otra cosa (un bot al que se le
pregunta la hora y un porcentaje) no se puede reemplazar el texto entero: se le da la cuenta ya
hecha y, si el número no quedó en lo que escribió, se agrega la corrección.
"""

from __future__ import annotations

import re

from .calculator import find_calculation


def _shown(expression: str) -> str:
    """La expresión como se lee: la calculadora deja «48900.» donde el mensaje decía «48.900»."""
    return re.sub(r"(\d)\.(?!\d)", r"\1", expression)


def solved_note(result: dict) -> str:
    """Lo que se le dice al modelo: la cuenta ya resuelta, para que no la haga de cabeza."""
    return (
        f"La calculadora ya resolvió la cuenta de este mensaje: {_shown(result['expresion'])} = {result['resultado']}. "
        "Ese resultado es exacto. Usá ese número tal cual está escrito, sin volver a calcular."
    )


def _spellings(written: str) -> set[str]:
    """Las formas en que el mismo número puede aparecer: a la argentina, sin miles, a la inglesa."""
    whole, _, decimals = written.partition(",")
    plain = whole.replace(".", "")
    return {
        written,
        plain + (f",{decimals}" if decimals else ""),
        plain + (f".{decimals}" if decimals else ""),
        whole.replace(".", ",") + (f".{decimals}" if decimals else ""),
    }


def mentions(result: dict, reply: str) -> bool:
    """Si la respuesta trae el resultado, entero: «7.335» no está en «7.335,5» ni en «17.335».

    Con ceros de más sí está («7.335,50» por 7.335,5; «7.335,00» por 7.335), pero «7.335.000» es
    otro número: a un entero sólo se le aceptan uno o dos ceros decimales.
    """
    written = str(result.get("resultado") or "")
    clean = re.sub(r"[\s$\\{}*`]", "", reply)
    zeros = "0*" if "," in written else r"(?:[.,]0{1,2})?"
    return any(
        re.search(rf"(?<![\d.,]){re.escape(form)}{zeros}(?![\d])(?![.,]\d)", clean)
        for form in _spellings(written)
        if form
    )


def solved_in(text: str) -> dict | None:
    """La cuenta escrita en un mensaje, resuelta; None si no hay, no se pudo o se leyó a medias.

    Una cuenta parcial («23 por 7.650 menos el 9 %» → `23*7650`) no sirve de vara: corregiría con
    175.950 una respuesta que dice bien 160.114,5.
    """
    result = find_calculation(text)
    return result if result and result.get("resultado") and not result.get("parcial") else None


def with_exact_result(reply: str, result: dict | None) -> str:
    """La respuesta, con la cuenta exacta agregada si el modelo no la dejó bien."""
    if result is None or mentions(result, reply):
        return reply
    # Sin comillas de código: la charla del bot muestra el texto tal cual.
    correction = f"Corrección de la calculadora: {_shown(result['expresion'])} = {result['resultado']}"
    return f"{reply.rstrip()}\n\n{correction}" if reply.strip() else correction
