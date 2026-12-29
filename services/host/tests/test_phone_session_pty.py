"""La consola real de una sesión de Código desde el teléfono."""

from __future__ import annotations

import signal
import sys
import time
from pathlib import Path

import pytest

from daimon_host.phone import session_pty
from daimon_host.phone.session_pty import PtyLimit, PtyManager

pytestmark = pytest.mark.skipif(sys.platform != "linux", reason="la consola real usa pty de Linux")


def _until(terminal, needle: str, timeout: float = 8.0) -> str:  # noqa: ANN001 - consola de los tests
    """Lee hasta ver `needle` en la salida (o se vence)."""
    deadline = time.monotonic() + timeout
    seen = b""
    offset = 0
    while time.monotonic() < deadline:
        chunk = terminal.read_since(offset)
        seen += chunk.data
        offset = chunk.end
        if needle.encode() in seen:
            return seen.decode("utf-8", errors="replace")
        terminal.wait_for(offset, 0.2)
    raise AssertionError(f"no apareció {needle!r}; salió: {seen.decode(errors='replace')[-400:]!r}")


@pytest.fixture(autouse=True)
def sin_el_perfil_de_la_maquina(tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch) -> None:
    """`bash --login` corre el perfil de la persona: con nvm arranca node y pasaba los 40 MB antes del primer prompt."""
    monkeypatch.setenv("HOME", str(tmp_path_factory.mktemp("casa")))


@pytest.fixture
def manager():
    pty = PtyManager(idle_s=900, per_session=3, memory_mb=None)
    yield pty
    pty.close_all()


def test_corre_en_la_copia_y_responde_a_lo_que_se_tipea(manager: PtyManager, tmp_path: Path) -> None:
    terminal = manager.open("ses_1", tmp_path, cols=80, rows=24)
    terminal.write("cd . && pwd && echo FIN-$((40+2))\n")
    out = _until(terminal, "FIN-42")
    assert str(tmp_path.resolve()) in out


def test_el_prompt_muestra_solo_la_ultima_carpeta(manager: PtyManager, tmp_path: Path) -> None:
    terminal = manager.open("ses_1", tmp_path, cols=80, rows=24)
    terminal.write('echo "dirtrim:$PROMPT_DIRTRIM:"\n')
    assert "dirtrim:1:" in _until(terminal, "dirtrim:1:")


