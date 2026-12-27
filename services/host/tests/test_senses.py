"""El oído de Modelos: qué modelo de Whisper hay, cuál anda, instalar y cambiar."""

from __future__ import annotations

import threading
import time
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host import senses
from daimon_host.routes.senses_routes import build_senses_router


@pytest.fixture()
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_WHISPER_DIR", str(tmp_path / "whisper"))
    monkeypatch.setenv("DAIMON_WHISPER_CONFIG", str(tmp_path / "whisper.env"))
    (tmp_path / "whisper").mkdir()
    (tmp_path / "whisper" / "ggml-small.bin").write_bytes(b"small")
    return tmp_path


def _wait(check, seconds=3.0):
    limit = time.monotonic() + seconds
    while time.monotonic() < limit:
        if check():
            return
        time.sleep(0.01)
    raise AssertionError("no pasó a tiempo")


def _model(state, model_id):
    return next(m for m in state["models"] if m["id"] == model_id)


def _fake_proc(tmp_path: Path, argv: list[str]) -> Path:
    proc = tmp_path / "proc"
    (proc / "4242").mkdir(parents=True)
    (proc / "4242" / "cmdline").write_bytes(b"\0".join(a.encode() for a in argv) + b"\0")
    (proc / "self").mkdir()
    return proc


def test_running_model_is_read_from_the_live_process(tmp_path):
    proc = _fake_proc(tmp_path, ["/x/bin/whisper-server", "-m", "/m/ggml-medium.bin", "--port", "8001"])
    assert senses.running_model(proc) == "medium"


def test_running_model_ignores_other_processes_and_unknown_files(tmp_path):
    # Otro programa con `-m ggml-small.bin` no es el oído; y un modelo que no conocemos no se inventa.
    assert senses.running_model(_fake_proc(tmp_path / "a", ["/bin/cat", "-m", "/m/ggml-small.bin"])) is None
    assert senses.running_model(_fake_proc(tmp_path / "b", ["whisper-server", "-m", "/m/raro.bin"])) is None
    assert senses.running_model(tmp_path / "no-existe") is None


def test_state_tells_chosen_from_running_and_what_is_installed(home):
    manager = senses.WhisperManager(running=lambda: None)

    state = manager.state()

    # Sin whisper.env el elegido es el de siempre; "andando" no se deduce de eso.
    assert state["chosen"] == "small"
    assert state["running"] is None
    assert _model(state, "small")["installed"] is True
    assert _model(state, "medium")["installed"] is False
    assert [m["id"] for m in state["models"]] == ["base", "small", "medium", "large-v3-turbo"]


def test_install_downloads_in_background_and_reports_progress(home):
    gate = threading.Event()
    seen = {}

    def fetch(url, dest, progress):
        seen["url"] = url
        progress(50, 200)
        gate.wait(3)
        dest.write_bytes(b"medium")

    manager = senses.WhisperManager(fetch=fetch, running=lambda: "small")
    manager.install("medium")

    _wait(lambda: _model(manager.state(), "medium")["download"]["percent"] == 25)
    assert _model(manager.state(), "medium")["download"]["state"] == "downloading"
    assert _model(manager.state(), "medium")["installed"] is False
    gate.set()
    _wait(lambda: _model(manager.state(), "medium")["download"]["state"] == "done")
    assert _model(manager.state(), "medium")["installed"] is True
    assert seen["url"] == "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium.bin?download=true"


def test_install_failure_is_reported_not_swallowed(home):
    def fetch(url, dest, progress):
        raise OSError("sin red")

    manager = senses.WhisperManager(fetch=fetch, running=lambda: "small")
    manager.install("base")

    _wait(lambda: _model(manager.state(), "base")["download"]["state"] == "error")
    assert _model(manager.state(), "base")["download"]["error"] == "sin red"
    assert _model(manager.state(), "base")["installed"] is False


def test_install_of_an_installed_model_does_not_download_again(home):
    calls = []
    manager = senses.WhisperManager(fetch=lambda *a: calls.append(a), running=lambda: "small")

    manager.install("small")
    time.sleep(0.05)

    assert calls == []


class _Response:
    def __init__(self, body: bytes, headers: dict[str, str]):
        self.headers = headers
        self._chunks = [body, b""]

    def read(self, _n):
        return self._chunks.pop(0)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def _serve(monkeypatch, body: bytes, *, sha: str | None, size: int | None):
    """Hugging Face: el 302 trae el sha256 y el tamaño; el cuerpo llega después."""
    monkeypatch.setattr(senses, "_expected", lambda url: (sha, size))
    monkeypatch.setattr(senses.urllib.request, "urlopen", lambda url, timeout: _Response(body, {}))


