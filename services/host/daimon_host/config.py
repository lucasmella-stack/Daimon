"""Host configuration persistence.

Stores the user's escalation policy and selected model as JSON under the OS
config dir (``%APPDATA%\\daimon`` on Windows, ``~/.config/daimon`` elsewhere),
so choices survive restarts. All reads are defensive: a missing or corrupt file
falls back to sane defaults rather than raising.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from pathlib import Path

from .policy import EscalationPolicy, parse_mode
from .private_files import private_json_write


def default_config_path() -> Path:
    """Return the default host config file path for this OS."""
    own = os.environ.get("DAIMON_CONFIG_DIR", "").strip()
    if own:
        return Path(own).expanduser() / "host.json"
    base = os.environ.get("APPDATA") or os.path.expanduser("~/.config")
    return Path(base) / "daimon" / "host.json"


@dataclass
class CloudConfig:
    """Persisted OpenAI-compatible cloud provider configuration."""

    provider: str
    base_url: str
    model: str
    # Fuera del repr: un log de la config no imprime la clave.
    api_key: str | None = field(default=None, repr=False)
    max_tokens_param: str = "max_tokens"
    # Campos extra por proveedor inyectados en el payload de /chat/completions
    # (ej. zhipu/GLM: {"thinking": {"type": "disabled"}} -- sin esto glm-5-turbo
    # razona oculto cientos de tokens antes de contestar: ~27s vs ~3s medidos).
    extra_body: dict | None = None


@dataclass
class HostConfig:
    """Persisted host configuration.

    Attributes:
        policy: The active escalation policy.
        selected_model: Optional override of the recommended model id.
        cloud: Optional cloud provider (modo nube).
    """

    policy: EscalationPolicy = field(default_factory=EscalationPolicy)
    selected_model: str | None = None
    cloud: CloudConfig | None = None


def _policy_from_dict(data: dict) -> EscalationPolicy:
    defaults = EscalationPolicy()
    mode = parse_mode(data.get("mode", defaults.mode.value), defaults.mode)
    return EscalationPolicy(
        mode=mode,
        error_threshold=int(data.get("error_threshold", defaults.error_threshold)),
        confidence_threshold=float(data.get("confidence_threshold", defaults.confidence_threshold)),
        escalate_on_low_confidence=bool(data.get("escalate_on_low_confidence", defaults.escalate_on_low_confidence)),
    )


def _policy_to_dict(policy: EscalationPolicy) -> dict:
    return {
        "mode": policy.mode.value,
        "error_threshold": policy.error_threshold,
        "confidence_threshold": policy.confidence_threshold,
        "escalate_on_low_confidence": policy.escalate_on_low_confidence,
    }


def _cloud_from_dict(data: dict | None) -> CloudConfig | None:
    if not isinstance(data, dict):
        return None
    base_url = str(data.get("base_url") or "").strip()
    model = str(data.get("model") or "").strip()
    provider = str(data.get("provider") or "custom").strip() or "custom"
    if not base_url or not model:
        return None
    max_tokens_param = str(data.get("max_tokens_param") or "max_tokens")
    if max_tokens_param not in {"max_tokens", "max_completion_tokens"}:
        max_tokens_param = "max_tokens"
    api_key = data.get("api_key")
    extra_body = data.get("extra_body") if isinstance(data.get("extra_body"), dict) else None
    return CloudConfig(
        provider=provider,
        base_url=base_url,
        model=model,
        api_key=str(api_key).strip() if api_key else None,
        max_tokens_param=max_tokens_param,
        extra_body=extra_body,
    )


def _cloud_to_dict(cloud: CloudConfig | None) -> dict | None:
    if cloud is None:
        return None
    return {
        "provider": cloud.provider,
        "base_url": cloud.base_url,
        "model": cloud.model,
        "api_key": cloud.api_key,
        "max_tokens_param": cloud.max_tokens_param,
        "extra_body": cloud.extra_body,
    }


def load_config(path: Path | None = None) -> HostConfig:
    """Load the host config, falling back to defaults on any problem."""
    target = path or default_config_path()
    if not target.exists():
        return HostConfig()
    try:
        raw = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        return HostConfig()
    return HostConfig(
        policy=_policy_from_dict(raw.get("policy", {})),
        selected_model=raw.get("selected_model"),
        cloud=_cloud_from_dict(raw.get("cloud")),
        # Un host.json de antes del 27/9/2026 puede traer un bloque "sensei" (el
        # corrector del modo Sensei, que se retiró): se lee y se ignora, y el
        # próximo `save_config` ya no lo escribe.
    )


def save_config(config: HostConfig, path: Path | None = None) -> None:
    """Persist the host config, creating parent directories as needed."""
    target = path or default_config_path()
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "policy": _policy_to_dict(config.policy),
        "selected_model": config.selected_model,
        "cloud": _cloud_to_dict(config.cloud),
    }
    # Puede llevar la clave de la nube: sólo la persona la lee (antes quedaba 0664, optimus 16/12), y
    # se escribe aparte y se renombra, así un corte a mitad no deja el archivo vacío.
    private_json_write(target, payload)
