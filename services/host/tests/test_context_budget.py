"""Que la conversación del agente entre en la ventana del modelo (de la compactación básica de Cline)."""

from __future__ import annotations

import json

from daimon_host.agents.context_budget import TRIMMED, estimate_tokens, fit, overflow_window


def _conversation(results: int, size: int = 3_000) -> list[dict]:
    messages: list[dict] = [{"role": "system", "content": "s" * 300}, {"role": "user", "content": "la tarea"}]
    for n in range(results):
        call = {"id": f"c{n}", "type": "function", "function": {"name": "file_read", "arguments": '{"path": "a.py"}'}}
        messages.append({"role": "assistant", "content": "", "tool_calls": [call]})
        messages.append({"role": "tool", "tool_call_id": f"c{n}", "name": "file_read", "content": f"{n}" * size})
    return messages


def test_an_image_weighs_like_an_image():
    with_image = [
        {
            "role": "user",
            "content": [{"type": "text", "text": "mirá"}, {"type": "image_url", "image_url": {"url": "data:x"}}],
        }
    ]
    assert estimate_tokens(with_image) >= 1_000


def test_what_already_fits_is_left_alone():
    messages = _conversation(2)
    assert fit(messages, budget=100_000) == 0
    assert messages == _conversation(2)


def test_the_oldest_tool_results_go_first_and_the_recent_stay():
    messages = _conversation(8)

    trimmed = fit(messages, budget=5_000)

    tools = [m for m in messages if m["role"] == "tool"]
    assert trimmed > 0
    assert "recortó" in tools[0]["content"]
    assert tools[-1]["content"] == "7" * 3_000, "el último resultado queda entero"
    assert estimate_tokens(messages) <= 5_000


def test_the_task_and_the_persona_are_never_trimmed():
    messages = _conversation(8)
    fit(messages, budget=2_000)
    assert messages[0]["content"] == "s" * 300 and messages[1]["content"] == "la tarea"


def test_the_shape_of_the_conversation_does_not_change():
    # Cada tool_call sigue con su resultado: el protocolo de OpenAI lo exige.
    messages = _conversation(8)
    before = [(m["role"], m.get("tool_call_id")) for m in messages]
    fit(messages, budget=3_000)
    assert [(m["role"], m.get("tool_call_id")) for m in messages] == before


def test_the_window_comes_out_of_the_llama_cpp_error():
    body = '{"error":{"code":400,"message":"request (20009 tokens) exceeds the available context size (16384 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":20009,"n_ctx":16384}}'
    assert overflow_window(400, body) == 16384


def test_other_providers_overflow_is_recognized_without_a_window():
    assert (
        overflow_window(
            400, '{"error": {"code": "context_length_exceeded", "message": "maximum context length is 8192"}}'
        )
        == 0
    )
    assert overflow_window(400, '{"error": "bad key"}') is None
    assert overflow_window(500, "exceeds the available context size") is None


def test_when_nothing_else_is_left_the_last_result_still_stays():
    messages = _conversation(8)

    fit(messages, budget=1_500)

    tools = [m for m in messages if m["role"] == "tool"]
    assert all("recortó" in m["content"] for m in tools[:-1])
    assert tools[-1]["content"] == "7" * 3_000


def test_the_recent_results_are_the_last_to_go():
    messages = _conversation(8)

    # Alcanza con recortar los seis viejos: los dos recientes no se tocan.
    fit(messages, budget=estimate_tokens(_conversation(8)) - 6 * 900)

    tools = [m for m in messages if m["role"] == "tool"]
    assert all("recortó" not in m["content"] for m in tools[-2:])


# --- lo que el modelo escribió también ocupa ventana (10/11: 78–84 % de la conversación al reventar) ---


def _write(n: int, path: str, size: int = 3_000, tool: str = "file_write") -> list[dict]:
    arguments = json.dumps({"path": path, "content": f"{n}" * size})
    call = {"id": f"w{n}", "type": "function", "function": {"name": tool, "arguments": arguments}}
    return [
        {"role": "assistant", "content": "", "tool_calls": [call]},
        {"role": "tool", "tool_call_id": f"w{n}", "name": tool, "content": "ok"},
    ]


