"""Dónde viven los datos de la persona, y la mudanza desde la carpeta de la instalación.

Hasta el 25/11 todo vivía en `.daimon-runtime` dentro del clon: reinstalar en otra carpeta
arrancaba sin chats, sin proyectos y sin bots. Acá se separan dos cosas:

- **Datos de la persona** (`DATA_DATABASES`, `DATA_FILES`, `DATA_DIRECTORIES`): van a la carpeta
  de datos del usuario (`~/.local/share/daimon`, `%LOCALAPPDATA%\\Daimon`), una por usuario.
- **Lo de la instalación** (configuración de los motores, registros, cachés y las copias de
  trabajo de los agentes, que el confinamiento exige dentro del clon): sigue en `.daimon-runtime`.

Quién decide la carpeta: **el lanzador**, con `python -m daimon_host.datos preparar`, que además
muda los datos la primera vez. Un host arrancado a mano, una prueba o el host de una rama no pasan
por ahí y siguen escribiendo en su propio `.daimon-runtime`: código sin mergear no toca los datos
de verdad por accidente.

Sólo biblioteca estándar: el lanzador lo corre antes de que el host exista.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sqlite3
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

from .paths import DAIMON_ROOT, DAIMON_RUNTIME
from .procesos import swap

#: Lo que es de la persona. Cualquier otra cosa de `.daimon-runtime` es de la instalación.
DATA_DATABASES = ("chats.db", "bots.db", "projects.db", "phone.db", "agent-kernel.db")
DATA_FILES = ("devices.json", "senses.json")
DATA_DIRECTORIES = ("artifacts", "context", "project-sources", "monkeygrab")

MARKER = "mudanza.json"
STAGING = ".mudando"
LOCK = "host.lock"
#: Columnas que guardan rutas absolutas dentro de la carpeta de datos: se reescriben al mudar.
_ABSOLUTE_PATH_COLUMNS = (("projects.db", "rag_source", "storage_path"),)
#: Variables del `.env` que setup-workbench escribía apuntando adentro del clon.
_LEGACY_ENV_DEFAULTS = {"DAIMON_AGENT_KERNEL_DB": "agent-kernel.db"}


class MigrationError(RuntimeError):
    """La mudanza no se pudo completar. Nada quedó a medias en el destino."""


class DataDirBusy(RuntimeError):
    """Otro host ya tiene abierta esta carpeta de datos."""


def user_data_dir(env: dict[str, str] | None = None, platform: str | None = None, home: Path | None = None) -> Path:
    """La carpeta de datos del usuario en este sistema."""
    env = os.environ if env is None else env
    platform = sys.platform if platform is None else platform
    home = Path.home() if home is None else home
    if platform == "win32":
        base = env.get("LOCALAPPDATA", "").strip()
        return (Path(base) if base else home / "AppData" / "Local") / "Daimon"
    if platform == "darwin":
        return home / "Library" / "Application Support" / "Daimon"
    base = env.get("XDG_DATA_HOME", "").strip()
    return (Path(base) if base else home / ".local" / "share") / "daimon"


def is_linked_worktree(repo: Path) -> bool:
    """Un worktree de git (su `.git` es un archivo): código de una rama, no una instalación."""
    return (repo / ".git").is_file()


def launcher_data_dir(repo: Path = DAIMON_ROOT, env: dict[str, str] | None = None) -> Path:
    """La carpeta de datos que el lanzador le da al host.

    Manda `DAIMON_DATA_DIR`. Si no, una instalación usa la carpeta del usuario y un worktree de
    rama sigue con la suya: probar una rama no puede tocar los datos de verdad.
    """
    env = os.environ if env is None else env
    explicit = env.get("DAIMON_DATA_DIR", "").strip()
    if explicit:
        return Path(explicit).expanduser()
    if is_linked_worktree(repo):
        return repo / ".daimon-runtime"
    return user_data_dir(env)


@dataclass
class MigrationReport:
    status: str  # "sin-cambio" | "hecha" | "ya-estaba" | "ocupada" | "nueva"
    source: Path
    target: Path
    items: list[str] = field(default_factory=list)
    rows: dict[str, int] = field(default_factory=dict)
    rewritten: dict[str, int] = field(default_factory=dict)
    env_changed: list[str] = field(default_factory=list)

    def summary(self) -> str:
        if self.status == "hecha":
            total = sum(self.rows.values())
            return f"datos mudados de {self.source} a {self.target}: {len(self.items)} elementos, {total} filas verificadas"
        return {
            "sin-cambio": f"los datos siguen en {self.target}",
            "ya-estaba": f"datos en {self.target}",
            "nueva": f"carpeta de datos nueva en {self.target}",
            "ocupada": f"{self.target} ya tenía datos: no se mudó nada desde {self.source}",
        }[self.status]


def _all_items() -> tuple[str, ...]:
    return (*DATA_DATABASES, *DATA_FILES, *DATA_DIRECTORIES)


def _row_counts(conn: sqlite3.Connection) -> dict[str, int]:
    """Filas por tabla. Sirve para comparar el origen con la copia."""
    counts = {}
    for (table,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall():
        try:
            counts[table] = conn.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0]  # noqa: S608 — nombres de sqlite_master
        except sqlite3.DatabaseError:
            # Tablas virtuales sin su extensión cargada (FTS, vec): se copian igual, no se cuentan.
            continue
    return counts


def _settle(conn: sqlite3.Connection) -> None:
    """Deja todo dentro del archivo de la base: sin esto, lo último queda en el `-wal` de al lado."""
    conn.commit()
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")


def _copy_database(source: Path, target: Path) -> int:
    """Copia consistente (respeta el WAL) y verificada. Devuelve las filas copiadas."""
    origin = sqlite3.connect(f"file:{source}?mode=ro", uri=True)
    copy = sqlite3.connect(target)
    try:
        origin.backup(copy)
        check = copy.execute("PRAGMA integrity_check").fetchone()[0]
        before, after = _row_counts(origin), _row_counts(copy)
        _settle(copy)
    finally:
        copy.close()
        origin.close()
    if check != "ok":
        raise MigrationError(f"la copia de {source.name} no pasó la verificación de integridad: {check}")
    if before != after:
        distintas = sorted(table for table in before.keys() | after.keys() if before.get(table) != after.get(table))
        raise MigrationError(f"la copia de {source.name} no tiene las mismas filas (tablas: {', '.join(distintas)})")
    return sum(after.values())


def _rewrite_absolute_paths(staging: Path, source: Path, target: Path) -> dict[str, int]:
    """Las rutas absolutas que apuntaban a la carpeta vieja pasan a apuntar a la nueva."""
    old, new = str(source), str(target)
    changed: dict[str, int] = {}
    for database, table, column in _ABSOLUTE_PATH_COLUMNS:
        path = staging / database
        if not path.is_file():
            continue
        conn = sqlite3.connect(path)
        try:
            exists = conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (table,)).fetchone()
            if not exists:
                continue
            cursor = conn.execute(
                f'UPDATE "{table}" SET "{column}" = ? || substr("{column}", ?) '  # noqa: S608 — nombres fijos de este módulo
                f'WHERE "{column}" = ? OR substr("{column}", 1, ?) = ?',
                (new, len(old) + 1, old, len(old) + 1, old + os.sep),
            )
            _settle(conn)
            if cursor.rowcount:
                changed[f"{database}:{table}.{column}"] = cursor.rowcount
        finally:
            conn.close()
    return changed


def _clean_env_file(env_file: Path | None, source: Path) -> list[str]:
    """Saca del `.env` las rutas que setup-workbench dejaba apuntando adentro del clon.

    Con esas líneas el host seguiría abriendo la base vieja. Una ruta puesta a mano (cualquier
    otra) no se toca. El original queda al lado, con los mismos permisos.
    """
    if env_file is None or not env_file.is_file():
        return []
    lines = env_file.read_text(encoding="utf-8").splitlines(keepends=True)
    kept, removed = [], []
    for line in lines:
        key, sep, value = line.strip().partition("=")
        legacy = _LEGACY_ENV_DEFAULTS.get(key.strip())
        if sep and legacy and Path(value.strip().strip("\"'")) == source / legacy:
            removed.append(key.strip())
            continue
        kept.append(line)
    if not removed:
        return []
    backup = env_file.with_name(env_file.name + ".antes-de-mudar-datos")
    shutil.copy2(env_file, backup)
    temporary = env_file.with_name(env_file.name + ".nuevo")
    temporary.write_text("".join(kept), encoding="utf-8")
    shutil.copymode(env_file, temporary)
    swap(temporary, env_file)
    return removed


def migrate(source: Path, target: Path, *, env_file: Path | None = None) -> MigrationReport:
    """Muda los datos de la persona de `source` (el `.daimon-runtime` del clon) a `target`.

    Copia y verifica; el origen no se borra ni se modifica (salvo una nota). Si algo falla, el
    destino queda como estaba y se lanza `MigrationError`: el host no debe arrancar vacío.
    """
    source, target = source.resolve(), target.resolve()
    if source == target:
        return MigrationReport("sin-cambio", source, target)
    target.mkdir(parents=True, exist_ok=True)
    marker = target / MARKER
    if marker.is_file():
        return MigrationReport("ya-estaba", source, target)
    if any((target / name).exists() for name in _all_items()):
        # Otra instalación ya llenó la carpeta (o alguien la armó a mano): sus datos mandan.
        return MigrationReport("ocupada", source, target)
    present = [name for name in _all_items() if (source / name).exists()]
    report = MigrationReport("hecha" if present else "nueva", source, target, items=present)
    staging = target / STAGING
    shutil.rmtree(staging, ignore_errors=True)
    try:
        staging.mkdir()
        for name in present:
            origin = source / name
            if name in DATA_DATABASES:
                report.rows[name] = _copy_database(origin, staging / name)
            elif origin.is_dir():
                shutil.copytree(origin, staging / name, symlinks=True)
            else:
                shutil.copy2(origin, staging / name)
        report.rewritten = _rewrite_absolute_paths(staging, source, target)
        # Una base puede dejar a su lado `-wal`/`-shm`: van con ella, nunca se descartan.
        for entry in sorted(staging.iterdir()):
            swap(entry, target / entry.name)
        staging.rmdir()
    except (OSError, sqlite3.Error, MigrationError) as exc:
        # Lo que ya se había pasado al destino vuelve atrás: o se muda todo o no se muda nada.
        for name in present:
            leftover = target / name
            if leftover.is_dir():
                shutil.rmtree(leftover, ignore_errors=True)
            else:
                for sidecar in (leftover, *(target / f"{name}{suffix}" for suffix in ("-wal", "-shm"))):
                    sidecar.unlink(missing_ok=True)
        shutil.rmtree(staging, ignore_errors=True)
        raise MigrationError(str(exc)) from exc
    report.env_changed = _clean_env_file(env_file, source)
    marker.write_text(
        json.dumps(
            {
                "fecha": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                "origen": str(source) if present else None,
                "elementos": present,
                "filas": report.rows,
                "rutas_reescritas": report.rewritten,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    if present:
        (source / "DATOS-MUDADOS.txt").write_text(
            f"Los datos de Daimon (chats, proyectos, bots, teléfono, historial de agentes) se mudaron a\n{target}\n\n"
            f"Lo que queda acá de esos datos ({', '.join(present)}) es la copia de antes de la mudanza:\n"
            "ya no la lee nadie. Para volver atrás: DAIMON_DATA_DIR=<esta carpeta> en services/host/.env.\n",
            encoding="utf-8",
        )
    return report


def acquire_host_lock(directory: Path):
    """Toma la carpeta de datos para este host. Dos hosts sobre las mismas bases las corrompen.

    Devuelve el archivo abierto: hay que conservarlo mientras viva el proceso.
    """
    directory.mkdir(parents=True, exist_ok=True)
    handle = (directory / LOCK).open("a+", encoding="utf-8")
    try:
        if sys.platform == "win32":
            import msvcrt

            # En Windows lo que uno traba otro no lo puede ni leer: se traba un byte lejos del número.
            os.lseek(handle.fileno(), 1 << 20, os.SEEK_SET)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as exc:
        handle.seek(0)
        owner = handle.read().strip() or "desconocido"
        handle.close()
        raise DataDirBusy(
            f"Los datos de Daimon en {directory} ya los usa otro host (PID {owner}). "
            "Apagá ese Daimon, o dale a este otra carpeta con DAIMON_DATA_DIR."
        ) from exc
    handle.seek(0)
    handle.truncate()
    handle.write(str(os.getpid()))
    handle.flush()
    return handle


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="daimon_host.datos", description="La carpeta de datos de Daimon.")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("donde", help="imprime la carpeta de datos que usaría el lanzador")
    prepare = sub.add_parser("preparar", help="muda los datos si hace falta e imprime la carpeta")
    prepare.add_argument("--env-file", type=Path, default=None)
    args = parser.parse_args(argv)
    target = launcher_data_dir()
    if args.command == "donde":
        print(target)
        return 0
    try:
        report = migrate(DAIMON_RUNTIME, target, env_file=args.env_file)
    except MigrationError as exc:
        print(f"ERROR: no se pudieron mudar los datos a {target}: {exc}", file=sys.stderr)
        print(f"  Los originales siguen intactos en {DAIMON_RUNTIME}.", file=sys.stderr)
        return 1
    # La carpeta va por la salida estándar (la lee el lanzador); lo demás, por la de errores.
    print(f"  {report.summary()}", file=sys.stderr)
    for key in report.env_changed:
        print(f"  services/host/.env: se quitó {key} (apuntaba adentro del clon)", file=sys.stderr)
    print(target.resolve())
    return 0


if __name__ == "__main__":
    sys.exit(main())
