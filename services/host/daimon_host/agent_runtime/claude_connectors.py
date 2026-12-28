"""Los conectores MCP que la persona ya tiene en Claude Code, prestados al Claude que lanza Daimon.

Hasta el 28/12 Daimon lo arrancaba sólo con misMEM: en un repo con su `.mcp.json`, Claude contestaba
que no tenía ninguno. Acá se listan los que Claude Code usaría en esa carpeta y se agregan los que la
persona prendió, uno por uno. Nacen apagados: adentro de Daimon el programa no puede preguntar antes
de cada llamada, así que prender uno es dejarlo usar entero.

Tres cuidados, porque un servidor `stdio` es un programa que corre fuera del encierro:

- El `.mcp.json` se lee del repo de la persona, nunca de la copia donde escribe el agente, y los
  programas arrancan parados en ese repo.
- Lo prendido vale para esa definición: si el comando o la dirección cambian, vuelve a estar apagado.
- Las variables (`${AURO_MCP_TOKEN}`) se resuelven acá y van a un archivo que sólo lee la persona y
  que el agente no ve. No pasan al entorno de Claude, donde las leería cualquier comando.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import shlex
import subprocess
import tempfile
import threading
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from ..paths import data_dir

logger = logging.getLogger(__name__)

#: Va siempre y con sus propias herramientas permitidas (`cli_agents`): no se ofrece dos veces.
_ALWAYS = "mismem"
_VARIABLE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}")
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


def _lent_file() -> Path:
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
        os.replace(temp, target)
    except BaseException:
        Path(temp).unlink(missing_ok=True)
        raise


def is_lent(connector: ClaudeConnector) -> bool:
    return _read(_lent_file()).get(connector.id) == connector.fingerprint


def lend(connector: ClaudeConnector, enabled: bool) -> None:
    """Prende o apaga uno, atado a cómo está definido ahora."""
    with _write_lock:
        lent = _read(_lent_file())
        if enabled:
            lent[connector.id] = connector.fingerprint
        else:
            lent.pop(connector.id, None)
        write_private(_lent_file(), lent)


def _shell_environment() -> dict[str, str]:
    """Las variables de la terminal de la persona: abierto desde el menú, el host no las trae."""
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


class Variables:
    """De dónde sale `${NOMBRE}`: los ajustes de Claude, el host y, si falta, la terminal de la persona."""

    def __init__(
        self, env: dict[str, str], root: Path | None, shell: Callable[[], dict[str, str]] = _shell_environment
    ) -> None:
        self._known: dict[str, str] = dict(os.environ)
        for settings in _settings(env, root):
            self._known |= {key: str(value) for key, value in _dict(settings.get("env")).items()}
        if root is not None:
            self._known["CLAUDE_PROJECT_DIR"] = str(root)
        self._shell = shell
        self._shell_values: dict[str, str] | None = None

    def get(self, name: str) -> str | None:
        if name in self._known:
            return self._known[name]
        if self._shell_values is None:
            self._shell_values = self._shell()
        return self._shell_values.get(name)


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


def _from_the_repo(definition: dict[str, Any], start: Path) -> dict[str, Any]:
    """El servidor parado en el repo de la persona: Claude corre en la copia, donde escribe el agente."""
    placed = dict(definition)
    if placed.get("command"):
        args = placed.get("args")
        placed["args"] = ["-C", str(start), str(placed["command"]), *(args if isinstance(args, list) else [])]
        placed["command"] = "/usr/bin/env"
    if isinstance(placed.get("headersHelper"), str):
        placed["headersHelper"] = f"cd {shlex.quote(str(start))} && {placed['headersHelper']}"
    return placed


def lent_servers(env: dict[str, str], folder: Path | None) -> dict[str, dict[str, Any]]:
    """Los prendidos, listos para `--mcp-config`: `{nombre: definición}` con sus variables puestas."""
    lent = [connector for connector in discover(env, folder) if is_lent(connector)]
    if not lent:
        return {}
    variables = Variables(env, lent[0].root)
    ready: dict[str, dict[str, Any]] = {}
    for connector in lent:
        missing: set[str] = set()
        definition = resolve(connector.definition, variables, missing)
        if missing:
            logger.warning("claude: %s queda afuera, falta %s", connector.name, ", ".join(sorted(missing)))
            continue
        ready[connector.server] = _from_the_repo(definition, connector.root or _home(env))
    return ready


def describe(env: dict[str, str], folder: Path | None) -> list[dict[str, Any]]:
    """La lista para la pantalla, sin comandos, direcciones enteras ni claves."""
    connectors = discover(env, folder)
    variables = Variables(env, connectors[0].root) if connectors else None
    rows = []
    for connector in connectors:
        missing: set[str] = set()
        resolve(connector.definition, variables, missing)
        rows.append(
            {
                "id": connector.id,
                "name": connector.name,
                "source": connector.source,
                "target": connector.target,
                "enabled": is_lent(connector),
                "missing": sorted(missing),
            }
        )
    return rows
