"""Los conectores MCP que la persona ya tiene en Claude Code, prestados al Claude que lanza Daimon.

Hasta el 28/12 Daimon lo arrancaba sólo con misMEM: en un repo con su `.mcp.json`, Claude contestaba
que no tenía ninguno. Acá se listan los que Claude Code usaría en esa carpeta y se agregan los que la
persona prendió, uno por uno. Nacen apagados: adentro de Daimon el programa no puede preguntar antes
de cada llamada. Al prender uno se le pregunta qué herramientas tiene (`claude_connector_tools`) y
arrancan prendidas sólo las que declara de lectura; las que escriben las prende la persona, y en una
consulta no van nunca. Hasta la beta.3 prender uno era habilitarlo entero, también para borrar.

Tres cuidados, porque un servidor `stdio` es un programa que corre fuera del encierro:

- El `.mcp.json` se lee del repo de la persona, nunca de la copia donde escribe el agente, y los
  programas arrancan parados en ese repo.
- Lo prendido vale para esa definición: si el comando o la dirección cambian, vuelve a estar apagado.
- Las claves no se guardan: el archivo que lee Claude nombra variables (`${DAIMON_CONECTOR_0}`) y el
  valor va en el entorno de ese proceso. De ahí las saca `daimon-encierro` antes de cada comando de la
  consola, y `env -u` antes de cada servidor que es un programa: cada uno recibe sólo la suya.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
from collections.abc import Callable
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from ..paths import data_dir
from ..procesos import is_windows, swap
from .claude_connector_tools import list_tools, reason

logger = logging.getLogger(__name__)

#: Va siempre y con sus propias herramientas permitidas (`cli_agents`): no se ofrece dos veces.
_ALWAYS = "mismem"
_VARIABLE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}")
#: El comienzo de las variables que llevan las claves. `encierro/daimon-encierro` borra todo lo que empieza así.
SECRET_PREFIX = "DAIMON_CONECTOR_"
#: Donde una clave puede estar escrita tal cual, sin variable.
_SECRET_FIELDS = frozenset({"headers", "env"})
_NOT_IN_TOOL_NAME = re.compile(r"[^A-Za-z0-9_-]")
_SHELL_TIMEOUT_SECS = 5.0
_write_lock = threading.Lock()


@dataclass(frozen=True)
class ClaudeConnector:
    """Un servidor como lo tiene Claude Code. `definition` puede llevar claves: no sale del host."""

    id: str
    name: str
    #: `persona` (todas las carpetas), `carpeta` (sólo suyo, en ésta), `repo` (`.mcp.json`) o `plugin`.
    source: str
    definition: dict[str, Any]
    root: Path | None

    @property
    def server(self) -> str:
        """El nombre con el que Claude arma los de sus herramientas (`mcp__<server>__…`)."""
        return _NOT_IN_TOOL_NAME.sub("_", self.name)

    @property
    def fingerprint(self) -> str:
        return hashlib.sha256(json.dumps(self.definition, sort_keys=True).encode()).hexdigest()

    @property
    def target(self) -> str:
        """El sitio a donde salen los datos, sin nada que pueda ser una clave. Vacío si es un programa de acá."""
        url = self.definition.get("url")
        return (urlsplit(url).hostname or "") if isinstance(url, str) else ""


def _read(path: Path) -> dict[str, Any]:
    """El JSON de un archivo de configuración; vacío si no está o no se entiende."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as exc:
        logger.warning("claude: no se pudo leer %s (%s)", path.name, type(exc).__name__)
        return {}
    return data if isinstance(data, dict) else {}


def _dict(value: object) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _home(env: dict[str, str]) -> Path:
    return Path(env.get("HOME") or Path.home())


def _config_dir(env: dict[str, str]) -> Path:
    return Path(env["CLAUDE_CONFIG_DIR"]) if env.get("CLAUDE_CONFIG_DIR") else _home(env) / ".claude"


def claude_json(env: dict[str, str]) -> Path:
    """Dónde guarda Claude Code los servidores de la persona."""
    return (Path(env["CLAUDE_CONFIG_DIR"]) if env.get("CLAUDE_CONFIG_DIR") else _home(env)) / ".claude.json"


def _repo_root(folder: Path) -> Path:
    """La raíz del repo de esa carpeta, o la carpeta misma si no es de ninguno."""
    return next((path for path in (folder, *folder.parents) if (path / ".git").exists()), folder)


