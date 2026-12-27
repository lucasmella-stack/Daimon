"""La calculadora de Daimon: cuentas exactas que no dependen del modelo (12/11/2026).

Un modelo chico le erra a cuentas simples (LFM2.5-VL contestó 6 horas libres donde eran 5, el
12/11). Acá la cuenta la hace Python y el modelo sólo la cuenta en castellano:

- `evaluate` resuelve una expresión con un árbol sintáctico cerrado: números, + - * / // % **,
  paréntesis y unas pocas funciones. Nada de `eval`: lo que no está en la lista, falla.
- Las cuentas van con fracciones exactas (0,1 + 0,2 da 0,3, no 0,30000000000000004); sólo las
  funciones como la raíz o el logaritmo pasan a decimal.
- `find_calculation` encuentra la cuenta en un mensaje en castellano («cuánto es el 15 % de
  2.300», «raíz de 144», «37 por 48») para que el chat la resuelva sin que el modelo decida.
  Sólo dispara con una pista de cuenta («cuánto es», «calculá», «%», «raíz»…): una fecha como
  12/11/2026 o un teléfono no son una división ni una resta.
- `format_number` escribe el resultado como se lee en Argentina: 1.234.567,89.

Topes: 400 caracteres, 120 nodos, exponentes de hasta 1000 y resultados de hasta 1000 dígitos.
Una cuenta que los pasa es un error, no un host colgado.
"""

from __future__ import annotations

import ast
import logging
import math
import operator
import re
from collections.abc import Callable
from fractions import Fraction

from ..http_client import PostFn, host_rs_url
from .registry import Tool, ToolError

logger = logging.getLogger(__name__)

MAX_CHARS = 400
MAX_NODES = 120
MAX_EXPONENT = 1000
MAX_DIGITS = 1000

Number = Fraction | float


def _floordiv(a: Number, b: Number) -> Number:
    """La división entera, exacta como las demás.

    Entre dos fracciones Python devuelve un entero suelto, no una fracción. El resto del código lo
    tomaba por «no exacto» («Da aproximadamente 3.», visto en la app el 29/11/2026) y una potencia
    con ese entero seguía en decimales: `10 ** abs(31 // -0.5) % 15` daba 14 y es 10.
    """
    result = a // b
    return Fraction(result) if isinstance(result, int) else result


_BINARY: dict[type, Callable[[Number, Number], Number]] = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: _floordiv,
    ast.Mod: operator.mod,
}


def _sqrt(x: Number) -> Number:
    if x < 0:
        raise ToolError("no hay raíz cuadrada real de un número negativo")
    if isinstance(x, Fraction):
        num, den = math.isqrt(x.numerator), math.isqrt(x.denominator)
        if num * num == x.numerator and den * den == x.denominator:
            return Fraction(num, den)  # raíz exacta: √(9/4) = 3/2
    return math.sqrt(x)


def _log(x: Number, base: Number | None = None) -> float:
    if x <= 0 or (base is not None and (base <= 0 or base == 1)):
        raise ToolError("el logaritmo pide un número positivo y una base positiva distinta de 1")
    return math.log(x) if base is None else math.log(x, base)


#: Hasta cuántos decimales redondea: `round(1, 10**9)` pedía 10**(10**9) y colgaba el host (12/11).
_MAX_ROUND_DIGITS = 30


def _round(x: Number, digits: Number = Fraction(0)) -> Number:
    if not (isinstance(digits, Fraction) and digits.denominator == 1):
        raise ToolError("redondear pide una cantidad entera de decimales")
    if abs(digits) > _MAX_ROUND_DIGITS:
        raise ToolError(f"redondear acepta de -{_MAX_ROUND_DIGITS} a {_MAX_ROUND_DIGITS} decimales")
    if not isinstance(x, Fraction):
        return round(x, int(digits))
    # La mitad se redondea hacia afuera, como en la escuela: `round` de Python va al par (2,345 → 2,34).
    scale = Fraction(10) ** int(digits)
    magnitude = Fraction(math.floor(abs(x) * scale + Fraction(1, 2))) / scale
    return magnitude if x >= 0 else -magnitude


