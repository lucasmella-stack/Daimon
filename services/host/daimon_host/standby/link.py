"""El enlace de esta PC con su servidor, y la copia de las charlas entre los dos."""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from pydantic import ValidationError

from ..chats.store import ChatStore
from ..paths import data_dir
from .relay_client import Peer, RelayError, request
from .wire import MirrorChanges

logger = logging.getLogger(__name__)

#: Cada cuánto se mira si acá cambió algo (leer un número de la base) y cada cuánto se le pregunta al servidor.
CHECK_EVERY_S = 3.0
ASK_EVERY_S = 30.0
#: Con el servidor caído, la espera crece hasta esto.
MAX_WAIT_S = 120.0
DEVICE_NAME = "La PC"
_NONSENSE = "El servidor contestó algo que no se entiende."

Ask = Callable[..., Any]


@dataclass(frozen=True)
class Link:
    relay: str
    pc: str
    pk: str
    token: str
    #: Desde qué número de las charlas de acá se copia: 0, todas; si no, las que cambien desde el enlace.
    start: int
    #: Hasta dónde se mandó lo de acá y hasta dónde se trajo lo del servidor.
    sent: int
    received: int = 0
    #: Qué base tenía el servidor: si es otra (se rehízo), se copia de nuevo desde `start`.
    origin: str = ""

    @property
    def peer(self) -> Peer:
        return Peer(self.relay, self.pc, self.pk, self.token)


def link_path() -> Path:
    return data_dir() / "standby.json"


def load_link(path: Path | None = None) -> Link | None:
    try:
        return Link(**json.loads((path or link_path()).read_text(encoding="utf-8")))
    except FileNotFoundError:
        return None
    except (OSError, ValueError, TypeError) as exc:
        logger.warning("el enlace con el servidor no se puede leer: %s", type(exc).__name__)
        return None


def save_link(link: Link, path: Path | None = None) -> None:
    """Entero o nada, y sólo para esta persona: adentro está la llave del servidor."""
    target = path or link_path()
    target.parent.mkdir(parents=True, exist_ok=True)
    draft = target.with_suffix(".tmp")
    draft.unlink(missing_ok=True)
    with os.fdopen(os.open(draft, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as file:
        json.dump(asdict(link), file)
    draft.replace(target)


def parse_code(text: str) -> tuple[Peer, str]:
    """El código que da el servidor: el mismo formato del QR del teléfono.

    Raises:
        ValueError: Si no es un código de un servidor de Daimon.
    """
    try:
        data = json.loads(text)
        relay, pc, pk, code = (data[key] for key in ("relay", "pc", "pk", "code"))
        ok = urlsplit(relay).scheme == "https" and re.fullmatch(r"[0-9a-f]{32}", pc) and pk and code
    except (ValueError, KeyError, TypeError, AttributeError):
        ok = False
    if not ok:
        raise ValueError("Ese código no es de un servidor de Daimon.")
    return Peer(relay.rstrip("/"), pc, pk), code


def connect(text: str, store: ChatStore, *, history: bool, ask: Ask = request) -> Link:
    """Canjea el código. Con `history` se copian también las charlas que ya había."""
    peer, code = parse_code(text)
    answer = ask(peer, "POST", "/v1/phone/pair", {"code": code, "name": DEVICE_NAME})
    if not isinstance(answer, dict) or not answer.get("token"):
        raise RelayError(_NONSENSE)
    start = 0 if history else store.position()[1]
    return Link(peer.relay, peer.pc, peer.pk, answer["token"], start=start, sent=start)


def sync_once(store: ChatStore, link: Link, *, phones: list[str] | None = None, ask: Ask = request) -> Link:
    """Manda lo que cambió acá y suma lo que cambió allá, hasta que no quede nada."""
    while True:
        mine = store.changes(link.sent)
        answer = ask(link.peer, "POST", "/v1/mirror/sync", {"since": link.received, "phones": phones, **mine})
        try:
            theirs = MirrorChanges.model_validate(answer["changes"])
        except (ValidationError, KeyError, TypeError) as exc:
            raise RelayError(_NONSENSE) from exc
        if link.origin and theirs.origin != link.origin:
            link = replace(link, origin=theirs.origin, sent=link.start, received=0)
            continue
        store.merge([chat.model_dump() for chat in theirs.chats], theirs.gone)
        link = replace(link, origin=theirs.origin, sent=mine["rev"], received=theirs.rev)
        if not mine["more"] and not theirs.more:
            return link


class StandbySync:
    """La copia en segundo plano, mientras haya un enlace."""

    def __init__(
        self,
        store: ChatStore,
        *,
        phones: Callable[[], list[str] | None] = lambda: None,
        path: Path | None = None,
        ask: Ask = request,
    ) -> None:
        self.store = store
        #: Los teléfonos emparejados con esta PC: al quitar uno acá, el servidor también lo quita.
        self.phones = phones
        self.path = path or link_path()
        self.ask = ask
        self.error: str | None = None
        self.synced_at: float | None = None
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def link(self) -> Link | None:
        return load_link(self.path)

    def connect(self, text: str, *, history: bool) -> None:
        with self._lock:
            save_link(connect(text, self.store, history=history, ask=self.ask), self.path)
        self.error = None
        self.synced_at = None

    def disconnect(self) -> None:
        with self._lock:
            self.path.unlink(missing_ok=True)
        self.error = None
        self.synced_at = None

    def phone_code(self, phone: str) -> dict[str, Any] | None:
        """Un código para que un teléfono de esta PC le hable también al servidor; `None` sin enlace."""
        link = self.link()
        return self.ask(link.peer, "POST", "/v1/mirror/phone-code", {"phone": phone}) if link else None

    def sync(self) -> bool:
        """Una pasada. `False` si no hay enlace o falló (queda dicho en `error`)."""
        with self._lock:
            link = self.link()
            if link is None:
                return False
            try:
                save_link(sync_once(self.store, link, phones=self.phones(), ask=self.ask), self.path)
            except Exception as exc:  # noqa: BLE001 — lo que sea, se ve en el estado y se reintenta.
                known = isinstance(exc, RelayError)
                text = str(exc) if known else f"La copia falló ({type(exc).__name__})."
                if text != self.error:
                    logger.warning("copia con el servidor: %s", text, exc_info=not known)
                self.error = text
                return False
            self.error = None
            self.synced_at = time.time()
            return True

    def start(self) -> None:
        if self._thread is None:
            self._stop.clear()
            self._thread = threading.Thread(target=self._loop, name="standby-sync", daemon=True)
            self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        thread, self._thread = self._thread, None
        if thread is not None:
            thread.join(timeout=2)

    def _loop(self) -> None:
        wait = CHECK_EVERY_S
        asked = float("-inf")
        while not self._stop.wait(wait):
            try:
                link = self.link()
                due = time.monotonic() - asked >= ASK_EVERY_S
                if link is None or not (due or self.store.position()[1] != link.sent):
                    wait = CHECK_EVERY_S
                    continue
                asked = time.monotonic()
                wait = CHECK_EVERY_S if self.sync() else min(wait * 2, MAX_WAIT_S)
            except Exception:  # noqa: BLE001 — un tropiezo no puede dejar la copia muerta hasta reiniciar.
                logger.exception("la copia con el servidor tropezó")
                wait = MAX_WAIT_S
