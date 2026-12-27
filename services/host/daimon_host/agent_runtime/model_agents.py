"""Turnos de modelo y capacidades locales gateadas del ejecutor.

Segunda capa: lo que no delega en un CLI externo. Cubre el helper local de
evidencia, el turno de modelo genérico (memoria, captioning de imágenes,
reintentos ante respuesta vacía) y los agentes de código, browser y computer
que se importan perezosamente para no pagar sus dependencias en el arranque.
"""

from __future__ import annotations

import asyncio
import dataclasses
import difflib
import inspect
import json
import logging
import os
import re
import time
from collections.abc import Callable, Sequence
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, Any

import httpx

from ..agent_kernel import progress
from ..agents.close_tests import RelatedRun, close_tests_check
from ..agents.endpoints import AgentEndpoint, is_local_ref, resolve_agent_endpoint
from ..agents.loop_guard import writes_tool_calls_as_text
from ..agents.openai_agent import CloseCheck, StepSink, TraceSink
from ..agents.project_rules import load_project_rules
from ..agents.repo_map import build_repo_map
from ..agents.thought_voice import ThoughtVoice, local_say
from ..agents.verify_env import PREPARE_TIMEOUT_S, VerifyEnvironment, prepare_test_environment
from ..agents.workspace_tools import DEFAULT_COMMAND_ALLOWLIST, StepGate, WorkspaceTools
from ..backends import BackendResult, ChatMessage, OpenAICompatBackend, code_engine
from ..backends.code_engine import CodeProfile
from ..git_workflow import GitWorkflowError, worktree_diff
from ..local_model import local_endpoint
from ..paths import DAIMON_ROOT
from ..reasoning_variants import variant_params
from . import cli_agents
from ._base import AgentExecutionResult
from .agy_agent import _AntigravityMixin
from .image_captions import describe_images
from .prompts import _PERSONAS, _execution_prompt

if TYPE_CHECKING:
    from ..agents.openai_agent import AgentOutcome

logger = logging.getLogger(__name__)


def _relative_workspace(workspace: Path) -> str:
    """Repo-relative path to record for a workspace, never the absolute one.

    `_workspace_for_context` guarantees containment inside `DAIMON_ROOT` in
    production, matching the convention in `cli_agents.py`. The fallback only
    exists because unit tests monkeypatch that guard away for isolation.
    """
    try:
        return str(workspace.relative_to(DAIMON_ROOT))
    except ValueError:
        return str(workspace)


def _resolve_native_endpoint(policy: dict[str, Any], connections: Any, *, think: bool = False) -> AgentEndpoint:
    """Resolve the endpoint a native run asked for, or fail loudly.

    Never falls back to `local` on an invalid reference: answering with a
    different model would produce a plausible but wrong close-out.

    `think` is for the agents that run the tool loop: the local model thinks there
    when its server was launched for it. One-turn agents never ask.
    """
    ref = str(policy.get("model_ref") or "local")
    try:
        endpoint = resolve_agent_endpoint(ref, connections=connections, think=think)
    except ValueError as exc:
        raise RuntimeError(f"no se pudo resolver el modelo de la ejecución: {exc}") from exc
    return _with_reasoning_variant(endpoint, ref, str(policy.get("reasoning_variant") or ""), connections)


def _with_reasoning_variant(endpoint: AgentEndpoint, ref: str, variant: str, connections: Any) -> AgentEndpoint:
    """El endpoint con el esfuerzo que la persona eligió para ese modelo, si el modelo lo tiene.

    Lo mismo que hace el chat (`escalation`): los campos salen de `reasoning_variants`, que no
    manda una variante que el modelo no ofrece. El modelo local no tiene variantes.
    """
    if not variant or is_local_ref(ref) or connections is None:
        return endpoint
    if ref == "cloud":
        provider = getattr(connections.active_cloud_config(), "provider", None)
    else:
        provider = getattr(connections.get(ref.removeprefix("connection:").partition("/")[0]), "provider", None)
    params = variant_params(provider, endpoint.model, variant)
    if not params:
        return endpoint
    return dataclasses.replace(endpoint, extra_body={**(endpoint.extra_body or {}), **params})


def _one_turn_prompt(context: dict[str, Any]) -> str:
    """Lo que recibe un agente de un solo turno: el contrato de la tarea, salvo quien contesta un saludo.

    A ése le llega sólo lo que la persona escribió: con el contrato (objetivo, instrucciones, lo
    hecho antes en la sesión) el modelo chico le contestaba al contrato. A un «hola» en una sesión
    con un informe previo respondió «te entiendo que solo quería un saludo» (22/11).
    """
    if context["task"]["agent_id"] == "talk":
        return str(context["run"].get("objective") or "").strip()
    return _execution_prompt(context)


def _talk_messages(context: dict[str, Any], system: str) -> list[ChatMessage]:
    """Lo que recibe quien contesta charla: lo conversado en la sesión, como turnos, y el mensaje.

    Una pregunta corta que sigue el hilo («¿por?», «¿y eso?») sale como charla (`runModeFor` en el
    panel), y sin lo anterior no hay con qué contestarla. Va como conversación de verdad —lo que
    pidió la persona, lo que contestó Daimon— y no pegado al mensaje: con el contrato en el texto
    el modelo chico le contestaba al contrato (22/11, ver `_one_turn_prompt`).
    """
    messages = [ChatMessage(role="system", content=system)]
    turns = (context["run"].get("policy") or {}).get("previous_turns")
    for turn in turns if isinstance(turns, list) else []:
        if not isinstance(turn, dict):
            continue
        asked, answered = str(turn.get("objective") or "").strip(), str(turn.get("answer") or "").strip()
        if asked and answered:
            messages += [ChatMessage(role="user", content=asked), ChatMessage(role="assistant", content=answered)]
    messages.append(ChatMessage(role="user", content=_one_turn_prompt(context)))
    return messages


