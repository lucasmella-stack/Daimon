"""La página como la lee el modelo: el árbol de accesibilidad de Playwright, recortado.

`page.aria_snapshot(mode="ai")` es lo mismo que usa Playwright MCP: roles, nombres, texto y una
referencia por elemento (`[ref=e12]`, `[ref=f1e2]` dentro de un iframe) que después se clickea
con `aria-ref=e12`. Ve los diálogos y los iframes, que la lista de 120 elementos de antes no veía.

Entero no entra: el 3/11 una nota de Wikipedia dio 620 mil caracteres, dolarhoy 116 mil y una
búsqueda de Bing 25 mil, contra una ventana local de 16384 tokens. Así que, como browser-use y
nanobrowser, se queda con lo que está en pantalla y cerca (una pantalla más abajo), sin las URLs,
y con un tope. Un diálogo abierto (el cartel de cookies) va primero: es lo que hay que cerrar.
"""

from __future__ import annotations

import re

#: Unos 4000 tokens: deja lugar al objetivo, los pasos y la respuesta en la ventana local.
MAX_TREE_CHARS = 12_000
#: Una línea de texto larguísima (un párrafo entero) no aporta más que su comienzo.
MAX_LINE_CHARS = 400

_BOX = re.compile(r" \[box=(-?\d+),(-?\d+),(\d+),(\d+)\]")
_POINTER = re.compile(r" \[cursor=pointer\]")
#: Contenedores sin nombre ni texto, e imágenes sin nombre: sólo estructura, cuestan tokens.
_EMPTY = re.compile(r"^- (generic|img)( \[[a-z]+\])*( \[ref=[a-z0-9]+\])?:?$")
_DIALOG = re.compile(r"^- (dialog|alertdialog)\b")


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def _visible_lines(tree: str, viewport_height: int, above: int, below: int) -> list[str]:
    """Las líneas cerca de la pantalla, sin cajas ni URLs. Lo que se deja afuera se lleva a sus hijos."""
    out: list[str] = []
    hidden_at: int | None = None
    for raw in tree.splitlines():
        indent = _indent(raw)
        if hidden_at is not None:
            if indent > hidden_at:
                continue
            hidden_at = None
        stripped = raw.strip()
        if stripped.startswith("- /url:"):
            continue
        line = raw
        box = _BOX.search(line)
        if box:
            y, width, height = int(box.group(2)), int(box.group(3)), int(box.group(4))
            if width == 0 or height == 0 or y + height < -above or y > viewport_height + below:
                hidden_at = indent
                continue
            line = _BOX.sub("", line)
        line = _POINTER.sub("", line)
        if _EMPTY.match(line.strip()):
            continue
        if len(line) > MAX_LINE_CHARS:
            line = line[:MAX_LINE_CHARS] + "…"
        out.append(line)
    return out


def _dialogs_first(lines: list[str]) -> tuple[list[str], list[str]]:
    """Separa los diálogos abiertos del resto, cada uno con sus hijos y sin la sangría de afuera."""
    dialogs: list[str] = []
    rest: list[str] = []
    inside_at: int | None = None
    for line in lines:
        indent = _indent(line)
        if inside_at is not None and indent > inside_at:
            dialogs.append(line[inside_at:])
            continue
        inside_at = None
        if _DIALOG.match(line.strip()):
            inside_at = indent
            dialogs.append(line[indent:])
        else:
            rest.append(line)
    return dialogs, rest


def compact_tree(
    tree: str,
    viewport_height: int,
    *,
    above: int = 200,
    below: int | None = None,
    max_chars: int = MAX_TREE_CHARS,
) -> str:
    """El árbol (`aria_snapshot(mode="ai", boxes=True)`) listo para el prompt.

    Args:
        tree: El árbol con cajas; las cajas son relativas a la pantalla, en píxeles CSS.
        viewport_height: El alto de la pantalla.
        above: Cuánto de lo que quedó arriba se sigue mostrando.
        below: Cuánto de lo que viene abajo; por defecto, una pantalla.
        max_chars: El tope; lo que pasa se corta y se avisa.
    """
    lines = _visible_lines(tree, viewport_height, above, viewport_height if below is None else below)
    dialogs, rest = _dialogs_first(lines)
    parts = []
    if dialogs:
        parts.append("Diálogo abierto (cerralo primero):\n" + "\n".join(dialogs))
    parts.append("\n".join(rest))
    text = "\n\n".join(parts)
    if len(text) > max_chars:
        text = text[:max_chars].rsplit("\n", 1)[0] + "\n(recortado: lo que sigue se ve bajando con scroll)"
    return text
