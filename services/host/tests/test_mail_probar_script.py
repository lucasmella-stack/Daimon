"""El script `scripts/bots/probar_correo.py`: escribe sólo a la cuenta del perfil, reporta los 403, no imprime secretos.

Todo corre contra un `httpx.MockTransport` y en `tmp_path`: ni ~/.config/daimon ni la red.
"""

from __future__ import annotations

import base64
import importlib.util
import json
from email import message_from_bytes
from pathlib import Path

import httpx

from daimon_host.mail.google import TOKEN_URL
from daimon_host.mail.vault import MailVault

_SCRIPT = Path(__file__).resolve().parents[3] / "scripts" / "bots" / "probar_correo.py"
_spec = importlib.util.spec_from_file_location("probar_correo", _SCRIPT)
probar_correo = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(probar_correo)

CORREO = "yo@example.com"
OTRO = "otro@example.com"
ID_CLIENTE = "id-cliente.apps.googleusercontent.com"
SECRETO_CLIENTE = "cliente-secreto-xyz"
REFRESH = "refresh-secreto-123"
ACCESS = "access-secreto-456"
ID_BORRADOR = "borrador-prueba-1"
ID_MENSAJE = "mensaje-prueba-2"


class _Google:
    """Responde como la API de Gmail. Anota cada pedido para revisarlo después."""

    def __init__(
        self,
        *,
        perfil: str = CORREO,
        envio: int | str = 200,
        filtros: int = 200,
        borrar: int = 204,
        token: tuple[int, dict] = (200, {"access_token": ACCESS, "expires_in": 3600}),
    ) -> None:
        self.perfil = perfil
        # Un `"timeout"` en `envio` simula que Google no contesta el envío.
        self.envio = envio
        self.filtros = filtros
        self.borrar = borrar
        self.token = token
        self.pedidos: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.pedidos.append(request)
        ruta = request.url.path
        if str(request.url) == TOKEN_URL:
            return httpx.Response(self.token[0], json=self.token[1])
        if ruta.endswith("/users/me/profile"):
            return httpx.Response(200, json={"emailAddress": self.perfil})
        if ruta.endswith("/users/me/messages") and request.method == "GET":
            return httpx.Response(200, json={"messages": []})
        if ruta.endswith("/users/me/drafts") and request.method == "POST":
            return httpx.Response(200, json={"id": ID_BORRADOR})
        if ruta.endswith(f"/users/me/drafts/{ID_BORRADOR}") and request.method == "DELETE":
            return httpx.Response(self.borrar)
        if ruta.endswith("/users/me/messages/send"):
            if self.envio == "timeout":
                raise httpx.ReadTimeout("sin respuesta", request=request)
            if self.envio != 200:
                return httpx.Response(self.envio, json={"error": {"message": f"token {ACCESS}"}})
            return httpx.Response(200, json={"id": ID_MENSAJE})
        if ruta.endswith("/users/me/settings/filters"):
            if self.filtros == 204:
                return httpx.Response(204)
            return httpx.Response(self.filtros, json={"filter": []})
        return httpx.Response(404)

    def pedidos_a(self, sufijo: str, metodo: str) -> list[httpx.Request]:
        return [r for r in self.pedidos if r.url.path.endswith(sufijo) and r.method == metodo]


def _boveda(tmp_path: Path, *cuentas: str) -> MailVault:
    vault = MailVault(tmp_path / "mail-accounts.json", tmp_path / "mail-vault.key")
    vault.set_client(ID_CLIENTE, SECRETO_CLIENTE)
    for correo in cuentas:
        vault.put_account(correo, REFRESH)
    return vault


def _destinatario(request: httpx.Request) -> str:
    """El To del mensaje que viaja en el cuerpo: el envío lo trae en `raw`, el borrador en `message.raw`."""
    cuerpo = json.loads(request.content)
    raw = cuerpo["raw"] if "raw" in cuerpo else cuerpo["message"]["raw"]
    return message_from_bytes(base64.urlsafe_b64decode(raw))["To"]


def test_el_envio_va_solo_a_la_cuenta_del_perfil(tmp_path, capsys):
    google = _Google()
    codigo = probar_correo.ejecutar(CORREO, _boveda(tmp_path, CORREO), transport=httpx.MockTransport(google))

    assert codigo == 0
    envios = google.pedidos_a("/users/me/messages/send", "POST")
    borradores = google.pedidos_a("/users/me/drafts", "POST")
    assert len(envios) == 1 and len(borradores) == 1
    assert _destinatario(envios[0]) == CORREO
    assert _destinatario(borradores[0]) == CORREO