def _settings(env: dict[str, str], root: Path | None) -> list[dict[str, Any]]:
    """Los ajustes de Claude Code que valen en esa carpeta, del más general al más propio."""
    files = [_config_dir(env) / "settings.json"]
    if root is not None:
        files += [root / ".claude" / "settings.json", root / ".claude" / "settings.local.json"]
    return [_read(path) for path in files]


def _plugin_servers(env: dict[str, str], root: Path | None) -> dict[str, dict[str, Any]]:
    """Los servidores de los plugins prendidos, con el nombre que les pone Claude (`plugin:…`)."""
    enabled: dict[str, Any] = {}
    for settings in _settings(env, root):
        enabled |= _dict(settings.get("enabledPlugins"))
    installed = _dict(_read(_config_dir(env) / "plugins" / "installed_plugins.json").get("plugins"))
    found: dict[str, dict[str, Any]] = {}
    for key, copies in installed.items():
        if not enabled.get(key) or not isinstance(copies, list):
            continue
        for copy in map(_dict, copies):
            project = copy.get("projectPath")
            if project and (root is None or Path(str(project)).resolve() != root):
                continue
            folder = Path(str(copy.get("installPath") or ""))
            if not folder.is_absolute():
                continue
            declared = _read(folder / ".mcp.json")
            servers = _dict(declared.get("mcpServers", declared))
            inline = _read(folder / ".claude-plugin" / "plugin.json").get("mcpServers")
            servers = {**servers, **_dict(inline)}
            for name, definition in servers.items():
                if isinstance(definition, dict):
                    text = json.dumps(definition).replace("${CLAUDE_PLUGIN_ROOT}", json.dumps(str(folder))[1:-1])
                    found[f"plugin:{key.split('@')[0]}:{name}"] = json.loads(text)
            break
    return found


def always_on(env: dict[str, str]) -> dict[str, dict[str, Any]]:
    """misMEM, que va siempre si la persona lo tiene: es la memoria de Daimon."""
    own = _dict(_read(claude_json(env)).get("mcpServers")).get(_ALWAYS)
    return {_ALWAYS: own} if isinstance(own, dict) else {}


def discover(env: dict[str, str], folder: Path | None) -> list[ClaudeConnector]:
    """Los que Claude Code usaría en esa carpeta. Con el mismo nombre gana el más propio, como en él."""
    config = _read(claude_json(env))
    root = _repo_root(folder.resolve()) if folder is not None else None
    layers: list[tuple[str, dict[str, Any]]] = [("persona", _dict(config.get("mcpServers")))]
    if root is not None:
        layers.append(("repo", _dict(_read(root / ".mcp.json").get("mcpServers"))))
        own = _dict(_dict(config.get("projects")).get(str(root)))
        layers.append(("carpeta", _dict(own.get("mcpServers"))))
    layers.append(("plugin", _plugin_servers(env, root)))
    found: dict[str, ClaudeConnector] = {}
    for source, servers in layers:
        for name, definition in servers.items():
            if (
                name == _ALWAYS
                or not isinstance(definition, dict)
                or not (definition.get("url") or definition.get("command"))
            ):
                continue
            scope = str(root) if source in ("repo", "carpeta") else ""
            found[name] = ClaudeConnector(f"{source}:{scope}:{name}", name, source, definition, root)
    return sorted(found.values(), key=lambda item: item.name.lower())


def lent_file() -> Path:
    # Adentro de `claude/`, que el agente no puede leer ni escribir (`cli_agents._claude_confinement`).
    return data_dir() / "claude" / "conectores-prestados.json"


def write_private(target: Path, content: dict[str, Any]) -> None:
    """Un JSON que nace privado (0600) y se reemplaza de una: nunca a medio escribir ni legible por otros."""
    target.parent.mkdir(parents=True, exist_ok=True)
    # Un nombre por escritura (`mkstemp` ya lo crea 0600): dos corridas a la vez no se pisan el temporal.
    descriptor, temp = tempfile.mkstemp(dir=target.parent, prefix=f"{target.stem}-", suffix=".tmp")
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(content, handle)
        swap(temp, target)
    except BaseException:
        Path(temp).unlink(missing_ok=True)
        raise


