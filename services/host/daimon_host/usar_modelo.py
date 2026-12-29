"""Poner en uso un modelo local del catálogo (el botón «Usar» de Cerebro → Modelos).

Bajar un modelo no alcanzaba para usarlo: había que editar archivos a mano. Acá se cambian los dos
interruptores que el lanzador ya entiende, sin inventar otro:

- `DAIMON_LOCAL_NUCLEO` en `services/host/.env`: prendido es Daimon-O (el núcleo y el de código).
- `.daimon-runtime/local-model.env`: el modelo que sirve `:8000` cuando el núcleo está apagado.

El cambio lo hace un proceso suelto (`python -m daimon_host.usar_modelo cambiar <id>`), porque
reinicia al propio host: apaga los modelos y el host con la configuración de antes, escribe la
nueva y los levanta. Si el modelo nuevo no levanta, deja todo como estaba y lo dice. El avance
queda en `.daimon-runtime/run/usar-modelo.json`, que es lo que lee la app.

Sólo biblioteca estándar: corre sin el entorno del host a medio reiniciar.
"""

from __future__ import annotations

import argparse
import json
import os
import shlex
import shutil
import subprocess
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from .daimon_o import MODEL_ID as DAIMON_O
from .daimon_o import engine_envs, locate, write_envs
from .datos import is_linked_worktree
from .model_catalog import CatalogModel, catalog_model, gguf_index, models_root
from .paths import DAIMON_ROOT
from .procesos import alive, is_windows, launcher, powershell, quiet
from .procesos import start_detached as start_process

NUCLEO_KEY = "DAIMON_LOCAL_NUCLEO"
PROVIDER_KEY = "DAIMON_LLM_PROVIDER"
#: Lo que se reinicia: los dos motores y el host, que lee con quién habla al arrancar.
SERVICES = "llm,nucleo,host"
#: La versión de llama.cpp en Windows: la misma que baja `scripts/daimon-o` en Linux.
ENGINE_TAG = "b12721"

#: Los modelos de un solo motor: qué archivo es cada cosa y con qué números arrancan. Los de
#: Gemma 4 E4B son los medidos en la máquina de referencia (GTX 1650, 16/10); Qwen3 es estimado.
_PLAIN: dict[str, dict[str, str | None]] = {
    "gemma-4-e4b": {
        "gguf": "gemma-4-E4B-it-Q4_0.gguf",
        "mmproj": "mmproj-gemma-4-E4B-it-Q8_0.gguf",
        "alias": "gemma4-e4b",
        "ctx": "16384",
    },
    "qwen3-1.7b": {"gguf": "Qwen3-1.7B-Q8_0.gguf", "mmproj": None, "alias": "qwen3-1.7b", "ctx": "8192"},
}
USABLE = (DAIMON_O, *_PLAIN)


class UseError(RuntimeError):
    """El modelo no se puede poner en uso; el mensaje es para la persona."""


@dataclass
class Layout:
    """Dónde están las cosas de una instalación. Las pruebas arman una de mentira."""

    root: Path = DAIMON_ROOT
    models: Path = field(default_factory=models_root)

    @property
    def runtime(self) -> Path:
        return self.root / ".daimon-runtime"

    @property
    def env_file(self) -> Path:
        return self.root / "services" / "host" / ".env"

    @property
    def plain_config(self) -> Path:
        return self.runtime / "local-model.env"

    @property
    def selection_file(self) -> Path:
        """Lo que eligió la persona en el selector Local (llama-server u Ollama)."""
        return self.runtime / "local-selection.env"

    @property
    def status_file(self) -> Path:
        return self.runtime / "run" / "usar-modelo.json"

    @property
    def engine(self) -> Path:
        """Dónde queda el motor que baja Daimon."""
        return self.models / "motor" / "bin" / ("llama-server.exe" if is_windows() else "llama-server")

    @property
    def engine_installer(self) -> Path:
        return self.root / "scripts" / ("install-llama.ps1" if is_windows() else "daimon-o")


def read_env(path: Path) -> dict[str, str]:
    """Las variables de un archivo `CLAVE=valor`, con las comillas de shell resueltas."""
    values: dict[str, str] = {}
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return values
    for raw in lines:
        line = raw.strip().removeprefix("export ").strip()
        key, sep, value = line.partition("=")
        if not sep or not key or line.startswith("#"):
            continue
        try:
            parts = shlex.split(value)
        except ValueError:
            parts = [value]
        values[key.strip()] = parts[0] if parts else ""
    return values


