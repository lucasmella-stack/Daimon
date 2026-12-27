"""Los residuos de consolidación de misMEM no son recuerdos y no entran al prompt."""

from __future__ import annotations

from daimon_host.escalation import _looks_like_low_value_memory


def test_pareto_consolidation_notes_are_filtered():
    """Medido: eran top-hit de casi cualquier pregunta y el modelo, preguntado por
    el sistema de memoria del usuario, contestó "Pareto"."""
    assert _looks_like_low_value_memory("[pareto:l0] 24 episodios filtrados por baja importancia")
    assert _looks_like_low_value_memory("[pareto:l2] 2 episodios filtrados por baja importancia")


def test_real_memories_still_pass():
    assert not _looks_like_low_value_memory("Proyectos activos de Lucas: misMEM (memoria MCP), TIENDA (juegos retro)")
    assert not _looks_like_low_value_memory("El usuario prefiere respuestas cortas en español rioplatense.")