def _run_model_backend(endpoint: AgentEndpoint, *, timeout: float, max_tokens: int) -> OpenAICompatBackend:
    """El backend sin tools que atiende a un agente de modelo con el modelo de la corrida.

    Coordinador, investigador y constructor no usan tools: un turno de
    `/chat/completions` alcanza, y `OpenAICompatBackend` ya habla ese wire con
    los mismos datos del `AgentEndpoint` (key, `max_tokens_param`,
    `extra_body`). El `provider_id` queda en None a propósito: no es la nube
    del chat, es el modelo que eligió la corrida.

    Args:
        endpoint: El endpoint resuelto de `policy["model_ref"]`.
        timeout: Techo por pedido; el presupuesto de la corrida.
        max_tokens: Techo de tokens por turno.

    Returns:
        Un backend apuntado sólo a ese endpoint.
    """
    return OpenAICompatBackend(
        endpoint.base_url,
        endpoint.model,
        api_key=endpoint.api_key,
        timeout=timeout,
        max_tokens=max_tokens,
        max_tokens_param=endpoint.max_tokens_param,
        extra_body=endpoint.extra_body,
    )


def _command_allowlist(policy: dict[str, Any]) -> tuple[str, ...]:
    """La allowlist de comandos de la política, validada.

    `tuple(policy.get("command_allowlist"))` sobre un string lo explota en
    caracteres: la allowlist pasaba a ser `("g", "i", "t", ...)` y TODO comando
    quedaba bloqueado con un mensaje incomprensible. Una política mal formada
    falla la corrida en vez de producir un agente mudo.

    Args:
        policy: La política de la ejecución.

    Returns:
        Los prefijos permitidos, o `DEFAULT_COMMAND_ALLOWLIST` si la política
        no pide nada.

    Raises:
        RuntimeError: `command_allowlist` no es una lista de strings.
    """
    raw = policy.get("command_allowlist")
    if not raw:
        return DEFAULT_COMMAND_ALLOWLIST
    if isinstance(raw, str) or not isinstance(raw, Sequence):
        raise RuntimeError(f"command_allowlist debe ser una lista de comandos, no {type(raw).__name__}")
    if not all(isinstance(entry, str) for entry in raw):
        raise RuntimeError("command_allowlist tiene entradas que no son texto")
    return tuple(raw)


#: Lo que entra del diff en el pedido del revisor: un cambio chico entero, uno grande cortado.
_REVIEW_DIFF_BYTES = 16_000
#: Un pedido de agregar, y no de cambiar: ahí borrar una línea que no vuelve es perder algo.
_ADD_REQUEST = re.compile(r"\b(agreg|añad|sumal|incorpor|add)\w*", re.IGNORECASE)
_CHANGE_REQUEST = re.compile(
    r"\b(reemplaz|cambi|sac|borr|quit|elimin|reescrib|renombr|mov|arregl|correg|refactor|replace|remove|fix)\w*",
    re.IGNORECASE,
)
#: Una línea agregada al menos así de larga y así de parecida es la misma, ampliada o retocada.
_SAME_LINE_RATIO = 0.6


def _review_evidence(context: dict[str, Any], workspace: Path) -> tuple[str, list[str]]:
    """El diff que dejó quien programó, para el revisor, y lo que se perdió si el pedido era agregar.

    Sin el diff el revisor tenía que ir a buscarlo, y un modelo chico no lo busca. Con el diff
    tampoco alcanzó: en la corrida run_ca49433b (16/11) Mellum *reemplazó* el docstring que había
    que ampliar, y repetida con el diff y las líneas borradas delante, el revisor (Mellum) dijo
    «se integra» 4 de 4 veces. Por eso lo perdido se calcula acá y se avisa aparte del modelo.
    """
    metadata = (context.get("session") or {}).get("metadata") or {}
    git_meta = metadata.get("git") if isinstance(metadata, dict) else None
    base = str(git_meta.get("base_commit") or "") if isinstance(git_meta, dict) else ""
    if not base:
        return "", []
    try:
        patch = worktree_diff(workspace, base, max_bytes=_REVIEW_DIFF_BYTES)
    except (GitWorkflowError, OSError):
        logger.warning("no se pudo armar el diff para el revisor", exc_info=True)
        return "", []
    if patch == "Sin cambios.":
        return "# Lo que cambió\nQuien programó no dejó ningún cambio en la carpeta: no hay nada que integrar.", []
    block = f"# Lo que cambió (diff desde el punto de partida)\n```diff\n{patch}\n```"
    lost = _lost_lines(str(context["run"].get("objective") or ""), patch)
    if lost:
        listed = "\n".join(f"- `{line}`" for line in lost)
        block += f"\n\nEl pedido era agregar, y estas líneas se borraron y no vuelven:\n{listed}"
    return block, lost


def _lost_lines(objective: str, patch: str) -> list[str]:
    """Las líneas que un pedido de *agregar* borró y no volvió a poner, ni ampliadas ni retocadas."""
    if not _ADD_REQUEST.search(objective) or _CHANGE_REQUEST.search(objective):
        return []
    lines = patch.splitlines()
    removed = [line[1:].strip() for line in lines if line.startswith("-") and not line.startswith("---")]
    added = [line[1:].strip() for line in lines if line.startswith("+") and not line.startswith("+++")]

    def kept(line: str) -> bool:
        return any(
            len(new) >= len(line) and difflib.SequenceMatcher(None, line, new).ratio() >= _SAME_LINE_RATIO
            for new in added
        )

    return [line for line in removed if line and not kept(line)][:20]


def _lost_lines_warning(lost: list[str]) -> str:
    listed = ", ".join(f"`{line}`" for line in lost[:3]) + (" …" if len(lost) > 3 else "")
    return (
        f"⚠ Aviso de Daimon (no del revisor): el pedido era agregar y se borró lo que había: {listed}. "
        "Mirá los cambios antes de integrar."
    )


