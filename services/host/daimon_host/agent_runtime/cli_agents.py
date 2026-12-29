"""Adaptadores de CLIs con suscripción y el workspace acotado que comparten.

Primera capa sobre `_base`. Agrupa lo que ejecuta un binario externo (`claude`,
`codex`, `opencode`) contra un worktree del repo: el saneado del entorno para no
filtrar API keys, la resolución del workspace, el timeout de política y la
materialización del diff. Es el único módulo que conoce `DAIMON_ROOT` y
`git_workflow`, así que es también el único punto de parcheo de esos nombres.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import shutil
import sys
import tempfile
import uuid
from functools import partial
from pathlib import Path
from typing import Any

from ..agent_kernel import ArtifactCreate, progress
from ..agents.redact import redact
from ..agents.sandbox import sandbox_prefix, secret_paths
from ..child_env import sanitized_child_environment
from ..git_workflow import GitWorkflowError, worktree_diff, worktree_status
from ..paths import DAIMON_ROOT, data_dir, data_uri
from . import claude_bash_hook, claude_connectors
from ._base import AgentExecutionResult, _ExecutorBase
from .claude_stream import ClaudeStream
from .cli_catalog import CLI_MODEL, cli_info
from .cli_catalog import cli_status as cli_status
from .prompts import _execution_prompt

logger = logging.getLogger(__name__)

# Keep CLI login caches available without leaking provider/API secrets. La
# implementación se mudó a `daimon_host/child_env.py` cuando `run_command` del
# agente nativo pasó a necesitar exactamente el mismo saneado: una sola lista de
# secretos, no dos que se desincronizan. El alias mantiene el nombre que
# `agent_runtime/__init__.py` re-exporta y que los tests parchean.
_subscription_cli_environment = sanitized_child_environment


def _workspace_for_context(context: dict[str, Any]) -> Path:
    raw = str(context["run"].get("workspace") or "").strip()
    candidate = Path(raw) if raw else DAIMON_ROOT
    if not candidate.is_absolute():
        candidate = DAIMON_ROOT / candidate
    resolved = candidate.resolve()
    if not resolved.is_relative_to(DAIMON_ROOT.resolve()) or not resolved.is_dir():
        raise RuntimeError("subscription CLI workspace must be inside the Daimon repo")
    return resolved


def _read_in_place(context: dict[str, Any]) -> Path | None:
    """La carpeta personal que la corrida lee sin copia, o `None` si la corrida no es de ésas.

    Una carpeta personal (Descargas, fotos…) no se copia ni se vuelve repo (`work_folders`, Lucas,
    8/12): quien sólo lee la lee donde está. Sólo la pide quien no escribe, sólo vale si la corrida
    lo dice (`read_in_place`) y sólo debajo de las raíces permitidas del modo Work. Fuera de eso,
    `_workspace_for_context` sigue exigiendo una carpeta dentro de Daimon.
    """
    policy = context["run"].get("policy") or {}
    if policy.get("read_in_place") is not True:
        return None
    raw = str(context["run"].get("workspace") or "").strip()
    if not raw or not Path(raw).is_absolute():
        return None
    resolved = Path(raw).resolve()
    # Import tardío: coding_workflow importa el runtime de agentes.
    from ..coding_workflow import external_roots_from_env

    if not resolved.is_dir() or not any(resolved.is_relative_to(root.resolve()) for root in external_roots_from_env()):
        raise RuntimeError("la carpeta a leer queda fuera de las raíces permitidas")
    return resolved


def _workspace_label(workspace: Path) -> str:
    """Dónde trabajó, para la tarea: relativo a Daimon, o la ruta entera si es una carpeta personal.

    Una carpeta leída en el lugar (Descargas) está fuera de Daimon: `relative_to` ahí tiraba
    ValueError después de que Claude ya había contestado, y la respuesta se perdía (12/12/2026).
    """
    root = DAIMON_ROOT.resolve()
    return str(workspace.relative_to(root)) if workspace.is_relative_to(root) else str(workspace)


#: Espacio de nombres fijo para derivar la conversación de Claude Code de la sesión de Daimon.
_CLAUDE_SESSIONS = uuid.UUID("6f0c1a52-3d0e-4d0b-9c35-0f6a8a3a9d11")


def _claude_session_id(context: dict[str, Any]) -> str | None:
    """La conversación de Claude Code que corresponde a esta sesión de Daimon, o `None` sin sesión.

    Sale de la sesión, así no hay nada que guardar ni que se desincronice: el mismo hilo da siempre
    el mismo id, conteste o escriba. Las tareas de Claude Code de una corrida van una detrás de la
    otra (en modo Plan, armar el plan y después hacerlo), así que no se pisan.

    No depende de la carpeta: la sesión cambia de copia después de integrar, y cada vez que un
    turno que no cambió nada suelta la suya (`release_idle_copy`). Hasta el 1/12 eso era otra
    conversación y Claude seguía con un resumen de los pedidos; el programa retoma una conversación
    desde cualquier carpeta (probado con el real, 2.1.332, también con la carpeta original borrada).
    """
    session = str((context.get("session") or {}).get("id") or context["run"].get("session_id") or "")
    if not session:
        return None
    return str(uuid.uuid5(_CLAUDE_SESSIONS, session))


def _claude_session_exists(session_id: str, env: dict[str, str]) -> bool:
    """Si Claude Code ya tiene guardada esa conversación (`<config>/projects/<carpeta>/<id>.jsonl`)."""
    config = env.get("CLAUDE_CONFIG_DIR") or str(Path(env.get("HOME") or Path.home()) / ".claude")
    try:
        return any((Path(config) / "projects").glob(f"*/{session_id}.jsonl"))
    except OSError:
        return False


#: Qué puede usar Claude Code lanzado por Daimon (decisión de «quiero usar Claude
#: entero desde Daimon», con la consola, la web y misMEM). Los conectores de su cuenta de claude.ai
#: —correo, Drive, calendario— no; los de su configuración, los que prenda (`claude_connectors`).
#: Adentro de Daimon el programa no puede preguntar paso a paso: lo que está en «permitidas» corre
#: sin preguntar y todo lo demás se rechaza solo. `ToolSearch` es con lo que encuentra las
#: herramientas de misMEM. Probado con el programa real (2.1.332): la consola y misMEM corren, y
#: Google Calendar vuelve «no tenés permiso».
_CLAUDE_WORK_TOOLS = "Bash,Read,Edit,Write,Glob,Grep,WebSearch,WebFetch,ToolSearch"
#: De misMEM, buscar y guardar, que es lo que Lucas eligió darle. Borrar (`forget`), reescribir
#: (`mem_update`) y reorganizar la memoria (`consolidate`, `crystallize`) quedan afuera: el servidor
#: entero (`mcp__mismem`) los habilitaba sin preguntar (/optimus del 1/12).
_MISMEM_READ = "mcp__mismem__recall,mcp__mismem__mem_search,mcp__mismem__mem_context,mcp__mismem__mem_get_observation"
_MISMEM_SAVE = "mcp__mismem__capture,mcp__mismem__mem_save"
_CLAUDE_WORK_ALLOWED = f"Bash,WebFetch,WebSearch,{_MISMEM_READ},{_MISMEM_SAVE}"
#: Contestando (charla y consultas): lee, busca en la web y busca en misMEM. Sin consola, sin
#: escribir archivos y sin guardar nada en la memoria.
_CLAUDE_ANSWER_TOOLS = "Read,Glob,Grep,WebSearch,WebFetch,ToolSearch"
_CLAUDE_ANSWER_ALLOWED = f"WebFetch,WebSearch,{_MISMEM_READ}"


#: Cuánto espera Claude Code a los conectores, en milisegundos. Medido con el programa real (2.1.354, 28/12):
#: por defecto no arranca hasta que contesten todos o pasen 30 s, en cada pedido, y al que tarda más lo deja
#: afuera. Así arranca a los 20 s como mucho y el lento se suma solo cuando termina; los programas, de a diez
#: y no de a tres (cinco de 8 s cada uno: 9 s en vez de 18).
_CONNECTOR_WAITS = {
    "CLAUDE_CODE_MCP_STARTUP_WAIT_MS": "20000",
    "MCP_TIMEOUT": "60000",
    "MCP_SERVER_CONNECTION_BATCH_SIZE": "10",
}


def _claude_connectors(
    env: dict[str, str], folder: Path | None = None, *, read_only: bool = False
) -> tuple[list[str], list[str]]:
    """Con qué conectores arranca Claude Code lanzado por Daimon: misMEM y los que la persona prestó.

    Por defecto el programa carga TODOS los de la cuenta (correo, Drive, calendario, tienda…): son
    unas 140 herramientas que no puede usar acá —no están permitidas— y que igual viajan en cada
    turno y demoran el arranque. Medido el 30/11 con el programa real, un «hola»: 5,6 s con todos,
    1,9 s sin ninguno. Se le pasa una configuración propia en un archivo que sólo lee la persona. Las
    claves no van ahí ni en la línea de comandos: completan `env`, y el archivo las nombra.

    `folder` es la carpeta de la persona, no la copia (`claude_connectors`). Devuelve los argumentos
    y las herramientas que se suman a las permitidas. Sin ninguno, o si no se pueden preparar,
    arranca sin conectores.
    """
    strict = ["--strict-mcp-config"]
    try:
        lent = claude_connectors.lent_servers(env, folder, read_only=read_only)
    except (OSError, ValueError, TypeError, KeyError) as exc:
        logger.warning("claude: no se pudieron preparar los conectores (%s)", type(exc).__name__)
        return strict, []
    # Uno por carpeta y por modo: dos corridas a la vez no se pisan la lista.
    key = hashlib.sha256(f"{folder or ''}{'?' if read_only else ''}".encode()).hexdigest()[:12]
    target = data_dir() / "claude" / f"mcp-{key}.json"
    try:
        # Hasta la 0.1.1-beta.3 las claves quedaban escritas en estos: uno por carpeta que se haya usado.
        for old in (target.with_name("conectores.json"), *target.parent.glob("conectores-*.json")):
            if old != claude_connectors.lent_file():
                old.unlink(missing_ok=True)
        if not lent.servers:
            target.unlink(missing_ok=True)
            return strict, []
        claude_connectors.write_private(target, {"mcpServers": lent.servers})
    except OSError as exc:
        logger.warning("claude: no se pudieron guardar los conectores (%s); arranca sin ellos", type(exc).__name__)
        return strict, []
    env.update(lent.secrets)
    # Lo que la persona tenga puesto en su entorno gana.
    env.update({name: value for name, value in _CONNECTOR_WAITS.items() if name not in env})
    return [*strict, "--mcp-config", str(target)], lent.tools


def _source_folder(context: dict[str, Any]) -> Path | None:
    """La carpeta que la persona eligió para la sesión, no la copia donde escribe el agente."""
    raw = ((context.get("session") or {}).get("metadata") or {}).get("source_workspace")
    if not isinstance(raw, str):
        return None
    folder = Path(raw) if Path(raw).is_absolute() else DAIMON_ROOT / raw
    return folder if folder.is_dir() else None


#: La carpeta con el lanzador `daimon-encierro`; va primera en el PATH del programa.
_CLAUDE_ENCIERRO_BIN = Path(__file__).resolve().parent / "encierro"


def _rule_path(path: Path) -> str:
    """Una ruta absoluta en las reglas de Claude Code: `//home/ana/.ssh`; en Windows, `//c/Users/ana/.ssh`."""
    drive = path.drive.rstrip(":").lower()
    return f"//{drive}/{path.relative_to(path.anchor).as_posix()}" if len(drive) == 1 else f"/{path.as_posix()}"


def _claude_confinement(workspace: Path, env: dict[str, str], *, read_only: bool) -> list[str]:
    """Lo que encierra a Claude Code lanzado por Daimon (decisión de Lucas, 1/12). Completa `env`.

    El programa corre con el usuario de la persona, y un texto malicioso dentro de un repo podía
    hacerle leer la clave de misMEM o su propia sesión y sacarlas por la web. Dos cierres:

    - **Las herramientas de leer** no salen de la copia (`blockReadsOutsideWorkingDirectories`), y
      las claves quedan negadas aunque estén adentro (el `.env` del repo de Daimon).
    - **La consola** corre adentro del encierro del agente nativo (`agents/sandbox.py`): sin red
      —ni siquiera el host—, sin ver las claves ni la carpeta de Claude, y escribiendo sólo en la
      copia. El encierro propio del programa no sirve acá: en Ubuntu no arranca («nested userns is
      capability-restricted», probado el 1/12). Un gancho (`claude_bash_hook.py`) cambia cada
      comando por `daimon-encierro '<comando>'`, y ese lanzador lo corre con el encierro que le
      llega por el entorno.

    Sin bubblewrap (`DAIMON_AGENT_SANDBOX=auto`) la consola corre como antes y `sandbox_prefix` lo
    avisa en el log; con `required`, la tarea falla.

    La web sigue abierta (WebFetch, decisión del 30/11): lo que está en la copia puede salir.
    """
    home = Path(env.get("HOME") or Path.home())
    own = [home / ".claude", data_dir() / "claude"]
    if env.get("CLAUDE_CONFIG_DIR"):
        own.append(Path(env["CLAUDE_CONFIG_DIR"]))
    denied: list[str] = []
    for secret in (*secret_paths(), *own):
        denied += [f"Read({_rule_path(secret)})", f"Read({_rule_path(secret)}/**)"]  # la ruta y lo de adentro
    settings: dict[str, Any] = {
        "permissions": {"blockReadsOutsideWorkingDirectories": True, "deny": denied},
    }
    if not read_only:
        prefix = sandbox_prefix(workspace, allow_writes=True, hidden=tuple(own))
        if prefix:
            env["DAIMON_CLAUDE_SANDBOX"] = json.dumps(prefix)
            env["PATH"] = f"{_CLAUDE_ENCIERRO_BIN}{os.pathsep}{env.get('PATH', '')}"
            hook = f"{sys.executable} -I {claude_bash_hook.__file__}"
            settings["hooks"] = {"PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": hook}]}]}
    return ["--settings", json.dumps(settings)]


class _CodingCliMixin(_ExecutorBase):
    """Capacidades que corren un CLI de suscripción sobre el repo."""

    def workspace_diff_artifact(self, context: dict[str, Any]) -> ArtifactCreate | None:
        """Materialize a bounded patch for an isolated coding workspace."""
        metadata = (context.get("session") or {}).get("metadata") or {}
        git_meta = metadata.get("git") if isinstance(metadata, dict) else None
        if not isinstance(git_meta, dict) or not git_meta.get("base_commit"):
            return None
        workspace = _workspace_for_context(context)
        try:
            patch = worktree_diff(workspace, str(git_meta["base_commit"]))
            if patch == "Sin cambios.":
                return None
            target = data_dir() / "artifacts" / context["run"]["id"] / f"{context['task']['id']}.patch"
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(patch.encode("utf-8"))
            checksum = hashlib.sha256(patch.encode()).hexdigest()
            return ArtifactCreate(
                task_id=context["task"]["id"],
                agent_id=context["task"]["agent_id"],
                kind="code-diff",
                name=f"Diff de {context['task']['title']}",
                uri=data_uri(target),
                checksum=checksum,
                metadata={
                    "workspace": str(workspace.relative_to(DAIMON_ROOT)),
                    "base_commit": str(git_meta["base_commit"]),
                    "status": worktree_status(workspace),
                },
            )
        except (GitWorkflowError, OSError):
            logger.warning("could not materialize coding diff artifact", exc_info=True)
            return None

    def _cli_timeout(self, context: dict[str, Any]) -> float:
        policy = context["run"].get("policy") or {}
        return float(max(30, min(int(policy.get("timeout_seconds", 600)), 1800)))

    async def _run_claude_code(self, context: dict[str, Any], *, read_only: bool = False) -> AgentExecutionResult:
        """Una tarea con Claude Code. `read_only`: contesta leyendo, sin consola ni herramientas para escribir."""
        if shutil.which("claude") is None:
            raise RuntimeError("claude CLI is not installed")
        workspace = (_read_in_place(context) if read_only else None) or _workspace_for_context(context)
        prompt = _execution_prompt(context)
        env = _subscription_cli_environment()
        task_id = str((context.get("task") or {}).get("id") or "")
        # Cada pedido de una sesión sigue la misma conversación de Claude Code: se acuerda de lo
        # que leyó y cambió, en vez de arrancar de cero con un resumen de los pedidos anteriores.
        # Sin sesión (una tarea suelta) no se guarda nada, como siempre.
        session_id = _claude_session_id(context)
        if session_id is None:
            session_args = ["--no-session-persistence"]
        elif _claude_session_exists(session_id, env):
            session_args = ["--resume", session_id]
        else:
            session_args = ["--session-id", session_id]

        # El modelo que la persona eligió en el desplegable; sin eso, el que el programa tenga.
        model = str((context["run"].get("policy") or {}).get("writer_model") or "")
        model_args = ["--model", model] if CLI_MODEL.match(model) else []
        effort = str((context["run"].get("policy") or {}).get("writer_effort") or "")
        claude = cli_info("claude-code")
        if claude is not None and effort in claude.efforts:
            model_args += ["--effort", effort]

        # En otro hilo: puede preguntarle las variables a la terminal de la persona, que tarda segundos.
        connectors, lent_tools = await asyncio.to_thread(
            _claude_connectors, env, _source_folder(context), read_only=read_only
        )
        confinement = _claude_confinement(workspace, env, read_only=read_only)

        async def attempt(session: list[str]) -> tuple[int, ClaudeStream]:
            args = [
                "claude",
                "-p",
                prompt,
                # Un evento por renglón, para mostrar cada paso mientras trabaja (`claude_stream`).
                "--output-format",
                "stream-json",
                "--verbose",
                # Con cada pedacito que escribe, para distinguir «está pensando» de «no contesta».
                "--include-partial-messages",
                *model_args,
                *session,
                *connectors,
                *confinement,
                "--permission-mode",
                "acceptEdits",
                "--tools",
                _CLAUDE_ANSWER_TOOLS if read_only else _CLAUDE_WORK_TOOLS,
                "--allowedTools",
                ",".join([_CLAUDE_ANSWER_ALLOWED if read_only else _CLAUDE_WORK_ALLOWED, *lent_tools]),
            ]
            stream = ClaudeStream(
                workspace,
                on_report=partial(progress.report, task_id) if task_id else None,
                on_step=partial(progress.record, task_id) if task_id else None,
            )
            if lent_tools:
                stream.connecting()
            watch = asyncio.create_task(stream.watch())
            try:
                code, _stderr = await self.cli_line_runner(
                    args, workspace, env, self._cli_timeout(context), stream.feed
                )
            finally:
                watch.cancel()
            return code, stream

        code, stream = await attempt(session_args)
        if session_id is not None and not stream.started and (code != 0 or stream.is_error or not stream.finished):
            # No llegó a trabajar: puede ser la conversación (borrada, en uso, de otra versión del
            # programa). Se prueba una vez sin ella, que es como corría antes; si el problema es
            # otro (sin sesión iniciada, sin cupo), vuelve a fallar y ese es el error que se muestra.
            logger.warning("claude: la conversación %s no arrancó (código %s); se sigue sin ella", session_id, code)
            code, stream = await attempt(["--no-session-persistence"])
        if code != 0 or stream.is_error:
            # Sin sesión o sin cupo el programa lo dice en el resultado: eso es lo que hay que mostrar.
            if stream.output:
                # Lo que dijo el programa se guarda con la tarea y se muestra: sin secretos adentro.
                raise RuntimeError(f"claude CLI unavailable: {redact(stream.output)[:500]}")
            raise RuntimeError(f"claude CLI exited with code {code}")
        if not stream.finished:
            raise RuntimeError("claude CLI returned no result")
        output, usage = stream.output, stream.usage
        if not output:
            raise RuntimeError("claude CLI returned an empty response")
        return AgentExecutionResult(
            output=output,
            model_id="claude-code-subscription",
            prompt_tokens=int(usage.get("input_tokens", 0)),
            completion_tokens=int(usage.get("output_tokens", 0)),
            metadata={
                "provider": "claude-code",
                "billing": "claude-subscription",
                "workspace": _workspace_label(workspace),
                "terminal_allowed": not read_only,
                "model": model if "--model" in model_args else None,
                "effort": effort if "--effort" in model_args else None,
                "continued": session_args[0] == "--resume" and stream.session_id == session_id,
            },
        )

    async def _run_codex(self, context: dict[str, Any], *, sandbox: str = "workspace-write") -> AgentExecutionResult:
        if shutil.which("codex") is None:
            raise RuntimeError("codex CLI is not installed")
        workspace = _workspace_for_context(context)
        prompt = _execution_prompt(context)
        args = [
            "codex",
            "exec",
            "--ephemeral",
            "--ignore-user-config",
            "--sandbox",
            sandbox,
            "--skip-git-repo-check",
            "--color",
            "never",
            "--json",
            "-C",
            str(workspace),
        ]
        for attachment in context.get("attachments") or []:
            if attachment.get("kind") == "image":
                args.extend(["--image", str(attachment["path"])])
        args.append(prompt)
        code, stdout, _stderr = await self.cli_runner(
            args,
            workspace,
            _subscription_cli_environment(),
            self._cli_timeout(context),
        )
        if code != 0:
            raise RuntimeError(f"codex CLI exited with code {code}")
        output = ""
        usage: dict[str, Any] = {}
        for raw in stdout.splitlines():
            try:
                event = json.loads(raw)
            except json.JSONDecodeError:
                continue
            item = event.get("item") or {}
            if event.get("type") == "item.completed" and item.get("type") == "agent_message":
                output = str(item.get("text") or output)
            if event.get("type") == "turn.completed":
                usage = event.get("usage") or usage
        if not output.strip():
            raise RuntimeError("codex CLI returned an empty response")
        return AgentExecutionResult(
            output=output,
            model_id="codex-subscription",
            prompt_tokens=int(usage.get("input_tokens", 0)),
            completion_tokens=int(usage.get("output_tokens", 0)),
            metadata={
                "provider": "codex-cli",
                "billing": "chatgpt-subscription",
                "workspace": str(workspace.relative_to(DAIMON_ROOT)),
                "sandbox": sandbox,
            },
        )

    async def _run_opencode_qwen_review(self, context: dict[str, Any]) -> AgentExecutionResult:
        """Review a bounded patch with Qwen while isolating the writable source tree."""
        if shutil.which("opencode") is None:
            raise RuntimeError("OpenCode CLI is not installed")
        workspace = _workspace_for_context(context)
        metadata = (context.get("session") or {}).get("metadata") or {}
        git_meta = metadata.get("git") if isinstance(metadata, dict) else None
        if not isinstance(git_meta, dict) or not git_meta.get("base_commit"):
            raise RuntimeError("Qwen review requires an isolated Git workflow")
        patch = worktree_diff(workspace, str(git_meta["base_commit"]))
        if patch == "Sin cambios.":
            raise RuntimeError("Qwen review found no code diff to inspect")
        policy = context["run"].get("policy") or {}
        model = str(policy.get("opencode_qwen_model") or "alibaba-token-plan/qwen3.7-max")
        runtime = DAIMON_ROOT / ".daimon-runtime" / "review-snapshots"
        runtime.mkdir(parents=True, exist_ok=True)
        output = ""
        usage: dict[str, Any] = {}
        attempts = 0
        with tempfile.TemporaryDirectory(prefix="qwen-", dir=runtime) as temp:
            snapshot = Path(temp)
            (snapshot / "change.patch").write_bytes(patch.encode("utf-8"))
            base_prompt = (
                f"{_execution_prompt(context)}\n\n"
                "La única evidencia de código autorizada está en change.patch. "
                "Leé ese archivo, no modifiques ningún archivo, no accedas al workspace "
                "fuente y devolvé una revisión concisa con veredicto, defectos y pruebas. "
                "Siempre terminá emitiendo una respuesta textual, incluso si no hay defectos."
            )
            for attempts in range(1, 3):
                prompt = base_prompt
                if attempts > 1:
                    prompt += " Reintentá y respondé obligatoriamente con texto."
                args = [
                    "opencode",
                    "run",
                    "--pure",
                    "--model",
                    model,
                    "--agent",
                    "plan",
                    "--format",
                    "json",
                    "--dir",
                    str(snapshot),
                    "--title",
                    f"Daimon review {context['run']['id']}",
                    prompt,
                ]
                code, stdout, _stderr = await self.cli_runner(
                    args,
                    snapshot,
                    _subscription_cli_environment(),
                    self._cli_timeout(context),
                )
                if code != 0:
                    if attempts == 2:
                        raise RuntimeError(f"OpenCode Qwen exited with code {code}")
                    continue
                for raw in stdout.splitlines():
                    try:
                        event = json.loads(raw)
                    except json.JSONDecodeError:
                        continue
                    part = event.get("part") or {}
                    if part.get("type") == "text":
                        output += str(part.get("text") or "")
                    if event.get("type") == "step_finish":
                        usage = part.get("tokens") or usage
                if output.strip():
                    break
        if not output.strip():
            raise RuntimeError(f"OpenCode Qwen returned an empty response after {attempts} attempts")
        return AgentExecutionResult(
            output=output.strip(),
            model_id=model,
            prompt_tokens=int(usage.get("input", 0)),
            completion_tokens=int(usage.get("output", 0)),
            metadata={
                "provider": "opencode",
                "billing": "alibaba-token-plan",
                "review_isolation": "patch-only-temporary-snapshot",
                "source_workspace": str(workspace.relative_to(DAIMON_ROOT)),
                "generation_attempts": attempts,
            },
        )

    async def _run_opencode_qwen(self, context: dict[str, Any]) -> AgentExecutionResult:
        """Edit only the isolated coding worktree through authenticated OpenCode."""
        if shutil.which("opencode") is None:
            raise RuntimeError("OpenCode CLI is not installed")
        workspace = _workspace_for_context(context)
        policy = context["run"].get("policy") or {}
        model = str(policy.get("opencode_qwen_model") or "alibaba-token-plan/qwen3.7-max")
        prompt = (
            f"{_execution_prompt(context)}\n\n"
            "Trabajá únicamente dentro del workspace actual. Implementá el cambio, "
            "ejecutá las pruebas proporcionales y terminá con un resumen textual de "
            "archivos modificados y verificaciones."
        )
        args = [
            "opencode",
            "run",
            "--pure",
            "--model",
            model,
            "--agent",
            "build",
            "--format",
            "json",
            "--dir",
            str(workspace),
            "--title",
            f"Daimon writer {context['run']['id']}",
            prompt,
        ]
        code, stdout, stderr = await self.cli_runner(
            args,
            workspace,
            _subscription_cli_environment(),
            self._cli_timeout(context),
        )
        if code != 0:
            detail = stderr.strip().splitlines()[-1] if stderr.strip() else ""
            raise RuntimeError(f"OpenCode Qwen exited with code {code}" + (f": {detail[:500]}" if detail else ""))
        output = ""
        usage: dict[str, Any] = {}
        for raw in stdout.splitlines():
            try:
                event = json.loads(raw)
            except json.JSONDecodeError:
                continue
            part = event.get("part") or {}
            if part.get("type") == "text":
                output += str(part.get("text") or "")
            if event.get("type") == "step_finish":
                usage = part.get("tokens") or usage
        if not output.strip():
            raise RuntimeError("OpenCode Qwen writer returned an empty response")
        return AgentExecutionResult(
            output=output.strip(),
            model_id=model,
            prompt_tokens=int(usage.get("input", 0)),
            completion_tokens=int(usage.get("output", 0)),
            metadata={
                "provider": "opencode",
                "billing": "alibaba-token-plan",
                "workspace": str(workspace.relative_to(DAIMON_ROOT)),
                "agent": "build",
            },
        )
