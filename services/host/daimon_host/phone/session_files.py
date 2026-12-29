"""La Carpeta de una sesión de Código desde el teléfono.

Listar, leer y guardar archivos de la copia de trabajo de la sesión, nada más. Las guardas son las de
las herramientas del agente (`agents/workspace_tools._resolve`) y las del editor de host-rs
(`editor.rs`): una ruta relativa, sin `..`, que después de resolver los enlaces siga dentro de la copia.
Un enlace que apunta afuera se muestra como enlace y no se sigue.
"""

from __future__ import annotations

import hashlib
import os
from pathlib import Path, PurePosixPath
from typing import Any

from ..procesos import swap

#: Lo que no se muestra: el repo de git y carpetas de dependencias que nadie edita a mano.
SKIP_NAMES = frozenset({".git", "node_modules", ".venv", "__pycache__", ".daimon-runtime"})
#: Hasta cuánto se lee o se guarda: un archivo de código, no un volcado.
MAX_BYTES = 1024 * 1024


class SessionFileError(ValueError):
    """Una ruta o un archivo que no se puede usar; el motivo es para la persona."""


class SessionFileConflict(SessionFileError):
    """El archivo cambió desde que se leyó: guardar lo pisaría."""


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def resolve(root: Path, rel: str) -> Path:
    """La ruta absoluta de `rel` dentro de `root`, ya con los enlaces resueltos.

    Raises:
        SessionFileError: Absoluta, con `..`, con barras invertidas o `~`, o que resuelta queda afuera.
    """
    raw = (rel or "").strip()
    if "\\" in raw or raw.startswith("~"):
        raise SessionFileError("Esa ruta no vale.")
    pure = PurePosixPath(raw)
    if pure.is_absolute() or ".." in pure.parts:
        raise SessionFileError("Esa ruta queda fuera de la copia de la sesión.")
    base = root.resolve()
    resolved = (base / pure).resolve()
    if not resolved.is_relative_to(base):
        raise SessionFileError("Esa ruta queda fuera de la copia de la sesión.")
    return resolved


def _relative(root: Path, path: Path) -> str:
    return path.relative_to(root.resolve()).as_posix()


def list_dir(root: Path, rel: str) -> list[dict[str, Any]]:
    """Un nivel de la carpeta: carpetas primero y después archivos, cada grupo por nombre."""
    target = resolve(root, rel)
    if not target.is_dir():
        raise SessionFileError("Esa carpeta no existe.")
    base = root.resolve()
    entries: list[dict[str, Any]] = []
    with os.scandir(target) as scan:
        for entry in scan:
            if entry.name in SKIP_NAMES:
                continue
            path = Path(entry.path)
            # `is_symlink` primero: un enlace no se sigue ni se recorre (como `editor.rs`).
            if entry.is_symlink():
                kind, size = "link", 0
            elif entry.is_dir(follow_symlinks=False):
                kind, size = "dir", 0
            else:
                kind, size = "file", entry.stat(follow_symlinks=False).st_size
            entries.append({"name": entry.name, "path": path.relative_to(base).as_posix(), "type": kind, "size": size})
    entries.sort(key=lambda item: (item["type"] != "dir", item["name"].lower()))
    return entries


def read_file(root: Path, rel: str) -> dict[str, Any]:
    """El texto de un archivo, con su hash para guardar sin pisar cambios ajenos."""
    target = resolve(root, rel)
    if not target.is_file():
        raise SessionFileError("Ese archivo no existe.")
    size = target.stat().st_size
    if size > MAX_BYTES:
        raise SessionFileError("Pasa de 1 MB: abrilo en la PC.")
    data = target.read_bytes()
    try:
        content = data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise SessionFileError("No es un archivo de texto.") from exc
    return {"path": _relative(root, target), "content": content, "sha256": _sha256(data), "size": size}


def write_file(root: Path, rel: str, content: str, *, expected_sha256: str | None) -> dict[str, Any]:
    """Guarda el texto. Si el archivo existe y no es el que se leyó (`expected_sha256`), no lo pisa.

    Raises:
        SessionFileConflict: Cambió desde que se leyó.
        SessionFileError: Ruta afuera, carpeta que no existe, o más de 1 MB.
    """
    data = content.encode("utf-8")
    if len(data) > MAX_BYTES:
        raise SessionFileError("Pasa de 1 MB.")
    target = resolve(root, rel)
    if target.is_dir():
        raise SessionFileError("Eso es una carpeta.")
    # La carpeta tiene que existir ya: desde el teléfono no se arman árboles nuevos.
    if not target.parent.is_dir():
        raise SessionFileError("Esa carpeta no existe.")
    if target.exists():
        # Uno que existe sólo se guarda con el hash de lo que se leyó: sin él, se pisaría a ciegas.
        if expected_sha256 is None:
            raise SessionFileConflict("Ese archivo ya existe: abrilo para editarlo.")
        if _sha256(target.read_bytes()) != expected_sha256:
            raise SessionFileConflict("El archivo cambió desde que lo abriste: volvé a abrirlo.")
    # Primero a un temporal al lado y después se reemplaza: un corte no deja el archivo a medias.
    temporary = target.with_name(f".{target.name}.daimon-tmp")
    temporary.write_bytes(data)
    swap(temporary, target)
    return {"path": _relative(root, target), "sha256": _sha256(data), "size": len(data)}
