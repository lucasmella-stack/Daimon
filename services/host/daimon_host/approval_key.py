"""La clave de aprobación: el secreto que sólo la ventana de Daimon puede leer.

Un pedido que sale de la máquina (mandar un correo, publicar) se aprueba con la
cabecera `x-daimon-approval`. Su valor es el contenido de `approval.key`, que vive
en la carpeta de configuración de la persona: `secret_paths()` del agente la tapa,
así que un agente o un proceso local que no sea la ventana no la puede leer.
"""

from __future__ import annotations

import hmac
import logging
import os
import re
import secrets
from pathlib import Path

from .config import default_config_path

#: La cabecera que lleva la clave. Starlette la compara sin distinguir mayúsculas.
APPROVAL_HEADER = "x-daimon-approval"

_CLAVE_VALIDA = re.compile(r"[0-9a-f]{64}")

_log = logging.getLogger(__name__)


def approval_key_path() -> Path:
    return default_config_path().with_name("approval.key")


def _leer_clave() -> str:
    try:
        return approval_key_path().read_text(encoding="utf-8").strip()
    except (OSError, UnicodeDecodeError):
        return ""


def ensure_approval_key() -> None:
    """Deja la clave lista: la crea si falta y la pone en 0600. Nunca tira.

    Si no puede crearla o leerla, avisa (sin la clave) y el host arranca igual: sin
    clave válida, `approval_header_ok` no coincide con nada y los externos quedan cerrados.
    """
    try:
        if _CLAVE_VALIDA.fullmatch(_leer_clave()):
            _cerrar_permisos(approval_key_path())
            return
        _crear_clave(approval_key_path())
    except OSError as exc:
        _log.warning(
            "no se pudo preparar la clave de aprobación (%s): los pedidos externos quedan cerrados hasta arreglarlo",
            exc.strerror or type(exc).__name__,
        )


def _cerrar_permisos(path: Path) -> None:
    """Una clave válida con permisos flojos vuelve a 0600. En Windows no hay modo POSIX que aplicar."""
    if os.name != "posix":
        return
    try:
        path.chmod(0o600)
    except OSError as exc:
        # La clave sigue sirviendo; sólo avisamos que quedó con permisos que no son los de siempre.
        _log.warning(
            "no se pudo poner 0600 a la clave de aprobación (%s): revisá sus permisos a mano",
            exc.strerror or type(exc).__name__,
        )


def _crear_clave(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # Vacía o rota (se cortó a mitad de escribirla): se reemplaza, que nada más depende de ella.
    path.unlink(missing_ok=True)
    clave = secrets.token_hex(32)
    try:
        fd = os.open(
            path,
            os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0),
            0o600,
        )
    except FileExistsError:
        # Otro proceso la está creando justo ahora. Dos procesos que encuentran el archivo vacío
        # pueden pisarse: el resultado es una clave válida o un archivo vacío, y el vacío cierra
        # los externos (approval_header_ok no coincide con nada) hasta el próximo arranque.
        return
    try:
        with os.fdopen(fd, "w", encoding="ascii") as stream:
            stream.write(clave)
            stream.flush()
            os.fsync(stream.fileno())
    except BaseException:
        path.unlink(missing_ok=True)
        raise


def approval_header_ok(value: str | None) -> bool:
    """True sólo si la cabecera es exactamente la clave guardada.

    Sin archivo, vacío o mal formado no hay clave y nada coincide: ni la cabecera vacía.
    """
    if not value:
        return False
    esperada = _leer_clave()
    if not _CLAVE_VALIDA.fullmatch(esperada):
        return False
    return hmac.compare_digest(value.encode("utf-8"), esperada.encode("utf-8"))
