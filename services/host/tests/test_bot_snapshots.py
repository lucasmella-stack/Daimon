"""Copias de la computadora de un bot: sacar sin apagarla, volver, recortar, y el reinicio solo."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import daimon_host.bot_computers as modulo
from daimon_host.bot_computers import BovedaPC, ComputadoraError, Computadoras
from daimon_host.bot_snapshots import MAX_COPIAS, Instantaneas
from daimon_host.routes.bot_computer_routes import build_bot_computer_router
from tests.test_bot_computers import BOT, DockerFalso


class DockerConArchivos(DockerFalso):
    """El doble de docker, con las copias: lo que se empaqueta y lo que se desempaqueta."""

    def __init__(self, **kwargs) -> None:
        super().__init__(**kwargs)
        self.carpeta = b"contenido de la carpeta"
        self.falla_tar = False

    def __call__(self, *args: str, timeout: int = 60) -> subprocess.CompletedProcess[str]:
        if args[0] in ("pause", "unpause", "restart"):
            self.pedidos.append(args)
            return subprocess.CompletedProcess(args, 0, "", "")
        return super().__call__(*args, timeout=timeout)

    def con_archivo(self, *args: str, entrada=None, salida=None, timeout: int = 900):
        self.pedidos.append(("con_archivo", *args))
        if self.falla_tar:
            return subprocess.CompletedProcess(args, 1, b"", b"error")
        if salida is not None:
            Path(salida).write_bytes(self.carpeta)
        if entrada is not None:
            self.carpeta = Path(entrada).read_bytes()
        return subprocess.CompletedProcess(args, 0, b"", b"")


def _copias(tmp_path: Path):
    docker = DockerConArchivos()
    pcs = Computadoras(BovedaPC(tmp_path / "host.json"), docker=docker)
    pcs.crear(BOT)
    return Instantaneas(pcs, tmp_path / "host.json"), pcs, docker


def test_la_copia_congela_la_computadora_y_la_descongela(tmp_path: Path) -> None:
    copias, _, docker = _copias(tmp_path)
    copia = copias.sacar(BOT)
    nombres = [p[0] for p in docker.pedidos]
    assert nombres.index("pause") < nombres.index("con_archivo") < nombres.index("unpause")
    tar = next(p for p in docker.pedidos if p[0] == "con_archivo")
    texto = " ".join(tar)
    # El auxiliar: sin red, sin privilegios, la carpeta sólo para leer.
    assert "--network none" in texto and "--cap-drop ALL" in texto and "no-new-privileges" in texto
    assert f"daimon-pc-{BOT}:/home/bot:ro" in texto and "--privileged" not in texto
    archivo = tmp_path / "bot-computers" / BOT / f"{copia.id}.tar.gz"
    assert archivo.read_bytes() == b"contenido de la carpeta"
    assert oct(archivo.stat().st_mode & 0o777) == "0o600" and oct(archivo.parent.stat().st_mode & 0o777) == "0o700"


def test_si_falla_la_copia_igual_la_descongela_y_no_queda_nada(tmp_path: Path) -> None:
    copias, _, docker = _copias(tmp_path)
    docker.falla_tar = True
    with pytest.raises(ComputadoraError):
        copias.sacar(BOT)
    assert docker.pedidos[-1][0] == "unpause"
    assert copias.lista(BOT) == [] and not list((tmp_path / "bot-computers" / BOT).iterdir())


def test_volver_apaga_desempaqueta_y_la_enciende(tmp_path: Path) -> None:
    copias, pcs, docker = _copias(tmp_path)
    copia = copias.sacar(BOT)
    docker.carpeta = b"cambiada despues"
    copias.volver(BOT, copia.id)
    assert docker.carpeta == b"contenido de la carpeta"
    nombres = [p[0] for p in docker.pedidos]
    ultimo_tar = len(nombres) - 1 - nombres[::-1].index("con_archivo")
    assert "stop" in nombres[:ultimo_tar] and "start" in nombres[ultimo_tar:]
    escritura = " ".join(docker.pedidos[ultimo_tar])
    assert f"daimon-pc-{BOT}:/home/bot " in escritura + " " and "--network none" in escritura


def test_quedan_las_ultimas_copias(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    copias, _, _ = _copias(tmp_path)
    import daimon_host.bot_snapshots as snap

    horas = iter(range(10, 10 + MAX_COPIAS + 2))

    class Reloj:
        @staticmethod
        def now(tz=None):
            from datetime import datetime

            return datetime(2026, 11, 26, next(horas), 0, 0, tzinfo=tz)

    monkeypatch.setattr(
        snap, "datetime", type("dt", (), {"now": Reloj.now, "strptime": __import__("datetime").datetime.strptime})
    )
    for _ in range(MAX_COPIAS + 2):
        copias.sacar(BOT)
    ids = [c.id for c in copias.lista(BOT)]
    assert len(ids) == MAX_COPIAS and ids[0] == f"20261126-{10 + MAX_COPIAS + 1}0000"


@pytest.mark.parametrize("malo", ["../x", "20261126-1000", "x" * 15, ""])
def test_un_id_de_copia_raro_no_toca_archivos(tmp_path: Path, malo: str) -> None:
    copias, _, _ = _copias(tmp_path)
    with pytest.raises(ComputadoraError):
        copias.volver(BOT, malo)
    with pytest.raises(ComputadoraError):
        copias.borrar(BOT, malo)


def test_borrar_la_computadora_borra_sus_copias(tmp_path: Path) -> None:
    copias, pcs, _ = _copias(tmp_path)
    copias.sacar(BOT)
    app = FastAPI()
    app.include_router(build_bot_computer_router(pcs, bot_existe=lambda b: b == BOT, instantaneas=copias))
    client = TestClient(app, base_url="http://127.0.0.1")
    assert len(client.get(f"/v1/bots/{BOT}/computer/snapshots").json()["snapshots"]) == 1
    assert client.request("DELETE", f"/v1/bots/{BOT}/computer", json={}).status_code == 200
    assert copias.lista(BOT) == []


def test_las_rutas_de_copias_piden_la_ventana_de_casa(tmp_path: Path) -> None:
    copias, pcs, _ = _copias(tmp_path)
    app = FastAPI()
    app.include_router(build_bot_computer_router(pcs, bot_existe=lambda b: b == BOT, instantaneas=copias))
    client = TestClient(app, base_url="http://127.0.0.1")
    ajeno = {"Origin": "https://evil.example"}
    assert client.post(f"/v1/bots/{BOT}/computer/snapshots", json={}, headers=ajeno).status_code == 403
    assert (
        client.post(
            f"/v1/bots/{BOT}/computer/snapshots", content="x", headers={"Content-Type": "text/plain"}
        ).status_code
        == 415
    )
    assert copias.lista(BOT) == []
    copia = client.post(f"/v1/bots/{BOT}/computer/snapshots", json={}).json()
    assert (
        client.post(f"/v1/bots/{BOT}/computer/snapshots/{copia['id']}/restore", json={}, headers=ajeno).status_code
        == 403
    )


def test_con_problemas_se_reinicia_sola_pero_no_en_bucle(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    docker = DockerConArchivos()
    pcs = Computadoras(BovedaPC(tmp_path / "host.json"), docker=docker)
    pcs.crear(BOT)
    docker.contenedor = {"Running": True, "Health": {"Status": "unhealthy"}}

    class HiloYa:
        def __init__(self, target, name, daemon):
            self._target = target

        def start(self):
            self._target()

    monkeypatch.setattr(modulo.threading, "Thread", HiloYa)
    reloj = iter([1000.0, 1010.0, 1000.0 + modulo.ESPERA_REINICIO + 1])
    monkeypatch.setattr(modulo.time, "monotonic", lambda: next(reloj))
    for _ in range(3):
        assert pcs.estado(BOT).estado == "con_problemas"
    reinicios = [p for p in docker.pedidos if p[0] == "restart"]
    assert len(reinicios) == 2  # la primera vez y pasada la espera; no en el medio


def test_una_computadora_vieja_copia_y_vuelve_con_su_propia_imagen(tmp_path: Path) -> None:
    # Creada antes de subir IMAGEN: la imagen nueva puede no estar armada en esa máquina, la suya sí.
    copias, _, docker = _copias(tmp_path)
    docker.imagen_del_contenedor = "daimon-pc:1"
    copia = copias.sacar(BOT)
    copias.volver(BOT, copia.id)
    auxiliares = [p for p in docker.pedidos if p[0] == "con_archivo"]
    assert len(auxiliares) == 2
    for pedido in auxiliares:
        assert "daimon-pc:1" in pedido and modulo.IMAGEN not in pedido
