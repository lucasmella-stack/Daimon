"""Los tests no tocan la configuración real de la máquina (ver conftest)."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from daimon_host.auth_store import default_auth_db_path
from daimon_host.backends import StubBackend
from daimon_host.config import default_config_path
from daimon_host.server import create_app


def test_default_paths_point_to_the_test_tmp_dir(tmp_path: Path) -> None:
    assert default_config_path().is_relative_to(tmp_path)
    assert default_auth_db_path().is_relative_to(tmp_path)


def test_an_app_without_config_path_writes_its_policy_under_tmp(tmp_path: Path) -> None:
    client = TestClient(create_app(local_backend=StubBackend(), cloud_backend=None))
    client.put("/v1/policy", json={"mode": "ask"})
    written = default_config_path()
    assert written.is_relative_to(tmp_path)
    assert '"ask"' in written.read_text()
