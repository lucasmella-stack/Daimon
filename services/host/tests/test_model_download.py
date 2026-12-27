"""La descarga de modelos del catálogo: reanuda, verifica la huella, pausa y cancela.

Contra un servidor HTTP local que entiende `Range`, con archivos chicos: nada sale a internet.
"""

from __future__ import annotations

import hashlib
import http.server
import threading
import time
from pathlib import Path

import pytest

from daimon_host import model_catalog, model_download, usar_modelo
from daimon_host.model_catalog import CatalogFile, CatalogModel

CONTENT = bytes(range(256)) * 2000  # 512 KB


class _Hub(http.server.BaseHTTPRequestHandler):
    """Un «Hugging Face» mínimo: sirve un contenido fijo y respeta `Range`."""

    content = CONTENT
    ranges: list[str | None] = []
    honor_range = True
    #: Cuántos bytes manda antes de frenarse (para poder pausar a mitad); None = todo.
    stall_after: int | None = None

    def do_GET(self) -> None:  # noqa: N802 — nombre de http.server
        requested = self.headers.get("Range")
        type(self).ranges.append(requested)
        start = int(requested.split("=")[1].rstrip("-")) if requested and self.honor_range else 0
        body = self.content[start:]
        self.send_response(206 if start else 200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        limit = type(self).stall_after
        if limit is None:
            self.wfile.write(body)
            return
        self.wfile.write(body[:limit])
        self.wfile.flush()
        time.sleep(3)

    def log_message(self, *_args) -> None:
        pass


@pytest.fixture
def hub(tmp_path, monkeypatch):
    _Hub.ranges = []
    _Hub.honor_range = True
    _Hub.stall_after = None
    _Hub.content = CONTENT
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Hub)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(model_download, "HUB_BASE", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path / "modelos"))
    model_download._status.clear()
    model_download._stops.clear()
    model_download._threads.clear()
    yield server
    server.shutdown()


def _model(
    monkeypatch, *, sha: str | None = None, size: int | None = None, repo: str | None = "autor/repo"
) -> CatalogModel:
    file = CatalogFile(
        "chico.gguf",
        repo=repo,
        revision="abc123" if repo else None,
        size=len(CONTENT) if size is None else size,
        sha256=hashlib.sha256(CONTENT).hexdigest() if sha is None else sha,
    )
    model = CatalogModel(
        id="chico",
        name="Chico",
        does="Prueba.",
        files=(file,),
        disk_gb=0.001,
        vram_gb=1,
        ram_gb=1,
        license="Apache-2.0",
        basis="estimado",
    )
    monkeypatch.setattr(model_catalog, "CATALOG", (model,))
    return model


def _wait(model_id: str, *states: str, seconds: float = 8.0) -> model_download.DownloadStatus:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        status = model_download.get_status(model_id)
        if status is not None and status.status in states:
            return status
        time.sleep(0.02)
    raise AssertionError(f"la descarga no llegó a {states}: {model_download.get_status(model_id)}")


def _dest(tmp_path: Path) -> Path:
    return tmp_path / "modelos" / "catalogo" / "chico" / "chico.gguf"


def test_baja_el_archivo_del_commit_del_catalogo_y_lo_acepta_si_coincide(hub, tmp_path, monkeypatch):
    _model(monkeypatch)

    model_download.start_download("chico")
    done = _wait("chico", "complete", "error")

    assert done.status == "complete"
    assert done.to_dict()["progress"] == 1.0
    assert _dest(tmp_path).read_bytes() == CONTENT
    assert not _dest(tmp_path).with_name("chico.gguf.part").exists()


def test_si_la_huella_no_coincide_el_archivo_se_descarta(hub, tmp_path, monkeypatch):
    _model(monkeypatch, sha="0" * 64)

    model_download.start_download("chico")
    failed = _wait("chico", "complete", "error")

    assert failed.status == "error"
    assert "no coincide" in (failed.error or "")
    assert not _dest(tmp_path).exists()
    assert not _dest(tmp_path).with_name("chico.gguf.part").exists()


