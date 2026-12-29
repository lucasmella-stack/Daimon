"""El entorno de pruebas de una corrida: lo que hace falta para que el agente pueda verificar.

El agente trabaja en un worktree, una copia del repo hecha con git: no trae el `.venv`
ni el `node_modules` de la persona. Con WCP (21 y 23/10/2026) no pudo correr ni un
test: `pytest` y `python` no estaban en el PATH, y `uv run pytest` quería bajar las
dependencias sin red. Y usar el `.venv` de la persona no sirve: con el proyecto
instalado como editable, los tests importarían el código de la persona y no el de la
corrida, y darían verde sin haber probado nada.

Lucas eligió (23/10) que Daimon instale solo, siempre, antes de que trabaje quien
escribe o revisa. La instalación corre encerrada como los comandos del agente
(`sandbox.py`: sin las claves, con la carpeta personal descartable) pero con red, y
escribe además sólo en el entorno y en la caché del instalador. Es lo mismo que haría
la persona con `uv sync` o `pnpm install`.

El entorno de Python vive fuera del worktree (`.daimon-runtime/test-envs`): dentro
ensuciaría el diff de la corrida. Los comandos del agente lo encuentran por el PATH y
`uv run` lo usa tal cual, sin sincronizar ni ir a la red (que adentro no hay).

Se prepara una vez por worktree y por versión de las dependencias: el revisor usa lo
que dejó el escritor. Si no se puede, el motivo se le dice al agente desde el principio
para que no gaste pasos intentando instalar.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import shutil
import tomllib
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path

from ..child_env import sanitized_child_environment
from ..paths import DAIMON_RUNTIME
from ..procesos import is_windows
from .sandbox import SandboxUnavailable, sandbox_prefix

logger = logging.getLogger(__name__)

#: Techo de la instalación: con la caché caliente tarda segundos; en frío, minutos.
PREPARE_TIMEOUT_S = 600.0
_TEST_EXTRAS = ("dev", "test", "tests", "testing")
_DEV_REQUIREMENTS = ("requirements-dev.txt", "dev-requirements.txt", "requirements-test.txt", "requirements_dev.txt")

#: Corre un paso: (argv, cwd, entorno, carpetas donde escribe) -> (código, salida).
Runner = Callable[[list[str], Path, dict[str, str], tuple[Path, ...]], Awaitable[tuple[int, str]]]


@dataclass(frozen=True)
class VerifyEnvironment:
    """Lo que quedó: si está listo, qué decirle al agente y el entorno para sus comandos."""

    ready: bool = False
    note: str = ""
    env: dict[str, str] = field(default_factory=dict)
    # Con qué se verifica: los comandos de la raíz y de cada subproyecto (los usa el relevo).
    verify_commands: tuple[str, ...] = ()
    # Monorepo: el entorno de cada subproyecto de Python, por carpeta relativa (`WorkspaceTools.env_by_dir`).
    by_dir: dict[str, dict[str, str]] = field(default_factory=dict)

    def verify_runs(self) -> tuple[tuple[str, str], ...]:
        """Qué correr para verificar y desde dónde: la raíz y cada subproyecto preparado.

        Hasta el 12/11 el verificador en paralelo y el relevo corrían sólo los comandos de la raíz,
        y en un monorepo (el host de Daimon vive en services/host) sus pruebas no corrían nunca.
        """
        return (
            *(("", command) for command in self.verify_commands),
            *((sub, SUBPROJECT_TESTS) for sub in sorted(self.by_dir)),
        )


#: Cómo se verifica un subproyecto de Python preparado: desde su carpeta, con su entorno.
SUBPROJECT_TESTS = "python -m pytest -x -q"


@dataclass
class _Plan:
    kinds: list[str] = field(default_factory=list)
    steps: list[tuple[list[str], dict[str, str]]] = field(default_factory=list)
    writable: list[Path] = field(default_factory=list)
    env: dict[str, str] = field(default_factory=dict)
    path_head: list[str] = field(default_factory=list)
    how: list[str] = field(default_factory=list)
    missing: str = ""


_locks: dict[str, asyncio.Lock] = {}


async def prepare_test_environment(
    root: Path,
    *,
    runtime_dir: Path | None = None,
    run: Runner | None = None,
    timeout_s: float = PREPARE_TIMEOUT_S,
) -> VerifyEnvironment:
    """Instala lo que el repo declara para correr sus pruebas, una vez por versión de sus dependencias."""
    root = root.resolve()
    key = hashlib.sha1(str(root).encode()).hexdigest()[:16]
    home = (runtime_dir or DAIMON_RUNTIME / "test-envs") / key
    async with _locks.setdefault(key, asyncio.Lock()):
        subprojects = _subprojects(root)
        manifests = _manifests(root) + [
            f"{sub}/{name}" for sub in subprojects[:_MAX_SUBPROJECTS] for name in _manifests(root / sub)
        ]
        loose = not manifests and _loose_python(root)
        if not manifests and not loose:
            return VerifyEnvironment()
        fingerprint = _fingerprint(root, manifests)
        marker = home / "preparado.json"
        cached = _read_marker(marker, fingerprint)
        if cached is not None:
            return cached
        runner = run or _sandboxed_runner(timeout_s)
        result = (
            await _execute(root, _plan(root, home / "venv"), runner)
            if _manifests(root) or loose
            else VerifyEnvironment(ready=True)
        )
        by_dir: dict[str, dict[str, str]] = {}
        notes = [result.note] if result.note else []
        if len(subprojects) > _MAX_SUBPROJECTS:
            notes.append(
                f"Hay más de {_MAX_SUBPROJECTS} subproyectos de Python: preparé los primeros {_MAX_SUBPROJECTS} "
                f"({', '.join(subprojects[:_MAX_SUBPROJECTS])})."
            )
            subprojects = subprojects[:_MAX_SUBPROJECTS]
        # Un solo plazo para toda la preparación: con varios subproyectos, cada uno con el suyo, la
        # corrida podía esperar una hora antes del primer paso del agente (/optimus, 11/11).
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout_s
        for sub in subprojects:
            if loop.time() >= deadline:
                notes.append(f"No preparé `{sub}`: se terminó el plazo de la preparación ({timeout_s:g} s).")
                continue
            prepared = await _execute(root / sub, _python_plan(root / sub, home / "venvs" / _slug(sub)), runner)
            if prepared.ready:
                by_dir[sub] = prepared.env
                notes.append(
                    f"En `{sub}` (Python) las pruebas se corren desde su carpeta: run_command con "
                    f'cwd="{sub}" y `python -m pytest`.'
                )
            else:
                notes.append(f"No pude preparar `{sub}`: {prepared.note}")
        result = VerifyEnvironment(
            ready=result.ready,
            note=" ".join(notes),
            env=result.env,
            verify_commands=result.verify_commands,
            by_dir=by_dir,
        )
        home.mkdir(parents=True, exist_ok=True)
        marker.write_text(
            json.dumps(
                {
                    "fingerprint": fingerprint,
                    "ready": result.ready,
                    "note": result.note,
                    "env": result.env,
                    "verify_commands": list(result.verify_commands),
                    "by_dir": result.by_dir,
                }
            ),
            encoding="utf-8",
        )
        return result


#: Carpetas donde no se buscan subproyectos: dependencias, entornos y salidas de build.
_NOT_SUBPROJECTS = frozenset(
    {"node_modules", ".venv", "venv", "dist", "build", "target", "__pycache__", ".daimon-runtime"}
)
_SUBPROJECT_DEPTH = 3
_MAX_SUBPROJECTS = 6


def _subprojects(root: Path) -> list[str]:
    """Las carpetas (hasta 3 niveles, sin la raíz) con su propio `pyproject.toml`: un monorepo.

    Sólo Python: el JavaScript de un monorepo se instala desde la raíz (workspaces de pnpm o npm).
    """
    found: list[str] = []
    for current, dirs, files in os.walk(root):
        depth = len(Path(current).relative_to(root).parts)
        dirs[:] = sorted(
            d for d in dirs if not d.startswith(".") and d not in _NOT_SUBPROJECTS and depth < _SUBPROJECT_DEPTH
        )
        if depth and "pyproject.toml" in files:
            found.append(Path(current).relative_to(root).as_posix())
            if len(found) > _MAX_SUBPROJECTS:  # uno de más: así se sabe que hubo que cortar
                break
    return found


def _slug(sub: str) -> str:
    return sub.replace("/", "__")


def _python_plan(root: Path, venv: Path) -> _Plan:
    """El plan de un subproyecto: sólo su Python, porque su JavaScript lo instala la raíz.

    Si faltara pnpm o npm, eso no puede dejar sin preparar el Python del subproyecto (/optimus, 11/11).
    """
    return _plan(root, venv, javascript=False)


def _loose_python(root: Path) -> bool:
    """¿Es un proyecto de Python sin manifiesto? Tiene `.py` en la raíz o en `tests/`, y nada declarado.

    En una máquina sin `python` (sólo `python3`) y sin pytest, el agente no tenía cómo correr las
    pruebas y gastaba la corrida buscándolo (22/11: 115 de 150 s en una tarea de una línea).
    """
    if any((root / name).is_file() for name in ("pyproject.toml", "setup.py", "setup.cfg", "package.json")):
        return False
    return any(root.glob("*.py")) or any((root / "tests").glob("*.py"))


def _which(name: str) -> str | None:
    return shutil.which(name, path=sanitized_child_environment().get("PATH"))


def _manifests(root: Path) -> list[str]:
    names = [
        "pyproject.toml",
        "uv.lock",
        "requirements.txt",
        *_DEV_REQUIREMENTS,
        "package.json",
        "pnpm-lock.yaml",
        "package-lock.json",
    ]
    return [name for name in names if (root / name).is_file()]


def _fingerprint(root: Path, manifests: list[str]) -> str:
    digest = hashlib.sha256()
    for name in manifests:
        digest.update(name.encode() + b"\0" + (root / name).read_bytes() + b"\0")
    return digest.hexdigest()


def _read_marker(marker: Path, fingerprint: str) -> VerifyEnvironment | None:
    try:
        saved = json.loads(marker.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if saved.get("fingerprint") != fingerprint:
        return None
    return VerifyEnvironment(
        ready=bool(saved.get("ready")),
        note=str(saved.get("note") or ""),
        env=dict(saved.get("env") or {}),
        verify_commands=tuple(saved.get("verify_commands") or ()),
        by_dir={str(k): dict(v) for k, v in (saved.get("by_dir") or {}).items()},
    )


def _plan(root: Path, venv: Path, *, javascript: bool = True) -> _Plan:
    """Qué instalar y cómo; `javascript=False` para un subproyecto (su JavaScript lo instala la raíz)."""
    plan = _Plan()
    pyproject = root / "pyproject.toml"
    requirements = [name for name in ("requirements.txt", *_DEV_REQUIREMENTS) if (root / name).is_file()]
    loose = not pyproject.is_file() and not requirements and _loose_python(root)
    if pyproject.is_file() or requirements or loose:
        plan.kinds.append("Python")
        uv = _which("uv")
        if uv is None:
            plan.missing = "uv no está instalado en esta máquina"
            return plan
        programs = venv / ("Scripts" if is_windows() else "bin")
        python = str(programs / ("python.exe" if is_windows() else "python"))
        env = {"UV_CACHE_DIR": str(Path.home() / ".cache" / "uv"), "UV_PROJECT_ENVIRONMENT": str(venv)}
        plan.writable += [venv, Path(env["UV_CACHE_DIR"])]
        if (root / "uv.lock").is_file():
            plan.steps.append(([uv, "sync", "--frozen", "--all-extras"], env))
            plan.how.append("uv sync del lock")
        elif pyproject.is_file():
            extras = _test_extras(pyproject)
            target = f".[{','.join(extras)}]" if extras else "."
            install = [uv, "pip", "install", "--python", python, "-e", target]
            plan.steps += [
                ([uv, "venv", "--allow-existing", str(venv)], env),
                (install if extras else [*install, "pytest"], env),
            ]
            plan.how.append(f"pyproject.toml{' con ' + ', '.join(extras) if extras else ''}")
        elif loose:
            plan.steps += [
                ([uv, "venv", "--allow-existing", str(venv)], env),
                ([uv, "pip", "install", "--python", python, "pytest"], env),
            ]
            plan.how.append("sin manifiesto: sólo pytest")
        else:
            files = [part for name in requirements for part in ("-r", name)]
            plan.steps += [
                ([uv, "venv", "--allow-existing", str(venv)], env),
                ([uv, "pip", "install", "--python", python, *files, "pytest"], env),
            ]
            plan.how.append(", ".join(requirements))
        plan.path_head.append(str(programs))
        plan.env.update(
            {"VIRTUAL_ENV": str(venv), "UV_PROJECT_ENVIRONMENT": str(venv), "UV_NO_SYNC": "1", "UV_OFFLINE": "1"}
        )
    if javascript and (root / "package.json").is_file():
        plan.kinds.append("JavaScript")
        pnpm = (root / "pnpm-lock.yaml").is_file()
        tool = _which("pnpm" if pnpm else "npm")
        if tool is None:
            plan.missing = plan.missing or f"{'pnpm' if pnpm else 'npm'} no está instalado en esta máquina"
            return plan
        if pnpm:
            plan.steps.append(([tool, "install", "--frozen-lockfile"], {}))
            plan.writable.append(Path.home() / ".local" / "share" / "pnpm")
        elif (root / "package-lock.json").is_file():
            plan.steps.append(([tool, "ci"], {}))
            plan.writable.append(Path.home() / ".npm")
        else:
            # Un proyecto nuevo no trae lockfile: sin esto no había ni vitest (banco, 7/11).
            plan.steps.append(([tool, "install", "--no-audit", "--no-fund"], {}))
            plan.writable.append(Path.home() / ".npm")
        plan.path_head.append(str(root / "node_modules" / ".bin"))
        plan.how.append(
            "pnpm install" if pnpm else "npm ci" if (root / "package-lock.json").is_file() else "npm install"
        )
    return plan


def _test_extras(pyproject: Path) -> list[str]:
    try:
        data = tomllib.loads(pyproject.read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError):
        return []
    declared = (data.get("project") or {}).get("optional-dependencies") or {}
    return [name for name in _TEST_EXTRAS if name in declared]


async def _execute(root: Path, plan: _Plan, run: Runner) -> VerifyEnvironment:
    if plan.missing:
        return _not_ready(plan.missing)
    for argv, extra in plan.steps:
        env = {**sanitized_child_environment(), **extra}
        code, output = await run(argv, root, env, tuple(plan.writable))
        if code != 0:
            tail = output.strip().splitlines()[-3:]
            return _not_ready(
                f"`{' '.join(Path(argv[0]).name if i == 0 else a for i, a in enumerate(argv))}` falló: {' / '.join(tail)}"
            )
    base_path = sanitized_child_environment().get("PATH", os.defpath)
    env = {**plan.env, "PATH": os.pathsep.join([*plan.path_head, base_path])}
    runs = []
    commands: list[str] = []
    if "Python" in plan.kinds:
        runs.append("`python -m pytest` (o `pytest`)")
        commands.append("python -m pytest -x -q")
    if "JavaScript" in plan.kinds:
        runs.append("el script de tests de package.json")
        commands.append("pnpm test" if (root / "pnpm-lock.yaml").is_file() else "npm test")
    note = (
        f"Entorno de pruebas listo ({', '.join(plan.kinds)}: {'; '.join(plan.how)}). Corré los tests con "
        f"{' y '.join(runs)}; no hace falta instalar nada."
    )
    return VerifyEnvironment(ready=True, note=note, env=env, verify_commands=tuple(commands))


def _not_ready(reason: str) -> VerifyEnvironment:
    return VerifyEnvironment(
        ready=False,
        note=(
            f"No hay entorno de pruebas: {reason}. No intentes instalar dependencias (adentro no hay red); "
            "si no podés verificar, decilo al cerrar."
        ),
    )


def _sandboxed_runner(timeout_s: float) -> Runner:
    async def run(argv: list[str], cwd: Path, env: dict[str, str], writable: tuple[Path, ...]) -> tuple[int, str]:
        try:
            prefix = sandbox_prefix(cwd, allow_writes=True, network=True, writable=writable)
        except SandboxUnavailable as exc:
            return 1, f"sin encierro no se instala: {exc}"
        try:
            process = await asyncio.create_subprocess_exec(
                *prefix, *argv, cwd=str(cwd), env=env, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT
            )
        except OSError as exc:
            return 1, f"{type(exc).__name__}: {exc}"
        try:
            output, _ = await asyncio.wait_for(process.communicate(), timeout=timeout_s)
        except TimeoutError:
            process.kill()
            await process.wait()
            return 1, f"venció tras {timeout_s:.0f}s"
        text = output.decode("utf-8", errors="replace")
        logger.info("entorno de pruebas: %s -> %s", " ".join(argv[:3]), process.returncode)
        return process.returncode or 0, text[-4000:]

    return run
