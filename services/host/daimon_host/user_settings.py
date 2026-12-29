"""Los Ajustes que comparten el escritorio y el teléfono.

Un documento JSON (`user-settings.json`, junto a `host.json`) con sólo las claves compartidas: el
nombre y la personalidad de Daimon, su personaje, la ficha con sus candados, cómo te habla, la
proactividad y el horario de silencio. Lo que es de cada aparato (letra, tema, auriculares) no entra.
Cada cliente valida y normaliza sus valores al leerlos (el escritorio ya lo hace con su copia): acá se
cuida que sean las claves de la lista, con su tipo básico y un tope de tamaño. Gana lo último guardado.
"""

from __future__ import annotations

import json
import os
import threading
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .config import default_config_path
from .procesos import swap

#: Las claves compartidas, con el tipo JSON que se acepta para cada una (spec §2).
SHARED_KEYS: dict[str, tuple[type, ...]] = {
    "daimonName": (str,),
    "daimonPersonality": (str,),
    "identityOnboarded": (bool,),
    "eyeStyle": (str,),
    "shellColor": (str,),
    "uiHue": (int, float, type(None)),
    "editorTheme": (str,),
    "profile": (dict,),
    "cloudVoiceSpeaksPrivate": (bool,),
    "companionReply": (str,),
    "companionHands": (bool,),
    "companionActLevel": (str,),
    "proactiveEnabled": (bool,),
    "proactiveInterval": (int, float),
    "proactiveNotificationTtl": (int, float),
    "proposalTypes": (dict,),
    "nightStartHour": (int, float),
    "nightEndHour": (int, float),
}
#: El documento entero no pasa de esto (la ficha es lo más grande: unas decenas de KB).
MAX_BYTES = 256 * 1024


class SettingsError(ValueError):
    """Un valor que no es del tipo de su clave, o un documento demasiado grande (422)."""


class SettingsBroken(RuntimeError):
    """El archivo guardado está dañado: no se pisa en silencio (409)."""


def settings_path() -> Path:
    return Path(os.environ.get("DAIMON_USER_SETTINGS") or default_config_path().with_name("user-settings.json"))


def _clean(raw: dict[str, Any]) -> dict[str, Any]:
    """Sólo las claves compartidas; un valor de otro tipo es un error (no se guarda a medias)."""
    clean: dict[str, Any] = {}
    for key, value in raw.items():
        kinds = SHARED_KEYS.get(key)
        if kinds is None:
            continue
        # `True` es un `int` para Python: un booleano no vale donde se pide un número.
        if not isinstance(value, kinds) or (isinstance(value, bool) and bool not in kinds):
            raise SettingsError(f"«{key}» no tiene el tipo que corresponde.")
        clean[key] = value
    return clean


class UserSettingsStore:
    def __init__(self, path: Path | None = None) -> None:
        self.path = path or settings_path()
        self._lock = threading.Lock()

    def read(self) -> dict[str, Any]:
        """`{"settings": {...}, "updated_at": str | None}`; vacío si nunca se guardó."""
        with self._lock:
            return self._read()

    def _read(self) -> dict[str, Any]:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {"settings": {}, "updated_at": None}
        except (OSError, ValueError) as exc:
            # Un archivo roto no se pisa en silencio: perdería lo que la persona eligió.
            raise SettingsBroken("El archivo de Ajustes está dañado: arreglalo o borralo.") from exc
        settings = data.get("settings") if isinstance(data, dict) else None
        if not isinstance(settings, dict):
            raise SettingsBroken("El archivo de Ajustes está dañado: arreglalo o borralo.")
        return {
            "settings": {k: v for k, v in settings.items() if k in SHARED_KEYS},
            "updated_at": data.get("updated_at"),
        }

    def update(self, changes: dict[str, Any]) -> dict[str, Any]:
        """Mezcla `changes` (sólo claves compartidas) y devuelve el documento entero."""
        clean = _clean(changes)
        with self._lock:
            current = self._read()
            merged = {**current["settings"], **clean}
            document = {"settings": merged, "updated_at": datetime.now(UTC).isoformat()}
            payload = json.dumps(document, ensure_ascii=False)
            if len(payload.encode("utf-8")) > MAX_BYTES:
                raise SettingsError("Los Ajustes pasan el tamaño máximo.")
            self.path.parent.mkdir(parents=True, exist_ok=True)
            # A un temporal y después se reemplaza: un corte no deja el archivo a medias.
            temporary = self.path.with_suffix(".json.tmp")
            temporary.write_text(payload, encoding="utf-8")
            swap(temporary, self.path)
            return document


class SettingsPatch(BaseModel):
    settings: dict[str, Any] = Field(default_factory=dict)


def build_user_settings_router(store: UserSettingsStore | None = None) -> APIRouter:
    router = APIRouter()
    settings_store = store or UserSettingsStore()

    @router.get("/v1/settings")
    def get_settings() -> dict[str, Any]:
        try:
            return settings_store.read()
        except SettingsBroken as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.patch("/v1/settings")
    def patch_settings(body: SettingsPatch) -> dict[str, Any]:
        try:
            return settings_store.update(body.settings)
        except SettingsError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except SettingsBroken as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    return router
