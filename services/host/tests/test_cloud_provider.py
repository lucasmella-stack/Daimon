"""Cloud provider config: presets, persistence, and per-request model overrides."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from daimon_host.backends import (
    BackendResult,
    ChatMessage,
    OpenAICompatBackend,
    StubBackend,
)
from daimon_host.server import _cloud_model_override, create_app


def test_cloud_provider_update_enables_and_persists_xiaomi(tmp_path):
    cfg = tmp_path / "host.json"
    app = create_app(
        local_backend=StubBackend(),
        cloud_backend=None,
        config_path=cfg,
    )
    client = TestClient(app)

    body = client.put(
        "/v1/cloud",
        json={"provider": "xiaomi", "api_key": "tp-example-token-1234567890"},
    ).json()

    assert body["configured"] is True
    assert body["provider"] == "xiaomi"
    assert body["model"] == "mimo-v2.5-pro"
    assert body["key_configured"] is True
    assert client.get("/health").json()["cloud_configured"] is True

    restarted = TestClient(create_app(local_backend=StubBackend(), config_path=cfg))
    assert restarted.get("/health").json()["cloud_model"] == "mimo-v2.5-pro"


def test_cloud_provider_update_enables_and_persists_zai(tmp_path):
    cfg = tmp_path / "host.json"
    app = create_app(
        local_backend=StubBackend(),
        cloud_backend=None,
        config_path=cfg,
    )
    client = TestClient(app)

    body = client.put(
        "/v1/cloud",
        json={"provider": "zhipu", "api_key": "zai-example-token-1234567890"},
    ).json()

    assert body["configured"] is True
    assert body["provider"] == "zhipu"
    assert body["base_url"] == "https://api.z.ai/api/paas/v4"
    assert body["model"] == "glm-5.2"
    assert body["key_configured"] is True
    assert client.get("/health").json()["cloud_configured"] is True

    restarted = TestClient(create_app(local_backend=StubBackend(), config_path=cfg))
    assert restarted.get("/health").json()["cloud_model"] == "glm-5.2"


def test_cloud_status_reports_env_backend_identity_without_exposing_key(tmp_path):
    backend = OpenAICompatBackend(
        "https://api.deepseek.com/v1",
        "deepseek-v4-pro",
        api_key="secret-never-returned",
        provider_id="deepseek",
    )
    client = TestClient(
        create_app(
            local_backend=StubBackend(),
            cloud_backend=backend,
            config_path=tmp_path / "host.json",
        )
    )

    body = client.get("/v1/cloud").json()

    assert body["provider"] == "deepseek"
    assert body["base_url"] == "https://api.deepseek.com/v1"
    assert body["model"] == "deepseek-v4-pro"
    assert body["key_configured"] is True
    assert "secret-never-returned" not in str(body)


@pytest.mark.parametrize(
    ("provider", "expected_base_url", "expected_model"),
    [
        ("deepseek", "https://api.deepseek.com/v1", "deepseek-v4-pro"),
        ("openai", "https://api.openai.com/v1", "gpt-4o-mini"),
        (
            "gemini",
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-2.0-flash",
        ),
        (
            "openrouter",
            "https://openrouter.ai/api/v1",
            "meta-llama/llama-3.3-70b-instruct",
        ),
    ],
)
def test_cloud_provider_derives_url_from_key_only(tmp_path, provider, expected_base_url, expected_model):
    """Key-only setup: the user pastes a key, the host derives URL+model from the
    shared preset table — no base_url ever has to be typed."""
    cfg = tmp_path / "host.json"
    client = TestClient(create_app(local_backend=StubBackend(), config_path=cfg))

    body = client.put(
        "/v1/cloud",
        json={"provider": provider, "api_key": "sk-example-token-1234567890"},
    ).json()

    assert body["configured"] is True
    assert body["provider"] == provider
    assert body["base_url"] == expected_base_url
    assert body["model"] == expected_model


def test_cloud_escalation_uses_explicit_cloud_model_override(tmp_path):
    class CloudWithOverride:
        name = "cloud-stub"
        model_id = "default-cloud"

        def generate_for_model(self, messages: list[ChatMessage], model: str | None = None) -> BackendResult:
            resolved = model or self.model_id
            return BackendResult(content=f"[cloud:{resolved}]", model_id=resolved)

        def generate(self, messages: list[ChatMessage]) -> BackendResult:
            return self.generate_for_model(messages)

    app = create_app(
        local_backend=StubBackend(),
        cloud_backend=CloudWithOverride(),
        config_path=tmp_path / "host.json",
    )
    client = TestClient(app)
    client.put("/v1/policy", json={"mode": "cloud_always"})

    resp = client.post(
        "/v1/chat/completions",
        json={
            "model": "daimon-x",
            "local_model": "daimon-x",
            "cloud_model": "mimo-v2.5-pro",
            "routing_mode": "cloud",
            "messages": [{"role": "user", "content": "usá mimo"}],
        },
    ).json()

    assert resp["model"] == "mimo-v2.5-pro"
    assert resp["daimon"]["requested_model"] == "daimon-x"
    assert resp["daimon"]["requested_local_model"] == "daimon-x"
    assert resp["daimon"]["requested_cloud_model"] == "mimo-v2.5-pro"
    assert resp["daimon"]["resolved_model"] == "mimo-v2.5-pro"
    assert resp["choices"][0]["message"]["content"] == "[cloud:mimo-v2.5-pro]"


def test_cloud_escalation_allows_zai_model_override(tmp_path):
    class CloudWithOverride:
        name = "cloud-stub"
        model_id = "glm-5.2"

        def generate_for_model(self, messages: list[ChatMessage], model: str | None = None) -> BackendResult:
            resolved = model or self.model_id
            return BackendResult(content=f"[cloud:{resolved}]", model_id=resolved)

        def generate(self, messages: list[ChatMessage]) -> BackendResult:
            return self.generate_for_model(messages)

    app = create_app(
        local_backend=StubBackend(),
        cloud_backend=CloudWithOverride(),
        config_path=tmp_path / "host.json",
    )
    client = TestClient(app)
    client.put("/v1/policy", json={"mode": "cloud_always"})

    resp = client.post(
        "/v1/chat/completions",
        json={
            "model": "daimon-x",
            "cloud_model": "glm-4.7",
            "routing_mode": "cloud",
            "messages": [{"role": "user", "content": "usá z.ai"}],
        },
    ).json()

    assert resp["daimon"]["source"] == "cloud"
    assert resp["daimon"]["resolved_model"] == "glm-4.7"
    assert "[cloud:glm-4.7]" in resp["choices"][0]["message"]["content"]


def test_cloud_override_rejects_model_from_different_configured_provider():
    assert _cloud_model_override("glm-5.2", "xiaomi") is None
    assert _cloud_model_override("mimo-v2.5-pro", "xiaomi") == "mimo-v2.5-pro"
    assert _cloud_model_override("glm-5.2", "zhipu") == "glm-5.2"
    assert _cloud_model_override("deepseek-chat", "deepseek") == "deepseek-v4-pro"
    assert _cloud_model_override("gpt-4o", "deepseek") is None
    assert _cloud_model_override("glm-5.2", "deepseek") is None


def test_provider_aware_cloud_backend_never_receives_cross_provider_model(tmp_path):
    class DeepSeekCloud:
        name = "cloud-stub"
        model_id = "deepseek-v4-pro"
        provider_id = "deepseek"

        def generate_for_model(
            self,
            messages: list[ChatMessage],
            model: str | None = None,
            **_kwargs,
        ) -> BackendResult:
            resolved = model or self.model_id
            return BackendResult(content=f"[cloud:{resolved}]", model_id=resolved)

        def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
            return self.generate_for_model(messages)

    client = TestClient(
        create_app(
            local_backend=StubBackend(),
            cloud_backend=DeepSeekCloud(),
            config_path=tmp_path / "host.json",
        )
    )
    client.put("/v1/policy", json={"mode": "cloud_always"})

    response = client.post(
        "/v1/chat/completions",
        json={
            "model": "daimon-x",
            "cloud_model": "gpt-4o",
            "routing_mode": "cloud",
            "messages": [{"role": "user", "content": "probá el proveedor"}],
        },
    ).json()

    assert response["model"] == "deepseek-v4-pro"
    assert response["daimon"]["resolved_model"] == "deepseek-v4-pro"
    assert response["choices"][0]["message"]["content"] == "[cloud:deepseek-v4-pro]"


def test_provider_presets_endpoint_matches_presets_table(client):
    """/v1/providers/presets mirrors presets.py so the shell never drifts."""
    from daimon_host.presets import _PROVIDER_PRESETS

    body = client.get("/v1/providers/presets").json()
    assert body == {
        provider: {"base_url": preset["base_url"], "model": preset["model"]}
        for provider, preset in _PROVIDER_PRESETS.items()
    }
    # Every preset the shell falls back to locally must exist server-side.
    for provider in ("openrouter", "openai", "gemini", "deepseek", "dashscope", "xiaomi", "zhipu"):
        assert provider in body


def test_la_suscripcion_de_kimi_para_programar_tiene_su_propia_puerta_y_modelo():
    """Lucas, 29/11: usar la suscripción de Kimi desde el desplegable. No es la plataforma por uso
    (`moonshot`): otra dirección y un único modelo, `kimi-for-coding`."""
    from daimon_host.presets import _PROVIDER_PRESETS

    kimi = _PROVIDER_PRESETS["kimi-code"]
    assert kimi["base_url"] == "https://api.kimi.com/coding/v1"
    assert kimi["model"] == "kimi-for-coding"
    assert kimi["base_url"] != _PROVIDER_PRESETS["moonshot"]["base_url"]
