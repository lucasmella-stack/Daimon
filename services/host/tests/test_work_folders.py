"""Qué carpeta de la persona es un proyecto y cuál no.

«buscame una imagen random en descargas» y después «fijate» hicieron `git init` en ~/Descargas
(154 MB), una copia de 343 MB y un README que nadie pidió. En una carpeta que no es un proyecto,
Daimon busca lo que se le pide y nada más.
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest

from daimon_host import work_folders
from daimon_host.agent_runtime import cli_agents
from daimon_host.work_folders import is_personal_folder, named_folder, personal_dirs, windows_path


def _git_init(folder: Path) -> None:
    subprocess.run(["git", "init", "-q", "-b", "main", str(folder)], check=True)


def test_personal_dirs_are_home_and_the_xdg_folders_of_the_person(tmp_path):
    home = tmp_path / "home"
    (home / ".config").mkdir(parents=True)
    (home / ".config" / "user-dirs.dirs").write_text(
        '# comentario\nXDG_DOWNLOAD_DIR="$HOME/Bajadas"\nXDG_DESKTOP_DIR="/otra/parte/Escritorio"\n',
        encoding="utf-8",
    )

    dirs = personal_dirs(home)

    assert home.resolve() in dirs
    assert (home / "Bajadas").resolve() in dirs
    assert Path("/otra/parte/Escritorio") in dirs
    # Sin el archivo valen los nombres de siempre, en castellano y en inglés.
    assert (home / "Descargas").resolve() in dirs
    assert (home / "Downloads").resolve() in dirs
    assert (home / "Documentos").resolve() in dirs


def test_a_folder_of_photos_and_notes_is_personal(tmp_path):
    fotos = tmp_path / "fotos"
    fotos.mkdir()
    (fotos / "playa.png").write_bytes(b"\x89PNG")
    (fotos / "notas.txt").write_text("hola\n", encoding="utf-8")
    (fotos / "chat-export.json").write_text("{}", encoding="utf-8")

    assert is_personal_folder(fotos, frozenset()) is True


@pytest.mark.parametrize(
    "marker", ["package.json", "pyproject.toml", "Cargo.toml", "main.py", "index.html", "Makefile"]
)
def test_a_folder_with_code_or_a_project_file_is_a_project(tmp_path, marker):
    proyecto = tmp_path / "proyecto"
    proyecto.mkdir()
    (proyecto / "notas.txt").write_text("hola\n", encoding="utf-8")
    (proyecto / marker).write_text("x\n", encoding="utf-8")

    assert is_personal_folder(proyecto, frozenset()) is False


def test_an_empty_folder_is_a_new_project(tmp_path):
    nuevo = tmp_path / "nuevo"
    nuevo.mkdir()

    assert is_personal_folder(nuevo, frozenset()) is False


def test_a_git_repo_is_a_project_and_so_is_a_folder_inside_one(tmp_path):
    repo = tmp_path / "repo"
    (repo / "docs").mkdir(parents=True)
    (repo / "docs" / "notas.txt").write_text("hola\n", encoding="utf-8")
    _git_init(repo)

    assert is_personal_folder(repo, frozenset()) is False
    assert is_personal_folder(repo / "docs", frozenset()) is False


def test_downloads_is_personal_even_with_a_script_inside(tmp_path):
    descargas = tmp_path / "Descargas"
    descargas.mkdir()
    (descargas / "instalar.sh").write_text("echo hola\n", encoding="utf-8")

    assert is_personal_folder(descargas, frozenset({descargas.resolve()})) is True


def test_a_personal_dir_stays_personal_even_with_its_own_git(tmp_path):
    # 8/12 03:18: un host viejo volvió a hacer `git init` en ~/Descargas y con eso pasaba por
    # proyecto. Descargas, Documentos y los demás son de la persona aunque tengan un `.git`.
    descargas = tmp_path / "Descargas"
    descargas.mkdir()
    (descargas / "foto.png").write_bytes(b"\x89PNG")
    _git_init(descargas)

    assert is_personal_folder(descargas, frozenset({descargas.resolve()})) is True


def test_downloads_inside_a_dotfiles_repo_is_still_personal(tmp_path):
    home = tmp_path / "home"
    descargas = home / "Descargas"
    descargas.mkdir(parents=True)
    _git_init(home)

    assert is_personal_folder(descargas, frozenset({descargas.resolve()})) is True


# ── la carpeta que nombra el pedido ─────────────────────────────────────────────────────────
# «que vaya a la carpeta que se le dijo; si está en
# otra, que avise, pero que no levante un repo».


def _home_with_dirs(tmp_path: Path) -> tuple[Path, frozenset[Path]]:
    home = tmp_path / "home"
    for name in ("Descargas", "Documentos", "Imágenes", "Escritorio"):
        (home / name).mkdir(parents=True)
    return home, personal_dirs(home)


@pytest.mark.parametrize(
    ("text", "name"),
    [
        ("buscame una imagen random en descargas", "Descargas"),
        ("fijate en mis Documentos si está el contrato", "Documentos"),
        ("qué hay en la carpeta de imágenes", "Imágenes"),
        ("buscá en la carpeta imagenes la foto de la playa", "Imágenes"),
        ("abrí lo que bajé en Downloads", "Descargas"),  # el nombre en inglés es la misma carpeta
        ("traeme las fotos del escritorio", "Escritorio"),
    ],
)
def test_the_request_names_a_folder_of_the_person(tmp_path, text, name):
    home, personal = _home_with_dirs(tmp_path)

    found = named_folder(text, personal, home=home)

    assert found == ((home / name).resolve() if name else None)


@pytest.mark.parametrize(
    "text",
    [
        "arreglá el botón de guardar",
        "agregá los documentos de la API al README",  # «los documentos» del proyecto, no la carpeta
        "fijate",
        "hacé las descargas más rápidas",  # habla de una función, no de la carpeta
    ],
)
def test_a_request_without_a_folder_names_none(tmp_path, text):
    home, personal = _home_with_dirs(tmp_path)

    assert named_folder(text, personal, home=home) is None


def test_a_path_written_in_the_request_is_that_folder(tmp_path):
    home, personal = _home_with_dirs(tmp_path)
    fotos = home / "Imágenes" / "viaje 2026"
    fotos.mkdir()

    assert named_folder("buscá en ~/Descargas el pdf", personal, home=home) == (home / "Descargas").resolve()
    assert named_folder(f"mirá {home}/Documentos, porfa", personal, home=home) == (home / "Documentos").resolve()
    assert named_folder("mirá en ~/no-existe", personal, home=home) is None


def test_a_file_written_in_the_request_names_its_folder(tmp_path):
    home, personal = _home_with_dirs(tmp_path)
    (home / "Descargas" / "factura.pdf").write_bytes(b"%PDF")

    assert named_folder("resumí ~/Descargas/factura.pdf", personal, home=home) == (home / "Descargas").resolve()
    assert named_folder(f"abrí {home}/Documentos/notas.txt", personal, home=home) == (home / "Documentos").resolve()
    # Un archivo suelto en la carpeta de la persona no la nombra entera, y una carpeta que no existe tampoco.
    assert named_folder("leé ~/lista.txt", personal, home=home) is None
    assert named_folder("leé ~/no-existe/lista.txt", personal, home=home) is None
    # Una palabra con barra («/ayuda», «/v1») no lleva a la raíz de la compu.
    assert named_folder("probá /ayuda y /v1", personal, home=home) is None


def test_the_home_itself_is_never_the_named_folder(tmp_path):
    home, personal = _home_with_dirs(tmp_path)

    assert named_folder(f"buscá en {home.name}", personal, home=home) is None


# ── el agente que sólo lee puede leer la carpeta en el lugar, y nadie más ────────────────────


def _context(workspace: Path, *, read_in_place: bool) -> dict:
    return {"run": {"workspace": str(workspace), "policy": {"read_in_place": read_in_place}}}


def test_a_run_marked_read_in_place_reads_the_personal_folder_where_it_is(tmp_path, monkeypatch):
    descargas = tmp_path / "home" / "Descargas"
    descargas.mkdir(parents=True)
    monkeypatch.setenv("DAIMON_EXTERNAL_ROOTS", str(tmp_path / "home"))

    assert cli_agents._read_in_place(_context(descargas, read_in_place=True)) == descargas.resolve()


def test_without_the_mark_the_folder_outside_daimon_is_refused(tmp_path, monkeypatch):
    descargas = tmp_path / "home" / "Descargas"
    descargas.mkdir(parents=True)
    monkeypatch.setenv("DAIMON_EXTERNAL_ROOTS", str(tmp_path / "home"))

    assert cli_agents._read_in_place(_context(descargas, read_in_place=False)) is None
    with pytest.raises(RuntimeError):
        cli_agents._workspace_for_context(_context(descargas, read_in_place=True))


def test_reading_in_place_stays_under_the_allowed_roots(tmp_path, monkeypatch):
    afuera = tmp_path / "etc"
    afuera.mkdir()
    monkeypatch.setenv("DAIMON_EXTERNAL_ROOTS", str(tmp_path / "home"))

    with pytest.raises(RuntimeError):
        cli_agents._read_in_place(_context(afuera, read_in_place=True))


# ── Windows: rutas con disco y espacios, y carpetas que OneDrive mudó ────────────────────────


@pytest.mark.parametrize(
    ("text", "found"),
    [
        (
            r"está en C:\Users\María José\Documentos\clave groq.txt, conectate",
            r"C:\Users\María José\Documentos\clave groq.txt",
        ),
        (r"mirá C:\Users\María José\Documentos y contame", r"C:\Users\María José\Documentos"),
        (r'leé "D:\cosas\lista.txt".', r"D:\cosas\lista.txt"),
        # Si nada de eso existe, vale lo escrito hasta el primer espacio: para decir cuál no está.
        (r"abrí C:\no\esta.txt porfa", r"C:\no\esta.txt"),
        ("probá con https://daimon.soy/x o con a:b", None),
    ],
)
def test_a_windows_path_is_read_with_its_spaces(monkeypatch, text, found):
    real = {r"C:\Users\María José\Documentos\clave groq.txt", r"C:\Users\María José\Documentos", r"D:\cosas\lista.txt"}
    monkeypatch.setattr(Path, "exists", lambda self: str(self) in real)

    assert windows_path(text) == (Path(found) if found else None)


def test_a_personal_folder_answers_to_its_name_in_both_languages(tmp_path):
    home = tmp_path / "home"
    (home / "Documents").mkdir(parents=True)
    personal = personal_dirs(home)

    assert work_folders.own_folder("documentos", personal, home.resolve()) == (home / "Documents").resolve()
    assert work_folders.own_folder("descargas", personal, home.resolve()) is None  # no está en el disco


def test_on_windows_the_folders_are_where_the_system_says(tmp_path, monkeypatch):
    # Con OneDrive, `~\Documents` sigue estando, vacía, y los documentos de la persona están en otra parte.
    cloud = tmp_path / "OneDrive"
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(work_folders, "is_windows", lambda: True)
    monkeypatch.setattr(work_folders, "_windows_dirs", lambda: [cloud / "Documents", cloud / "Desktop"])

    dirs = personal_dirs()

    assert (cloud / "Documents").resolve() in dirs and (tmp_path / "Documents").resolve() not in dirs
    assert (tmp_path / "Downloads").resolve() in dirs  # de ésa el sistema no dijo nada


@pytest.mark.skipif(os.name != "nt", reason="lee el registro de Windows")
def test_the_real_registry_names_folders_that_exist():
    found = work_folders._windows_dirs()
    assert found and all("%" not in str(path) for path in found)
    assert any(path.is_dir() for path in found), found
