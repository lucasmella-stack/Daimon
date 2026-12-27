"""Las computadoras de los bots en un servidor de la persona, por SSH.

Docker y los túneles se reemplazan por dobles; ssh-keyscan también. La prueba con un servidor SSH de
verdad (un contenedor con sshd) está descripta en la PR: esto cubre las reglas.
"""

from __future__ import annotations

import os
import stat
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.bot_computers import BovedaPC, ComputadoraError, Computadoras, _motivo_ssh
from daimon_host.bot_servers import CarpetaSsh, Servidor, ServidorError, Servidores, leer_direccion
from daimon_host.routes.bot_server_routes import build_bot_server_router
from tests.test_bot_computers import BOT, DockerFalso

# --- direcciones ------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("texto", "esperado"),
    [
        ("bot@mi-servidor.com", ("bot", "mi-servidor.com", 22)),
        ("deploy@203.0.113.7:2222", ("deploy", "203.0.113.7", 2222)),
        ("  root@Servidor.Example.COM  ", ("root", "servidor.example.com", 22)),
    ],
)
def test_una_direccion_valida(texto: str, esperado: tuple) -> None:
    assert leer_direccion(texto) == esperado


@pytest.mark.parametrize(
    "texto",
    [
        "servidor.com",  # falta el usuario
        "-oProxyCommand=touch /tmp/x@host",  # una opción de ssh disfrazada
        "root@-oProxyCommand=x",
        "root@host;rm -rf",
        "ro ot@host",
        "root@host:99999",
        "root@host:0",
        "",
    ],
)
def test_una_direccion_rara_no_pasa(texto: str) -> None:
    with pytest.raises(ServidorError):
        leer_direccion(texto)


# --- la lista y el envoltorio de ssh -----------------------------------------------------------------


def test_la_lista_se_guarda_sin_secretos_y_solo_para_la_persona(tmp_path: Path) -> None:
    servidores = Servidores(tmp_path / "host.json")
    nuevo = servidores.agregar("Mi servidor", "bot@ejemplo.com:2222")
    assert servidores.lista() == [nuevo] and nuevo.destino == "ssh://bot@ejemplo.com:2222"
    archivo = tmp_path / "bot-servers.json"
    assert stat.S_IMODE(archivo.stat().st_mode) == 0o600
    with pytest.raises(ServidorError):
        servidores.agregar("Otra vez", "bot@ejemplo.com:2222")
    servidores.quitar(nuevo.id)
    assert Servidores(tmp_path / "host.json").lista() == []


def test_el_ssh_de_daimon_no_pregunta_ni_acepta_huellas_desconocidas(tmp_path: Path) -> None:
    carpeta = CarpetaSsh(tmp_path / "con espacio")
    entorno = carpeta.entorno()
    envoltorio = (carpeta.bin / "ssh").read_text()
    assert "BatchMode=yes" in envoltorio and "StrictHostKeyChecking=yes" in envoltorio
    assert "accept-new" not in envoltorio and "StrictHostKeyChecking=no" not in envoltorio
    assert str(carpeta.conocidos).replace(" ", "\\ ") in envoltorio
    assert entorno["PATH"].split(os.pathsep)[0] == str(carpeta.bin)
    assert stat.S_IMODE((carpeta.bin / "ssh").stat().st_mode) == 0o700


# --- computadoras en un servidor ---------------------------------------------------------------------


class TunelesFalsos:
    def __init__(self) -> None:
        self.abiertos: dict[str, tuple[int, int]] = {}
        self.cerrados: list[str] = []

    def abrir(self, clave: str, servidor: Servidor, remotos: tuple[int, int]) -> tuple[int, int]:
        self.abiertos[clave] = remotos
        return (61001, 61002)

    def cerrar(self, clave: str) -> None:
        self.abiertos.pop(clave, None)
        self.cerrados.append(clave)

    def cerrar_todos(self) -> None:
        for clave in list(self.abiertos):
            self.cerrar(clave)


