"""Qué carpeta de la persona es un proyecto y cuál no.

«buscame una imagen random en descargas» y después «fijate» hicieron `git init` en
~/Descargas (154 MB), una copia de 343 MB y un README que nadie pidió. Su decisión: en una carpeta
que no es un proyecto Daimon no trabaja como en un repo, busca en ella lo que se le pide.

Personales son la carpeta de la persona y las de `user-dirs.dirs` (Descargas, Documentos, Escritorio,
Imágenes…), tengan o no un `.git`; y cualquier otra sin git que tenga archivos pero ninguno de código
ni de proyecto. Una carpeta vacía es un proyecto que empieza.
"""

from __future__ import annotations

import contextlib
import itertools
import os
import re
import subprocess
import unicodedata
from pathlib import Path

from .procesos import is_windows

#: Los nombres de siempre, por si `user-dirs.dirs` no está o dice otra cosa.
_DEFAULT_DIRS = (
    "Desktop",
    "Documents",
    "Downloads",
    "Music",
    "Pictures",
    "Public",
    "Templates",
    "Videos",
    "Escritorio",
    "Documentos",
    "Descargas",
    "Música",
    "Imágenes",
    "Público",
    "Plantillas",
    "Vídeos",
)

_USER_DIR_LINE = re.compile(r'^\s*XDG_[A-Z]+_DIR\s*=\s*"([^"]*)"')

#: Archivos que dicen «acá hay un proyecto».
PROJECT_MARKERS = frozenset(
    {
        "package.json",
        "pyproject.toml",
        "setup.py",
        "setup.cfg",
        "requirements.txt",
        "Pipfile",
        "Cargo.toml",
        "go.mod",
        "pom.xml",
        "build.gradle",
        "build.gradle.kts",
        "settings.gradle",
        "Makefile",
        "CMakeLists.txt",
        "Gemfile",
        "composer.json",
        "deno.json",
        "pubspec.yaml",
        "mix.exs",
        "Dockerfile",
        "docker-compose.yml",
        "AGENTS.md",
        "CLAUDE.md",
        ".editorconfig",
    }
)

#: Extensiones de código: un archivo así arriba de todo ya es un proyecto.
CODE_SUFFIXES = frozenset(
    {
        ".py",
        ".js",
        ".mjs",
        ".cjs",
        ".ts",
        ".tsx",
        ".jsx",
        ".rs",
        ".go",
        ".java",
        ".kt",
        ".c",
        ".h",
        ".cc",
        ".cpp",
        ".hpp",
        ".cs",
        ".rb",
        ".php",
        ".swift",
        ".sh",
        ".html",
        ".css",
        ".scss",
        ".vue",
        ".svelte",
        ".lua",
        ".dart",
        ".scala",
        ".ex",
        ".exs",
        ".zig",
        ".sql",
        ".ipynb",
    }
)

#: Más allá de esto no se sigue mirando: una carpeta enorme sin código a la vista es personal.
_MAX_ENTRIES = 2_000


#: Escritorio, Documentos, Imágenes, Música, Videos y Descargas, como los llama el registro de Windows.
_SHELL_FOLDERS = (
    "Desktop",
    "Personal",
    "My Pictures",
    "My Music",
    "My Video",
    "{374DE290-123F-4565-9164-39C4925E467B}",
)


def _windows_dirs() -> list[Path]:
    """Dónde están de verdad en Windows: con OneDrive, el escritorio y los documentos no cuelgan de la carpeta de la persona."""
    import winreg

    found = []
    with winreg.OpenKey(  # type: ignore[attr-defined]
        winreg.HKEY_CURRENT_USER,  # type: ignore[attr-defined]
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders",
    ) as key:
        for name in _SHELL_FOLDERS:
            with contextlib.suppress(FileNotFoundError):  # nunca se movió: vale la de siempre
                found.append(Path(os.path.expandvars(winreg.QueryValueEx(key, name)[0])))  # type: ignore[attr-defined]
    return found


def personal_dirs(home: Path | None = None) -> frozenset[Path]:
    """La carpeta de la persona y las suyas de siempre (las que dice el sistema y las por defecto)."""
    base = (home or Path.home()).resolve()
    dirs = {base, *(base / name for name in _DEFAULT_DIRS)}
    if home is None and is_windows():
        moved = _windows_dirs()
        names = {path.name.lower() for path in moved}
        return frozenset(path.resolve() for path in (*(d for d in dirs if d.name.lower() not in names), *moved))
    try:
        text = (base / ".config" / "user-dirs.dirs").read_text(encoding="utf-8")
    except OSError:
        text = ""
    for line in text.splitlines():
        match = _USER_DIR_LINE.match(line)
        if match:
            dirs.add(Path(match.group(1).replace("$HOME", str(base))))
    return frozenset(path.resolve() for path in dirs)