def test_una_descarga_cortada_sigue_desde_donde_quedo(hub, tmp_path, monkeypatch):
    _model(monkeypatch)
    part = _dest(tmp_path).with_name("chico.gguf.part")
    part.parent.mkdir(parents=True)
    part.write_bytes(CONTENT[:100_000])

    model_download.start_download("chico")
    done = _wait("chico", "complete", "error")

    assert done.status == "complete"
    assert _Hub.ranges == ["bytes=100000-"]
    assert _dest(tmp_path).read_bytes() == CONTENT


def test_si_el_servidor_no_reanuda_se_baja_entero_y_no_queda_duplicado(hub, tmp_path, monkeypatch):
    _model(monkeypatch)
    _Hub.honor_range = False
    part = _dest(tmp_path).with_name("chico.gguf.part")
    part.parent.mkdir(parents=True)
    part.write_bytes(CONTENT[:100_000])

    model_download.start_download("chico")

    assert _wait("chico", "complete", "error").status == "complete"
    assert _dest(tmp_path).read_bytes() == CONTENT


def test_pausar_deja_lo_bajado_y_cancelar_lo_borra(hub, tmp_path, monkeypatch):
    _model(monkeypatch)
    _Hub.stall_after = 200_000
    part = _dest(tmp_path).with_name("chico.gguf.part")

    model_download.start_download("chico")
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and not (part.exists() and part.stat().st_size > 0):
        time.sleep(0.02)
    assert part.exists(), "la descarga no llegó a escribir nada"
    model_download.pause_download("chico")
    paused = _wait("chico", "paused", "error", "complete")

    assert paused.status == "paused"
    assert 0 < part.stat().st_size < len(CONTENT)

    model_download.cancel_download("chico")
    assert not part.exists()
    assert model_download.get_status("chico") is None


def test_lo_que_ya_esta_en_otra_carpeta_no_se_baja_de_nuevo(hub, tmp_path, monkeypatch):
    """Un archivo que ya está en otra carpeta de modelos se reconoce por su huella y no se baja de nuevo."""
    _model(monkeypatch)
    otra = tmp_path / "modelos" / "nucleo"
    otra.mkdir(parents=True)
    (otra / "chico.gguf").write_bytes(CONTENT)

    model_download.start_download("chico")

    assert _wait("chico", "complete", "error").status == "complete"
    assert _Hub.ranges == []
    assert not _dest(tmp_path).exists()


def test_una_copia_ajena_con_otra_huella_no_se_da_por_buena(hub, tmp_path, monkeypatch):
    _model(monkeypatch)
    otra = tmp_path / "modelos" / "nucleo"
    otra.mkdir(parents=True)
    (otra / "chico.gguf").write_bytes(bytes(len(CONTENT)))

    model_download.start_download("chico")

    assert _wait("chico", "complete", "error").status == "complete"
    assert _dest(tmp_path).read_bytes() == CONTENT


def test_un_modelo_sin_origen_verificado_no_se_descarga(hub, monkeypatch):
    _model(monkeypatch, repo=None)

    with pytest.raises(ValueError, match="origen verificado"):
        model_download.start_download("chico")
    with pytest.raises(KeyError):
        model_download.start_download("no-existe")


def test_sin_disco_no_arranca(hub, monkeypatch):
    _model(monkeypatch)
    monkeypatch.setattr(model_download.shutil, "disk_usage", lambda _path: type("U", (), {"free": 10})())

    with pytest.raises(model_download.DiskFullError, match="Falta disco"):
        model_download.start_download("chico")


def test_el_catalogo_real_solo_ofrece_bajar_lo_verificado():
    """Todo sale del repo de su autor, fijado a un commit; Mellum, de la subcarpeta `mtp/` del suyo."""
    by_id = {model.id: model for model in model_catalog.CATALOG}

    mellum = by_id["daimon-o"].files[-1]
    assert model_download.file_url(mellum).endswith(f"/mtp/{mellum.name}?download=true")
    for model_id in ("daimon-o", "gemma-4-e4b", "qwen3-1.7b"):
        assert by_id[model_id].downloadable is True
        for file in by_id[model_id].files:
            assert len(file.sha256 or "") == 64 and len(file.revision or "") == 40 and file.size > 0
            assert model_download.file_url(file).startswith(
                f"https://huggingface.co/{file.repo}/resolve/{file.revision}/"
            )


