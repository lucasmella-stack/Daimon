"""Tests de configuración: paths, endpoints y auth saliente."""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from daimon_core.config import (
    LlmEndpoint,
    MemoryEndpoint,
    _load_env_file,
    llm_endpoint,
    memory_endpoint,
    paths,
)


def test_paths_accept_explicit_config_and_data_dirs(
    tmp_path: Path, monkeypatch
) -> None:
    config_dir = tmp_path / "cfg"
    data_dir = tmp_path / "data"
    monkeypatch.setenv("DAIMON_CONFIG_DIR", str(config_dir))
    monkeypatch.setenv("DAIMON_DATA_DIR", str(data_dir))

    resolved = paths()

    assert resolved.config_dir == config_dir
    assert resolved.data_dir == data_dir
    assert resolved.skills_dir == data_dir / "skills"
    assert resolved.logs_dir == data_dir / "logs"


def test_llm_endpoint_auth_headers_carry_bearer() -> None:
    assert LlmEndpoint("http://x/v1", "m", "sk-1").auth_headers() == {
        "Authorization": "Bearer sk-1"
    }


def test_llm_endpoint_auth_headers_empty_when_keyless() -> None:
    assert LlmEndpoint("http://x/v1", "m", None).auth_headers() == {}


def test_memory_endpoint_auth_headers_pass_raw_header_value() -> None:
    """misMEM usa el valor crudo (`Basic <b64>`), no un Bearer."""
    assert MemoryEndpoint("http://x", "Basic abc").auth_headers() == {
        "Authorization": "Basic abc"
    }


def test_memory_endpoint_auth_headers_empty_when_unset() -> None:
    assert MemoryEndpoint("http://x").auth_headers() == {}


def test_memory_endpoint_falls_back_to_mismem_auth(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """services/host ya exporta DAIMON_MISMEM_AUTH; el core lo tiene que honrar."""
    monkeypatch.delenv("DAIMON_MEMORY_AUTH", raising=False)
    monkeypatch.setenv("DAIMON_MISMEM_AUTH", "Basic from-host")

    assert memory_endpoint().auth == "Basic from-host"


def test_memory_auth_takes_precedence_over_mismem_auth(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("DAIMON_MEMORY_AUTH", "Basic explicit")
    monkeypatch.setenv("DAIMON_MISMEM_AUTH", "Basic fallback")

    assert memory_endpoint().auth == "Basic explicit"


def test_llm_endpoint_reads_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_LLM_URL", "http://tailnet:9000/v1")
    monkeypatch.setenv("DAIMON_LLM_API_KEY", "sk-env")

    endpoint = llm_endpoint()

    assert endpoint.base_url == "http://tailnet:9000/v1"
    assert endpoint.api_key == "sk-env"


def test_load_env_file_sets_missing_keys_without_clobbering(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    config_dir = tmp_path / "cfg"
    config_dir.mkdir()
    (config_dir / "daimon.env").write_text(
        '# comentario\nDAIMON_FROM_FILE="valor"\nDAIMON_ALREADY_SET=nuevo\nbasura\n',
        encoding="utf-8",
    )
    monkeypatch.setenv("DAIMON_CONFIG_DIR", str(config_dir))
    monkeypatch.setenv("DAIMON_ALREADY_SET", "viejo")
    monkeypatch.delenv("DAIMON_FROM_FILE", raising=False)

    _load_env_file()

    assert os.environ["DAIMON_FROM_FILE"] == "valor"
    # El entorno real gana sobre el archivo: si no, un daimon.env viejo pisaría
    # el secreto que te acabás de exportar en la shell.
    assert os.environ["DAIMON_ALREADY_SET"] == "viejo"
