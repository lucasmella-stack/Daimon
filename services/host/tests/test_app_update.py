"""Actualizar la app instalada con un clic (pedido de Lucas, 28/12)."""

from __future__ import annotations

import hashlib
import subprocess
import time

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host import app_update
from daimon_host.app_update import AppUpdater, build_app_update_router, installed_version, is_newer

DEB = b"un paquete de mentira" * 1000
SUM = hashlib.sha256(DEB).hexdigest()


class GitHub:
    """El sitio de las versiones, de mentira."""

    def __init__(self, latest: str = "v0.1.1-beta.2", deb: bytes = DEB, sums: str | None = None) -> None:
        self.latest, self.deb = latest, deb
        self.sums = f"{SUM}  daimon-amd64.deb\n" if sums is None else sums
        self.asked: list[str] = []

    def client(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self._answer))

    def _answer(self, request: httpx.Request) -> httpx.Response:
        self.asked.append(request.url.path)
        if request.url.path.endswith("/releases/latest"):
            return httpx.Response(302, headers={"location": f"https://github.com/x/releases/tag/{self.latest}"})
        assert "/releases/download/v0.1.1-beta.2/" in request.url.path
        return httpx.Response(200, content=self.sums.encode() if request.url.path.endswith("SUMS") else self.deb)


