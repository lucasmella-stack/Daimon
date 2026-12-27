"""Tests for the intent router's JSON parsing + fallback (no LLM call)."""

from __future__ import annotations

from daimon_host.intent_router import _parse


def test_parse_browser() -> None:
    r = _parse('{"intent":"browser","goal":"buscá el precio en tienda.com"}')
    assert r["intent"] == "browser" and "precio" in r["goal"]


def test_parse_fenced_or_prefixed() -> None:
    r = _parse('Claro:\n```json\n{"intent":"code","goal":"corré los tests"}\n```')
    assert r["intent"] == "code" and r["goal"] == "corré los tests"


def test_unknown_intent_falls_back_to_chat() -> None:
    assert _parse('{"intent":"wizardry","goal":"x"}')["intent"] == "chat"


def test_garbage_falls_back_to_chat() -> None:
    r = _parse("no hay json acá")
    assert r["intent"] == "chat" and r["goal"] == ""
