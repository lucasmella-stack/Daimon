"""Las pruebas de lo que tocó el agente, corridas cuando quiere cerrar.

En los 60 arreglos reales del banco de la historia (11/11) Gemma cerró con las pruebas en rojo en
48 y le sobraban pasos (usó 10 de mediana sobre 60). Corría la suite entera, que vencía o ya venía
roja por cosas ajenas, o le pasaba a vitest el archivo fuente en vez de su prueba. Acá se buscan
las pruebas de los archivos que cambió (su prueba por nombre y las que lo importan), se corren
desde la carpeta de su proyecto y, si fallan, se le objeta el cierre con la salida.

Se prende con `DAIMON_CLOSE_TESTS=1`. El perfil de código de Mellum lo trae prendido y todo el
banco de Mellum corrió con él; con Gemma (11/11) no cambió las resueltas.
"""

from __future__ import annotations

import json
import os
import re
import shlex
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path

#: Cómo se llama un archivo de prueba en Python y en JavaScript/TypeScript.
TEST_FILE = re.compile(r"(^test_.*\.py$|_test\.py$|\.(test|spec)\.[cm]?[jt]sx?$)")
#: Carpetas que no son del proyecto: dependencias instaladas, compilados, el runtime de Daimon.
SKIP_DIRS = frozenset({"node_modules", ".venv", "venv", ".git", "dist", "build", "__pycache__", ".daimon-runtime"})
#: Cuántos archivos de prueba se miran por proyecto (un monorepo grande no se lee entero al cerrar).
_MAX_SCANNED = 3_000
_MAX_TEST_BYTES = 200_000
#: Cuántas pruebas se corren por proyecto: las de lo tocado, no la suite.
_MAX_TESTS_PER_PROJECT = 8
#: Lo que entra de la salida en la objeción: la cola, que es donde pytest y vitest dicen qué falló.
_TAIL_CHARS = 2_000
_PYTHON_MARKERS = ("pyproject.toml", "setup.py", "setup.cfg", "pytest.ini")
_JS_SUFFIXES = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts")
#: pytest sale con 5 cuando no juntó ninguna prueba: no es un rojo.
_NO_TESTS_COLLECTED = "exit=5"


@dataclass(frozen=True)
class RelatedRun:
    """Un comando de pruebas y la carpeta (relativa al workspace, "" la raíz) desde donde se corre."""

    cwd: str
    command: str


#: Corre un `RelatedRun` y devuelve la salida como `run_command` (`exit=N` en la primera línea).
Runner = Callable[[RelatedRun], Awaitable[str]]


def related_tests(root: Path, touched: list[str]) -> list[RelatedRun]:
    """Las pruebas de los archivos `touched` (rutas relativas a `root`), agrupadas por proyecto."""
    base = root.resolve()
    groups: dict[tuple[str, str], set[str]] = {}
    for rel in touched:
        path = (base / rel).resolve()
        if not path.is_file() or not path.is_relative_to(base):
            continue
        found = _for_file(base, path)
        if found is None:
            continue
        project, runner, tests = found
        groups.setdefault((project.relative_to(base).as_posix(), runner), set()).update(
            t.relative_to(project).as_posix() for t in tests
        )
    runs = []
    for (cwd, runner), tests in sorted(groups.items()):
        if tests:
            files = " ".join(shlex.quote(t) for t in sorted(tests)[:_MAX_TESTS_PER_PROJECT])
            runs.append(RelatedRun(cwd="" if cwd == "." else cwd, command=f"{runner} {files}"))
    return runs


def close_tests_check(root: Path, touched: Callable[[], list[str]], run: Runner) -> Callable[[], Awaitable[str]]:
    """El `CloseCheck` del agente: vacío si las pruebas de lo tocado pasan, la objeción si no."""

    async def check() -> str:
        failures = []
        for related in related_tests(root, touched()):
            output = await run(related)
            if not output.startswith(("exit=0", _NO_TESTS_COLLECTED)):
                failures.append((related, output))
        return _objection(failures)

    return check


def _objection(failures: list[tuple[RelatedRun, str]]) -> str:
    if not failures:
        return ""
    budget = _TAIL_CHARS // len(failures)
    parts = []
    for related, output in failures:
        where = f"   (en {related.cwd})" if related.cwd else ""
        tail = output if len(output) <= budget else "…" + output[-budget:]
        parts.append(f"$ {related.command}{where}\n{tail}")
    return (
        "Todavía no cierres: corrí las pruebas de los archivos que cambiaste y fallan.\n\n"
        + "\n\n".join(parts)
        + "\n\nArreglá el código hasta que pasen (podés correr el mismo comando con run_command y `cwd`). "
        "Si una falla por algo que no tiene que ver con tu cambio (un archivo que no está, la red), "
        "cerrá diciendo cuál prueba es y por qué."
    )


def _for_file(base: Path, path: Path) -> tuple[Path, str, list[Path]] | None:
    """El proyecto de `path`, con qué se prueba y sus pruebas; None si no se sabe probar."""
    if path.suffix == ".py":
        project = _nearest(base, path, _PYTHON_MARKERS) or base
        runner = "python -m pytest -q"
    elif path.suffix in _JS_SUFFIXES:
        project = _nearest(base, path, ("package.json",))
        runner = _js_runner(project) if project is not None else None
        if project is None or runner is None:
            return None
    else:
        return None
    if TEST_FILE.search(path.name):
        return project, runner, [path]
    return project, runner, _tests_using(project, path)


def _nearest(base: Path, path: Path, markers: tuple[str, ...]) -> Path | None:
    for folder in [path.parent, *path.parent.parents]:
        if any((folder / marker).is_file() for marker in markers):
            return folder
        if folder == base:
            return None
    return None


