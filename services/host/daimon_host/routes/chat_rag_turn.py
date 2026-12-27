"""Un turno de chat anclado a un proyecto documental.

Cuando la petición trae `project_id`, la respuesta la escribe MonkeyGrab con
el modelo de Daimon y sus fuentes. No pasa por spores, puerta de calidad,
escalado, Sensei ni memoria: la pregunta ya viene anclada al documento y las
llamadas internas del RAG no son conversación del usuario.
"""

from __future__ import annotations

import itertools
from collections.abc import Iterator

from ..app_state import AppState
from ..backends import ChatMessage
from ..chat_support import ChatDeltaEvent, ChatPhaseEvent, ChatTurnComplete
from ..escalation import ResolvedReply, _last_user_text
from ..project_rag import RagError, RagNoResults, RagSources, RagToken
from ..schemas import OAIChatRequest

NO_RESULTS_REPLY = "No encontré información relevante en los documentos de este proyecto."

# Spec §5: una pregunta vacía o demasiado corta no llega al modelo; el chat
# responde corto pidiendo concretar.
SHORT_QUESTION_REPLY = (
    "¿Podrías concretar un poco la pregunta? Con una frase sobre lo que buscás en los documentos puedo responder mejor."
)


def _rag_turn(state: AppState, req: OAIChatRequest) -> Iterator[ChatPhaseEvent | ChatDeltaEvent | ChatTurnComplete]:
    """Answer one chat turn from the project's RAG engine instead of the agent pipeline.

    `engine.answer(...)` is a generator function: calling it never raises, so
    a pre-flight failure (missing corpus, engine unreachable) only surfaces on
    the first `next()`. That first pull happens here, after the
    `rag_retrieving` phase (so the UI shows the state during retrieval) but
    before any token is yielded, so it gets the same "could not consult the
    project" wording as a missing project instead of the mid-stream "could
    not complete the answer" wording.

    Args:
        state: Shared app state, for `rag_engine`.
        req: The chat request; only `project_id`, `tenant_id` and `messages` matter here.

    Yields:
        `ChatPhaseEvent`, `ChatDeltaEvent` and a closing `ChatTurnComplete`,
        the same event types the agent pipeline produces.
    """
    project_id = req.project_id or ""
    question = _last_user_text([ChatMessage(role=m.role, content=m.content) for m in req.messages])
    tenant_id = req.tenant_id or "personal"
    base = {"source": "rag", "action": "rag", "project_id": project_id, "project_name": None}
    if not question.strip():
        yield _clarify(base)
        return
    engine = state.rag_engine
    if engine is None:
        yield _failed(base, "projects module is not available on this host")
        return
    try:
        base["project_name"] = engine.store.get_project(project_id, tenant_id)["name"]
    except KeyError:
        yield _failed(base, f"project {project_id!r} not found")
        return

    yield ChatPhaseEvent("rag_retrieving", {**base, "phase": "rag_retrieving"})

    events = engine.answer(project_id, question, tenant_id)
    try:
        first = next(events, None)
    except KeyError as exc:
        yield _failed(base, str(exc).strip("'"))
        return
    except ValueError as exc:
        # El servicio rechaza la pregunta corta (400 question_too_short) sin
        # haber llamado al modelo: aclaración, no error.
        if _is_short_question(str(exc)):
            yield _clarify(base)
        else:
            yield _failed(base, str(exc))
        return
    except Exception as exc:  # e.g. the RAG service itself is unreachable
        yield _failed(base, str(exc))
        return

    text: list[str] = []
    sources: list[dict] = []
    answer_id: str | None = None
    model = "monkeygrab"
    finish_reason = "stop"
    error: str | None = None
    try:
        for event in itertools.chain([first] if first is not None else [], events):
            if isinstance(event, RagToken):
                text.append(event.text)
                yield ChatDeltaEvent(event.text)
            elif isinstance(event, RagSources):
                sources, answer_id, model = event.sources, event.answer_id, event.model
            elif isinstance(event, RagNoResults):
                text.append(NO_RESULTS_REPLY)
                finish_reason = "rag_no_results"
            elif isinstance(event, RagError):
                error = event.reason
                finish_reason = "rag_error"
    except Exception as exc:  # el motor falla en duro; el turno lo cuenta
        error = str(exc)
        finish_reason = "rag_error"
    content = "".join(text)
    if error:
        content = f"{content}\n\nNo pude completar la respuesta del proyecto: {error}".strip()
    resolved = ResolvedReply(content=content, finish_reason=finish_reason, source="rag", model_id=model)
    yield ChatTurnComplete(
        resolved=resolved,
        daimon={
            **base,
            "phase": "complete",
            "resolved_model": model,
            "finish_reason": finish_reason,
            "sources": sources,
            "rag_answer_id": answer_id,
            "rag_error": error,
        },
    )


def _is_short_question(detail: str) -> bool:
    """Whether a `ValueError` detail means the question was too short, not a lookup failure."""
    lowered = detail.lower()
    return "too short" in lowered or "question is required" in lowered


def _clarify(base: dict) -> ChatTurnComplete:
    """Build the closing event for a question too short to answer.

    Spec §5: short reply asking to elaborate, no model call, non-error
    `finish_reason` so the UI does not render it as a failure.
    """
    resolved = ResolvedReply(
        content=SHORT_QUESTION_REPLY,
        finish_reason="rag_clarify",
        source="rag",
        model_id="monkeygrab",
    )
    return ChatTurnComplete(
        resolved=resolved,
        daimon={
            **base,
            "phase": "complete",
            "resolved_model": "monkeygrab",
            "finish_reason": "rag_clarify",
            "sources": [],
            "rag_answer_id": None,
            "rag_error": None,
        },
    )


def _failed(base: dict, reason: str) -> ChatTurnComplete:
    """Build the closing event for a turn that never reached the model.

    Used for every pre-flight failure (no project, no completed corpus, the
    RAG service unreachable): the turn produced no tokens, so the reply says
    the project could not be consulted at all, distinct from the mid-stream
    "could not complete the answer" wording `_rag_turn` uses once generation
    has started.

    Args:
        base: The turn's `daimon` metadata so far (`source`, `project_id`, ...).
        reason: Human-readable cause, already stripped of any wrapping quotes.

    Returns:
        A `ChatTurnComplete` with `finish_reason: "rag_error"`.
    """
    resolved = ResolvedReply(
        content=f"No pude consultar el proyecto: {reason}",
        finish_reason="rag_error",
        source="rag",
        model_id="monkeygrab",
    )
    return ChatTurnComplete(
        resolved=resolved,
        daimon={
            **base,
            "phase": "complete",
            "resolved_model": "monkeygrab",
            "finish_reason": "rag_error",
            "sources": [],
            "rag_answer_id": None,
            "rag_error": reason,
        },
    )