@pytest.fixture(autouse=True)
def _isolated(monkeypatch, tmp_path):
    monkeypatch.setenv("DAIMON_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(app_update, "REOPEN_SECS", 0.05)
    monkeypatch.setattr(app_update.shutil, "which", lambda _name: "/usr/bin/pkexec")
    monkeypatch.setattr(app_update, "is_windows", lambda: False)
    monkeypatch.delenv("WSL_DISTRO_NAME", raising=False)


def _updater(github: GitHub, code: int = 0, current: str | None = "0.1.1-beta.1", busy: bool = False):
    calls: list[list[str]] = []
    reopened: list[bool] = []

    def run(args: list[str]) -> subprocess.CompletedProcess[str]:
        calls.append(args)
        return subprocess.CompletedProcess(args, code, "", "E: no se pudo")

    updater = AppUpdater(
        current=current, busy=lambda: busy, client=github.client, run=run, reopen=lambda: reopened.append(True)
    )
    return updater, calls, reopened


def _settle(updater: AppUpdater) -> dict:
    limit = time.monotonic() + 5
    while time.monotonic() < limit:
        status = updater.status()
        if status["state"] == "quieta":
            return status
        time.sleep(0.01)
    raise AssertionError(status)


@pytest.mark.parametrize(
    ("candidate", "current", "newer"),
    [
        ("0.1.1-beta.2", "0.1.1-beta.1", True),
        ("0.1.1-beta.10", "0.1.1-beta.9", True),
        ("0.1.1", "0.1.1-beta.9", True),
        ("0.1.2-beta.1", "0.1.1", True),
        ("0.1.1-beta.1", "0.1.1-beta.1", False),
        ("0.1.1-beta.9", "0.1.1", False),
        ("0.1.0", "0.1.1", False),
        ("cualquiera", "0.1.1", False),
    ],
)
def test_sabe_cual_version_es_mas_nueva(candidate, current, newer):
    assert is_newer(candidate, current) is newer


def test_un_clic_la_baja_la_comprueba_la_instala_y_reabre():
    github = GitHub()
    updater, calls, reopened = _updater(github)
    assert updater.status()["available"] is True

    updater.start()

    # En la app real el host ya no llega hasta acá: lo apaga la versión nueva.
    assert "ya está instalada" in _settle(updater)["error"] and reopened == [True]
    assert calls[0][:2] == ["pkexec", "/usr/bin/apt-get"] and calls[0][-1].endswith("/actualizacion/daimon-amd64.deb")


def test_en_windows_baja_el_instalador_y_el_hace_el_resto(monkeypatch, tmp_path):
    launched: list[list[str]] = []
    monkeypatch.setattr(app_update, "is_windows", lambda: True)
    monkeypatch.setattr(app_update, "start_detached", lambda args, cwd: launched.append(args))
    github = GitHub(sums=f"{SUM}  daimon-windows-x64.exe\n0  daimon-amd64.deb\n")
    updater, calls, reopened = _updater(github)
    updater.status()
    updater.start()

    # Si el instalador no llega a apagar este host, se dice qué hacer.
    assert "El instalador no terminó" in _settle(updater)["error"]
    assert launched[0][0] == str(tmp_path / "actualizacion" / "daimon-windows-x64.exe") and "/SILENT" in launched[0]
    assert github.asked[-1].endswith("/daimon-windows-x64.exe") and calls == [] and reopened == []


def test_si_windows_no_deja_abrir_el_instalador_no_culpa_a_la_conexion(monkeypatch):
    # El antivirus o el control de aplicaciones: la bajada ya había terminado bien.
    def blocked(args, cwd) -> int:
        raise OSError("[WinError 4551] Una directiva de control de aplicaciones bloqueó este archivo")

    monkeypatch.setattr(app_update, "is_windows", lambda: True)
    monkeypatch.setattr(app_update, "start_detached", blocked)
    updater, _, _ = _updater(GitHub(sums=f"{SUM}  daimon-windows-x64.exe\n"))
    updater.status()
    updater.start()

    assert "Windows no dejó abrir el instalador" in _settle(updater)["error"]


def test_adentro_de_windows_no_hay_quien_pida_la_contrasena_y_se_instala_igual(monkeypatch, tmp_path):
    wsl = tmp_path / "wsl.exe"
    wsl.touch()
    monkeypatch.setenv("WSL_DISTRO_NAME", "Ubuntu-24.04")
    monkeypatch.setattr(app_update.shutil, "which", lambda name: str(wsl) if name == "wsl.exe" else None)
    updater, calls, reopened = _updater(GitHub())
    updater.status()
    updater.start()

    assert "ya está instalada" in _settle(updater)["error"] and reopened == [True]
    assert calls[0][:7] == [str(wsl), "-d", "Ubuntu-24.04", "-u", "root", "--", "/usr/bin/apt-get"]
    assert calls[0][-1].endswith("/actualizacion/daimon-amd64.deb")


def test_si_lo_bajado_no_es_lo_publicado_no_se_instala():
    updater, calls, reopened = _updater(GitHub(deb=b"otra cosa"))
    updater.status()
    updater.start()

    assert "no es la versión publicada" in _settle(updater)["error"]
    assert calls == [] and reopened == []


def test_sin_la_suma_publicada_se_espera():
    updater, calls, _ = _updater(GitHub(sums="abc  daimon-android.apk\n"))
    updater.status()
    updater.start()

    assert "todavía se está publicando" in _settle(updater)["error"] and calls == []


def test_una_falla_inesperada_no_deja_el_boton_trabado(monkeypatch):
    updater, _, _ = _updater(GitHub())
    updater.status()
    monkeypatch.setattr(updater, "_download", lambda _version: int("no es un número"))
    updater.start()

    status = _settle(updater)
    assert status["error"] == "No se pudo actualizar. Probá de nuevo." and status["available"] is True


def test_si_no_se_puede_reabrir_no_dice_que_fallo_la_bajada():
    updater, _, _ = _updater(GitHub())

    def missing() -> None:
        raise FileNotFoundError("/usr/bin/daimon")

    updater._reopen = missing
    updater.status()
    updater.start()

    assert "ya está instalada" in _settle(updater)["error"]


def test_al_arrancar_no_queda_en_el_disco_el_paquete_anterior(tmp_path):
    package = tmp_path / "actualizacion" / "daimon-amd64.deb"
    package.parent.mkdir()
    package.write_bytes(DEB)

    _updater(GitHub())

    assert not package.exists()


def test_cerrar_la_ventana_de_la_contrasena_no_es_un_error():
    updater, _, reopened = _updater(GitHub(), code=126)
    updater.status()
    updater.start()

    status = _settle(updater)
    assert status["error"] is None and status["available"] is True and reopened == []


@pytest.mark.parametrize("code", [127, 100])
def test_si_ubuntu_no_puede_queda_el_comando_para_la_terminal(code):
    updater, _, reopened = _updater(GitHub(), code=code)
    updater.status()
    updater.start()

    status = _settle(updater)
    assert status["error"] and status["command"].startswith("sudo apt install '") and reopened == []


def test_con_una_tarea_en_marcha_no_se_reinicia_la_app():
    updater, calls, _ = _updater(GitHub(), busy=True)
    updater.status()

    with pytest.raises(app_update.UpdateError, match="tarea en marcha"):
        updater.start()
    assert calls == []


def test_mirar_no_insiste_y_sin_internet_no_dice_nada():
    github = GitHub()
    updater, _, _ = _updater(github)
    updater.status()
    updater.status()
    assert len(github.asked) == 1

    def down() -> httpx.Client:
        def fail(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("sin red", request=request)

        return httpx.Client(transport=httpx.MockTransport(fail))

    offline = AppUpdater(current="0.1.1-beta.1", client=down)
    assert offline.status()["available"] is False and offline.status()["error"] is None
    # Al volver la red no hay que esperar la media hora.
    assert offline._check_at - time.monotonic() <= app_update.RETRY_SECS


def test_un_daimon_corrido_desde_el_clon_no_se_ofrece_ni_pregunta(tmp_path):
    github = GitHub()
    updater, _, _ = _updater(github, current=installed_version(tmp_path))

    assert updater.status()["available"] is False and github.asked == []
    (tmp_path / "VERSION").write_text("0.1.1-beta.1 abc123\n", encoding="utf-8")
    assert installed_version(tmp_path) is None
    (tmp_path / "PAQUETE").touch()
    assert installed_version(tmp_path) == "0.1.1-beta.1"


def test_las_rutas_dicen_el_motivo_cuando_no_hay_nada_nuevo():
    updater, _, _ = _updater(GitHub(latest="v0.1.1-beta.1"))
    app = FastAPI()
    app.include_router(build_app_update_router(updater))
    client = TestClient(app)

    assert client.get("/v1/app-update").json()["available"] is False
    answer = client.post("/v1/app-update")
    assert answer.status_code == 409 and answer.json()["detail"] == "Ya tenés la última versión."


APKS = f"{SUM}  daimon-amd64.deb\n{SUM}  daimon-android.apk\n"


VIEJA = "0.1.1-beta.1"


def test_el_movil_se_entera_de_una_version_mas_nueva_que_la_suya():
    updater, *_ = _updater(GitHub(sums=APKS))
    assert updater.phone_version(VIEJA) == "0.1.1-beta.2"


@pytest.mark.parametrize("suya", ["0.1.1-beta.2", "0.1.1", "", "cualquier cosa"])
def test_el_movil_al_dia_no_ve_nada(suya):
    updater, *_ = _updater(GitHub(sums=APKS))
    assert updater.phone_version(suya) is None


def test_el_movil_no_se_entera_de_una_version_sin_apk():
    """La de escritorio puede salir antes: ahí no hay qué instalar en el móvil."""
    updater, *_ = _updater(GitHub())
    assert updater.phone_version(VIEJA) is None


def test_el_movil_tambien_se_entera_si_la_pc_corre_desde_el_clon():
    updater, *_ = _updater(GitHub(sums=APKS), current=None)
    assert updater.phone_version(VIEJA) == "0.1.1-beta.2"


@pytest.mark.parametrize("sums", [APKS, None])
def test_el_apk_se_busca_una_vez_y_no_en_cada_pregunta(sums):
    github = GitHub(sums=sums)
    updater, *_ = _updater(github)
    for _ in range(3):
        updater.phone_version(VIEJA)
    assert len(github.asked) == 2  # cuál es la última, y qué trae


def test_el_apk_que_se_sube_despues_aparece_al_volver_a_mirar(monkeypatch):
    github = GitHub()
    updater, *_ = _updater(github)
    assert updater.phone_version(VIEJA) is None
    github.sums = APKS
    monkeypatch.setattr(app_update.time, "monotonic", lambda: 10**9)
    assert updater.phone_version(VIEJA) == "0.1.1-beta.2"


def test_si_no_se_pudo_ver_que_trae_la_version_no_se_ofrece_y_queda_en_el_registro(caplog):
    class SinLista(GitHub):
        def _answer(self, request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("SUMS"):
                raise httpx.ConnectError("sin red")
            return super()._answer(request)

    updater, *_ = _updater(SinLista())
    with caplog.at_level("INFO"):
        assert updater.phone_version(VIEJA) is None
    assert "app del móvil" in caplog.text


def test_la_ruta_del_movil_contesta_la_version():
    updater, *_ = _updater(GitHub(sums=APKS))
    app = FastAPI()
    app.include_router(build_app_update_router(updater))
    client = TestClient(app)
    assert client.get("/v1/phone/app-update", params={"current": VIEJA}).json() == {"version": "0.1.1-beta.2"}
    assert client.get("/v1/phone/app-update", params={"current": "0.1.1-beta.2"}).json() == {"version": None}


def test_la_puerta_deja_leer_la_version_y_nada_mas():
    from daimon_host.phone.door import allowed

    assert allowed("GET", "/v1/phone/app-update")
    assert not allowed("POST", "/v1/phone/app-update")
    assert not allowed("GET", "/v1/app-update") and not allowed("POST", "/v1/app-update")
