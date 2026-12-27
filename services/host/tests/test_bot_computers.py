"""La computadora de cada bot: un contenedor encerrado, con puertos sólo en loopback y claves que no se ven."""

from __future__ import annotations

import json
import subprocess
import time
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.bot_computers import IMAGEN, BovedaPC, ComputadoraError, Computadoras
from daimon_host.routes.bot_computer_routes import build_bot_computer_router

BOT = "bot_abc123"


class DockerFalso:
    """Hace de CLI de docker: guarda los pedidos y contesta como el de verdad."""

    def __init__(self, *, imagen: bool = True, falla_run: bool = False) -> None:
        self.pedidos: list[tuple[str, ...]] = []
        self.imagen = imagen
        self.falla_run = falla_run
        self.contenedor: dict | None = None
        self.red = False
        self.caido = False
        #: La imagen con la que se creó el contenedor (la de `run`).
        self.imagen_del_contenedor: str | None = None

    def __call__(self, *args: str, timeout: int = 60) -> subprocess.CompletedProcess[str]:
        self.pedidos.append(args)
        ok = subprocess.CompletedProcess(args, 0, "", "")
        mal = subprocess.CompletedProcess(args, 1, "", "error")
        if args[0] == "version":
            return subprocess.CompletedProcess(args, 0, "29.1.3", "")
        if args[:2] == ("image", "inspect"):
            return ok if self.imagen else mal
        if args[0] == "build":
            self.imagen = True
            return ok
        if args[0] == "run":
            if self.falla_run:
                return mal
            self.contenedor = {"Running": True, "Health": {"Status": "healthy"}}
            self.imagen_del_contenedor = args[-1]
            return ok
        if args[:2] == ("network", "inspect"):
            return ok if self.red else mal
        if args[:2] == ("network", "create"):
            self.red = True
            return ok
        if args[0] == "inspect":
            if self.caido:
                return subprocess.CompletedProcess(args, 1, "", "Cannot connect to the Docker daemon")
            if self.contenedor is None:
                return subprocess.CompletedProcess(args, 1, "", "error: no such object: x")
            datos = [
                {
                    "State": self.contenedor,
                    "Config": {"Image": self.imagen_del_contenedor},
                    "NetworkSettings": {
                        "Ports": {
                            "6080/tcp": [{"HostIp": "127.0.0.1", "HostPort": "49001"}],
                            "8090/tcp": [{"HostIp": "127.0.0.1", "HostPort": "49002"}],
                        }
                    },
                }
            ]
            return subprocess.CompletedProcess(args, 0, json.dumps(datos), "")
        if args[0] == "stop":
            self.contenedor = {"Running": False}
            return ok
        if args[0] == "start":
            self.contenedor = {"Running": True, "Health": {"Status": "starting"}}
            return ok
        if args[0] == "rm":
            self.contenedor = None
            return ok
        if args[:2] == ("volume", "rm"):
            return ok
        return mal


def _pcs(tmp_path: Path, **kwargs) -> tuple[Computadoras, DockerFalso]:
    docker = DockerFalso(**kwargs)
    return Computadoras(BovedaPC(tmp_path / "host.json"), docker=docker), docker


def test_creating_locks_the_container_down(tmp_path: Path) -> None:
    pcs, docker = _pcs(tmp_path)
    estado = pcs.crear(BOT)
    assert estado.estado == "encendida" and estado.vnc_port == 49001 and estado.api_port == 49002
    run = next(p for p in docker.pedidos if p[0] == "run")
    texto = " ".join(run)
    for bandera in (
        "--cap-drop ALL",
        "--security-opt no-new-privileges",
        "--memory 2g",
        "--memory-swap 2g",
        "--pids-limit 1024",
        "--restart unless-stopped",
        f"--name daimon-pc-{BOT}",
        f"--volume daimon-pc-{BOT}:/home/bot",
        "--dns 1.1.1.1",
        "--dns-search .",
        "--network daimon-pc",
    ):
        assert bandera in texto, bandera
    # Sólo lo que red.sh necesita para poner las reglas y pasar a `bot`; nada más.
    agregadas = [run[i + 1] for i, a in enumerate(run) if a == "--cap-add"]
    assert sorted(agregadas) == ["NET_ADMIN", "SETGID", "SETUID"]
    # Los puertos, sólo en el loopback de la máquina; nada de --privileged, del socket de docker ni de carpetas del host.
    assert [run[i + 1] for i, a in enumerate(run) if a == "--publish"] == ["127.0.0.1::6080", "127.0.0.1::8090"]
    assert "--privileged" not in run and "docker.sock" not in texto and "--network host" not in texto
    assert run[-1] == IMAGEN


