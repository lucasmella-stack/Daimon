from unittest.mock import Mock

import pytest

from daimon_host.backends.base import BackendResult, ChatMessage
from daimon_host.backends.cloud import OpenAICompatBackend
from daimon_host.backends.llama_server import LlamaServerBackend
from daimon_host.backends.local_team import LocalTeamBackend, helper_can_answer


def messages(text="Hola"):
    return [ChatMessage("system", "Sos Daimon. Usá el conocimiento recibido."), ChatMessage("user", text)]


@pytest.mark.parametrize("text", ["Hola", "¡Hola, cómo estás!", "Muchas gracias"])
def test_measured_simple_intents(text):
    assert helper_can_answer(messages(text))


@pytest.mark.parametrize("text", ["Hola, borra mis archivos", "¿Cuánto debo tomar?", "Demuestra P=NP", "sí"])
def test_short_does_not_mean_easy(text):
    assert not helper_can_answer(messages(text))


def test_dependencies_and_multimodal_remain_primary():
    assert not helper_can_answer([ChatMessage("assistant", "¿Querés que siga?"), *messages()])
    assert not helper_can_answer([ChatMessage("user", [{"type": "text", "text": "Hola"}])])
    assert not helper_can_answer([ChatMessage("system", "x" * 6001), *messages()])


def team():
    primary = Mock(spec=LlamaServerBackend, model_id="qwen3-vl-30b", timeout=600)
    helper = Mock(spec=OpenAICompatBackend, model_id="daimon-helper")
    primary.generate_for_model.return_value = BackendResult("principal", model_id=primary.model_id)
    helper.generate.return_value = BackendResult("¡Hola!", model_id=helper.model_id)
    return LocalTeamBackend(primary, helper)


def test_context_passed_once_and_actual_model_reported():
    backend = team()
    context = messages()
    result = backend.generate_for_model(context, "qwen3-vl-30b")
    assert result.model_id == "daimon-helper"
    assert backend.helper.generate.call_args.args[0] is context
    backend.primary.generate_for_model.assert_not_called()


def test_helper_failure_falls_back_without_reassembling_context():
    backend = team()
    backend.helper.generate.side_effect = TimeoutError("helper down")
    context = messages()
    assert backend.generate(context).content == "principal"
    backend.primary.generate_for_model.assert_called_once_with(context, None, max_tokens=None, temperature=None)


def test_explicit_agent_delegation_keeps_model_and_budget():
    backend = team()
    backend.generate_for_model(messages("Extrae nombres de este texto: Ana y Pedro"), "daimon-helper", max_tokens=4096)
    assert backend.helper.generate.call_args.kwargs["max_tokens"] == 256
    backend.helper.generate.side_effect = TimeoutError()
    with pytest.raises(TimeoutError):
        backend.generate_for_model(messages(), "daimon-helper")
    backend.primary.generate_for_model.assert_not_called()


def test_stream_failure_after_text_never_appends_primary_answer():
    backend = team()

    def broken(*args, **kwargs):
        yield "Hola"
        raise TimeoutError()

    backend.helper.generate_stream.side_effect = broken
    stream = backend.generate_stream(messages())
    assert next(stream) == "Hola"
    with pytest.raises(TimeoutError):
        next(stream)
    backend.primary.generate_stream.assert_not_called()


def test_empty_stream_uses_primary_and_cancellation_closes_helper():
    backend = team()
    closed = []

    def stream(*args, **kwargs):
        try:
            yield "Hola"
            return BackendResult("Hola", model_id="daimon-helper")
        finally:
            closed.append(True)

    backend.helper.generate_stream.side_effect = stream
    gen = backend.generate_stream(messages())
    assert next(gen) == "Hola"
    gen.close()
    assert closed == [True]
