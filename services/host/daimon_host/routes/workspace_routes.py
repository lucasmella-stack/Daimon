"""El Editor sobre una carpeta propia, fuera del repo de Daimon: listar, leer y guardar.

`/v1/editor/*` (host-rs) sólo ve la instalación: abrir `~/Documentos/tienda` en el Editor mostraba
los archivos de Daimon (experimento del 16/11). Acá la carpeta se elige por ruta absoluta, con las
mismas raíces que el modo Work (`DAIMON_EXTERNAL_ROOTS`, por defecto la carpeta personal), y:

- nada sale de la carpeta elegida, ni con `..` ni por un enlace simbólico;
- las carpetas de claves que el encierro del agente tapa (`sandbox.secret_paths`) no se listan,
  no se leen y no sirven de raíz;
- un binario o un archivo enorme no se abre como texto.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from ..agents.sandbox import secret_paths
from ..coding_workflow import external_roots_from_env
from ..paths import DAIMON_ROOT
from ..text_files import write_text

#: Lo que no se lista: pesado, generado o del control de versiones.
SKIP_DIRS = frozenset(
    {
        ".git",
        "node_modules",
        ".venv",
        "venv",
        "__pycache__",
        ".mypy_cache",
        ".pytest_cache",
        ".ruff_cache",
        "dist",
        "build",
        "target",
        ".next",
        ".turbo",
        ".cache",
    }
)
MAX_ENTRIES = 5_000
MAX_DEPTH = 8
MAX_READ_BYTES = 2_000_000
MAX_WRITE_BYTES = 2_000_000
MAX_IMAGE_BYTES = 20_000_000
#: Las imágenes que el Editor muestra en vez de abrirlas como texto. El SVG no: es texto y se edita.
IMAGE_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".ico": "image/x-icon",
    ".avif": "image/avif",
}


class WriteRequest(BaseModel):
    root: str = Field(min_length=1, max_length=4_000)
    path: str = Field(min_length=1, max_length=4_000)
    content: str = Field(max_length=MAX_WRITE_BYTES)


def _secrets() -> list[Path]:
    return [secret.resolve() for secret in secret_paths()]


def _is_secret(path: Path, secrets: list[Path]) -> bool:
    return any(path == secret or path.is_relative_to(secret) for secret in secrets)


def _root(raw: str) -> Path:
    """La carpeta pedida, si es absoluta, existe, está bajo una raíz permitida y no es de claves."""
    candidate = Path(raw)
    if not candidate.is_absolute():
        raise HTTPException(status_code=400, detail="La carpeta tiene que ser una ruta absoluta.")
    root = candidate.resolve()
    allowed = [DAIMON_ROOT.resolve(), *(base.resolve() for base in external_roots_from_env())]
    if not any(root == base or root.is_relative_to(base) for base in allowed):
        raise HTTPException(status_code=403, detail="La carpeta queda fuera de las raíces permitidas.")
    if _is_secret(root, _secrets()):
        raise HTTPException(status_code=403, detail="Esa carpeta guarda claves: no se abre desde el Editor.")
    if not root.is_dir():
        raise HTTPException(status_code=404, detail=f"La carpeta no existe: {root}")
    return root


def _target(root: Path, raw: str) -> Path:
    """Un archivo de la carpeta: relativo, sin salir de ella (tampoco por un enlace) y sin claves."""
    relative = Path(raw)
    if relative.is_absolute() or not raw.strip():
        raise HTTPException(status_code=400, detail="La ruta tiene que ser relativa a la carpeta.")
    target = (root / relative).resolve()
    if not target.is_relative_to(root):
        raise HTTPException(status_code=400, detail="La ruta sale de la carpeta.")
    if _is_secret(target, _secrets()):
        raise HTTPException(status_code=403, detail="Ese archivo guarda claves: no se abre desde el Editor.")
    return target


def _tree(root: Path) -> list[dict[str, Any]]:
    secrets = _secrets()
    budget = [MAX_ENTRIES]

    def walk(folder: Path, depth: int) -> list[dict[str, Any]]:
        try:
            entries = sorted(os.scandir(folder), key=lambda e: (not e.is_dir(follow_symlinks=False), e.name.lower()))
        except OSError:
            return []
        nodes: list[dict[str, Any]] = []
        for entry in entries:
            if budget[0] <= 0:
                break
            # Un enlace no se sigue: puede apuntar afuera de la carpeta.
            if entry.is_symlink() or entry.name in SKIP_DIRS:
                continue
            path = Path(entry.path)
            if _is_secret(path.resolve(), secrets):
                continue
            budget[0] -= 1
            relative = path.relative_to(root).as_posix()
            if entry.is_dir(follow_symlinks=False):
                children = walk(path, depth + 1) if depth < MAX_DEPTH else []
                nodes.append({"name": entry.name, "path": relative, "isDir": True, "children": children})
            else:
                nodes.append({"name": entry.name, "path": relative, "isDir": False})
        return nodes

    return walk(root, 0)


def build_workspace_router() -> APIRouter:
    router = APIRouter(prefix="/v1/workspace", tags=["workspace"])

    @router.get("/files")
    def list_files(root: str) -> list[dict[str, Any]]:
        return _tree(_root(root))

    @router.get("/read")
    def read_file(root: str, path: str) -> dict[str, str]:
        target = _target(_root(root), path)
        if not target.is_file():
            raise HTTPException(status_code=404, detail="No es un archivo.")
        if target.stat().st_size > MAX_READ_BYTES:
            raise HTTPException(status_code=413, detail="El archivo es demasiado grande para abrirlo acá.")
        data = target.read_bytes()
        try:
            return {"content": data.decode("utf-8")}
        except UnicodeDecodeError as exc:
            raise HTTPException(status_code=415, detail="No es un archivo de texto.") from exc

    @router.get("/image")
    def read_image(path: str, root: str = "") -> Response:
        """Los bytes de una imagen de la carpeta (sin `root`, del repo de Daimon), para mostrarla.

        Sólo imágenes por extensión: no es una puerta para bajar cualquier binario.
        """
        target = _target(_root(root or str(DAIMON_ROOT)), path)
        media_type = IMAGE_TYPES.get(target.suffix.lower())
        if media_type is None:
            raise HTTPException(status_code=415, detail="No es una imagen que el Editor sepa mostrar.")
        if not target.is_file():
            raise HTTPException(status_code=404, detail="No es un archivo.")
        if target.stat().st_size > MAX_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail="La imagen es demasiado grande para mostrarla acá.")
        # `nosniff`: el navegador la trata como la imagen que dice ser, nunca como página.
        return Response(target.read_bytes(), media_type=media_type, headers={"X-Content-Type-Options": "nosniff"})

    @router.post("/write")
    def write_file(request: WriteRequest) -> dict[str, bool]:
        target = _target(_root(request.root), request.path)
        if target.is_dir():
            raise HTTPException(status_code=400, detail="Es una carpeta.")
        target.parent.mkdir(parents=True, exist_ok=True)
        write_text(target, request.content)
        return {"ok": True}

    return router