def test_secrets_are_per_computer_and_encrypted(tmp_path: Path) -> None:
    pcs, docker = _pcs(tmp_path)
    pcs.crear(BOT)
    secretos = BovedaPC(tmp_path / "host.json").secretos(BOT)
    assert len(secretos["vnc"]) == 8 and len(secretos["token"]) >= 40
    archivo = (tmp_path / "bot-computers.json").read_text(encoding="utf-8")
    assert secretos["vnc"] not in archivo and secretos["token"] not in archivo
    otro, _ = _pcs(tmp_path / "otra")
    (tmp_path / "otra").mkdir()
    otro.crear("bot_otro")
    assert BovedaPC(tmp_path / "otra" / "host.json").secretos("bot_otro") != secretos


def test_the_viewer_is_view_only_until_the_person_takes_control(tmp_path: Path) -> None:
    pcs, _ = _pcs(tmp_path)
    pcs.crear(BOT)
    secretos = BovedaPC(tmp_path / "host.json").secretos(BOT)
    url = pcs.visor(BOT, controlar=False)
    assert (
        url.startswith("http://127.0.0.1:49001/vnc.html?")
        and "view_only=1" in url
        and f"password={secretos['vnc']}" in url
    )
    assert "view_only=0" in pcs.visor(BOT, controlar=True)
    assert pcs.control(BOT) == "bot"
    assert pcs.tomar(BOT, True) == "persona" and pcs.control(BOT) == "persona"
    assert pcs.tomar(BOT, False) == "bot"


def test_the_image_is_built_the_first_time(tmp_path: Path) -> None:
    pcs, docker = _pcs(tmp_path, imagen=False)
    pcs.crear(BOT)
    assert any(p[0] == "build" for p in docker.pedidos)
    otra, docker2 = _pcs(tmp_path / "b")
    (tmp_path / "b").mkdir()
    otra.crear(BOT)
    assert not any(p[0] == "build" for p in docker2.pedidos)


def test_a_failed_run_leaves_no_secrets(tmp_path: Path) -> None:
    pcs, _ = _pcs(tmp_path, falla_run=True)
    with pytest.raises(ComputadoraError, match="No se pudo crear"):
        pcs.crear(BOT)
    assert BovedaPC(tmp_path / "host.json").secretos(BOT) is None


def test_lifecycle(tmp_path: Path) -> None:
    pcs, docker = _pcs(tmp_path)
    assert pcs.estado(BOT).estado == "sin_crear"
    with pytest.raises(ComputadoraError, match="todavía no tiene"):
        pcs.encender(BOT)
    pcs.crear(BOT)
    with pytest.raises(ComputadoraError, match="ya tiene"):
        pcs.crear(BOT)
    pcs.tomar(BOT, True)
    assert pcs.apagar(BOT).estado == "apagada"
    assert pcs.control(BOT) == "bot"
    with pytest.raises(ComputadoraError, match="no está encendida"):
        pcs.visor(BOT, controlar=False)
    assert pcs.encender(BOT).estado == "arrancando"
    pcs.borrar(BOT)
    assert pcs.estado(BOT).estado == "sin_crear"
    assert ("volume", "rm", f"daimon-pc-{BOT}") in docker.pedidos
    assert BovedaPC(tmp_path / "host.json").secretos(BOT) is None


def test_a_bad_bot_id_never_reaches_docker(tmp_path: Path) -> None:
    pcs, docker = _pcs(tmp_path)
    for malo in ("../x", "a b", "", "-rm"):
        with pytest.raises(ComputadoraError):
            pcs.estado(malo)
    assert docker.pedidos == []


def _cliente(tmp_path: Path, **kwargs):
    pcs, docker = _pcs(tmp_path, **kwargs)
    app = FastAPI()
    app.include_router(build_bot_computer_router(pcs, bot_existe=lambda b: b == BOT))
    return TestClient(app, base_url="http://127.0.0.1"), pcs, docker