_FUNCTIONS: dict[str, Callable[..., Number]] = {
    "sqrt": _sqrt,
    "raiz": _sqrt,
    "abs": abs,
    "round": _round,
    "redondear": _round,
    "min": min,
    "max": max,
    "log": _log,
    "ln": lambda x: _log(x),
    "log10": lambda x: _log(x, Fraction(10)),
    "sin": lambda x: math.sin(x),
    "cos": lambda x: math.cos(x),
    "tan": lambda x: math.tan(x),
    "sen": lambda x: math.sin(x),
}
_CONSTANTS: dict[str, float] = {"pi": math.pi, "e": math.e}


def _digits(value: Number) -> int:
    if isinstance(value, float):
        return 0
    return max(len(str(abs(value.numerator))), len(str(value.denominator)))


def _check(value: Number) -> Number:
    if isinstance(value, float) and not math.isfinite(value):
        raise ToolError("el resultado no es un número finito")
    if _digits(value) > MAX_DIGITS:
        raise ToolError(f"el resultado tiene más de {MAX_DIGITS} dígitos")
    return value


def _power(base: Number, exponent: Number) -> Number:
    if abs(exponent) > MAX_EXPONENT:
        raise ToolError(f"el exponente pasa de {MAX_EXPONENT}")
    if isinstance(base, Fraction) and isinstance(exponent, Fraction) and exponent.denominator == 1:
        if base == 0 and exponent < 0:
            raise ToolError("cero elevado a un número negativo no está definido")
        if _digits(base) * abs(int(exponent)) > MAX_DIGITS * 2:
            raise ToolError(f"el resultado tiene más de {MAX_DIGITS} dígitos")
        return base ** int(exponent)
    if base < 0:
        raise ToolError("un número negativo elevado a un exponente con decimales no es real")
    try:
        return float(base) ** float(exponent)
    except OverflowError as exc:
        # Sin esto al modelo le llegaba el texto crudo: «(34, 'Numerical result out of range')».
        raise ToolError("el resultado es demasiado grande") from exc


def _eval(node: ast.AST) -> Number:
    if isinstance(node, ast.Expression):
        return _eval(node.body)
    if isinstance(node, ast.Constant) and type(node.value) in (int, float):
        if isinstance(node.value, float) and not math.isfinite(node.value):
            raise ToolError("un número es demasiado grande")  # `1e999` llega como infinito
        return Fraction(str(node.value)) if isinstance(node.value, float) else Fraction(node.value)
    if isinstance(node, ast.Name) and node.id in _CONSTANTS:
        return _CONSTANTS[node.id]
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
        value = _eval(node.operand)
        return value if isinstance(node.op, ast.UAdd) else -value
    if isinstance(node, ast.BinOp):
        left, right = _eval(node.left), _eval(node.right)
        if isinstance(node.op, ast.Pow):
            return _check(_power(left, right))
        fn = _BINARY.get(type(node.op))
        if fn is None:
            raise ToolError("operación no permitida")
        if isinstance(node.op, (ast.Div, ast.FloorDiv, ast.Mod)) and right == 0:
            raise ToolError("no se puede dividir por cero")
        return _check(fn(left, right))
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in _FUNCTIONS:
        if node.keywords:
            raise ToolError("las funciones no llevan argumentos con nombre")
        try:
            return _check(_FUNCTIONS[node.func.id](*(_eval(arg) for arg in node.args)))
        except (TypeError, ValueError, OverflowError) as exc:
            raise ToolError(f"{node.func.id}: {exc}") from exc
    raise ToolError("la expresión tiene algo que no es una cuenta")


def evaluate(expression: str) -> Number:
    """El valor exacto (o decimal, si hay funciones) de una expresión. Falla con `ToolError`."""
    text = expression.strip().replace("^", "**").replace("√", "sqrt")
    if not text:
        raise ToolError("no hay ninguna cuenta")
    if len(text) > MAX_CHARS:
        raise ToolError(f"la cuenta pasa de {MAX_CHARS} caracteres")
    try:
        tree = ast.parse(text, mode="eval")
    except SyntaxError as exc:
        raise ToolError("la cuenta no está bien escrita") from exc
    if sum(1 for _ in ast.walk(tree)) > MAX_NODES:
        raise ToolError("la cuenta es demasiado larga")
    try:
        return _eval(tree)
    except (OverflowError, ZeroDivisionError) as exc:
        raise ToolError(str(exc)) from exc


