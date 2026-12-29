"""Durable, multi-account cloud provider connection registry.

This registry deliberately lives beside the legacy ``HostConfig.cloud`` path
instead of replacing it.  Startup imports legacy/configured credentials by
copy, so the current chat backend keeps working while newer clients can manage
more than one provider connection.

Public connection records and secrets are stored separately.  The secret file
is atomically written with mode ``0600`` and no public method returns even a
masked suffix of an API key.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import uuid
from collections.abc import Iterable, Mapping
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx

from .backends.cloud import rejects_temperature
from .config import CloudConfig, default_config_path
from .model_tags import DEFAULT_LOCAL_TAGS, LOCAL_TARGET, MODEL_TAGS, TAG_MODES, TagTarget
from .presets import _PROVIDER_PRESETS, speech_models
from .private_files import private_json_write as _private_json_write
from .procesos import swap

logger = logging.getLogger(__name__)

_PROVIDER_RE = re.compile(r"^[a-z0-9][a-z0-9_.-]{0,63}$")
#: Un esfuerzo de razonamiento como los nombra `reasoning_variants` (`low`, `high`, `xhigh`, `max`…).
_EFFORT = re.compile(r"[a-z]{2,12}")
_TOKEN_PARAMS = frozenset({"max_tokens", "max_completion_tokens"})

# Official provider keys imported without changing/removing their environment
# variables.  A user may still create several accounts for any provider via
# the API; these are only bootstrap candidates.
_OFFICIAL_ENV_KEYS: dict[str, tuple[str, ...]] = {
    "deepseek": ("DEEPSEEK_API_KEY",),
    "zhipu": ("ZHIPU_API_KEY", "ZAI_API_KEY"),
    "xiaomi": ("XIAOMI_API_KEY", "MIMO_API_KEY"),
    "dashscope": ("DASHSCOPE_API_KEY",),
    "openai": ("OPENAI_API_KEY",),
    "gemini": ("GEMINI_API_KEY", "GOOGLE_API_KEY"),
}


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _connection_paths(config_path: Path | None) -> tuple[Path, Path]:
    host_path = config_path or default_config_path()
    return (
        host_path.with_name("provider-connections.json"),
        host_path.with_name("provider-connection-secrets.json"),
    )


def _read_object(path: Path) -> dict[str, Any]:
    """El JSON del archivo; uno que no existe es vacío.

    Uno que existe y no se puede leer se mueve a `<nombre>.ilegible-<fecha>` (0600) antes de seguir
    vacío: antes se tomaba como vacío en silencio y el próximo guardado escribía encima, y con el de
    claves se perdían todas (optimus, 16/12).
    """
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (OSError, json.JSONDecodeError, UnicodeDecodeError) as exc:
        # Se mueve, no se copia: así no se aparta una vez por lectura (d-control se lee en cada
        # pedido) y no hay un momento en que una copia de las claves quede legible para otros.
        aside = path.with_name(f"{path.name}.ilegible-{datetime.now(UTC).strftime('%Y%m%dT%H%M%SZ')}")
        try:
            swap(path, aside)
            os.chmod(aside, 0o600)
        except OSError:
            logger.exception("conexiones: %s no se pudo leer ni apartar", path)
            raise
        logger.error("conexiones: %s no se pudo leer (%s); quedó aparte en %s", path, type(exc).__name__, aside)
        return {}
    return value if isinstance(value, dict) else {}


def normalize_provider(value: str) -> str:
    provider = value.strip().lower()
    aliases = {"glm": "zhipu", "zai": "zhipu", "mimo": "xiaomi", "qwen": "dashscope"}
    provider = aliases.get(provider, provider)
    if not _PROVIDER_RE.fullmatch(provider):
        raise ValueError("invalid provider id")
    return provider


def normalize_base_url(value: str) -> str:
    base_url = value.strip().rstrip("/")
    parsed = urlsplit(base_url)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.netloc
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("base_url must be an http(s) URL without credentials or query")
    return base_url


def _connection_identity(provider: str, base_url: str, model: str) -> str:
    """Stable non-secret identity used to remember explicit deletions."""
    value = f"{provider}\n{base_url}\n{model}".encode()
    return sha256(value).hexdigest()


def _clean_models(raw: object) -> list[str]:
    """Ids de modelo sin vacíos ni repetidos, en el orden en que llegaron."""
    if not isinstance(raw, list):
        return []
    return list(dict.fromkeys(str(m).strip() for m in raw if isinstance(m, str) and m.strip()))


def shown_models(listed: Iterable[str], chosen: Iterable[str], in_use: str | None) -> list[str]:
    """Lo que ofrece el selector de una conexión: los tildados y el que está en uso, en el orden de
    la API. Sin tildados, sólo el que está en uso (16/12: con 776 modelos, la lista no servía)."""
    keep = set(chosen)
    if in_use:
        keep.add(in_use)
    listed = list(listed)
    shown = [model for model in listed if model in keep]
    # El que está en uso aunque la API no lo liste hoy: si no, el selector quedaría vacío.
    if in_use and in_use not in shown:
        shown.insert(0, in_use)
    return shown


def _tags_from_record(raw: object) -> dict[str, str]:
    """Las etiquetas de un registro: sólo las conocidas y con modelo no vacío."""
    if not isinstance(raw, dict):
        return {}
    return {
        str(tag): str(model).strip()
        for tag, model in raw.items()
        if tag in MODEL_TAGS and isinstance(model, str) and model.strip()
    }


@dataclass(slots=True)
class ProviderConnection:
    """Non-secret connection metadata safe to serialize over the API."""

    id: str
    provider: str
    label: str
    base_url: str
    default_model: str
    protocol: str = "openai_compatible"
    max_tokens_param: str = "max_tokens"
    source: str = "user"
    legacy_active: bool = False
    created_at: str = field(default_factory=_utc_now)
    updated_at: str = field(default_factory=_utc_now)
    extra_body: dict[str, Any] | None = None
    models: list[str] = field(default_factory=list)
    # Los de `models` que el proveedor publica a precio cero (`free_model_ids`).
    free_models: list[str] = field(default_factory=list)
    models_checked_at: str | None = None
    last_probe: dict[str, Any] | None = None
    # Etiqueta -> modelo concreto de ESTA conexión. Una etiqueta vive en una
    # sola conexión (o en el local); el store lo garantiza al asignar.
    tags: dict[str, str] = field(default_factory=dict)
    # Los que la persona tildó para el selector (16/12). Vacío = sólo el que está en uso.
    chosen_models: list[str] = field(default_factory=list)

    @classmethod
    def from_record(cls, raw: object) -> ProviderConnection | None:
        if not isinstance(raw, dict):
            return None
        try:
            return cls(
                id=str(raw["id"]),
                provider=normalize_provider(str(raw["provider"])),
                label=str(raw["label"]),
                base_url=normalize_base_url(str(raw["base_url"])),
                default_model=str(raw["default_model"]),
                protocol="openai_compatible",
                max_tokens_param=(
                    str(raw.get("max_tokens_param")) if raw.get("max_tokens_param") in _TOKEN_PARAMS else "max_tokens"
                ),
                source=str(raw.get("source") or "user"),
                legacy_active=bool(raw.get("legacy_active", False)),
                created_at=str(raw.get("created_at") or _utc_now()),
                updated_at=str(raw.get("updated_at") or _utc_now()),
                extra_body=(raw.get("extra_body") if isinstance(raw.get("extra_body"), dict) else None),
                models=[str(model) for model in raw.get("models", []) if isinstance(model, str) and model.strip()],
                free_models=[
                    str(model) for model in raw.get("free_models") or [] if isinstance(model, str) and model.strip()
                ],
                models_checked_at=(str(raw["models_checked_at"]) if raw.get("models_checked_at") else None),
                last_probe=(raw.get("last_probe") if isinstance(raw.get("last_probe"), dict) else None),
                tags=_tags_from_record(raw.get("tags")),
                chosen_models=_clean_models(raw.get("chosen_models")),
            )
        except (KeyError, TypeError, ValueError):
            return None

    def public(self, *, api_key_configured: bool, active: bool = False) -> dict[str, Any]:
        payload = asdict(self)
        # Provider-specific request tuning is internal.  Keeping it off the
        # wire also avoids accidentally turning this field into a secret bag.
        payload.pop("extra_body", None)
        payload["api_key_configured"] = api_key_configured
        payload["active"] = active
        payload["model_count"] = len(self.models)
        payload["status"] = str(self.last_probe.get("status")) if self.last_probe else "unknown"
        payload.pop("models", None)
        return payload


class ProviderConnectionStore:
    """Thread-safe durable store for public metadata and private credentials."""

    def __init__(
        self,
        *,
        config_path: Path | None = None,
        metadata_path: Path | None = None,
        secrets_path: Path | None = None,
    ) -> None:
        default_metadata, default_secrets = _connection_paths(config_path)
        self.metadata_path = metadata_path or default_metadata
        self.secrets_path = secrets_path or default_secrets
        self._lock = threading.RLock()
        self._connections: dict[str, ProviderConnection] = {}
        self._secrets: dict[str, str] = {}
        self._migration_tombstones: set[str] = set()
        self._active_connection_id: str | None = None
        # Etiquetas que apuntan al modelo local (destino reservado, no es una
        # conexión). La semilla sólo rige mientras el archivo no tenga la clave
        # `local_tags`: una lista vacía explícita las deja sin destino.
        self._local_tags: set[str] = set(DEFAULT_LOCAL_TAGS)
        # Puestos en modo "Por defecto": su destino lo resuelve `_default_target`
        # en el momento y lo asignado a mano (si lo hay) queda guardado debajo.
        self._default_tags: set[str] = set(MODEL_TAGS)
        # De los que están en "Por defecto", los que tienen debajo algo que la
        # persona asignó a mano (y no la semilla): al volver a Manual, vuelve eso.
        self._kept_tags: set[str] = set()
        # El esfuerzo de razonamiento de cada puesto (`low`, `high`…); sin entrada es Default.
        self._tag_efforts: dict[str, str] = {}
        self._load()

    def _load(self) -> None:
        with self._lock:
            raw_metadata = _read_object(self.metadata_path)
            records = raw_metadata.get("connections", [])
            if isinstance(records, list):
                for raw in records:
                    connection = ProviderConnection.from_record(raw)
                    if connection is not None:
                        self._connections[connection.id] = connection
            tombstones = raw_metadata.get("migration_tombstones", [])
            if isinstance(tombstones, list):
                self._migration_tombstones = {str(value) for value in tombstones if isinstance(value, str)}
            active = raw_metadata.get("active_connection_id")
            if isinstance(active, str) and active in self._connections:
                self._active_connection_id = active
            raw_local = raw_metadata.get("local_tags")
            if isinstance(raw_local, list):
                self._local_tags = {value for value in raw_local if isinstance(value, str) and value in MODEL_TAGS}
            raw_kept = raw_metadata.get("kept_tags")
            if isinstance(raw_kept, list):
                self._kept_tags = {value for value in raw_kept if isinstance(value, str) and value in MODEL_TAGS}
            raw_default = raw_metadata.get("default_tags")
            if isinstance(raw_default, list):
                self._default_tags = {value for value in raw_default if isinstance(value, str) and value in MODEL_TAGS}
            elif isinstance(raw_local, list):
                # Archivo anterior a los modos. `_persist` escribe `local_tags`
                # siempre, así que la clave sola no dice nada: quien nunca tocó
                # nada tiene la semilla intacta (las dos en local y ninguna en una
                # conexión) y nace en "Por defecto"; cualquier otra cosa es algo
                # que la persona asignó, y se respeta tal cual como Manual.
                untouched = self._local_tags == set(DEFAULT_LOCAL_TAGS) and not any(
                    connection.tags for connection in self._connections.values()
                )
                self._default_tags = set(MODEL_TAGS) if untouched else set()
            raw_efforts = raw_metadata.get("tag_efforts")
            if isinstance(raw_efforts, dict):
                self._tag_efforts = {
                    tag: variant
                    for tag, variant in raw_efforts.items()
                    if tag in MODEL_TAGS and isinstance(variant, str) and _EFFORT.fullmatch(variant)
                }
            raw_secrets = _read_object(self.secrets_path)
            secrets = raw_secrets.get("api_keys", {})
            if isinstance(secrets, dict):
                self._secrets = {
                    str(connection_id): str(value)
                    for connection_id, value in secrets.items()
                    if isinstance(value, str) and value and str(connection_id) in self._connections
                }
            if self.secrets_path.exists():
                os.chmod(self.secrets_path, 0o600)

    def _persist(self) -> None:
        _private_json_write(
            self.metadata_path,
            {
                "version": 1,
                "connections": [
                    asdict(connection)
                    for connection in sorted(self._connections.values(), key=lambda item: item.created_at)
                ],
                "migration_tombstones": sorted(self._migration_tombstones),
                "active_connection_id": self._active_connection_id,
                "local_tags": sorted(self._local_tags),
                "default_tags": sorted(self._default_tags),
                "kept_tags": sorted(self._kept_tags),
                "tag_efforts": dict(sorted(self._tag_efforts.items())),
            },
        )
        _private_json_write(
            self.secrets_path,
            {"version": 1, "api_keys": dict(self._secrets)},
        )

    def list(self) -> list[dict[str, Any]]:
        with self._lock:
            return [
                connection.public(
                    api_key_configured=connection.id in self._secrets,
                    active=connection.id == self._active_connection_id,
                )
                for connection in sorted(self._connections.values(), key=lambda item: item.created_at)
            ]

    def get(self, connection_id: str) -> ProviderConnection | None:
        with self._lock:
            return self._connections.get(connection_id)

    def free_elsewhere(self, listed: Iterable[str] = ()) -> list[dict[str, str]]:
        """Los modelos a precio cero de las conexiones con credencial, sin los de `listed`.

        Un modelo que publican dos conexiones sale una vez, de la más vieja.
        """
        seen = set(listed)
        offered: list[dict[str, str]] = []
        with self._lock:
            for connection in sorted(self._connections.values(), key=lambda item: item.created_at):
                if connection.id not in self._secrets:
                    continue
                for model in connection.free_models:
                    if model in seen:
                        continue
                    seen.add(model)
                    offered.append({"id": model, "provider": connection.provider, "connection_id": connection.id})
        return offered

    def chosen_elsewhere(self, listed: Iterable[str] = ()) -> list[dict[str, str]]:
        """Los tildados de las conexiones con credencial que NO son la activa, sin los de `listed`.

        Probado el 16/12 en la app: «agregá muse ember de aimlapi al selector» lo guardaba, pero el
        selector sólo mostraba la nube activa. Como los gratis, se ofrecen siempre y el turno va a su
        conexión (`chosen_owner`). Un modelo tildado en dos sale una vez, de la más vieja.
        """
        seen = set(listed)
        offered: list[dict[str, str]] = []
        with self._lock:
            for connection in sorted(self._connections.values(), key=lambda item: item.created_at):
                if connection.id == self._active_connection_id or connection.id not in self._secrets:
                    continue
                for model in connection.chosen_models:
                    if model in seen:
                        continue
                    seen.add(model)
                    offered.append(
                        {
                            "id": model,
                            "provider": connection.provider,
                            "label": connection.label,
                            "connection_id": connection.id,
                        }
                    )
        return offered

    def chosen_owner(self, model: str | None) -> ProviderConnection | None:
        """La conexión con credencial, no activa, donde la persona tildó ese modelo, si hay alguna."""
        owner = next((item for item in self.chosen_elsewhere() if item["id"] == model), None)
        return self.get(owner["connection_id"]) if owner else None

    def free_owner(self, model: str | None) -> ProviderConnection | None:
        """La conexión con credencial que publica ese modelo a precio cero, si hay alguna."""
        owner = next((item for item in self.free_elsewhere() if item["id"] == model), None)
        return self.get(owner["connection_id"]) if owner else None

    def api_key(self, connection_id: str) -> str | None:
        """Internal-only credential accessor for outbound provider calls."""
        with self._lock:
            return self._secrets.get(connection_id)

    def create(
        self,
        *,
        provider: str,
        label: str | None,
        base_url: str | None,
        default_model: str | None,
        api_key: str | None,
        max_tokens_param: str | None = None,
        source: str = "user",
        legacy_active: bool = False,
        extra_body: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        normalized_provider = normalize_provider(provider)
        preset = _PROVIDER_PRESETS.get(normalized_provider, {})
        resolved_base = normalize_base_url(base_url or str(preset.get("base_url") or ""))
        resolved_model = (default_model or str(preset.get("model") or "")).strip()
        if not resolved_model or len(resolved_model) > 240:
            raise ValueError("default_model is required")
        resolved_label = (label or normalized_provider).strip()
        if not resolved_label or len(resolved_label) > 120:
            raise ValueError("label is invalid")
        token_param = max_tokens_param or str(preset.get("max_tokens_param") or "max_tokens")
        if token_param not in _TOKEN_PARAMS:
            raise ValueError("invalid max_tokens_param")
        clean_key = (api_key or "").strip()
        now = _utc_now()
        connection = ProviderConnection(
            id=f"pc_{uuid.uuid4().hex}",
            provider=normalized_provider,
            label=resolved_label,
            base_url=resolved_base,
            default_model=resolved_model,
            max_tokens_param=token_param,
            source=source,
            legacy_active=legacy_active,
            created_at=now,
            updated_at=now,
            extra_body=extra_body or (preset.get("extra_body") if isinstance(preset.get("extra_body"), dict) else None),
        )
        with self._lock:
            self._connections[connection.id] = connection
            if clean_key:
                self._secrets[connection.id] = clean_key
            self._persist()
            if legacy_active and self._active_connection_id is None:
                self._active_connection_id = connection.id
                self._persist()
            return connection.public(
                api_key_configured=bool(clean_key),
                active=connection.id == self._active_connection_id,
            )

    def set_api_key(self, connection_id: str, api_key: str) -> None:
        """Cambia la credencial de una conexión sin tocar su id (los bots la nombran por id).

        Raises:
            KeyError: La conexión no existe.
            ValueError: La key está vacía.
        """
        clean_key = (api_key or "").strip()
        if not clean_key:
            raise ValueError("api_key is required")
        with self._lock:
            connection = self._connections[connection_id]
            self._secrets[connection_id] = clean_key
            connection.updated_at = _utc_now()
            self._persist()

    def delete(self, connection_id: str) -> bool:
        with self._lock:
            connection = self._connections.get(connection_id)
            if connection is None:
                return False
            self._migration_tombstones.add(
                _connection_identity(connection.provider, connection.base_url, connection.default_model)
            )
            del self._connections[connection_id]
            self._secrets.pop(connection_id, None)
            if self._active_connection_id == connection_id:
                self._active_connection_id = None
            self._persist()
            return True

    def activate(self, connection_id: str) -> CloudConfig:
        """Persist the selected route and return its private runtime config."""
        with self._lock:
            connection = self._connections.get(connection_id)
            if connection is None:
                raise KeyError(connection_id)
            self._active_connection_id = connection_id
            self._persist()
            return CloudConfig(
                provider=connection.provider,
                base_url=connection.base_url,
                model=connection.default_model,
                api_key=self._secrets.get(connection_id),
                max_tokens_param=connection.max_tokens_param,
                extra_body=connection.extra_body,
            )

    def active_cloud_config(self) -> CloudConfig | None:
        with self._lock:
            connection_id = self._active_connection_id
        if connection_id is None:
            return None
        try:
            return self.activate(connection_id)
        except KeyError:
            return None

    def update_catalog(self, connection_id: str, models: list[str], free: list[str] | None = None) -> None:
        """Guarda lo que el proveedor lista hoy; `free`, los que publica a precio cero (o ninguno)."""
        with self._lock:
            connection = self._connections[connection_id]
            connection.models = list(dict.fromkeys(models))
            connection.free_models = [model for model in connection.models if model in set(free or ())]
            connection.models_checked_at = _utc_now()
            connection.updated_at = connection.models_checked_at
            self._persist()

    def set_chosen(self, connection_id: str, models: Iterable[str]) -> None:
        """Guarda los modelos que la persona tildó para el selector. KeyError si no existe."""
        with self._lock:
            connection = self._connections[connection_id]
            connection.chosen_models = _clean_models(list(models))
            connection.updated_at = _utc_now()
            self._persist()

    def active_chosen(self) -> list[str] | None:
        """Los tildados de la conexión activa; None si no hay conexión activa."""
        with self._lock:
            connection = self._connections.get(self._active_connection_id or "")
            return list(connection.chosen_models) if connection is not None else None

    def selector_catalog(self, listed: dict[str, Any], in_use: str | None) -> dict[str, Any]:
        """Lo que ofrece el selector de la nube activa a partir de lo que trajo su API (`listed`).

        Con conexión activa, sólo sus tildados y el que está en uso (16/12); además, los gratis
        (`free_elsewhere`) y los tildados (`chosen_elsewhere`) de las otras conexiones con credencial,
        que se ofrecen sin cambiar la nube activa.
        """
        chosen = self.active_chosen()
        if chosen is not None:
            listed = {**listed, "models": shown_models(listed.get("models") or (), chosen, in_use), "chosen": True}
        elsewhere = self.free_elsewhere(listed.get("models") or ())
        if elsewhere:
            listed = {**listed, "free_elsewhere": elsewhere}
        taken = [*(listed.get("models") or ()), *(item["id"] for item in elsewhere)]
        chosen_elsewhere = self.chosen_elsewhere(taken)
        return {**listed, "chosen_elsewhere": chosen_elsewhere} if chosen_elsewhere else listed

    def update_probe(self, connection_id: str, probe: dict[str, Any]) -> None:
        with self._lock:
            connection = self._connections[connection_id]
            connection.last_probe = dict(probe)
            connection.updated_at = _utc_now()
            self._persist()

    def tag_targets(self) -> dict[str, TagTarget | None]:
        """Adónde apunta cada etiqueta, para las tres, en orden fijo.

        Enumera `MODEL_TAGS` entero: una etiqueta sin destino aparece como
        None en vez de faltar, así quien consuma el mapa no confunde "no está"
        con "no la pedí". Si un archivo editado a mano trajera una etiqueta en
        dos lugares gana el local y después la conexión más antigua:
        determinista, nunca al azar.
        """
        with self._lock:
            ordered = sorted(self._connections.values(), key=lambda item: item.created_at)
            targets: dict[str, TagTarget | None] = {}
            for tag in MODEL_TAGS:
                if tag in self._default_tags:
                    targets[tag] = self._default_target(tag)
                    continue
                if tag in self._local_tags:
                    targets[tag] = TagTarget(target=LOCAL_TARGET)
                    continue
                owner = next((connection for connection in ordered if tag in connection.tags), None)
                targets[tag] = TagTarget(target=owner.id, model=owner.tags[tag]) if owner else None
            return targets

    def _default_target(self, tag: str) -> TagTarget:
        """Lo que elige "Por defecto": nube arriba, local abajo. El llamador tiene el lock.

        El Arquitecto piensa y revisa con la conexión de nube en uso; el Peón
        hace las micro-tareas con el local. Sin nube en uso, los dos son locales.
        """
        active = self._connections.get(self._active_connection_id or "")
        if tag == "arquitecto" and active is not None:
            return TagTarget(target=active.id, model=active.default_model)
        return TagTarget(target=LOCAL_TARGET)

    def tag_modes(self) -> dict[str, str]:
        """El modo de cada puesto, para todos, en orden fijo."""
        with self._lock:
            return {tag: "default" if tag in self._default_tags else "manual" for tag in MODEL_TAGS}

    def set_tag_mode(self, tag: str, mode: str) -> dict[str, TagTarget | None]:
        """Pasa un puesto a "Por defecto" o a "Manual".

        A "Por defecto" se pasa sin borrar lo asignado a mano, que queda
        guardado debajo. A Manual se vuelve con eso mismo; y si nunca hubo nada
        asignado, fijando lo que "Por defecto" venía resolviendo.

        Raises:
            ValueError: Etiqueta o modo desconocidos.
        """
        if tag not in MODEL_TAGS:
            raise ValueError(f"etiqueta desconocida: {tag!r}")
        if mode not in TAG_MODES:
            raise ValueError(f"modo desconocido: {mode!r}")
        with self._lock:
            if mode == "default":
                if tag not in self._default_tags:
                    self._kept_tags.add(tag)  # lo asignado a mano queda debajo
                self._default_tags.add(tag)
            elif tag in self._default_tags:
                # Si debajo quedó algo asignado a mano, vuelve eso; si no (la
                # semilla no cuenta), se fija lo que "Por defecto" venía resolviendo.
                if tag not in self._kept_tags:
                    pinned = self._default_target(tag)
                    self._detach_tag(tag)
                    if pinned.target == LOCAL_TARGET:
                        self._local_tags.add(tag)
                    else:
                        connection = self._connections[pinned.target]
                        connection.tags[tag] = pinned.model or connection.default_model
                        connection.updated_at = _utc_now()
                self._kept_tags.discard(tag)
                self._default_tags.discard(tag)
            self._persist()
            return self.tag_targets()

    def assign_tag(self, tag: str, target: str, *, model: str | None = None) -> dict[str, TagTarget | None]:
        """Pega una etiqueta al local o a una conexión, sacándola de donde estuviera.

        Args:
            tag: Una de `MODEL_TAGS`.
            target: `LOCAL_TARGET` o el id de una conexión existente.
            model: Modelo concreto de la conexión; por defecto su `default_model`.
                El local no sirve otro modelo, así que ahí se rechaza en vez de
                ignorarse: aceptar y descartar prometería algo que no pasa.

        Returns:
            El mapa completo, como `tag_targets()`.

        Raises:
            ValueError: Etiqueta desconocida, modelo vacío o demasiado largo, o
                un modelo pedido para el local.
            KeyError: `target` no es el local ni una conexión existente.
        """
        if tag not in MODEL_TAGS:
            raise ValueError(f"etiqueta desconocida: {tag!r}")
        with self._lock:
            if target == LOCAL_TARGET:
                if model is not None:
                    raise ValueError("el modelo local no admite elegir modelo")
                self._detach_tag(tag)
                self._default_tags.discard(tag)  # asignar a mano es Manual
                self._kept_tags.discard(tag)
                self._local_tags.add(tag)
                self._tag_efforts.pop(tag, None)  # el esfuerzo era del modelo anterior
                self._persist()
                return self.tag_targets()
            connection = self._connections.get(target)
            if connection is None:
                raise KeyError(target)
            resolved_model = (model or connection.default_model).strip()
            if not resolved_model or len(resolved_model) > 240:
                raise ValueError("el modelo de la etiqueta es inválido")
            self._detach_tag(tag)
            self._default_tags.discard(tag)  # asignar a mano es Manual
            self._kept_tags.discard(tag)
            connection.tags[tag] = resolved_model
            connection.updated_at = _utc_now()
            self._tag_efforts.pop(tag, None)  # el esfuerzo era del modelo anterior
            self._persist()
            return self.tag_targets()

    def clear_tag(self, tag: str) -> dict[str, TagTarget | None]:
        """Deja la etiqueta sin destino. El equipo que la pida no arranca.

        Raises:
            ValueError: Etiqueta desconocida.
        """
        if tag not in MODEL_TAGS:
            raise ValueError(f"etiqueta desconocida: {tag!r}")
        with self._lock:
            self._detach_tag(tag)
            self._default_tags.discard(tag)  # soltarla es una decisión a mano
            self._kept_tags.discard(tag)
            self._tag_efforts.pop(tag, None)
            self._persist()
            return self.tag_targets()

    def tag_efforts(self) -> dict[str, str | None]:
        """El esfuerzo de razonamiento de cada puesto, para todos; `None` es Default."""
        with self._lock:
            return {tag: self._tag_efforts.get(tag) for tag in MODEL_TAGS}

    def set_tag_effort(self, tag: str, variant: str | None) -> dict[str, str | None]:
        """Guarda con qué esfuerzo razona un puesto del Equipo (Cerebro → Modelos).

        Vive acá, con el modelo del puesto, y no en el navegador: la corrida del Equipo la arma
        el host, también cuando la pide el teléfono. No se valida contra el modelo: el que no
        tiene esa variante corre sin ella (`reasoning_variants.variant_params`), y cambiar el
        modelo del puesto la borra.

        Args:
            variant: `low`, `high`, `max`…; `None` vuelve a Default.

        Raises:
            ValueError: Etiqueta desconocida o un esfuerzo con forma inválida.
        """
        if tag not in MODEL_TAGS:
            raise ValueError(f"etiqueta desconocida: {tag!r}")
        if variant is not None and not _EFFORT.fullmatch(variant):
            raise ValueError("el esfuerzo de la etiqueta es inválido")
        with self._lock:
            if variant is None:
                self._tag_efforts.pop(tag, None)
            else:
                self._tag_efforts[tag] = variant
            self._persist()
            return {name: self._tag_efforts.get(name) for name in MODEL_TAGS}

    def _detach_tag(self, tag: str) -> None:
        """Saca la etiqueta de todos lados. El llamador persiste."""
        self._local_tags.discard(tag)
        for connection in self._connections.values():
            if tag in connection.tags:
                del connection.tags[tag]
                connection.updated_at = _utc_now()

    def migrate(self, legacy_cloud: CloudConfig | None, environ: Mapping[str, str]) -> int:
        """Copy legacy HostConfig/env credentials into the registry once."""
        candidates: list[dict[str, Any]] = []
        if legacy_cloud is not None:
            candidates.append(
                {
                    "provider": legacy_cloud.provider,
                    "label": f"{legacy_cloud.provider} (cloud actual)",
                    "base_url": legacy_cloud.base_url,
                    "default_model": legacy_cloud.model,
                    "api_key": legacy_cloud.api_key,
                    "max_tokens_param": legacy_cloud.max_tokens_param,
                    "extra_body": legacy_cloud.extra_body,
                    "source": "legacy_host_config",
                    "legacy_active": True,
                }
            )

        env_base = environ.get("DAIMON_CLOUD_BASE_URL", "").strip()
        env_model = environ.get("DAIMON_CLOUD_MODEL", "").strip()
        if env_base and env_model:
            candidates.append(
                {
                    "provider": environ.get("DAIMON_CLOUD_PROVIDER", "custom"),
                    "label": "Cloud actual (entorno)",
                    "base_url": env_base,
                    "default_model": env_model,
                    "api_key": environ.get("DAIMON_CLOUD_API_KEY"),
                    "max_tokens_param": environ.get("DAIMON_CLOUD_MAX_TOKENS_PARAM", "max_tokens"),
                    "source": "legacy_environment",
                    "legacy_active": True,
                }
            )

        for provider, names in _OFFICIAL_ENV_KEYS.items():
            api_key = next(
                (environ.get(name, "").strip() for name in names if environ.get(name)),
                "",
            )
            if api_key:
                candidates.append(
                    {
                        "provider": provider,
                        "label": f"{provider} (entorno)",
                        "base_url": None,
                        "default_model": None,
                        "api_key": api_key,
                        "source": "provider_environment",
                    }
                )

        created = 0
        for candidate in candidates:
            try:
                provider = normalize_provider(str(candidate["provider"]))
                preset = _PROVIDER_PRESETS.get(provider, {})
                base_url = normalize_base_url(str(candidate.get("base_url") or preset.get("base_url") or ""))
                model = str(candidate.get("default_model") or preset.get("model") or "").strip()
            except (KeyError, ValueError):
                continue
            with self._lock:
                if _connection_identity(provider, base_url, model) in self._migration_tombstones:
                    continue
                existing = next(
                    (
                        connection
                        for connection in self._connections.values()
                        if connection.provider == provider
                        and connection.base_url == base_url
                        and connection.default_model == model
                    ),
                    None,
                )
                if existing is not None:
                    key = str(candidate.get("api_key") or "").strip()
                    changed = False
                    if key and existing.id not in self._secrets:
                        self._secrets[existing.id] = key
                        changed = True
                    if candidate.get("legacy_active") and not existing.legacy_active:
                        existing.legacy_active = True
                        changed = True
                    if candidate.get("legacy_active") and self._active_connection_id is None:
                        self._active_connection_id = existing.id
                        changed = True
                    if changed:
                        existing.updated_at = _utc_now()
                        self._persist()
                    continue
            self.create(**candidate)
            created += 1
        return created


@dataclass(slots=True)
class ProviderCheck:
    ok: bool
    status: str
    message: str
    checked_at: str = field(default_factory=_utc_now)
    http_status: int | None = None
    latency_ms: int | None = None
    served_model: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


def _classify_http_error(status_code: int, body: str) -> ProviderCheck:
    lowered = body.lower()
    balance_markers = (
        "insufficient balance",
        "insufficient_balance",
        "no resource package",
        "please recharge",
        "billing quota",
        "credit balance",
    )
    model_markers = (
        "model not found",
        "unknown model",
        "invalid model",
        "model_not_found",
    )
    organization_markers = (
        "organization disabled",
        "organization_blocked",
        "org policy",
    )
    if status_code == 403 and any(marker in lowered for marker in organization_markers):
        status, message = (
            "organization_blocked",
            "Provider organization policy blocks access",
        )
    elif status_code in {401, 403}:
        status, message = "auth_error", "Provider rejected the credential"
    elif status_code == 402 or any(marker in lowered for marker in balance_markers):
        status, message = (
            "insufficient_balance",
            "Provider account has no usable balance or quota",
        )
    elif status_code == 429:
        status, message = "rate_limited", "Provider rate limit reached"
    elif any(marker in lowered for marker in model_markers):
        status, message = "model_unavailable", "Configured model is unavailable"
    else:
        status, message = "provider_error", f"Provider returned HTTP {status_code}"
    return ProviderCheck(ok=False, status=status, message=message, http_status=status_code)


def parse_model_catalog(payload: Any) -> list[str]:
    """Los ids de la respuesta de `GET /models` de un proveedor OpenAI-compatible.

    Acepta `{"data": [{"id": ...}]}` (el estándar), `{"models": [...]}` o la
    lista suelta `[{"id": ...}]` (Together).

    Raises:
        TypeError: La respuesta no trae una lista de modelos.
    """
    items = payload if isinstance(payload, list) else None
    if isinstance(payload, dict):
        items = payload.get("data")
    if items is None and isinstance(payload, dict):
        items = payload.get("models")
    if not isinstance(items, list):
        raise TypeError("models is not a list")
    models = []
    for item in items:
        model_id = item.get("id") if isinstance(item, dict) else item
        if isinstance(model_id, str) and model_id.strip():
            models.append(model_id.strip())
    return list(dict.fromkeys(models))


#: El enrutador de OpenRouter que elige entre los gratis disponibles en el momento.
FREE_ROUTER = "openrouter/free"
#: Cuántos gratis más se prueban si el elegido no atiende.
_RELAY_SIZE = 2


def free_relay(connection: ProviderConnection, model: str | None) -> dict[str, Any] | None:
    """El campo que le pide a OpenRouter relevar un gratis con otros gratis.

    Con `models`, si el primero llegó al límite o está caído, OpenRouter prueba el
    siguiente en el mismo pedido y dice en `model` quién contestó. Los relevos son
    otros modelos que la conexión publicó a precio cero: nunca se cae a uno pago.

    El enrutador `openrouter/free` no va en la lista: con él adentro OpenRouter reparte
    entre todos y el elegido no contesta (9/12/2026: 0 de 9 pedidos; con relevos
    concretos, 3 de 3). Los alias `~…` tampoco: apuntan a un modelo que ya está.
    """
    if connection.provider != "openrouter" or not model or model == FREE_ROUTER:
        return None
    if model not in connection.free_models:
        return None
    others = [
        other for other in connection.free_models if other not in (model, FREE_ROUTER) and not other.startswith("~")
    ][:_RELAY_SIZE]
    return {"models": [model, *others]} if others else None


def _is_zero(price: Any) -> bool:
    try:
        return float(price) == 0.0
    except (TypeError, ValueError):
        return False


def free_model_ids(payload: Any, models: list[str]) -> list[str]:
    """Los que el proveedor publica a precio cero, sirven para el agente y contestan texto.

    Sólo OpenRouter publica precios en su `/models`. Gratis es leer Y escribir a cero; uno que no
    acepta herramientas no le sirve al agente, y `lyria` (música) cuesta cero pero no conversa.
    """
    items = payload.get("data") if isinstance(payload, dict) else payload
    free = set()
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict) or not isinstance(item.get("pricing"), dict):
            continue
        pricing = item["pricing"]
        if not (_is_zero(pricing.get("prompt")) and _is_zero(pricing.get("completion"))):
            continue
        if "tools" not in (item.get("supported_parameters") or []):
            continue
        output = (item.get("architecture") or {}).get("output_modalities")
        if isinstance(output, list) and "text" not in output:
            continue
        free.add(item.get("id"))
    return [model for model in models if model in free]


class ProviderGateway:
    """Outbound probes/model discovery with normalized failure semantics."""

    def __init__(
        self,
        store: ProviderConnectionStore,
        *,
        transport: httpx.BaseTransport | None = None,
        timeout: float = 15.0,
    ) -> None:
        self.store = store
        self.transport = transport
        self.timeout = timeout

    def _headers(self, connection: ProviderConnection) -> dict[str, str]:
        headers = {"Accept": "application/json", "Content-Type": "application/json"}
        api_key = self.store.api_key(connection.id)
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        return headers

    def _request(
        self,
        method: str,
        url: str,
        *,
        headers: dict[str, str],
        json_body: dict[str, Any] | None = None,
    ) -> httpx.Response:
        with httpx.Client(transport=self.transport, timeout=self.timeout) as client:
            return client.request(method, url, headers=headers, json=json_body)

    def _failure(self, exc: Exception) -> ProviderCheck:
        if isinstance(exc, httpx.TimeoutException):
            return ProviderCheck(False, "timeout", "Provider request timed out")
        if isinstance(exc, httpx.RequestError):
            return ProviderCheck(False, "provider_error", "Provider could not be reached")
        return ProviderCheck(False, "provider_error", "Provider check failed")

    def models(self, connection_id: str) -> dict[str, Any]:
        connection = self.store.get(connection_id)
        if connection is None:
            raise KeyError(connection_id)
        started = datetime.now(UTC)
        try:
            response = self._request(
                "GET",
                f"{connection.base_url}/models",
                headers=self._headers(connection),
            )
        except httpx.HTTPError as exc:  # normalized boundary; never return exception text
            check = self._failure(exc)
            check.latency_ms = int((datetime.now(UTC) - started).total_seconds() * 1000)
            return {
                "connection_id": connection_id,
                "models": list(connection.models),
                **check.as_dict(),
            }
        latency = int((datetime.now(UTC) - started).total_seconds() * 1000)
        if not response.is_success:
            check = _classify_http_error(response.status_code, response.text[:2_000])
            check.latency_ms = latency
            return {
                "connection_id": connection_id,
                "models": list(connection.models),
                **check.as_dict(),
            }
        try:
            payload = response.json()
            models = parse_model_catalog(payload)
        except (ValueError, TypeError):
            check = ProviderCheck(
                False,
                "provider_error",
                "Provider returned an invalid model catalog",
                http_status=response.status_code,
                latency_ms=latency,
            )
            return {
                "connection_id": connection_id,
                "models": list(connection.models),
                **check.as_dict(),
            }
        # Qwen no siempre lista su modelo de voz en `/models`: sin esto, Stack no lo ofrece.
        models = list(dict.fromkeys([*models, *speech_models(connection.provider)]))
        self.store.update_catalog(connection_id, models, free=free_model_ids(payload, models))
        check = ProviderCheck(
            True,
            "available",
            "Model catalog available",
            http_status=response.status_code,
            latency_ms=latency,
        )
        return {"connection_id": connection_id, "models": models, **check.as_dict()}

    def probe(self, connection_id: str) -> dict[str, Any]:
        connection = self.store.get(connection_id)
        if connection is None:
            raise KeyError(connection_id)
        payload: dict[str, Any] = {
            "model": connection.default_model,
            "messages": [{"role": "user", "content": "Reply only OK"}],
            connection.max_tokens_param: 8,
            "temperature": 0,
        }
        if connection.extra_body:
            payload.update(connection.extra_body)
        started = datetime.now(UTC)
        try:
            response = self._request(
                "POST",
                f"{connection.base_url}/chat/completions",
                headers=self._headers(connection),
                json_body=payload,
            )
            if rejects_temperature(response.status_code, response.text[:2_000]):
                # Los modelos que razonan sólo aceptan 1 (18/12): el chat ya la manda sin ella.
                payload.pop("temperature", None)
                response = self._request(
                    "POST",
                    f"{connection.base_url}/chat/completions",
                    headers=self._headers(connection),
                    json_body=payload,
                )
        except httpx.HTTPError as exc:  # normalized boundary; never return exception text
            check = self._failure(exc)
        else:
            latency = int((datetime.now(UTC) - started).total_seconds() * 1000)
            if not response.is_success:
                check = _classify_http_error(response.status_code, response.text[:2_000])
            else:
                try:
                    data = response.json()
                    choices = data.get("choices") if isinstance(data, dict) else None
                    if not isinstance(choices, list) or not choices:
                        raise ValueError("missing choices")
                    served_model = data.get("model")
                except (ValueError, TypeError):
                    check = ProviderCheck(
                        False,
                        "provider_error",
                        "Provider returned an invalid chat response",
                        http_status=response.status_code,
                    )
                else:
                    check = ProviderCheck(
                        True,
                        "available",
                        "Provider and model are ready",
                        http_status=response.status_code,
                        served_model=(str(served_model) if served_model else connection.default_model),
                    )
            check.latency_ms = latency
        if check.latency_ms is None:
            check.latency_ms = int((datetime.now(UTC) - started).total_seconds() * 1000)
        result = {"connection_id": connection_id, **check.as_dict()}
        self.store.update_probe(connection_id, check.as_dict())
        return result