def set_env_value(path: Path, key: str, value: str) -> str | None:
    """Deja `key=value` en el archivo sin tocar el resto ni sus permisos. Devuelve lo que había."""
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        lines = []
    previous: str | None = None
    kept = []
    for line in lines:
        name, sep, old = line.strip().partition("=")
        if sep and name.strip() == key:
            previous = old.strip().strip("\"'")
            continue
        kept.append(line)
    kept.append(f"{key}={value}")
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".nuevo")
    temporary.write_text("\n".join(kept) + "\n", encoding="utf-8")
    if path.exists():
        shutil.copymode(path, temporary)
    else:
        temporary.chmod(0o600)
    os.replace(temporary, path)
    return previous


def _names(model: CatalogModel) -> set[str]:
    return {name for file in model.files for name in (file.name, *file.aliases)}


def active_model(layout: Layout | None = None) -> str | None:
    """El modelo del catálogo que está configurado para correr; `None` si es otro (uno puesto a
    mano, uno de Ollama) o ninguno."""
    layout = layout or Layout()
    if read_env(layout.env_file).get(NUCLEO_KEY, "").strip() == "1":
        return DAIMON_O
    if read_env(layout.selection_file).get(PROVIDER_KEY) == "ollama":
        return None
    served = Path(read_env(layout.plain_config).get("DAIMON_LLM_GGUF", "")).name
    if not served:
        return None
    for model_id in _PLAIN:
        model = catalog_model(model_id)
        if model is not None and served in _names(model):
            return model_id
    return None


def has_local_model(layout: Layout | None = None) -> bool:
    """Si esta PC tiene un modelo propio para arrancar: del catálogo, puesto a mano o de Ollama.

    Sale de la configuración y no de preguntarle al motor: mientras el modelo se carga, ya lo tiene.
    """
    layout = layout or Layout()
    env = read_env(layout.env_file)
    if env.get(NUCLEO_KEY, "").strip() == "1":
        return True
    if "ollama" in (read_env(layout.selection_file).get(PROVIDER_KEY), env.get(PROVIDER_KEY)):
        return True
    # Sin nada configurado, `start-llm.sh` arranca el de fábrica si está en el disco.
    served = read_env(layout.plain_config).get("DAIMON_LLM_GGUF") or layout.models / str(_PLAIN["gemma-4-e4b"]["gguf"])
    return Path(served).is_file()


def find_engine(layout: Layout) -> Path:
    """El llama-server con que arrancar un modelo: el que instaló `daimon-o`, el que ya se usa, o
    el del sistema."""
    candidates = [layout.engine]
    current = read_env(layout.plain_config).get("DAIMON_LLAMA_BIN")
    if current:
        candidates.append(Path(current))
    on_path = shutil.which("llama-server")
    if on_path:
        candidates.append(Path(on_path))
    for candidate in candidates:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate
    if (sys.platform == "linux" or is_windows()) and layout.engine_installer.is_file():
        # Todavía no está, pero `switch` lo baja antes de arrancar el modelo: queda en el primer lugar.
        return candidates[0]
    raise UseError("Falta el motor (llama-server). Instalalo con: scripts/daimon-o instalar")


def install_engine(layout: Layout) -> int:
    """Baja llama-server si falta. Con uno instalado no hace nada. Devuelve 0 si hay motor."""
    if find_engine(layout).is_file():
        return 0
    installer = str(layout.engine_installer)
    command = ["bash", installer, "motor"]
    if is_windows():
        command = powershell(installer, "-Tag", ENGINE_TAG, "-Destination", str(layout.engine.parent))
    log = layout.runtime / "run" / "usar-modelo.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open("a", encoding="utf-8") as out:
        return subprocess.run(  # noqa: S603 — el instalador del propio repo
            command, cwd=layout.root, stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, check=False,
            env={**os.environ, "DAIMON_MODELS_ROOT": str(layout.models)}, **quiet(),
        ).returncode  # fmt: skip


def engine_threads(cores: int) -> int:
    """Los hilos del motor. Con 4 núcleos deja uno libre y no dos: con 3 hilos lee un 40 % más rápido que con 2."""
    spare = 1 if cores <= 4 else 2
    return max(2, min(10, cores - spare))