class _RunBudget:
    """El presupuesto de tiempo de la corrida, que no corre mientras espera a la persona.

    En modo Manual el agente se detiene en cada paso hasta que alguien lo
    aprueba: si ese rato contara, una persona que tarda diez minutos en leer un
    diff le haría fallar la corrida por tiempo sin que el agente trabajara.
    """

    def __init__(self, seconds: float) -> None:
        self.seconds = seconds
        self._started = time.monotonic()
        self._paused_total = 0.0
        self._paused_since: float | None = None

    def pause(self) -> None:
        self._paused_since = time.monotonic()

    def resume(self) -> None:
        if self._paused_since is not None:
            self._paused_total += time.monotonic() - self._paused_since
            self._paused_since = None

    def remaining(self) -> float | None:
        """Segundos que quedan; None mientras está en pausa."""
        if self._paused_since is not None:
            return None
        return self.seconds - (time.monotonic() - self._started - self._paused_total)

    def gated(self, gate: StepGate) -> StepGate:
        async def wait_for_person(tool: str, args: dict[str, Any]) -> str | None:
            self.pause()
            try:
                return await gate(tool, args)
            finally:
                self.resume()

        return wait_for_person


# Cada cuánto se revisa el presupuesto mientras el agente trabaja o espera.
_BUDGET_TICK_S = 1.0


# Cómo escriben una llamada a herramienta los modelos cuando nadie se la va a ejecutar: el
# marcado propio del proveedor, como texto. Un agente de sólo modelo (investigador, diseñador,
# coordinador) que devuelve esto no investigó nada, y darlo por bueno era una señal falsa.
#: El relevo necesita al menos esto aunque el modelo local haya gastado casi todo el tiempo.
_RELEVO_MIN_S = 120.0
#: Cuánto de la salida de las pruebas viaja al relevo.
_RELEVO_EVIDENCE_CHARS = 2500


async def _relevo_reason(failure: str, verify_env: VerifyEnvironment | None, workspace: Path) -> tuple[str, str]:
    """Por qué hace falta el relevo ("" si no hace falta) y la evidencia: la salida de las pruebas.

    La señal es objetiva: la corrida local falló, o las pruebas del proyecto
    siguen fallando cuando terminó. Sin comandos de verificación, sólo cuenta el fallo.
    """
    if failure:
        return f"falló: {failure[:300]}", ""
    runs = verify_env.verify_runs() if verify_env is not None and verify_env.ready else ()
    if not runs:
        return "", ""
    tools = WorkspaceTools(
        root=workspace,
        allow_writes=False,
        command_allowlist=tuple({command for _, command in runs}),
        extra_env=dict(verify_env.env),
        env_by_dir=dict(verify_env.by_dir),
    )
    for cwd, command in runs:
        result = await tools.call("run_command", {"command": command, "cwd": cwd})
        if not result.startswith("exit=0"):
            where = f"   (en {cwd})" if cwd else ""
            return "las pruebas fallan", f"$ {command}{where}\n{result[-_RELEVO_EVIDENCE_CHARS:]}"
    return "", ""


def _relevo_prompt(task_prompt: str, previous: str, evidence: str) -> str:
    """La tarea original más lo que dejó el modelo anterior: su cierre (o su error) y las pruebas."""
    parts = [
        task_prompt,
        "\n\n## Relevo\nOtro programador (un modelo local más chico) ya trabajó en esta tarea en este "
        "mismo directorio y no la terminó. Revisá lo que hay, corregí lo que haga falta y terminala; "
        "no empieces de cero si lo que está sirve.",
        f"\nSu cierre (o su error):\n{previous[:1500]}",
    ]
    if evidence:
        parts.append(f"\nLas pruebas al terminar:\n{evidence}")
    return "\n".join(parts)


#: El system del Equipo: el mismo para el Arquitecto, el Peón y la revisión, y corto. Lo de cada rol va
#: en el pedido, después de lo común (`_shared_prefix_prompt`).
_EQUIPO_SYSTEM = (
    "Sos parte del Equipo de Daimon y trabajás sobre un repositorio con las tools que tenés publicadas. "
    "Tu papel y tu tarea están en el pedido: seguilos al pie de la letra."
)


def _shared_prefix_prompt(rules: str, map_block: str, role: str, note: str, task: str) -> str:
    """El pedido del Equipo con lo común adelante: las reglas del repo y el mapa, después el rol y la tarea.

    El modelo local reusa lo que ya tiene leído mientras el comienzo sea idéntico token a token
    (medido el 12/11 con Mellum sobre este repo, con los pedidos que arma el host: el Peón y la revisión
    pasaron de releer unos 3100 tokens, 23 s, a leer 228–304, 2–3 s). Antes cada rol empezaba con su propio system, y el mapa se armaba con
    el texto de cada tarea: no coincidía nada. Las reglas quedan en el pedido y no en el system:
    con Gemma se cumplieron 0 de 3 veces en el system y 2 de 3 en el pedido (21/10).
    """
    parts = [rules, map_block, f"# Tu papel\n{role}", note, f"# La tarea\n{task}"]
    return "\n\n".join(part for part in parts if part)


_REPO_MAP_HEADER = (
    "# Mapa del repositorio\n"
    "Un índice para ir directo: archivos y definiciones que más pesan (número de línea│primera línea). "
    "No es el código: leé con file_read los archivos antes de afirmar qué hacen o dónde está algo."
)


def _repo_map_tokens() -> int:
    """El tope del mapa, en tokens (unos mil de una ventana local de 16384); 0 lo apaga.

    Prendido desde el 24/10: medido con Gemma 4 sobre WCP (3 preguntas × 6, con y sin mapa),
    acertó 16/18 contra 9/18 con 2,6 llamadas contra 6,1. Tarda más en la pregunta difícil
    (200 s contra 40, pero ahí sin mapa acertó 0/6). `DAIMON_REPO_MAP_TOKENS=0` lo apaga.
    """
    try:
        return max(0, int(os.environ.get("DAIMON_REPO_MAP_TOKENS", "1000")))
    except ValueError:
        return 1000


def _close_tests_on(policy: dict[str, Any] | None = None) -> bool:
    """`DAIMON_CLOSE_TESTS=1` (o el perfil del modelo de código): al cerrar se corren las pruebas de lo tocado."""
    if (policy or {}).get("close_tests") is True:
        return True
    return os.environ.get("DAIMON_CLOSE_TESTS", "").strip().lower() in {"1", "true", "on", "si", "sí"}


