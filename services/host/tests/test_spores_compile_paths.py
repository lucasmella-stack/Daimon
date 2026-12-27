"""`POST /v1/spores/compile` no puede salirse de sus directorios.

Issue #176: el endpoint armaba `out_spore_dir / f"{domain_label}.spore"` sin
mirar el label, así que un `domain_label` con `..` o separadores depositaba la
salida fuera de `data/spores`; y `input_path` se usaba tal cual, sin confinarlo
a `DAIMON_ROOT`. Estos tests fijan ese contrato: label simple y lectura acotada
al root.
"""

from __future__ import annotations

import pytest

import daimon_host.routes.spores_routes as spores_routes


@pytest.fixture
def confined_root(tmp_path, monkeypatch):
    """Corre el endpoint con `DAIMON_ROOT` apoyado en un temporal.

    Así el corpus relativo y el escape con `..` apuntan a rutas que controlamos,
    sin tocar el repo de verdad.
    """
    root = tmp_path / "root"
    root.mkdir()
    (root / "corpus.txt").write_text("uno\ndos\n")
    monkeypatch.setattr(spores_routes, "DAIMON_ROOT", root)
    return root


@pytest.fixture
def parasitcortex_root(tmp_path, monkeypatch):
    """Un ParasitCortex de mentira: al endpoint sólo le hace falta `data/spores`."""
    root = tmp_path / "parasitcortex"
    (root / "data" / "spores").mkdir(parents=True)
    monkeypatch.setenv("DAIMON_PARASITCORTEX_ROOT", str(root))
    return root


def _compile(client, **body):
    payload = {"input_path": "corpus.txt", "domain_label": "uv", **body}
    return client.post("/v1/spores/compile", json=payload)


@pytest.mark.parametrize(
    "label",
    ["../../../../tmp/escape", "sub/dir", "..", "uv.spore", "uv qwen", ""],
)
def test_compile_rejects_a_label_that_is_not_a_plain_name(client, confined_root, parasitcortex_root, label):
    """El label es parte del nombre del archivo: nada de rutas ni separadores."""
    resp = _compile(client, domain_label=label)
    assert resp.status_code in (400, 422), resp.text


def test_compile_rejects_an_absolute_input_outside_the_root(client, confined_root, parasitcortex_root):
    """Un `input_path` absoluto fuera de DAIMON_ROOT no se lee."""
    outside = confined_root.parent / "secreto.txt"
    outside.write_text("no deberías leer esto")
    resp = _compile(client, input_path=str(outside))
    assert resp.status_code == 400, resp.text


def test_compile_rejects_a_relative_input_that_escapes_the_root(client, confined_root, parasitcortex_root):
    """`..` en un input relativo también se sale del root; se confina."""
    outside = confined_root.parent / "secreto.txt"
    outside.write_text("no deberías leer esto")
    resp = _compile(client, input_path="../secreto.txt")
    assert resp.status_code == 400, resp.text


def test_compile_accepts_a_plain_label_and_an_in_root_input(client, confined_root, parasitcortex_root):
    """La validación no puede tirar abajo el caso legítimo."""
    resp = _compile(client, domain_label="uv_qwen15b")
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "running"