def _remotas(tmp_path: Path):
    servidores = Servidores(tmp_path / "host.json")
    servidor = servidores.agregar("Hetzner", "bot@ejemplo.com")
    local, remoto, tuneles = DockerFalso(), DockerFalso(), TunelesFalsos()
    destinos: list[str] = []

    def docker_para(s: Servidor) -> DockerFalso:
        destinos.append(s.destino)
        return remoto

    pcs = Computadoras(
        BovedaPC(tmp_path / "host.json"), docker=local, servidores=servidores, docker_para=docker_para, tuneles=tuneles
    )
    return pcs, servidor, local, remoto, tuneles, destinos


def test_una_computadora_en_un_servidor_se_crea_alla_y_se_ve_por_un_tunel(tmp_path: Path) -> None:
    pcs, servidor, local, remoto, tuneles, destinos = _remotas(tmp_path)
    estado = pcs.crear(BOT, servidor.id)
    assert any(p[0] == "run" for p in remoto.pedidos) and not any(p[0] == "run" for p in local.pedidos)
    assert set(destinos) == {"ssh://bot@ejemplo.com:22"}
    # Los puertos que ve la app son los del túnel, no los del servidor.
    assert (estado.vnc_port, estado.api_port) == (61001, 61002)
    assert tuneles.abiertos[BOT] == (49001, 49002)
    assert pcs.lugar(BOT) == servidor.id and pcs.nombre_del_lugar(BOT) == "Hetzner"
    assert pcs.visor(BOT, controlar=False).startswith("http://127.0.0.1:61001/")
    assert pcs.en_servidor(servidor.id) == [BOT]
    # Apagada, el túnel se cierra; borrada, también.
    pcs.apagar(BOT)
    assert BOT not in tuneles.abiertos
    pcs.borrar(BOT)
    assert pcs.en_servidor(servidor.id) == [] and pcs.lugar(BOT) is None


def test_un_servidor_que_no_esta_en_la_lista_no_se_usa(tmp_path: Path) -> None:
    pcs, *_ = _remotas(tmp_path)
    with pytest.raises(ComputadoraError):
        pcs.crear(BOT, "srv_000000000000")


def test_sin_docker_local_pero_con_servidores_igual_hay_donde_crearla(tmp_path: Path) -> None:
    class SinDocker(DockerFalso):
        def __call__(self, *args, timeout=60):
            raise ComputadoraError("Docker no está instalado en esta compu.")

    servidores = Servidores(tmp_path / "host.json")
    pcs = Computadoras(BovedaPC(tmp_path / "host.json"), docker=SinDocker(), servidores=servidores)
    assert not pcs.disponible()
    servidores.agregar("Hetzner", "bot@ejemplo.com")
    assert pcs.disponible() and pcs.estado(BOT).estado == "sin_crear"


@pytest.mark.parametrize(
    ("stderr", "dice"),
    [
        ("Host key verification failed.", "La huella del servidor cambió"),
        ("@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@", "La huella del servidor cambió"),
        ("bot@ejemplo.com: Permission denied (publickey).", "no aceptó tu llave"),
        ("sh: docker: command not found", "no está Docker"),
        (
            "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock",
            "grupo docker",
        ),
        ("ssh: Could not resolve hostname x: Name or service not known", "No se pudo llegar"),
        # El servidor apagado o fuera de la red (visto el 13/12 con el Debian de casa).
        ("ssh: connect to host 192.168.1.10 port 22: No route to host", "No se pudo llegar"),
        ("ssh: connect to host 10.0.0.2 port 22: Network is unreachable", "No se pudo llegar"),
        ("ssh: connect to host 10.0.0.2 port 22: Host is down", "No se pudo llegar"),
    ],
)
def test_los_errores_de_ssh_se_dicen_en_palabras(stderr: str, dice: str) -> None:
    assert dice in (_motivo_ssh(stderr) or "")


def test_un_servidor_que_no_contesta_no_se_le_echa_la_culpa_a_docker(tmp_path: Path) -> None:
    from daimon_host.bot_computers import Docker

    lento = tmp_path / "docker"
    lento.write_text("#!/bin/sh\nsleep 5\n")
    lento.chmod(0o755)
    with pytest.raises(ComputadoraError) as remoto:
        Docker(str(lento), destino="ssh://bot@ejemplo.com:22")("inspect", "x", timeout=1)
    assert "servidor" in str(remoto.value) and "Docker tardó" not in str(remoto.value)
    # En esta compu sigue siendo Docker el que tarda.
    with pytest.raises(ComputadoraError, match="Docker tardó"):
        Docker(str(lento))("inspect", "x", timeout=1)


