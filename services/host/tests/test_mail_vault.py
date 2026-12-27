"""La bóveda de cuentas de Gmail: el token cifrado, los archivos privados y la clave ausente.

Todo corre en `tmp_path`: ni ~/.config/daimon ni la red.
"""

from __future__ import annotations

import base64
import json
import stat
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

from daimon_host.mail.vault import MailAccount, MailVault, VaultLocked


def _leer_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def test_el_token_no_queda_en_claro_y_los_archivos_son_privados(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.put_account("Lucas@Example.com", "refresh-secreto")
    assert b"refresh-secreto" not in (tmp_path / "m.json").read_bytes()
    assert stat.S_IMODE((tmp_path / "m.json").stat().st_mode) == 0o600
    assert stat.S_IMODE((tmp_path / "m.key").stat().st_mode) == 0o600
    assert vault.refresh_token("lucas@example.com") == "refresh-secreto"


def test_otra_instancia_lee_lo_guardado(tmp_path):
    escribe = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    escribe.put_account("a@b.c", "token-a")
    lee = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    assert lee.refresh_token("a@b.c") == "token-a"
    assert [(a.email, a.status) for a in lee.accounts()] == [("a@b.c", "ok")]


def test_sin_la_clave_no_genera_otra_ni_pisa_nada(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.put_account("a@b.c", "t")
    before = (tmp_path / "m.json").read_bytes()
    (tmp_path / "m.key").unlink()
    fresh = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    with pytest.raises(VaultLocked):
        fresh.refresh_token("a@b.c")
    assert [a.status for a in fresh.accounts()] == ["reconnect"]
    assert not (tmp_path / "m.key").exists()
    assert (tmp_path / "m.json").read_bytes() == before


def test_sin_clave_escribir_una_cuenta_nueva_falla_sin_tocar_nada(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.put_account("a@b.c", "t")
    before = (tmp_path / "m.json").read_bytes()
    (tmp_path / "m.key").unlink()
    fresh = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    with pytest.raises(VaultLocked):
        fresh.put_account("c@d.e", "otro")
    assert not (tmp_path / "m.key").exists()
    assert (tmp_path / "m.json").read_bytes() == before


def test_un_cifrado_de_una_cuenta_no_sirve_para_otra(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.put_account("a@b.c", "solo-de-a")
    vault.put_account("c@d.e", "solo-de-c")
    datos = _leer_json(tmp_path / "m.json")
    datos["accounts"]["c@d.e"]["refresh_token"] = datos["accounts"]["a@b.c"]["refresh_token"]
    (tmp_path / "m.json").write_text(json.dumps(datos), encoding="utf-8")
    with pytest.raises(VaultLocked):
        vault.refresh_token("c@d.e")
    assert vault.refresh_token("a@b.c") == "solo-de-a"


def test_conectar_de_nuevo_reemplaza_y_sana(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.put_account("a@b.c", "viejo")
    vault.set_status("a@b.c", "reconnect")
    vault.put_account("A@B.C", "nuevo")
    assert [(a.email, a.status) for a in vault.accounts()] == [("a@b.c", "ok")]
    assert vault.refresh_token("a@b.c") == "nuevo"


def test_la_clave_se_reutiliza_y_una_lectura_no_crea_archivos(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    assert vault.accounts() == []
    assert vault.client_id() is None
    assert not (tmp_path / "m.json").exists()
    assert not (tmp_path / "m.key").exists()
    vault.put_account("a@b.c", "uno")
    clave = (tmp_path / "m.key").read_bytes()
    vault.put_account("c@d.e", "dos")
    assert (tmp_path / "m.key").read_bytes() == clave
    assert len(clave) == 32


def test_la_clave_tiene_que_ser_de_32_bytes(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.put_account("a@b.c", "t")
    (tmp_path / "m.key").write_bytes(b"corta")
    with pytest.raises(VaultLocked):
        vault.refresh_token("a@b.c")


def test_si_falla_al_crear_la_clave_no_queda_una_a_medias(tmp_path, monkeypatch):
    def fsync_roto(_fd):
        raise OSError("disco lleno")

    monkeypatch.setattr("daimon_host.mail.vault.os.fsync", fsync_roto)
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    with pytest.raises(OSError):
        vault.put_account("a@b.c", "t")
    assert not (tmp_path / "m.key").exists()
    monkeypatch.undo()
    vault.put_account("a@b.c", "t")
    assert vault.refresh_token("a@b.c") == "t"


def test_cada_escritura_usa_un_nonce_nuevo(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.put_account("a@b.c", "mismo")
    primero = _leer_json(tmp_path / "m.json")["accounts"]["a@b.c"]["refresh_token"]
    vault.put_account("a@b.c", "mismo")
    segundo = _leer_json(tmp_path / "m.json")["accounts"]["a@b.c"]["refresh_token"]
    assert primero != segundo
    assert len(base64.b64decode(primero)) > 12


def test_client_guarda_el_secreto_cifrado_y_lo_devuelve(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    assert vault.client() is None
    vault.set_client("id-publico.apps.googleusercontent.com", "secreto-del-cliente")
    assert b"secreto-del-cliente" not in (tmp_path / "m.json").read_bytes()
    assert vault.client() == ("id-publico.apps.googleusercontent.com", "secreto-del-cliente")
    assert vault.client_id() == "id-publico.apps.googleusercontent.com"


def test_client_sin_clave_no_se_puede_leer(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.set_client("id", "secreto")
    (tmp_path / "m.key").unlink()
    fresh = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    with pytest.raises(VaultLocked):
        fresh.client()
    assert fresh.client_id() == "id"


def test_delete_account_saca_la_cuenta_y_refresh_no_la_encuentra(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.put_account("a@b.c", "t")
    vault.put_account("c@d.e", "u")
    vault.delete_account("A@B.C")
    assert [a.email for a in vault.accounts()] == ["c@d.e"]
    with pytest.raises(KeyError):
        vault.refresh_token("a@b.c")


def test_set_status_rechaza_un_estado_desconocido_y_una_cuenta_inexistente(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.put_account("a@b.c", "t")
    with pytest.raises(ValueError):
        vault.set_status("a@b.c", "roto")
    with pytest.raises(KeyError):
        vault.set_status("x@y.z", "reconnect")


def test_las_rutas_por_defecto_viven_en_la_carpeta_de_daimon(tmp_path, monkeypatch):
    monkeypatch.setenv("APPDATA", str(tmp_path))
    vault = MailVault()
    vault.put_account("a@b.c", "t")
    carpeta = tmp_path / "daimon"
    assert (carpeta / "mail-accounts.json").exists()
    assert (carpeta / "mail-vault.key").exists()
    assert vault.refresh_token("a@b.c") == "t"


def test_mail_account_es_inmutable():
    cuenta = MailAccount(email="a@b.c", status="ok", connected_at="2026-11-01T00:00:00+00:00")
    with pytest.raises(AttributeError):
        cuenta.status = "reconnect"  # type: ignore[misc]


# --- Ronda de correcciones 1: clave perdida, datos dañados, claves de largo malo, hilos ---


def test_clave_perdida_se_detecta_y_reset_empieza_de_cero(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.set_client("id-viejo", "secreto-viejo")
    vault.put_account("a@b.c", "t-viejo")
    (tmp_path / "m.key").unlink()
    fresh = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    antes = (tmp_path / "m.json").read_bytes()
    assert fresh.locked() is True
    assert fresh.locked() is True
    assert (tmp_path / "m.json").read_bytes() == antes
    assert not (tmp_path / "m.key").exists()
    with pytest.raises(VaultLocked, match="empezar de cero"):
        fresh.put_account("c@d.e", "nuevo")
    assert (tmp_path / "m.json").read_bytes() == antes
    fresh.reset()
    assert fresh.locked() is False
    assert not (tmp_path / "m.json").exists()
    assert not (tmp_path / "m.key").exists()
    fresh.reset()
    fresh.set_client("id-nuevo", "secreto-nuevo")
    fresh.put_account("a@b.c", "t-nuevo")
    assert fresh.client() == ("id-nuevo", "secreto-nuevo")
    assert fresh.refresh_token("a@b.c") == "t-nuevo"
    assert fresh.locked() is False


def test_locked_y_reset_no_crean_archivos_en_una_boveda_vacia(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    assert vault.locked() is False
    vault.reset()
    assert list(tmp_path.iterdir()) == []


def test_reset_sirve_con_el_json_danado(tmp_path):
    (tmp_path / "m.json").write_text("{no es json", encoding="utf-8")
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    assert vault.locked() is True
    vault.reset()
    assert vault.locked() is False
    vault.put_account("a@b.c", "t")
    assert vault.refresh_token("a@b.c") == "t"


@pytest.mark.parametrize("contenido", [b"", b"{no es json", b"\xff\xfe\x00", b"[1, 2]"])
def test_json_danado_da_vaultlocked_y_no_se_pisa(tmp_path, contenido):
    (tmp_path / "m.json").write_bytes(contenido)
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    assert vault.locked() is True
    with pytest.raises(VaultLocked):
        vault.accounts()
    with pytest.raises(VaultLocked):
        vault.refresh_token("a@b.c")
    with pytest.raises(VaultLocked):
        vault.put_account("a@b.c", "t")
    assert (tmp_path / "m.json").read_bytes() == contenido
    assert not (tmp_path / "m.key").exists()


@pytest.mark.parametrize(
    "cuenta",
    [
        {"status": "ok", "connected_at": "x"},
        {"refresh_token": 123, "status": "ok", "connected_at": "x"},
        {"refresh_token": "AAAA", "status": "raro", "connected_at": "x"},
        {"refresh_token": "AAAA", "status": "ok"},
        "no es un diccionario",
    ],
)
def test_cuenta_malformada_da_vaultlocked_y_no_keyerror(tmp_path, cuenta):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.put_account("a@b.c", "t")
    datos = _leer_json(tmp_path / "m.json")
    datos["accounts"]["roto@b.c"] = cuenta
    (tmp_path / "m.json").write_text(json.dumps(datos), encoding="utf-8")
    assert vault.locked() is True
    with pytest.raises(VaultLocked):
        vault.refresh_token("roto@b.c")


@pytest.mark.parametrize("blob", ["%%%%", "AAAA", "no-es-base64!"])
def test_blob_con_base64_invalido_da_vaultlocked(tmp_path, blob):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.put_account("a@b.c", "t")
    datos = _leer_json(tmp_path / "m.json")
    datos["accounts"]["a@b.c"]["refresh_token"] = blob
    (tmp_path / "m.json").write_text(json.dumps(datos), encoding="utf-8")
    with pytest.raises(VaultLocked):
        vault.refresh_token("a@b.c")


def test_blob_truncado_da_vaultlocked(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.put_account("a@b.c", "t")
    datos = _leer_json(tmp_path / "m.json")
    crudo = base64.b64decode(datos["accounts"]["a@b.c"]["refresh_token"])
    datos["accounts"]["a@b.c"]["refresh_token"] = base64.b64encode(crudo[:-1]).decode("ascii")
    (tmp_path / "m.json").write_text(json.dumps(datos), encoding="utf-8")
    with pytest.raises(VaultLocked):
        vault.refresh_token("a@b.c")


@pytest.mark.parametrize("contenido", [b"", b"corta"])
def test_clave_de_largo_malo_da_reconnect_y_bloquea_si_hay_datos(tmp_path, contenido):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.put_account("a@b.c", "t")
    (tmp_path / "m.key").write_bytes(contenido)
    assert vault.locked() is True
    assert [a.status for a in vault.accounts()] == ["reconnect"]
    with pytest.raises(VaultLocked):
        vault.refresh_token("a@b.c")
    antes = (tmp_path / "m.json").read_bytes()
    with pytest.raises(VaultLocked):
        vault.put_account("c@d.e", "t2")
    assert (tmp_path / "m.json").read_bytes() == antes
    assert (tmp_path / "m.key").read_bytes() == contenido


def test_clave_vacia_sin_datos_se_regenera(tmp_path):
    (tmp_path / "m.key").write_bytes(b"")  # corte de luz entre el O_EXCL y la escritura
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    assert vault.locked() is False
    assert vault.accounts() == []
    vault.put_account("a@b.c", "t")
    assert len((tmp_path / "m.key").read_bytes()) == 32
    assert stat.S_IMODE((tmp_path / "m.key").stat().st_mode) == 0o600
    assert vault.refresh_token("a@b.c") == "t"


def test_escrituras_en_hilos_no_pierden_cuentas(tmp_path, monkeypatch):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    leer_original = MailVault._leer

    def leer_lento(self):
        datos = leer_original(self)
        time.sleep(0.02)  # agranda la ventana entre leer y escribir
        return datos

    monkeypatch.setattr(MailVault, "_leer", leer_lento)
    correos = [f"cuenta{i}@b.c" for i in range(8)]
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(lambda correo: vault.put_account(correo, "t-" + correo), correos))
    monkeypatch.undo()
    assert sorted(a.email for a in vault.accounts()) == sorted(correos)


# --- Ronda de correcciones 2: clave de 32 bytes equivocada, verificación y mensajes ---


def test_clave_de_32_bytes_equivocada_bloquea_la_boveda(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.put_account("a@b.c", "t")
    (tmp_path / "m.key").write_bytes(bytes(range(32)))
    antes = (tmp_path / "m.json").read_bytes()
    fresh = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    assert fresh.locked() is True
    assert [a.status for a in fresh.accounts()] == ["reconnect"]
    with pytest.raises(VaultLocked):
        fresh.refresh_token("a@b.c")
    with pytest.raises(VaultLocked):
        fresh.put_account("c@d.e", "otro")
    assert (tmp_path / "m.json").read_bytes() == antes
    with pytest.raises(VaultLocked):
        fresh.set_client("id", "secreto")
    assert (tmp_path / "m.json").read_bytes() == antes
    fresh.reset()
    assert fresh.locked() is False
    fresh.put_account("a@b.c", "nuevo")
    assert fresh.refresh_token("a@b.c") == "nuevo"


def test_datos_sin_verificacion_se_tratan_como_clave_invalida(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.put_account("a@b.c", "t")
    datos = _leer_json(tmp_path / "m.json")
    del datos["verificacion"]
    (tmp_path / "m.json").write_text(json.dumps(datos), encoding="utf-8")
    antes = (tmp_path / "m.json").read_bytes()
    assert vault.locked() is True
    assert [a.status for a in vault.accounts()] == ["reconnect"]
    with pytest.raises(VaultLocked):
        vault.put_account("c@d.e", "otro")
    assert (tmp_path / "m.json").read_bytes() == antes


def test_la_primera_escritura_guarda_la_verificacion(tmp_path):
    vault = MailVault(tmp_path / "m.json", tmp_path / "m.key")
    vault.set_client("id", "secreto")
    assert isinstance(_leer_json(tmp_path / "m.json").get("verificacion"), str)
    assert vault.locked() is False


def test_los_mensajes_al_usuario_no_nombran_la_api(tmp_path):
    (tmp_path / "m.json").write_text("{no es json", encoding="utf-8")
    with pytest.raises(VaultLocked) as danada:
        MailVault(tmp_path / "m.json", tmp_path / "m.key").accounts()
    assert "reset" not in str(danada.value)
    assert "empezar de cero" in str(danada.value)

    vault = MailVault(tmp_path / "n.json", tmp_path / "n.key")
    vault.put_account("a@b.c", "t")
    (tmp_path / "n.key").unlink()
    with pytest.raises(VaultLocked) as cerrada:
        MailVault(tmp_path / "n.json", tmp_path / "n.key").put_account("c@d.e", "otro")
    assert "reset" not in str(cerrada.value)
    assert "empezar de cero" in str(cerrada.value)