def test_fetch_installs_a_file_whose_hash_matches(home, monkeypatch):
    import hashlib

    body = b"modelo-entero"
    _serve(monkeypatch, body, sha=hashlib.sha256(body).hexdigest(), size=len(body))
    dest = home / "whisper" / "ggml-base.bin"
    seen = []

    senses._fetch("https://example.invalid/x", dest, lambda r, t: seen.append((r, t)))

    assert dest.read_bytes() == body
    assert seen[-1] == (len(body), len(body))
    assert not dest.with_suffix(".bin.part").exists()


@pytest.mark.parametrize(
    ("sha", "size", "motivo"),
    [
        ("0" * 64, 5, "no coincide"),  # el contenido no es el que publicó el repo
        (None, None, "no se pudo verificar"),  # sin hash publicado no se instala a ciegas
    ],
)
def test_fetch_refuses_a_file_it_cannot_verify(home, monkeypatch, sha, size, motivo):
    _serve(monkeypatch, b"12345", sha=sha, size=size)
    dest = home / "whisper" / "ggml-base.bin"

    with pytest.raises(OSError, match=motivo):
        senses._fetch("https://example.invalid/x", dest, lambda r, t: None)

    assert not dest.exists()
    assert not dest.with_suffix(".bin.part").exists()


def test_fetch_refuses_a_truncated_download(home, monkeypatch):
    import hashlib

    _serve(monkeypatch, b"12345", sha=hashlib.sha256(b"1234567890").hexdigest(), size=10)
    dest = home / "whisper" / "ggml-base.bin"

    with pytest.raises(OSError, match="incompleta"):
        senses._fetch("https://example.invalid/x", dest, lambda r, t: None)

    assert not dest.exists()


def test_activate_writes_the_choice_and_restarts(home):
    (home / "whisper" / "ggml-medium.bin").write_bytes(b"medium")
    restarted = threading.Event()
    manager = senses.WhisperManager(restart=restarted.set, running=lambda: "small")

    manager.activate("medium")

    assert restarted.wait(3)
    _wait(lambda: manager.state()["restarting"] is False)
    assert manager.state()["chosen"] == "medium"
    assert manager.state()["restart_error"] is None
    assert str(home / "whisper" / "ggml-medium.bin") in (home / "whisper.env").read_text()


def test_activate_reports_a_failed_restart(home):
    def restart():
        raise RuntimeError("whisper-server no arrancó")

    manager = senses.WhisperManager(restart=restart, running=lambda: None)
    manager.activate("small")

    _wait(lambda: manager.state()["restarting"] is False)
    assert manager.state()["restart_error"] == "whisper-server no arrancó"


def test_activate_refuses_a_model_that_is_not_installed(home):
    manager = senses.WhisperManager(restart=lambda: None, running=lambda: "small")

    with pytest.raises(FileNotFoundError):
        manager.activate("medium")

    assert not (home / "whisper.env").exists()


def test_routes_map_the_refusals_to_http(home):
    gate = threading.Event()
    manager = senses.WhisperManager(fetch=lambda *a: None, restart=lambda: gate.wait(3), running=lambda: "small")
    app = FastAPI()
    app.include_router(build_senses_router(manager))
    client = TestClient(app)

    assert client.get("/v1/senses/whisper").json()["running"] == "small"
    assert client.post("/v1/senses/whisper/inventado/install").status_code == 404
    assert client.put("/v1/senses/whisper", json={"model": "inventado"}).status_code == 404
    assert client.put("/v1/senses/whisper", json={"model": "medium"}).status_code == 409
    assert client.post("/v1/senses/whisper/medium/install").status_code == 202
    first = client.put("/v1/senses/whisper", json={"model": "small"})
    assert first.status_code == 200 and first.json()["restarting"] is True
    # Dos reinicios a la vez se pisan: el segundo se rechaza.
    assert client.put("/v1/senses/whisper", json={"model": "small"}).status_code == 409
    gate.set()


def test_install_route_can_activate_when_done(home):
    restarted = threading.Event()
    manager = senses.WhisperManager(
        fetch=lambda url, dest, progress: dest.write_bytes(b"m"), restart=restarted.set, running=lambda: "small"
    )
    app = FastAPI()
    app.include_router(build_senses_router(manager))
    client = TestClient(app)

    assert client.post("/v1/senses/whisper/medium/install?activate=true").status_code == 202

    assert restarted.wait(3)
    _wait(lambda: client.get("/v1/senses/whisper").json()["chosen"] == "medium")


