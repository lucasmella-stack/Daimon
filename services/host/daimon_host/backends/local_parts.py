"""Quién hace qué en el modelo local, dicho por los servidores que lo sirven.

Daimon-O («origin») es el modelo local de Daimon: cuatro modelos que trabajan juntos. El núcleo
(`scripts/start-nucleo.sh`) sirve tres —el que conversa, el que lee el texto de una captura y el
que describe una imagen— y el modelo de código programa. Para la persona es uno solo; qué modelo
ocupa cada lugar se le pregunta al servidor (`GET /v1/models` trae el archivo que cargó cada
alias) en vez de escribirlo en la app, que mentía apenas el núcleo corría con otros.
"""

from __future__ import annotations

import json
import re
import threading
import time
import urllib.request
from collections.abc import Callable
from pathlib import PurePath
from typing import Any

#: El alias con que el núcleo sirve al que conversa. Debe coincidir con `scripts/start-nucleo.sh`
#: y con `DAIMON_O` en apps/shell/src/app/models.ts.
DAIMON_O_ALIAS = "daimon-charla"
DAIMON_O_NAME = "Daimon-O"

#: Cuánto se recuerda lo que sirve un servidor: la lista de modelos se consulta seguido.
_TTL_SECONDS = 30.0
_TIMEOUT_SECONDS = 1.5

#: Cuantización y formato al final del nombre de un GGUF (`-Q4_K_M`, `_q4_0`, `.F16`).
_QUANT = re.compile(r"(?i)[-_.](?:i?q\d[a-z0-9_]*|[fb]f?(?:16|32)|fp(?:16|32))(?=[-_.]|$)")
#: Sufijos que dicen la variante de entrenamiento, no el modelo.
_VARIANT = re.compile(r"(?i)[-_.](?:it|instruct|chat)(?=[-_.]|$)")

#: Nombres legibles de los modelos que se conocen: el comienzo del archivo ya limpio, cómo se
#: escribe, y cuántas palabras de lo que sigue son parte del nombre (el tamaño o la versión).
_KNOWN: tuple[tuple[str, str, int], ...] = (
    ("gemma 4 ", "Gemma 4", 1),
    ("glm ocr", "GLM-OCR", 0),
    ("qwen3vl ", "Qwen3-VL", 1),
    ("qwen3 vl ", "Qwen3-VL", 1),
    ("mellum", "Mellum", 1),
)

FetchJson = Callable[[str], Any]


def display_name(alias: str) -> str | None:
    """El nombre para la persona de un alias que es un modelo de Daimon, o None."""
    return DAIMON_O_NAME if alias == DAIMON_O_ALIAS else None


def model_name_from_file(path: str) -> str:
    """El modelo que hay en un GGUF, leído de su nombre: «gemma-4-E2B_q4_0-it.gguf» → «Gemma 4 E2B».

    Uno que no se conoce queda con el nombre del archivo, limpio: mejor feo que equivocado.
    """
    stem = PurePath(path).name
    stem = stem[:-5] if stem.lower().endswith(".gguf") else stem
    stem = _VARIANT.sub("", _QUANT.sub("", stem))
    clean = " ".join(re.split(r"[-_]+", stem)).strip()
    lowered = clean.lower() + " "
    for prefix, name, keep in _KNOWN:
        if lowered.startswith(prefix):
            rest = clean[len(prefix.rstrip()) :].split()[:keep]
            return " ".join([name, *rest])
    return clean


def _get_json(url: str) -> Any:
    with urllib.request.urlopen(url, timeout=_TIMEOUT_SECONDS) as response:  # noqa: S310 — servidor local configurado
        return json.loads(response.read())


def _file_of(entry: dict[str, Any]) -> str | None:
    """El archivo que cargó un alias, según los argumentos con que el servidor lo lanzó."""
    status = entry.get("status")
    args = status.get("args") if isinstance(status, dict) else None
    if not isinstance(args, list):
        return None
    for index, arg in enumerate(args[:-1]):
        if arg in ("-m", "--model") and isinstance(args[index + 1], str):
            return args[index + 1]
    return None


_lock = threading.Lock()
_cache: dict[str, tuple[float, dict[str, str]]] = {}


def forget() -> None:
    """Olvida lo recordado (lo usan los tests)."""
    with _lock:
        _cache.clear()


def served_files(base_url: str, *, fetch: FetchJson | None = None) -> dict[str, str]:
    """El archivo de cada alias que sirve un servidor en modo de varios modelos; vacío si no lo dice."""
    root = base_url.rstrip("/")
    root = root if root.endswith("/v1") else f"{root}/v1"
    now = time.monotonic()
    with _lock:
        cached = _cache.get(root)
        if cached and now < cached[0]:
            return cached[1]
    files: dict[str, str] = {}
    try:
        listing = (fetch or _get_json)(f"{root}/models")
        for entry in listing.get("data") or []:
            file = _file_of(entry) if isinstance(entry, dict) else None
            if file and isinstance(entry.get("id"), str):
                files[entry["id"]] = file
    except (OSError, ValueError, AttributeError, TypeError):
        files = {}
    with _lock:
        _cache[root] = (now + _TTL_SECONDS, files)
    return files


def parts_of(local: Any, captioner: Any, engine: Any, *, fetch: FetchJson | None = None) -> list[dict[str, str]]:
    """Quién conversa, quién lee capturas, quién describe imágenes y quién programa.

    Sólo lo que un servidor confirma: un alias configurado que nadie sirve no figura. Vacío cuando
    el modelo local es uno solo (no hay partes que nombrar).
    """
    chat_alias = getattr(local, "model_id", None)
    chat_url = getattr(local, "base_url", None)
    if not isinstance(chat_alias, str) or not isinstance(chat_url, str):
        return []
    chat_file = served_files(chat_url, fetch=fetch).get(chat_alias)
    if not chat_file:
        return []
    parts = [{"role": "chat", "alias": chat_alias, "name": model_name_from_file(chat_file)}]
    vision_url = getattr(captioner, "base_url", None)
    if isinstance(vision_url, str):
        vision_files = served_files(vision_url, fetch=fetch)
        for role, alias in (
            ("ocr", getattr(captioner, "ocr_model", None)),
            ("describe", getattr(captioner, "describe_model", None)),
        ):
            if isinstance(alias, str) and alias in vision_files:
                parts.append({"role": role, "alias": alias, "name": model_name_from_file(vision_files[alias])})
    profile = getattr(engine, "profile", None)
    code_alias = getattr(profile, "alias", None)
    if isinstance(code_alias, str) and code_alias and code_alias != chat_alias:
        code_file = getattr(profile, "gguf", None)
        name = model_name_from_file(code_file) if isinstance(code_file, str) and code_file else code_alias
        parts.append({"role": "code", "alias": code_alias, "name": name})
    return parts
