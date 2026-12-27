"""Ensamblado del ejecutor: `AgentTaskExecutor` es la clase pública del runtime.

La implementación está partida por eje en una cadena lineal
(`_base` -> `cli_agents` -> `model_agents` -> `equipo_agents`). Acá queda sólo lo que no pertenece
a ninguna capacidad concreta: resolver adjuntos, despachar por `agent_id` y
escribir la conclusión terminal en la memoria del usuario.
"""

from __future__ import annotations

import logging
from typing import Any

from ..agent_context import AgentContextError
from ..agent_kernel import progress
from ..agent_kernel.equipo import ARQUITECTO, PEON, REVIEW
from ..agent_kernel.presets import CLAUDE_ANSWER_AGENT, GEMINI_ANSWER_AGENT, SELECTOR_AGENT
from ._base import AgentExecutionResult
from .equipo_agents import _EquipoAgentsMixin

logger = logging.getLogger(__name__)


class AgentTaskExecutor(_EquipoAgentsMixin):
    """Resolve an agent id to a model turn or a gated local capability."""

    async def execute(self, context: dict[str, Any]) -> AgentExecutionResult:
        task_id = str((context.get("task") or {}).get("id") or "")
        try:
            result = await self._dispatch(context)
            # Los pasos que hizo quedan con el resultado: el hilo los muestra también después.
            done = progress.take(task_id) if task_id else []
            if done and "steps" not in result.metadata:
                result.metadata["steps"] = done
            return result
        except BaseException as exc:
            # Falló o la cortaron: lo que alcanzó a hacer viaja con el error (`worker._keep_steps`).
            if task_id:
                exc.daimon_steps = progress.take(task_id)  # type: ignore[attr-defined]
            raise
        finally:
            # El paso en vivo (`progress`) sólo vale mientras la tarea corre.
            if task_id:
                progress.clear(task_id)

    async def _dispatch(self, context: dict[str, Any]) -> AgentExecutionResult:
        metadata = (context.get("session") or {}).get("metadata") or {}
        session_ids = metadata.get("attachment_ids", []) if isinstance(metadata, dict) else []
        # Los de la sesión (su primer pedido) más los del pedido de esta corrida, sin repetir.
        policy = (context.get("run") or {}).get("policy") or {}
        run_ids = policy.get("attachment_ids", []) if isinstance(policy, dict) else []
        attachment_ids = list(dict.fromkeys([*(session_ids or []), *(run_ids or [])]))
        try:
            context["attachments"] = self.context_store.resolve_many(
                attachment_ids,
                tenant_id=str(context.get("run", {}).get("tenant_id") or "personal"),
            )
        except AgentContextError as exc:
            raise RuntimeError(f"invalid agent context: {exc}") from exc
        agent_id = context["task"]["agent_id"]
        handler = self.handlers.get(agent_id)
        if handler is not None:
            return await handler(context)
        if agent_id == SELECTOR_AGENT:
            return self._run_selector(context)
        if agent_id == "local-helper":
            return await self._run_local_helper(context)
        if agent_id == "code":
            # El escritor viejo corría sobre el checkout con una shell; en una corrida del
            # kernel, `code` escribe como el nativo: en el worktree de la corrida y encerrado.
            return await self._run_native_coder(context)
        if agent_id == "browser":
            return await self._run_browser(context)
        if agent_id == "computer":
            return await self._run_computer(context)
        if agent_id == "native-coder":
            return await self._run_native_coder(context)
        if agent_id == "native-reviewer":
            return await self._run_native_reviewer(context)
        if agent_id == "native-planner":
            return await self._run_native_planner(context)
        if agent_id == "native-researcher":
            return await self._run_native_researcher(context)
        if agent_id == ARQUITECTO:
            return await self._run_arquitecto(context)
        if agent_id == PEON:
            return await self._run_peon(context)
        if agent_id == REVIEW:
            return await self._run_arquitecto_review(context)
        if agent_id == "claude-code":
            return await self._run_claude_code(context)
        if agent_id == CLAUDE_ANSWER_AGENT:
            return await self._run_claude_code(context, read_only=True)
        if agent_id == "antigravity":
            return await self._run_antigravity(context)
        if agent_id == GEMINI_ANSWER_AGENT:
            return await self._run_antigravity(context, read_only=True)
        if agent_id == "codex":
            return await self._run_codex(context)
        if agent_id == "codex-review":
            return await self._run_codex(context, sandbox="read-only")
        if agent_id == "opencode-qwen":
            return await self._run_opencode_qwen(context)
        if agent_id == "opencode-qwen-review":
            return await self._run_opencode_qwen_review(context)
        return await self._run_model_agent(context)

    def _run_selector(self, context: dict[str, Any]) -> AgentExecutionResult:
        """Sumar o sacar modelos del selector: la frase de la herramienta, sin modelo (16/12)."""
        from ..tools.choose_models import answer_request, apply_plan

        store = getattr(self.state, "provider_connections", None)
        if store is None:
            return AgentExecutionResult(output="No tengo las conexiones de modelos a mano.", model_id="daimon")
        plan = ((context["run"].get("policy") or {}).get("selector_plan")) or None
        if isinstance(plan, dict):
            return AgentExecutionResult(output=apply_plan(store, plan), model_id="daimon")
        text = str(context["task"].get("instructions") or context["run"].get("objective") or "")
        return AgentExecutionResult(output=answer_request(store, text)["said"], model_id="daimon")

    def remember_terminal_result(self, context: dict[str, Any], result: AgentExecutionResult) -> None:
        if not context["is_terminal_node"] or result.metadata.get("intermediate"):
            return
        policy = (context.get("run") or {}).get("policy") or {}
        if context["task"]["agent_id"] in ("talk", SELECTOR_AGENT) or policy.get("run_mode") in ("talk", "selector"):
            return  # un saludo contestado no es una conclusión que valga guardar, lo conteste quien lo conteste
        try:
            self.remember(
                title=context["run"]["objective"][:80],
                content=(
                    f"Conclusión de Agent Run {context['run']['id']} en "
                    f"{context['run']['workspace'] or 'workspace personal'}:\n"
                    f"{result.output[:12000]}"
                ),
            )
        except Exception:
            logger.debug("agent terminal memory write failed", exc_info=True)
