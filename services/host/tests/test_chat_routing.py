"""Chat routing: the escalation policy decides local / admit / ask / cloud."""

from __future__ import annotations

import json


def test_chat_confident_answers_locally(client, monkeypatch):
    # Sin el host-rs vivo de la máquina: su módulo viaja delante de la pregunta y el eco del
    # stub lo repetía (un «no se» del texto lo volvía dudoso).
    from daimon_host import chat_pipeline

    monkeypatch.setattr(chat_pipeline, "_fetch_tool_knowledge", lambda _q: (None, None))
    resp = client.post(
        "/v1/chat/completions",
        json={"messages": [{"role": "user", "content": "hola daimon"}]},
    ).json()
    assert resp["choices"][0]["finish_reason"] == "stop"
    assert "eco: hola daimon" in resp["choices"][0]["message"]["content"]
    assert resp["daimon"]["source"] == "local"


def _screenshot_request(**extra):
    return {
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": "¿qué ves en la pantalla?"},
                    {
                        "type": "image_url",
                        "image_url": {"url": "data:image/png;base64,aGVsbG8="},
                    },
                ],
            }
        ],
        **extra,
    }


def test_chat_with_a_screenshot_does_not_422(client):
    """OAIMessage.content era `str` a secas: cualquier turno con imagen (lo que
    manda el composer de "compartir pantalla" al adjuntar una captura) daba 422
    antes de llegar al routing, sin importar qué modelo estuviera seleccionado.

    Quién ve la imagen lo decide la Vista de Modelos, no el modo del chat: con la
    vista en local (el default), la imagen se queda en la máquina aunque el chat
    esté en nube. Antes este test afirmaba que "en modo nube la imagen la ve la
    nube"; eso mandaba capturas a un proveedor que nadie había elegido para ver.
    El camino con la vista en nube está en `test_vision_route.py`.
    """
    resp = client.post("/v1/chat/completions", json=_screenshot_request(routing_mode="cloud"))
    assert resp.status_code == 200
    body = resp.json()
    assert body["daimon"]["source"] == "local"
    assert "[cloud]" not in body["choices"][0]["message"]["content"]


def test_chat_with_a_screenshot_in_local_only_mode_gets_the_honest_note(client):
    """Sin cloud disponible (modo local-only explícito), el modelo local no
    puede ver la imagen -- así que en vez de perderla en silencio, le agrega
    una nota honesta pidiéndole que se lo diga al usuario."""
    resp = client.post(
        "/v1/chat/completions",
        json=_screenshot_request(routing_mode="local"),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["daimon"]["source"] == "local"
    reply = body["choices"][0]["message"]["content"]
    assert "qué ves en la pantalla" in reply
    assert "no puede verla" in reply


def test_streaming_chat_emits_advanced_phase_metadata(client):
    with client.stream(
        "POST",
        "/v1/chat/completions",
        json={
            "model": "daimon-x",
            "local_model": "daimon-x",
            "cloud_model": "cloud-big",
            "routing_mode": "local",
            "stream": True,
            "messages": [{"role": "user", "content": "hola daimon"}],
        },
    ) as resp:
        assert resp.status_code == 200
        raw = "".join(resp.iter_text())

    events = []
    for line in raw.splitlines():
        if not line.startswith("data: ") or line == "data: [DONE]":
            continue
        events.append(json.loads(line.removeprefix("data: ")))

    phases = [event.get("daimon", {}).get("phase") for event in events if event.get("daimon", {}).get("phase")]

    assert phases[:3] == ["routing", "local_thinking", "quality_gate"]
    assert phases[-1] == "complete"
    complete = next(event["daimon"] for event in events if event.get("daimon", {}).get("phase") == "complete")
    assert complete["requested_local_model"] == "daimon-x"
    assert complete["requested_cloud_model"] == "cloud-big"
    assert events[-1]["choices"][0]["finish_reason"] == "stop"


def test_chat_unsure_under_local_only_admits(client):
    client.put("/v1/policy", json={"mode": "local_only"})
    resp = client.post(
        "/v1/chat/completions",
        json={"messages": [{"role": "user", "content": "no sé esto"}]},
    ).json()
    assert resp["choices"][0]["finish_reason"] == "admit_unsure"
    assert resp["daimon"]["action"] == "admit_unsure"


def test_chat_unsure_under_ask_asks_user(client):
    client.put("/v1/policy", json={"mode": "ask"})
    resp = client.post(
        "/v1/chat/completions",
        json={"messages": [{"role": "user", "content": "idk help"}]},
    ).json()
    assert resp["choices"][0]["finish_reason"] == "ask_user"


def test_a_client_that_still_asks_for_hybrid_is_served_locally(client):
    """El modo híbrido se retiró: aunque el local dude, no sale a la nube."""
    client.put("/v1/policy", json={"mode": "hybrid"})
    resp = client.post(
        "/v1/chat/completions",
        json={
            "routing_mode": "hybrid",
            "messages": [{"role": "user", "content": "i don't know"}],
        },
    ).json()
    assert resp["daimon"]["policy_mode"] == "local_only"
    assert resp["daimon"]["source"] != "cloud"
    assert "fallback_reason" not in resp["daimon"]


def test_request_routing_mode_cloud_overrides_persisted_local_policy(client):
    client.put("/v1/policy", json={"mode": "local_only"})
    resp = client.post(
        "/v1/chat/completions",
        json={
            "routing_mode": "cloud",
            "messages": [{"role": "user", "content": "respondé con cloud"}],
        },
    ).json()

    assert resp["daimon"]["policy_mode"] == "cloud_always"
    assert resp["daimon"]["requested_routing_mode"] == "cloud"
    assert resp["daimon"]["source"] == "cloud"
    assert resp["model"] == "cloud-big"


def test_streaming_cloud_mode_emits_cloud_phases(client):
    with client.stream(
        "POST",
        "/v1/chat/completions",
        json={
            "model": "daimon-x",
            "cloud_model": "cloud-big",
            "routing_mode": "cloud",
            "stream": True,
            "messages": [{"role": "user", "content": "respondé desde la nube"}],
        },
    ) as resp:
        raw = "".join(resp.iter_text())

    events = [
        json.loads(line.removeprefix("data: "))
        for line in raw.splitlines()
        if line.startswith("data: ") and line != "data: [DONE]"
    ]
    phases = [event.get("daimon", {}).get("phase") for event in events if event.get("daimon", {}).get("phase")]

    assert "cloud_escalating" in phases
    assert "cloud_thinking" in phases
    complete = next(event["daimon"] for event in events if event.get("daimon", {}).get("phase") == "complete")
    assert complete["source"] == "cloud"


def test_chat_error_threshold_counts_as_stuck(client):
    """Tres errores seguidos = trabado: en ask se le pregunta al usuario."""
    client.put("/v1/policy", json={"mode": "ask", "error_threshold": 3})
    resp = client.post(
        "/v1/chat/completions",
        json={
            "messages": [{"role": "user", "content": "seguí intentando"}],
            "error_count": 3,
        },
    ).json()
    assert resp["choices"][0]["finish_reason"] == "ask_user"
