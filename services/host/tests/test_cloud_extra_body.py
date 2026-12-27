"""extra_body por proveedor llega al payload del POST (fix de los 27s de GLM)."""

from daimon_host.backends.base import ChatMessage
from daimon_host.backends.cloud import OpenAICompatBackend
from daimon_host.config import CloudConfig
from daimon_host.provider_config import _cloud_backend_from_config, _cloud_config_from_update
from daimon_host.schemas import CloudProviderUpdate


def test_extra_body_is_merged_into_payload():
    captured = {}

    def fake_post(url, headers, payload):
        captured.update(payload)
        return {"choices": [{"message": {"content": "ok"}}], "usage": {}}

    backend = OpenAICompatBackend(
        "https://api.z.ai/api/coding/paas/v4",
        "glm-5-turbo",
        extra_body={"thinking": {"type": "disabled"}},
        post_fn=fake_post,
    )
    backend.generate([ChatMessage(role="user", content="hola")])
    assert captured["thinking"] == {"type": "disabled"}


def test_no_extra_body_leaves_payload_clean():
    captured = {}

    def fake_post(url, headers, payload):
        captured.update(payload)
        return {"choices": [{"message": {"content": "ok"}}], "usage": {}}

    OpenAICompatBackend("https://x", "m", post_fn=fake_post).generate([ChatMessage(role="user", content="hola")])
    assert "thinking" not in captured


def test_zhipu_preset_injects_thinking_disabled():
    cfg = _cloud_config_from_update(CloudProviderUpdate(provider="zhipu", api_key="k"))
    assert cfg.extra_body == {"thinking": {"type": "disabled"}}
    backend = _cloud_backend_from_config(cfg)
    assert backend.extra_body == {"thinking": {"type": "disabled"}}


def test_config_roundtrip_preserves_extra_body(tmp_path):
    from daimon_host.config import HostConfig, load_config, save_config

    cfg = HostConfig(
        cloud=CloudConfig(
            provider="zhipu",
            base_url="https://x",
            model="m",
            api_key="k",
            extra_body={"thinking": {"type": "disabled"}},
        )
    )
    path = tmp_path / "host.json"
    save_config(cfg, path)
    loaded = load_config(path)
    assert loaded.cloud.extra_body == {"thinking": {"type": "disabled"}}