def format_number(value: Number, max_decimals: int = 10) -> str:
    """Como se escribe en Argentina: miles con punto y decimales con coma (1.234,5)."""
    if isinstance(value, float):
        if value.is_integer() and abs(value) < 1e15:
            value = Fraction(int(value))
        else:
            value = Fraction(value).limit_denominator(10**12)
    negative = value < 0
    value = abs(value)
    # La mitad redondea hacia arriba, como se enseña: `round` lo hace al par y 2,345 salía 2,34.
    scaled = math.floor(value * 10**max_decimals + Fraction(1, 2))
    whole, frac = divmod(scaled, 10**max_decimals)
    frac_text = str(frac).rjust(max_decimals, "0").rstrip("0")
    whole_text = f"{whole:,}".replace(",", ".")
    text = f"{whole_text},{frac_text}" if frac_text else whole_text
    return f"-{text}" if negative and text != "0" else text


def describe(value: Number) -> dict:
    """El resultado para el modelo: el número escrito, si es exacto, y la fracción si no es entera."""
    exact = isinstance(value, Fraction)
    out = {"resultado": format_number(value), "exacto": exact}
    if exact and value.denominator != 1 and value.denominator <= 1000:
        out["fraccion"] = f"{value.numerator}/{value.denominator}"
    if exact and value.denominator != 1 and format_number(value) != format_number(value, 30):
        out["redondeado"] = True
    return out


def _two_decimals(written: str) -> str | None:
    """Un número ya escrito a la argentina, a dos decimales; None si es chico (0,0004 daría 0,00)."""
    whole, _, decimals = written.partition(",")
    if len(decimals) <= 2:
        return None
    try:
        value = Fraction(f"{whole.replace('.', '')}.{decimals}")
    except (ValueError, ZeroDivisionError):
        return None
    return format_number(value, 2) if abs(value) >= 1 else None


def answer_text(result: dict) -> str | None:
    """La respuesta de una cuenta ya resuelta, escrita sin pasar por el modelo.

    El modelo chico copia mal el número que la calculadora le entrega: medido el 19/11/2026 con la
    charla del núcleo, 57 de 72 con la consigna de entonces y 60 de 72 con la mejor que se probó
    (en la app, «5.781» salió «6.781» dos veces seguidas). El resultado se escribe acá, tal cual.

    Returns:
        El texto, o None si `result` no trae un resultado (la cuenta falló): ahí contesta el modelo.
    """
    written = getattr(result, "written", None)
    if isinstance(written, str) and written.strip():
        # La cuenta la encontró host-rs y la respuesta ya vino escrita de allá.
        return written
    value = str(result.get("resultado") or "").strip()
    if not value:
        return None
    lead = f"Da {value}." if result.get("exacto", True) else f"Da aproximadamente {value}."
    notes = []
    short = _two_decimals(value) if result.get("redondeado") else None
    if short is not None:
        # Decimales que no terminan: primero el número que se usa (a dos decimales), después el largo.
        lead = f"Da {short} (con más decimales, {value})."
    if result.get("fraccion") and result.get("redondeado"):
        # Con un decimal que termina («160.114,5») la fracción no agrega nada.
        notes.append(f"Como fracción, {result['fraccion']}.")
    if result.get("redondeado") and short is None:
        notes.append("Está redondeado: los decimales siguen.")
    expression = str(result.get("expresion") or "").strip()
    # La cuenta que se hizo, a la vista: si el enunciado se leyó mal, se nota acá.
    shown = f"\n\n`{expression} = {value}`" if expression else ""
    # Lo que el host convirtió antes de armar la cuenta («3 semanas = 21 días»): sin esto el 21 de
    # la cuenta no se entiende de dónde sale.
    converted = [str(note) for note in result.get("conversiones") or [] if str(note).strip()]
    if converted and shown:
        shown += "\n" + "; ".join(converted) + "."
    return " ".join([lead, *notes]) + shown


