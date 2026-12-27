"""La lista de Nube sale de la API del proveedor, no de una tabla escrita a mano."""

from __future__ import annotations

import httpx
import pytest
from fastapi.testclient import TestClient

from daimon_host import cloud_models, reasoning_variants
from daimon_host.backends import StubBackend
from daimon_host.backends.cloud import OpenAICompatBackend
from daimon_host.escalation import _cloud_model_override
from daimon_host.server import create_app


@pytest.fixture(autouse=True)
def _fresh_cache(monkeypatch):
    # El nombre de models.dev sale del caché de la máquina: cada prueba dice cuál ve.
    monkeypatch.setattr(reasoning_variants, "_load_catalog", dict)
    cloud_models.clear_cache()
    yield
    cloud_models.clear_cache()


def _deepseek(capture: list[dict] | None = None) -> OpenAICompatBackend:
    def post(url, headers, payload):
        if capture is not None:
            capture.append(payload)
        return {"model": payload["model"], "choices": [{"message": {"content": "ok"}}], "usage": {}}

    return OpenAICompatBackend(
        "https://api.deepseek.test/v1", "deepseek-v4-pro", api_key="sk-test", provider_id="deepseek", post_fn=post
    )


def _answers(models: list[str]):
    seen: list[tuple[str, dict]] = []

    def fetch(url, headers):
        seen.append((url, headers))
        return {"object": "list", "data": [{"id": m, "object": "model"} for m in models]}

    return fetch, seen


def test_the_list_comes_from_the_provider_api_with_its_key():
    fetch, seen = _answers(["deepseek-flash", "deepseek-v4-pro"])

    listed = cloud_models.provider_models(_deepseek(), fetch=fetch)

    assert listed == {
        "provider": "deepseek",
        "models": ["deepseek-flash", "deepseek-v4-pro"],
        "source": "provider",
        "names": {},
    }
    assert seen == [("https://api.deepseek.test/v1/models", {"Authorization": "Bearer sk-test"})]


def test_it_asks_once_an_hour_not_every_time():
    fetch, seen = _answers(["deepseek-flash"])
    cloud_models.provider_models(_deepseek(), fetch=fetch)

    again = cloud_models.provider_models(_deepseek(), fetch=fetch)

    assert again["source"] == "cache"
    assert len(seen) == 1


def test_without_an_answer_it_says_the_list_is_the_known_one():
    def offline(url, headers):
        raise httpx.ConnectError("sin red")

    listed = cloud_models.provider_models(_deepseek(), fetch=offline)

    assert listed["source"] == "preset"
    assert "deepseek-v4-pro" in listed["models"]


def test_a_provider_that_does_not_answer_is_not_asked_again_for_a_minute():
    calls = []

    def offline(url, headers):
        calls.append(url)
        raise httpx.ConnectError("sin red")

    cloud_models.provider_models(_deepseek(), fetch=offline)
    again = cloud_models.provider_models(_deepseek(), fetch=offline)

    assert again["source"] == "preset"
    assert len(calls) == 1


def test_things_that_are_not_chat_models_are_left_out():
    fetch, _ = _answers(["gpt-5", "text-embedding-3-large", "tts-1", "whisper-1", "dall-e-3"])

    listed = cloud_models.provider_models(_deepseek(), fetch=fetch)

    assert listed["models"] == ["gpt-5"]


def test_a_model_the_provider_listed_can_be_chosen_even_if_the_table_does_not_know_it(monkeypatch):
    fetch, _ = _answers(["deepseek-v9-nuevo", "deepseek-v4-pro"])
    monkeypatch.setattr(cloud_models, "_default_fetch", fetch)
    backend = _deepseek()

    assert _cloud_model_override("deepseek-v9-nuevo", "deepseek", backend) == "deepseek-v9-nuevo"
    # Sin backend no hay a quién preguntar; y lo que el proveedor no lista, no vale.
    assert _cloud_model_override("deepseek-v9-nuevo", "deepseek") is None
    assert _cloud_model_override("inventado-9000", "deepseek", backend) is None
    # El backend es de otro proveedor que el pedido: no cuenta.
    assert _cloud_model_override("deepseek-v9-nuevo", "zhipu", backend) is None


def test_the_fallback_table_does_not_offer_the_retired_deepseek_id():
    # El alias lo resuelve si alguien lo tiene guardado, pero no se ofrece para elegir.
    from daimon_host.presets import _CLOUD_PROVIDER_MODEL_IDS

    assert "deepseek-v4-flash" not in _CLOUD_PROVIDER_MODEL_IDS["deepseek"]
    assert "deepseek-flash" in _CLOUD_PROVIDER_MODEL_IDS["deepseek"]