def _related_runner(tools: WorkspaceTools):
    """Corre un `RelatedRun` con las mismas reglas que el agente: encerrado, con el entorno de su carpeta."""

    async def run(related: RelatedRun) -> str:
        # Sólo ese comando, sin el permiso por paso (lo pide Daimon, no el modelo).
        only = dataclasses.replace(tools, command_allowlist=(related.command,), step_gate=None)
        return await only.call("run_command", {"command": related.command, "cwd": related.cwd})

    return run


#: Techo de pasos del agente nativo en el uso diario: un modelo local trabado no gasta la tarde.
DEFAULT_MAX_STEPS_CAP = 60


def _provider_connector(store: Any) -> Callable[[dict[str, Any]], str] | None:
    """La herramienta `conectar_proveedor` del agente, atada al almacén de conexiones del host."""
    if store is None:
        return None
    from ..provider_connect_tool import ProviderConnector, connector_call

    return connector_call(ProviderConnector(store), Path)


def _choose_models_tool(store: Any) -> Callable[[dict[str, Any]], str] | None:
    """La herramienta `elegir_modelos` del agente, atada al almacén de conexiones del host (16/12)."""
    if store is None:
        return None
    from ..model_choice import choose_models

    def words(value: Any) -> list[str]:
        items = value if isinstance(value, list) else [value] if value else []
        return [str(item).strip() for item in items if str(item).strip()]

    def call(args: dict[str, Any]) -> str:
        return choose_models(
            store,
            conexion=str(args.get("conexion") or ""),
            agregar=words(args.get("agregar")),
            quitar=words(args.get("quitar")),
            dejar_solo=words(args.get("dejar_solo")),
        )

    return call


def _traje_tool() -> Callable[[dict[str, Any]], str]:
    """La herramienta `traje` del agente, atada al mismo traje que usa `GET /v1/traje`."""
    from ..routes.traje_routes import Traje
    from ..traje_tool import traje_call

    return traje_call(Traje())


def _max_steps(policy: dict[str, Any]) -> int:
    """Los pasos de la corrida: lo que pide la política, entre 4 y el techo.

    El techo es `DEFAULT_MAX_STEPS_CAP` salvo que `DAIMON_AGENT_MAX_STEPS_CAP` diga otro número
    positivo: los arreglos reales del banco de la historia (10/11) le piden más de 60 a cualquier
    modelo, también a la nube.
    """
    raw = os.environ.get("DAIMON_AGENT_MAX_STEPS_CAP", "").strip()
    try:
        cap = int(raw) if raw else DEFAULT_MAX_STEPS_CAP
    except ValueError:
        cap = 0
    if cap <= 0:
        logger.warning(
            "DAIMON_AGENT_MAX_STEPS_CAP=%r no es un número positivo: el techo queda en %d", raw, DEFAULT_MAX_STEPS_CAP
        )
        cap = DEFAULT_MAX_STEPS_CAP
    return max(4, min(int(policy.get("max_steps", 24)), cap))


#: Tokens por turno con la nube. DeepSeek piensa antes de llamar una herramienta y con 4096 se
#: quedaba sin turno a mitad del pensamiento (tres cortes seguidos matan el intento). A/B del 11/12
#: en historia60 con 120 pasos: 4096 → 35/60 resueltas, 8192 → 41/60 (IC95 [+0,033, +0,183]).
CLOUD_TURN_TOKENS = 8192
#: Con el modelo local: en llama.cpp el tope también reserva ventana (`openai_agent._Window`).
LOCAL_TURN_TOKENS = 4096


def _max_tokens(policy: dict[str, Any]) -> int:
    """El tope de tokens por turno: el que pida la política o el del tipo de modelo, entre 256 y 16384."""
    default = LOCAL_TURN_TOKENS if is_local_ref(str(policy.get("model_ref") or "")) else CLOUD_TURN_TOKENS
    return max(256, min(int(policy.get("max_tokens", default)), 16_384))


async def _run_native_tool_loop(
    *,
    endpoint: AgentEndpoint,
    workspace: Path,
    policy: dict[str, Any],
    allow_writes: bool,
    system: str,
    prompt: str,
    run_budget: float,
    step_gate: StepGate | None = None,
    wrap_up: bool = False,
    verify_env: VerifyEnvironment | None = None,
    on_step: StepSink | None = None,
    on_trace: TraceSink | None = None,
    on_thought: StepSink | None = None,
    on_thought_delta: StepSink | None = None,
    on_usage: Callable[[int, int | None], None] | None = None,
    connect_provider: Callable[[dict[str, Any]], str] | None = None,
    traje: Callable[[dict[str, Any]], str] | None = None,
    choose_models: Callable[[dict[str, Any]], str] | None = None,
) -> AgentOutcome:
    """Run the tool-calling loop bounded by the run's own time budget.

    The per-command ceiling (`WorkspaceTools.timeout_s`) is separate from and
    smaller than `run_budget`: without that split, a single `run_command`
    could consume the whole run budget by itself. The budget check around the
    loop is what turns `run_budget` into a real bound — without it the loop
    was only bounded by `max_steps`, which could run far past a low
    `timeout_seconds`. A timeout is a failure, never a silent partial success.
    Time spent waiting for a person (`step_gate`, Manual mode) does not count.
    """
    from ..agents.openai_agent import run_tool_agent

    budget = _RunBudget(run_budget)
    tools = WorkspaceTools(
        root=workspace,
        allow_writes=allow_writes,
        command_allowlist=_command_allowlist(policy),
        timeout_s=min(run_budget, 180.0),
        step_gate=budget.gated(step_gate) if step_gate is not None else None,
        extra_env=dict(verify_env.env) if verify_env is not None else {},
        # Monorepo: el entorno de cada subproyecto, para los comandos que corren en su carpeta.
        env_by_dir=dict(verify_env.by_dir) if verify_env is not None else {},
        # Conectar una API de modelos desde la charla (`provider_connect_tool`), con la clave en un archivo.
        connect_provider=connect_provider,
        # Mirar y arreglar los motores de Daimon (`traje_tool`).
        traje=traje,
        # Elegir los modelos del selector (`model_choice`, 16/12).
        choose_models=choose_models,
    )
    before_close: CloseCheck | None = None
    if allow_writes and verify_env is not None and verify_env.ready and _close_tests_on(policy):
        before_close = close_tests_check(workspace, lambda: list(tools.touched), _related_runner(tools))
    loop = asyncio.ensure_future(
        run_tool_agent(
            endpoint=endpoint,
            tools=tools,
            system=system,
            # Lo que puede hacer, al final del pedido y no en el system: el prefijo común del Equipo
            # sigue idéntico entre roles (ver `_shared_prefix_prompt`).
            prompt=f"{prompt}\n\n{tools.line()}",
            max_steps=_max_steps(policy),
            max_tokens=_max_tokens(policy),
            wrap_up=wrap_up,
            # Quien escribe no cierra sin haber verificado (o dicho que no pudo).
            check_before_closing=tools.allow_writes,
            before_close=before_close,
            on_step=on_step,
            on_trace=on_trace,
            on_thought=on_thought,
            on_thought_delta=on_thought_delta,
            on_usage=on_usage,
        )
    )
    try:
        while True:
            remaining = budget.remaining()
            if remaining is not None and remaining <= 0:
                raise RuntimeError(f"la ejecución superó el presupuesto de tiempo de la corrida ({run_budget:.0f}s)")
            tick = _BUDGET_TICK_S if remaining is None else min(remaining, _BUDGET_TICK_S)
            done, _ = await asyncio.wait({loop}, timeout=tick)
            if done:
                return loop.result()
    finally:
        if not loop.done():
            loop.cancel()
            await asyncio.gather(loop, return_exceptions=True)


