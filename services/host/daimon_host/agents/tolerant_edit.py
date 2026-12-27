# Adapted from Cline (Apache-2.0) — original: sdk/packages/core/src/extensions/tools/executors/apply-patch-parser.ts
# (findContext, canonicalize) y de Aider (Apache-2.0) — original: aider/coders/editblock_coder.py
# (replace_part_with_missing_leading_whitespace, find_similar_lines)
"""El reemplazo de `file_edit`, tolerante a lo que un modelo chico erra sin querer.

Las tablas de Aider lo dicen claro: con modelos chicos el cuello es el formato de la
edición, no el modelo. Casi siempre el texto `old` está bien salvo por la sangría, los
espacios al final de línea, una línea en blanco de más o unas comillas "tipográficas".
Cada uno de esos fallos le costaba al agente un paso entero (y a veces la corrida).

Se prueba en orden, y en cada nivel la coincidencia tiene que ser ÚNICA:

1. Exacto, como siempre.
2. Línea por línea, ignorando los espacios al final, las líneas en blanco de los bordes
   y las comillas y guiones tipográficos.
3. Con otra sangría pareja (le faltó o le sobró la misma a todas): se le pone a las
   líneas nuevas la que tienen en el archivo.
4. Sin ninguna sangría, sólo si `new` tiene tantas líneas como `old`: cada línea nueva
   toma la de su par en el archivo.

No se aplica nada "parecido": si no coincide en ninguno, se devuelve el error con el
fragmento más parecido del archivo y sus números de línea, para que el modelo corrija
el `old` en el próximo paso. (El "fuzzy" de Aider, de hecho, está desactivado en su
propio código; el de Cline aplica por similitud, y eso acá es demasiado para escribir.)
"""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher

# Lo que un modelo escribe "lindo" y el código tiene plano (de `canonicalize` de Cline).
_PLAIN = str.maketrans(
    {
        "‐": "-",
        "‑": "-",
        "‒": "-",
        "–": "-",
        "—": "-",
        "−": "-",
        "“": '"',
        "”": '"',
        "„": '"',
        "«": '"',
        "»": '"',
        "‘": "'",
        "’": "'",
        "‛": "'",
        " ": " ",
        " ": " ",
    }
)
#: Desde qué parecido se muestra el fragmento más cercano (el umbral de Aider).
SIMILAR_ENOUGH = 0.6
_CONTEXT_LINES = 2


class EditNotApplied(ValueError):
    """`old` no se pudo ubicar una sola vez; el mensaje es para el modelo."""


@dataclass(frozen=True)
class EditDone:
    """El texto ya editado y, si no fue exacto, cómo coincidió."""

    text: str
    how: str = ""


def apply_edit(text: str, old: str, new: str) -> EditDone:
    """Reemplaza `old` por `new` una sola vez, tolerando espacios y sangría.

    Raises:
        EditNotApplied: `old` no aparece, o aparece más de una vez en el nivel que coincidió.
    """
    found = text.count(old)
    if found == 1:
        return EditDone(text.replace(old, new, 1))
    if found > 1:
        raise EditNotApplied(f"`old` aparece {found} veces: ampliá el contexto para que sea único")

    lines = text.splitlines(keepends=True)
    bodies = [line.rstrip("\r\n") for line in lines]
    old_lines, lead, trail = _without_blank_edges([line.rstrip("\r") for line in old.split("\n")])
    new_lines = [line.rstrip("\r") for line in new.split("\n")] if new else []
    if new.endswith("\n"):
        new_lines = new_lines[:-1]
    # Las líneas en blanco que se le sacaron a `old` se le sacan también a `new`: si no,
    # se agregaban al archivo (el `old` cubre menos líneas que las que vuelven).
    new_lines, _, _ = _without_blank_edges(new_lines, lead, trail)

    if old_lines:
        for match in (_loose, _reindented, _unindented):
            done = match(lines, bodies, old_lines, new_lines)
            if done is not None:
                return done
    raise EditNotApplied(_miss(text, bodies, old_lines, new))


def _plain(line: str) -> str:
    return unicodedata.normalize("NFC", line).translate(_PLAIN).rstrip()


def _without_blank_edges(
    lines: list[str], lead: int | None = None, trail: int | None = None
) -> tuple[list[str], int, int]:
    """Las líneas sin las en blanco de los bordes (como mucho `lead`/`trail`), y cuántas se sacaron."""
    start, end = 0, len(lines)
    while start < end and not lines[start].strip() and (lead is None or start < lead):
        start += 1
    while end > start and not lines[end - 1].strip() and (trail is None or len(lines) - end < trail):
        end -= 1
    return lines[start:end], start, len(lines) - end


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip())


def _windows(bodies: list[str], size: int) -> range:
    return range(len(bodies) - size + 1)


