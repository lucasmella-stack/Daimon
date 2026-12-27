"""El kernel dice la verdad de hoy y no convierte un pedido común en una consulta al manual.

El corpus y el bench se generan de `corpora/kernel.json`; acá se cuida que no se editen a mano,
que los puertos de los modelos locales sean los que corren, y que el encuadre que hacía que el
modelo chico se negara o pidiera contexto de más no vuelva (medición en `scripts/build_kernel.py`).
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CORPUS = ROOT / "corpora" / "kernel_parasitcortex_corpus.md"


def _builder():
    spec = importlib.util.spec_from_file_location("build_kernel", ROOT / "scripts" / "build_kernel.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _facts() -> dict[str, dict]:
    data = json.loads((ROOT / "corpora" / "kernel.json").read_text(encoding="utf-8"))
    return {f["key"]: f for s in data["sections"] for f in s["facts"]}


def test_el_corpus_y_el_bench_salen_de_la_fuente() -> None:
    builder = _builder()
    data = json.loads(builder.SOURCE.read_text(encoding="utf-8"))
    assert CORPUS.read_text(encoding="utf-8") == builder.render_corpus(data), "regenerar con scripts/build_kernel.py"
    bench = [json.loads(line) for line in builder.BENCH.read_text(encoding="utf-8").splitlines() if line.strip()]
    assert bench == builder.render_bench(data), "regenerar con scripts/build_kernel.py"


def test_los_puertos_de_los_modelos_locales_son_los_que_corren() -> None:
    facts = _facts()
    assert "daimon.llama_server.port" not in facts  # decía 8000 = «el modelo local»: hoy ahí sólo se programa
    assert facts["daimon.model.chat.port"]["value"] == "8005"
    assert facts["daimon.model.code.port"]["value"] == "8000"
    assert facts["daimon.model.name"]["value"] == "Daimon-O"
    # Cada uno nombra al otro en su «no es», para que no se confundan.
    assert "8000" in facts["daimon.model.chat.port"]["not"] and "8005" in facts["daimon.model.code.port"]["not"]


def test_el_kernel_no_frena_los_pedidos_comunes() -> None:
    corpus = CORPUS.read_text(encoding="utf-8")
    for frase in ("nunca adivines", "decilo en vez de adivinar", "lo mínimo para actuar"):
        assert frase not in corpus
    cierre = corpus.rstrip().rsplit("---", 1)[1]
    assert "Fin del manual" in cierre and "no contestes con preguntas" in cierre
    assert "Preguntá sólo cuando falta un dato" in cierre