def test_si_el_correo_no_es_el_del_perfil_no_envia_nada(tmp_path, capsys):
    google = _Google(perfil=CORREO)
    codigo = probar_correo.ejecutar(OTRO, _boveda(tmp_path, OTRO), transport=httpx.MockTransport(google))

    assert codigo == 1
    assert google.pedidos_a("/users/me/messages/send", "POST") == []
    assert google.pedidos_a("/users/me/drafts", "POST") == []
    assert "no es la que se pasó" in capsys.readouterr().out


def test_un_403_se_informa_con_el_permiso_y_el_resto_sigue(tmp_path, capsys):
    google = _Google(envio=403)
    codigo = probar_correo.ejecutar(CORREO, _boveda(tmp_path, CORREO), transport=httpx.MockTransport(google))

    assert codigo == 1
    lineas = capsys.readouterr().out.splitlines()
    assert "envío: HTTP 403 (falta el permiso gmail.send)" in lineas
    assert "filtros: OK" in lineas
    # El borrador se borró aunque el envío haya fallado después.
    assert len(google.pedidos_a(f"/users/me/drafts/{ID_BORRADOR}", "DELETE")) == 1


def test_ningun_token_ni_id_llega_a_la_salida(tmp_path, capsys):
    google = _Google(envio=403)
    probar_correo.ejecutar(CORREO, _boveda(tmp_path, CORREO), transport=httpx.MockTransport(google))

    salida = capsys.readouterr()
    for secreto in (ACCESS, REFRESH, SECRETO_CLIENTE, ID_BORRADOR, ID_MENSAJE):
        assert secreto not in salida.out
        assert secreto not in salida.err


def test_el_camino_feliz_imprime_cada_paso_con_ok_y_en_orden(tmp_path, capsys):
    google = _Google()
    codigo = probar_correo.ejecutar(CORREO, _boveda(tmp_path, CORREO), transport=httpx.MockTransport(google))

    assert codigo == 0
    assert capsys.readouterr().out.splitlines() == [
        "perfil: OK",
        "búsqueda: OK",
        "borrador: OK",
        "envío: OK",
        "filtros: OK",
    ]


def test_si_el_envio_no_responde_avisa_que_puede_haber_salido(tmp_path, capsys):
    google = _Google(envio="timeout")
    codigo = probar_correo.ejecutar(CORREO, _boveda(tmp_path, CORREO), transport=httpx.MockTransport(google))

    assert codigo == 1
    lineas = capsys.readouterr().out.splitlines()
    assert (
        "envío: sin respuesta de Google; puede que el correo ya haya salido, mirá la bandeja antes de repetir" in lineas
    )
    # El resto de los pasos sigue igual que antes del corte.
    assert "filtros: OK" in lineas


def test_un_403_al_borrar_el_borrador_nombra_el_permiso_de_componer(tmp_path, capsys):
    google = _Google(borrar=403)
    codigo = probar_correo.ejecutar(CORREO, _boveda(tmp_path, CORREO), transport=httpx.MockTransport(google))

    assert codigo == 1
    assert "borrador (borrar): HTTP 403 (falta el permiso gmail.compose)" in capsys.readouterr().out.splitlines()


def test_un_invalid_grant_deja_la_cuenta_para_reconectar_en_la_boveda(tmp_path, capsys):
    google = _Google(token=(400, {"error": "invalid_grant"}))
    vault = _boveda(tmp_path, CORREO)

    codigo = probar_correo.ejecutar(CORREO, vault, transport=httpx.MockTransport(google))

    assert codigo == 1
    assert [(cuenta.email, cuenta.status) for cuenta in vault.accounts()] == [(CORREO, "reconnect")]
    # No llegó a pedir nada más con un token que Google ya no acepta.
    assert google.pedidos_a("/users/me/profile", "GET") == []


def test_un_204_en_filtros_cuenta_como_ok(tmp_path, capsys):
    # Gmail contesta 204 sin cuerpo cuando la cuenta no tiene ningún filtro: no es un fallo.
    google = _Google(filtros=204)
    codigo = probar_correo.ejecutar(CORREO, _boveda(tmp_path, CORREO), transport=httpx.MockTransport(google))

    assert codigo == 0
    lineas = capsys.readouterr().out.splitlines()
    assert "filtros: OK" in lineas
    assert not any(linea.startswith("etiquetas") for linea in lineas)
