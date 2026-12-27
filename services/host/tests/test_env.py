"""Tests for the dependency-free .env loader."""

from __future__ import annotations

from daimon_host.env import load_dotenv


def test_loads_values_and_skips_comments(tmp_path, monkeypatch):
    monkeypatch.delenv("DAIMON_MODEL", raising=False)
    env = tmp_path / ".env"
    env.write_text(
        '# a comment\n\nDAIMON_MODEL="Qwen/Qwen2.5-Coder-1.5B"\nDAIMON_CLOUD_MODEL=daimon-cloud\n',
        encoding="utf-8",
    )

    assert load_dotenv(env) is True
    import os

    assert os.environ["DAIMON_MODEL"] == "Qwen/Qwen2.5-Coder-1.5B"
    assert os.environ["DAIMON_CLOUD_MODEL"] == "daimon-cloud"


def test_does_not_override_existing(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_MODEL", "already-set")
    env = tmp_path / ".env"
    env.write_text("DAIMON_MODEL=from-file\n", encoding="utf-8")

    load_dotenv(env)
    import os

    assert os.environ["DAIMON_MODEL"] == "already-set"


def test_missing_file_returns_false(tmp_path):
    assert load_dotenv(tmp_path / "nope.env") is False
