"""Hablarle a otro host por el relevo, sellado de punta a punta: lo que hace el teléfono, desde Python.

El formato es el de `services/host-rs/crates/daimon-relay/src/crypto.rs`; las pruebas usan sus vectores fijos.
"""

from __future__ import annotations

import base64
import json
import os
import secrets
import struct
import time
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

import httpx

# `cryptography` se importa al usarla: sin ella el host arranca igual (`test_mail_host_sin_cryptography`).
if TYPE_CHECKING:
    from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305

_INFO = b"daimon-relay v1"
TIMEOUT_S = 60.0


class RelayError(RuntimeError):
    """No se pudo hablar con el otro host. El mensaje es para la persona."""


def seal_request(
    public_key: bytes, plain: bytes, *, ephemeral: bytes | None = None, nonce: bytes | None = None
) -> tuple[bytes, ChaCha20Poly1305]:
    """Sella un pedido para el dueño de esa llave. Devuelve lo que viaja y con qué se abre la respuesta."""
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
    from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305
    from cryptography.hazmat.primitives.hashes import SHA256
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    secret = X25519PrivateKey.from_private_bytes(ephemeral or os.urandom(32))
    ephemeral_public = secret.public_key().public_bytes_raw()
    shared = secret.exchange(X25519PublicKey.from_public_bytes(public_key))
    key = HKDF(algorithm=SHA256(), length=32, salt=ephemeral_public + public_key, info=_INFO).derive(shared)
    cipher = ChaCha20Poly1305(key)
    nonce = nonce or os.urandom(12)
    return ephemeral_public + nonce + cipher.encrypt(nonce, plain, b"req"), cipher


def open_response(cipher: ChaCha20Poly1305, raw: bytes) -> tuple[int, bytes]:
    """El estado y el cuerpo. Sin el marco final (vacío) la respuesta llegó cortada."""
    from cryptography.exceptions import InvalidTag

    chunks: list[bytes] = []
    at = 0
    try:
        while at < len(raw):
            (size,) = struct.unpack_from(">I", raw, at)
            sealed = raw[at + 4 : at + 4 + size]
            chunk = cipher.decrypt(b"\0" * 4 + struct.pack(">Q", len(chunks)), sealed, b"res")
            if not chunk:
                return int(json.loads(chunks[0])["status"]), b"".join(chunks[1:])
            chunks.append(chunk)
            at += 4 + size
    except (InvalidTag, struct.error, ValueError, KeyError, IndexError) as exc:
        raise RelayError("La respuesta del servidor llegó rota.") from exc
    raise RelayError("Se cortó la conexión con el servidor.")


@dataclass(frozen=True)
class Peer:
    """A quién se le habla: el relevo, su id, su llave pública (base64) y la llave que nos dio."""

    relay: str
    pc: str
    pk: str
    token: str = ""


def request(peer: Peer, method: str, path: str, body: Any = None, *, http: httpx.Client | None = None) -> Any:
    """Un pedido JSON por el relevo.

    Raises:
        RelayError: Si no hay relevo, el otro host no está, o contestó un error.
    """
    headers = {"content-type": "application/json"}
    if peer.token:
        headers["authorization"] = f"Bearer {peer.token}"
    plain = json.dumps(
        {
            "method": method,
            "path": path,
            "headers": headers,
            "body": base64.b64encode(b"" if body is None else json.dumps(body).encode()).decode(),
            "ts": int(time.time()),
            "id": secrets.token_hex(16),
        }
    ).encode()
    sealed, cipher = seal_request(base64.b64decode(peer.pk), plain)
    post = http.post if http is not None else httpx.post
    try:
        response = post(
            f"{peer.relay}/v1/relay/{peer.pc}",
            content=sealed,
            headers={"content-type": "application/octet-stream"},
            timeout=TIMEOUT_S,
        )
    except httpx.HTTPError as exc:
        raise RelayError(f"No llego al relevo ({type(exc).__name__}).") from exc
    if response.status_code == 503:
        raise RelayError("El servidor no está conectado al relevo.")
    if response.status_code != 200:
        raise RelayError(f"El relevo contestó {response.status_code}.")
    status, raw = open_response(cipher, response.content)
    try:
        answer = json.loads(raw or b"null")
    except ValueError as exc:
        raise RelayError("El servidor contestó algo que no se entiende.") from exc
    if status >= 400:
        detail = answer.get("detail") if isinstance(answer, dict) else None
        raise RelayError(str(detail or f"El servidor contestó {status}."))
    return answer