def _js_runner(project: Path) -> str | None:
    try:
        data = json.loads((project / "package.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    declared = {
        name for key in ("dependencies", "devDependencies") if isinstance(data.get(key), dict) for name in data[key]
    }
    if "vitest" in declared:
        return "npx vitest run"
    if "jest" in declared:
        return "npx jest"
    return None


def _tests_using(project: Path, path: Path) -> list[Path]:
    """Las pruebas del proyecto que llevan el nombre de `path` o lo importan."""
    stem = path.parent.name if path.stem in {"__init__", "index"} else path.stem
    word = re.escape(stem)
    if path.suffix == ".py":
        names = {f"test_{stem}.py", f"{stem}_test.py"}
        imports = re.compile(
            rf"^[ \t]*(?:from[ \t]+[\w.]*\b{word}\b[\w.]*[ \t]+import\b|import[ \t]+[\w., \t]*\b{word}\b"
            rf"|from[ \t]+[\w.]+[ \t]+import[ \t]+[^\n]*\b{word}\b)",
            re.MULTILINE,
        )
    else:
        names = set()
        imports = re.compile(rf"""(?:from|import|require\()\s*\(?\s*['"][^'"\n]*/{word}(?:\.[cm]?[jt]sx?)?['"]""")
    found = []
    for test in _test_files(project):
        if test.name in names or (path.suffix != ".py" and test.name.startswith(f"{stem}.")):
            found.append(test)
            continue
        try:
            text = test.read_bytes()[:_MAX_TEST_BYTES].decode("utf-8", errors="replace")
        except OSError:
            continue
        if imports.search(text):
            found.append(test)
    return found


def _test_files(project: Path) -> list[Path]:
    files: list[Path] = []
    scanned = 0
    for folder, dirs, names in os.walk(project):
        # `os.walk` no entra a los enlaces a carpetas; un archivo enlazado puede apuntar afuera.
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
        for name in sorted(names):
            scanned += 1
            if scanned > _MAX_SCANNED:
                return files
            test = Path(folder) / name
            if TEST_FILE.search(name) and not test.is_symlink():
                files.append(test)
    return files


#: Lo que dice vitest cuando le pasan un archivo que no es una prueba (Gemma, 26 de 60 arreglos el 11/11).
_NOT_A_TEST = "No test files found"
_SUITE_SUBCOMMANDS = frozenset({"run", "test"})


def source_hint(root: Path, workdir: Path, tokens: list[str], output: str) -> str | None:
    """Si a vitest le pasaron un archivo fuente: cuáles son sus pruebas (o cómo llamar la que falta)."""
    if _NOT_A_TEST not in output:
        return None
    base = root.resolve()
    hints = []
    for token in tokens[1:]:
        path = (workdir / token).resolve()
        if path.suffix not in _JS_SUFFIXES or TEST_FILE.search(path.name) or not path.is_file():
            continue
        if not path.is_relative_to(base):
            continue
        runs = related_tests(base, [path.relative_to(base).as_posix()])
        if runs:
            hints.append(
                f"`{token}` no es un archivo de prueba. Las pruebas que lo usan se corren con {_commands(runs)}."
            )
        else:
            name = Path(token).with_name(f"{path.stem}.test{path.suffix}").as_posix()
            hints.append(f"`{token}` no es un archivo de prueba y ninguna prueba lo usa: escribí `{name}`.")
    return " ".join(hints) or None


def timeout_hint(root: Path, tokens: list[str], touched: list[str]) -> str | None:
    """Si venció la suite entera (sin archivo de prueba): las pruebas de lo tocado, o que nombre una."""
    if not _whole_suite(tokens):
        return None
    runs = related_tests(root, touched)
    lead = "La suite entera tarda más que el tope: "
    if runs:
        return f"{lead}corré sólo las pruebas de lo que cambiaste, {_commands(runs)}."
    return f"{lead}pasale al comando el archivo de prueba que te importa."


def _whole_suite(tokens: list[str]) -> bool:
    """`pytest`, `vitest run`, `npm test`… sin nada que elija qué pruebas correr."""
    for index, token in enumerate(tokens):
        name = Path(token).name
        if name in {"pytest", "vitest", "jest"} or (
            name == "test" and index > 0 and tokens[0] in {"npm", "pnpm", "yarn"}
        ):
            rest = [t for t in tokens[index + 1 :] if t not in _SUITE_SUBCOMMANDS]
            return not any(not t.startswith("-") for t in rest)
    return False


def _commands(runs: list[RelatedRun]) -> str:
    return ", ".join(f"`{run.command}`" + (f" (cwd `{run.cwd}`)" if run.cwd else "") for run in runs)


def idle_test_run(workdir: Path, tokens: list[str]) -> str | None:
    """Correr a mano un archivo de pruebas que sólo define funciones no prueba nada: decirlo.

    22/11, en la app: sin pytest, Mellum «verificó» con `python3 test_mat.py`, que sale 0 sin ejecutar
    ninguna prueba; cerró diciendo «verificado» y el revisor lo aprobó.
    """
    if len(tokens) < 2 or not Path(tokens[0]).name.startswith("python") or not tokens[1].endswith(".py"):
        return None
    name = Path(tokens[1]).name
    if not TEST_FILE.search(name) or not name.endswith(".py"):
        return None
    try:
        text = (workdir / tokens[1]).read_text(encoding="utf-8", errors="replace")[:_MAX_TEST_BYTES]
    except OSError:
        return None
    if "__main__" in text or not re.search(r"(?m)^\s*(async\s+)?def test", text):
        return None
    return (
        f"`{name}` sólo define pruebas: correrlo así no corrió ninguna prueba (por eso salió 0). Para probar: "
        f"`python -m pytest {tokens[1]}`. Si pytest no está, al cerrar decí que no pudiste verificar."
    )