# --- rutas ---------------------------------------------------------------------------------------------


class SshFalso:
    """Lo que las rutas usan de `CarpetaSsh`, sin red."""

    def __init__(self) -> None:
        self.claves = [("[ejemplo.com]:22 ssh-ed25519 AAAA", "ED25519 SHA256:buena")]
        self.confiadas: list[str] = []
        self.conocidos_de_antes: set[str] = set()

    def real(self, usuario, host, puerto):
        return host, puerto

    def conocido(self, host, puerto):
        return host in self.conocidos_de_antes or any(host in linea for linea in self.confiadas)

    def huellas(self, host, puerto):
        return self.claves

    def confiar(self, lineas):
        self.confiadas.extend(lineas)

    def olvidar(self, host, puerto):
        self.confiadas = [linea for linea in self.confiadas if host not in linea]

    def en_los_de_la_persona(self, host, puerto):
        return False

    def entorno(self):
        return dict(os.environ)


def _cliente(tmp_path: Path, *, prueba_falla: str | None = None):
    servidores = Servidores(tmp_path / "host.json")
    ssh = SshFalso()
    servidores.ssh = ssh  # type: ignore[assignment]
    probados: list[str] = []

    class Pcs(Computadoras):
        def probar_servidor(self, servidor: Servidor) -> None:
            probados.append(servidor.destino)
            if prueba_falla:
                raise ComputadoraError(prueba_falla)

    pcs = Pcs(BovedaPC(tmp_path / "host.json"), docker=DockerFalso(), servidores=servidores, tuneles=TunelesFalsos())
    app = FastAPI()
    app.include_router(build_bot_server_router(servidores, pcs))
    return TestClient(app, base_url="http://127.0.0.1"), servidores, ssh, probados


def test_agregar_pide_confirmar_la_huella_que_se_vio(tmp_path: Path) -> None:
    client, servidores, ssh, probados = _cliente(tmp_path)
    vista = client.post("/v1/bot-servers/fingerprint", json={"address": "bot@ejemplo.com"}).json()
    assert vista == {"address": "bot@ejemplo.com:22", "known": False, "fingerprints": ["ED25519 SHA256:buena"]}
    # Sin confirmar o con otra huella, nada se confía ni se guarda.
    for huellas in ([], ["ED25519 SHA256:otra"]):
        r = client.post("/v1/bot-servers", json={"name": "H", "address": "bot@ejemplo.com", "fingerprints": huellas})
        assert r.status_code == 400 and "huella" in r.json()["detail"]
    assert ssh.confiadas == [] and servidores.lista() == [] and probados == []
    r = client.post(
        "/v1/bot-servers", json={"name": "Hetzner", "address": "bot@ejemplo.com", "fingerprints": vista["fingerprints"]}
    )
    assert r.status_code == 201 and r.json()["name"] == "Hetzner"
    assert ssh.confiadas == ["[ejemplo.com]:22 ssh-ed25519 AAAA"] and probados == ["ssh://bot@ejemplo.com:22"]


def test_un_servidor_que_ya_conocias_no_pide_huella(tmp_path: Path) -> None:
    client, servidores, ssh, _ = _cliente(tmp_path)
    ssh.conocidos_de_antes.add("ejemplo.com")
    assert client.post("/v1/bot-servers/fingerprint", json={"address": "bot@ejemplo.com"}).json()["known"] is True
    assert client.post("/v1/bot-servers", json={"address": "bot@ejemplo.com"}).status_code == 201
    assert ssh.confiadas == []


def test_si_no_se_puede_usar_docker_alla_no_se_guarda(tmp_path: Path) -> None:
    client, servidores, ssh, _ = _cliente(tmp_path, prueba_falla="En el servidor no está Docker.")
    r = client.post("/v1/bot-servers", json={"address": "bot@ejemplo.com", "fingerprints": ["ED25519 SHA256:buena"]})
    assert r.status_code == 400 and r.json()["detail"] == "En el servidor no está Docker."
    assert servidores.lista() == []
    # La huella no quedó confiada: el próximo intento la vuelve a mostrar.
    assert ssh.confiadas == []
    assert client.post("/v1/bot-servers/fingerprint", json={"address": "bot@ejemplo.com"}).json()["known"] is False


