"""El modelo local de chat lo sirve llama-server u Ollama, nunca los dos.

Los lanzadores eligen el proveedor (entorno, después lo último elegido en el
selector, después `local-model.env`), no arrancan llama-server cuando toca
Ollama y comprueban contra Ollama que el modelo esté. Ver
«local-provider-ollama».

Sólo se ejecutan funciones de lectura del lanzador contra un Ollama falso: nada
de esto arranca ni para procesos reales.
"""

from __future__ import annotations

import json
import os
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
LAUNCHER = ROOT / "scripts" / "daimon"
PS1 = ROOT / "scripts" / "daimon.ps1"


def _funciones(*nombres: str) -> str:
    bash = LAUNCHER.read_text(encoding="utf-8")
    return "\n".join(
        bash[bash.index(f"{nombre}() {{") : bash.index("\n}\n", bash.index(f"{nombre}() {{")) + 3]
        for nombre in nombres
    )


def _bash(repo: Path, llamada: str, env: dict[str, str] | None = None) -> str:
    funciones = _funciones(
        "env_value", "scoped_env", "local_config_value", "resolve_llm_provider",
        "resolve_ollama_model", "ollama_url", "ollama_port", "ollama_loaded", "ollama_ready",
    )
    script = f'REPO="{repo}"; ENV_FILE="{repo}/services/host/.env"\n{funciones}\n{llamada}\n'
    limpio = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    return subprocess.run(
        ["bash", "-c", script], env={**limpio, **(env or {})}, capture_output=True, text=True, timeout=30
    ).stdout.strip()


def _runtime(repo: Path, nombre: str, contenido: str) -> None:
    (repo / ".daimon-runtime").mkdir(exist_ok=True)
    (repo / ".daimon-runtime" / nombre).write_text(contenido, encoding="utf-8")


def test_sin_configuracion_es_llama_server(tmp_path: Path) -> None:
    assert _bash(tmp_path, "resolve_llm_provider") == "llama-server"


def test_lo_elegido_en_el_selector_gana_a_local_model_env(tmp_path: Path) -> None:
    _runtime(tmp_path, "local-model.env", "DAIMON_LLM_PROVIDER=llama-server\n")
    _runtime(tmp_path, "local-selection.env", "DAIMON_LLM_PROVIDER=ollama\nDAIMON_OLLAMA_MODEL=gemma4:e2b\n")
    assert _bash(tmp_path, "resolve_llm_provider") == "ollama"
    assert _bash(tmp_path, "resolve_ollama_model") == "gemma4:e2b"


def test_el_entorno_gana_a_los_archivos(tmp_path: Path) -> None:
    _runtime(tmp_path, "local-selection.env", "DAIMON_LLM_PROVIDER=ollama\n")
    assert _bash(tmp_path, "resolve_llm_provider", {"DAIMON_LLM_PROVIDER": "llama-server"}) == "llama-server"


def test_un_proveedor_desconocido_cae_a_llama_server(tmp_path: Path) -> None:
    assert _bash(tmp_path, "resolve_llm_provider", {"DAIMON_LLM_PROVIDER": "vllm"}) == "llama-server"


@pytest.fixture()
def ollama_falso():
    """Lo justo de Ollama 0.40.13: versión, tags instalados y lo cargado."""

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            cuerpos = {
                "/api/version": {"version": "0.40.13"},
                "/api/tags": {"models": [{"name": "gemma4:e2b"}, {"name": "qwen3-coder-30b:latest"}]},
                "/api/ps": {"models": [{"name": "gemma4:e2b"}]},
            }
            cuerpo = json.dumps(cuerpos.get(self.path, {})).encode()
            self.send_response(200 if self.path in cuerpos else 404)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(cuerpo)

        def log_message(self, *args):
            pass

    servidor = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    hilo = threading.Thread(target=servidor.serve_forever, daemon=True)
    hilo.start()
    yield f"http://127.0.0.1:{servidor.server_port}"
    servidor.shutdown()


def test_ollama_listo_con_el_modelo_instalado(tmp_path: Path, ollama_falso: str) -> None:
    salida = _bash(tmp_path, "ollama_ready", {"DAIMON_OLLAMA_URL": ollama_falso, "DAIMON_OLLAMA_MODEL": "gemma4:e2b"})
    assert "Ollama 0.40.13" in salida and "con gemma4:e2b" in salida


def test_un_tag_sin_version_se_busca_como_latest(tmp_path: Path, ollama_falso: str) -> None:
    salida = _bash(tmp_path, "ollama_ready", {"DAIMON_OLLAMA_URL": ollama_falso, "DAIMON_OLLAMA_MODEL": "qwen3-coder-30b"})
    assert "con qwen3-coder-30b:latest" in salida


def test_un_modelo_que_falta_dice_como_bajarlo(tmp_path: Path, ollama_falso: str) -> None:
    salida = _bash(tmp_path, "ollama_ready", {"DAIMON_OLLAMA_URL": ollama_falso, "DAIMON_OLLAMA_MODEL": "phi4-mini:3.8b"})
    assert "ollama pull phi4-mini:3.8b" in salida


def test_ollama_caido_lo_dice(tmp_path: Path) -> None:
    salida = _bash(tmp_path, "ollama_ready", {"DAIMON_OLLAMA_URL": "http://127.0.0.1:9", "DAIMON_OLLAMA_MODEL": "x"})
    assert "no responde" in salida


def test_lo_cargado_en_ollama_se_lee_sin_python(tmp_path: Path, ollama_falso: str) -> None:
    assert _bash(tmp_path, "ollama_loaded", {"DAIMON_OLLAMA_URL": ollama_falso}) == "gemma4:e2b"
    assert _bash(tmp_path, "ollama_port", {"DAIMON_OLLAMA_URL": ollama_falso}) == ollama_falso.rsplit(":", 1)[1]


def test_con_ollama_no_se_arranca_llama_server_ni_se_mata_nada() -> None:
    bash = LAUNCHER.read_text(encoding="utf-8")
    bloque = bash[bash.index('if [ "$svc" = llm ] && [ "$(resolve_llm_provider)" = ollama ]; then'):]
    bloque = bloque[: bloque.index("\n  fi\n")]
    assert "return 2" in bloque and "ollama_ready" in bloque
    assert "kill" not in bloque  # `up` avisa; parar es `down` (o el cambio del selector)
    assert "start-llm" not in bloque


def test_los_dos_lanzadores_tienen_la_misma_rama_de_proveedor() -> None:
    bash = LAUNCHER.read_text(encoding="utf-8")
    ps1 = PS1.read_text(encoding="utf-8")
    for pieza in ("local-selection.env", "DAIMON_LLM_PROVIDER", "DAIMON_OLLAMA_MODEL", "DAIMON_OLLAMA_URL",
                  "/api/version", "/api/tags", "/api/ps", "keep_alive", "ollama pull", "/v1/models"):
        assert pieza in bash, f"falta {pieza} en scripts/daimon"
        assert pieza in ps1, f"falta {pieza} en scripts/daimon.ps1"
    # Antes de arrancar llama-server se vacía Ollama, en los dos.
    assert 'if [ "$svc" = llm ]; then\n    ollama_unload_all' in bash
    assert 'if ($Svc -eq "llm") { Invoke-OllamaUnloadAll }' in ps1
    # host-rs sigue el modelo activo por la puerta cruda del host, en los dos.
    assert 'DAIMON_LLM_MODEL="${DAIMON_LLM_URL_MODEL:-local}"' in bash
    assert '$vars["DAIMON_LLM_MODEL"] = "local"' in ps1
