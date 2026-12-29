"""Smoke tests del CLI y la config. No hacen red."""

from __future__ import annotations

from daimon_core import __version__
from daimon_core.config import ensure_dirs, llm_endpoint, memory_endpoint


def test_version_exists() -> None:
    assert isinstance(__version__, str)
    assert __version__.count(".") >= 1


def test_paths_creatable(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "cfg"))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    p = ensure_dirs()
    assert p.config_dir.exists()
    assert p.skills_dir.exists()
    assert p.spores_dir.exists()


def test_default_endpoints() -> None:
    llm = llm_endpoint()
    mem = memory_endpoint()
    assert llm.base_url.startswith("http")
    assert mem.url.startswith("http")
