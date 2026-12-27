"""Cloud provider configuration helpers.

Translates dashboard updates into a persisted `CloudConfig`, builds the
OpenAI-compatible backend from it, and renders the status
payloads the shell shows. Used both by the config routes and by `create_app`
at startup, so it lives outside the route modules.
"""

from __future__ import annotations

from fastapi import HTTPException

from .backends import Backend, OpenAICompatBackend
from .config import CloudConfig, HostConfig
from .presets import _CLOUD_PROVIDER_PRESETS
from .schemas import CloudProviderUpdate


def _cloud_backend_from_config(cloud: CloudConfig | None) -> OpenAICompatBackend | None:
    if cloud is None:
        return None
    return OpenAICompatBackend(
        cloud.base_url,
        cloud.model,
        api_key=cloud.api_key,
        max_tokens_param=cloud.max_tokens_param,
        extra_body=cloud.extra_body,
        provider_id=cloud.provider,
    )


def _cloud_status(cloud_backend: Backend | None, config: HostConfig) -> dict:
    cloud_cfg = config.cloud
    live_provider = getattr(cloud_backend, "provider_id", None)
    live_base_url = getattr(cloud_backend, "base_url", None)
    return {
        "configured": cloud_backend is not None,
        "backend": cloud_backend.name if cloud_backend else None,
        "provider": (live_provider if live_provider else cloud_cfg.provider if cloud_cfg else None),
        "base_url": (live_base_url if live_base_url else cloud_cfg.base_url if cloud_cfg else None),
        "model": cloud_backend.model_id if cloud_backend else cloud_cfg.model if cloud_cfg else None,
        "key_configured": bool(
            getattr(cloud_backend, "_api_key", None)
            if cloud_backend is not None
            else cloud_cfg.api_key
            if cloud_cfg
            else None
        ),
        "max_tokens_param": (
            getattr(cloud_backend, "max_tokens_param", None)
            if cloud_backend is not None
            else cloud_cfg.max_tokens_param
            if cloud_cfg
            else None
        ),
    }


def _cloud_config_from_update(update: CloudProviderUpdate) -> CloudConfig | None:
    api_key = (update.api_key or "").strip()
    if not api_key:
        return None
    provider = update.provider.strip().lower()
    preset = _CLOUD_PROVIDER_PRESETS.get(provider, {})
    base_url = (update.base_url or preset.get("base_url") or "").strip()
    model = (update.model or preset.get("model") or "").strip()
    max_tokens_param = update.max_tokens_param or preset.get("max_tokens_param") or "max_tokens"
    if not base_url or not model:
        raise HTTPException(
            status_code=400,
            detail="provider requires base_url and model",
        )
    if max_tokens_param not in {"max_tokens", "max_completion_tokens"}:
        max_tokens_param = "max_tokens"
    return CloudConfig(
        provider=provider,
        base_url=base_url,
        model=model,
        api_key=api_key,
        max_tokens_param=max_tokens_param,
        extra_body=preset.get("extra_body"),
    )
