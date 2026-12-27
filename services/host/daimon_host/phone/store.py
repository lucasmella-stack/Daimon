"""Los teléfonos emparejados y los códigos de un solo uso con que se emparejan.

El escritorio pide un código, lo muestra como QR y el teléfono lo canjea por su
propia llave. De ninguno de los dos se guarda el valor: sólo su SHA-256. Un código
vence a los 10 minutos y se canjea una sola vez; pedir uno nuevo anula el anterior.
Cada teléfono tiene su llave, y quitarlo desde el escritorio la invalida al toque
(idea tomada de OpenBot, reescrita: allá el código queda ligado a la clave pública
del host; acá, en la red de casa y sin TLS, alcanza con que sea de un uso y corto).
"""

from __future__ import annotations

import hashlib
import json
import os
import secrets
import sqlite3
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from ..agent_kernel._base import _ClosingConnection, _new_id
from ..paths import data_dir

CODE_TTL = timedelta(minutes=10)
# Cada cuánto se anota «visto por última vez»: no hace falta escribir en cada pedido.
SEEN_EVERY = timedelta(minutes=1)
NAME_MAX = 60

#: Lo que el teléfono puede hacer por su puerta, configurable desde la computadora (Lucas, 29/11:
#: «que se pueda configurar»). De fábrica, todo lo que la app ya usaba: abrir la consola de una
#: sesión de Código y cambiar el Equipo y la política. La llave vence si el teléfono no se usa en
#: `idle_days` días (0 = nunca); antes no vencía nunca.
DEFAULT_PERMISSIONS: dict[str, Any] = {"terminal": True, "team": True, "idle_days": 90}
IDLE_DAYS_CHOICES = (0, 7, 30, 90)


class PairingError(Exception):
    """El código no sirve: no existe, venció o ya se usó. El mensaje es para la persona."""


def default_phone_path() -> Path:
    return Path(os.environ.get("DAIMON_PHONE_DB") or data_dir() / "phone.db")