def _single(hits: list[int], how: str) -> int | None:
    if len(hits) > 1:
        raise EditNotApplied(
            f"`old` coincide {how} {len(hits)} veces (líneas {', '.join(str(hit + 1) for hit in hits[:5])}): "
            "ampliá el contexto para que sea único"
        )
    return hits[0] if hits else None


def _replace(lines: list[str], start: int, size: int, new_lines: list[str], how: str) -> EditDone:
    last = lines[start + size - 1]
    ending = last[len(last.rstrip("\r\n")) :]
    newline = "\r\n" if lines[start].endswith("\r\n") else "\n"
    block = newline.join(new_lines) + ending if new_lines else ""
    return EditDone("".join(lines[:start]) + block + "".join(lines[start + size :]), how)


def _loose(lines: list[str], bodies: list[str], old: list[str], new: list[str]) -> EditDone | None:
    """Nivel 2: espacios al final, líneas en blanco de los bordes, comillas y guiones."""
    how = "ignorando espacios al final de línea, comillas o guiones"
    wanted = [_plain(line) for line in old]
    hits = [i for i in _windows(bodies, len(old)) if [_plain(b) for b in bodies[i : i + len(old)]] == wanted]
    start = _single(hits, how)
    return None if start is None else _replace(lines, start, len(old), new, how)


def _reindented(lines: list[str], bodies: list[str], old: list[str], new: list[str]) -> EditDone | None:
    """Nivel 3: la misma sangría de más o de menos en todas las líneas (el de Aider)."""
    how = "con otra sangría"
    # Se le saca a `old` y a `new` la sangría que comparten, y se busca cuánta tiene en el archivo.
    shared = min((_indent(line) for line in [*old, *new] if line.strip()), default=0)
    old = [line[shared:] if line.strip() else "" for line in old]
    new = [line[shared:] if line.strip() else "" for line in new]
    hits: list[tuple[int, str]] = []
    for i in _windows(bodies, len(old)):
        prefixes: set[str] = set()
        for body, part in zip(bodies[i : i + len(old)], old, strict=True):
            have, want = _plain(body), _plain(part)
            if not want:
                if have.strip():
                    break
                continue
            if not have.endswith(want) or have[: len(have) - len(want)].strip():
                break
            prefixes.add(have[: len(have) - len(want)])
        else:
            if len(prefixes) == 1:
                hits.append((i, prefixes.pop()))
    found = _single([i for i, _ in hits], how)
    if found is None:
        return None
    prefix = dict(hits)[found]
    return _replace(lines, found, len(old), [prefix + line if line.strip() else line for line in new], how)


def _unindented(lines: list[str], bodies: list[str], old: list[str], new: list[str]) -> EditDone | None:
    """Nivel 4: sin sangría ninguna; sólo con una línea nueva por cada vieja."""
    if len(new) != len(old):
        return None
    how = "con otra sangría"
    wanted = [_plain(line).strip() for line in old]
    hits = [i for i in _windows(bodies, len(old)) if [_plain(b).strip() for b in bodies[i : i + len(old)]] == wanted]
    start = _single(hits, how)
    if start is None:
        return None
    window = bodies[start : start + len(old)]
    return _replace(
        lines,
        start,
        len(old),
        [body[: _indent(body)] + line.strip() if line.strip() else "" for body, line in zip(window, new, strict=True)],
        how,
    )


def _miss(text: str, bodies: list[str], old: list[str], new: str) -> str:
    """El error para el modelo: qué pasó y, si hay, el fragmento más cercano numerado."""
    parts = ["`old` no aparece en el archivo"]
    if new.strip() and new.strip() in text:
        parts.append("; el texto nuevo ya está: quizás el cambio ya se aplicó")
    best = _closest(bodies, old)
    if best is not None:
        start, end = max(0, best - _CONTEXT_LINES), min(len(bodies), best + len(old) + _CONTEXT_LINES)
        numbered = "\n".join(f"{n + 1}: {bodies[n]}" for n in range(start, end))
        parts.append(
            f".\nLo más parecido está en la línea {best + 1}"
            + (f" a {best + len(old)}" if len(old) > 1 else "")
            + f" (con dos de contexto):\n{numbered}"
        )
    parts.append("\nCopiá `old` tal cual está en el archivo (leelo con file_read si hace falta).")
    return "".join(parts)


def _closest(bodies: list[str], old: list[str]) -> int | None:
    """Dónde empieza el fragmento más parecido a `old`, si se parece lo suficiente."""
    if not old or len(old) > len(bodies):
        return None
    wanted = "\n".join(_plain(line).strip() for line in old)
    best, best_ratio = 0, 0.0
    for i in _windows(bodies, len(old)):
        chunk = "\n".join(_plain(line).strip() for line in bodies[i : i + len(old)])
        ratio = SequenceMatcher(None, wanted, chunk).ratio()
        if ratio > best_ratio:
            best, best_ratio = i, ratio
    return best if best_ratio >= SIMILAR_ENOUGH else None
