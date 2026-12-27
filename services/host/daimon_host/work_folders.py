"""Qué carpeta de la persona es un proyecto y cuál no.

«buscame una imagen random en descargas» y después «fijate» hicieron `git init` en
~/Descargas (154 MB), una copia de 343 MB y un README que nadie pidió. Su decisión: en una carpeta
que no es un proyecto Daimon no trabaja como en un repo, busca en ella lo que se le pide.

Personales son la carpeta de la persona y las de `user-dirs.dirs` (Descargas, Documentos, Escritorio,
Imágenes…), tengan o no un `.git`; y cualquier otra sin git que tenga archivos pero ninguno de código
ni de proyecto. Una carpeta vacía es un proyecto que empieza.
"""

from __future__ import annotations

import itertools
import re
import subprocess
import unicodedata
from pathlib import Path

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


def personal_dirs(home: Path | None = None) -> frozenset[Path]:
    """La carpeta de la persona y las suyas de siempre (las de `user-dirs.dirs` y las por defecto)."""
    base = (home or Path.home()).resolve()
    dirs = {base, *(base / name for name in _DEFAULT_DIRS)}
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


def _plain(text: str) -> str:
    decomposed = unicodedata.normalize("NFD", text.lower())
    return "".join(char for char in decomposed if unicodedata.category(char) != "Mn")


def named_folder(text: str, personal: frozenset[Path], *, home: Path | None = None) -> Path | None:
    """La carpeta de la persona que nombra el pedido («buscá en descargas…»), o `None`.

    Lucas, 9/12: si el pedido dice «en descargas» y la carpeta elegida es otra, Daimon va a la que se
    le dijo, como haría Claude. Vale una ruta escrita (`~/Descargas`, `/home/…`) que exista (la de un
    archivo vale por su carpeta), o el
    nombre de una carpeta suya de siempre (en castellano o en inglés) después de «en», «de»…
    Nunca la carpeta de la persona entera.
    """
    base = (home or Path.home()).resolve()
    for written in _NAMED_PATH.findall(text):
        path = Path(written.rstrip(".")).expanduser() if not written.startswith("~") else base / written[2:].rstrip(".")
        # La ruta de un archivo («resumí ~/Descargas/factura.pdf») nombra la carpeta donde está.
        # Nunca la raíz: «/ayuda» no es un archivo de `/`.
        folder = path if path.is_dir() else path.parent
        if folder.is_dir() and folder.resolve() not in (base, Path(folder.anchor)):
            return folder.resolve()
    by_name = {_plain(path.name): path for path in personal if path != base and path.is_dir()}
    for word in _NAMED_WORD.findall(_plain(text)):
        for names in _SAME_FOLDER:
            if word not in names:
                continue
            for name in names:
                if name in by_name:
                    return by_name[name]
    return None