def _hash(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


def _iso(moment: datetime) -> str:
    return moment.astimezone(UTC).isoformat(timespec="seconds")


def _device(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "created_at": row["created_at"],
        "last_seen_at": row["last_seen_at"],
    }


# Del servidor sin PC (`standby/`): qué aparato es el dueño y con qué código se enlaza.
_OWNER = "standby_owner"
_OWNER_CODE = "standby_owner_code"
# Para qué teléfono de la PC es el último código, y de cuál es cada aparato (`standby_phone:<aparato>`).
_PHONE_CODE = "standby_phone_code"
_PHONE = "standby_phone:"


def _setting(conn: sqlite3.Connection, key: str) -> Any:
    row = conn.execute("SELECT value FROM phone_setting WHERE key = ?", (key,)).fetchone()
    return json.loads(row["value"]) if row else None


def _set_setting(conn: sqlite3.Connection, key: str, value: Any) -> None:
    conn.execute(
        "INSERT INTO phone_setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, json.dumps(value)),
    )


class PhoneStore:
    def __init__(self, path: Path | None = None) -> None:
        self.path = path or default_phone_path()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS phone_code (
                  code_hash TEXT PRIMARY KEY,
                  created_at TEXT NOT NULL,
                  expires_at TEXT NOT NULL,
                  used_at TEXT
                );
                CREATE TABLE IF NOT EXISTS phone_device (
                  id TEXT PRIMARY KEY,
                  name TEXT NOT NULL,
                  token_hash TEXT NOT NULL UNIQUE,
                  created_at TEXT NOT NULL,
                  last_seen_at TEXT NOT NULL,
                  revoked_at TEXT
                );
                CREATE TABLE IF NOT EXISTS phone_setting (
                  key TEXT PRIMARY KEY,
                  value TEXT NOT NULL
                );
                """
            )

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=10.0, factory=_ClosingConnection)
        conn.row_factory = sqlite3.Row
        return conn

    def new_code(self, *, now: datetime, owner: bool = False, phone: str | None = None) -> tuple[str, str]:
        """Un código nuevo y su vencimiento. Los que no se canjearon dejan de servir.

        `owner`: quien lo canjee pasa a ser el dueño de este servidor (`owner_id`).
        `phone`: qué teléfono de esa PC lo va a canjear, para quitarlo acá cuando lo quiten allá (`keep_phones`).
        """
        code = secrets.token_urlsafe(24)
        expires = _iso(now + CODE_TTL)
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM phone_code WHERE used_at IS NULL")
            conn.execute(
                "INSERT INTO phone_code (code_hash, created_at, expires_at) VALUES (?, ?, ?)",
                (_hash(code), _iso(now), expires),
            )
            if owner:
                _set_setting(conn, _OWNER_CODE, _hash(code))
            if phone:
                _set_setting(conn, _PHONE_CODE, [_hash(code), phone])
            conn.commit()
        return code, expires

    def redeem(self, code: str, name: str, *, now: datetime) -> tuple[dict[str, Any], str]:
        """Canjea el código por un teléfono nuevo y su llave (que sólo se ve esta vez)."""
        clean = " ".join(name.split())[:NAME_MAX] or "Teléfono"
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM phone_code WHERE code_hash = ?", (_hash(code),)).fetchone()
            if row is None:
                raise PairingError("Ese código no es de esta computadora o ya se reemplazó por otro.")
            if row["used_at"] is not None:
                raise PairingError("Ese código ya se usó. Pedí uno nuevo en la computadora.")
            if row["expires_at"] <= _iso(now):
                raise PairingError("El código venció. Pedí uno nuevo en la computadora.")
            conn.execute("UPDATE phone_code SET used_at = ? WHERE code_hash = ?", (_iso(now), row["code_hash"]))
            token = secrets.token_urlsafe(32)
            device_id = _new_id("tel")
            conn.execute(
                "INSERT INTO phone_device (id, name, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
                (device_id, clean, _hash(token), _iso(now), _iso(now)),
            )
            if _setting(conn, _OWNER_CODE) == row["code_hash"]:
                # Una sola PC manda: la llave de la anterior no puede seguir leyendo charlas.
                conn.execute(
                    "UPDATE phone_device SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
                    (_iso(now), _setting(conn, _OWNER) or ""),
                )
                _set_setting(conn, _OWNER, device_id)
            code_hash, phone = _setting(conn, _PHONE_CODE) or (None, None)
            if code_hash == row["code_hash"]:
                _set_setting(conn, _PHONE + device_id, phone)
            conn.commit()
            device = conn.execute("SELECT * FROM phone_device WHERE id = ?", (device_id,)).fetchone()
        return _device(device), token

    def permissions(self) -> dict[str, Any]:
        """Lo que el teléfono puede hacer, con lo de fábrica en lo que nunca se tocó."""
        with self._connect() as conn:
            rows = conn.execute("SELECT key, value FROM phone_setting").fetchall()
        saved = {row["key"]: json.loads(row["value"]) for row in rows if row["key"] in DEFAULT_PERMISSIONS}
        return {**DEFAULT_PERMISSIONS, **saved}

    def set_permissions(self, changes: dict[str, Any]) -> dict[str, Any]:
        """Cambia lo que se mande; cualquier valor fuera de lo previsto se rechaza entero.

        Raises:
            ValueError: Una clave desconocida o un valor que no es del tipo esperado.
        """
        for key, value in changes.items():
            if key in ("terminal", "team"):
                if not isinstance(value, bool):
                    raise ValueError(f"«{key}» es sí o no.")
            elif key == "idle_days":
                if isinstance(value, bool) or value not in IDLE_DAYS_CHOICES:
                    raise ValueError(
                        f"La llave vence a los {', '.join(map(str, IDLE_DAYS_CHOICES))} días (0 es nunca)."
                    )
            else:
                raise ValueError(f"No hay un permiso «{key}».")
        with self._lock, self._connect() as conn:
            for key, value in changes.items():
                _set_setting(conn, key, value)
            conn.commit()
        return self.permissions()

    def device_for_token(self, token: str, *, now: datetime) -> dict[str, Any] | None:
        """El teléfono dueño de esa llave, si sigue emparejado y se usó dentro del plazo."""
        if not token:
            return None
        idle_days = self.permissions()["idle_days"]
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM phone_device WHERE token_hash = ? AND revoked_at IS NULL", (_hash(token),)
            ).fetchone()
            if row is None:
                return None
            # El dueño de un servidor es una PC que puede pasar meses apagada: su llave no vence.
            if (
                idle_days
                and row["id"] != _setting(conn, _OWNER)
                and row["last_seen_at"] <= _iso(now - timedelta(days=idle_days))
            ):
                # Vencida por no usarse: queda quitada, como si se la hubiera quitado desde la PC, y el
                # teléfono vuelve a la pantalla de emparejar.
                conn.execute("UPDATE phone_device SET revoked_at = ? WHERE id = ?", (_iso(now), row["id"]))
                conn.commit()
                return None
            if row["last_seen_at"] <= _iso(now - SEEN_EVERY):
                conn.execute("UPDATE phone_device SET last_seen_at = ? WHERE id = ?", (_iso(now), row["id"]))
                conn.commit()
        return _device(row)

    def keep_phones(self, phones: list[str], *, now: datetime) -> None:
        """Quita los teléfonos que la PC dueña ya no tiene: uno perdido tampoco le habla más a este servidor."""
        with self._lock, self._connect() as conn:
            for row in conn.execute("SELECT id FROM phone_device WHERE revoked_at IS NULL").fetchall():
                phone = _setting(conn, _PHONE + row["id"])
                if phone is not None and phone not in phones:
                    conn.execute("UPDATE phone_device SET revoked_at = ? WHERE id = ?", (_iso(now), row["id"]))
            conn.commit()

    def owner_id(self) -> str | None:
        """En el servidor sin PC: la PC que canjeó el último código de dueño (`new_code(owner=True)`)."""
        with self._connect() as conn:
            return _setting(conn, _OWNER)

    def devices(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM phone_device WHERE revoked_at IS NULL ORDER BY created_at DESC"
            ).fetchall()
        return [_device(row) for row in rows]

    def revoke(self, device_id: str, *, now: datetime) -> bool:
        with self._lock, self._connect() as conn:
            cur = conn.execute(
                "UPDATE phone_device SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", (_iso(now), device_id)
            )
            conn.commit()
        return cur.rowcount == 1