def _git_toplevel(folder: Path) -> Path | None:
    result = subprocess.run(
        ["git", "-C", str(folder), "rev-parse", "--show-toplevel"],
        capture_output=True,
        text=True,
        check=False,
    )
    return Path(result.stdout.strip()).resolve() if result.returncode == 0 else None


def is_personal_folder(folder: Path, personal: frozenset[Path]) -> bool:
    """¿Es una carpeta de la persona (fotos, descargas, documentos) y no un proyecto de código?"""
    resolved = folder.resolve()
    # Primero las de la persona: un `.git` en Descargas (el 8/12 lo dejó un host viejo) no la
    # vuelve proyecto.
    if resolved in personal:
        return True
    top = _git_toplevel(resolved)
    if top is not None:
        return False
    try:
        entries = list(itertools.islice(resolved.iterdir(), _MAX_ENTRIES))
    except OSError:
        # Sin poder mirarla, leerla es lo seguro.
        return True
    if not entries:
        return False
    return not any(entry.name in PROJECT_MARKERS or entry.suffix.lower() in CODE_SUFFIXES for entry in entries)


#: Cómo se nombra cada carpeta de la persona, en castellano y en inglés (sin tildes).
_SAME_FOLDER = (
    ("descargas", "downloads"),
    ("documentos", "documents"),
    ("escritorio", "desktop"),
    ("imagenes", "pictures"),
    ("musica", "music"),
    ("videos",),
    ("plantillas", "templates"),
    ("publico", "public"),
)

#: «en descargas», «de mis documentos», «en la carpeta de imágenes», «del escritorio».
_NAMED_WORD = re.compile(
    r"\b(?:en|de|del|desde|al|a|dentro\s+de|por)\s+"
    r"(?:(?:la|el|mi|mis|tu|tus)\s+)?"
    r"(?:carpeta\s+(?:de\s+)?(?:(?:la|el|mi|mis)\s+)?)?"
    r"([a-z]+)\b"
)
_NAMED_PATH = re.compile(r"(?<![\w/])(~?/[^\s,;:!?¿¡\"'()]+)")
#: `C:\Users\Ana María\x.txt`: desde el disco hasta donde no puede seguir una ruta (los espacios sí pueden).
_WINDOWS_PATH = re.compile(r"""(?<![\w/\\])(?:[A-Za-z]:[\\/]|~\\)[^"'«»`<>|*?\r\n]*""")


def _plain(text: str) -> str:
    decomposed = unicodedata.normalize("NFD", text.lower())
    return "".join(char for char in decomposed if unicodedata.category(char) != "Mn")


def windows_path(text: str) -> Path | None:
    """La ruta de Windows escrita en `text`: lo más largo que exista desde el disco, y si nada existe, hasta el espacio."""
    match = _WINDOWS_PATH.search(text)
    if match is None:
        return None
    words = match[0].split(" ")
    options = [Path(" ".join(words[:end]).rstrip(".,;:!)")).expanduser() for end in range(len(words), 0, -1)]
    return next((path for path in options if path.exists()), options[-1])


def own_folder(name: str, personal: frozenset[Path], base: Path) -> Path | None:
    """La carpeta de siempre que la persona llama así, esté su nombre en castellano o en inglés."""
    by_name = {_plain(path.name): path for path in personal if path != base and path.is_dir()}
    names = next((names for names in _SAME_FOLDER if name in names), ())
    return next((by_name[other] for other in names if other in by_name), None)


def named_folder(text: str, personal: frozenset[Path], *, home: Path | None = None) -> Path | None:
    """La carpeta de la persona que nombra el pedido («buscá en descargas…»), o `None`.

    Lucas, 9/12: si el pedido dice «en descargas» y la carpeta elegida es otra, Daimon va a la que se
    le dijo. Vale una ruta escrita (`~/Descargas`, `/home/…`) que exista (la de un
    archivo vale por su carpeta), o el
    nombre de una carpeta suya de siempre (en castellano o en inglés) después de «en», «de»…
    Nunca la carpeta de la persona entera.
    """
    base = (home or Path.home()).resolve()
    written = [
        base / w[2:].rstrip(".") if w.startswith("~") else Path(w.rstrip(".")) for w in _NAMED_PATH.findall(text)
    ]
    if is_windows() and (on_windows := windows_path(text)):
        written = [on_windows]
    for path in written:
        # La ruta de un archivo («resumí ~/Descargas/factura.pdf») nombra la carpeta donde está.
        # Nunca la raíz: «/ayuda» no es un archivo de `/`.
        folder = (path if path.is_dir() else path.parent).resolve()
        if folder.is_dir() and folder not in (base, Path(folder.anchor)):
            return folder
    folders = (own_folder(word, personal, base) for word in _NAMED_WORD.findall(_plain(text)))
    return next((folder for folder in folders if folder), None)
