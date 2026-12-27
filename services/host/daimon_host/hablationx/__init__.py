"""Hablationx: interfaz de computadora en vivo para Daimon (captura continua, voz y gestos)."""

from .session import HablationxSession
from .support import SessionConfig

__all__ = ["HablationxSession", "SessionConfig"]