def _writing(*paths: str, size: int = 3_000) -> list[dict]:
    messages: list[dict] = [{"role": "system", "content": "s" * 300}, {"role": "user", "content": "la tarea"}]
    for n, path in enumerate(paths):
        messages += _write(n, path, size)
    return messages


def _arguments(messages: list[dict]) -> list[dict]:
    return [json.loads(c["function"]["arguments"]) for m in messages for c in m.get("tool_calls") or []]


def test_the_older_versions_of_a_rewritten_file_go_first():
    messages = _writing("tests/t.py", "tests/t.py", "tests/t.py", "a.py", "b.py", "c.py")
    budget = estimate_tokens(messages) - 1_500  # sobra con sacar las dos versiones viejas de t.py

    assert fit(messages, budget) > 0

    args = _arguments(messages)
    assert args[0]["content"].startswith(TRIMMED) and args[1]["content"].startswith(TRIMMED)
    assert args[2]["content"] == "2" * 3_000, "la última versión de t.py queda entera"
    assert [a["content"] for a in args[3:]] == ["3" * 3_000, "4" * 3_000, "5" * 3_000]
    assert estimate_tokens(messages) <= budget


def test_a_trimmed_write_still_says_which_file_and_stays_valid_json():
    messages = _writing("src/juego.ts", "src/juego.ts", "x.ts", "y.ts", "z.ts")
    fit(messages, estimate_tokens(messages) - 500)

    primero = _arguments(messages)[0]
    assert primero["path"] == "src/juego.ts"
    assert "3000" in primero["content"] and "disco" in primero["content"]


def test_old_writes_go_before_the_recent_results():
    messages = _writing("a.py", "b.py", "c.py")
    for n in range(2):  # dos lecturas grandes y recientes
        call = {"id": f"r{n}", "type": "function", "function": {"name": "file_read", "arguments": '{"path": "z.py"}'}}
        messages.append({"role": "assistant", "content": "", "tool_calls": [call]})
        messages.append({"role": "tool", "tool_call_id": f"r{n}", "name": "file_read", "content": f"{n}" * 3_000})
    budget = estimate_tokens(messages) - 2_500

    fit(messages, budget)

    recientes = [m["content"] for m in messages if m["role"] == "tool" and m["name"] == "file_read"]
    assert recientes == ["0" * 3_000, "1" * 3_000], "lo recién leído no se puede recuperar de otro lado"
    assert sum(a.get("content", "").startswith(TRIMMED) for a in _arguments(messages)) >= 2
    assert estimate_tokens(messages) <= budget


def test_the_last_call_always_keeps_what_it_wrote():
    messages = _writing("a.py", "b.py", "c.py", "d.py", "e.py")
    fit(messages, budget=10)  # imposible: se recorta todo lo recortable

    args = _arguments(messages)
    assert args[-1]["content"] == "4" * 3_000, "lo que acaba de escribir es lo que está mirando"
    assert all(a["content"].startswith(TRIMMED) for a in args[:-1])


def test_recent_writes_stay_while_trimming_the_old_ones_is_enough():
    messages = _writing("a.py", "b.py", "c.py", "d.py", "e.py")
    fit(messages, estimate_tokens(messages) - 2_500)  # alcanza con las tres viejas

    args = _arguments(messages)
    assert args[-1]["content"] == "4" * 3_000 and args[-2]["content"] == "3" * 3_000
    assert args[0]["content"].startswith(TRIMMED)


def test_an_older_version_goes_even_when_it_is_recent():
    messages = _writing("a.py", "b.py", "t.py", "t.py")  # las dos de t.py están entre lo reciente
    fit(messages, estimate_tokens(messages) - 500)

    args = _arguments(messages)
    assert args[2]["content"].startswith(TRIMMED), "la versión anterior de t.py ya no vale"
    assert args[3]["content"] == "3" * 3_000
    assert args[0]["content"] == "0" * 3_000 and args[1]["content"] == "1" * 3_000, "con eso alcanzaba"


