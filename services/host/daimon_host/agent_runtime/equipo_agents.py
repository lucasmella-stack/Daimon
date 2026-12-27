"""Los tres agentes del Equipo: la spec, las micro-tareas y la revisión.

Son el mismo loop de tool-calling del agente nativo (`_run_native_agent`) con
otro system prompt y otro modelo: el Arquitecto y su revisión leen sin poder
escribir y usan el modelo de la corrida (`policy["model_ref"]`, que es el del
Arquitecto); el Peón escribe con el suyo (`policy["peon_ref"]`). La forma de lo
que devuelven la juzga `agent_kernel/equipo.py`.
"""

from __future__ import annotations

from typing import Any

from ._base import AgentExecutionResult
from .model_agents import _ModelAgentsMixin


class _EquipoAgentsMixin(_ModelAgentsMixin):
    """Arquitecto, Peón y la revisión del Arquitecto."""

    _ARQUITECTO_SYSTEM = (
        "Sos el Arquitecto de Daimon. "
        "Leé el código que haga falta y escribí una spec que otro modelo, el Peón, "
        "va a ejecutar en micro-tareas sin ver el resto: cada una chica, en orden, con los "
        "archivos que toca, qué cambia y cómo se verifica. Devolvé sólo el JSON que se te pide."
    )
    _PEON_SYSTEM = (
        "Sos el Peón de Daimon. Trabajás en un worktree aislado y sólo con las tools que tenés "
        "publicadas. Las de archivos no salen del worktree. No intentes usar la red: la "
        "micro-tarea se hace con lo que hay en el repo.\n"
        "Hacés UNA micro-tarea de una spec ya aprobada: leé antes de editar, usá file_edit con "
        "contexto único, corré la verificación que pide la micro-tarea y cerrá diciendo qué "
        "archivos tocaste y qué corriste. No avances con otras micro-tareas. Si algo no lo "
        "pudiste verificar, decilo: el Arquitecto revisa tu trabajo."
    )
    _REVIEW_SYSTEM = (
        "Sos el Arquitecto de Daimon revisando el trabajo del Peón. "
        "Mirá el diff, leé el código y corré la verificación si hace "
        "falta. Aprobá sólo lo que cumple la micro-tarea; si la devolvés, decí exactamente qué "
        "corregir. Devolvé sólo el JSON que se te pide."
    )

    async def _run_arquitecto(self, context: dict[str, Any]) -> AgentExecutionResult:
        """La spec con sus micro-tareas, sin tocar el repo."""
        return await self._run_native_agent(
            context, system=self._ARQUITECTO_SYSTEM, allow_writes=False, shared_prefix=True
        )

    async def _run_peon(self, context: dict[str, Any]) -> AgentExecutionResult:
        """Una micro-tarea, con el modelo del Peón."""
        policy = context["run"].get("policy") or {}
        peon_ref = policy.get("peon_ref")
        if not peon_ref:
            raise RuntimeError("la corrida no tiene el modelo del Peón (policy.peon_ref)")
        return await self._run_native_agent(
            context,
            system=self._PEON_SYSTEM,
            allow_writes=True,
            model_ref=str(peon_ref),
            # Su esfuerzo, el que se elige para el puesto en Cerebro (`policy.peon_reasoning_variant`).
            reasoning_variant=str(policy.get("peon_reasoning_variant") or "") or None,
            shared_prefix=True,
        )

    async def _run_arquitecto_review(self, context: dict[str, Any]) -> AgentExecutionResult:
        """El veredicto del Arquitecto sobre la micro-tarea que acaba de hacer el Peón."""
        return await self._run_native_agent(
            context, system=self._REVIEW_SYSTEM, allow_writes=False, prepare_tests=True, shared_prefix=True
        )
