"""La bóveda de las cuentas de Gmail: el token de refresco cifrado en disco.

Cada token y el secreto del cliente de OAuth se cifran con AES-256-GCM. La clave
vive en otro archivo 0600 de la misma carpeta. Como dato asociado va el correo de
la cuenta (o "client"), así un cifrado copiado a mano a otra cuenta no abre.

Al escribir por primera vez con una clave, la bóveda guarda además un bloque de
verificación cifrado con esa clave. La clave sirve sólo si mide 32 bytes y ese
bloque descifra: así una clave de 32 bytes equivocada no pasa por válida.

Si la clave falta o no sirve y ya hay secretos guardados, la bóveda queda
cerrada: no se crea una clave nueva sobre datos que no se pueden abrir, y no se
pisa nada. `locked()` lo informa sin tocar nada, y `reset()` borra todo para
empezar de cero. Las lecturas no escriben ni crean archivos. Todos los métodos
públicos toman un candado por instancia, así se puede llamar desde varios hilos.
"""

from __future__ import annotations

import base64
import json
import os
import secrets
import threading
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from ..config import default_config_path
from ..provider_connections import _private_json_write

_CLAVE_BYTES = 32
_NONCE_BYTES = 12
_ESTADOS = ("ok", "reconnect")
_AAD_CLIENTE = b"client"
_AAD_VERIFICACION = b"verificacion"
_TEXTO_VERIFICACION = "daimon-correo"
_CERRADA = (
    "La bóveda de correo está cerrada: la clave falta o no sirve para estos datos. "
    "Para empezar de cero hay que borrar las cuentas y el cliente guardados."
)
_DANADA = "El archivo de cuentas de correo está dañado. Para empezar de cero hay que borrarlo."


class VaultLocked(Exception):
    """La bóveda no se puede abrir: falta la clave, los datos están dañados o el cifrado no coincide."""


@dataclass(frozen=True)
class MailAccount:
    """Una cuenta de Gmail conectada. Nunca lleva el token."""

    email: str
    status: Literal["ok", "reconnect"]
    connected_at: str


