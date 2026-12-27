"""Cada módulo de conocimiento dice lo mismo que su fuente en `corpora/`.

El de FastAPI estuvo días con una sección menos que su corpus: se editó la fuente y nadie corrió
`scripts/build_knowledge_roster.py`. Acá se compara lo generado con lo versionado.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _builder():
    spec = importlib.util.spec_from_file_location("build_knowledge_roster", ROOT / "scripts" / "build_knowledge_roster.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_ningun_modulo_quedo_atras_de_su_fuente() -> None:
    builder = _builder()
    atrasados, vistos = [], 0
    for corpus_path in sorted(builder.CORPORA.glob("*_corpus.md")):
        domain = corpus_path.name.replace("_corpus.md", "")
        toml_path = builder.ROSTER / domain / "spore.toml"
        if not toml_path.exists():
            continue
        esperado = builder.update_existing(toml_path, corpus_path.read_text(encoding="utf-8"))
        if esperado is None:
            continue
        vistos += 1
        if esperado != toml_path.read_text(encoding="utf-8"):
            atrasados.append(domain)
    assert vistos > 20  # si el generador deja de encontrar módulos, esta prueba no dice nada
    assert atrasados == [], f"regenerar con scripts/build_knowledge_roster.py: {atrasados}"


def test_el_modulo_de_fastapi_entra_entero() -> None:
    contenido = (ROOT / "services/host-rs/spores/public/fastapi/spore.toml").read_text(encoding="utf-8")
    assert "manual recortado" not in contenido
    for frase in ("fastapi dev main.py", "Annotated[str, Query(min_length=3)]", "FastAPI(lifespan=lifespan)", "TestClient(app)"):
        assert frase in contenido