def plain_profile(model_id: str, paths: dict[str, Path], engine: Path, *, cores: int, models: Path) -> dict[str, str]:
    """Las variables de `local-model.env` para un modelo de un solo motor."""
    spec = _PLAIN[model_id]
    profile = {
        "DAIMON_LLAMA_BIN": str(engine),
        "DAIMON_LLM_GGUF": str(paths[str(spec["gguf"])]),
        "DAIMON_LLM_MMPROJ": str(paths[str(spec["mmproj"])]) if spec["mmproj"] else "none",
        "DAIMON_LLM_ALIAS": str(spec["alias"]),
        "DAIMON_SLOT_PATH": str(models / f"slots_{spec['alias']}"),
        "DAIMON_THREADS": str(engine_threads(cores)),
        "DAIMON_GPU_LAYERS": "99",
        "DAIMON_CTX": str(spec["ctx"]),
        "DAIMON_UBATCH": "512",
    }
    if spec["mmproj"]:
        # El proyector por el procesador y la imagen en una tanda: lo que entra en 4 GB de placa.
        profile |= {"DAIMON_MMPROJ_OFFLOAD": "0", "DAIMON_IMAGE_MIN_TOKENS": "256", "DAIMON_IMAGE_MAX_TOKENS": "256"}
    return profile


@dataclass
class Change:
    """Lo que hay que escribir para usar un modelo, y cómo deshacerlo."""

    model_id: str
    nucleo: str
    #: El perfil nuevo de `local-model.env`; `None` si el que hay ya es de este modelo o no aplica.
    plain: dict[str, str] | None = None
    #: Los archivos de Daimon-O que faltan (nunca se pisa uno que exista).
    nucleo_envs: dict[str, dict[str, str]] | None = None
    previous_nucleo: str | None = None
    plain_backup: Path | None = None
    #: Si el selector Local estaba en Ollama: el modelo del catálogo lo sirve llama-server.
    previous_provider: str | None = None

    def describe(self) -> list[str]:
        lines = [f"{NUCLEO_KEY}={self.nucleo} en services/host/.env"]
        if self.plain is not None:
            lines.append("local-model.env: perfil nuevo (el anterior queda guardado al lado)")
        if self.nucleo_envs:
            lines.append("nucleo.env y local-model.codigo.env: se escriben si faltan")
        return lines


def plan(model_id: str, layout: Layout | None = None, *, index: dict[str, list[Path]] | None = None) -> Change:
    """Qué cambia para poner `model_id` en uso. No escribe nada.

    `index` es la pasada por la carpeta de modelos ya hecha, si quien llama ubica varios.

    Raises:
        UseError: el modelo no existe, no está instalado entero, no se sabe usar o falta el motor.
    """
    layout = layout or Layout()
    model = catalog_model(model_id)
    if model is None:
        raise UseError(f"No existe el modelo {model_id}.")
    if model_id not in USABLE:
        raise UseError(f"{model.name} todavía no se puede poner en uso desde la app.")
    if model_id in _PLAIN:
        current = read_env(layout.plain_config)
        served = Path(current.get("DAIMON_LLM_GGUF", ""))
        if served.name in _names(model) and served.is_file():
            # `local-model.env` ya es de este modelo (quizás afinado a mano, con sus propios
            # archivos): se usa tal cual, y alcanza con apagar el núcleo.
            return Change(model_id, "0")
    paths = locate(model, layout.models, index)
    missing = [file.name for file in model.files if file.name not in paths]
    if missing:
        raise UseError(
            f"{model.name} no está instalado entero: falta {', '.join(missing)} (o no pesa lo que debe). Descargalo primero."
        )
    cores = os.cpu_count() or 4
    if model_id == DAIMON_O:
        need = [name for name in ("nucleo.env", "local-model.codigo.env") if not (layout.runtime / name).exists()]
        envs = None
        if need:
            every = engine_envs(paths, find_engine(layout), cores=cores, root=layout.models)
            envs = {name: every[name] for name in need}
        return Change(model_id, "1", nucleo_envs=envs)
    return Change(
        model_id, "0", plain=plain_profile(model_id, paths, find_engine(layout), cores=cores, models=layout.models)
    )