# -- encontrar la cuenta en un mensaje en castellano ------------------------------------

_CUE = re.compile(
    r"cu[aá]nto\s+(?:es|da|son|sale|queda|dan|serían?|ser[aá])|calcul|resultado|"
    r"\bsum[aá]|\brest[aá]|multiplic|divid|porcentaje|%|por\s*ciento|ra[ií]z|elevado|al\s+(?:cuadrado|cubo)|=\s*\?",
    re.IGNORECASE,
)
# Un número a la argentina: 1.500.000,25 · 3,5 · 1500 · 0.25 (el punto con grupos de 3 es de miles).
# Los miles van en grupos de 3 justos y no empiezan con 0: «3.14159» y «0.333» son decimales (antes
# «3.14159 * 2» daba 628.318, 12/11/2026).
_NUMBER = r"[1-9]\d{0,2}(?:\.\d{3})+(?![\d.])(?:,\d+)?|\d+,\d+|\d+\.\d+|\d+"


def _plain_number(raw: str) -> str:
    if "," in raw:
        return raw.replace(".", "").replace(",", ".")
    if re.fullmatch(r"[1-9]\d{0,2}(?:\.\d{3})+", raw):
        return raw.replace(".", "")
    return raw


# «23 por 7650 menos el 9 %»: el porcentaje se aplica sobre lo que viene antes. Sólo si eso es un
# número o un producto y no hay una suma antes («100 más 50 menos el 10 %» se lee de dos maneras),
# y no si el porcentaje es de otra cosa («menos el 10 % de 50»).
_AMOUNT = r"\d+(?:\.\d+)?"
_PERCENT_OVER = (
    rf"({_AMOUNT}(?:\s*(?:por|x|×|\*|/)\s*{_AMOUNT})*)\s+(m[aá]s|menos)\s+(?:(?:el|un)\s+)?({_AMOUNT})"
    r"\s*(?:%|por\s*ciento)(?!\s*(?:de|del)\b)"
)
_ADDS_BEFORE = re.compile(r"(?:m[aá]s|menos|[+\-])\s*$")


# «15 % de 200 más 10 %»: ese 200 ya es de otro porcentaje; tomarlo de base hacía desaparecer el 15 %.
_PERCENT_OF_BEFORE = re.compile(r"(?:%|por\s*ciento)\s*(?:de|del)\s*$")


def _percent_over(match: re.Match[str]) -> str:
    before = match.string[: match.start()]
    if _ADDS_BEFORE.search(before) or _PERCENT_OF_BEFORE.search(before):
        return match.group(0)
    sign = "-" if match.group(2) == "menos" else "+"
    return f"({match.group(1)})*(1{sign}{match.group(3)}/100)"


_WORDS: tuple[tuple[str, str | Callable[[re.Match[str]], str]], ...] = (
    (r"ra[ií]z\s+(?:cuadrada\s+)?(?:de\s+)?([\d.]+|\([^()]*\))", r"√(\1)"),
    (_PERCENT_OVER, _percent_over),
    (r"([\d.]+)\s*(?:%|por\s*ciento)\s+(?:de|del)\s+([\d.]+)", r"(\1/100*\2)"),
    (r"\s+al\s+cuadrado", "**2"),
    (r"\s+al\s+cubo", "**3"),
    (r"\s+elevado\s+(?:a\s+)?(?:la\s+)?", "**"),
    (r"\s+dividido\s+(?:(?:por|en|entre)\s+)?", "/"),
    (r"\s+(?:m[aá]s)\s+", "+"),
    (r"\s+menos\s+", "-"),
    (r"(?<=[\d)])\s*(?:por|x|×)\s*(?=[\d(])", "*"),
    (r"(?<=[\d)])\s+sobre\s+(?=[\d(])", "/"),
    (r"÷", "/"),
)
# Con su signo, si lo trae suelto adelante («-5 + 3» contestaba 8); el guion de «fase-2» no es signo.
_EXPRESSION = re.compile(r"(?:(?<![\w)])-)?[\d(√][\d\s.+\-*/%()^,√]*[\d)]")


