"""15/12: «conectate a …» también desde la Charla, y el encierro tapa los archivos de claves del worktree."""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import httpx
import pytest

from daimon_host.agents.sandbox import sandbox_prefix, secret_files_in
from daimon_host.backends import ChatMessage
from daimon_host.chat_pipeline import _run_matching_tool
from daimon_host.provider_connect_tool import ProviderConnector
from daimon_host.provider_connections import ProviderConnectionStore
from daimon_host.tools import ToolRegistry, connect_provider
from daimon_host.tools.connect_provider import build_connect_tool

KEY = "sk-groq-prueba-0123456789abcdef"


def _registry(
    tmp_path: Path, seen: list[httpx.Request], home: Path | None = None
) -> tuple[ToolRegistry, ProviderConnectionStore]:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.headers.get("Authorization") != f"Bearer {KEY}":
            return httpx.Response(401, json={})
        return httpx.Response(200, json={"data": [{"id": "llama-3.3-70b"}]})

    store = ProviderConnectionStore(config_path=tmp_path / "cfg" / "host.json")
    registry = ToolRegistry()
    connector = ProviderConnector(store, transport=httpx.MockTransport(handler))
    registry.register(build_connect_tool(connector, home=home or tmp_path / "casa-vacia"))
    return registry, store


class _State:
    def __init__(self, tools: ToolRegistry) -> None:
        self.tools = tools


def _turn(registry: ToolRegistry, text: str) -> tuple[list[ChatMessage], list[dict] | None]:
    return _run_matching_tool(_State(registry), [ChatMessage(role="user", content=text)])  # type: ignore[arg-type]


def test_charla_conecta_groq_con_el_archivo_y_no_le_pasa_la_clave_al_modelo(tmp_path: Path) -> None:
    key_file = tmp_path / "groq.txt"
    key_file.write_text(f"{KEY}\n", encoding="utf-8")
    seen: list[httpx.Request] = []
    registry, store = _registry(tmp_path, seen)

    messages, trace = _turn(registry, f"conectate a Groq con la clave que está en {key_file}.")

    assert trace and trace[0]["ok"] and trace[0]["result"]["ok"], trace
    assert str(seen[0].url) == "https://api.groq.com/openai/v1/models"
    (saved,) = store.list()
    assert store.api_key(saved["id"]) == KEY
    system = messages[0]
    assert system.role == "system" and "Conecté" in system.content
    assert KEY not in system.content and KEY not in str(trace)


def test_charla_sin_ruta_explica_y_no_guarda(tmp_path: Path) -> None:
    registry, store = _registry(tmp_path, [])

    messages, trace = _turn(registry, "conectate a AI/ML API")

    assert trace and not trace[0]["result"]["ok"]
    assert "falta la ruta" in messages[0].content
    assert store.list() == []


def test_charla_sin_ruta_busca_el_archivo_por_nombre_en_la_carpeta_que_dice(tmp_path: Path) -> None:
    # 16/12: «revisa documentos, está en un archivo de texto» y no dio la ruta.
    home = tmp_path / "home"
    (home / "Documentos").mkdir(parents=True)
    (home / "Documentos" / "apikeygroqdaimon.txt").write_text(f"{KEY}\n", encoding="utf-8")
    (home / "Documentos" / "otra-cosa.txt").write_text("nada", encoding="utf-8")
    seen: list[httpx.Request] = []
    registry, store = _registry(tmp_path, seen, home=home)

    messages, trace = _turn(
        registry,
        "revisa el archivo donde esta la api de groq y conectate! revisa documentos esta en un archivo de texto",
    )

    assert trace and trace[0]["result"]["ok"], trace
    (saved,) = store.list()
    assert store.api_key(saved["id"]) == KEY
    assert KEY not in messages[0].content


def test_charla_sin_ruta_con_dos_candidatos_pregunta_cual(tmp_path: Path) -> None:
    home = tmp_path / "home"
    (home / "Documentos").mkdir(parents=True)
    (home / "Descargas").mkdir()
    (home / "Documentos" / "groq-viejo.txt").write_text("x", encoding="utf-8")
    (home / "Descargas" / "clave-groq.txt").write_text("y", encoding="utf-8")
    registry, store = _registry(tmp_path, [], home=home)

    messages, trace = _turn(registry, "conectate a groq")

    assert trace and not trace[0]["result"]["ok"]
    assert "groq-viejo.txt" in messages[0].content and "clave-groq.txt" in messages[0].content
    assert store.list() == []


