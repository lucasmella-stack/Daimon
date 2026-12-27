"""Cloud provider presets and selectable model-id tables.

Single source of truth for provider endpoints and for which model ids the
shell may select as cloud overrides.
"""

from __future__ import annotations

_CLOUD_PROVIDER_MODEL_IDS: dict[str, frozenset[str]] = {
    "xiaomi": frozenset({"mimo-v2.5-pro", "mimo-v2.5"}),
    "zhipu": frozenset(
        {
            "glm-5.2",
            "glm-5.1",
            "glm-5",
            "glm-5-turbo",
            "glm-4.7",
            "glm-4.7-flashx",
            "glm-4.7-flash",
            "glm-4.6",
            "glm-4-flash",
            "glm-4",
            "glm-4.5",
            "glm-4.5-air",
            "glm-4.5-x",
            "glm-4.5-airx",
            "glm-4.5-flash",
        }
    ),
    "openrouter": frozenset({"openrouter-qwen", "openrouter-deepseek", "openrouter-glm"}),
    "deepseek": frozenset({"deepseek-v4-pro", "deepseek-flash", "deepseek-chat", "deepseek-coder"}),
    "dashscope": frozenset({"qwen-max", "qwen-plus", "qwen-turbo"}),
    "openai": frozenset({"gpt-4o", "gpt-4o-mini"}),
}

_CLOUD_PROVIDER_MODEL_ALIASES: dict[str, dict[str, str]] = {
    "deepseek": {
        "deepseek-chat": "deepseek-v4-pro",
        "deepseek-coder": "deepseek-v4-pro",
        # DeepSeek retiró `deepseek-v4-flash`: V4.1 Flash se llama `deepseek-flash`.
        "deepseek-v4-flash": "deepseek-flash",
    }
}

# Cloud ids exposed by apps/shell/src/app/models.ts. Local ids intentionally do
# not override the cloud backend: in cloud mode the configured cloud model
# answers unless the user explicitly picked a cloud model.
_CLOUD_GENERIC_MODEL_IDS = frozenset(
    {
        "daimon-cloud",
        "claude-haiku",
        "gpt-4o",
        "gpt-4o-mini",
        "gemini-pro",
        "qwen-max",
        "qwen-plus",
        "qwen-turbo",
        "deepseek-chat",
        "deepseek-coder",
    }
)
_CLOUD_SELECTABLE_MODEL_IDS = _CLOUD_GENERIC_MODEL_IDS.union(*(_CLOUD_PROVIDER_MODEL_IDS.values()))

# Single source of truth: provider -> OpenAI-compatible endpoint, default model
# and the per-provider name of the max-tokens parameter. The user only pastes an
# API key; the URL is derived here so it never has to be typed.
_PROVIDER_PRESETS: dict[str, dict[str, str]] = {
    "openrouter": {
        "base_url": "https://openrouter.ai/api/v1",
        "model": "meta-llama/llama-3.3-70b-instruct",
        "max_tokens_param": "max_tokens",
    },
    "openai": {
        "base_url": "https://api.openai.com/v1",
        "model": "gpt-4o-mini",
        "max_tokens_param": "max_completion_tokens",
    },
    "gemini": {
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "model": "gemini-2.0-flash",
        "max_tokens_param": "max_tokens",
    },
    "xiaomi": {
        "base_url": "https://api.xiaomimimo.com/v1",
        "model": "mimo-v2.5-pro",
        "max_tokens_param": "max_completion_tokens",
    },
    "zhipu": {
        "base_url": "https://api.z.ai/api/paas/v4",
        "model": "glm-5.2",
        "max_tokens_param": "max_tokens",
        # GLM razona oculto por default (thinking mode): ~27s por respuesta de
        # chat. Para el chat de Daimon lo apagamos; medido 27s -> 3.3s.
        "extra_body": {"thinking": {"type": "disabled"}},
    },
    "deepseek": {
        "base_url": "https://api.deepseek.com/v1",
        "model": "deepseek-v4-pro",
        "max_tokens_param": "max_tokens",
    },
    "dashscope": {
        "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "model": "qwen-max",
        "max_tokens_param": "max_tokens",
    },
    # Proveedores OpenAI-compatibles que se conectan con sólo la API key. El
    # modelo es el de arranque: el catálogo real se le pide a `GET /models`.
    "mistral": {
        "base_url": "https://api.mistral.ai/v1",
        "model": "mistral-small-latest",
        "max_tokens_param": "max_tokens",
    },
    "groq": {
        "base_url": "https://api.groq.com/openai/v1",
        "model": "llama-3.3-70b-versatile",
        "max_tokens_param": "max_tokens",
    },
    "xai": {
        "base_url": "https://api.x.ai/v1",
        "model": "grok-4",
        "max_tokens_param": "max_tokens",
    },
    "together": {
        "base_url": "https://api.together.xyz/v1",
        "model": "meta-llama/Llama-3.3-70B-Instruct-Turbo",
        "max_tokens_param": "max_tokens",
    },
    "fireworks": {
        "base_url": "https://api.fireworks.ai/inference/v1",
        "model": "accounts/fireworks/models/llama-v3p3-70b-instruct",
        "max_tokens_param": "max_tokens",
    },
    "cerebras": {
        "base_url": "https://api.cerebras.ai/v1",
        "model": "llama-3.3-70b",
        "max_tokens_param": "max_tokens",
    },
    "moonshot": {
        "base_url": "https://api.moonshot.ai/v1",
        "model": "moonshot-v1-8k",
        "max_tokens_param": "max_tokens",
    },
    # La suscripción de Kimi para programar: otra puerta y otro modelo que la plataforma por uso
    # de arriba. La clave se crea en la consola de Kimi Code (hasta 5 por cuenta) y comparte el
    # cupo de la membresía. Fuente: kimi.com/code/docs (leído el 29/11/2026).
    "kimi-code": {
        "base_url": "https://api.kimi.com/coding/v1",
        "model": "kimi-for-coding",
        "max_tokens_param": "max_tokens",
    },
    "nvidia": {
        "base_url": "https://integrate.api.nvidia.com/v1",
        "model": "meta/llama-3.3-70b-instruct",
        "max_tokens_param": "max_tokens",
    },
    "siliconflow": {
        "base_url": "https://api.siliconflow.com/v1",
        "model": "deepseek-ai/DeepSeek-V3",
        "max_tokens_param": "max_tokens",
    },
    "huggingface": {
        "base_url": "https://router.huggingface.co/v1",
        "model": "meta-llama/Llama-3.3-70B-Instruct",
        "max_tokens_param": "max_tokens",
    },
    "deepinfra": {
        "base_url": "https://api.deepinfra.com/v1/openai",
        "model": "meta-llama/Llama-3.3-70B-Instruct",
        "max_tokens_param": "max_tokens",
    },
}

_CLOUD_PROVIDER_PRESETS = _PROVIDER_PRESETS


# Qwen (DashScope) hace voz con su propia API (`cloud_audio._qwen_speech`), y su
# `GET /models` no siempre lista el modelo de voz: sin esto Stack no lo ofrece.
QWEN_PROVIDER = "dashscope"
QWEN_SPEECH_MODEL = "qwen3-tts-flash"


def speech_models(provider: str) -> tuple[str, ...]:
    """Los modelos de voz de un proveedor que su catálogo puede no listar."""
    return (QWEN_SPEECH_MODEL,) if provider == QWEN_PROVIDER else ()