class ConnectorError(RuntimeError):
    """No se pudo prender; el texto es para la persona y no trae nada del servidor."""


def _entry(connector: ClaudeConnector) -> dict[str, Any] | None:
    """Lo guardado de ese conector, si sigue siendo la misma definición.

    Los de la beta.3 no traen `tools` y cuentan como apagados: preguntárselas en la corrida la dejaba
    muda antes de empezar, en cada pedido, mientras uno no contestara.
    """
    saved = _dict(_read(lent_file()).get(connector.id))
    return saved if "tools" in saved and saved.get("fingerprint") == connector.fingerprint else None


def is_lent(connector: ClaudeConnector) -> bool:
    return _entry(connector) is not None


def _save(connector: ClaudeConnector, change: Callable[[dict[str, Any] | None], dict[str, Any] | None]) -> None:
    with _write_lock:
        lent = _read(lent_file())
        entry = change(_entry(connector))
        if entry is None:
            lent.pop(connector.id, None)
        else:
            lent[connector.id] = entry
        write_private(lent_file(), lent)


def turn_on(env: dict[str, str], connector: ClaudeConnector) -> None:
    """Lo prende con las herramientas que sólo leen, atado a cómo está definido ahora.

    Raises:
        ConnectorError: le falta una variable o no contestó.
    """
    missing: set[str] = set()
    variables = Variables(env, connector.root)
    definition = resolve(connector.definition, variables, missing)
    if missing:
        raise ConnectorError(f"A {connector.name} le falta {', '.join(sorted(missing))}.")
    try:
        definition = reachable(definition, variables)
        tools = list_tools(definition, connector.root or _home(env))
    except Exception as exc:  # noqa: BLE001 — red, permiso o programa: para la persona es lo mismo
        # `reason` sale del tipo: el texto del error puede traer la dirección con la clave.
        said = f"{connector.name} {reason(exc, definition)}"
        logger.warning("claude: %s", said)
        raise ConnectorError(said) from None
    if not tools:
        raise ConnectorError(f"{connector.name} anda, pero no tiene ninguna herramienta para prestar.")
    entry = {
        "fingerprint": connector.fingerprint,
        "tools": tools,
        "on": [tool["name"] for tool in tools if tool["reads"]],
    }
    _save(connector, lambda _: entry)


def turn_off(connector: ClaudeConnector) -> None:
    _save(connector, lambda _: None)


def set_tool(connector: ClaudeConnector, tool: str, enabled: bool) -> None:
    """Prende o apaga una herramienta de un conector prendido.

    Raises:
        ConnectorError: el conector está apagado o no tiene esa herramienta.
    """

    def change(entry: dict[str, Any] | None) -> dict[str, Any]:
        if entry is None or tool not in [item["name"] for item in entry.get("tools", [])]:
            raise ConnectorError(f"{connector.name} ya no tiene esa herramienta.")
        others = [name for name in entry["on"] if name != tool]
        return {**entry, "on": [*others, tool] if enabled else others}

    _save(connector, change)