def usable_models(layout: Layout | None = None, *, index: dict[str, list[Path]] | None = None) -> tuple[str, ...]:
    """Los modelos que se pueden poner en uso ahora mismo en esta instalación."""
    layout = layout or Layout()
    index = gguf_index(layout.models) if index is None else index
    ready = []
    for model_id in USABLE:
        try:
            plan(model_id, layout, index=index)
        except UseError:
            continue
        ready.append(model_id)
    return tuple(ready)


def apply(change: Change, layout: Layout) -> None:
    """Escribe la configuración nueva, recordando en `change` lo necesario para deshacerla."""
    if change.nucleo_envs:
        write_envs(change.nucleo_envs, layout.runtime)
    if change.plain is not None:
        if layout.plain_config.exists():
            change.plain_backup = layout.plain_config.with_name(
                f"local-model.env.antes-{time.strftime('%Y%m%d-%H%M%S')}"
            )
            shutil.copy2(layout.plain_config, change.plain_backup)
        lines = ["# Escrito por Daimon al poner en uso un modelo del catálogo. Se puede afinar a mano."]
        lines += [f"{key}={shlex.quote(value)}" for key, value in change.plain.items()]
        layout.plain_config.parent.mkdir(parents=True, exist_ok=True)
        layout.plain_config.write_text("\n".join(lines) + "\n", encoding="utf-8")
    if read_env(layout.selection_file).get(PROVIDER_KEY) == "ollama":
        change.previous_provider = set_env_value(layout.selection_file, PROVIDER_KEY, "llama-server")
    change.previous_nucleo = set_env_value(layout.env_file, NUCLEO_KEY, change.nucleo)


def revert(change: Change, layout: Layout) -> None:
    """Deja la configuración como estaba antes de `apply`."""
    set_env_value(layout.env_file, NUCLEO_KEY, change.previous_nucleo if change.previous_nucleo is not None else "0")
    if change.previous_provider is not None:
        set_env_value(layout.selection_file, PROVIDER_KEY, change.previous_provider)
    if change.plain is not None:
        if change.plain_backup is not None:
            shutil.copy2(change.plain_backup, layout.plain_config)
        else:
            layout.plain_config.unlink(missing_ok=True)