def test_no_ve_los_secretos_del_host(manager: PtyManager, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DEEPSEEK_API_KEY", "sk-secreto-1234567890")
    terminal = manager.open("ses_1", tmp_path, cols=80, rows=24)
    terminal.write('echo "clave:[$DEEPSEEK_API_KEY]:fin"\n')
    out = _until(terminal, ":fin\r\n")
    assert "clave:[]:fin" in out
    assert "sk-secreto" not in out.split("echo")[-1].split("\n", 1)[-1]


def test_toma_el_tamano_de_la_pantalla_del_telefono(manager: PtyManager, tmp_path: Path) -> None:
    terminal = manager.open("ses_1", tmp_path, cols=41, rows=17)
    terminal.write('stty size; echo LIS""TO\n')
    assert "17 41" in _until(terminal, "LISTO\r\n")
    terminal.resize(cols=63, rows=21)
    terminal.write('stty size; echo OT""RA\n')
    assert "21 63" in _until(terminal, "OTRA\r\n")


def test_se_retoma_desde_donde_quedo(manager: PtyManager, tmp_path: Path) -> None:
    terminal = manager.open("ses_1", tmp_path, cols=80, rows=24)
    terminal.write('echo U""NO\n')
    _until(terminal, "UNO\r\n")
    end = terminal.read_since(0).end
    terminal.write('echo D""OS\n')
    _until(terminal, "DOS\r\n")
    since = terminal.read_since(end)
    assert since.start == end
    assert b"DOS" in since.data and b"UNO" not in since.data


def test_cerrar_termina_el_proceso_y_lo_dice(manager: PtyManager, tmp_path: Path) -> None:
    terminal = manager.open("ses_1", tmp_path, cols=80, rows=24)
    manager.close("ses_1", terminal.id)
    deadline = time.monotonic() + 5
    while not terminal.read_since(0).exited and time.monotonic() < deadline:
        time.sleep(0.05)
    assert terminal.read_since(0).exited
    with pytest.raises(KeyError):
        manager.get("ses_1", terminal.id)


def test_salir_de_la_consola_tambien_la_cierra(manager: PtyManager, tmp_path: Path) -> None:
    terminal = manager.open("ses_1", tmp_path, cols=80, rows=24)
    terminal.write("exit 7\n")
    deadline = time.monotonic() + 5
    while not terminal.read_since(0).exited and time.monotonic() < deadline:
        time.sleep(0.05)
    chunk = terminal.read_since(0)
    assert chunk.exited and chunk.exit_code == 7


def test_hasta_tres_por_sesion_y_una_sesion_no_toca_la_consola_de_otra(manager: PtyManager, tmp_path: Path) -> None:
    mine = [manager.open("ses_1", tmp_path, cols=80, rows=24) for _ in range(3)]
    with pytest.raises(PtyLimit):
        manager.open("ses_1", tmp_path, cols=80, rows=24)
    other = manager.open("ses_2", tmp_path, cols=80, rows=24)
    with pytest.raises(KeyError):
        manager.get("ses_2", mine[0].id)
    with pytest.raises(KeyError):
        manager.close("ses_1", other.id)
    assert [t.id for t in manager.list("ses_1")] == [t.id for t in mine]


def _until_true(check, timeout: float = 8.0) -> bool:  # noqa: ANN001 - condición de los tests
    """Sondea `check` hasta que dé verdadero o se venza (sin esperas fijas que dependan de la carga)."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if check():
            return True
        time.sleep(0.05)
    return False


def test_una_consola_abandonada_la_cierra_el_vigia_sin_que_nadie_abra_otra(tmp_path: Path) -> None:
    pty = PtyManager(idle_s=0.3, per_session=3, memory_mb=None, watch_s=0.1)
    try:
        terminal = pty.open("ses_1", tmp_path, cols=80, rows=24)

        # Nadie llama a `reap()` ni abre otra (y `list` no cuenta como usarla): el vigía la cierra solo.
        assert _until_true(lambda: not pty.list("ses_1"))
        assert _until_true(lambda: terminal.read_since(0).exited)
    finally:
        pty.close_all()


def test_el_vigia_corta_un_proceso_que_pasa_el_tope_aunque_no_escriba_nada(tmp_path: Path) -> None:
    pty = PtyManager(idle_s=900, per_session=3, memory_mb=40, watch_s=0.1)
    try:
        terminal = pty.open("ses_1", tmp_path, cols=80, rows=24)
        _until(terminal, "$")
        # 120 MB tocados de verdad y callado: antes el tope sólo se miraba cuando llegaba salida.
        terminal.write(
            f"{sys.executable} -c \"b = b'x' * (120 * 1024 * 1024); import time; time.sleep(60)\" > /dev/null\n"
        )
        assert _until_true(lambda: terminal.read_since(0).exited, timeout=15)
        # Una sola vez: el proceso tarda en morir y el vigía pasa de nuevo mientras tanto.
        assert terminal.read_since(0).data.count(b"tope de memoria") == 1
    finally:
        pty.close_all()


@pytest.mark.parametrize("como", ["tope", "cerrar"])
def test_lo_que_corre_adentro_muere_aunque_ignore_que_le_cuelguen(tmp_path: Path, como: str) -> None:
    """Daimon arranca con `nohup`: sus hijos heredan SIGHUP ignorada y la consola moría dejando vivo al programa."""
    antes = signal.signal(signal.SIGHUP, signal.SIG_IGN)
    pty = PtyManager(idle_s=900, per_session=3, memory_mb=40, watch_s=0.1 if como == "tope" else 60)
    marca = tmp_path / "pid"
    try:
        terminal = pty.open("ses_1", tmp_path, cols=80, rows=24)
        _until(terminal, "$")
        terminal.write(
            f"{sys.executable} -c \"import os, time; open('pid', 'w').write(str(os.getpid()));"
            " b = b'x' * (120 * 1024 * 1024); time.sleep(20)\"\n"
        )
        assert _until_true(lambda: marca.exists() and marca.read_text() != "", timeout=10)
        if como == "cerrar":
            terminal.close()
        assert _until_true(lambda: terminal.exited, timeout=8)
        assert _until_true(lambda: not Path(f"/proc/{marca.read_text()}").exists(), timeout=5)
    finally:
        signal.signal(signal.SIGHUP, antes)
        pty.close_all()


def test_cortada_por_el_tope_no_se_corta_dos_veces_mientras_termina(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from daimon_host.phone import session_pty

    # El proceso "tarda en morir": matar no hace nada y la memoria sigue alta en la segunda vuelta.
    monkeypatch.setattr(session_pty, "tree_rss_bytes", lambda pid: 10**12)
    monkeypatch.setattr(session_pty.PtyTerminal, "_kill", lambda self: None)
    pty = PtyManager(idle_s=900, per_session=3, memory_mb=40, watch_s=60)
    try:
        terminal = pty.open("ses_1", tmp_path, cols=80, rows=24)
        assert terminal.over_memory() is True
        assert terminal.over_memory() is False
        assert terminal.read_since(0).data.count(b"tope de memoria") == 1
    finally:
        monkeypatch.undo()
        pty.close_all()


def test_una_consola_que_falla_al_revisarse_no_tira_al_vigia(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from daimon_host.phone import session_pty

    def broken(self) -> bool:  # noqa: ANN001 - la consola de los tests
        raise OSError("/proc no se pudo leer")

    monkeypatch.setattr(session_pty.PtyTerminal, "over_memory", broken)
    pty = PtyManager(idle_s=0.3, per_session=3, memory_mb=None, watch_s=0.1)
    try:
        pty.open("ses_1", tmp_path, cols=80, rows=24)
        # Aunque revisar la memoria falle en cada vuelta, la consola abandonada igual se cierra.
        assert _until_true(lambda: not pty.list("ses_1"))
    finally:
        pty.close_all()


def test_las_rutas_abren_escriben_y_transmiten_en_vivo_por_sse(tmp_path: Path) -> None:
    import base64
    import json

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from test_coding_workflow import _complete_run, _repo, _request, _service

    from daimon_host.agent_kernel import AgentKernelStore
    from daimon_host.phone.session_routes import build_session_tools_router

    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    started = service.start(_request())
    _complete_run(store, started["run"]["id"])
    consoles = PtyManager(idle_s=900, per_session=3, memory_mb=None)
    app = FastAPI()
    app.include_router(build_session_tools_router(service, consoles))
    client = TestClient(app)
    base = f"/v1/agent-kernel/sessions/{started['session']['id']}"
    try:
        tid = client.post(f"{base}/pty", json={"cols": 80, "rows": 24}).json()["id"]
        assert client.get(f"{base}/pty").json() == {"consoles": [{"id": tid}]}
        assert client.post(f"{base}/pty/{tid}/input", json={"data": 'pwd; echo HO""LA; exit 3\n'}).status_code == 200

        events = []
        with client.stream("GET", f"{base}/pty/{tid}/stream", params={"since": 0}) as response:
            for line in response.iter_lines():
                if line.startswith("data:"):
                    events.append(json.loads(line[5:]))
        out = b"".join(base64.b64decode(e["b64"]) for e in events if e["type"] == "data").decode(errors="replace")
        assert "HOLA" in out and str(service.session_copy(started["session"]["id"])) in out
        assert events[-1] == {"type": "exit", "code": 3}
        # Retomar desde el final no repite nada: sólo dice que terminó.
        end = [e for e in events if e["type"] == "data"][-1]["end"]
        with client.stream("GET", f"{base}/pty/{tid}/stream", params={"since": end}) as response:
            again = [json.loads(line[5:]) for line in response.iter_lines() if line.startswith("data:")]
        assert again == [{"type": "exit", "code": 3}]

        assert client.post(f"{base}/pty", json={"cols": 5, "rows": 24}).status_code == 422
        assert client.post("/v1/agent-kernel/sessions/ses_nada/pty", json={"cols": 80, "rows": 24}).status_code == 404
        assert client.post(f"{base}/pty/pty_nada/input", json={"data": "x"}).status_code == 404
    finally:
        consoles.close_all()


def test_sin_terminales_de_este_tipo_lo_dice_y_no_abre_nada(
    manager: PtyManager, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Windows: antes el host entero no arrancaba, porque el módulo no se podía ni cargar.
    monkeypatch.setattr(session_pty, "termios", None)
    with pytest.raises(PtyLimit, match="todavía no anda con Daimon en Windows"):
        manager.open("s1", tmp_path, cols=80, rows=24)
    assert manager.list("s1") == []
