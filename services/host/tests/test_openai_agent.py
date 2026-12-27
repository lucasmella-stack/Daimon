"""El loop de tool-calling: qué hace, y qué NO hace en silencio."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx
import pytest

from daimon_host.agents.endpoints import AgentEndpoint
from daimon_host.agents.openai_agent import run_tool_agent
from daimon_host.agents.workspace_tools import WorkspaceTools

ENDPOINT = AgentEndpoint(base_url="http://modelo.test/v1", model="m1", api_key="k")


def _message(content: str | None, tool_calls: list[dict] | None = None) -> dict:
    message: dict = {"role": "assistant", "content": content}
    if tool_calls:
        message["tool_calls"] = tool_calls
    return {
        "choices": [{"message": message, "finish_reason": "tool_calls" if tool_calls else "stop"}],
        "usage": {"prompt_tokens": 10, "completion_tokens": 5},
        "model": "m1",
    }


def _tool_call(name: str, args: dict, call_id: str = "c1") -> dict:
    return {
        "id": call_id,
        "type": "function",
        "function": {"name": name, "arguments": json.dumps(args)},
    }


def _scripted(*responses: dict) -> tuple[httpx.MockTransport, list[dict]]:
    """Transport que devuelve `responses` en orden y guarda los pedidos."""
    sent: list[dict] = []
    queue = list(responses)

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return httpx.Response(200, json=queue.pop(0) if queue else _message("fin"))

    return httpx.MockTransport(handler), sent


@pytest.fixture
def workspace(tmp_path: Path) -> Path:
    (tmp_path / "add.py").write_text("def add(a, b):\n    return a - b\n", encoding="utf-8")
    return tmp_path


def run(**kwargs):
    return asyncio.run(run_tool_agent(**kwargs))


def test_the_agent_edits_a_file_and_reports_what_it_did(workspace: Path):
    transport, sent = _scripted(
        _message(None, [_tool_call("file_edit", {"path": "add.py", "old": "a - b", "new": "a + b"})]),
        _message("Corregí add.py: la resta pasó a suma."),
    )

    outcome = run(
        endpoint=ENDPOINT,
        tools=WorkspaceTools(root=workspace),
        system="sos el escritor",
        prompt="arreglá add",
        transport=transport,
    )

    assert (workspace / "add.py").read_text(encoding="utf-8") == "def add(a, b):\n    return a + b\n"
    assert "Corregí add.py" in outcome.output
    assert outcome.tool_calls == 1
    assert outcome.model_id == "m1"


def test_the_tools_are_published_with_their_schema(workspace: Path):
    transport, sent = _scripted(_message("listo"))

    run(
        endpoint=ENDPOINT,
        tools=WorkspaceTools(root=workspace),
        system="s",
        prompt="p",
        transport=transport,
    )

    published = {tool["function"]["name"] for tool in sent[0]["tools"]}
    assert published == set(WorkspaceTools(root=workspace).names())


def test_a_tool_error_goes_back_to_the_model_instead_of_killing_the_run(workspace: Path):
    transport, sent = _scripted(
        _message(None, [_tool_call("file_edit", {"path": "add.py", "old": "no existe", "new": "x"})]),
        _message("No encontré ese texto; leí el archivo y lo aclaro."),
    )

    outcome = run(
        endpoint=ENDPOINT,
        tools=WorkspaceTools(root=workspace),
        system="s",
        prompt="p",
        transport=transport,
    )

    tool_messages = [m for m in sent[1]["messages"] if m["role"] == "tool"]
    assert tool_messages and tool_messages[0]["content"].startswith("error:")
    assert "No encontré" in outcome.output


# El agente viejo, al agotar los pasos, devolvía el último texto como si fuera
# una conclusión. Un proceso que termina "verde" sin producir nada es peor que
# uno que revienta (CONTRIBUTING ⑥).
def test_running_out_of_steps_fails_loudly(workspace: Path):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_message(None, [_tool_call("list_dir", {"path": "."})]))

    with pytest.raises(RuntimeError, match="sin terminar"):
        run(
            endpoint=ENDPOINT,
            tools=WorkspaceTools(root=workspace),
            system="s",
            prompt="p",
            max_steps=3,
            transport=httpx.MockTransport(handler),
        )


def test_an_empty_final_answer_is_retried_once_then_fails(workspace: Path):
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(200, json=_message(""))

    with pytest.raises(RuntimeError, match="respuesta vacía"):
        run(
            endpoint=ENDPOINT,
            tools=WorkspaceTools(root=workspace),
            system="s",
            prompt="p",
            transport=httpx.MockTransport(handler),
        )
    assert calls["n"] == 2


def test_an_http_failure_surfaces_the_status(workspace: Path):
    transport = httpx.MockTransport(lambda request: httpx.Response(401, json={"error": "bad key"}))

    with pytest.raises(RuntimeError, match="401"):
        run(
            endpoint=ENDPOINT,
            tools=WorkspaceTools(root=workspace),
            system="s",
            prompt="p",
            transport=transport,
        )


def test_the_endpoint_shapes_the_payload(workspace: Path):
    transport, sent = _scripted(_message("ok"))
    endpoint = AgentEndpoint(
        base_url="http://modelo.test/v1",
        model="glm-5.2",
        api_key="k",
        max_tokens_param="max_completion_tokens",
        extra_body={"thinking": {"type": "disabled"}},
    )

    run(
        endpoint=endpoint,
        tools=WorkspaceTools(root=workspace),
        system="s",
        prompt="p",
        max_tokens=1234,
        transport=transport,
    )

    payload = sent[0]
    assert payload["model"] == "glm-5.2"
    assert payload["max_completion_tokens"] == 1234
    assert "max_tokens" not in payload
    assert payload["thinking"] == {"type": "disabled"}


def _always_wants_another_tool(final: str | None):
    """Pide una tool en cada turno; sólo escribe cuando le sacan las tools."""
    sent: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        sent.append(body)
        if body.get("tool_choice") == "none":
            return httpx.Response(200, json=_message(final))
        return httpx.Response(200, json=_message(None, [_tool_call("list_dir", {"path": "."})]))

    return httpx.MockTransport(handler), sent


def test_a_reader_that_runs_out_of_steps_hands_in_what_it_found(workspace: Path):
    """Un informe a medias, dicho como tal, sirve; "agotó los pasos" no le sirve a nadie."""
    transport, sent = _always_wants_another_tool("Vi add.py. No llegué a mirar los tests.")

    outcome = run(
        endpoint=ENDPOINT,
        tools=WorkspaceTools(root=workspace, allow_writes=False),
        system="s",
        prompt="p",
        max_steps=3,
        wrap_up=True,
        transport=transport,
    )

    assert outcome.output == "Vi add.py. No llegué a mirar los tests."
    assert outcome.tool_calls == 3
    assert outcome.ran_out_of_steps is True
    assert len(sent) == 4, "tres turnos con tools y uno más, sin tools, para cerrar"
    assert "pasos" in sent[-1]["messages"][-1]["content"]


def test_a_reader_that_still_says_nothing_fails_loudly(workspace: Path):
    transport, _sent = _always_wants_another_tool(None)

    with pytest.raises(RuntimeError, match="sin terminar"):
        run(
            endpoint=ENDPOINT,
            tools=WorkspaceTools(root=workspace, allow_writes=False),
            system="s",
            prompt="p",
            max_steps=2,
            wrap_up=True,
            transport=transport,
        )


def test_an_agent_that_finishes_in_time_did_not_run_out(workspace: Path):
    transport, _sent = _scripted(_message("listo"))

    outcome = run(
        endpoint=ENDPOINT,
        tools=WorkspaceTools(root=workspace),
        system="s",
        prompt="p",
        wrap_up=True,
        transport=transport,
    )

    assert outcome.ran_out_of_steps is False


def test_a_writer_that_runs_out_of_steps_is_never_asked_to_wrap_up(workspace: Path):
    """Aunque el modelo pudiera cerrar con un texto: un cambio a medias no es un resultado."""
    transport, sent = _always_wants_another_tool("Dejé el cambio por la mitad.")

    with pytest.raises(RuntimeError, match="sin terminar"):
        run(
            endpoint=ENDPOINT,
            tools=WorkspaceTools(root=workspace),
            system="s",
            prompt="p",
            max_steps=3,
            transport=transport,
        )

    assert len(sent) == 3


# --- Que no dé vueltas (adaptado de Cline: loop-detection.ts y mistake-tracker.ts). ---


def _bad_args_call(name: str, raw: str, call_id: str = "c1") -> dict:
    return {"id": call_id, "type": "function", "function": {"name": name, "arguments": raw}}


def _repeating(call: dict):
    """Pide siempre la misma tool con lo mismo."""
    sent: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return httpx.Response(200, json=_message(None, [call]))

    return httpx.MockTransport(handler), sent


def test_the_third_identical_call_comes_back_with_a_warning(workspace: Path):
    transport, sent = _scripted(
        *[_message(None, [_tool_call("list_dir", {"path": "."})]) for _ in range(3)],
        _message("listo"),
    )

    run(endpoint=ENDPOINT, tools=WorkspaceTools(root=workspace), system="s", prompt="p", transport=transport)

    tool_messages = [m["content"] for m in sent[-1]["messages"] if m["role"] == "tool"]
    assert "misma llamada" not in tool_messages[1]
    assert "misma llamada" in tool_messages[2]


def test_five_identical_calls_in_a_row_stop_the_run(workspace: Path):
    transport, sent = _repeating(_tool_call("list_dir", {"path": "."}))

    with pytest.raises(RuntimeError, match="misma llamada"):
        run(
            endpoint=ENDPOINT,
            tools=WorkspaceTools(root=workspace),
            system="s",
            prompt="p",
            max_steps=20,
            transport=transport,
        )

    assert len(sent) == 5


def test_the_same_args_in_another_order_are_the_same_call(workspace: Path):
    calls = [
        _tool_call("grep_search", {"pattern": "add", "path": "."}),
        _tool_call("grep_search", {"path": ".", "pattern": "add"}),
    ]
    transport, sent = _scripted(*[_message(None, [calls[i % 2]]) for i in range(5)], _message("listo"))

    with pytest.raises(RuntimeError, match="misma llamada"):
        run(endpoint=ENDPOINT, tools=WorkspaceTools(root=workspace), system="s", prompt="p", transport=transport)


def test_consecutive_errors_get_a_hint_and_then_stop_the_run(workspace: Path):
    # Seis ediciones distintas que fallan: no es un loop idéntico, es un modelo perdido.
    transport, sent = _scripted(
        *[
            _message(None, [_tool_call("file_edit", {"path": "add.py", "old": f"no existe {i}", "new": "x"})])
            for i in range(6)
        ],
        _message("listo"),
    )

    with pytest.raises(RuntimeError, match="errores seguidos"):
        run(endpoint=ENDPOINT, tools=WorkspaceTools(root=workspace), system="s", prompt="p", transport=transport)

    tool_messages = [m["content"] for m in sent[-1]["messages"] if m["role"] == "tool"]
    assert "errores seguidos" not in tool_messages[1]
    assert "errores seguidos" in tool_messages[2], "al tercero se le sugiere cambiar de enfoque"


def test_a_success_resets_the_error_count(workspace: Path):
    failing = [
        _message(None, [_tool_call("file_edit", {"path": "add.py", "old": f"no existe {i}", "new": "x"})])
        for i in range(10)
    ]
    script = [
        *failing[:5],
        _message(None, [_tool_call("file_read", {"path": "add.py"})]),
        *failing[5:10],
        _message("listo"),
    ]
    transport, _sent = _scripted(*script)

    outcome = run(endpoint=ENDPOINT, tools=WorkspaceTools(root=workspace), system="s", prompt="p", transport=transport)

    assert outcome.output == "listo"


def test_unreadable_arguments_are_told_to_the_model_and_nothing_runs(workspace: Path):
    transport, sent = _scripted(
        _message(None, [_bad_args_call("file_write", '{"path": "nuevo.py", "content": "x"')]),
        _message("listo"),
    )

    run(endpoint=ENDPOINT, tools=WorkspaceTools(root=workspace), system="s", prompt="p", transport=transport)

    # Se le dice en un mensaje y la llamada rota no queda en el historial: llama.cpp relee los
    # argumentos del historial y rechazaba con 500 todo pedido siguiente (banco, 8/11).
    assert sent[1]["messages"][-1]["role"] == "user" and "JSON" in sent[1]["messages"][-1]["content"]
    assert not any(m.get("tool_calls") for m in sent[1]["messages"])
    assert not (workspace / "nuevo.py").exists()


def test_a_tool_call_written_as_text_is_not_a_final_answer(workspace: Path):
    transport, sent = _scripted(
        _message('<tool_call>{"name": "file_read", "arguments": {"path": "add.py"}}</tool_call>'),
        _message("listo"),
    )

    outcome = run(endpoint=ENDPOINT, tools=WorkspaceTools(root=workspace), system="s", prompt="p", transport=transport)

    assert outcome.output == "listo"
    assert "como texto" in sent[1]["messages"][-1]["content"]


def test_a_model_that_keeps_writing_tool_calls_as_text_fails_loudly(workspace: Path):
    transport, sent = _scripted(*[_message("<tool_call>{}</tool_call>") for _ in range(5)])

    with pytest.raises(RuntimeError, match="como texto"):
        run(endpoint=ENDPOINT, tools=WorkspaceTools(root=workspace), system="s", prompt="p", transport=transport)

    assert len(sent) == 3


@pytest.mark.parametrize(
    "text",
    [
        '<tool_call>{"name": "x"}</tool_call>',
        '<function_calls><invoke name="bash"></invoke></function_calls>',
        "<|tool_call_start|>[x()]",
        '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="bash">',
    ],
)
def test_every_known_tool_call_markup_is_recognized(text: str):
    from daimon_host.agents.loop_guard import writes_tool_calls_as_text

    assert writes_tool_calls_as_text(text)


def test_prose_that_mentions_tools_is_a_real_answer():
    from daimon_host.agents.loop_guard import writes_tool_calls_as_text

    assert not writes_tool_calls_as_text("Usé file_edit para cambiar add.py y corrí los tests: pasan.")


# --- No cerrar a ciegas: quien escribe verifica, o dice que no pudo. ---


def test_a_writer_that_closes_without_checking_its_edit_is_asked_once(workspace: Path):
    transport, sent = _scripted(
        _message(None, [_tool_call("file_edit", {"path": "add.py", "old": "a - b", "new": "a + b"})]),
        _message("Listo, arreglado."),
        _message("No hay prueba permitida que cubra esto; no lo pude verificar."),
    )

    outcome = run(
        endpoint=ENDPOINT,
        tools=WorkspaceTools(root=workspace),
        system="s",
        prompt="p",
        check_before_closing=True,
        transport=transport,
    )

    assert outcome.output.startswith("No hay prueba")
    assert "pruebas" in sent[2]["messages"][-1]["content"]


def test_a_writer_that_checked_after_editing_closes_right_away(workspace: Path):
    transport, sent = _scripted(
        _message(None, [_tool_call("file_edit", {"path": "add.py", "old": "a - b", "new": "a + b"})]),
        _message(None, [_tool_call("run_command", {"command": "pytest"})]),
        _message("Listo: edité add.py y corrí pytest."),
    )

    outcome = run(
        endpoint=ENDPOINT,
        tools=WorkspaceTools(root=workspace),
        system="s",
        prompt="p",
        check_before_closing=True,
        transport=transport,
    )

    assert outcome.output.startswith("Listo")
    assert len(sent) == 3


def test_a_writer_that_used_no_tool_at_all_is_told_to_do_the_work(workspace: Path):
    # Visto con Gemma real: "usá vos file_read y pasámelo", sin llamar a nada.
    transport, sent = _scripted(
        _message("Para arreglarlo necesito que me pases el archivo."),
        _message(None, [_tool_call("file_read", {"path": "add.py"})]),
        _message("Lo leí; no hacía falta cambiar nada."),
    )

    outcome = run(
        endpoint=ENDPOINT,
        tools=WorkspaceTools(root=workspace),
        system="s",
        prompt="p",
        check_before_closing=True,
        transport=transport,
    )

    assert outcome.tool_calls == 1
    assert "ninguna herramienta" in sent[1]["messages"][-1]["content"]


def test_the_writer_is_asked_only_once(workspace: Path):
    transport, sent = _scripted(_message("hecho"), _message("hecho, de verdad"))

    outcome = run(
        endpoint=ENDPOINT,
        tools=WorkspaceTools(root=workspace),
        system="s",
        prompt="p",
        check_before_closing=True,
        transport=transport,
    )

    assert outcome.output == "hecho, de verdad"
    assert len(sent) == 2


def test_without_the_flag_a_closing_answer_is_taken_as_is(workspace: Path):
    transport, sent = _scripted(_message("hecho"))

    outcome = run(endpoint=ENDPOINT, tools=WorkspaceTools(root=workspace), system="s", prompt="p", transport=transport)

    assert outcome.output == "hecho" and len(sent) == 1


# --- La ventana de contexto: recortar lo viejo en vez de morir con un 400. ---

_OVERFLOW = (
    '{"error":{"code":400,"message":"request (20009 tokens) exceeds the available context size '
    '(16384 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":20009,"n_ctx":%d}}'
)


def _big_reads(workspace: Path, count: int) -> list[dict]:
    for n in range(count):
        (workspace / f"grande{n}.py").write_text("x = 1\n" * 1_300, encoding="utf-8")
    return [_message(None, [_tool_call("file_read", {"path": f"grande{n}.py"}, call_id=f"c{n}")]) for n in range(count)]


def test_with_a_known_window_old_results_are_trimmed_before_asking(workspace: Path):
    transport, sent = _scripted(*_big_reads(workspace, 6), _message("listo"))
    endpoint = AgentEndpoint(base_url="http://modelo.test/v1", model="m1", context_tokens=8_000)

    outcome = run(
        endpoint=endpoint,
        tools=WorkspaceTools(root=workspace),
        system="s",
        prompt="p",
        max_tokens=1_000,
        transport=transport,
    )

    assert outcome.output == "listo"
    last = [m["content"] for m in sent[-1]["messages"] if m["role"] == "tool"]
    assert "recortó" in last[0] and "recortó" not in last[-1]


def test_a_context_overflow_learns_the_window_trims_and_retries(workspace: Path):
    sent: list[dict] = []
    script = _big_reads(workspace, 4)

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        sent.append(body)
        tool_chars = sum(len(m["content"]) for m in body["messages"] if m["role"] == "tool")
        if tool_chars > 20_000:
            return httpx.Response(400, text=_OVERFLOW % 9_000)
        return httpx.Response(200, json=script.pop(0) if script else _message("listo"))

    outcome = run(
        endpoint=ENDPOINT,
        tools=WorkspaceTools(root=workspace),
        system="s",
        prompt="p",
        max_tokens=1_000,
        transport=httpx.MockTransport(handler),
    )

    assert outcome.output == "listo"
    assert any("recortó" in m["content"] for m in sent[-1]["messages"] if m["role"] == "tool")


def test_a_conversation_that_cannot_fit_even_trimmed_fails_saying_why(workspace: Path):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, text=_OVERFLOW % 50)

    with pytest.raises(RuntimeError, match="ventana"):
        run(
            endpoint=ENDPOINT,
            tools=WorkspaceTools(root=workspace),
            system="s",
            prompt="p" * 5_000,
            transport=httpx.MockTransport(handler),
        )


def _with_prompt_tokens(response: dict, tokens: int) -> dict:
    return {**response, "usage": {"prompt_tokens": tokens, "completion_tokens": 5}}


def test_outcome_keeps_the_last_step_prompt_tokens_not_the_sum(workspace: Path):
    """Lo que ocupa la ventana es el último pedido, no la suma de todos (Resumen del editor, 23/10)."""
    transport, _ = _scripted(
        _with_prompt_tokens(_message(None, [_tool_call("file_read", {"path": "add.py"})]), 1000),
        _with_prompt_tokens(_message("listo"), 1800),
    )
    outcome = run(endpoint=ENDPOINT, tools=WorkspaceTools(root=workspace), system="s", prompt="p", transport=transport)

    assert outcome.prompt_tokens == 2800
    assert outcome.last_prompt_tokens == 1800


def test_outcome_reports_the_known_window(workspace: Path):
    transport, _ = _scripted(_message("listo"))
    local = AgentEndpoint(base_url="http://modelo.test/v1", model="m1", context_tokens=16_384)
    assert (
        run(
            endpoint=local, tools=WorkspaceTools(root=workspace), system="s", prompt="p", transport=transport
        ).context_window
        == 16_384
    )

    transport, _ = _scripted(_message("listo"))
    assert (
        run(
            endpoint=ENDPOINT, tools=WorkspaceTools(root=workspace), system="s", prompt="p", transport=transport
        ).context_window
        is None
    )


def test_un_error_con_mayuscula_tambien_cuenta_para_cortar_la_corrida():
    from daimon_host.agents.loop_guard import AgentLoopError, LoopGuard

    guard = LoopGuard()
    with pytest.raises(AgentLoopError):
        for i in range(6):
            guard.after_call("herramienta", {"n": i}, f"Error: fallo {i}")


def _cut(content: str) -> dict:
    """Una respuesta final que el proveedor cortó en el tope de tokens."""
    response = _message(content)
    response["choices"][0]["finish_reason"] = "length"
    return response


def test_una_respuesta_cortada_se_completa_pidiendo_que_siga(workspace: Path):
    # La Consulta del 15/11 entregó su informe cortado a mitad de palabra («sin to») como si
    # estuviera completo: sin `check_before_closing` nadie miraba el `finish_reason`.
    transport, sent = _scripted(_cut("## Informe\nLa primera mi"), _cut("tad sigue acá y "), _message("termina bien."))

    outcome = run(
        endpoint=ENDPOINT,
        tools=WorkspaceTools(root=workspace),
        system="sos el investigador",
        prompt="informe",
        transport=transport,
    )

    assert outcome.output == "## Informe\nLa primera mitad sigue acá y termina bien."
    assert outcome.output_truncated is False
    assert len(sent) == 3
    pedido = sent[1]["messages"][-1]
    assert pedido["role"] == "user" and "se cortó" in pedido["content"]


def test_si_sigue_cortada_despues_de_los_reintentos_se_entrega_marcada(workspace: Path):
    transport, sent = _scripted(*[_cut(f"parte {i} ") for i in range(10)])

    outcome = run(
        endpoint=ENDPOINT,
        tools=WorkspaceTools(root=workspace),
        system="sos el investigador",
        prompt="informe",
        transport=transport,
    )

    assert outcome.output_truncated is True
    assert outcome.output.startswith("parte 0 parte 1")
    assert "quedó cortada" in outcome.output
    assert len(sent) == 4  # la primera y tres pedidos de seguir


def test_an_endpoint_that_allows_several_calls_says_so_in_the_request(workspace: Path):
    transport, sent = _scripted(_message("ok"))

    run(
        endpoint=AgentEndpoint(base_url="http://modelo.test/v1", model="mellum", parallel_tool_calls=True),
        tools=WorkspaceTools(root=workspace),
        system="s",
        prompt="p",
        transport=transport,
    )

    assert sent[0]["parallel_tool_calls"] is True


def test_the_request_does_not_mention_several_calls_unless_the_endpoint_allows_them(workspace: Path):
    transport, sent = _scripted(_message("ok"))

    run(endpoint=ENDPOINT, tools=WorkspaceTools(root=workspace), system="s", prompt="p", transport=transport)

    assert "parallel_tool_calls" not in sent[0]


def test_several_calls_in_one_answer_all_run_in_order_within_one_step(workspace: Path):
    (workspace / "b.py").write_text("B = 2\n", encoding="utf-8")
    transport, sent = _scripted(
        _message(
            None,
            [
                _tool_call("file_read", {"path": "add.py"}, "c1"),
                _tool_call("file_read", {"path": "b.py"}, "c2"),
                _tool_call("list_dir", {"path": "."}, "c3"),
            ],
        ),
        _message("Leí los dos archivos y la carpeta."),
    )

    outcome = run(
        endpoint=ENDPOINT,
        tools=WorkspaceTools(root=workspace),
        system="s",
        prompt="p",
        max_steps=2,
        transport=transport,
    )

    results = [m for m in sent[1]["messages"] if m["role"] == "tool"]
    assert [m["tool_call_id"] for m in results] == ["c1", "c2", "c3"]
    assert "return a - b" in results[0]["content"] and "B = 2" in results[1]["content"]
    assert outcome.tool_calls == 3