def _shell_environment() -> dict[str, str]:
    """Las variables de la terminal de la persona: en Linux, abierto desde el menú, el host no las trae."""
    if is_windows():
        return dict(os.environ)
    shell = os.environ.get("SHELL") or "/bin/bash"
    try:
        done = subprocess.run(  # noqa: S603 — la consola de la persona, con un comando fijo
            [shell, "-ilc", "printf '\\0'; command env -0"],
            capture_output=True,
            timeout=_SHELL_TIMEOUT_SECS,
            stdin=subprocess.DEVNULL,
            start_new_session=True,
            check=False,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        logger.warning("claude: no se pudieron leer las variables de la terminal (%s)", type(exc).__name__)
        return {}
    pairs = (item.split("=", 1) for item in done.stdout.decode("utf-8", "replace").split("\0") if "=" in item)
    return {name: value for name, value in pairs}


#: Lo que en Linux hace `env -C … -u …`, con el Python de Daimon. `which` encuentra también los `.cmd` (`npx`).
_PLACE = """
import os, shutil, subprocess, sys
start, names, command, *args = sys.argv[1:]
if start: os.chdir(start)
for name in names.split(","): os.environ.pop(name, None)
sys.exit(subprocess.call([shutil.which(command) or command, *args]))
"""


class Variables:
    """De dónde sale `${NOMBRE}`: los ajustes de Claude, el host y, si falta, la terminal de la persona."""

    def __init__(
        self, env: dict[str, str], root: Path | None, shell: Callable[[], dict[str, str]] | None = None
    ) -> None:
        self._known: dict[str, str] = dict(os.environ)
        for settings in _settings(env, root):
            self._known |= {key: str(value) for key, value in _dict(settings.get("env")).items()}
        if root is not None:
            self._known["CLAUDE_PROJECT_DIR"] = str(root)
        self._shell = shell or _shell_environment
        self._shell_values: dict[str, str] | None = None

    def get(self, name: str) -> str | None:
        return self._known[name] if name in self._known else self.from_shell(name)

    def from_shell(self, name: str) -> str | None:
        """El valor en la terminal de la persona, aunque el host tenga otro."""
        if self._shell_values is None:
            self._shell_values = self._shell()
        return self._shell_values.get(name)


def reachable(definition: dict[str, Any], variables: Variables) -> dict[str, Any]:
    """Con el PATH de la terminal si el programa sólo está ahí: con nvm, `npx` no existe para lo que abre el menú."""
    command = str(definition.get("command") or "")
    own = _dict(definition.get("env"))
    if not command or "/" in command or "PATH" in own or shutil.which(command):
        return definition
    path = variables.from_shell("PATH")
    if not path or shutil.which(command, path=path) is None:
        return definition
    return {**definition, "env": {**own, "PATH": path}}


def resolve(value: Any, variables: Variables, missing: set[str]) -> Any:
    """`value` con sus variables puestas; las que no están y no traen reemplazo quedan en `missing`."""
    if isinstance(value, dict):
        return {key: resolve(item, variables, missing) for key, item in value.items()}
    if isinstance(value, list):
        return [resolve(item, variables, missing) for item in value]
    if not isinstance(value, str):
        return value

    def put(match: re.Match[str]) -> str:
        found = variables.get(match[1])
        if found is None and match[2] is None:
            missing.add(match[1])
            return ""
        # `is None`, no «vacío»: una variable puesta en blanco a propósito vale.
        return match[2] if found is None else found

    return _VARIABLE.sub(put, value)


class Secrets:
    """Las claves de una corrida: en la configuración queda el nombre y el valor va al entorno de Claude."""

    def __init__(self) -> None:
        self.values: dict[str, str] = {}

    def hide(self, value: str) -> str:
        name = next((known for known, held in self.values.items() if held == value), None)
        if name is None:
            name = f"{SECRET_PREFIX}{len(self.values)}"
            self.values[name] = value
        return f"${{{name}}}"

    def seal(self, value: Any, variables: Variables, *, whole: bool = False) -> Any:
        """`value` sin nada que pueda ser una clave. `whole`: todo el texto lo es (un header, un `env`)."""
        if isinstance(value, dict):
            return {
                key: self.seal(item, variables, whole=whole or key in _SECRET_FIELDS) for key, item in value.items()
            }
        if isinstance(value, list):
            return [self.seal(item, variables, whole=whole) for item in value]
        if not isinstance(value, str) or not value:
            return value
        if whole:
            return self.hide(resolve(value, variables, set()))
        return _VARIABLE.sub(lambda match: self.hide(resolve(match[0], variables, set())), value)

    def place(self, definition: dict[str, Any], start: Path | None) -> dict[str, Any]:
        """El servidor listo para arrancar: parado en `start` y sin las claves de los demás en su entorno.

        `start` es el repo de la persona: Claude corre en la copia, donde escribe el agente.
        """
        placed = dict(definition)
        if is_windows():
            return self._place_on_windows(placed, start)
        if placed.get("command"):
            args = placed.get("args")
            placed["args"] = [
                *(["-C", str(start)] if start else []),
                *(part for name in self.values for part in ("-u", name)),
                str(placed["command"]),
                *(args if isinstance(args, list) else []),
            ]
            placed["command"] = "/usr/bin/env"
        helper = placed.get("headersHelper")
        if isinstance(helper, str):
            others = [name for name in self.values if f"${{{name}}}" not in helper]
            steps = [f"cd {shlex.quote(str(start))}"] if start else []
            placed["headersHelper"] = " && ".join([*steps, *([f"unset {' '.join(others)}"] if others else []), helper])
        return placed

    def _place_on_windows(self, placed: dict[str, Any], start: Path | None) -> dict[str, Any]:
        if placed.get("command"):
            args = placed.get("args")
            command = [str(placed["command"]), *(args if isinstance(args, list) else [])]
            placed["args"] = ["-c", _PLACE, str(start or ""), ",".join(self.values), *command]
            placed["command"] = sys.executable
        helper = placed.get("headersHelper")
        if isinstance(helper, str):
            others = [f'set "{name}="' for name in self.values if f"${{{name}}}" not in helper]
            placed["headersHelper"] = " && ".join([*([f'cd /d "{start}"'] if start else []), *others, helper])
        return placed


@dataclass(frozen=True)
class Lent:
    """Con qué arranca Claude: sus servidores, las herramientas permitidas y las claves para su entorno."""

    servers: dict[str, dict[str, Any]]
    tools: list[str]
    secrets: dict[str, str]


def lent_servers(env: dict[str, str], folder: Path | None, *, read_only: bool = False) -> Lent:
    """misMEM y los prendidos, listos para `--mcp-config`. En una consulta (`read_only`), sólo lo que lee."""
    secrets = Secrets()
    sealed: list[tuple[str, dict[str, Any], Path | None]] = []
    tools: list[str] = []
    # Una vez para todos: abrir la terminal de la persona puede tardar segundos.
    terminal = cache(_shell_environment)
    for connector in discover(env, folder):
        entry = _entry(connector)
        if entry is None:
            continue
        variables = Variables(env, connector.root, terminal)
        missing: set[str] = set()
        resolve(connector.definition, variables, missing)
        if missing:
            logger.warning("claude: %s queda afuera, falta %s", connector.name, ", ".join(sorted(missing)))
            continue
        reads = {tool["name"] for tool in entry["tools"] if tool["reads"]}
        allowed = [name for name in entry["on"] if not read_only or name in reads]
        if not allowed:
            continue
        tools += [f"mcp__{connector.server}__{_NOT_IN_TOOL_NAME.sub('_', name)}" for name in allowed]
        sealed.append(
            (
                connector.server,
                secrets.seal(reachable(connector.definition, variables), variables),
                connector.root or _home(env),
            )
        )
    own_variables = Variables(env, None, terminal)
    for name, definition in always_on(env).items():
        sealed.append((name, secrets.seal(definition, own_variables), None))
    # Al final: recién acá se sabe qué claves hay que esconderle a cada programa.
    return Lent({name: secrets.place(item, start) for name, item, start in sealed}, tools, secrets.values)


def _uninstalled_plugins(env: dict[str, str], root: Path | None) -> list[str]:
    """Los plugins que el repo pide y no están instalados: Claude Code los ofrece, Daimon no los tiene."""
    if root is None:
        return []
    asked = _dict(_read(root / ".claude" / "settings.json").get("enabledPlugins"))
    installed = _dict(_read(_config_dir(env) / "plugins" / "installed_plugins.json").get("plugins"))
    return sorted(key for key, on in asked.items() if on and not installed.get(key))


def describe(env: dict[str, str], folder: Path | None) -> list[dict[str, Any]]:
    """La lista para la pantalla, sin comandos, direcciones enteras ni claves."""
    connectors = discover(env, folder)
    variables = Variables(env, connectors[0].root) if connectors else None
    rows: list[dict[str, Any]] = []
    for connector in connectors:
        missing: set[str] = set()
        resolve(connector.definition, variables, missing)
        entry = _entry(connector)
        rows.append(
            {
                "id": connector.id,
                "name": connector.name,
                "source": connector.source,
                "target": connector.target,
                "enabled": entry is not None,
                "missing": sorted(missing),
                "tools": [
                    {"name": tool["name"], "reads": tool["reads"], "enabled": tool["name"] in entry["on"]}
                    for tool in (entry or {}).get("tools", [])
                ],
            }
        )
    root = _repo_root(folder.resolve()) if folder is not None else None
    for key in _uninstalled_plugins(env, root):
        rows.append(
            {
                "id": f"plugin::{key}",
                "name": key.split("@")[0],
                "source": "plugin",
                "target": "",
                "enabled": False,
                "missing": ["instalar el plugin en Claude Code"],
                "tools": [],
            }
        )
    return rows