class MailVault:
    """Guarda las cuentas de Gmail y el cliente de OAuth cifrados en disco."""

    def __init__(self, path: Path | None = None, key_path: Path | None = None) -> None:
        if path is None:
            path = default_config_path().with_name("mail-accounts.json")
        if key_path is None:
            key_path = default_config_path().with_name("mail-vault.key")
        self._path = path
        self._key_path = key_path
        self._lock = threading.Lock()

    def locked(self) -> bool:
        """True si hay datos guardados que no se pueden abrir. No toca ningún archivo."""
        with self._lock:
            try:
                datos = self._leer()
            except VaultLocked:
                return True
            return _hay_secretos(datos) and self._clave_valida(datos) is None

    def reset(self) -> None:
        """Borra cuentas, cliente y clave. Sirve aunque los datos estén dañados y no hace nada si no hay nada."""
        with self._lock:
            self._path.unlink(missing_ok=True)
            self._key_path.unlink(missing_ok=True)

    def set_client(self, client_id: str, client_secret: str) -> None:
        """Guarda el cliente de OAuth. El id es público; el secreto va cifrado."""
        with self._lock:
            datos = self._leer()
            clave = self._clave_para_escribir(datos)
            datos["client"] = {"client_id": client_id, "secret": _cifrar(clave, _AAD_CLIENTE, client_secret)}
            self._escribir(datos)

    def client(self) -> tuple[str, str] | None:
        """Devuelve (client_id, client_secret), o None si todavía no hay cliente."""
        with self._lock:
            datos = self._leer()
            cliente = datos.get("client")
            if cliente is None:
                return None
            clave = self._clave_para_leer(datos)
            return cliente["client_id"], _descifrar(clave, _AAD_CLIENTE, cliente["secret"])

    def client_id(self) -> str | None:
        """El id del cliente de OAuth, sin tocar la clave."""
        with self._lock:
            cliente = self._leer().get("client")
            return None if cliente is None else cliente["client_id"]

    def put_account(self, email: str, refresh_token: str) -> MailAccount:
        """Guarda o reemplaza una cuenta, con estado "ok" y el token cifrado."""
        correo = normalizar(email)
        with self._lock:
            datos = self._leer()
            clave = self._clave_para_escribir(datos)
            conectada = datetime.now(UTC).isoformat()
            datos["accounts"][correo] = {
                "refresh_token": _cifrar(clave, _aad_cuenta(correo), refresh_token),
                "status": "ok",
                "connected_at": conectada,
            }
            self._escribir(datos)
            return MailAccount(email=correo, status="ok", connected_at=conectada)

    def refresh_token(self, email: str) -> str:
        """Devuelve el token de refresco de la cuenta. KeyError si no existe."""
        correo = normalizar(email)
        with self._lock:
            datos = self._leer()
            cuenta = datos["accounts"][correo]
            clave = self._clave_para_leer(datos)
            return _descifrar(clave, _aad_cuenta(correo), cuenta["refresh_token"])

    def set_status(self, email: str, status: str) -> None:
        """Marca la cuenta como "ok" o "reconnect". No toca el token."""
        if status not in _ESTADOS:
            raise ValueError(f"Estado de cuenta desconocido: {status!r}.")
        correo = normalizar(email)
        with self._lock:
            datos = self._leer()
            if correo not in datos["accounts"]:
                raise KeyError(correo)
            datos["accounts"][correo]["status"] = status
            self._escribir(datos)

    def delete_account(self, email: str) -> None:
        """Quita la cuenta. No hace falta la clave para borrarla."""
        with self._lock:
            datos = self._leer()
            if datos["accounts"].pop(normalizar(email), None) is not None:
                self._escribir(datos)

    def accounts(self) -> list[MailAccount]:
        """Las cuentas guardadas. Sin clave válida, todas figuran como "reconnect"."""
        with self._lock:
            datos = self._leer()
            con_clave = self._clave_valida(datos) is not None
            return [
                MailAccount(
                    email=correo,
                    status=cuenta["status"] if con_clave else "reconnect",
                    connected_at=cuenta["connected_at"],
                )
                for correo, cuenta in datos["accounts"].items()
            ]

    def _leer(self) -> dict[str, Any]:
        """Lee y valida el JSON. Lo que no encaja es VaultLocked, nunca KeyError."""
        try:
            datos = json.loads(self._path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {"accounts": {}}
        except (OSError, ValueError):
            raise VaultLocked(_DANADA) from None
        if not _estructura_valida(datos):
            raise VaultLocked(_DANADA)
        datos.setdefault("accounts", {})
        return datos

    def _escribir(self, datos: dict[str, Any]) -> None:
        _private_json_write(self._path, datos)

    def _clave_valida(self, datos: dict[str, Any]) -> bytes | None:
        """La clave si mide 32 bytes y descifra el bloque de verificación de estos datos. No escribe."""
        try:
            clave = self._key_path.read_bytes()
        except OSError:
            return None
        if len(clave) != _CLAVE_BYTES:
            return None
        verificacion = datos.get("verificacion")
        if not isinstance(verificacion, str):
            return None
        try:
            ok = _descifrar(clave, _AAD_VERIFICACION, verificacion) == _TEXTO_VERIFICACION
        except VaultLocked:
            return None
        return clave if ok else None

    def _clave_para_leer(self, datos: dict[str, Any]) -> bytes:
        clave = self._clave_valida(datos)
        if clave is None:
            raise VaultLocked(_CERRADA)
        return clave

    def _clave_para_escribir(self, datos: dict[str, Any]) -> bytes:
        clave = self._clave_valida(datos)
        if clave is not None:
            return clave
        if _hay_secretos(datos):
            raise VaultLocked(_CERRADA)
        # Sin datos que perder, una clave vacía, de largo malo o ajena se reemplaza por una nueva.
        self._key_path.unlink(missing_ok=True)
        clave = self._crear_clave()
        datos["verificacion"] = _cifrar(clave, _AAD_VERIFICACION, _TEXTO_VERIFICACION)
        return clave

    def _crear_clave(self) -> bytes:
        self._key_path.parent.mkdir(parents=True, exist_ok=True)
        clave = secrets.token_bytes(_CLAVE_BYTES)
        try:
            fd = os.open(
                self._key_path,
                os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0),
                0o600,
            )
        except FileExistsError:
            # Otro proceso la creó justo antes; sólo sirve si la lee completa.
            try:
                existente = self._key_path.read_bytes()
            except OSError:
                existente = b""
            if len(existente) != _CLAVE_BYTES:
                raise VaultLocked("La clave de la bóveda de correo apareció a medias.") from None
            return existente
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(clave)
                stream.flush()
                os.fsync(stream.fileno())
        except BaseException:
            self._key_path.unlink(missing_ok=True)
            raise
        return clave


def _hay_secretos(datos: dict[str, Any]) -> bool:
    return datos.get("client") is not None or bool(datos["accounts"])


def _estructura_valida(datos: Any) -> bool:
    if not isinstance(datos, dict):
        return False
    cuentas = datos.get("accounts", {})
    if not isinstance(cuentas, dict):
        return False
    if "verificacion" in datos and not isinstance(datos["verificacion"], str):
        return False
    cliente = datos.get("client")
    if cliente is not None and not _cliente_valido(cliente):
        return False
    return all(_cuenta_valida(cuenta) for cuenta in cuentas.values())


def _cliente_valido(cliente: Any) -> bool:
    return (
        isinstance(cliente, dict)
        and isinstance(cliente.get("client_id"), str)
        and isinstance(cliente.get("secret"), str)
    )


def _cuenta_valida(cuenta: Any) -> bool:
    return (
        isinstance(cuenta, dict)
        and isinstance(cuenta.get("refresh_token"), str)
        and cuenta.get("status") in _ESTADOS
        and isinstance(cuenta.get("connected_at"), str)
    )


def normalizar(email: str) -> str:
    return email.strip().lower()


def _aad_cuenta(correo: str) -> bytes:
    return f"account:{correo}".encode()


def _cifrar(clave: bytes, aad: bytes, texto: str) -> str:
    nonce = secrets.token_bytes(_NONCE_BYTES)
    cifrado = AESGCM(clave).encrypt(nonce, texto.encode("utf-8"), aad)
    return base64.b64encode(nonce + cifrado).decode("ascii")


def _descifrar(clave: bytes, aad: bytes, blob: str) -> str:
    try:
        crudo = base64.b64decode(blob, validate=True)
        return AESGCM(clave).decrypt(crudo[:_NONCE_BYTES], crudo[_NONCE_BYTES:], aad).decode("utf-8")
    except (InvalidTag, ValueError):
        raise VaultLocked("No se pudo descifrar el token: la clave no coincide con la bóveda.") from None
