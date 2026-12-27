"""Tests for the system-scan proposal generators."""

from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path

import pytest

from daimon_host import proposals as pr


def test_human_size_scales_units() -> None:
    assert pr._human_size(500) == "500.0 B"
    assert pr._human_size(1536) == "1.5 KB"
    assert pr._human_size(5 * 1024**3) == "5.0 GB"


def test_scan_proposals_only_runs_requested_types(monkeypatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(pr, "scan_cleanup", lambda: calls.append("cleanup") or [])
    monkeypatch.setattr(pr, "scan_system", lambda: calls.append("system") or [])
    monkeypatch.setattr(pr, "scan_drivers", lambda: calls.append("drivers") or [])
    pr._SCANNERS.update({"cleanup": pr.scan_cleanup, "system": pr.scan_system, "drivers": pr.scan_drivers})
    pr.scan_proposals(["cleanup", "system"])
    assert calls == ["cleanup", "system"]
    assert "drivers" not in calls


def test_scan_repos_flags_uncommitted_work(tmp_path: Path) -> None:
    repo = tmp_path / "demo"
    repo.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    (repo / "dirty.txt").write_text("uncommitted", encoding="utf-8")

    proposals = pr.scan_repos([tmp_path])
    assert len(proposals) == 1
    p = proposals[0].to_dict()
    assert p["type"] == "repos"
    assert "demo" in p["title"]
    assert p["executable"] is False  # repo proposals are advisory
    # Con uno solo, en singular; y la pregunta abre y cierra.
    assert p["title"] == "demo: 1 cambio sin commitear"
    assert "tiene 1 archivo modificado o sin seguimiento. ¿Querés" in p["description"]


def test_scan_repos_ignores_clean_repos(tmp_path: Path) -> None:
    repo = tmp_path / "clean"
    repo.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    (repo / "f.txt").write_text("x", encoding="utf-8")
    subprocess.run(["git", "add", "-A"], cwd=repo, check=True)
    subprocess.run(
        ["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"],
        cwd=repo,
        check=True,
    )
    assert pr.scan_repos([tmp_path]) == []


def test_proposal_to_dict_marks_executable_by_action() -> None:
    advisory = pr.Proposal("system", "t", "d", "e", action=None).to_dict()
    runnable = pr.Proposal("cleanup", "t", "d", "e", action="rm x").to_dict()
    assert advisory["executable"] is False
    assert advisory["action"] is None
    assert runnable["executable"] is True
    assert runnable["action"] == "rm x"


def _aged(path: Path, days: float, content: bytes = b"x") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    when = time.time() - days * 86400
    os.utime(path, (when, when), follow_symlinks=False)
    return path


def _only_roots(monkeypatch, *roots: pr._CleanupRoot) -> None:
    """Las pruebas de limpieza nunca miran el /tmp ni la caché reales de la máquina."""
    monkeypatch.setattr(pr, "_cleanup_roots", lambda: list(roots))


def test_execute_cleanup_only_removes_old_regular_temp_files(tmp_path: Path, monkeypatch) -> None:
    old_file = _aged(tmp_path / "old.tmp", 9, b"old-temp")
    fresh_file = _aged(tmp_path / "fresh.tmp", 0, b"fresh-temp")
    _only_roots(monkeypatch, pr._CleanupRoot(tmp_path, 7))

    result = pr.execute_cleanup()

    assert result["deleted_files"] == 1
    assert result["freed_bytes"] == len(b"old-temp")
    assert not old_file.exists()
    assert fresh_file.exists()


def test_cleanup_never_touches_links_folders_or_what_they_point_to(tmp_path: Path, monkeypatch) -> None:
    outside = _aged(tmp_path / "afuera" / "importante.txt", 40)
    root = tmp_path / "tmp"
    _aged(root / "sub" / "viejo.tmp", 40)
    (root / "enlace").symlink_to(outside)
    # El enlace también es viejo: lo que lo salva es ser un enlace, no su fecha.
    old = time.time() - 40 * 86400
    os.utime(root / "enlace", (old, old), follow_symlinks=False)
    (root / "carpeta-enlazada").symlink_to(outside.parent, target_is_directory=True)
    _only_roots(monkeypatch, pr._CleanupRoot(root, 7))

    result = pr.execute_cleanup()

    assert result["deleted_files"] == 1
    assert outside.exists()
    assert (root / "enlace").is_symlink()
    assert (root / "sub").is_dir()


def test_cache_waits_longer_than_temp(tmp_path: Path, monkeypatch) -> None:
    temp_file = _aged(tmp_path / "tmp" / "a", 10)
    cache_file = _aged(tmp_path / "cache" / "b", 10)
    old_cache = _aged(tmp_path / "cache" / "c", 45)
    _only_roots(monkeypatch, pr._CleanupRoot(tmp_path / "tmp", 7), pr._CleanupRoot(tmp_path / "cache", 30))

    pr.execute_cleanup()

    assert not temp_file.exists()
    assert cache_file.exists()
    assert not old_cache.exists()


def test_scan_cleanup_counts_exactly_what_execute_deletes(tmp_path: Path, monkeypatch) -> None:
    big = b"0" * (60 * 1024 * 1024)
    _aged(tmp_path / "grande.bin", 9, big)
    _aged(tmp_path / "nuevo.bin", 0, b"1234")
    _only_roots(monkeypatch, pr._CleanupRoot(tmp_path, 7))

    found = pr.scan_cleanup()

    assert len(found) == 1
    assert "1 archivos" in found[0].evidence
    assert found[0].to_dict()["executable"] is True
    assert pr.execute_cleanup()["freed_bytes"] == len(big)
    assert pr.scan_cleanup() == []


@pytest.mark.skipif(os.name == "nt", reason="en Windows sólo se miran %TEMP% y %TMP%")
def test_linux_roots_are_tmp_and_safe_caches_never_models_or_browser(tmp_path: Path, monkeypatch) -> None:
    cache = tmp_path / "cache"
    for name in ("thumbnails", "pip", "huggingface", "ms-playwright", "uv", "daimon"):
        (cache / name).mkdir(parents=True)
    monkeypatch.setenv("XDG_CACHE_HOME", str(cache))
    for env in ("TEMP", "TMP", "TMPDIR"):
        monkeypatch.delenv(env, raising=False)

    roots = {str(root.path): root.min_age_days for root in pr._cleanup_roots()}

    assert roots[str((cache / "thumbnails").resolve())] == 30
    assert roots[str((cache / "pip").resolve())] == 30
    assert roots[str(Path("/tmp").resolve())] == 7
    for forbidden in ("huggingface", "ms-playwright", "uv", "daimon"):
        assert str((cache / forbidden).resolve()) not in roots
