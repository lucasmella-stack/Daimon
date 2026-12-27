"""Core host endpoints: health, recommendation, escalation policy."""

from __future__ import annotations


def test_health_reports_hardware(client):
    body = client.get("/health").json()
    assert body["status"] == "ok"
    assert body["product_profile"] == "workbench"
    assert "vram_gb" in body["hardware"]
    assert body["local_backend"] == "stub"
    assert body["cloud_backend"] == "cloud-stub"
    assert body["cloud_model"] == "cloud-big"
    assert body["cloud_configured"] is True
    assert isinstance(body["memory"]["configured"], bool)
    assert "reachable" in body["memory"]
    assert body["memory"]["required"] is False


def test_recommend_returns_a_model(client):
    body = client.get("/v1/recommend").json()
    assert body["model_id"].startswith("Qwen2.5-Coder")
    assert body["spore_tier"] in {"A", "B", "C"}


def test_policy_defaults_to_local_only_and_can_be_updated(client):
    assert client.get("/v1/policy").json()["mode"] == "local_only"

    updated = client.put("/v1/policy", json={"mode": "ask", "error_threshold": 2}).json()
    assert updated["mode"] == "ask"
    assert updated["error_threshold"] == 2
    # Persisted: a fresh GET reflects the change.
    assert client.get("/v1/policy").json()["mode"] == "ask"


def test_a_client_that_still_sends_hybrid_gets_local_not_a_422(client):
    """El modo híbrido se retiró: un cliente viejo que lo mande queda en local."""
    response = client.put("/v1/policy", json={"mode": "hybrid"})
    assert response.status_code == 200
    assert response.json()["mode"] == "local_only"