def plain_numbers(text: str) -> str:
    """El mensaje con los números en punto decimal y sin puntos de miles («1.500,25» → «1500.25»)."""
    return re.sub(_NUMBER, lambda m: _plain_number(m.group(0)), text)


def to_expression(text: str) -> str:
    """El mensaje con los números en punto decimal y las palabras de cuentas como operadores."""
    out = plain_numbers(text.lower())
    # La coma es la de los decimales («2,3»): entre argumentos va «;» (`min(2; 3)`).
    out = out.replace(";", ",")
    for pattern, replacement in _WORDS:
        out = re.sub(pattern, replacement, out)
    return out


# «12/11» o «12/11/2026» pegados: una fecha. «11-2345-6789»: un teléfono. Con «resultado» en el
# mensaje los dos se tomaban por cuentas y el modelo recibía un dato falso (12/11/2026). Sin año,
# cuenta sí si va justo después de «cuánto es» o «calculá» («cuánto es 10/3»); con año, nunca.
_DATE = re.compile(r"(?<![\d/])(\d{1,2})/(\d{1,2})(/\d{2,4})?(?![\d/])")
_PHONE = re.compile(r"(?<![\d-])\d+(?:-\d+){2,}(?![\d-])")
_ASKED_RIGHT_BEFORE = re.compile(r"(?:cu[aá]nto\s+(?:es|da|son|sale|queda|dan)|calcul[aá]\w*)\s*$", re.IGNORECASE)


def _dates_and_phones(text: str) -> set[str]:
    """Las fechas y teléfonos escritos tal cual en el mensaje, salvo los que se piden como cuenta."""
    out: set[str] = set()
    for match in _DATE.finditer(text):
        day, month = int(match.group(1)), int(match.group(2))
        if not (1 <= day <= 31 and 1 <= month <= 12):
            continue
        # Con el año es una fecha siempre: «¿cuánto es 12/11/2026?» contestaba 0,0005384546.
        if match.group(3) or not _ASKED_RIGHT_BEFORE.search(text[: match.start()]):
            out.add(match.group(0))
    out.update(match.group(0) for match in _PHONE.finditer(text))
    return out


# Lo que queda del mensaje al sacarle la cuenta resuelta y todavía es cuenta: otro número, un
# porcentaje, «el doble de». Con algo de esto afuera, lo resuelto es un pedazo y no la respuesta.
_LEFT_OUT = re.compile(r"\d|%|por\s*ciento|\bdoble\b|\btriple\b|\bmitad\b")


def find_calculation(text: str) -> dict | None:
    """La cuenta que pide un mensaje, ya resuelta, o None si no pide ninguna.

    Determinista a propósito: sin pista de cuenta no dispara, y entre los pedazos que parecen
    cuentas elige el más largo que se pueda resolver y que tenga al menos una operación.

    Returns:
        Lo que entrega la calculadora. Con `parcial: True` si en el mensaje quedó cuenta afuera de
        lo que se resolvió («23 por 7.650 menos el 9 %» resuelve `23*7650`): sirve de dato, no de
        respuesta (el 20/11/2026 salió «Da 175.950.» en la app).
    """
    if not _CUE.search(text):
        return None
    not_calculations = _dates_and_phones(text)
    found = {m.group(0).strip() for m in _EXPRESSION.finditer(to_expression(text))}
    # El más largo primero y, a igual largo, el que aparece antes: sin esto el orden dependía del hash.
    expression = to_expression(text)
    candidates = sorted(found, key=lambda c: (-len(c), expression.find(c)))
    failed: dict | None = None
    for candidate in candidates:
        # El signo de adelante no es una operación: «-5» solo no es una cuenta.
        if not re.search(r"[+\-*/%√^]", candidate.lstrip("-")) or re.fullmatch(r"-?[\d.]+", candidate):
            continue
        if candidate in not_calculations:
            continue
        try:
            value = evaluate(candidate)
        except ToolError as exc:
            # Una cuenta bien escrita que no se puede hacer (dividir por cero) se le dice al modelo,
            # para que no invente un resultado; una mal escrita es que no era una cuenta.
            if failed is None and "bien escrita" not in str(exc):
                failed = {"expresion": candidate, "error": str(exc)}
            continue
        partial = _LEFT_OUT.search(expression.replace(candidate, " ", 1)) is not None
        return {"expresion": candidate, **describe(value), **({"parcial": True} if partial else {})}
    return failed


