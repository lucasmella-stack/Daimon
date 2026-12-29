"""Shared fixtures for the host service tests.

The doubles themselves live in `stubs.py` so test modules can import them
directly; this file only wires the fixtures pytest injects.
"""

from __future__ import annotations

import httpx
import pytest
from fastapi.testclient import TestClient
from stubs import ENCLOSES, _CloudStub

from daimon_host.backends import StubBackend
from daimon_host.server import create_app


@pytest.fixture(autouse=True)
def isolated_user_config(tmp_path, monkeypatch):
    """Ningún test escribe la configuración real de la máquina.

    `create_app()` sin `config_path` caía en `default_config_path()`, que es el
    `~/.config/daimon/host.json` de verdad, y de ahí salen también
    `provider-connections.json` y sus secretos. Un `PUT /v1/policy` en un test
    reescribía la política de Lucas, y un test que no fijaba modo heredaba la
    que hubiera dejado otro test u otra sesión (26/9/2026: flaky en
    test_chat_resilience). Lo mismo con la base de cuentas y los datos del
    navegador. Todo apunta a una carpeta temporal por test.
    """
    # host-rs tampoco es el de la máquina: el chat le pregunta en cada turno (módulos, reloj), y con
    # el de verdad levantado un test contestaba según lo que hubiera corriendo. Puerto 9: nadie escucha.
    monkeypatch.setenv("DAIMON_HOST_RS_URL", "http://127.0.0.1:9")
    # Lo que el host deja en `.daimon-runtime/` del repo tampoco es de un test: cada corrida de la
    # suite armaba tres entornos de Python de verdad en `test-envs/` (7,6 MB cada uno) y nadie los
    # borraba. El 29/11/2026 había 98, 744 MB. Lo mismo, en chico, con los registros de compilación.
    monkeypatch.setattr("daimon_host.agents.verify_env.DAIMON_RUNTIME", tmp_path / "daimon-runtime")
    monkeypatch.setattr(
        "daimon_host.routes.spores_routes.COMPILE_LOGS_DIR", tmp_path / "daimon-runtime" / "compile-logs"
    )
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "localappdata"))
    monkeypatch.setenv("DAIMON_AUTH_DB", str(tmp_path / "auth.sqlite3"))
    monkeypatch.setenv("DAIMON_DATA_DIR", str(tmp_path / "data"))
    # La configuración de Claude Code de la persona tampoco: de ahí se copia la entrada de misMEM
    # (con su clave) para lanzar el programa, y un test no tiene por qué leerla ni dejar una copia.
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "claude-config"))
    # Los sentidos de Modelos: sin esto, un test que mandara una imagen leía el
    # `.daimon-runtime/senses.json` real (y un PUT lo escribiría), y el estado
    # del oído salía de `~/models` y del `whisper.env` de la máquina.
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    monkeypatch.setenv("DAIMON_WHISPER_CONFIG", str(tmp_path / "whisper.env"))
    monkeypatch.setenv("DAIMON_WHISPER_DIR", str(tmp_path / "whisper"))
    # El índice de awesome de la máquina registraría una herramienta más en cada app.
    monkeypatch.setenv("DAIMON_AWESOME_DB", str(tmp_path / "awesome.db"))
    # Los extractos de los machetes llamarían al sidecar de embeddings real y guardarían vectores
    # en ~/.cache: apagados, el chat pega el machete entero como siempre. test_docs_cache los prende.
    monkeypatch.setenv("DAIMON_DOCS_EXCERPT", "0")
    monkeypatch.setenv("DAIMON_DOCS_CACHE_DIR", str(tmp_path / "docs-cache"))
    # Con bubblewrap instalado y sin permiso para encerrar (Ubuntu 24.04 de fábrica) ningún comando corre: las pruebas
    # que no son del encierro van sin él, como en una máquina que no lo tiene. Las que sí se saltean (`needs_bwrap`).
    if not ENCLOSES:
        monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "off")
    # Sin red en los tests: el catálogo de models.dev no se baja.
    monkeypatch.setenv("DAIMON_MODELS_DEV_REFRESH", "0")
    # Ni la lista de modelos del proveedor: sin esto, un modelo que la tabla no
    # conoce salía a preguntarle a la API de verdad (cloud_models.is_listed).
    from daimon_host import cloud_models, usar_modelo

    # Si la máquina que corre los tests tiene un modelo bajado tampoco cuenta: acá, siempre hay uno.
    monkeypatch.setattr(usar_modelo, "has_local_model", lambda: True)

    def no_network(url, headers):
        raise httpx.ConnectError(f"sin red en los tests: {url}")

    monkeypatch.setattr(cloud_models, "_default_fetch", no_network)
    cloud_models.clear_cache()


