"""Los CLIs por suscripción que Daimon conoce: dónde están, cómo se instalan y si contestan.

Una sola lista para el panel (Cerebro → Modelos), el ejecutor y la prueba. Hasta el 24/11 el
panel sólo miraba si el binario existía en el PATH del host: decía «instalado» de un Claude Code
con la sesión vencida y «no instalado» de un opencode que vivía en `~/.opencode/bin`.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..agents.redact import redact
from ..child_env import sanitized_child_environment
from ..procesos import is_windows

CliRunner = Callable[[list[str], Path, dict[str, str], float], Awaitable[tuple[int, str, str]]]

_PROBE_PROMPT = "Respondé solamente con la palabra: ok"
PROBE_TIMEOUT_SECS = 90.0


@dataclass(frozen=True)
class CliInfo:
    """Un CLI: su binario, el comando oficial que lo instala (en Windows, otro) y la llamada mínima que lo prueba."""

    id: str
    name: str
    binary: str
    install: str
    install_windows: str
    probe: tuple[str, ...]
    #: Los modelos que se le pueden pedir, como `(lo que entiende el programa, nombre a la vista)`.
    models: tuple[tuple[str, str], ...] = ()
    #: Los niveles de esfuerzo que acepta (`--effort`), del más rápido al más inteligente.
    efforts: tuple[str, ...] = ()


#: Lo que acepta `--model`: un alias o un nombre completo, nunca algo que parezca otra bandera.
CLI_MODEL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._\[\]-]{0,79}$")


#: Los que se instalan con npm van a `~/.local` (no pide sudo; `ensure_user_bins_on_path` lo suma
#: al PATH del host, que lanzado desde el escritorio no lo trae).
CLI_CATALOG: tuple[CliInfo, ...] = (
    CliInfo(
        "claude-code",
        "Claude Code",
        "claude",
        "curl -fsSL https://claude.ai/install.sh | bash",
        "irm https://claude.ai/install.ps1 | iex",
        # Con el modelo más liviano y sin los conectores de la cuenta: la prueba sólo quiere saber si
        # contesta, y así no gasta de más ni tarda en cargar lo que no va a usar.
        (
            "claude",
            "-p",
            _PROBE_PROMPT,
            "--output-format",
            "json",
            "--no-session-persistence",
            "--strict-mcp-config",
            "--model",
            "haiku",
            "--tools",
            "",
        ),
        # Lo que se ofrece si no se puede leer la lista del programa (`claude_models`): sus alias,
        # que apuntan siempre al modelo más nuevo de cada familia.
        models=(("fable", "Fable"), ("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku")),
        efforts=("low", "medium", "high", "xhigh", "max"),
    ),
    CliInfo(
        "codex",
        "Codex",
        "codex",
        "npm install -g --prefix ~/.local @openai/codex",
        "npm install -g @openai/codex",
        ("codex", "exec", "--ephemeral", "--skip-git-repo-check", "--color", "never", _PROBE_PROMPT),
    ),
    CliInfo(
        "opencode",
        "opencode",
        "opencode",
        "curl -fsSL https://opencode.ai/install | bash",
        "npm install -g opencode-ai",
        ("opencode", "run", "--pure", "--agent", "plan", _PROBE_PROMPT),
    ),
    CliInfo(
        # Gemini con la suscripción de Google. Gemini CLI ya no sirve con cuentas personales (Google
        # lo cortó el 18/6/2026 y manda a Antigravity CLI): éste es su reemplazo (13/12).
        "antigravity",
        "Gemini (Antigravity)",
        "agy",
        "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        "irm https://antigravity.google/cli/install.ps1 | iex",
        ("agy", "-p", _PROBE_PROMPT, "--output-format", "json", "--model", "gemini-4-neon", "--effort", "low"),
        # Las familias de `agy models` (13/12); el esfuerzo va aparte (`--effort`), probado.
        models=(("gemini-4-neon", "Neon"), ("gemini-4-carbon", "Carbon"), ("gemini-4-hydrogen", "Hydrogen")),
        efforts=("low", "medium", "high", "xhigh"),
    ),
    CliInfo(
        "qwen-code",
        "Qwen Code",
        "qwen",
        "npm install -g --prefix ~/.local @qwen-code/qwen-code",
        "npm install -g @qwen-code/qwen-code",
        ("qwen", "-p", _PROBE_PROMPT),
    ),
)

#: El revisor Qwen del Equipo corre sobre opencode: no es una cajita, pero el Equipo pregunta por él.
_TEAM_ALIASES: dict[str, str] = {"opencode-qwen": "opencode"}

#: Dónde instalan estos CLIs fuera del PATH con el que arranca el host (lanzado desde el escritorio,
#: no lee `.bashrc`).
_USER_BIN_DIRS = (
    ".local/bin", ".opencode/bin", ".npm-global/bin", ".bun/bin", ".cargo/bin",
    "AppData/Roaming/npm", "AppData/Local/agy/bin",
)  # fmt: skip


def ensure_user_bins_on_path() -> None:
    """Suma al PATH del host las carpetas de binarios del usuario que existan y falten."""
    current = os.environ.get("PATH", "").split(os.pathsep)
    extra = [str(Path.home() / name) for name in _USER_BIN_DIRS]
    missing = [path for path in extra if path not in current and Path(path).is_dir()]
    if missing:
        os.environ["PATH"] = os.pathsep.join([*current, *missing])


#: Un modelo de Claude: `claude-<familia>-<mayor>[-<menor>][-<fecha>]`.
_CLAUDE_MODEL = re.compile(r"^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-(\d{8}))?$")
#: El orden en que se muestran las familias, de la más capaz a la más liviana. Una que no esté
#: acá (una nueva) va después, por nombre: aparece sola, sin tocar el código.
_CLAUDE_FAMILIES = ("fable", "opus", "sonnet", "haiku")


def claude_models(config_file: Path | None = None) -> tuple[tuple[str, str], ...]:
    """Los modelos que Claude Code conoce, con su versión a la vista («Fable 5.2», «Opus 5.5»…).

    Salen de la lista que el propio programa guarda y actualiza en su archivo de configuración
    (`additionalModelCostsCache` de `~/.claude.json`): cuando sale un modelo nuevo aparece acá sin
    tocar Daimon. Del archivo se leen sólo los nombres de los modelos. Van por familia y, dentro
    de cada una, del más nuevo al más viejo.

    Returns:
        `(id que entiende --model, nombre a la vista)`; vacío si el archivo no está o no sirve.
    """
    if config_file is None:
        base = os.environ.get("CLAUDE_CONFIG_DIR")
        config_file = Path(base) / ".claude.json" if base else Path.home() / ".claude.json"
    try:
        known = json.loads(config_file.read_text(encoding="utf-8")).get("additionalModelCostsCache")
    except (OSError, ValueError, AttributeError):
        return ()
    if not isinstance(known, dict):
        return ()
    found: list[tuple[tuple[int, str], tuple[int, int, str], str, str]] = []
    for model in known:
        match = _CLAUDE_MODEL.match(model) if isinstance(model, str) else None
        if match is None:
            continue
        family, major, minor, date = match.group(1), int(match.group(2)), int(match.group(3) or 0), match.group(4) or ""
        rank = _CLAUDE_FAMILIES.index(family) if family in _CLAUDE_FAMILIES else len(_CLAUDE_FAMILIES)
        version = f"{major}.{minor}" if match.group(3) else str(major)
        found.append(((rank, family), (-major, -minor, date), model, f"{family.capitalize()} {version}"))
    return tuple((model, label) for _family, _version, model, label in sorted(found))


def claude_signed_in() -> bool | None:
    """Si Claude Code tiene la sesión iniciada, según el propio programa (`claude auth status`).

    No gasta: no llama a ningún modelo. `None` si no se pudo saber (no está instalado, no contestó
    a tiempo o contestó otra cosa): ahí no se afirma nada.
    """
    binary = shutil.which("claude")
    if binary is None:
        return None
    try:
        done = subprocess.run(  # noqa: S603 — binario resuelto por `which`, argumentos fijos
            [binary, "auth", "status"],
            capture_output=True,
            text=True,
            timeout=5,
            env=sanitized_child_environment(),
            check=False,
        )
        status = json.loads(done.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        return None
    signed = status.get("loggedIn") if isinstance(status, dict) else None
    return signed if isinstance(signed, bool) else None


def _models_of(cli: CliInfo) -> tuple[tuple[str, str], ...]:
    """Los modelos que se ofrecen de un CLI: los que el programa dice conocer, o los de la lista fija."""
    if cli.id == "claude-code":
        return claude_models() or cli.models
    return cli.models


def cli_info(cli_id: str) -> CliInfo | None:
    return next((cli for cli in CLI_CATALOG if cli.id == cli_id), None)


def cli_status() -> list[dict[str, Any]]:
    """Cada CLI con su nombre, si está instalado y el comando que lo instala."""
    ensure_user_bins_on_path()
    rows: list[dict[str, Any]] = [
        {
            "id": cli.id,
            "name": cli.name,
            "binary": cli.binary,
            "installed": shutil.which(cli.binary) is not None,
            "install": cli.install_windows if is_windows() else cli.install,
            "models": [{"id": model, "label": label} for model, label in _models_of(cli)],
            "efforts": list(cli.efforts),
        }
        for cli in CLI_CATALOG
    ]
    for row in rows:
        if row["id"] == "claude-code" and row["installed"]:
            # Instalado no es con la sesión iniciada: el desplegable lo dice en vez de fallar al correr.
            row["signedIn"] = claude_signed_in()
    rows += [
        {"id": alias, "binary": binary, "installed": shutil.which(binary) is not None}
        for alias, binary in _TEAM_ALIASES.items()
    ]
    return rows


_NO_SESSION = re.compile(r"auth|log ?in|session|credential|unauthori|401|api key|not signed", re.IGNORECASE)


def _last_line(text: str) -> str:
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    return (lines[-1] if lines else "")[:240]


def _claude_verdict(stdout: str) -> tuple[bool, str] | None:
    """Claude Code contesta JSON y puede salir en 0 con `is_error`: se lee, no se confía en el código."""
    try:
        data = json.loads(stdout)
    except ValueError:
        return None
    if not isinstance(data, dict) or "is_error" not in data:
        return None
    return (not data["is_error"], str(data.get("result") or "").strip()[:240])


async def probe_cli(cli_id: str, runner: CliRunner) -> dict[str, Any]:
    """Una llamada mínima al CLI, como la haría una corrida: dice si de verdad contesta.

    «Instalado» no alcanza: sin sesión iniciada (o con la sesión vencida) el CLI existe y no sirve.
    """
    cli = cli_info(cli_id)
    if cli is None:
        raise KeyError(f"no existe el CLI {cli_id}")
    ensure_user_bins_on_path()
    if shutil.which(cli.binary) is None:
        return {"id": cli.id, "ok": False, "state": "no instalado", "detail": f"{cli.name} no está instalado."}
    with tempfile.TemporaryDirectory(prefix="daimon-cli-") as temp:
        try:
            code, stdout, stderr = await runner(
                list(cli.probe), Path(temp), sanitized_child_environment(), PROBE_TIMEOUT_SECS
            )
        except TimeoutError:
            return {
                "id": cli.id,
                "ok": False,
                "state": "con problema",
                "detail": f"No contestó en {int(PROBE_TIMEOUT_SECS)} s.",
            }
        except RuntimeError as exc:
            return {"id": cli.id, "ok": False, "state": "con problema", "detail": str(exc)[:240]}
    verdict = _claude_verdict(stdout) if cli.id == "claude-code" else None
    ok, said = verdict if verdict is not None else (code == 0, _last_line(stderr) or _last_line(stdout))
    if ok:
        return {"id": cli.id, "ok": True, "state": "listo", "detail": "Contesta."}
    # Lo que imprimió el CLI va a la pantalla: si coló una clave en su error, se tapa.
    said = redact(said)
    no_session = bool(_NO_SESSION.search(said))
    return {
        "id": cli.id,
        "ok": False,
        "state": "sin sesión" if no_session else "con problema",
        "detail": (
            f"Sin sesión iniciada: abrilo en la terminal e iniciá sesión. ({said})"
            if no_session
            else said or "Falló sin decir por qué."
        ),
    }
