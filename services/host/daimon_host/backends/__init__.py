"""Model backends for the Daimon host."""

from .base import (
    Backend,
    BackendResult,
    ChatMessage,
    MessageContent,
    first_image_url,
    has_image,
    message_text,
)
from .cloud import CloudBackendError, OpenAICompatBackend, build_cloud_backend
from .factory import build_local_backend
from .llama_server import LlamaServerBackend, build_general_backend
from .spore import SporeBackend, SporeBackendUnavailable
from .stub import StubBackend

__all__ = [
    "Backend",
    "BackendResult",
    "ChatMessage",
    "MessageContent",
    "first_image_url",
    "has_image",
    "message_text",
    "StubBackend",
    "SporeBackend",
    "SporeBackendUnavailable",
    "OpenAICompatBackend",
    "CloudBackendError",
    "LlamaServerBackend",
    "build_local_backend",
    "build_cloud_backend",
    "build_general_backend",
]
