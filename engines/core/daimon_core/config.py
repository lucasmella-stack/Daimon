from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from platformdirs import user_config_dir, user_data_dir

APP_NAME = "daimon"


@dataclass(frozen=True)
class Paths:
    config_dir: Path
    data_dir: Path
    skills_dir: Path
    spores_dir: Path
    logs_dir: Path


def paths() -> Paths:
    config = _config_dir()
    data = _data_dir()
    return Paths(
        config_dir=config,
        data_dir=data,
        skills_dir=data / "skills",
        spores_dir=data / "spores",
        logs_dir=data / "logs",
    )


def ensure_dirs() -> Paths:
    p = paths()
    for d in (p.config_dir, p.data_dir, p.skills_dir, p.spores_dir, p.logs_dir):
        d.mkdir(parents=True, exist_ok=True)
    return p


def _config_dir() -> Path:
    return Path(os.environ.get("DAIMON_CONFIG_DIR") or user_config_dir(APP_NAME))


def _data_dir() -> Path:
    return Path(os.environ.get("DAIMON_DATA_DIR") or user_data_dir(APP_NAME))


def _load_env_file() -> None:
    env_path = _config_dir() / "daimon.env"
    if not env_path.is_file():
        return
    for raw in env_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, val = line.partition("=")
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        os.environ.setdefault(key, val)


_load_env_file()


DEFAULT_LLM_URL = "http://localhost:8000/v1"
DEFAULT_MEMORY_URL = "http://localhost:3200"


@dataclass(frozen=True)
class LlmEndpoint:
    """Endpoint OpenAI-compat al que le habla `LlmClient`."""

    base_url: str
    model: str
    api_key: str | None

    def auth_headers(self) -> dict[str, str]:
        """Header de auth saliente (vacío si el endpoint es keyless).

        Único punto de verdad: `LlmClient` y `doctor` deben usar esto, si no el
        doctor reporta FAIL contra un endpoint que en realidad anda (401).
        """
        return {"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}


def llm_endpoint() -> LlmEndpoint:
    """Endpoint LLM por defecto, todo override-able por env."""
    return LlmEndpoint(
        base_url=os.environ.get("DAIMON_LLM_URL", DEFAULT_LLM_URL),
        model=os.environ.get("DAIMON_LLM_MODEL", "daimon-x"),
        api_key=os.environ.get("DAIMON_LLM_API_KEY"),
    )


def local_llm_endpoint() -> LlmEndpoint:
    """Endpoint del LLM local (flag `--local`), con el modelo del endpoint activo.

    `DAIMON_LOCAL_LLM_URL` existe porque "local" no siempre es esta máquina: el
    backend se publica por Tailscale y una URL fija a localhost rompe el CLI
    desde cualquier otro nodo de la tailnet.
    """
    return LlmEndpoint(
        base_url=os.environ.get("DAIMON_LOCAL_LLM_URL", DEFAULT_LLM_URL),
        model=os.environ.get("DAIMON_LLM_MODEL", "daimon-x"),
        api_key=os.environ.get("DAIMON_LLM_API_KEY"),
    )


@dataclass(frozen=True)
class MemoryEndpoint:
    """Endpoint de misMEM (MCP sobre HTTP streamable)."""

    url: str
    auth: str | None = None

    def auth_headers(self) -> dict[str, str]:
        """Header de auth saliente hacia misMEM (vacío si no está configurado)."""
        return {"Authorization": self.auth} if self.auth else {}


def memory_endpoint() -> MemoryEndpoint:
    """Endpoint misMEM. `DAIMON_MISMEM_AUTH` es el alias que ya usa services/host."""
    auth = os.environ.get("DAIMON_MEMORY_AUTH") or os.environ.get("DAIMON_MISMEM_AUTH")
    return MemoryEndpoint(
        url=os.environ.get("DAIMON_MEMORY_URL", DEFAULT_MEMORY_URL),
        auth=auth or None,
    )