def test_the_routes_create_in_the_background_and_report(tmp_path: Path) -> None:
    client, pcs, docker = _cliente(tmp_path, imagen=False)
    assert client.get(f"/v1/bots/{BOT}/computer").json()["state"] == "sin_crear"
    creando = client.post(f"/v1/bots/{BOT}/computer", json={}).json()
    assert creando["state"] in ("creando", "encendida")
    for _ in range(100):
        if client.get(f"/v1/bots/{BOT}/computer").json()["state"] == "encendida":
            break
        time.sleep(0.02)
    assert client.get(f"/v1/bots/{BOT}/computer").json() == {
        "exists": True,
        "state": "encendida",
        "control": "bot",
        "request": None,
        "error": None,
        "docker": True,
        "server": None,
        "outdated": False,
    }
    visor = client.get(f"/v1/bots/{BOT}/computer/viewer").json()
    assert visor["control"] == "bot" and "view_only=1" in visor["url"]
    assert client.post(f"/v1/bots/{BOT}/computer/control", json={"person": True}).json() == {"control": "persona"}
    assert "view_only=0" in client.get(f"/v1/bots/{BOT}/computer/viewer").json()["url"]
    assert client.post(f"/v1/bots/{BOT}/computer/stop", json={}).json()["state"] == "apagada"
    assert client.request("DELETE", f"/v1/bots/{BOT}/computer", json={}).json()["state"] == "sin_crear"
    assert client.get("/v1/bots/otro/computer").status_code == 404


def test_a_web_page_cannot_touch_the_computer(tmp_path: Path) -> None:
    client, pcs, docker = _cliente(tmp_path)
    pcs.crear(BOT)
    ajeno = {"Origin": "https://evil.example"}
    assert client.get(f"/v1/bots/{BOT}/computer/viewer", headers=ajeno).status_code == 403
    assert client.post(f"/v1/bots/{BOT}/computer/stop", headers=ajeno).status_code == 403
    assert client.delete(f"/v1/bots/{BOT}/computer", headers=ajeno).status_code == 403
    assert client.post(f"/v1/bots/{BOT}/computer/control", headers=ajeno, json={"person": True}).status_code == 403
    # Un formulario simple (sin Origin en algunos navegadores viejos, o texto plano) no alcanza.
    assert (
        client.post(f"/v1/bots/{BOT}/computer/stop", content="x", headers={"Content-Type": "text/plain"}).status_code
        == 415
    )
    assert client.post(f"/v1/bots/{BOT}/computer/stop").status_code == 415
    assert pcs.estado(BOT).estado == "encendida"
    rebinding = TestClient(client.app, base_url="http://evil.example")
    assert rebinding.get(f"/v1/bots/{BOT}/computer/viewer").status_code == 403
    # El estado no lleva la clave: ése sí lo puede leer cualquiera que llegue al host.
    secretos = BovedaPC(tmp_path / "host.json").secretos(BOT)
    assert secretos["vnc"] not in client.get(f"/v1/bots/{BOT}/computer").text


def test_without_docker_the_route_says_so(tmp_path: Path) -> None:
    class SinDocker(DockerFalso):
        def __call__(self, *args, timeout=60):
            raise ComputadoraError("Docker no está instalado en esta compu.")

    pcs = Computadoras(BovedaPC(tmp_path / "host.json"), docker=SinDocker())
    app = FastAPI()
    app.include_router(build_bot_computer_router(pcs, bot_existe=lambda b: True))
    assert TestClient(app, base_url="http://127.0.0.1").get(f"/v1/bots/{BOT}/computer").json()["state"] == "sin_docker"


def test_the_host_mounts_the_routes(tmp_path: Path) -> None:
    from daimon_host.backends import StubBackend
    from daimon_host.server import create_app

    app = create_app(local_backend=StubBackend(), cloud_backend=None, config_path=tmp_path / "host.json")
    assert TestClient(app, base_url="http://127.0.0.1").get(f"/v1/bots/{BOT}/computer").status_code == 404


def test_the_network_isolates_computers_from_each_other(tmp_path: Path) -> None:
    pcs, docker = _pcs(tmp_path)
    pcs.crear(BOT)
    crear = next(p for p in docker.pedidos if p[:2] == ("network", "create"))
    assert "com.docker.network.bridge.enable_icc=false" in crear and crear[-1] == "daimon-pc"
    # La segunda ya la encuentra hecha.
    pcs.borrar(BOT)
    pcs.crear(BOT)
    assert sum(1 for p in docker.pedidos if p[:2] == ("network", "create")) == 1