def test_recent_writes_go_before_the_recent_results():
    # Entre lo reciente: una escritura cuyo resultado también es largo, y después la corrida de pruebas.
    escritura = _write(0, "a.py")
    escritura[1]["content"] = "d" * 3_000
    corrida = {
        "id": "r0",
        "type": "function",
        "function": {"name": "run_command", "arguments": '{"command": "pytest"}'},
    }
    messages = [
        {"role": "system", "content": "s"},
        {"role": "user", "content": "la tarea"},
        *escritura,
        {"role": "assistant", "content": "", "tool_calls": [corrida]},
        {"role": "tool", "tool_call_id": "r0", "name": "run_command", "content": "p" * 3_000},
    ]

    fit(messages, estimate_tokens(messages) - 500)

    assert _arguments(messages)[0]["content"].startswith(TRIMMED), "lo escrito está en disco"
    assert [m["content"] for m in messages if m["role"] == "tool"] == ["d" * 3_000, "p" * 3_000]


def test_an_edit_is_trimmed_like_a_write():
    arguments = json.dumps({"path": "a.py", "old": "v" * 2_000, "new": "n" * 2_000})
    call = {"id": "e0", "type": "function", "function": {"name": "file_edit", "arguments": arguments}}
    messages = [
        {"role": "system", "content": "s"},
        {"role": "user", "content": "la tarea"},
        {"role": "assistant", "content": "", "tool_calls": [call]},
        {"role": "tool", "tool_call_id": "e0", "name": "file_edit", "content": "ok"},
        *_write(1, "b.py"),
        *_write(2, "c.py"),
    ]
    fit(messages, estimate_tokens(messages) - 1_000)

    edit = _arguments(messages)[0]
    assert edit["path"] == "a.py" and edit["old"].startswith(TRIMMED) and edit["new"].startswith(TRIMMED)


def test_short_arguments_and_broken_ones_are_left_alone():
    corto = {
        "id": "k0",
        "type": "function",
        "function": {"name": "run_command", "arguments": '{"command": "npm test"}'},
    }
    roto = {
        "id": "k1",
        "type": "function",
        "function": {"name": "file_write", "arguments": '{"path": "a.py", "content": "' + "x" * 3_000},
    }
    messages = [
        {"role": "system", "content": "s"},
        {"role": "user", "content": "la tarea"},
        {"role": "assistant", "content": "", "tool_calls": [corto]},
        {"role": "tool", "tool_call_id": "k0", "name": "run_command", "content": "ok"},
        {"role": "assistant", "content": "", "tool_calls": [roto]},
        {"role": "tool", "tool_call_id": "k1", "name": "file_write", "content": "error"},
        *_write(2, "b.py"),
        *_write(3, "c.py"),
    ]
    antes = [c["function"]["arguments"] for m in messages[:6] for c in m.get("tool_calls") or []]

    fit(messages, budget=10)

    assert [c["function"]["arguments"] for m in messages[:6] for c in m.get("tool_calls") or []] == antes


def test_trimming_what_was_written_keeps_the_shape_and_the_ids():
    messages = _writing("a.py", "a.py", "b.py", "c.py", "d.py")
    before = [(m["role"], m.get("tool_call_id"), [c["id"] for c in m.get("tool_calls") or []]) for m in messages]

    fit(messages, budget=10)

    assert [
        (m["role"], m.get("tool_call_id"), [c["id"] for c in m.get("tool_calls") or []]) for m in messages
    ] == before
    assert all(isinstance(c["function"]["arguments"], str) for m in messages for c in m.get("tool_calls") or [])


def test_arguments_already_parsed_are_trimmed_too():
    messages = _writing("a.py", "a.py", "b.py", "c.py", "d.py")
    primera = messages[2]["tool_calls"][0]["function"]
    primera["arguments"] = json.loads(primera["arguments"])  # algunos proveedores los mandan como objeto

    fit(messages, estimate_tokens(messages) - 500)

    assert primera["arguments"]["path"] == "a.py" and primera["arguments"]["content"].startswith(TRIMMED)


