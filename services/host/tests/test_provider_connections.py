"""Multi-provider registry: durability, secrecy, migration and probes."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.backends import StubBackend
from daimon_host.config import CloudConfig, HostConfig
from daimon_host.provider_connections import ProviderConnectionStore, ProviderGateway
from daimon_host.routes.provider_connections_routes import (
    build_provider_connections_router,
)
from daimon_host.server import create_app


def _store(tmp_path: Path) -> ProviderConnectionStore:
    return ProviderConnectionStore(config_path=tmp_path / "host.json")


def _create(store: ProviderConnectionStore, *, api_key: str = "secret-value-123") -> dict:
    return store.create(
        provider="deepseek",
        label="Trabajo",
        base_url=None,
        default_model=None,
        api_key=api_key,
    )


def test_store_is_durable_and_never_serializes_secret_publicly(tmp_path):
    store = _store(tmp_path)
    created = _create(store)

    assert created["provider"] == "deepseek"
    assert created["api_key_configured"] is True
    assert "secret-value-123" not in json.dumps(created)
    assert "secret" not in json.dumps(store.list()).lower()

    metadata = tmp_path / "provider-connections.json"
    secrets = tmp_path / "provider-connection-secrets.json"
    assert "secret-value-123" not in metadata.read_text(encoding="utf-8")
    assert "secret-value-123" in secrets.read_text(encoding="utf-8")
    assert (secrets.stat().st_mode & 0o777) == 0o600
    assert (metadata.stat().st_mode & 0o777) == 0o600

    restarted = _store(tmp_path)
    assert restarted.list() == store.list()
    assert restarted.api_key(created["id"]) == "secret-value-123"


def test_store_supports_multiple_accounts_and_custom_compatible_endpoints(tmp_path):
    store = _store(tmp_path)
    first = _create(store, api_key="account-one")
    second = _create(store, api_key="account-two")
    custom = store.create(
        provider="my-company",
        label="Gateway interno",
        base_url="https://llm.example.test/openai/v1",
        default_model="company-model",
        api_key=None,
    )

    assert len(store.list()) == 3
    assert first["id"] != second["id"]
    assert custom["protocol"] == "openai_compatible"
    assert custom["api_key_configured"] is False


@pytest.mark.parametrize(
    "base_url",
    [
        "file:///etc/passwd",
        "https://user:password@example.test/v1",
        "https://example.test/v1?api_key=leak",
        "not-a-url",
    ],
)
def test_store_rejects_unsafe_base_urls_without_echoing_them(tmp_path, base_url):
    store = _store(tmp_path)
    with pytest.raises(ValueError, match="base_url must be") as exc:
        store.create(
            provider="custom",
            label="Bad",
            base_url=base_url,
            default_model="model",
            api_key="private",
        )
    assert base_url not in str(exc.value)


def test_delete_removes_metadata_and_credential(tmp_path):
    store = _store(tmp_path)
    created = _create(store)
    assert store.delete(created["id"]) is True
    assert store.delete(created["id"]) is False
    assert store.list() == []
    assert store.api_key(created["id"]) is None
    assert "secret-value-123" not in (tmp_path / "provider-connection-secrets.json").read_text(encoding="utf-8")


def test_active_connection_is_durable_and_materializes_private_runtime_config(tmp_path):
    store = _store(tmp_path)
    first = _create(store, api_key="account-one")
    second = _create(store, api_key="account-two")

    cloud = store.activate(second["id"])

    assert cloud.provider == "deepseek"
    assert cloud.api_key == "account-two"
    restarted = _store(tmp_path)
    listed = restarted.list()
    assert next(item for item in listed if item["id"] == second["id"])["active"] is True
    assert next(item for item in listed if item["id"] == first["id"])["active"] is False
    assert "account-two" not in json.dumps(listed)


def test_deleted_legacy_connection_is_not_recreated_by_next_migration(tmp_path):
    legacy = CloudConfig(
        provider="deepseek",
        base_url="https://api.deepseek.com/v1",
        model="deepseek-v4-pro",
        api_key="legacy-key",
    )
    store = _store(tmp_path)
    assert store.migrate(legacy, {}) == 1
    assert store.delete(store.list()[0]["id"]) is True

    restarted = _store(tmp_path)
    assert restarted.migrate(legacy, {}) == 0
    assert restarted.list() == []
    assert "legacy-key" not in (tmp_path / "provider-connection-secrets.json").read_text(encoding="utf-8")


def test_migration_copies_legacy_and_all_official_environment_keys_once(tmp_path):
    store = _store(tmp_path)
    legacy = CloudConfig(
        provider="deepseek",
        base_url="https://api.deepseek.com/v1",
        model="deepseek-v4-pro",
        api_key="legacy-deepseek-key",
    )
    environ = {
        "DAIMON_CLOUD_PROVIDER": "deepseek",
        "DAIMON_CLOUD_BASE_URL": "https://api.deepseek.com/v1",
        "DAIMON_CLOUD_MODEL": "deepseek-v4-pro",
        "DAIMON_CLOUD_API_KEY": "same-connection-other-source",
        "DEEPSEEK_API_KEY": "official-deepseek-key",
        "ZHIPU_API_KEY": "zhipu-key",
        "XIAOMI_API_KEY": "xiaomi-key",
    }

    assert store.migrate(legacy, environ) == 3
    assert store.migrate(legacy, environ) == 0
    connections = store.list()
    assert {item["provider"] for item in connections} == {"deepseek", "zhipu", "xiaomi"}
    assert len(connections) == 3
    deepseek = next(item for item in connections if item["provider"] == "deepseek")
    assert deepseek["legacy_active"] is True
    # Existing legacy credential wins; migrations never churn a configured key.
    assert store.api_key(deepseek["id"]) == "legacy-deepseek-key"
    assert "legacy-deepseek-key" not in json.dumps(connections)


def test_migration_accepts_provider_aliases(tmp_path):
    store = _store(tmp_path)
    legacy = CloudConfig(
        provider="glm",
        base_url="https://api.z.ai/api/paas/v4",
        model="glm-5.2",
        api_key="glm-key",
    )
    assert store.migrate(legacy, {}) == 1
    assert store.list()[0]["provider"] == "zhipu"


def test_model_catalog_is_per_connection_and_persists(tmp_path):
    store = _store(tmp_path)
    created = _create(store)

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url == "https://api.deepseek.com/v1/models"
        assert request.headers["Authorization"] == "Bearer secret-value-123"
        return httpx.Response(
            200,
            json={"data": [{"id": "deepseek-v4-pro"}, {"id": "deepseek-v4-flash"}]},
        )

    result = ProviderGateway(store, transport=httpx.MockTransport(handler)).models(created["id"])
    assert result["ok"] is True
    assert result["status"] == "available"
    assert result["models"] == ["deepseek-v4-pro", "deepseek-v4-flash"]
    assert _store(tmp_path).list()[0]["model_count"] == 2
    metadata = (tmp_path / "provider-connections.json").read_text(encoding="utf-8")
    assert "deepseek-v4-flash" in metadata
    assert "secret-value-123" not in metadata


def test_model_catalog_accepts_a_bare_list(tmp_path):
    """Together contesta `GET /models` con la lista suelta, sin `data`."""
    store = _store(tmp_path)
    created = store.create(
        provider="together", label=None, base_url=None, default_model=None, api_key="secret-value-123"
    )

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url == "https://api.together.xyz/v1/models"
        return httpx.Response(200, json=[{"id": "meta-llama/Llama-3.3-70B-Instruct-Turbo"}, {"id": "Qwen/Qwen3-235B"}])

    result = ProviderGateway(store, transport=httpx.MockTransport(handler)).models(created["id"])

    assert result["ok"] is True
    assert result["models"] == ["meta-llama/Llama-3.3-70B-Instruct-Turbo", "Qwen/Qwen3-235B"]


def test_every_provider_tile_of_the_shell_connects_with_just_a_key(tmp_path):
    """Cada cajita de Modelos (salvo Personalizado) tiene su endpoint y modelo en el host.

    Son dos copias de la misma lista (catálogo del core, que usan el shell y el
    teléfono, y presets del host): si se ofrece un proveedor sin preset,
    "Conectar" falla pidiendo un modelo.
    """
    import re

    from daimon_host.presets import _PROVIDER_PRESETS

    catalog = Path(__file__).parents[3] / "packages/core/src/providers.ts"
    block = catalog.read_text(encoding="utf-8").split("API_PROVIDERS", 1)[1].split("];", 1)[0]
    ids = [found for found in re.findall(r'id: "([a-z0-9_-]+)"', block) if found != "custom"]

    assert len(ids) >= 18
    assert [found for found in ids if found not in _PROVIDER_PRESETS] == []
    store = _store(tmp_path)
    for provider in ids:
        created = store.create(provider=provider, label=None, base_url=None, default_model=None, api_key="k" * 24)
        assert created["base_url"].startswith("https://")
        assert created["default_model"]


def test_invalid_catalog_keeps_last_good_models(tmp_path):
    store = _store(tmp_path)
    created = _create(store)
    store.update_catalog(created["id"], ["known-model"])
    transport = httpx.MockTransport(lambda _request: httpx.Response(200, json={"wrong": []}))

    result = ProviderGateway(store, transport=transport).models(created["id"])

    assert result["ok"] is False
    assert result["status"] == "provider_error"
    assert result["models"] == ["known-model"]


@pytest.mark.parametrize(
    ("status_code", "body", "expected"),
    [
        (401, '{"error":"invalid key"}', "auth_error"),
        (403, '{"error":"forbidden"}', "auth_error"),
        (
            403,
            '{"error":"organization disabled subscription access"}',
            "organization_blocked",
        ),
        (402, '{"error":"insufficient_balance"}', "insufficient_balance"),
        (
            429,
            '{"error":"Insufficient balance or no resource package. Please recharge."}',
            "insufficient_balance",
        ),
        (429, '{"error":"too many requests"}', "rate_limited"),
        (400, '{"error":"model not found"}', "model_unavailable"),
        (500, '{"error":"broken"}', "provider_error"),
    ],
)
def test_probe_normalizes_provider_failures_without_returning_body_or_key(tmp_path, status_code, body, expected):
    store = _store(tmp_path)
    created = _create(store)

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        return httpx.Response(status_code, text=body)

    result = ProviderGateway(store, transport=httpx.MockTransport(handler)).probe(created["id"])
    serialized = json.dumps(result)
    assert result["ok"] is False
    assert result["status"] == expected
    assert body not in serialized
    assert "secret-value-123" not in serialized
    assert _store(tmp_path).list()[0]["last_probe"]["status"] == expected


def test_probe_reports_ready_and_sends_provider_specific_token_parameter(tmp_path):
    store = _store(tmp_path)
    created = store.create(
        provider="xiaomi",
        label=None,
        base_url=None,
        default_model=None,
        api_key="mimo-private",
    )

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        assert payload["max_completion_tokens"] == 8
        assert "max_tokens" not in payload
        return httpx.Response(200, json={"model": "mimo-v2.5-pro", "choices": [{}]})

    result = ProviderGateway(store, transport=httpx.MockTransport(handler)).probe(created["id"])
    assert result["ok"] is True
    assert result["status"] == "available"
    assert result["served_model"] == "mimo-v2.5-pro"


def test_probe_normalizes_timeout(tmp_path):
    store = _store(tmp_path)
    created = _create(store)

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("private upstream detail", request=request)

    result = ProviderGateway(store, transport=httpx.MockTransport(handler)).probe(created["id"])
    assert result["status"] == "timeout"
    assert "private upstream detail" not in json.dumps(result)


def _router_client(tmp_path: Path, transport: httpx.BaseTransport | None = None) -> TestClient:
    app = FastAPI()
    app.include_router(
        build_provider_connections_router(
            config_path=tmp_path / "host.json",
            legacy_config=HostConfig(),
            transport=transport,
        )
    )
    return TestClient(app)


def test_connection_api_create_list_delete_never_returns_secret(tmp_path):
    client = _router_client(tmp_path)
    created_response = client.post(
        "/v1/provider-connections",
        json={"provider": "zhipu", "label": "GLM personal", "api_key": "zhipu-secret"},
    )
    assert created_response.status_code == 201
    created = created_response.json()
    listed = client.get("/v1/provider-connections").json()
    assert created["provider"] == "zhipu"
    assert listed["connections"][0]["id"] == created["id"]
    assert "zhipu-secret" not in created_response.text
    assert "zhipu-secret" not in json.dumps(listed)

    deleted = client.delete(f"/v1/provider-connections/{created['id']}")
    assert deleted.status_code == 204
    assert client.get("/v1/provider-connections").json() == {"connections": []}
    assert client.delete(f"/v1/provider-connections/{created['id']}").status_code == 404


def test_connection_api_models_probe_and_missing_ids(tmp_path):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return httpx.Response(200, json={"data": [{"id": "model-a"}]})
        return httpx.Response(200, json={"model": "model-a", "choices": [{}]})

    client = _router_client(tmp_path, httpx.MockTransport(handler))
    connection_id = client.post(
        "/v1/provider-connections",
        json={
            "provider": "custom",
            "base_url": "https://provider.test/v1",
            "default_model": "model-a",
        },
    ).json()["id"]
    assert client.get(f"/v1/provider-connections/{connection_id}/models").json()["models"] == ["model-a"]
    assert client.post(f"/v1/provider-connections/{connection_id}/probe").json()["ok"] is True
    assert client.get("/v1/provider-connections/missing/models").status_code == 404
    assert client.post("/v1/provider-connections/missing/probe").status_code == 404


def test_connection_api_can_hot_activate_a_registered_provider(tmp_path):
    activated: list[CloudConfig] = []
    app = FastAPI()
    app.include_router(
        build_provider_connections_router(
            config_path=tmp_path / "host.json",
            legacy_config=HostConfig(),
            on_activate=activated.append,
        )
    )
    client = TestClient(app)
    connection = client.post(
        "/v1/provider-connections",
        json={"provider": "zhipu", "api_key": "private-zhipu"},
    ).json()

    response = client.post(f"/v1/provider-connections/{connection['id']}/activate")

    assert response.status_code == 200
    assert response.json()["active"] is True
    assert activated[-1].provider == "zhipu"
    assert activated[-1].api_key == "private-zhipu"
    assert "private-zhipu" not in response.text


def test_create_app_mounts_registry_for_cloud_profiles(tmp_path, monkeypatch):
    for key in (
        "DAIMON_CLOUD_BASE_URL",
        "DAIMON_CLOUD_MODEL",
        "DAIMON_CLOUD_API_KEY",
        "DEEPSEEK_API_KEY",
        "ZHIPU_API_KEY",
        "XIAOMI_API_KEY",
        "DASHSCOPE_API_KEY",
        "OPENAI_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
    ):
        monkeypatch.delenv(key, raising=False)
    app = create_app(
        local_backend=StubBackend(),
        cloud_backend=None,
        config_path=tmp_path / "host.json",
    )
    assert TestClient(app).get("/v1/provider-connections").status_code == 200

    full = create_app(
        local_backend=StubBackend(),
        cloud_backend=None,
        config_path=tmp_path / "full-host.json",
        profile="full",
    )
    assert TestClient(full).get("/v1/provider-connections").status_code == 200


def test_create_app_migrates_legacy_cloud_without_changing_legacy_endpoint(tmp_path):
    host_path = tmp_path / "host.json"
    host_path.write_text(
        json.dumps(
            {
                "cloud": {
                    "provider": "deepseek",
                    "base_url": "https://api.deepseek.com/v1",
                    "model": "deepseek-v4-pro",
                    "api_key": "legacy-key",
                }
            }
        ),
        encoding="utf-8",
    )
    client = TestClient(create_app(local_backend=StubBackend(), config_path=host_path))

    legacy = client.get("/v1/cloud")
    connections = client.get("/v1/provider-connections")
    assert legacy.status_code == 200
    assert legacy.json()["provider"] == "deepseek"
    assert legacy.json()["model"] == "deepseek-v4-pro"
    assert connections.json()["connections"][0]["legacy_active"] is True
    assert "legacy-key" not in legacy.text
    assert "legacy-key" not in connections.text


def test_el_esfuerzo_de_un_puesto_se_guarda_por_la_api_y_viaja_con_las_etiquetas(tmp_path):
    client = _router_client(tmp_path)
    assert client.get("/v1/provider-connections/tags").json()["efforts"] == {"arquitecto": None, "peon": None}

    saved = client.put("/v1/provider-connections/tags/arquitecto/effort", json={"variant": "high"})
    assert saved.status_code == 200 and saved.json()["efforts"] == {"arquitecto": "high", "peon": None}
    assert client.get("/v1/provider-connections/tags").json()["efforts"]["arquitecto"] == "high"

    cleared = client.put("/v1/provider-connections/tags/arquitecto/effort", json={"variant": None})
    assert cleared.json()["efforts"]["arquitecto"] is None
    assert client.put("/v1/provider-connections/tags/sensei/effort", json={"variant": "high"}).status_code == 404
    assert client.put("/v1/provider-connections/tags/peon/effort", json={"variant": "NO VALE"}).status_code == 422


def test_the_free_models_of_a_connection_are_remembered_with_its_catalog(tmp_path):
    """8/12: los gratis de OpenRouter se ofrecen desde su conexión aunque la nube activa sea otra."""
    store = _store(tmp_path)
    created = _create(store)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "data": [
                    {
                        "id": "a/pago",
                        "pricing": {"prompt": "0.000001", "completion": "0.000002"},
                        "supported_parameters": ["tools"],
                    },
                    {
                        "id": "b/gratis:free",
                        "pricing": {"prompt": "0", "completion": "0"},
                        "supported_parameters": ["tools"],
                    },
                    {
                        "id": "c/sin-herramientas:free",
                        "pricing": {"prompt": "0", "completion": "0"},
                        "supported_parameters": [],
                    },
                ]
            },
        )

    ProviderGateway(store, transport=httpx.MockTransport(handler)).models(created["id"])

    again = _store(tmp_path)
    assert again.get(created["id"]).free_models == ["b/gratis:free"]
    assert again.list()[0]["free_models"] == ["b/gratis:free"]


def test_a_catalog_without_prices_clears_the_free_models_it_had(tmp_path):
    store = _store(tmp_path)
    created = _create(store)
    store.update_catalog(created["id"], ["x:free"], free=["x:free"])

    store.update_catalog(created["id"], ["x:free"])

    assert store.get(created["id"]).free_models == []


def _openrouter_with(tmp_path, free: list[str], provider: str = "openrouter"):
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    created = store.create(provider=provider, label="or", base_url=None, default_model=None, api_key="k")
    store.update_catalog(created["id"], [*free, "a/pago"], free=free)
    return store.get(created["id"])


def test_a_free_model_is_relayed_by_other_concrete_free_models(tmp_path):
    """Con el límite alcanzado, OpenRouter pasa al siguiente de la lista: siempre otro gratis.

    El enrutador `openrouter/free` NO va en la lista: con él adentro OpenRouter reparte
    y el modelo elegido no contesta nunca (9/12/2026: 0 de 9 pedidos, contra 3 de 3 sin él).
    """
    from daimon_host.provider_connections import free_relay

    connection = _openrouter_with(
        tmp_path,
        ["~alias/latest:free", "b/gratis:free", "openrouter/free", "c/otro:free", "d/otro:free", "e/otro:free"],
    )

    assert free_relay(connection, "b/gratis:free") == {"models": ["b/gratis:free", "c/otro:free", "d/otro:free"]}
    assert free_relay(connection, "d/otro:free") == {"models": ["d/otro:free", "b/gratis:free", "c/otro:free"]}


def test_only_a_free_model_with_another_free_model_gets_a_relay(tmp_path):
    from daimon_host.provider_connections import free_relay

    connection = _openrouter_with(tmp_path, ["b/gratis:free", "c/otro:free", "openrouter/free"])
    alone = _openrouter_with(tmp_path / "otro", ["b/gratis:free", "openrouter/free"])

    assert free_relay(connection, "a/pago") is None
    assert free_relay(connection, "openrouter/free") is None
    assert free_relay(connection, None) is None
    assert free_relay(alone, "b/gratis:free") is None


def test_another_provider_never_gets_the_openrouter_field(tmp_path):
    from daimon_host.provider_connections import free_relay

    connection = _openrouter_with(tmp_path, ["b/gratis:free", "c/otro:free"], provider="zhipu")

    assert free_relay(connection, "b/gratis:free") is None