@pytest.mark.parametrize(
    "text",
    ["¿cómo se conecta el bluetooth?", "contame qué es Groq", "la conexión anda lenta", "conectá el parlante"],
)
def test_charla_normal_no_dispara_la_conexion(tmp_path: Path, text: str) -> None:
    seen: list[httpx.Request] = []
    registry, store = _registry(tmp_path, seen)

    messages, trace = _turn(registry, text)

    assert trace is None and seen == [] and store.list() == []
    assert len(messages) == 1


def test_secret_files_in_encuentra_claves_y_saltea_dependencias(tmp_path: Path) -> None:
    (tmp_path / ".env").write_text("X=1")
    (tmp_path / "app").mkdir()
    (tmp_path / "app" / "apikey.txt").write_text("k")
    (tmp_path / "app" / "main.py").write_text("print(1)")
    (tmp_path / ".env.example").write_text("X=")
    (tmp_path / "node_modules" / "pkg").mkdir(parents=True)
    (tmp_path / "node_modules" / "pkg" / ".env").write_text("dep")

    found = {p.relative_to(tmp_path).as_posix() for p in secret_files_in(tmp_path)}

    assert found == {".env", "app/apikey.txt"}


@pytest.mark.skipif(sys.platform != "linux" or shutil.which("bwrap") is None, reason="sin bubblewrap")
def test_codigo_del_agente_dentro_del_encierro_no_lee_el_env_del_worktree(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "required")
    work = tmp_path / "work"
    work.mkdir()
    (work / ".env").write_text("TOKEN=secreto-del-proyecto\n")
    (work / "datos.txt").write_text("visible\n")
    script = "print(open('.env').read() + '|' + open('datos.txt').read())"

    prefix = sandbox_prefix(work, allow_writes=True)
    out = subprocess.run([*prefix, sys.executable, "-c", script], capture_output=True, text=True, timeout=30)

    assert out.returncode == 0, out.stderr
    assert "secreto-del-proyecto" not in out.stdout
    assert "visible" in out.stdout
    # Afuera del encierro el archivo sigue intacto.
    assert (work / ".env").read_text() == "TOKEN=secreto-del-proyecto\n"


def test_el_host_registra_la_herramienta_en_la_charla(tmp_path: Path) -> None:
    from daimon_host.server import _build_state
    from daimon_host.tools.connect_provider import NAME

    state = _build_state(
        local_backend=None,
        cloud_backend=None,
        vision_captioner=None,
        config_path=tmp_path / "host.json",
        tool_registry=ToolRegistry(),
        rag_engine=None,
    )

    assert state.tools.get(NAME) is not None


def test_al_conectar_dice_una_frase_corta_sin_codigo_ni_lista(tmp_path: Path) -> None:
    # 16/12, Lucas: la respuesta salía apelotonada con el id interno y diez modelos crudos.
    key_file = tmp_path / "groq.txt"
    key_file.write_text(f"{KEY}\n", encoding="utf-8")
    registry, store = _registry(tmp_path, [])

    messages, _trace = _turn(registry, f"conectate a Groq con la clave que está en {key_file}.")

    (saved,) = store.list()
    said = messages[0].content
    assert saved["id"] not in said and "llama-3.3-70b" not in said
    assert "1 modelo" in said and "Cerebro → Modelos" in said


def test_charla_busca_la_clave_en_la_carpeta_aunque_su_nombre_este_en_ingles(tmp_path: Path) -> None:
    # Un sistema en inglés, o cualquier Windows: en el disco la carpeta es `Documents`.
    home = tmp_path / "home"
    (home / "Documents").mkdir(parents=True)
    (home / "Documents" / "apikeygroq.txt").write_text(f"{KEY}\n", encoding="utf-8")
    registry, store = _registry(tmp_path, [], home=home)

    _messages, trace = _turn(registry, "conectate a groq, la clave está en documentos en un archivo de texto")

    assert trace and trace[0]["result"]["ok"], trace
    (saved,) = store.list()
    assert store.api_key(saved["id"]) == KEY


def test_charla_en_windows_lee_la_ruta_con_disco_y_espacios(tmp_path: Path, monkeypatch) -> None:
    key_file = tmp_path / "María José" / "clave groq.txt"
    key_file.parent.mkdir()
    key_file.write_text(f"{KEY}\n", encoding="utf-8")
    monkeypatch.setattr(connect_provider, "is_windows", lambda: True)
    monkeypatch.setattr(connect_provider, "windows_path", lambda text: key_file if "C:\\" in text else None)
    registry, store = _registry(tmp_path, [])

    _messages, trace = _turn(registry, r"conectate a groq con C:\Users\María José\clave groq.txt")
    assert trace and trace[0]["result"]["ok"], trace
    (saved,) = store.list()
    assert store.api_key(saved["id"]) == KEY

    messages, _trace = _turn(registry, "conectate a groq")
    assert r"C:\Users\vos\clave.txt" in messages[0].content
