"""Un pedido con `remember: false` no se guarda en misMEM.

Lo mandan la ayuda («Preguntarle a Daimon»), el resumen del perfil y la ayuda del teléfono:
preguntas sobre la app, no sobre la persona. Antes, «¿para qué sirve el botón Git?» y su
respuesta quedaban en la memoria como si fueran un dato de ella.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from daimon_host import chat_pipeline as cp
from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.server import create_app

# La pregunta tal como la arma `helpQuestion` (packages/core/src/help.ts).
HELP_QUESTION = (
    'En la app Daimon, la persona señaló un botón llamado "Git", en la sección Editor. '
    'Alrededor dice: "Resumen Terminal Cambios Navegador Carpeta Git". Explicale para qué sirve y cómo se usa.'
)
HELP_REPLY = (
    "Abre el panel de Git: ves los cambios de la carpeta de la sesión, la rama y el historial, "
    "y podés hacer commits sin salir del Editor."
)


class _Fixed:
    def __init__(self, name: str, model_id: str) -> None:
        self.name = name
        self.model_id = model_id

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        return BackendResult(content=HELP_REPLY, model_id=self.model_id, confidence=0.9)


@pytest.fixture()
def host(isolated_user_config, tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    saved: list[tuple[str, str]] = []
    monkeypatch.setattr(cp._MISMEM, "recall_hits", lambda _q, **_kw: [])
    monkeypatch.setattr(cp._MISMEM, "remember_async", lambda title, content, **_kw: saved.append((title, content)))
    client = TestClient(
        create_app(local_backend=_Fixed("el local", "qwen3-vl"), cloud_backend=_Fixed("la nube", "deepseek-flash"))
    )
    return client, saved


def _ask(client: TestClient, **extra) -> None:
    response = client.post(
        "/v1/chat/completions",
        json={"model": "x", "routing_mode": "local", "messages": [{"role": "user", "content": HELP_QUESTION}], **extra},
    )
    assert response.status_code == 200, response.text


def test_la_pregunta_de_la_ayuda_pasa_el_filtro_de_memoria():
    """Sin esto el test de abajo pasaría de casualidad: el filtro solo no la para."""
    assert cp.should_remember(HELP_QUESTION, HELP_REPLY) is True


def test_un_turno_que_pide_no_recordar_no_se_guarda_en_mismem(host):
    client, saved = host

    _ask(client, knowledge=False, remember=False)

    assert saved == []


def test_apagar_el_conocimiento_no_apaga_la_memoria(host):
    """`knowledge: false` es el brazo base del A/B: si dejara de guardar, los brazos divergirían."""
    client, saved = host

    _ask(client, knowledge=False)

    assert len(saved) == 1


def test_un_turno_normal_se_sigue_guardando(host):
    client, saved = host

    _ask(client)

    assert len(saved) == 1