def test_what_was_trimmed_once_is_not_counted_again():
    messages = _writing("a.py", "a.py", "a.py", "b.py", "c.py", "d.py")
    primero = fit(messages, estimate_tokens(messages) - 1_500)

    assert primero == 2
    assert fit(messages, estimate_tokens(messages)) == 0


# --- el texto largo que el modelo dejó en el chat (código pegado en vez de escrito con la herramienta) ---


def _talking(sizes: list[int]) -> list[dict]:
    messages: list[dict] = [{"role": "system", "content": "s" * 300}, {"role": "user", "content": "la tarea"}]
    for n, size in enumerate(sizes):
        messages.append({"role": "assistant", "content": f"Paso {n}: " + f"{n}" * size})
        messages.append({"role": "user", "content": "seguí"})
    return messages


def test_old_long_text_of_the_model_keeps_its_start_and_loses_the_rest():
    messages = _talking([9_000, 9_000, 9_000, 200, 200, 200])
    budget = estimate_tokens(messages) - 5_000

    assert fit(messages, budget) >= 2

    primero = messages[2]["content"]
    assert primero.startswith("Paso 0: 000") and TRIMMED in primero and len(primero) < 1_000
    assert estimate_tokens(messages) <= budget


def test_recent_text_and_short_text_are_left_alone():
    messages = _talking([200, 200, 9_000, 9_000])
    antes = [m["content"] for m in messages]

    fit(messages, budget=10)

    assert [m["content"] for m in messages][-4:] == antes[-4:], "lo reciente queda entero"
    assert messages[2]["content"] == antes[2], "un mensaje corto no se toca"


def test_what_the_person_wrote_is_never_trimmed():
    messages = [
        {"role": "system", "content": "s"},
        {"role": "user", "content": "t" * 9_000},
        {"role": "assistant", "content": "a" * 9_000},
        {"role": "user", "content": "u" * 9_000},
        *_talking([100, 100])[2:],
    ]
    fit(messages, budget=10)

    assert messages[1]["content"] == "t" * 9_000 and messages[3]["content"] == "u" * 9_000
    assert TRIMMED in messages[2]["content"]


def test_what_was_written_goes_before_what_was_said():
    messages = [
        {"role": "system", "content": "s"},
        {"role": "user", "content": "la tarea"},
        {"role": "assistant", "content": "Plan: " + "p" * 2_000},
        {"role": "user", "content": "seguí"},
        *_write(0, "a.py"),
        *_write(1, "b.py"),
        *_write(2, "c.py"),
    ]
    fit(messages, estimate_tokens(messages) - 800)

    assert messages[2]["content"] == "Plan: " + "p" * 2_000, "alcanzaba con lo escrito, que está en disco"
    assert _arguments(messages)[0]["content"].startswith(TRIMMED)


def test_a_long_path_is_never_trimmed():
    largo = "src/" + "carpeta/" * 60 + "a.py"
    messages = _writing(largo, "b.py", "c.py", "d.py")
    fit(messages, budget=10)

    assert _arguments(messages)[0]["path"] == largo


def test_an_edit_does_not_make_the_earlier_edit_obsolete():
    def edit(n: int) -> list[dict]:
        arguments = json.dumps({"path": "a.py", "old": f"{n}" * 1_500, "new": f"{n}" * 1_500})
        call = {"id": f"e{n}", "type": "function", "function": {"name": "file_edit", "arguments": arguments}}
        return [
            {"role": "assistant", "content": "", "tool_calls": [call]},
            {"role": "tool", "tool_call_id": f"e{n}", "name": "file_edit", "content": "ok"},
        ]

    messages = [
        {"role": "system", "content": "s"},
        {"role": "user", "content": "la tarea"},
        *_write(0, "b.py"),
        *edit(1),
        *edit(2),
    ]
    fit(messages, estimate_tokens(messages) - 700)

    args = _arguments(messages)
    assert args[0]["content"].startswith(TRIMMED), "lo viejo va primero"
    assert args[1]["old"] == "1" * 1_500, "dos ediciones seguidas no son dos versiones del archivo"
