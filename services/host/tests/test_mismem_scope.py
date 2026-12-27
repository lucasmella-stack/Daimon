"""Guardar en un ámbito distinto al del cliente: lo que usan los bots."""

from __future__ import annotations

from daimon_host.mismem_client import MisMemClient


def _client(calls: list[dict]) -> MisMemClient:
    client = MisMemClient(url="http://mem.test/mcp", auth="Basic x")
    client._tool_call = lambda name, arguments: calls.append({"name": name, **arguments}) or {}  # type: ignore[method-assign]
    return client


def test_sin_ambito_guarda_en_el_del_cliente():
    calls: list[dict] = []
    _client(calls).remember("título", "contenido")
    assert [(c["name"], c["scope"]) for c in calls] == [("mem_save", "daimon")]


def test_con_ambito_guarda_en_ese():
    calls: list[dict] = []
    _client(calls).remember("título", "contenido", scope="daimon/bot/bot_1")
    assert [c["scope"] for c in calls] == ["daimon/bot/bot_1"]


def test_un_ambito_vacio_no_pisa_el_del_cliente():
    calls: list[dict] = []
    _client(calls).remember("título", "contenido", scope="  ")
    assert [c["scope"] for c in calls] == ["daimon"]


def test_el_guardado_en_segundo_plano_respeta_el_ambito(monkeypatch):
    calls: list[dict] = []
    client = _client(calls)

    class Inline:
        def __init__(self, target, args=(), kwargs=None, daemon=None):
            self._run = lambda: target(*args, **(kwargs or {}))

        def start(self) -> None:
            self._run()

    monkeypatch.setattr("daimon_host.mismem_client.threading.Thread", Inline)
    client.remember_async("título", "contenido", scope="daimon/bot/bot_1")
    assert [c["scope"] for c in calls] == ["daimon/bot/bot_1"]