def test_a_docker_hiccup_does_not_look_like_no_computer(tmp_path: Path) -> None:
    pcs, docker = _pcs(tmp_path)
    pcs.crear(BOT)
    antes = BovedaPC(tmp_path / "host.json").secretos(BOT)
    docker.caido = True
    with pytest.raises(ComputadoraError):
        pcs.crear(BOT)
    docker.caido = False
    assert BovedaPC(tmp_path / "host.json").secretos(BOT) == antes


def test_the_computer_uses_the_house_time_zone(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_TZ", "Europe/Madrid")
    pcs, docker = _pcs(tmp_path)
    pcs.crear(BOT)
    run = next(p for p in docker.pedidos if p[0] == "run")
    assert "TZ=Europe/Madrid" in run
    # Una zona rara no llega como argumento de docker.
    monkeypatch.setenv("DAIMON_TZ", "Europe/Madrid --privileged")
    pcs.borrar(BOT)
    pcs.crear(BOT)
    run = [p for p in docker.pedidos if p[0] == "run"][-1]
    assert "TZ=UTC" in run


def test_taking_control_tells_the_computer(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import daimon_host.bot_computers as modulo

    avisos: list[tuple[str, dict, str]] = []

    class Respuesta:
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def read(self) -> bytes:
            return b"{}"

    def abrir(pedido, timeout):
        avisos.append((pedido.full_url, json.loads(pedido.data), pedido.headers["Authorization"]))
        return Respuesta()

    monkeypatch.setattr(modulo._SIN_PROXY, "open", abrir)
    pcs, _ = _pcs(tmp_path)
    pcs.crear(BOT)
    token = BovedaPC(tmp_path / "host.json").secretos(BOT)["token"]
    pcs.tomar(BOT, True)
    pcs.tomar(BOT, False)
    assert avisos == [
        ("http://127.0.0.1:49002/control", {"persona": True}, f"Bearer {token}"),
        ("http://127.0.0.1:49002/control", {"persona": False}, f"Bearer {token}"),
    ]
    # Apagada no hay a quién avisar, y no se rompe.
    pcs.apagar(BOT)
    assert pcs.tomar(BOT, True) == "persona" and len(avisos) == 2


def _env(pedido: tuple[str, ...], nombre: str) -> str:
    valores = [pedido[i + 1] for i, a in enumerate(pedido) if a == "--env" and pedido[i + 1].startswith(f"{nombre}=")]
    assert len(valores) == 1
    return valores[0]


def test_an_old_computer_updates_keeping_its_folder_and_its_keys(tmp_path: Path) -> None:
    pcs, docker = _pcs(tmp_path)
    pcs.crear(BOT)
    primera = next(p for p in docker.pedidos if p[0] == "run")
    assert not pcs.estado(BOT).vieja
    docker.imagen_del_contenedor = "daimon-pc:1"  # creada con el escritorio de antes
    estado = pcs.estado(BOT)
    assert estado.vieja and estado.publico()["outdated"] is True

    docker.pedidos.clear()
    assert pcs.actualizar(BOT).estado == "encendida"
    assert ("rm", "--force", f"daimon-pc-{BOT}") in docker.pedidos
    assert not any(p[:2] == ("volume", "rm") for p in docker.pedidos), "la carpeta del bot no se toca"
    segunda = next(p for p in docker.pedidos if p[0] == "run")
    assert f"daimon-pc-{BOT}:/home/bot" in segunda and segunda[-1] == IMAGEN
    # Las mismas claves: la app y el bot siguen entrando como antes.
    assert _env(segunda, "VNC_PASSWORD") == _env(primera, "VNC_PASSWORD")
    assert _env(segunda, "PC_TOKEN") == _env(primera, "PC_TOKEN")
    assert not pcs.estado(BOT).vieja


def test_updating_builds_the_new_image_before_removing_anything(tmp_path: Path) -> None:
    pcs, docker = _pcs(tmp_path)
    pcs.crear(BOT)
    docker.imagen, docker.imagen_del_contenedor = False, "daimon-pc:1"
    docker.pedidos.clear()
    pcs.actualizar(BOT)
    orden = [p[0] for p in docker.pedidos if p[0] in ("build", "rm", "run")]
    assert orden == ["build", "rm", "run"]


def test_a_failed_update_keeps_the_keys_and_the_folder(tmp_path: Path) -> None:
    pcs, docker = _pcs(tmp_path)
    pcs.crear(BOT)
    claves = BovedaPC(tmp_path / "host.json").secretos(BOT)
    docker.imagen_del_contenedor, docker.falla_run = "daimon-pc:1", True
    with pytest.raises(ComputadoraError, match="No se pudo crear"):
        pcs.actualizar(BOT)
    assert BovedaPC(tmp_path / "host.json").secretos(BOT) == claves
    assert not any(p[:2] == ("volume", "rm") for p in docker.pedidos)


def test_it_does_not_update_while_you_are_using_it(tmp_path: Path) -> None:
    pcs, docker = _pcs(tmp_path)
    pcs.crear(BOT)
    docker.imagen_del_contenedor = "daimon-pc:1"
    pcs.tomar(BOT, True)
    with pytest.raises(ComputadoraError, match="control"):
        pcs.actualizar(BOT)
    assert not any(p[0] == "rm" for p in docker.pedidos)


def test_an_up_to_date_computer_is_not_rebuilt(tmp_path: Path) -> None:
    pcs, docker = _pcs(tmp_path)
    pcs.crear(BOT)
    docker.pedidos.clear()
    with pytest.raises(ComputadoraError, match="al día"):
        pcs.actualizar(BOT)
    assert not any(p[0] == "rm" for p in docker.pedidos)


def test_the_update_route_runs_in_the_background(tmp_path: Path) -> None:
    client, pcs, docker = _cliente(tmp_path)
    pcs.crear(BOT)
    docker.imagen_del_contenedor = "daimon-pc:1"
    assert client.get(f"/v1/bots/{BOT}/computer").json()["outdated"] is True
    assert client.post(f"/v1/bots/{BOT}/computer/update", json={}).json()["state"] in ("creando", "encendida")
    for _ in range(100):
        vista = client.get(f"/v1/bots/{BOT}/computer").json()
        if vista["state"] == "encendida":
            break
        time.sleep(0.02)
    assert vista["state"] == "encendida" and vista["outdated"] is False
    assert client.post("/v1/bots/otro/computer/update", json={}).status_code == 404


def test_if_you_take_control_while_the_image_builds_the_update_stops(tmp_path: Path) -> None:
    # Armar la imagen tarda minutos: si en ese rato la tomaste, no se te cierra en la cara.
    pcs, docker = _pcs(tmp_path)
    pcs.crear(BOT)
    docker.imagen, docker.imagen_del_contenedor = False, "daimon-pc:1"
    armar = pcs.construir_imagen

    def armar_y_tomarla(d) -> None:
        armar(d)
        pcs.tomar(BOT, True)

    pcs.construir_imagen = armar_y_tomarla  # type: ignore[method-assign]
    with pytest.raises(ComputadoraError, match="control"):
        pcs.actualizar(BOT)
    assert not any(p[0] == "rm" for p in docker.pedidos)


def test_borrar_la_computadora_borra_su_bóveda(tmp_path: Path) -> None:
    from daimon_host.bot_vault import BovedaBot

    pcs, docker = _pcs(tmp_path)
    boveda = BovedaBot(tmp_path / "host.json")
    boveda.agregar(BOT, "GitHub", "github.com", "lucas", "clave")
    boveda.agregar("bot_otro", "GitHub", "github.com", "lucas", "clave")
    app = FastAPI()
    app.include_router(build_bot_computer_router(pcs, bot_existe=lambda b: b == BOT, boveda=boveda))
    client = TestClient(app, base_url="http://127.0.0.1")
    pcs.crear(BOT)
    pcs.apagar(BOT)
    assert client.request("DELETE", f"/v1/bots/{BOT}/computer", json={}).status_code == 200
    assert boveda.lista(BOT) == []
    assert len(boveda.lista("bot_otro")) == 1, "la de otro bot no se toca"


def test_saying_done_without_taking_control_clears_the_request(tmp_path: Path) -> None:
    pcs, _ = _pcs(tmp_path)
    pcs.crear(BOT)
    pcs.pedir_control(BOT, "Cerrá la ventana")
    pcs.tomar(BOT, False)
    assert pcs.pedido(BOT) is None
