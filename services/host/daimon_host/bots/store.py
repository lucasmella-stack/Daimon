"""El almacén de los bots: quiénes son, sus fichas, sus charlas y sus ajustes.

SQLite/WAL en un archivo propio junto al del kernel de agentes. No vive dentro
de las tablas del kernel a propósito: aquél evita los conceptos de interfaz
(nombre, cara, última línea) para poder cambiar de motor sin tocar Chat ni
Editor, y un bot es justamente eso.

Nada acá borra filas. Archivar un bot lo saca de la lista y conserva su charla;
un turno fallido queda escrito como fallido, y si se reintenta pasa a
`retried`. El historial que ve el modelo (`history`) deja afuera lo que no fue
una respuesta de verdad.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

from ..agent_kernel._base import _ClosingConnection, _new_id, _now
from ..paths import data_dir
from ..reasoning_variants import VARIANT_ORDER
from .appearance import EYE_STYLE_IDS, SHELL_COLOR_IDS, random_look

#: El hilo fijo del creador de bots. No es un bot: no tiene fila. El id quedó de
#: cuando el creador era "Daimon" a secas; es interno y no se muestra.
CREATOR_THREAD = "daimon"
#: Cómo se llama el creador, para las dos pantallas y para sí mismo. Un solo dueño:
#: el escritorio y el teléfono lo leen de la lista, no lo repiten.
CREATOR_NAME = "Mr. Bot Boss"

#: El ajuste general del modelo y del esfuerzo: los usa el creador, y un bot nuevo
#: nace con ellos. El modelo es una referencia de `resolve_agent_endpoint`:
#: `local`, `cloud` (la conexión activa, con su modelo) o `connection:<id>/<modelo>`.
BOTS_MODEL_SETTING = "model"
BOTS_EFFORT_SETTING = "effort"
DEFAULT_MODEL_REF = "local"
#: Una conexión con un modelo concreto. Sin espacios ni saltos: viaja en el pedido.
_CONNECTION_REF = re.compile(r"connection:[A-Za-z0-9_-]{1,80}/\S{1,160}")

MAX_NAME_CHARS = 60
MAX_MISSION_CHARS = 4000
MAX_PERSONALITY_CHARS = 500
LAST_MESSAGE_CHARS = 200

_ROLES = frozenset({"user", "assistant", "event"})
_STATUSES = frozenset({"ok", "failed", "retried"})
_EDITABLE = (
    "name",
    "mission",
    "personality",
    "eye_style",
    "shell_color",
    "model",
    "effort",
    "mail_account",
    "daily_wakeups",
    "mcp_servers",
    "notify",
)
#: Los servidores MCP que la persona le habilitó a un bot: ids del catálogo o `srv-…` propios.
_ID_SERVIDOR_MCP = re.compile(r"[a-z0-9][a-z0-9-]{0,39}")
MAX_SERVIDORES_MCP = 20
#: Cuántas veces por día puede despertarse solo un bot con una tarea (pieza 4).
DEFAULT_DAILY_WAKEUPS = 48
MAX_DAILY_WAKEUPS = 1440
_SINGLE_LINE = frozenset({"name", "personality"})


class BotNotFound(LookupError):
    """El bot, la ficha o el hilo pedido no existe."""


class DraftNotPending(RuntimeError):
    """La ficha ya se confirmó o se descartó."""


class InvalidBot(ValueError):
    """Los datos de un bot no cumplen el contrato."""


def normalizar_cuenta(correo: str) -> str:
    """La forma en que se guarda la cuenta de correo de un bot: sin espacios y en minúsculas.

    Es la regla de `mail.vault.normalizar`, repetida acá para que bots/ no necesite `cryptography`.
    """
    return correo.strip().lower()


#: Las cuentas de un bot van en la misma columna de siempre, separadas por esto (12/12/2026: un bot
#: puede llevar varias). Una dirección de correo no lleva coma, así que no hay ambigüedad.
SEPARADOR_CUENTAS = ","


def cuentas_de(valor: str) -> list[str]:
    """Las cuentas de correo guardadas de un bot, en orden; [] si no tiene."""
    return [c for c in (valor or "").split(SEPARADOR_CUENTAS) if c]


def _lista_de_cuentas(valor: Any) -> str:
    """Una lista de cuentas lista para guardar: normalizadas, sin repetir y en el orden pedido."""
    if not isinstance(valor, list) or not all(isinstance(c, str) for c in valor):
        raise InvalidBot("las cuentas de correo tienen que ser una lista de direcciones")
    limpias: list[str] = []
    for correo in valor:
        cuenta = normalizar_cuenta(correo)
        if SEPARADOR_CUENTAS in cuenta or "@" not in cuenta:
            raise InvalidBot(f"{correo!r} no es una dirección de correo")
        if cuenta not in limpias:
            limpias.append(cuenta)
    return SEPARADOR_CUENTAS.join(limpias)


def check_model(model: str, effort: str) -> None:
    """Revisa un modelo y un esfuerzo antes de guardarlos (de un bot o del ajuste general).

    Que la conexión exista y tenga clave se ve al usarla: el turno falla diciendo
    por qué, como con cualquier modelo que se cae.

    Raises:
        InvalidBot: La referencia o el esfuerzo no tienen la forma que se entiende.
    """
    if model not in ("local", "cloud") and not _CONNECTION_REF.fullmatch(model):
        raise InvalidBot(f"modelo desconocido: {model!r}. Va local, cloud o connection:<id>/<modelo>")
    if effort and effort not in VARIANT_ORDER:
        raise InvalidBot(f"esfuerzo desconocido: {effort!r}. Los que hay: {', '.join(VARIANT_ORDER)}")


def default_bots_path() -> Path:
    return Path(os.environ.get("DAIMON_BOTS_DB") or data_dir() / "bots.db")


def _clean_fields(fields: dict[str, Any], *, partial: bool) -> dict[str, Any]:
    """Valida y normaliza los campos de un bot.

    Args:
        fields: Los campos recibidos.
        partial: True al editar: sólo se revisa lo que vino.

    Returns:
        Los campos listos para guardar.

    Raises:
        InvalidBot: Algún campo falta, sobra o se sale del contrato.
    """
    if "mail_accounts" in fields:
        # La lista (12/12/2026) se guarda donde siempre; `mail_account` suelto sigue siendo una sola.
        if "mail_account" in fields:
            raise InvalidBot("va mail_accounts o mail_account, no los dos")
        fields = {**fields}
        fields["mail_account"] = _lista_de_cuentas(fields.pop("mail_accounts"))
        if not fields["mail_account"]:
            fields["mail_account"] = ""
    unknown = set(fields) - set(_EDITABLE)
    if unknown:
        raise InvalidBot(f"campos que no se pueden cambiar: {sorted(unknown)}")
    clean: dict[str, Any] = {}
    for key, value in fields.items():
        if key == "mcp_servers":
            # Sin validar que estén conectados: eso lo sabe el host, y lo revisan las rutas.
            if not isinstance(value, list) or not all(
                isinstance(v, str) and _ID_SERVIDOR_MCP.fullmatch(v) for v in value
            ):
                raise InvalidBot("los servidores MCP van como una lista de ids")
            if len(value) > MAX_SERVIDORES_MCP:
                raise InvalidBot(f"como mucho {MAX_SERVIDORES_MCP} servidores MCP por bot")
            clean[key] = json.dumps(list(dict.fromkeys(value)))
            continue
        if key == "daily_wakeups":
            # El tope es un número; `bool` también es int en Python y no vale.
            if isinstance(value, bool) or not isinstance(value, int):
                raise InvalidBot("el tope por día tiene que ser un número")
            if not 1 <= value <= MAX_DAILY_WAKEUPS:
                raise InvalidBot(f"el tope por día va de 1 a {MAX_DAILY_WAKEUPS}")
            clean[key] = value
            continue
        if key == "notify":
            if not isinstance(value, bool):
                raise InvalidBot("los avisos van prendidos o apagados")
            clean[key] = int(value)
            continue
        if not isinstance(value, str):
            raise InvalidBot(f"{key} tiene que ser texto")
        if key == "mail_account":
            # Sin validar que esté conectada: eso lo sabe el host, y lo revisan las rutas.
            # Una sola dirección (o la lista ya armada arriba); una coma suelta no cuela otra cuenta.
            cuentas = [normalizar_cuenta(c) for c in value.split(SEPARADOR_CUENTAS)] if value.strip() else []
            clean[key] = _lista_de_cuentas(cuentas) if len(cuentas) > 1 else (cuentas[0] if cuentas else "")
            continue
        # El nombre y la personalidad van en una línea: entran al texto de sistema
        # del bot, y con saltos de línea podrían reescribirlo. La misión son
        # instrucciones y conserva sus renglones.
        clean[key] = " ".join(value.split()) if key in _SINGLE_LINE else value.strip()

    if "name" in clean or not partial:
        name = clean.get("name", "")
        if not name:
            raise InvalidBot("el bot necesita un nombre")
        if len(name) > MAX_NAME_CHARS:
            raise InvalidBot(f"el nombre no puede pasar de {MAX_NAME_CHARS} caracteres")
    if "mission" in clean or not partial:
        mission = clean.get("mission", "")
        if not mission:
            raise InvalidBot("el bot necesita una misión")
        if len(mission) > MAX_MISSION_CHARS:
            raise InvalidBot(f"la misión no puede pasar de {MAX_MISSION_CHARS} caracteres")
    if len(clean.get("personality", "")) > MAX_PERSONALITY_CHARS:
        raise InvalidBot(f"la personalidad no puede pasar de {MAX_PERSONALITY_CHARS} caracteres")
    if "eye_style" in clean and clean["eye_style"] not in EYE_STYLE_IDS:
        raise InvalidBot(f"ojos desconocidos: {clean['eye_style']!r}. Los que hay: {', '.join(EYE_STYLE_IDS)}")
    if "shell_color" in clean and clean["shell_color"] not in SHELL_COLOR_IDS:
        raise InvalidBot(f"carcasa desconocida: {clean['shell_color']!r}. Las que hay: {', '.join(SHELL_COLOR_IDS)}")
    if "model" in clean or "effort" in clean:
        check_model(clean.get("model", "local"), clean.get("effort", ""))
    return clean


def _with_look(clean: dict[str, str]) -> dict[str, str]:
    """Completa al azar los ojos o la carcasa que no vinieron."""
    eyes, shell = random_look()
    return {"personality": "", "eye_style": eyes, "shell_color": shell, **clean}


def _message(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "seq": row["seq"],
        "thread_id": row["thread_id"],
        "role": row["role"],
        "content": row["content"],
        "steps": json.loads(row["steps_json"]),
        "status": row["status"],
        "error": row["error"],
        "created_at": row["created_at"],
    }


def _draft(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "mission": row["mission"],
        "personality": row["personality"],
        "eye_style": row["eye_style"],
        "shell_color": row["shell_color"],
        "status": row["status"],
        "bot_id": row["bot_id"],
        "created_at": row["created_at"],
    }


#: Lo nuevo de un hilo: lo que dijo el bot después de lo último que se leyó (pieza 4).
_UNREAD = """(
      SELECT COUNT(*) FROM bot_message u
      WHERE u.thread_id = {thread} AND u.role = 'assistant' AND u.status = 'ok'
        AND u.seq > COALESCE((SELECT r.last_seq FROM bot_read r WHERE r.thread_id = {thread}), 0)
    )"""

_BOT_SELECT = f"""
    SELECT b.*, m.content AS last_message, m.created_at AS last_at, m.seq AS last_seq,
      {_UNREAD.format(thread="b.id")} AS unread
    FROM bot b
    LEFT JOIN bot_message m ON m.seq = (
      SELECT MAX(seq) FROM bot_message
      WHERE thread_id = b.id AND status = 'ok' AND role IN ('user', 'assistant')
    )