def test_si_la_conexion_se_corta_lo_bajado_queda_para_reintentar(hub, tmp_path, monkeypatch):
    """Un corte no es un archivo malo: descartarlo obligaba a empezar gigas de nuevo."""
    _model(monkeypatch)
    part = _dest(tmp_path).with_name("chico.gguf.part")

    class _Corta(_Hub):
        def do_GET(self) -> None:  # noqa: N802
            requested = self.headers.get("Range")
            if requested:
                return super().do_GET()
            self.send_response(200)
            self.send_header("Content-Length", str(len(self.content)))
            self.end_headers()
            self.wfile.write(self.content[:150_000])

    hub.RequestHandlerClass = _Corta
    model_download.start_download("chico")
    cut = _wait("chico", "error", "complete")

    assert cut.status == "error"
    assert "se cortó" in (cut.error or "")
    assert part.stat().st_size == 150_000

    model_download.start_download("chico")
    assert _wait("chico", "complete", "error").status == "complete"
    assert _dest(tmp_path).read_bytes() == CONTENT


def test_reanudar_justo_despues_de_pausar_no_deja_dos_descargas_sobre_el_mismo_archivo(hub, tmp_path, monkeypatch):
    """El hilo pausado tarda en soltar el `.part`: reanudar encima lo arruinaba (huella distinta)."""
    _model(monkeypatch)
    _Hub.stall_after = 200_000
    part = _dest(tmp_path).with_name("chico.gguf.part")

    model_download.start_download("chico")
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and not (part.exists() and part.stat().st_size > 0):
        time.sleep(0.02)
    model_download.pause_download("chico")
    _Hub.stall_after = None
    model_download.start_download("chico")

    assert _wait("chico", "complete", "error").status == "complete"
    assert _dest(tmp_path).read_bytes() == CONTENT
    assert [thread for thread in threading.enumerate() if thread.name == "descarga-chico" and thread.is_alive()] == []


def test_una_segunda_orden_de_descarga_devuelve_la_que_ya_corre(hub, monkeypatch):
    _model(monkeypatch)
    _Hub.stall_after = 100_000

    first = model_download.start_download("chico")
    again = model_download.start_download("chico")

    assert again is first
    model_download.cancel_download("chico")


def test_pausar_o_cancelar_lo_que_no_se_esta_bajando_no_rompe(hub, monkeypatch):
    _model(monkeypatch)

    assert model_download.pause_download("chico") is None
    model_download.cancel_download("chico")
    # Un modelo que no existe no se «cancela» en silencio: quien llama se entera.
    with pytest.raises(KeyError):
        model_download.cancel_download("no-existe")
    with pytest.raises(KeyError):
        model_download.pause_download("no-existe")


def test_un_resto_mas_grande_que_el_archivo_se_descarta_y_se_baja_de_nuevo(hub, tmp_path, monkeypatch):
    _model(monkeypatch)
    part = _dest(tmp_path).with_name("chico.gguf.part")
    part.parent.mkdir(parents=True)
    part.write_bytes(b"x" * (len(CONTENT) + 10))

    model_download.start_download("chico")

    assert _wait("chico", "complete", "error").status == "complete"
    assert _Hub.ranges == [None]
    assert _dest(tmp_path).read_bytes() == CONTENT