def test_a_running_model_outside_the_table_is_not_reported_as_down(tmp_path):
    # `DAIMON_WHISPER_MODEL=/x/ggml-large-v3.bin` es un override válido del lanzador:
    # el oído anda, con un modelo que la tabla no conoce. No es "caído".
    proc = _fake_proc(tmp_path, ["whisper-server", "-m", "/m/ggml-large-v3.bin"])
    manager = senses.WhisperManager(
        running=lambda: senses.running_model(proc), running_file=lambda: senses.running_file(proc)
    )

    state = manager.state()

    assert state["running"] is None
    assert state["running_file"] == "ggml-large-v3.bin"
    assert senses.running_file(tmp_path / "no-existe") is None


def test_a_failed_write_does_not_leave_the_restart_flag_stuck(home, monkeypatch):
    (home / "whisper" / "ggml-medium.bin").write_bytes(b"medium")
    restarted = threading.Event()
    manager = senses.WhisperManager(restart=restarted.set, running=lambda: "small")
    blocked = home / "sin-permiso"
    blocked.write_text("soy un archivo, no un directorio")
    monkeypatch.setenv("DAIMON_WHISPER_CONFIG", str(blocked / "whisper.env"))

    with pytest.raises(OSError):
        manager.activate("medium")

    assert manager.state()["restarting"] is False
    # Y el siguiente intento, ya con un lugar donde escribir, funciona.
    monkeypatch.setenv("DAIMON_WHISPER_CONFIG", str(home / "whisper.env"))
    manager.activate("medium")
    assert restarted.wait(3)


def test_install_and_activate_finishes_on_the_host_without_the_panel(home):
    # "Un clic": bajar y activar es una sola orden. Si la persona se va de Modelos
    # mientras baja, el host igual lo deja andando.
    restarted = threading.Event()

    def fetch(url, dest, progress):
        dest.write_bytes(b"medium")

    manager = senses.WhisperManager(fetch=fetch, restart=restarted.set, running=lambda: "small")

    manager.install("medium", activate=True)

    assert restarted.wait(3)
    _wait(lambda: manager.state()["restarting"] is False)
    assert manager.state()["chosen"] == "medium"


def test_install_without_activate_leaves_the_choice_alone(home):
    manager = senses.WhisperManager(
        fetch=lambda url, dest, progress: dest.write_bytes(b"m"), restart=lambda: None, running=lambda: "small"
    )

    manager.install("medium")

    _wait(lambda: _model(manager.state(), "medium")["installed"])
    time.sleep(0.05)
    assert manager.state()["chosen"] == "small"


def test_a_new_attempt_clears_the_old_download_error(home):
    calls = {"n": 0}

    def fetch(url, dest, progress):
        calls["n"] += 1
        if calls["n"] == 1:
            raise OSError("sin red")
        dest.write_bytes(b"ok")

    manager = senses.WhisperManager(fetch=fetch, restart=lambda: None, running=lambda: "small")
    manager.install("base")
    _wait(lambda: _model(manager.state(), "base")["download"]["state"] == "error")

    # Elegir otro modelo: el error del intento anterior ya no es noticia.
    manager.activate("small")
    _wait(lambda: manager.state()["restarting"] is False)
    assert _model(manager.state(), "base")["download"] is None

    manager.install("base")
    _wait(lambda: _model(manager.state(), "base")["installed"])
    assert _model(manager.state(), "base")["download"]["state"] == "done"


@pytest.mark.parametrize(
    "contenido",
    [
        b"DAIMON_WHISPER_MODEL='/m/ggml-medium.bin\n",  # comilla sin cerrar
        b"DAIMON_WHISPER_MODEL=\xff\xfe/m/ggml-medium.bin\n",  # no es UTF-8
        b"DAIMON_WHISPER_MODEL=\n",
    ],
)
def test_a_broken_whisper_env_falls_back_to_the_default_instead_of_crashing(home, contenido):
    # Reventaba con ValueError/UnicodeDecodeError: GET /v1/senses/whisper daba 500.
    (home / "whisper.env").write_bytes(contenido)

    assert senses.chosen_model() == "small"
    assert senses.WhisperManager(running=lambda: None, running_file=lambda: None).state()["chosen"] == "small"


@pytest.mark.parametrize(
    "linea",
    ["export DAIMON_WHISPER_MODEL=/m/ggml-medium.bin", '  DAIMON_WHISPER_MODEL="/m/ggml-medium.bin"'],
)
def test_chosen_model_reads_what_bash_would_source(home, linea):
    # El lanzador hace `source` del archivo: lo que bash acepta, el host lo tiene que leer igual.
    (home / "whisper.env").write_text(linea + "\n", encoding="utf-8")

    assert senses.chosen_model() == "medium"


