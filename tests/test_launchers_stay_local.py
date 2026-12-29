"""Ningún lanzador abre un servicio a la red: casi ninguno pide clave, y el móvil entra por la puerta del host."""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LAUNCHERS = (".sh", ".ps1", ".py", "")


def test_no_launcher_listens_on_every_network() -> None:
    files = [
        path
        for path in (ROOT / "scripts").rglob("*")
        if path.is_file()
        and path.suffix in LAUNCHERS
        and not {".venv", ".venv-voice", "node_modules", "__pycache__"}
        & set(path.parts)
    ]
    assert ROOT / "scripts" / "daimon" in files
    opened = [
        f"{path.relative_to(ROOT)}:{number}"
        for path in files
        for number, line in enumerate(
            path.read_text(encoding="utf-8", errors="replace").splitlines(), 1
        )
        if "0.0.0.0" in line and not line.lstrip().startswith("#")
    ]
    assert opened == []