def test_un_archivo_ya_bajado_no_se_vuelve_a_pedir_si_su_huella_coincide_y_si_no_se_rehace(hub, tmp_path, monkeypatch):
    """Dos archivos: el primero ya está y es el del catálogo; el segundo está pero es otro del mismo tamaño."""
    good = CatalogFile(
        "a.gguf", repo="autor/repo", revision="abc", size=len(CONTENT), sha256=hashlib.sha256(CONTENT).hexdigest()
    )
    other = CatalogFile(
        "b.gguf", repo="autor/repo", revision="abc", size=len(CONTENT), sha256=hashlib.sha256(CONTENT).hexdigest()
    )
    model = CatalogModel(
        id="dos",
        name="Dos",
        does="Prueba.",
        files=(good, other),
        disk_gb=0.001,
        vram_gb=1,
        ram_gb=1,
        license="Apache-2.0",
        basis="estimado",
    )
    monkeypatch.setattr(model_catalog, "CATALOG", (model,))
    target = tmp_path / "modelos" / "catalogo" / "dos"
    target.mkdir(parents=True)
    (target / "a.gguf").write_bytes(CONTENT)
    (target / "b.gguf").write_bytes(b"z" * len(CONTENT))

    model_download.start_download("dos")
    done = _wait("dos", "complete", "error")

    assert done.status == "complete"
    assert done.done_bytes == done.total_bytes
    # Sólo se pidió el segundo: el primero ya era el bueno.
    assert len(_Hub.ranges) == 1
    assert (target / "b.gguf").read_bytes() == CONTENT


def test_un_no_del_repositorio_no_se_presenta_como_corte_de_red(hub, tmp_path, monkeypatch):
    _model(monkeypatch)

    class _NoEsta(_Hub):
        def do_GET(self) -> None:  # noqa: N802
            self.send_error(404)

    hub.RequestHandlerClass = _NoEsta
    model_download.start_download("chico")
    failed = _wait("chico", "error", "complete")

    assert "HTTP 404" in (failed.error or "")
    assert "reintentá" not in (failed.error or "")