def calculate(params: dict) -> dict:
    """El ejecutor de la herramienta: una expresión, o un mensaje en castellano con una cuenta."""
    raw = str(params.get("expresion") or "")
    try:
        value = evaluate(to_expression(raw))
    except ToolError:
        found = find_calculation(raw)
        if found is None:
            raise
        return found
    return {"expresion": raw.strip(), **describe(value)}


class CalcAnswer(dict):
    """La cuenta que encontró host-rs, con su respuesta ya escrita al lado.

    La respuesta no va adentro del dato a propósito: el dato es lo que lee el modelo cuando
    contesta él, y viaja en la traza del turno que ve la app.
    """

    written: str | None = None


#: host-rs contesta en milisegundos o no está.
_TIMEOUT_SECS = 2.0
#: Causas ya avisadas: se loguea una vez por causa y no una por turno.
_FAILURES: set[str] = set()


def _warn_once(cause: str, message: str, *args: object) -> None:
    if cause not in _FAILURES:
        _FAILURES.add(cause)
        logger.warning(message, *args)


def find_with_host_rs(text: str, post_fn: PostFn | None = None) -> dict | None:
    """La cuenta que pide el mensaje, encontrada y resuelta por host-rs (`daimon-tools/src/calc`).

    Es el primer uso de la calculadora de Rust (29/11/2026): la del chat. Mientras la de Python
    siga viva (la usan los bots, el Peón y las cuentas de enunciado), es también el respaldo: si
    host-rs no contesta, o es un binario anterior que todavía no trae la calculadora, la cuenta la
    busca `find_calculation` y queda dicho en el log. Las dos dan lo mismo: lo comprueban las
    pruebas de los dos lados sobre `calc/paridad_frases.jsonl`.
    """
    from ..bots.schedule import local_tz_name
    from .clock import HostRsTools

    base = host_rs_url()
    try:
        data = HostRsTools(base, post_fn=post_fn, timeout=_TIMEOUT_SECS).detect(text, local_tz_name())
        knows = data.get("tools")
    except Exception as exc:  # noqa: BLE001 — el chat no se queda sin cuentas por host-rs
        _warn_once(
            f"{type(exc).__name__}:{exc}",
            "calculadora: host-rs en %s no contestó /v1/tools/detect (%s); la cuenta la hace Python.",
            base, exc,
        )  # fmt: skip
        return find_calculation(text)
    if not isinstance(knows, list) or "calcular" not in knows:
        # Un host-rs compilado antes de esta mudanza contesta «no disparó» a cualquier cuenta.
        _warn_once(
            "viejo",
            "calculadora: el host-rs de %s es anterior al 29/11/2026 y no trae la calculadora; la cuenta "
            "la hace Python. Recompilalo (cargo build --release) y reiniciá.",
            base,
        )
        return find_calculation(text)
    _FAILURES.clear()
    if data.get("tool") != "calcular" or not isinstance(data.get("result"), dict):
        return None
    found = CalcAnswer(data["result"])
    answer = data.get("answer")
    found.written = answer if isinstance(answer, str) else None
    return found


def build_calculator_tool(post_fn: PostFn | None = None) -> Tool:
    """La calculadora. En el chat dispara por el contenido del mensaje, y ahí la cuenta la busca host-rs.

    Args:
        post_fn: Para probar sin host-rs vivo: ``(url, payload) -> dict``.
    """
    return Tool(
        name="calcular",
        description=(
            "Resuelve una cuenta exacta: + - * / // % ** (o ^), paréntesis, porcentajes y "
            "sqrt, abs, round, min, max, log, ln, sin, cos, tan. Acepta números a la argentina (1.500,25)."
        ),
        parameters={"properties": {"expresion": {"type": "string"}}, "required": ["expresion"]},
        executor=calculate,
        detect=lambda text: find_with_host_rs(text, post_fn),
    )
