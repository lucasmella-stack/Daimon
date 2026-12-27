"""Los archivos de la computadora de un bot: se listan y se bajan, sin salir de su carpeta."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.bot_computers import BovedaPC, ComputadoraError, Computadoras
from daimon_host.routes.bot_computer_routes import build_bot_computer_router
from tests.test_bot_computers import BOT, DockerFalso

#: La carpeta del bot: ruta relativa a /home/bot -> contenido (None = carpeta).
CARPETA: dict[str, bytes | None] = {
    "Descargas": None,
    "Descargas/informe.pdf": b"%PDF-1.7 hola",
    "Descargas/fotos": None,
    "notas.txt": b"hola",
    ".config": None,
    ".config/chromium": None,
}


class DockerConArchivos(DockerFalso):
    """El falso de siempre, más `exec` con `find` y `cat` sobre una carpeta en memoria."""

    def __init__(self) -> None:
        super().__init__()
        self.archivos = dict(CARPETA)
        self.enlaces = {"atajo"}
        self.exec_pedidos: list[tuple[str, ...]] = []

    def _tipo(self, rel: str) -> str | None:
        if rel in self.enlaces:
            return "l"
        if rel == "":
            return "d"
        if rel not in self.archivos:
            return None
        return "d" if self.archivos[rel] is None else "f"

    def __call__(self, *args: str, timeout: int = 60) -> subprocess.CompletedProcess[str]:
        if args[0] != "exec":
            return super().__call__(*args, timeout=timeout)
        self.exec_pedidos.append(args)
        comando = list(args[args.index("find") :]) if "find" in args else []
        ruta = comando[2]
        assert ruta.startswith("/home/bot")
        rel = ruta.removeprefix("/home/bot").strip("/")
        tipo = self._tipo(rel)
        if tipo is None:
            return subprocess.CompletedProcess(args, 1, "", f"find: '{ruta}': No such file or directory")
        if "-maxdepth" in comando and comando[comando.index("-maxdepth") + 1] == "0":
            tamano = len(self.archivos.get(rel) or b"")
            return subprocess.CompletedProcess(args, 0, f"{tipo}\t{tamano}\n", "")
        lineas = []
        for nombre, contenido in self.archivos.items():
            padre, _, hoja = nombre.rpartition("/")
            if padre != rel or hoja.startswith("."):
                continue
            t = "d" if contenido is None else "f"
            lineas.append(f"{t}\t{len(contenido or b'')}\t1765000000.5\t{hoja}")
        if rel == "":
            lineas.append("l\t9\t1765000000.5\tatajo")
        return subprocess.CompletedProcess(args, 0, "\n".join(lineas) + "\n", "")

    def con_archivo(self, *args: str, entrada=None, salida=None, timeout: int = 900):
        self.exec_pedidos.append(args)
        assert args[0] == "exec" and "cat" in args
        rel = args[-1].removeprefix("/home/bot/")
        assert salida is not None
        Path(salida).write_bytes(self.archivos[rel] or b"")
        return subprocess.CompletedProcess(args, 0, b"", b"")


def _pcs(tmp_path: Path) -> tuple[Computadoras, DockerConArchivos]:
    docker = DockerConArchivos()
    pcs = Computadoras(BovedaPC(tmp_path / "host.json"), docker=docker)
    pcs.crear(BOT)
    return pcs, docker


def test_lista_la_carpeta_sin_lo_oculto_y_con_carpetas_primero(tmp_path: Path) -> None:
    pcs, _ = _pcs(tmp_path)
    lista = pcs.archivos(BOT, "")
    assert [a["name"] for a in lista] == ["Descargas", "atajo", "notas.txt"]
    assert lista[0]["type"] == "dir"
    assert lista[2] == {"name": "notas.txt", "type": "file", "size": 4, "modified": 1765000000.5}


def test_corre_como_el_usuario_del_bot_y_no_sigue_enlaces(tmp_path: Path) -> None:
    pcs, docker = _pcs(tmp_path)
    pcs.archivos(BOT, "Descargas")
    pedido = docker.exec_pedidos[-1]
    assert pedido[:6] == ("exec", "-u", "bot", "-e", "LC_ALL=C", f"daimon-pc-{BOT}")
    assert "-P" in pedido
    assert "/home/bot/Descargas" in pedido


@pytest.mark.parametrize("ruta", ["..", "../etc", "Descargas/../../etc", "/etc", ".config", "Descargas/.x", "a\x00b"])
def test_no_sale_de_su_carpeta_ni_entra_a_lo_oculto(tmp_path: Path, ruta: str) -> None:
    pcs, docker = _pcs(tmp_path)
    antes = len(docker.exec_pedidos)
    with pytest.raises(ComputadoraError):
        pcs.archivos(BOT, ruta)
    with pytest.raises(ComputadoraError):
        pcs.bajar(BOT, ruta, tmp_path / "salida")
    assert len(docker.exec_pedidos) == antes


def test_carpeta_que_no_existe_lo_dice(tmp_path: Path) -> None:
    pcs, _ = _pcs(tmp_path)
    with pytest.raises(ComputadoraError, match="no existe"):
        pcs.archivos(BOT, "Nada")


def test_baja_un_archivo_y_devuelve_su_nombre(tmp_path: Path) -> None:
    pcs, _ = _pcs(tmp_path)
    salida = tmp_path / "salida"
    assert pcs.bajar(BOT, "Descargas/informe.pdf", salida) == "informe.pdf"
    assert salida.read_bytes() == b"%PDF-1.7 hola"


@pytest.mark.parametrize("ruta", ["Descargas", "atajo", "", "no-esta.txt"])
def test_no_baja_carpetas_ni_enlaces(tmp_path: Path, ruta: str) -> None:
    pcs, _ = _pcs(tmp_path)
    with pytest.raises(ComputadoraError):
        pcs.bajar(BOT, ruta, tmp_path / "salida")


def test_apagada_no_lista(tmp_path: Path) -> None:
    pcs, _ = _pcs(tmp_path)
    pcs.apagar(BOT)
    with pytest.raises(ComputadoraError, match="encendida"):
        pcs.archivos(BOT, "")


def _cliente(tmp_path: Path) -> TestClient:
    pcs, _ = _pcs(tmp_path)
    app = FastAPI()
    app.include_router(build_bot_computer_router(pcs, bot_existe=lambda b: b == BOT))
    return TestClient(app, base_url="http://127.0.0.1:8082")


def test_rutas_listan_y_bajan(tmp_path: Path) -> None:
    cliente = _cliente(tmp_path)
    lista = cliente.get(f"/v1/bots/{BOT}/computer/files", params={"path": "Descargas"})
    assert lista.status_code == 200
    assert [a["name"] for a in lista.json()["files"]] == ["fotos", "informe.pdf"]
    bajada = cliente.get(f"/v1/bots/{BOT}/computer/files/download", params={"path": "Descargas/informe.pdf"})
    assert bajada.status_code == 200
    assert bajada.content == b"%PDF-1.7 hola"
    assert "informe.pdf" in bajada.headers["content-disposition"]


def test_rutas_rechazan_salir_y_pedidos_de_afuera(tmp_path: Path) -> None:
    cliente = _cliente(tmp_path)
    assert cliente.get(f"/v1/bots/{BOT}/computer/files", params={"path": "../etc"}).status_code == 409
    ajena = cliente.get(
        f"/v1/bots/{BOT}/computer/files/download",
        params={"path": "notas.txt"},
        headers={"origin": "https://evil.example"},
    )
    assert ajena.status_code == 403


def test_guardar_lo_copia_a_descargas_sin_pisar(tmp_path: Path) -> None:
    pcs, _ = _pcs(tmp_path)
    descargas = tmp_path / "Descargas"
    app = FastAPI()
    app.include_router(build_bot_computer_router(pcs, bot_existe=lambda b: b == BOT, descargas=lambda: descargas))
    cliente = TestClient(app, base_url="http://127.0.0.1:8082")
    pedido = {"path": "Descargas/informe.pdf"}
    primera = cliente.post(f"/v1/bots/{BOT}/computer/files/save", json=pedido)
    segunda = cliente.post(f"/v1/bots/{BOT}/computer/files/save", json=pedido)
    assert primera.status_code == 200, primera.text
    uno, dos = Path(primera.json()["saved"]), Path(segunda.json()["saved"])
    assert uno.parent == dos.parent == descargas / "Daimon" / BOT
    assert uno != dos
    assert uno.read_bytes() == dos.read_bytes() == b"%PDF-1.7 hola"
    assert cliente.post(f"/v1/bots/{BOT}/computer/files/save", json={"path": "../x"}).status_code == 409
    assert not list(descargas.rglob("x"))