def read_status(layout: Layout | None = None) -> dict | None:
    """El último cambio de modelo: `state` es `cambiando`, `listo` o `error`."""
    layout = layout or Layout()
    try:
        status = json.loads(layout.status_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    pid = status.get("pid")
    if status.get("state") == "cambiando" and not (isinstance(pid, int) and alive(pid)):
        # El proceso que cambiaba murió sin avisar: no se queda «cambiando» para siempre.
        status |= {"state": "error", "error": "El cambio de modelo se cortó a la mitad. Volvé a intentarlo."}
    return status


def _write_status(layout: Layout, **fields: object) -> None:
    layout.status_file.parent.mkdir(parents=True, exist_ok=True)
    temporary = layout.status_file.with_name(layout.status_file.name + ".nuevo")
    temporary.write_text(
        json.dumps({"pid": os.getpid(), "at": time.time(), **fields}, ensure_ascii=False), encoding="utf-8"
    )
    os.replace(temporary, layout.status_file)


def _launcher(layout: Layout, action: str) -> int:
    """Corre el lanzador sobre los motores y el host, con la configuración de los archivos.

    Sin las `DAIMON_*` heredadas: este proceso nace del host, que las trae del `.env` de antes, y
    para el lanzador el entorno le gana al archivo — arrancaría lo viejo.
    """
    env = {key: value for key, value in os.environ.items() if not key.startswith("DAIMON_")}
    env["DAIMON_SERVICES"] = SERVICES
    log = layout.runtime / "run" / "usar-modelo.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open("a", encoding="utf-8") as out:
        out.write(f"\n== {action} {time.strftime('%Y-%m-%d %H:%M:%S')}\n")
        out.flush()
        return subprocess.run(  # noqa: S603 — el lanzador del propio repo
            launcher(action, root=layout.root), cwd=layout.root, env=env, stdout=out, stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL, check=False, **quiet(),
        ).returncode  # fmt: skip


def switch(
    model_id: str,
    layout: Layout | None = None,
    *,
    launcher: Callable[[Layout, str], int] = _launcher,
    installer: Callable[[Layout], int] = install_engine,
) -> bool:
    """Pone `model_id` en uso reiniciando los motores y el host. Devuelve si quedó andando.

    Si el modelo nuevo no levanta, restaura la configuración anterior y vuelve a levantar lo que
    había: la persona no se queda sin modelo por probar otro.
    """
    layout = layout or Layout()
    before = active_model(layout)
    name = getattr(catalog_model(model_id), "name", model_id)
    try:
        change = plan(model_id, layout)
    except UseError as exc:
        _write_status(layout, state="error", to=model_id, **{"from": before}, error=str(exc))
        return False
    _write_status(layout, state="cambiando", to=model_id, **{"from": before})
    if installer(layout) != 0:
        reason = "No se pudo bajar el motor que corre los modelos. Revisá la conexión y volvé a intentarlo."
        _write_status(layout, state="error", to=model_id, **{"from": before}, error=reason)
        return False
    # Se apaga con la configuración de antes: con la nueva el lanzador no sabría qué estaba corriendo.
    launcher(layout, "down")
    apply(change, layout)
    if launcher(layout, "up") == 0:
        _write_status(layout, state="listo", to=model_id, **{"from": before})
        return True
    launcher(layout, "down")
    revert(change, layout)
    back = launcher(layout, "up") == 0
    reason = f"{name} no levantó (el detalle está en .daimon-runtime/run/usar-modelo.log). "
    reason += "Quedó en uso el modelo de antes." if back else "Tampoco volvió el de antes: corré scripts/daimon up."
    _write_status(layout, state="error", to=model_id, **{"from": before}, error=reason)
    return False


def start_detached(model_id: str, layout: Layout | None = None) -> None:
    """Lanza el cambio en un proceso propio, que sobrevive al reinicio del host.

    Raises:
        UseError: el modelo no se puede usar (se sabe antes de tocar nada), ya es el que está en
            uso, o hay otro cambio en curso.
    """
    layout = layout or Layout()
    if is_linked_worktree(layout.root):
        # El host de una rama comparte los motores de la máquina con la instalación: su lanzador
        # los apagaría. El modelo se cambia desde la instalación, no desde una prueba.
        raise UseError("Esto es una rama de prueba: el modelo se cambia desde la instalación de Daimon.")
    status = read_status(layout)
    if status and status.get("state") == "cambiando":
        raise UseError("Ya hay un cambio de modelo en curso.")
    plan(model_id, layout)
    if active_model(layout) == model_id:
        raise UseError("Ese modelo ya es el que está en uso.")
    log = layout.runtime / "run" / "usar-modelo.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    order = [sys.executable, "-m", "daimon_host.usar_modelo", "cambiar", model_id]
    pid = start_process(order, cwd=layout.root / "services" / "host", log=log)
    # A la vista antes de que el proceso llegue a escribirlo: la app ya lo muestra cambiando.
    _write_status_as(layout, pid, state="cambiando", to=model_id, **{"from": active_model(layout)})


def _write_status_as(layout: Layout, pid: int, **fields: object) -> None:
    layout.status_file.parent.mkdir(parents=True, exist_ok=True)
    layout.status_file.write_text(
        json.dumps({"pid": pid, "at": time.time(), **fields}, ensure_ascii=False), encoding="utf-8"
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="daimon_host.usar_modelo", description="Pone en uso un modelo local.")
    sub = parser.add_subparsers(dest="command", required=True)
    for command, help_text in (("plan", "dice qué cambiaría, sin tocar nada"), ("cambiar", "cambia y reinicia")):
        entry = sub.add_parser(command, help=help_text)
        entry.add_argument("model_id")
    sub.add_parser("activo", help="dice qué modelo del catálogo está en uso")
    args = parser.parse_args(argv)
    layout = Layout()
    if args.command == "activo":
        print(active_model(layout) or "ninguno del catálogo")
        return 0
    if args.command == "plan":
        try:
            change = plan(args.model_id, layout)
        except UseError as exc:
            print(f"ERROR: {exc}")
            return 1
        print(f"En uso ahora: {active_model(layout) or 'ninguno del catálogo'}")
        print("\n".join(f"  {line}" for line in change.describe()))
        return 0
    return 0 if switch(args.model_id, layout) else 1


if __name__ == "__main__":
    sys.exit(main())