def test_las_rutas_de_descarga_dicen_404_y_409_y_el_catalogo_trae_el_estado(hub, tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from daimon_host.server import create_app

    _model(monkeypatch)
    _Hub.stall_after = 100_000
    app = create_app(local_backend=None, cloud_backend=None, config_path=tmp_path / "host.json")
    with TestClient(app) as client:
        assert client.post("/v1/models/no-existe/download").status_code == 404
        assert client.post("/v1/models/no-existe/download/cancel").status_code == 404
        assert client.post("/v1/models/no-existe/download/pause").status_code == 404

        started = client.post("/v1/models/chico/download")
        assert started.status_code == 200 and started.json()["status"] == "running"
        row = next(m for m in client.get("/v1/models/catalog").json()["models"] if m["id"] == "chico")
        assert row["download"]["status"] == "running" and row["downloadable"] is True
        assert client.get("/v1/models").json() == {
            "models": [{"model_id": "chico", "label": "Chico", "present": False}]
        }
        assert client.post("/v1/models/chico/download/cancel").json() == {"cancelled": True}
        assert (
            next(m for m in client.get("/v1/models/catalog").json()["models"] if m["id"] == "chico")["download"] is None
        )

        monkeypatch.setattr(model_download.shutil, "disk_usage", lambda _path: type("U", (), {"free": 10})())
        refused = client.post("/v1/models/chico/download")
        assert refused.status_code == 409 and "Falta disco" in refused.json()["detail"]


def _hilo_vivo() -> tuple[threading.Thread, threading.Event]:
    """Una «descarga anterior» que todavía no soltó su archivo, hasta que se la libera."""
    soltar = threading.Event()
    hilo = threading.Thread(target=soltar.wait, daemon=True)
    hilo.start()
    return hilo, soltar


def test_esperar_a_la_descarga_anterior_no_frena_a_los_otros_modelos(hub, monkeypatch):
    """Reanudar espera al hilo anterior FUERA del candado: adentro, pausar otro modelo quedaba trabado."""
    _model(monkeypatch)
    anterior, soltar = _hilo_vivo()
    model_download._threads["chico"] = anterior
    pedido = threading.Thread(target=model_download.start_download, args=("chico",), daemon=True)
    pedido.start()
    time.sleep(0.2)

    libre = model_download._lock.acquire(timeout=0.5)
    if libre:
        model_download._lock.release()
    soltar.set()
    pedido.join(5)

    assert libre, "el candado quedó tomado mientras se esperaba a la descarga anterior"
    assert _wait("chico", "complete", "error").status == "complete"


def test_cancelar_no_deja_arrancar_otra_descarga_sobre_el_mismo_archivo(hub, monkeypatch):
    """Mientras el hilo cancelado no terminó sigue anotado: un pedido nuevo lo ve y lo espera."""
    _model(monkeypatch)
    anterior, soltar = _hilo_vivo()
    model_download._threads["chico"] = anterior
    cancelando = threading.Thread(target=model_download.cancel_download, args=("chico",), daemon=True)
    cancelando.start()
    time.sleep(0.2)

    anotado = model_download._threads.get("chico")
    soltar.set()
    cancelando.join(5)

    assert anotado is anterior
    assert "chico" not in model_download._threads


def test_cancelar_no_borra_lo_de_una_descarga_que_arranco_despues(hub, tmp_path, monkeypatch):
    _model(monkeypatch)
    anterior, soltar = _hilo_vivo()
    model_download._threads["chico"] = anterior
    cancelando = threading.Thread(target=model_download.cancel_download, args=("chico",), daemon=True)
    cancelando.start()
    time.sleep(0.2)
    # Mientras la cancelación espera, otra descarga ocupa el lugar y ya tiene su `.part`.
    nueva, soltar_nueva = _hilo_vivo()
    model_download._threads["chico"] = nueva
    part = _dest(tmp_path).with_name("chico.gguf.part")
    part.parent.mkdir(parents=True, exist_ok=True)
    part.write_bytes(b"de la nueva")

    soltar.set()
    cancelando.join(5)
    soltar_nueva.set()

    assert part.read_bytes() == b"de la nueva"
    assert model_download._threads.get("chico") is nueva


def test_lo_pedido_para_el_final_corre_una_vez_al_completar_y_cancelar_lo_olvida(hub, monkeypatch):
    _model(monkeypatch)
    llamadas: list[str] = []

    model_download.start_download("chico", after=lambda: llamadas.append("en uso"))
    _wait("chico", "complete", "error")
    assert llamadas == ["en uso"]
    model_download.start_download("chico")
    _wait("chico", "complete", "error")
    assert llamadas == ["en uso"]

    model_download._after["chico"] = lambda: llamadas.append("cancelada")
    model_download.cancel_download("chico")
    model_download.start_download("chico")
    _wait("chico", "complete", "error")
    assert llamadas == ["en uso"]


def test_una_descarga_que_no_arranco_no_deja_pendiente_ponerlo_en_uso(hub, monkeypatch):
    _model(monkeypatch)
    llamadas: list[str] = []
    monkeypatch.setattr(model_download, "DISK_MARGIN_GB", 10**9)
    with pytest.raises(model_download.DiskFullError):
        model_download.start_download("chico", after=lambda: llamadas.append("en uso"))

    monkeypatch.setattr(model_download, "DISK_MARGIN_GB", 0)
    model_download.start_download("chico")
    _wait("chico", "complete", "error")

    assert llamadas == []


@pytest.mark.parametrize("no_se_pudo", [usar_modelo.UseError("ya hay un cambio en curso"), OSError("sin permiso")])
def test_bajar_para_usar_lo_pone_en_uso_y_si_no_se_puede_la_descarga_queda_bien(hub, monkeypatch, no_se_pudo):
    from fastapi.testclient import TestClient

    from daimon_host.server import create_app

    _model(monkeypatch)
    pedidos: list[str] = []

    def start(model_id: str) -> None:
        pedidos.append(model_id)
        raise no_se_pudo

    monkeypatch.setattr(usar_modelo, "start_detached", start)
    client = TestClient(create_app())
    assert client.post("/v1/models/chico/download").status_code == 200
    _wait("chico", "complete", "error")
    assert pedidos == []
    assert client.post("/v1/models/chico/download?use=true").status_code == 200
    assert _wait("chico", "complete", "error").error is None
    assert pedidos == ["chico"]