def test_volver_a_confirmar_la_huella_cambia_la_copia_de_daimon(tmp_path: Path) -> None:
    client, servidores, ssh, _ = _cliente(tmp_path)
    servidor = servidores.agregar("Hetzner", "bot@ejemplo.com")
    ssh.confiadas = ["[ejemplo.com]:22 ssh-ed25519 VIEJA"]
    ssh.claves = [("[ejemplo.com]:22 ssh-ed25519 NUEVA", "ED25519 SHA256:nueva")]
    assert client.post(f"/v1/bot-servers/{servidor.id}/fingerprint", json={}).json() == {
        "fingerprints": ["ED25519 SHA256:nueva"]
    }
    assert (
        client.post(f"/v1/bot-servers/{servidor.id}/trust", json={"fingerprints": ["ED25519 SHA256:otra"]}).status_code
        == 400
    )
    assert ssh.confiadas == ["[ejemplo.com]:22 ssh-ed25519 VIEJA"]
    assert (
        client.post(f"/v1/bot-servers/{servidor.id}/trust", json={"fingerprints": ["ED25519 SHA256:nueva"]}).status_code
        == 200
    )
    assert ssh.confiadas == ["[ejemplo.com]:22 ssh-ed25519 NUEVA"]


def test_no_se_quita_un_servidor_con_computadoras(tmp_path: Path) -> None:
    client, servidores, _, _ = _cliente(tmp_path)
    servidor = servidores.agregar("Hetzner", "bot@ejemplo.com")
    BovedaPC(tmp_path / "host.json").guardar(BOT, {"vnc": "x", "token": "y", "lugar": servidor.id})
    r = client.request("DELETE", f"/v1/bot-servers/{servidor.id}", json={})
    assert r.status_code == 409 and servidores.lista() == [servidor]
    BovedaPC(tmp_path / "host.json").borrar(BOT)
    assert client.request("DELETE", f"/v1/bot-servers/{servidor.id}", json={}).status_code == 200


def test_una_pagina_web_no_agrega_servidores(tmp_path: Path) -> None:
    client, servidores, _, _ = _cliente(tmp_path)
    ajeno = {"Origin": "https://evil.example"}
    assert (
        client.post("/v1/bot-servers/fingerprint", json={"address": "bot@ejemplo.com"}, headers=ajeno).status_code
        == 403
    )
    # Un formulario de texto plano con JSON adentro (lo que una página puede mandar sin preguntar).
    cuerpo = '{"address": "bot@ejemplo.com", "fingerprints": ["ED25519 SHA256:buena"]}'
    r = client.post("/v1/bot-servers", content=cuerpo, headers={"Content-Type": "text/plain"})
    assert r.status_code in (415, 422) and servidores.lista() == []


def test_una_lista_con_campos_de_mas_no_rompe(tmp_path: Path) -> None:
    import json as _json

    (tmp_path / "bot-servers.json").write_text(
        _json.dumps(
            [{"id": "srv_0123456789ab", "nombre": "A", "usuario": "bot", "host": "a.com", "puerto": 22, "otro": 1}]
        )
    )
    assert [s.nombre for s in Servidores(tmp_path / "host.json").lista()] == ["A"]


def test_el_envoltorio_no_se_reescribe_si_no_cambio(tmp_path: Path) -> None:
    carpeta = CarpetaSsh(tmp_path)
    carpeta.preparar()
    antes = (carpeta.bin / "ssh").stat().st_ino
    carpeta.preparar()
    assert (carpeta.bin / "ssh").stat().st_ino == antes


def test_al_actualizar_una_computadora_de_un_servidor_el_tunel_viejo_se_cierra(tmp_path: Path) -> None:
    # El contenedor nuevo tiene otros puertos allá: el túnel a los de antes ya no lleva a nada.
    pcs, servidor, _, remoto, tuneles, _ = _remotas(tmp_path)
    pcs.crear(BOT, servidor.id)
    remoto.imagen_del_contenedor = "daimon-pc:1"
    tuneles.cerrados.clear()
    pcs.actualizar(BOT)
    assert BOT in tuneles.cerrados