class _ModelAgentsMixin(_AntigravityMixin):
    """Turnos de modelo y capacidades locales; hereda los adaptadores de CLI."""

    # 8/12: Mellum leía de a un archivo por turno (69 % de los turnos del banco) y se comía los pasos.
    _READ_TOGETHER = (
        "\nCuando necesites varios archivos o búsquedas que no dependen entre sí, pedilos todos en la misma "
        "respuesta, con una llamada por cada uno, y no de a uno por turno: cada turno te cuesta un paso."
    )
    _NATIVE_CODER_SYSTEM = (
        "Sos el programador de Daimon. Trabajás dentro de un worktree aislado con las tools "
        "que tenés publicadas y nada más: no hay red ni acceso fuera del workspace.\n"
        "Método: leé antes de editar; usá file_edit con contexto único en vez de reescribir "
        "archivos enteros; ejecutá las pruebas proporcionales con run_command; y cerrá en castellano, "
        "en pocas líneas, diciendo qué archivos tocaste y qué verificaste.\n"
        "Si algo no lo pudiste verificar, decilo. Un cierre que dice 'anda' sin evidencia es peor "
        "que uno que reconoce el límite." + _READ_TOGETHER
    )
    _NATIVE_REVIEWER_SYSTEM = (
        "Sos el revisor de Daimon. "
        "Leé el diff y el código, corré las pruebas si hace falta, y devolvé un "
        "veredicto con defectos concretos (archivo y línea) o la confirmación de los criterios.\n"
        "Terminá en castellano y en pocas líneas, diciendo si conviene integrar o qué falta arreglar." + _READ_TOGETHER
    )

    _NATIVE_PLANNER_SYSTEM = (
        "Sos el planificador de Daimon. "
        "Leé el código que hace falta y devolvé un plan que la persona va a "
        "aprobar antes de que se toque nada: qué archivos cambian y por qué, en qué orden, "
        "cómo se verifica y qué riesgos hay. Concreto y corto; sin código completo." + _READ_TOGETHER
    )

    _NATIVE_RESEARCHER_SYSTEM = (
        "Sos el investigador de Daimon. "
        "Leé lo que haga falta —empezá por la raíz, el README y lo que nombre el pedido— y respondé "
        "con hechos que viste: el archivo cuando afirmes algo del código, y el comando cuando afirmes "
        "que algo pasa o falla.\n"
        "Tenés pasos contados: no recorras todo. Cuando tengas lo necesario, escribí la respuesta. "
        "Lo que no llegaste a mirar, decilo: un hueco declarado sirve, uno disimulado no." + _READ_TOGETHER
    )

    async def _run_native_researcher(self, context: dict[str, Any]) -> AgentExecutionResult:
        """Investiga o contesta una consulta leyendo el repo, sin poder escribir."""
        return await self._run_native_agent(context, system=self._NATIVE_RESEARCHER_SYSTEM, allow_writes=False)

    async def _run_native_planner(self, context: dict[str, Any]) -> AgentExecutionResult:
        """Modo Plan: lee el repo y arma el plan que después se aprueba."""
        return await self._run_native_agent(context, system=self._NATIVE_PLANNER_SYSTEM, allow_writes=False)

    async def _run_native_coder(self, context: dict[str, Any]) -> AgentExecutionResult:
        """Escribe en el worktree de la ejecución con el modelo que se le pidió."""
        return await self._run_native_agent(context, system=self._NATIVE_CODER_SYSTEM, allow_writes=True)

    async def _run_native_reviewer(self, context: dict[str, Any]) -> AgentExecutionResult:
        """Revisa con las mismas tools, sin poder escribir, y con el diff ya delante."""
        workspace = cli_agents._workspace_for_context(context)
        evidence, lost = await asyncio.to_thread(_review_evidence, context, workspace)
        result = await self._run_native_agent(
            context, system=self._NATIVE_REVIEWER_SYSTEM, allow_writes=False, prepare_tests=True, evidence=evidence
        )
        if not lost:
            return result
        return dataclasses.replace(
            result,
            output=f"{_lost_lines_warning(lost)}\n\n{result.output}",
            metadata={**result.metadata, "lost_lines": lost},
        )

    async def _run_native_agent(
        self,
        context: dict[str, Any],
        *,
        system: str,
        allow_writes: bool,
        model_ref: str | None = None,
        reasoning_variant: str | None = None,
        prepare_tests: bool | None = None,
        shared_prefix: bool = False,
        evidence: str = "",
    ) -> AgentExecutionResult:
        """Corre un agente nativo; quien escribe o revisa (`prepare_tests`) arranca con el entorno de pruebas listo.

        `shared_prefix` (el Equipo): todos los roles arrancan con el mismo comienzo, para que el modelo
        local reuse lo que ya leyó el anterior (ver `_shared_prefix_prompt`).
        """
        policy = context["run"].get("policy") or {}
        # El Peón del Equipo corre con su propio modelo (`policy["peon_ref"]`),
        # no con el de la corrida, que es el del Arquitecto.
        if model_ref is not None:
            # Con otro modelo va el esfuerzo de ESE modelo; sin uno propio, Default: el de la
            # corrida es el del Arquitecto y no se hereda.
            policy = {**policy, "model_ref": model_ref, "reasoning_variant": reasoning_variant}
        options = {
            "system": system,
            "allow_writes": allow_writes,
            "prepare_tests": prepare_tests,
            "shared_prefix": shared_prefix,
            "evidence": evidence,
        }
        engine = code_engine.current()
        if engine is None or not is_local_ref(str(policy.get("model_ref") or "")):
            return await self._run_native_agent_on(context, policy, None, **options)
        # Con el modelo local se programa con el de código (Mellum), si hay perfil: se carga
        # para la corrida y Gemma vuelve sola cuando nadie programa (backends/code_engine.py).
        async with engine.lease() as profile:
            if profile is not None:
                policy = profile.policy(policy)
                context = {**context, "run": {**context["run"], "policy": policy}}
            return await self._run_native_agent_on(context, policy, profile, **options)

    async def _run_native_agent_on(
        self,
        context: dict[str, Any],
        policy: dict[str, Any],
        profile: CodeProfile | None,
        *,
        system: str,
        allow_writes: bool,
        prepare_tests: bool | None,
        shared_prefix: bool = False,
        evidence: str = "",
    ) -> AgentExecutionResult:
        endpoint = _resolve_native_endpoint(policy, getattr(self.state, "provider_connections", None), think=True)
        if profile is not None:
            endpoint = profile.endpoint(endpoint)
        # Referencia calificada por el módulo, no el nombre importado: los tests
        # parchean `cli_agents._workspace_for_context` (como con los CLIs), y
        # una ligadura tomada al importar este archivo no vería ese parche.
        # Una carpeta personal la lee en el lugar quien no escribe (`cli_agents._read_in_place`).
        in_place = None if allow_writes else cli_agents._read_in_place(context)
        workspace = in_place or cli_agents._workspace_for_context(context)
        # Presupuesto de la corrida (`CodingRunCreate.timeout_seconds`), una
        # sola definición compartida con los CLIs de suscripción — nunca una
        # segunda copia de la misma cuenta.
        run_budget = self._cli_timeout(context)
        # AGENTS.md, CLAUDE.md, .clinerules...: lo que el repo le pide a quien trabaja en él.
        task_text = _execution_prompt(context)
        # Lo que se ve en las fotos adjuntas: sin esto, el nativo sólo sabía que había una imagen.
        seen = await describe_images(getattr(self.state, "vision_captioner", None), context.get("attachments"))
        if seen:
            task_text = f"{task_text}\n\n{seen}"
        if evidence:
            task_text = f"{task_text}\n\n{evidence}"
        rules_block = load_project_rules(workspace)
        rule_files = rules_block.files
        # El mapa del repo (idea de Aider, sin sus dependencias): para ir directo en vez de
        # gastar pasos con list_dir y grep. Va antes de la tarea, como las reglas. Con el comienzo
        # común se arma con el objetivo de la corrida, igual para todos los roles del Equipo.
        map_task = str(context["run"].get("objective") or task_text) if shared_prefix else task_text
        repo_map = await asyncio.to_thread(build_repo_map, workspace, task=map_task, budget_tokens=_repo_map_tokens())
        map_block = f"{_REPO_MAP_HEADER}\n{repo_map}" if repo_map else ""
        # Las dependencias del repo, instaladas encerradas y con red, antes de quien verifica
        #: sin esto el agente no podía correr ni un test en un worktree.
        verify_env = None
        if allow_writes if prepare_tests is None else prepare_tests:
            verify_env = await prepare_test_environment(workspace, timeout_s=min(run_budget, PREPARE_TIMEOUT_S))
        note = verify_env.note if verify_env is not None else ""
        if shared_prefix:
            system, prompt = _EQUIPO_SYSTEM, _shared_prefix_prompt(rules_block.text, map_block, system, note, task_text)
        else:
            # Las reglas junto a la tarea y el aviso del entorno arriba, donde un modelo chico los lee.
            prompt = f"{rules_block.text}\n\n# La tarea\n{task_text}" if rules_block.text else task_text
            prompt = "\n\n".join(part for part in (note, map_block, prompt) if part)
        task_id = str(context["task"].get("id") or "")
        voice = ThoughtVoice(partial(progress.think, task_id), local_say()) if task_id else None
        loop_args = {
            "workspace": workspace,
            "policy": policy,
            "allow_writes": allow_writes,
            "system": system,
            # Modo Manual: el worker deja acá quién aprueba cada paso.
            "step_gate": context.get("step_gate") if allow_writes else None,
            # Quien sólo lee puede entregar un informe incompleto; quien escribe, no.
            "wrap_up": not allow_writes,
            "verify_env": verify_env,
            # Lo que está haciendo, para la pantalla mientras corre (`progress`).
            "on_step": partial(progress.report, task_id) if task_id else None,
            # Y lo que ya hizo, paso por paso: el hilo del Editor lo muestra (`progress.record`).
            "on_trace": partial(progress.record, task_id) if task_id else None,
            # Y lo que va pensando, en castellano y mientras lo piensa (`thought_voice`).
            "on_thought": voice.turn if voice else None,
            "on_thought_delta": voice.feed if voice else None,
            # Y cuánto de la ventana lleva ocupado: el Resumen lo muestra mientras trabaja.
            "on_usage": partial(progress.usage, task_id) if task_id else None,
            # Y cómo conectar una API de modelos: «conectate a X» desde el modo Work (sólo agentes que escriben; 14/12).
            "connect_provider": _provider_connector(getattr(self.state, "provider_connections", None)),
            # Y cómo mirar y arreglar los motores de Daimon (`traje_tool`, 15/12). El Equipo no: sus
            # roles trabajan en el repo de la tarea, y un Peón local podría reiniciar su propio motor.
            "traje": None if shared_prefix else _traje_tool(),
            # Y cómo elegir los modelos del selector, pidiéndoselo (16/12). El Equipo tampoco.
            "choose_models": None
            if shared_prefix
            else _choose_models_tool(getattr(self.state, "provider_connections", None)),
        }
        relevo_ref = str(policy.get("relevo_ref") or "") if allow_writes else ""
        started = time.monotonic()
        failure = ""
        try:
            outcome = await _run_native_tool_loop(endpoint=endpoint, prompt=prompt, run_budget=run_budget, **loop_args)
        except Exception as exc:
            # Sin relevo, un fallo es un fallo. Con relevo, es el motivo para pasarle la tarea.
            if not relevo_ref:
                raise
            outcome, failure = None, f"{type(exc).__name__}: {exc}"
        relevo: dict[str, Any] = {}
        if relevo_ref:
            reason, evidence = await _relevo_reason(failure, verify_env, workspace)
            relevo = {"hizo_falta": bool(reason)}
            if reason:
                before = outcome
                relevo_endpoint = _resolve_native_endpoint(
                    {**policy, "model_ref": relevo_ref},
                    getattr(self.state, "provider_connections", None),
                    think=True,
                )
                # El relevo local es el mismo modelo de código con la conversación limpia: sin el
                # perfil salía con el endpoint de la charla (con el núcleo, Gemma E2B).
                if profile is not None and is_local_ref(relevo_ref):
                    relevo_endpoint = profile.endpoint(relevo_endpoint)
                outcome = await _run_native_tool_loop(
                    endpoint=relevo_endpoint,
                    prompt=_relevo_prompt(prompt, before.output if before else failure, evidence),
                    run_budget=max(_RELEVO_MIN_S, run_budget - (time.monotonic() - started)),
                    **loop_args,
                )
                relevo.update(
                    motivo=reason,
                    model_ref=relevo_ref,
                    local_model_id=before.model_id if before else str(endpoint.model),
                    local_prompt_tokens=before.prompt_tokens if before else 0,
                    local_completion_tokens=before.completion_tokens if before else 0,
                )
                if before is not None:
                    outcome = dataclasses.replace(
                        outcome,
                        prompt_tokens=outcome.prompt_tokens + before.prompt_tokens,
                        completion_tokens=outcome.completion_tokens + before.completion_tokens,
                    )
        return AgentExecutionResult(
            output=outcome.output,
            model_id=outcome.model_id,
            prompt_tokens=outcome.prompt_tokens,
            completion_tokens=outcome.completion_tokens,
            metadata={
                **({"relevo": relevo} if relevo else {}),
                "provider": "native",
                "model_ref": str(policy.get("model_ref") or "local"),
                "endpoint": endpoint.base_url,
                "tool_calls": outcome.tool_calls,
                "ran_out_of_steps": outcome.ran_out_of_steps,
                "output_truncated": outcome.output_truncated,
                # Para el Resumen del editor: cuánto de la ventana ocupó el último paso.
                "context_used": outcome.last_prompt_tokens,
                "context_window": outcome.context_window,
                "writes_allowed": allow_writes,
                "workspace": _relative_workspace(workspace),
                "project_rules": rule_files,
                "repo_map_files": sum(1 for line in repo_map.splitlines() if line and not line.startswith(" ")),
            },
        )

    async def _run_local_helper(self, context: dict[str, Any]) -> AgentExecutionResult:
        from ..local_evidence import extract_evidence

        helper = getattr(self.state.local, "helper", None)
        if helper is None:
            raise RuntimeError("The local Qwen team is not configured")
        sources = {"task": context["task"].get("instructions") or context["task"]["title"]}
        for index, dependency in enumerate(context.get("dependencies") or []):
            sources[f"dependency:{dependency.get('id', index)}"] = json.dumps(
                dependency.get("result") or {}, ensure_ascii=False
            )
        for index, attachment in enumerate(context.get("attachments") or []):
            if attachment.get("kind") != "text":
                raise ValueError("Local evidence helper accepts text attachments only")
            sources[f"attachment:{attachment.get('id', index)}"] = attachment["data"].decode("utf-8")
        model_id = helper.model_id
        try:
            data, usage = await asyncio.to_thread(extract_evidence, helper, context["task"]["title"], sources)
            data = {"status": "validated", **data}
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
            # Keep all original evidence for the coordinator, without a second
            # model call or accepting the helper's unverified paraphrase.
            logger.warning("local evidence helper rejected (%s); passing original sources", type(exc).__name__)
            data, usage = {"status": "fallback", "sources": sources}, {}
            model_id = "deterministic-evidence-fallback"
        return AgentExecutionResult(
            output=json.dumps(data, ensure_ascii=False),
            model_id=model_id,
            prompt_tokens=int(usage.get("prompt_tokens") or 0),
            completion_tokens=int(usage.get("completion_tokens") or 0),
            metadata={"contract": "local-evidence.v1", "intermediate": True, "source_ids": list(sources)},
        )

    async def _run_model_agent(self, context: dict[str, Any]) -> AgentExecutionResult:
        task, run = context["task"], context["run"]
        query = f"{run['objective']}\n{task['instructions']}"
        # El cierre integra lo que hizo la corrida: la memoria personal no le suma y es por donde se
        # colaban cosas ajenas (16/11: un bot de Lucas en el cierre de un arreglo de código).
        recalled: list[str] = []
        # Tampoco a quien contesta un saludo: no hay nada que buscar para un «hola».
        if task["agent_id"] not in ("coordinator", "talk"):
            try:
                recalled = await asyncio.to_thread(self.recall, query)
            except Exception:
                logger.debug("agent memory recall failed", exc_info=True)

        memory_block = "\n".join(f"- {item}" for item in recalled[:5])
        system = _PERSONAS.get(
            task["agent_id"],
            "Sos un agente especialista de Daimon. Respondé con precisión y trazabilidad.",
        )
        prompt = _one_turn_prompt(context)
        if memory_block:
            prompt += f"\n\nMemoria relevante del usuario/proyecto:\n{memory_block}"
        seen = await describe_images(getattr(self.state, "vision_captioner", None), context.get("attachments"))
        if seen:
            prompt += f"\n\n{seen}"

        policy = run.get("policy") or {}
        max_tokens = max(256, min(int(policy.get("max_tokens", 4096)), 16_384))
        max_attempts = max(1, min(int(policy.get("model_attempts", 2)), 3))
        model = policy.get("model")
        # Una corrida que nació con modelo (`model_ref`, resuelto de la etiqueta o
        # elegido en el editor) lo usa en TODOS sus agentes, no sólo en los
        # nativos: antes coordinador, investigador y constructor contestaban con
        # la nube o el local del chat aunque la corrida dijera otro modelo. Una
        # referencia inválida falla como en los nativos; nunca cae al local.
        endpoint: AgentEndpoint | None = None
        if policy.get("model_ref"):
            endpoint = _resolve_native_endpoint(policy, getattr(self.state, "provider_connections", None))
            backend = _run_model_backend(endpoint, timeout=self._cli_timeout(context), max_tokens=max_tokens)
            # El endpoint ya nombra su modelo; un `model` suelto no lo pisa.
            model = None
        else:
            prefer_local = policy.get("model_preference") == "local"
            backend = self.state.local if prefer_local else self.state.cloud_backend
            backend = backend or self.state.local
        # La ventana del modelo que contestó, si se sabe: la del endpoint de la
        # corrida, o la del modelo local del chat (`DAIMON_CTX`). En la nube del
        # chat no se sabe, y no se inventa.
        if endpoint is not None:
            context_window = endpoint.context_tokens
        elif backend is self.state.local:
            context_window = local_endpoint().context_tokens
        else:
            context_window = None
        if task["agent_id"] == "talk":
            messages = _talk_messages(context, system)
        else:
            messages = [
                ChatMessage(role="system", content=system),
                ChatMessage(role="user", content=prompt),
            ]

        def generate() -> BackendResult:
            generate_for_model = getattr(backend, "generate_for_model", None)
            fn = generate_for_model if model and callable(generate_for_model) else backend.generate
            positional = (messages, model) if fn is generate_for_model else (messages,)
            try:
                parameters = inspect.signature(fn).parameters.values()
                accepts_kwargs = any(parameter.kind is inspect.Parameter.VAR_KEYWORD for parameter in parameters)
                accepts_max_tokens = accepts_kwargs or any(parameter.name == "max_tokens" for parameter in parameters)
            except (TypeError, ValueError):
                accepts_max_tokens = False
            kwargs = {"max_tokens": max_tokens} if accepts_max_tokens else {}
            return fn(*positional, **kwargs)

        result: BackendResult | None = None
        attempts = 0
        while attempts < max_attempts:
            attempts += 1
            result = await asyncio.to_thread(generate)
            content = (result.content or "").strip()
            if content and not writes_tool_calls_as_text(content):
                break
            logger.warning(
                "agent model returned %s (attempt %s/%s)",
                "a tool request it cannot run" if content else "an empty response",
                attempts,
                max_attempts,
            )
        if result is None or not (result.content or "").strip():
            raise RuntimeError(f"agent model returned an empty response after {attempts} attempt(s)")
        if writes_tool_calls_as_text(result.content):
            raise RuntimeError(
                f"el agente '{task['agent_id']}' no tiene herramientas y el modelo respondió pidiéndolas "
                f"en {attempts} intento(s): no hizo el trabajo"
            )
        metadata: dict[str, Any] = {
            "memory_recalled": len(recalled),
            "provider": backend.name,
            "requested_model": result.requested_model_id,
            "generation_attempts": attempts,
            "max_tokens": max_tokens,
        }
        if result.prompt_tokens > 0:
            # Para el Resumen del editor: este agente suele ser el último de la
            # corrida ("Cerrar la ejecución"), y sin esto Contexto quedaba sin dato.
            metadata.update(context_used=result.prompt_tokens, context_window=context_window)
        if endpoint is not None:
            # Las mismas claves que un agente nativo: quién contestó de verdad
            # (`model_id` es lo que dijo el proveedor) y por qué endpoint.
            metadata.update(
                provider="native",
                model_ref=str(policy["model_ref"]),
                endpoint=endpoint.base_url,
            )
        return AgentExecutionResult(
            output=result.content,
            model_id=result.model_id,
            prompt_tokens=result.prompt_tokens,
            completion_tokens=result.completion_tokens,
            metadata=metadata,
        )

    async def _run_browser(self, context: dict[str, Any]) -> AgentExecutionResult:
        from ..browser_agent import run_browser_agent
        from ..browser_session import get_browser

        policy = context["run"].get("policy") or {}
        result = await run_browser_agent(
            get_browser(),
            context["task"]["instructions"] or context["task"]["title"],
            max_steps=min(int(policy.get("max_steps", 8)), 15),
            model=policy.get("model"),
        )
        return AgentExecutionResult(
            output=json.dumps(result, ensure_ascii=False),
            model_id=local_endpoint().model_id,
            metadata={"capability": "browser:control"},
        )

    async def _run_computer(self, context: dict[str, Any]) -> AgentExecutionResult:
        from ..computer_policy import level_from
        from ..hablationx.follow import run_unattended
        from ..hablationx.manager import shared_manager

        policy = context["run"].get("policy") or {}
        # Lo hace Hablationx (ve la pantalla por el portal y actúa con las manos reales), con el nivel
        # que eligió la persona (D3). Nadie mira la tarea: lo que pida permiso se contesta que no.
        result = await run_unattended(
            shared_manager(getattr(self.state, "provider_connections", None)),
            context["task"]["instructions"] or context["task"]["title"],
            level=level_from(policy.get("act_level")),
            max_turns=max(2, min(int(policy.get("max_steps", 8)), 15)),
        )
        if result["status"] != "done":
            # Cortada, vencida o con error: la tarea no se hizo y el Equipo tiene que verla fallada (17/12).
            raise RuntimeError(f"La computadora no terminó la tarea ({result['status']}): {result['answer']}")
        return AgentExecutionResult(
            output=json.dumps(result, ensure_ascii=False),
            model_id=local_endpoint().model_id,
            metadata={"capability": "computer:control"},
        )