@pytest.fixture(autouse=True)
def fast_engine(tmp_path, monkeypatch):
    """Un motor que lee rápido, tenga o no placa la máquina que corre los tests."""
    from daimon_host import reading_speed

    monkeypatch.setattr(reading_speed, "speeds_file", lambda: tmp_path / "lectura.json")
    monkeypatch.setattr(reading_speed, "_card_gb", lambda: 8.0)
    reading_speed.forget()


@pytest.fixture(autouse=True)
def isolated_agent_kernel(tmp_path, monkeypatch):
    """Every app created by a test gets isolated durable Workbench stores."""
    monkeypatch.setenv("DAIMON_AGENT_KERNEL_DB", str(tmp_path / "agent-kernel.db"))
    monkeypatch.setenv("DAIMON_BOTS_DB", str(tmp_path / "bots.db"))
    monkeypatch.setenv("DAIMON_CHATS_DB", str(tmp_path / "chats.db"))
    monkeypatch.setenv("DAIMON_PHONE_DB", str(tmp_path / "phone.db"))
    monkeypatch.delenv("DAIMON_PHONE_DOOR", raising=False)
    monkeypatch.setenv("DAIMON_AGENT_WORKER_ENABLED", "0")
    # Ningún test le pide al modelo local de la máquina que diga el pensamiento en castellano.
    monkeypatch.setenv("DAIMON_THOUGHT_VOICE", "0")
    monkeypatch.setenv("DAIMON_PROJECTS_DB", str(tmp_path / "projects.db"))
    monkeypatch.setenv("DAIMON_PROJECTS_DATA_DIR", str(tmp_path / "project-sources"))
    monkeypatch.setenv("DAIMON_MONKEYGRAB_DATA_DIR", str(tmp_path / "monkeygrab"))


@pytest.fixture
def client(tmp_path, monkeypatch):
    """A host with a stub local backend and a stub cloud.

    El peer simulado es el default de TestClient — ``("testclient", 50000)`` —
    que NO es loopback: estos tests ejercitan el contrato de la key tal como lo
    ve un cliente remoto (tailnet/LAN). Para el camino local está
    ``loopback_client``.
    """
    cfg = tmp_path / "host.json"
    # Aislado de la máquina: sin esto el host leía la Vista real de quien corre los
    # tests (`.daimon-runtime/senses.json`) y le hablaba al captioner vivo en :8002.
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    app = create_app(
        local_backend=StubBackend(),
        cloud_backend=_CloudStub(),
        config_path=cfg,
        vision_captioner=None,
    )
    return TestClient(app)


@pytest.fixture
def loopback_client(tmp_path):
    """Como ``client``, pero con peer 127.0.0.1 — el socket que ve el server
    cuando conecta la app de escritorio o un curl en esta máquina."""
    cfg = tmp_path / "host.json"
    app = create_app(
        local_backend=StubBackend(),
        cloud_backend=_CloudStub(),
        config_path=cfg,
    )
    # `base_url` local: el `Host` por defecto de TestClient ("testserver") no es
    # un nombre de esta máquina, y la exención de loopback ahora lo mira.
    return TestClient(app, base_url="http://127.0.0.1:8082", client=("127.0.0.1", 40000))