def test_the_launcher_reads_the_file_the_host_writes(home):
    """Contrato entre los dos lectores de whisper.env: el host lo escribe, bash lo sourcea."""
    import os
    import subprocess

    (home / "whisper" / "ggml-medium.bin").write_bytes(b"m")
    manager = senses.WhisperManager(restart=lambda: None, running=lambda: None, running_file=lambda: None)
    manager.activate("medium")
    _wait(lambda: manager.state()["restarting"] is False)

    env = {k: v for k, v in os.environ.items() if k != "DAIMON_WHISPER_MODEL"}
    salida = subprocess.run(
        ["bash", str(senses.DAIMON_ROOT / "scripts" / "daimon"), "status"],
        capture_output=True,
        text=True,
        timeout=60,
        env=env,
    ).stdout

    assert f"modelo de oído: {home / 'whisper' / 'ggml-medium.bin'}" in salida
    assert manager.state()["chosen"] == "medium"


def test_restart_runs_only_the_ear_and_without_a_stale_override(monkeypatch, tmp_path):
    seen = {}

    def run(argv, **kwargs):
        seen["argv"], seen["kwargs"] = argv, kwargs

    monkeypatch.setattr(senses.subprocess, "run", run)
    monkeypatch.setattr(senses, "DAIMON_RUNTIME", tmp_path)
    monkeypatch.setenv("DAIMON_WHISPER_MODEL", "/viejo/ggml-small.bin")

    senses._restart_whisper()

    # Sólo el oído: `restart` a secas tiraría el modelo y los hosts.
    assert seen["argv"][-2:] == ["restart-one", "whisper"]
    assert seen["argv"][1].endswith("scripts/daimon")
    # El entorno del host no puede pisar lo que se acaba de elegir.
    assert "DAIMON_WHISPER_MODEL" not in seen["kwargs"]["env"]
    # Un reinicio fallido tiene que llegar como error, no pasar por éxito.
    assert seen["kwargs"]["check"] is True


def test_a_second_install_while_downloading_does_not_start_another(home):
    gate = threading.Event()
    calls = []

    def fetch(url, dest, progress):
        calls.append(url)
        gate.wait(3)
        dest.write_bytes(b"m")

    manager = senses.WhisperManager(fetch=fetch, running=lambda: "small", running_file=lambda: None)
    manager.install("medium")
    _wait(lambda: len(calls) == 1)
    manager.install("medium")
    gate.set()
    _wait(lambda: _model(manager.state(), "medium")["installed"])

    assert len(calls) == 1


def test_running_model_understands_the_long_flag_and_a_server_without_model(tmp_path):
    assert senses.running_model(_fake_proc(tmp_path / "a", ["whisper-server", "--model", "/m/ggml-base.bin"])) == "base"
    assert senses.running_file(_fake_proc(tmp_path / "b", ["whisper-server", "--port", "8001"])) is None


def test_a_failed_activation_does_not_mark_a_good_download_as_failed(home):
    # El modelo bajó y se verificó; lo que falló fue reiniciar. Decir "no se pudo
    # bajar" mandaría a la persona a bajarlo de nuevo.
    gate = threading.Event()
    manager = senses.WhisperManager(
        fetch=lambda url, dest, progress: dest.write_bytes(b"m"),
        restart=lambda: gate.wait(3),
        running=lambda: "small",
        running_file=lambda: None,
    )
    (home / "whisper" / "ggml-base.bin").write_bytes(b"b")
    manager.activate("base")  # un reinicio ya en curso: la activación de abajo va a chocar

    manager.install("medium", activate=True)
    _wait(lambda: _model(manager.state(), "medium")["installed"])
    _wait(lambda: _model(manager.state(), "medium")["download"]["state"] != "downloading")

    assert _model(manager.state(), "medium")["download"]["state"] == "done"
    gate.set()
    _wait(lambda: manager.state()["restarting"] is False)
    assert "Medium quedó instalado pero no se pudo activar" in (manager.state()["restart_error"] or "")


def test_asking_to_activate_a_download_already_running_is_honored(home):
    gate = threading.Event()
    restarted = threading.Event()

    def fetch(url, dest, progress):
        gate.wait(3)
        dest.write_bytes(b"m")

    manager = senses.WhisperManager(
        fetch=fetch, restart=restarted.set, running=lambda: "small", running_file=lambda: None
    )
    manager.install("medium")  # sin activar
    manager.install("medium", activate=True)  # la persona tocó "Instalar" otra vez
    gate.set()

    assert restarted.wait(3)
    _wait(lambda: manager.state()["chosen"] == "medium")