def test_the_retired_deepseek_flash_id_resolves_to_the_current_one():
    # DeepSeek retiró `deepseek-v4-flash` (10/9/2026): quien lo tenga guardado cae en V4.1 Flash.
    assert _cloud_model_override("deepseek-v4-flash", "deepseek") == "deepseek-flash"
    assert _cloud_model_override("deepseek-flash", "deepseek") == "deepseek-flash"


def test_after_a_host_restart_the_list_is_asked_for_in_the_moment(monkeypatch):
    """Sin lista guardada, el modelo elegido no cae en silencio al de por defecto."""
    fetch, seen = _answers(["deepseek-v9-nuevo"])
    monkeypatch.setattr(cloud_models, "_default_fetch", fetch)
    cloud_models.clear_cache()

    assert _cloud_model_override("deepseek-v9-nuevo", "deepseek", _deepseek()) == "deepseek-v9-nuevo"
    assert len(seen) == 1


def test_the_same_provider_on_another_endpoint_has_its_own_list():
    fetch_a, _ = _answers(["deepseek-flash"])
    fetch_b, _ = _answers(["otro-modelo"])
    proxy = OpenAICompatBackend(
        "https://proxy.test/v1", "x", api_key="k", provider_id="deepseek", post_fn=lambda *a: {}
    )

    cloud_models.provider_models(_deepseek(), fetch=fetch_a)
    listed = cloud_models.provider_models(proxy, fetch=fetch_b)

    assert listed["models"] == ["otro-modelo"]


def test_endpoint_and_chat_use_the_listed_model(monkeypatch):
    fetch, _ = _answers(["deepseek-flash", "deepseek-v4-pro"])
    monkeypatch.setattr(cloud_models, "_default_fetch", fetch)
    capture: list[dict] = []
    client = TestClient(create_app(local_backend=StubBackend(), cloud_backend=_deepseek(capture)))

    listed = client.get("/v1/cloud/models").json()
    reply = client.post(
        "/v1/chat/completions",
        json={
            "model": "deepseek-flash",
            "cloud_model": "deepseek-flash",
            "routing_mode": "cloud",
            "messages": [{"role": "user", "content": "hola"}],
        },
    )

    assert listed["models"] == ["deepseek-flash", "deepseek-v4-pro"]
    assert reply.status_code == 200
    assert capture[-1]["model"] == "deepseek-flash"


def _named(models: dict[str, str | None]):
    def fetch(url, headers):
        return {"data": [{"id": m, "name": n} if n else {"id": m} for m, n in models.items()]}

    return fetch


def _models_dev(monkeypatch, names: dict[str, str]) -> None:
    catalog = {"deepseek": {"models": {m: {"name": n} for m, n in names.items()}}}
    monkeypatch.setattr(reasoning_variants, "_load_catalog", lambda: catalog)


def test_the_full_name_refines_the_one_the_provider_publishes(monkeypatch):
    _models_dev(monkeypatch, {"deepseek-flash": "DeepSeek V4.1 Flash 1017"})

    listed = cloud_models.provider_models(_deepseek(), fetch=_named({"deepseek-flash": "DeepSeek-V4.1-Flash"}))

    assert listed["names"] == {"deepseek-flash": "DeepSeek V4.1 Flash 1017"}


def test_a_stale_catalog_never_beats_what_the_provider_says(monkeypatch):
    _models_dev(monkeypatch, {"deepseek-flash": "DeepSeek V4 Flash"})

    listed = cloud_models.provider_models(_deepseek(), fetch=_named({"deepseek-flash": "DeepSeek-V4.1-Flash"}))

    assert listed["names"] == {"deepseek-flash": "DeepSeek-V4.1-Flash"}


def test_without_a_provider_name_it_falls_back_to_the_catalog(monkeypatch):
    _models_dev(monkeypatch, {"deepseek-v4-pro": "DeepSeek V4 Pro"})

    listed = cloud_models.provider_models(_deepseek(), fetch=_named({"deepseek-v4-pro": None, "deepseek-x": None}))

    assert listed["names"] == {"deepseek-v4-pro": "DeepSeek V4 Pro"}


def test_the_names_survive_the_cache():
    fetch = _named({"deepseek-flash": "DeepSeek-V4.1-Flash"})
    cloud_models.provider_models(_deepseek(), fetch=fetch)

    again = cloud_models.provider_models(_deepseek(), fetch=fetch)

    assert again["source"] == "cache"
    assert again["names"] == {"deepseek-flash": "DeepSeek-V4.1-Flash"}


