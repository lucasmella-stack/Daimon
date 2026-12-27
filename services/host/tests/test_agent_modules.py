"""El módulo de tool calling entra al prompt, y su ausencia nunca rompe un turno."""

from __future__ import annotations

import pytest

from daimon_host import agent_modules
from daimon_host.agent_modules import (
    DOMAINS,
    module_text,
    system_with_module,
    warm_modules,
)


@pytest.fixture(autouse=True)
def _clear_cache():
    agent_modules._cache.clear()
    yield
    agent_modules._cache.clear()


@pytest.mark.parametrize("domain", DOMAINS)
def test_every_domain_has_its_corpus(domain):
    text = module_text(domain)
    assert text, f"falta el corpus de {domain}"
    assert len(text) > 500


@pytest.mark.parametrize("domain", DOMAINS)
def test_module_goes_first_so_the_prefix_is_stable(domain):
    """El módulo va delante: es lo que permite que llama.cpp reuse su KV."""
    out = system_with_module(domain, "PROMPT-DEL-AGENTE")
    assert out.endswith("PROMPT-DEL-AGENTE")
    assert out.index(module_text(domain)) == 0


def test_each_domain_declares_only_its_own_actions():
    """Un corpus único mezclaba dominios (aparecía `back` en computer)."""
    solo = {
        "browser": ("navigate", "back"),
        "computer": ("hotkey", "type"),
        "code": ("read_file", "run"),
    }
    for domain in solo:
        text = module_text(domain)
        for other, other_verbs in solo.items():
            if other == domain:
                continue
            for verb in other_verbs:
                # puede nombrarse para decir que NO existe, nunca en una tabla de acciones
                for line in text.splitlines():
                    if line.startswith("| `") and verb in line:
                        pytest.fail(f"{domain} declara la acción {verb!r}, que es de {other}")


def test_missing_corpus_degrades_to_the_plain_prompt(monkeypatch):
    monkeypatch.setattr(agent_modules, "_CORPORA", agent_modules.Path("/no/existe"))
    assert module_text("browser") is None
    assert system_with_module("browser", "BASE") == "BASE"


def test_corpus_is_read_once(monkeypatch):
    calls = []
    real = agent_modules.Path.read_text

    def counting(self, *a, **k):
        calls.append(self)
        return real(self, *a, **k)

    monkeypatch.setattr(agent_modules.Path, "read_text", counting)
    module_text("code")
    module_text("code")
    assert len(calls) == 1


def test_warmup_never_raises_even_if_the_server_is_down():
    def boom(_messages):
        raise ConnectionError("server caído")

    warm_modules(boom, "qwen3-vl-30b")  # no debe propagar


def test_warmup_touches_every_domain():
    seen = []
    warm_modules(lambda msgs: seen.append(msgs[0]["content"][:40]), "m")
    assert len(seen) == len(DOMAINS)