"""


def _bot(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "mission": row["mission"],
        "personality": row["personality"],
        "eye_style": row["eye_style"],
        "shell_color": row["shell_color"],
        "model": row["model"],
        "effort": row["effort"],
        "mail_account": (cuentas_de(row["mail_account"]) or [""])[0],
        "mail_accounts": cuentas_de(row["mail_account"]),
        "mcp_servers": json.loads(row["mcp_servers"] or "[]"),
        "daily_wakeups": row["daily_wakeups"],
        "notify": bool(row["notify"]),
        "tools": json.loads(row["tools_json"]),
        "archived": bool(row["archived"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "last_message": (row["last_message"] or "")[:LAST_MESSAGE_CHARS],
        "last_at": row["last_at"] or "",
        "unread": row["unread"],
    }


class BotStore:
    """Persistencia de los bots. Una instancia por proceso; segura entre hilos."""

    def __init__(
        self, path: Path | None = None, *, default_model: Callable[[], str] = lambda: DEFAULT_MODEL_REF
    ) -> None:
        """`default_model`: el modelo general mientras nadie elija uno. Cambia al instalar un modelo: se pregunta cada vez."""
        self.path = path or default_bots_path()
        self._default_model = default_model
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=10.0, factory=_ClosingConnection)
        conn.row_factory = sqlite3.Row
        return conn

    def _initialize(self) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            had_read_marks = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_read'"
            ).fetchone()
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS bot (
                  id TEXT PRIMARY KEY, name TEXT NOT NULL, mission TEXT NOT NULL,
                  personality TEXT NOT NULL, eye_style TEXT NOT NULL, shell_color TEXT NOT NULL,
                  tools_json TEXT NOT NULL, archived INTEGER NOT NULL,
                  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                  model TEXT NOT NULL DEFAULT '', effort TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE IF NOT EXISTS bot_draft (
                  id TEXT PRIMARY KEY, name TEXT NOT NULL, mission TEXT NOT NULL,
                  personality TEXT NOT NULL, eye_style TEXT NOT NULL, shell_color TEXT NOT NULL,
                  status TEXT NOT NULL, bot_id TEXT, created_at TEXT NOT NULL, resolved_at TEXT
                );
                CREATE TABLE IF NOT EXISTS bot_message (
                  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
                  thread_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
                  steps_json TEXT NOT NULL, status TEXT NOT NULL, error TEXT NOT NULL,
                  created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_bot_message_thread ON bot_message(thread_id, seq);
                CREATE TABLE IF NOT EXISTS bot_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS bot_read (thread_id TEXT PRIMARY KEY, last_seq INTEGER NOT NULL);
                """
            )
            # Los bots de antes de que cada uno eligiera su modelo seguían el ajuste
            # general: se quedan con el que tenía, así nadie cambia de modelo solo.
            columns = {row["name"] for row in conn.execute("PRAGMA table_info(bot)")}
            for column in ("model", "effort"):
                if column not in columns:
                    conn.execute(f"ALTER TABLE bot ADD COLUMN {column} TEXT NOT NULL DEFAULT ''")
            # La marca de "nuevo" llega con la pieza 4: lo que ya estaba dicho cuenta como leído,
            # o cada bot aparecería con toda su charla vieja como nueva.
            if not had_read_marks:
                conn.execute(
                    "INSERT OR IGNORE INTO bot_read (thread_id, last_seq)"
                    " SELECT thread_id, MAX(seq) FROM bot_message GROUP BY thread_id"
                )
            if "daily_wakeups" not in columns:
                conn.execute(
                    f"ALTER TABLE bot ADD COLUMN daily_wakeups INTEGER NOT NULL DEFAULT {DEFAULT_DAILY_WAKEUPS}"
                )
            # Vacía = el bot no tiene correo. Los bots de antes no tenían ninguno.
            if "mail_account" not in columns:
                conn.execute("ALTER TABLE bot ADD COLUMN mail_account TEXT NOT NULL DEFAULT ''")
            # Los servidores MCP que puede usar (lista JSON). Los bots de antes, ninguno.
            if "mcp_servers" not in columns:
                conn.execute("ALTER TABLE bot ADD COLUMN mcp_servers TEXT NOT NULL DEFAULT '[]'")
            # Avisar cuando el bot dijo algo y nadie lo está mirando. Prendido de entrada.
            if "notify" not in columns:
                conn.execute("ALTER TABLE bot ADD COLUMN notify INTEGER NOT NULL DEFAULT 1")
            conn.execute("UPDATE bot SET model = ? WHERE model = ''", (self._setting(conn, BOTS_MODEL_SETTING),))

    def _setting(self, conn: sqlite3.Connection, key: str) -> str:
        """Un ajuste general (modelo o esfuerzo): el del creador y el de un bot recién nacido."""
        row = conn.execute("SELECT value FROM bot_setting WHERE key = ?", (key,)).fetchone()
        if row:
            return row["value"]
        return self._default_model() if key == BOTS_MODEL_SETTING else ""

    # --- bots ---------------------------------------------------------------

    def _insert_bot(self, conn: sqlite3.Connection, fields: dict[str, str]) -> str:
        bot_id = _new_id("bot")
        now = _now()
        conn.execute(
            "INSERT INTO bot (id, name, mission, personality, eye_style, shell_color, model, effort,"
            " mail_account, tools_json, archived, created_at, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 0, ?, ?)",
            (
                bot_id,
                fields["name"],
                fields["mission"],
                fields["personality"],
                fields["eye_style"],
                fields["shell_color"],
                fields.get("model") or self._setting(conn, BOTS_MODEL_SETTING),
                # Con un modelo propio, el esfuerzo general (quizá de otro proveedor) no aplica.
                fields.get("effort", "" if fields.get("model") else self._setting(conn, BOTS_EFFORT_SETTING)),
                fields.get("mail_account", ""),
                now,
                now,
            ),
        )
        return bot_id

    def _select_bot(self, conn: sqlite3.Connection, bot_id: str) -> dict[str, Any] | None:
        row = conn.execute(_BOT_SELECT + " WHERE b.id = ?", (bot_id,)).fetchone()
        return _bot(row) if row else None

    def create_bot(self, **fields: Any) -> dict[str, Any]:
        """Crea un bot. Los ojos o la carcasa que falten salen al azar; sin modelo, el general (y su esfuerzo).

        Raises:
            InvalidBot: Si algún campo no cumple el contrato. No queda nada guardado.
        """
        given = {key: value for key, value in fields.items() if value is not None}
        clean = _with_look(_clean_fields(given, partial=False))
        with self._lock, self._connect() as conn:
            bot_id = self._insert_bot(conn, clean)
            bot = self._select_bot(conn, bot_id)
        assert bot is not None
        return bot

    def get_bot(self, bot_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            return self._select_bot(conn, bot_id)

    def list_bots(self, *, include_archived: bool = False) -> list[dict[str, Any]]:
        """Los bots, primero el de actividad más reciente (como una lista de chats)."""
        where = "" if include_archived else " WHERE b.archived = 0"
        order = " ORDER BY COALESCE(m.created_at, b.created_at) DESC, b.created_at DESC"
        with self._lock, self._connect() as conn:
            return [_bot(row) for row in conn.execute(_BOT_SELECT + where + order)]

    def update_bot(self, bot_id: str, **changes: Any) -> dict[str, Any]:
        """Cambia los campos pedidos de un bot; si uno es inválido no cambia ninguno.

        Raises:
            BotNotFound: El bot no existe.
            InvalidBot: Algún cambio no cumple el contrato, o no vino ninguno.
        """
        clean = _clean_fields(changes, partial=True)
        if not clean:
            raise InvalidBot("no hay nada que cambiar")
        with self._lock, self._connect() as conn:
            if self._select_bot(conn, bot_id) is None:
                raise BotNotFound(bot_id)
            # Las claves salen de `_EDITABLE` (lo valida `_clean_fields`), nunca del pedido.
            assignments = ", ".join(f"{key} = ?" for key in clean)
            conn.execute(
                f"UPDATE bot SET {assignments}, updated_at = ? WHERE id = ?",
                (*clean.values(), _now(), bot_id),
            )
            bot = self._select_bot(conn, bot_id)
        assert bot is not None
        return bot

    def set_archived(self, bot_id: str, archived: bool) -> dict[str, Any]:
        """Archiva o restaura un bot. Su charla no se toca."""
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                "UPDATE bot SET archived = ?, updated_at = ? WHERE id = ?", (int(archived), _now(), bot_id)
            )
            if cursor.rowcount == 0:
                raise BotNotFound(bot_id)
            bot = self._select_bot(conn, bot_id)
        assert bot is not None
        return bot

    def delete_bot(self, bot_id: str) -> None:
        """Borra un bot para siempre: su ficha, su charla y lo leído. No tiene vuelta atrás.

        Raises:
            BotNotFound: El bot no existe.
        """
        with self._lock, self._connect() as conn:
            cursor = conn.execute("DELETE FROM bot WHERE id = ?", (bot_id,))
            if cursor.rowcount == 0:
                raise BotNotFound(bot_id)
            conn.execute("DELETE FROM bot_message WHERE thread_id = ?", (bot_id,))
            conn.execute("DELETE FROM bot_read WHERE thread_id = ?", (bot_id,))

    # --- fichas -------------------------------------------------------------

    def create_draft(self, *, name: str, mission: str, personality: str = "") -> dict[str, Any]:
        """Deja una ficha pendiente: el bot propuesto, con un aspecto al azar.

        Raises:
            InvalidBot: Si el nombre, la misión o la personalidad no cumplen el contrato.
        """
        clean = _with_look(_clean_fields({"name": name, "mission": mission, "personality": personality}, partial=False))
        draft_id = _new_id("draft")
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO bot_draft VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)",
                (
                    draft_id,
                    clean["name"],
                    clean["mission"],
                    clean["personality"],
                    clean["eye_style"],
                    clean["shell_color"],
                    _now(),
                ),
            )
        draft = self.get_draft(draft_id)
        assert draft is not None
        return draft

    def get_draft(self, draft_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM bot_draft WHERE id = ?", (draft_id,)).fetchone()
        return _draft(row) if row else None

    def list_drafts(self, *, status: str | None = "pending") -> list[dict[str, Any]]:
        query = "SELECT * FROM bot_draft"
        params: tuple[str, ...] = ()
        if status is not None:
            query += " WHERE status = ?"
            params = (status,)
        with self._lock, self._connect() as conn:
            return [_draft(row) for row in conn.execute(query + " ORDER BY created_at", params)]

    def _pending_draft(self, conn: sqlite3.Connection, draft_id: str) -> sqlite3.Row:
        """La ficha, sólo si todavía se puede resolver.

        Raises:
            BotNotFound: La ficha no existe.
            DraftNotPending: Ya se confirmó o se descartó.
        """
        row = conn.execute("SELECT * FROM bot_draft WHERE id = ?", (draft_id,)).fetchone()
        if row is None:
            raise BotNotFound(draft_id)
        if row["status"] != "pending":
            raise DraftNotPending(f"la ficha ya está {row['status']}")
        return row

    def _resolve_draft(self, conn: sqlite3.Connection, draft_id: str, status: str, bot_id: str | None) -> None:
        conn.execute(
            "UPDATE bot_draft SET status = ?, bot_id = ?, resolved_at = ? WHERE id = ?",
            (status, bot_id, _now(), draft_id),
        )

    def confirm_draft(self, draft_id: str) -> dict[str, Any]:
        """Convierte una ficha pendiente en un bot, con el aspecto que la ficha mostró.

        Raises:
            BotNotFound: La ficha no existe.
            DraftNotPending: Ya se confirmó o se descartó; no se crea otro bot.
        """
        with self._lock, self._connect() as conn:
            row = self._pending_draft(conn, draft_id)
            bot_id = self._insert_bot(conn, dict(_draft(row)))
            self._resolve_draft(conn, draft_id, "confirmed", bot_id)
            bot = self._select_bot(conn, bot_id)
        assert bot is not None
        return bot

    def discard_draft(self, draft_id: str) -> dict[str, Any]:
        """Descarta una ficha pendiente.

        Raises:
            BotNotFound: La ficha no existe.
            DraftNotPending: Ya se confirmó o se descartó.
        """
        with self._lock, self._connect() as conn:
            self._pending_draft(conn, draft_id)
            self._resolve_draft(conn, draft_id, "discarded", None)
        draft = self.get_draft(draft_id)
        assert draft is not None
        return draft

    # --- mensajes -----------------------------------------------------------

    def thread_exists(self, thread_id: str) -> bool:
        """Un hilo es el del creador o el de un bot, esté archivado o no."""
        if thread_id == CREATOR_THREAD:
            return True
        with self._lock, self._connect() as conn:
            return conn.execute("SELECT 1 FROM bot WHERE id = ?", (thread_id,)).fetchone() is not None

    def add_message(
        self,
        thread_id: str,
        *,
        role: str,
        content: str,
        steps: list[dict[str, Any]] | None = None,
        status: str = "ok",
        error: str = "",
    ) -> dict[str, Any]:
        """Agrega un mensaje al final de un hilo.

        Raises:
            BotNotFound: El hilo no existe.
            ValueError: Rol o estado desconocido.
        """
        if role not in _ROLES:
            raise ValueError(f"rol desconocido: {role!r}")
        if status not in _STATUSES:
            raise ValueError(f"estado desconocido: {status!r}")
        if not self.thread_exists(thread_id):
            raise BotNotFound(thread_id)
        message_id = _new_id("msg")
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO bot_message (id, thread_id, role, content, steps_json, status, error, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (message_id, thread_id, role, content, json.dumps(steps or []), status, error, _now()),
            )
            row = conn.execute("SELECT * FROM bot_message WHERE id = ?", (message_id,)).fetchone()
        return _message(row)

    def list_messages(self, thread_id: str, *, limit: int = 50, before: int | None = None) -> list[dict[str, Any]]:
        """Los últimos `limit` mensajes del hilo, en orden cronológico.

        Args:
            thread_id: El hilo.
            limit: Cuántos traer.
            before: `seq` de corte: sólo mensajes anteriores (para paginar hacia atrás).
        """
        query = "SELECT * FROM bot_message WHERE thread_id = ?"
        params: list[Any] = [thread_id]
        if before is not None:
            query += " AND seq < ?"
            params.append(before)
        query += " ORDER BY seq DESC LIMIT ?"
        params.append(limit)
        with self._lock, self._connect() as conn:
            rows = conn.execute(query, params).fetchall()
        return [_message(row) for row in reversed(rows)]

    def get_message(self, thread_id: str, message_id: str) -> dict[str, Any] | None:
        """Un mensaje de un hilo; `None` si no existe o es de otro hilo."""
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM bot_message WHERE id = ? AND thread_id = ?", (message_id, thread_id)
            ).fetchone()
        return _message(row) if row is not None else None

    def history(self, thread_id: str, *, limit: int = 40) -> list[dict[str, Any]]:
        """Lo que el modelo ve de la charla: sólo lo dicho de verdad por las dos partes."""
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM bot_message WHERE thread_id = ? AND status = 'ok'"
                " AND role IN ('user', 'assistant') ORDER BY seq DESC LIMIT ?",
                (thread_id, limit),
            ).fetchall()
        return [_message(row) for row in reversed(rows)]

    # --- La charla vieja, para que el bot la busque y la lea (idea de OpenBot: history_search/read) ---

    _SAID = "thread_id = ? AND status = 'ok' AND role IN ('user', 'assistant')"

    def count_said(self, thread_id: str, *, before: int | None = None) -> int:
        """Cuántos mensajes dichos de verdad tiene el hilo (antes de `before`, si se pasa)."""
        query, params = f"SELECT COUNT(*) FROM bot_message WHERE {self._SAID}", [thread_id]
        if before is not None:
            query += " AND seq < ?"
            params.append(before)
        with self._lock, self._connect() as conn:
            return conn.execute(query, params).fetchone()[0]

    def search_said(self, thread_id: str, text: str, *, limit: int = 8) -> list[dict[str, Any]]:
        """Los mensajes del hilo que contienen `text` (sin distinguir mayúsculas), los más nuevos primero."""
        needle = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                f"SELECT * FROM bot_message WHERE {self._SAID} AND content LIKE ? ESCAPE '\\'"
                " ORDER BY seq DESC LIMIT ?",
                (thread_id, f"%{needle}%", limit),
            ).fetchall()
        return [_message(row) for row in rows]

    def read_said(self, thread_id: str, *, start: int, count: int) -> list[dict[str, Any]]:
        """Hasta `count` mensajes dichos del hilo desde el número `start` (su `seq`), en orden."""
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                f"SELECT * FROM bot_message WHERE {self._SAID} AND seq >= ? ORDER BY seq LIMIT ?",
                (thread_id, start, count),
            ).fetchall()
        return [_message(row) for row in rows]

    def last_failed_turn(self, thread_id: str) -> dict[str, Any] | None:
        """El turno que se puede reintentar, si el hilo terminó en uno sin respuesta.

        Returns:
            `{"user": mensaje, "failed": mensaje | None}` cuando lo último del hilo es
            un turno fallido, o un mensaje del usuario que nunca se contestó (el host
            se cayó a mitad). `None` si el último turno salió bien.
        """
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM bot_message WHERE thread_id = ? AND status != 'retried'"
                " AND role IN ('user', 'assistant') ORDER BY seq DESC LIMIT 2",
                (thread_id,),
            ).fetchall()
        if not rows:
            return None
        last = _message(rows[0])
        if last["role"] == "user":
            return {"user": last, "failed": None}
        if last["status"] != "failed" or len(rows) < 2:
            return None
        previous = _message(rows[1])
        return {"user": previous, "failed": last} if previous["role"] == "user" else None

    def events_after(self, thread_id: str, seq: int) -> list[str]:
        """Las notas de la charla (lo que el bot tocó, p. ej. en el correo) después del mensaje `seq`."""
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT content FROM bot_message WHERE thread_id = ? AND role = 'event' AND seq > ? ORDER BY seq",
                (thread_id, seq),
            ).fetchall()
        return [row["content"] for row in rows]

    def mark_retried(self, message_id: str) -> None:
        """Deja un turno fallido como reintentado: sigue escrito, pero ya no cuenta."""
        with self._lock, self._connect() as conn:
            conn.execute("UPDATE bot_message SET status = 'retried' WHERE id = ?", (message_id,))

    def creator_summary(self) -> dict[str, Any]:
        """La última línea del hilo del creador, con la forma de una fila de la lista."""
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT content, created_at FROM bot_message WHERE thread_id = ? AND status = 'ok'"
                " AND role IN ('user', 'assistant') ORDER BY seq DESC LIMIT 1",
                (CREATOR_THREAD,),
            ).fetchone()
            unread = conn.execute(f"SELECT {_UNREAD.format(thread='?')}", (CREATOR_THREAD, CREATOR_THREAD)).fetchone()[
                0
            ]
        return {
            "id": CREATOR_THREAD,
            "name": CREATOR_NAME,
            "last_message": (row["content"] if row else "")[:LAST_MESSAGE_CHARS],
            "last_at": row["created_at"] if row else "",
            "unread": unread,
        }

    def mark_read(self, thread_id: str, up_to: int | None = None) -> int:
        """Marca leído un hilo hasta `up_to` (o hasta su último mensaje). Nunca vuelve atrás.

        Returns:
            Hasta qué mensaje quedó leído.

        Raises:
            BotNotFound: El hilo no existe.
        """
        if not self.thread_exists(thread_id):
            raise BotNotFound(thread_id)
        with self._lock, self._connect() as conn:
            if up_to is None:
                up_to = conn.execute(
                    "SELECT COALESCE(MAX(seq), 0) FROM bot_message WHERE thread_id = ?", (thread_id,)
                ).fetchone()[0]
            conn.execute(
                "INSERT INTO bot_read (thread_id, last_seq) VALUES (?, ?)"
                " ON CONFLICT(thread_id) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq)",
                (thread_id, up_to),
            )
            return conn.execute("SELECT last_seq FROM bot_read WHERE thread_id = ?", (thread_id,)).fetchone()[0]

    # --- ajustes ------------------------------------------------------------

    def general_model(self) -> str:
        """El modelo del creador, con el que nace un bot."""
        with self._lock, self._connect() as conn:
            return self._setting(conn, BOTS_MODEL_SETTING)

    def get_setting(self, key: str, default: str) -> str:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT value FROM bot_setting WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else default

    def set_setting(self, key: str, value: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO bot_setting (key, value) VALUES (?, ?)"
                " ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, value),
            )