def test_activating_a_connection_asks_the_provider_again(tmp_path, monkeypatch):
    monkeypatch.setenv("APPDATA", str(tmp_path))
    fetch, _ = _answers(["deepseek-flash"])
    monkeypatch.setattr(cloud_models, "_default_fetch", fetch)
    cloud_models.provider_models(_deepseek(), fetch=fetch)
    assert cloud_models.provider_models(_deepseek(), fetch=fetch)["source"] == "cache"
    client = TestClient(create_app(local_backend=StubBackend()))
    created = client.post("/v1/provider-connections", json={"provider": "deepseek", "api_key": "sk-prueba-otra"}).json()

    client.post(f"/v1/provider-connections/{created['id']}/activate")

    assert cloud_models.provider_models(_deepseek(), fetch=fetch)["source"] == "provider"


# Gratis (8/12): OpenRouter publica el precio de cada modelo en su `/models`. Los de precio cero
# rotan rápido (15 ese día), así que se leen de ahí en vez de escribirlos a mano.


def _openrouter() -> OpenAICompatBackend:
    return OpenAICompatBackend(
        "https://openrouter.test/api/v1",
        "openrouter/free",
        api_key="sk-or-test",
        provider_id="openrouter",
        post_fn=lambda url, headers, payload: {},
    )


def _priced(
    model: str, prompt: str, completion: str, *, tools: bool = True, output: tuple[str, ...] = ("text",)
) -> dict:
    return {
        "id": model,
        "pricing": {"prompt": prompt, "completion": completion},
        "supported_parameters": ["max_tokens", *(["tools"] if tools else [])],
        "architecture": {"output_modalities": list(output)},
    }


def _catalog(*items: dict):
    return lambda url, headers: {"data": list(items)}


def test_the_models_that_cost_nothing_are_told_apart():
    fetch = _catalog(
        _priced("nvidia/nemotron:free", "0", "0"),
        _priced("deepseek/deepseek-flash", "0.0000002", "0.0000008"),
        _priced("openrouter/free", "0", "0"),
    )

    listed = cloud_models.provider_models(_openrouter(), fetch=fetch)

    assert listed["free"] == ["nvidia/nemotron:free", "openrouter/free"]
    assert listed["models"] == ["nvidia/nemotron:free", "deepseek/deepseek-flash", "openrouter/free"]


def test_a_model_free_to_read_but_paid_to_write_is_not_free():
    fetch = _catalog(_priced("a/medias", "0", "0.000001"), _priced("b/gratis:free", "0", "0"))

    assert cloud_models.provider_models(_openrouter(), fetch=fetch)["free"] == ["b/gratis:free"]


def test_a_free_model_that_cannot_call_tools_or_does_not_write_text_is_not_offered_as_free():
    """El agente necesita herramientas, y `lyria` (música) cuesta cero pero no conversa."""
    fetch = _catalog(
        _priced("x/sin-herramientas:free", "0", "0", tools=False),
        _priced("google/lyria", "0", "0", output=("audio",)),
        _priced("y/sirve:free", "0", "0"),
    )

    assert cloud_models.provider_models(_openrouter(), fetch=fetch)["free"] == ["y/sirve:free"]


def test_the_free_list_is_remembered_with_the_rest():
    cloud_models.provider_models(_openrouter(), fetch=_catalog(_priced("y/sirve:free", "0", "0")))

    def caido(url, headers):
        raise httpx.ConnectError("sin red")

    again = cloud_models.provider_models(_openrouter(), fetch=caido)

    assert again["source"] == "cache" and again["free"] == ["y/sirve:free"]


def test_a_provider_that_does_not_publish_prices_has_no_free_list():
    fetch, _ = _answers(["deepseek-flash"])

    assert "free" not in cloud_models.provider_models(_deepseek(), fetch=fetch)


def test_a_model_of_another_provider_is_not_sent_to_a_custom_one(monkeypatch):
    """18/12: con SubQ conectado como «custom» y «deepseek-flash» elegido en el chat, el pedido
    salía a SubQ con ese nombre y respondía 404: el acompañante quedaba sin respuesta."""
    subq = OpenAICompatBackend(
        "https://api.subq.test/v1",
        "subq-savant-1.4",
        api_key="sk-test",
        provider_id="custom",
        post_fn=lambda url, headers, payload: {},
    )
    monkeypatch.setattr(
        cloud_models, "provider_models", lambda backend, **_: {"models": ["subq-savant-1.4", "subq-snap-1"]}
    )

    assert _cloud_model_override("deepseek-flash", "custom", subq) is None
    assert _cloud_model_override("subq-snap-1", "custom", subq) == "subq-snap-1"
