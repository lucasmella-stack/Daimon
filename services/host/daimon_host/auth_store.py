"""SQLite account/session store for local Daimon accounts.

Raw session tokens never reach disk (only their SHA-256), and GitHub access
tokens are deliberately never stored at all — a compromised auth.sqlite3 must not
hand the attacker the user's GitHub.

Passwords use scrypt with a per-user random salt.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import sqlite3
import time
from pathlib import Path

from pydantic import BaseModel

SESSION_TOKEN_BYTES = 32


class AuthUser(BaseModel):
    """A Daimon account as exposed over the wire (never carries secrets)."""

    id: str
    email: str
    username: str | None = None
    name: str | None = None


class AuthStoreConflict(RuntimeError):
    """An email or username is already assigned to another Daimon account."""


def default_auth_db_path() -> Path:
    """Where the account DB lives (``DAIMON_AUTH_DB`` overrides)."""
    configured = os.environ.get("DAIMON_AUTH_DB", "").strip()
    if configured:
        return Path(configured).expanduser()
    local_app_data = os.environ.get("LOCALAPPDATA")
    root = Path(local_app_data) if local_app_data else Path.home() / ".local" / "share"
    return root / "Daimon" / "auth.sqlite3"


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _password_hash(password: str, salt: bytes) -> str:
    return hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=2**14,
        r=8,
        p=1,
        dklen=32,
        maxmem=64 * 1024 * 1024,
    ).hex()


def _row_to_user(row: sqlite3.Row | None) -> AuthUser:
    if row is None:
        raise RuntimeError("No se encontró el usuario recién creado.")
    return AuthUser(
        id=row["id"],
        email=row["email"],
        username=row["username"],
        name=row["name"],
    )


SECONDS_PER_DAY = 24 * 60 * 60


def session_duration_days() -> int:
    """Session lifetime in days, clamped to [1, 365] (``DAIMON_AUTH_SESSION_DAYS``)."""
    raw_value = os.environ.get("DAIMON_AUTH_SESSION_DAYS", "30")
    try:
        return min(365, max(1, int(raw_value)))
    except ValueError:
        return 30


class AuthStore:
    """SQLite account/session store. Raw session tokens never reach disk."""

    def __init__(self, database_path: Path | None = None) -> None:
        self.database_path = database_path or default_auth_db_path()
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.database_path)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys=ON")
        return connection

    def _initialize(self) -> None:
        with self._connect() as connection:
            connection.execute("PRAGMA journal_mode=WAL")
            connection.execute("PRAGMA foreign_keys=OFF")
            columns = {row["name"]: row for row in connection.execute("PRAGMA table_info(users)").fetchall()}
            if columns and (
                "username" not in columns or "password_hash" not in columns or columns["github_id"]["notnull"] == 1
            ):
                self._migrate_github_only_schema(connection)
            self._create_schema(connection)
            connection.execute("PRAGMA foreign_keys=ON")

    @staticmethod
    def _create_schema(connection: sqlite3.Connection) -> None:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                username TEXT UNIQUE COLLATE NOCASE,
                name TEXT,
                password_hash TEXT,
                password_salt TEXT,
                github_id TEXT UNIQUE,
                github_login TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL
            )
            """
        )
        connection.execute("CREATE INDEX IF NOT EXISTS sessions_expires_at ON sessions(expires_at)")

    @staticmethod
    def _migrate_github_only_schema(connection: sqlite3.Connection) -> None:
        """Preserve existing GitHub accounts while opening the schema to password auth."""
        has_sessions = connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'"
        ).fetchone()
        connection.execute("ALTER TABLE users RENAME TO users_legacy")
        if has_sessions:
            connection.execute("ALTER TABLE sessions RENAME TO sessions_legacy")
        AuthStore._create_schema(connection)
        connection.execute(
            """
            INSERT INTO users (
                id, email, username, name, password_hash, password_salt,
                github_id, github_login, created_at, updated_at
            )
            SELECT
                legacy.id,
                legacy.email,
                CASE
                    WHEN (
                        SELECT COUNT(*) FROM users_legacy AS candidate
                        WHERE lower(candidate.github_login) = lower(legacy.github_login)
                    ) = 1 THEN legacy.github_login
                    ELSE NULL
                END,
                legacy.name,
                NULL,
                NULL,
                legacy.github_id,
                legacy.github_login,
                legacy.created_at,
                legacy.updated_at
            FROM users_legacy AS legacy
            """
        )
        if has_sessions:
            connection.execute(
                """
                INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
                SELECT token_hash, user_id, created_at, expires_at FROM sessions_legacy
                """
            )
            connection.execute("DROP TABLE sessions_legacy")
        connection.execute("DROP TABLE users_legacy")

    def create_password_user(
        self,
        *,
        email: str,
        username: str,
        password: str,
        name: str | None,
    ) -> AuthUser:
        """Create an email+password account.

        Raises:
            AuthStoreConflict: The email or username already belongs to someone.
        """
        now = int(time.time())
        salt = secrets.token_bytes(16)
        user_id = f"account:{secrets.token_hex(16)}"
        with self._connect() as connection:
            if connection.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
                raise AuthStoreConflict("Ya existe una cuenta con ese email.")
            if connection.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
                raise AuthStoreConflict("Ese nombre de usuario ya está en uso.")
            try:
                connection.execute(
                    """
                    INSERT INTO users (
                        id, email, username, name, password_hash, password_salt,
                        github_id, github_login, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
                    """,
                    (
                        user_id,
                        email,
                        username,
                        name or username,
                        _password_hash(password, salt),
                        salt.hex(),
                        now,
                        now,
                    ),
                )
            except sqlite3.IntegrityError as exc:
                raise AuthStoreConflict("El email o usuario ya está registrado.") from exc
            row = connection.execute("SELECT id, email, username, name FROM users WHERE id = ?", (user_id,)).fetchone()
        return _row_to_user(row)

    def authenticate_password(self, *, identifier: str, password: str) -> AuthUser | None:
        """Verify an email/username + password pair.

        Siempre calcula un scrypt (aunque el usuario no exista) para que el tiempo
        de respuesta no revele qué cuentas están registradas.

        Returns:
            The matching user, or None when the credentials are wrong.
        """
        field = "email" if "@" in identifier else "username"
        with self._connect() as connection:
            row = connection.execute(
                f"SELECT id, email, username, name, password_hash, password_salt FROM users WHERE {field} = ?",  # noqa: S608 - field is fixed above
                (identifier,),
            ).fetchone()
        salt = bytes.fromhex(row["password_salt"]) if row and row["password_salt"] else bytes(16)
        expected = row["password_hash"] if row and row["password_hash"] else "0" * 64
        candidate = _password_hash(password, salt)
        if row is None or not hmac.compare_digest(candidate, expected):
            return None
        return _row_to_user(row)

    def upsert_github_user(self, *, github_id: str, github_login: str, email: str, name: str | None) -> AuthUser:
        """Create or update the account backed by a GitHub identity."""
        now = int(time.time())
        user_id = f"github:{github_id}"
        with self._connect() as connection:
            existing = connection.execute(
                "SELECT id, username FROM users WHERE github_id = ? OR email = ? ORDER BY github_id IS NULL",
                (github_id, email),
            ).fetchone()
            if existing:
                user_id = existing["id"]
                username = existing["username"]
                if not username:
                    taken = connection.execute(
                        "SELECT 1 FROM users WHERE username = ? AND id != ?",
                        (github_login, user_id),
                    ).fetchone()
                    username = None if taken else github_login
                connection.execute(
                    """
                    UPDATE users SET email = ?, username = ?, name = ?, github_id = ?,
                        github_login = ?, updated_at = ? WHERE id = ?
                    """,
                    (email, username, name, github_id, github_login, now, user_id),
                )
            else:
                taken = connection.execute("SELECT 1 FROM users WHERE username = ?", (github_login,)).fetchone()
                username = f"github-{github_id}" if taken else github_login
                connection.execute(
                    """
                    INSERT INTO users (
                        id, email, username, name, password_hash, password_salt,
                        github_id, github_login, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)
                    """,
                    (user_id, email, username, name, github_id, github_login, now, now),
                )
            row = connection.execute(
                "SELECT id, email, username, name FROM users WHERE github_id = ?", (github_id,)
            ).fetchone()
        return _row_to_user(row)

    @staticmethod
    def _password_matches(row: sqlite3.Row | None, password: str) -> bool:
        """scrypt contra el hash guardado; una cuenta sin contraseña nunca coincide."""
        if row is None or not row["password_hash"] or not row["password_salt"]:
            return False
        candidate = _password_hash(password, bytes.fromhex(row["password_salt"]))
        return hmac.compare_digest(candidate, row["password_hash"])

    def update_profile(
        self,
        user_id: str,
        *,
        email: str | None = None,
        username: str | None = None,
        name: str | None = None,
        current_password: str | None = None,
    ) -> AuthUser:
        """Cambia nombre, usuario o email. El email pide la contraseña actual.

        Raises:
            AuthStoreConflict: El email o el usuario ya son de otra cuenta.
            PermissionError: Cambiar el email sin la contraseña actual correcta.
            KeyError: La cuenta no existe.
        """
        with self._connect() as connection:
            row = connection.execute(
                "SELECT id, email, username, name, password_hash, password_salt FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if row is None:
                raise KeyError("account not found")
            changes: dict[str, str] = {}
            if email is not None and email != row["email"]:
                # Una cuenta sólo de GitHub no tiene contraseña: su email viene de GitHub.
                if not self._password_matches(row, current_password or ""):
                    raise PermissionError("La contraseña actual no es correcta.")
                if connection.execute("SELECT 1 FROM users WHERE email = ? AND id != ?", (email, user_id)).fetchone():
                    raise AuthStoreConflict("Ya existe una cuenta con ese email.")
                changes["email"] = email
            if username is not None and username != row["username"]:
                if connection.execute(
                    "SELECT 1 FROM users WHERE username = ? AND id != ?", (username, user_id)
                ).fetchone():
                    raise AuthStoreConflict("Ese nombre de usuario ya está en uso.")
                changes["username"] = username
            if name is not None:
                changes["name"] = name
            if changes:
                assignments = ", ".join(f"{column} = ?" for column in changes)
                try:
                    connection.execute(
                        f"UPDATE users SET {assignments}, updated_at = ? WHERE id = ?",  # noqa: S608 - columnas fijas
                        (*changes.values(), int(time.time()), user_id),
                    )
                except sqlite3.IntegrityError as exc:
                    # Otra cuenta lo tomó entre el SELECT y el UPDATE: 409, no 500.
                    raise AuthStoreConflict("El email o usuario ya está registrado.") from exc
            updated = connection.execute(
                "SELECT id, email, username, name FROM users WHERE id = ?", (user_id,)
            ).fetchone()
        return _row_to_user(updated)

    def change_password(self, user_id: str, *, current_password: str, new_password: str, keep_token: str) -> None:
        """Cambia la contraseña y cierra todas las demás sesiones de la cuenta.

        Raises:
            PermissionError: La contraseña actual no es correcta.
            KeyError: La cuenta no existe.
        """
        salt = secrets.token_bytes(16)
        with self._connect() as connection:
            row = connection.execute(
                "SELECT password_hash, password_salt FROM users WHERE id = ?", (user_id,)
            ).fetchone()
            if row is None:
                raise KeyError("account not found")
            if not self._password_matches(row, current_password):
                raise PermissionError("La contraseña actual no es correcta.")
            connection.execute(
                "UPDATE users SET password_hash = ?, password_salt = ?, updated_at = ? WHERE id = ?",
                (_password_hash(new_password, salt), salt.hex(), int(time.time()), user_id),
            )
            connection.execute(
                "DELETE FROM sessions WHERE user_id = ? AND token_hash != ?",
                (user_id, _token_hash(keep_token)),
            )

    def create_session(self, user: AuthUser, *, duration_days: int) -> str:
        """Mint a session token (only its hash is persisted). Prunes expired rows."""
        token = secrets.token_urlsafe(SESSION_TOKEN_BYTES)
        now = int(time.time())
        expires_at = now + duration_days * SECONDS_PER_DAY
        with self._connect() as connection:
            connection.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
            connection.execute(
                "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
                (_token_hash(token), user.id, now, expires_at),
            )
        return token

    def current_user(self) -> AuthUser | None:
        """La cuenta con la sesión vigente más reciente: quien está usando Daimon en la PC.

        El teléfono no tiene sesión propia (entra por la puerta con su token de dispositivo), así
        que su pie de cuenta muestra a quien entró último en la PC. Sin sesión vigente, `None`.
        """
        now = int(time.time())
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT users.id, users.email, users.username, users.name
                FROM sessions JOIN users ON users.id = sessions.user_id
                WHERE sessions.expires_at > ?
                ORDER BY sessions.created_at DESC
                LIMIT 1
                """,
                (now,),
            ).fetchone()
        return _row_to_user(row) if row else None

    def get_session_user(self, token: str, *, renew_days: int | None = None) -> AuthUser | None:
        """Resolve a raw session token to its user, or None when invalid/expired.

        Con `renew_days`, usar la sesión la renueva: vence a esos días del último
        uso, no de cuando se creó. Sin eso, quien abre la app todos los días igual
        tenía que volver a entrar al mes justo del login. El vencimiento se corre
        como mucho una vez por día, para no escribir en cada pedido.
        """
        now = int(time.time())
        token_hash = _token_hash(token)
        with self._connect() as connection:
            connection.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
            row = connection.execute(
                """
                SELECT users.id, users.email, users.username, users.name, sessions.expires_at
                FROM sessions JOIN users ON users.id = sessions.user_id
                WHERE sessions.token_hash = ? AND sessions.expires_at > ?
                """,
                (token_hash, now),
            ).fetchone()
            if row is not None and renew_days is not None:
                renewed = now + renew_days * SECONDS_PER_DAY
                if renewed - row["expires_at"] >= SECONDS_PER_DAY:
                    connection.execute("UPDATE sessions SET expires_at = ? WHERE token_hash = ?", (renewed, token_hash))
        return _row_to_user(row) if row else None
