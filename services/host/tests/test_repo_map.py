"""El mapa del repo: lo más relevante para la tarea, en pocas líneas, sin dependencias nuevas."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from daimon_host.agents.repo_map import build_repo_map, file_tags, pagerank


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    (root / "app").mkdir(parents=True)
    (root / "app" / "core.py").write_text(
        "def clasificar_herramienta(tool):\n    return normalizar(tool)\n\n\n"
        "def normalizar(valor):\n    return valor\n\n\n"
        "class Registro:\n    def guardar(self, item):\n        return item\n",
        encoding="utf-8",
    )
    for n in range(4):
        (root / "app" / f"uso{n}.py").write_text(
            f"from app.core import clasificar_herramienta, Registro\n\n\ndef usar{n}(t):\n"
            f"    Registro().guardar(t)\n    return clasificar_herramienta(t)\n",
            encoding="utf-8",
        )
    (root / "app" / "suelto.py").write_text("def nadie_me_usa():\n    pass\n", encoding="utf-8")
    (root / "web").mkdir()
    (root / "web" / "api.ts").write_text(
        "export function pedirDatos(url: string) {}\nexport const armarConsulta = (q: string) => q\nclass Cliente {}\n",
        encoding="utf-8",
    )
    return root


def test_python_saca_definiciones_con_línea_y_firma(repo: Path):
    defs, refs = file_tags(repo / "app" / "core.py", "app/core.py")

    by_name = {d.name: d for d in defs}
    assert by_name["clasificar_herramienta"].line == 1
    assert by_name["clasificar_herramienta"].signature == "def clasificar_herramienta(tool):"
    assert "Registro.guardar" in by_name
    assert "normalizar" in refs


def test_typescript_por_palabras_clave(repo: Path):
    defs, _ = file_tags(repo / "web" / "api.ts", "web/api.ts")
    assert {d.name for d in defs} == {"pedirDatos", "armarConsulta", "Cliente"}


def test_pagerank_reparte_hacia_lo_más_usado():
    ranks = pagerank(["a", "b", "c"], [("a", "c", 1.0), ("b", "c", 1.0)], {})
    assert ranks["c"] > ranks["a"] and abs(sum(ranks.values()) - 1) < 1e-6


def test_lo_más_usado_va_primero_y_lo_que_nadie_usa_al_final(repo: Path):
    text = build_repo_map(repo, task="mejorá el código", budget_tokens=2_000)

    assert text.splitlines()[0] == "app/core.py", text
    if "nadie_me_usa" in text:
        assert text.index("clasificar_herramienta") < text.index("nadie_me_usa")


def test_lo_que_nombra_la_tarea_sube(repo: Path):
    text = build_repo_map(repo, task="cambiá pedirDatos en web/api.ts", budget_tokens=60)
    assert "pedirDatos" in text


def test_respeta_el_presupuesto(repo: Path):
    small = build_repo_map(repo, task="", budget_tokens=40)
    big = build_repo_map(repo, task="", budget_tokens=4_000)
    assert len(small) <= 40 * 3 + 200
    assert len(big) > len(small)


def test_en_un_repo_git_sólo_lo_versionado(repo: Path):
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    subprocess.run(["git", "add", "app", "web"], cwd=repo, check=True)
    (repo / "basura_generada.py").write_text("def generado_no_versionado():\n    pass\n", encoding="utf-8")

    text = build_repo_map(repo, task="", budget_tokens=4_000)

    assert "generado_no_versionado" not in text
    assert "clasificar_herramienta" in text


def test_saltea_dependencias_instaladas(repo: Path):
    (repo / "node_modules" / "lib").mkdir(parents=True)
    (repo / "node_modules" / "lib" / "x.js").write_text("function deTerceros() {}\n", encoding="utf-8")
    assert "deTerceros" not in build_repo_map(repo, task="", budget_tokens=4_000)


def test_un_repo_sin_código_no_da_mapa(tmp_path: Path):
    (tmp_path / "LEEME.md").write_text("hola", encoding="utf-8")
    assert build_repo_map(tmp_path, task="", budget_tokens=1_000) == ""


def test_las_definiciones_de_los_tests_no_van_al_mapa_pero_empujan_lo_que_prueban(repo: Path):
    (repo / "tests").mkdir()
    (repo / "tests" / "test_core.py").write_text(
        "from app.core import normalizar\n\n\ndef test_normaliza():\n    assert normalizar(1) == 1\n", encoding="utf-8"
    )
    text = build_repo_map(repo, task="", budget_tokens=4_000)
    assert "test_normaliza" not in text
    assert "normalizar" in text


def test_una_palabra_de_la_tarea_engancha_con_las_partes_de_un_nombre(tmp_path: Path):
    """ "MCP" en la tarea tiene que empujar a quien usa `MCPToolInfo`, aunque nadie se llame "MCP"."""
    root = tmp_path / "repo"
    (root / "ui").mkdir(parents=True)
    (root / "wcp").mkdir()
    # Un racimo de componentes que se usan mucho entre sí (lo que inflaba el dashboard de WCP).
    for n in range(6):
        (root / "ui" / f"c{n}.ts").write_text(
            "".join(f"import {{ ComponenteBase{m} }} from './c{m}'\n" for m in range(6) if m != n)
            + f"export function ComponenteBase{n}() {{}}\n",
            encoding="utf-8",
        )
    (root / "wcp" / "client.py").write_text("class MCPToolInfo:\n    pass\n", encoding="utf-8")
    (root / "wcp" / "classifier.py").write_text(
        "from wcp.client import MCPToolInfo\n\n\ndef classify_tool(tool: MCPToolInfo):\n    return MCPToolInfo\n",
        encoding="utf-8",
    )

    text = build_repo_map(root, task="¿Dónde se decide la capacidad de una herramienta MCP?", budget_tokens=60)

    assert "classify_tool" in text or "MCPToolInfo" in text, text


def test_lo_que_sobra_del_presupuesto_nombra_los_archivos_que_no_entraron(repo: Path):
    text = build_repo_map(repo, task="", budget_tokens=110)
    shown = [line for line in text.splitlines() if line.startswith("  ")]
    assert len(shown) < 9, "no entran todas las definiciones"
    for rel in ("app/core.py", "app/uso0.py", "app/uso3.py", "app/suelto.py", "web/api.ts"):
        assert rel in text, (rel, text)


def test_una_palabra_en_castellano_engancha_con_su_par_en_inglés_por_la_raíz(tmp_path: Path):
    root = tmp_path / "repo"
    root.mkdir()
    (root / "otro.py").write_text("def cosa_comun():\n    pass\n", encoding="utf-8")
    (root / "valores.py").write_text("def transform_value(v):\n    return v\n", encoding="utf-8")
    (root / "usa.py").write_text(
        "from otro import cosa_comun\nfrom valores import transform_value\n\ncosa_comun()\ncosa_comun()\ncosa_comun()\ntransform_value(1)\n",
        encoding="utf-8",
    )

    text = build_repo_map(root, task="¿Qué transformaciones trae?", budget_tokens=25)

    assert "transform_value" in text, text


def test_el_archivo_que_empuja_la_tarea_muestra_lo_que_define_aunque_nadie_lo_use(tmp_path: Path):
    """`classifier.py` consume más de lo que lo llaman: su `classify_tool` no salía nunca en WCP."""
    root = tmp_path / "repo"
    (root / "ui").mkdir(parents=True)
    for n in range(6):
        (root / "ui" / f"c{n}.ts").write_text(
            "".join(f"import {{ ComponenteBase{m} }} from './c{m}'\n" for m in range(6) if m != n)
            + f"export function ComponenteBase{n}() {{}}\n",
            encoding="utf-8",
        )
    (root / "client.py").write_text("class MCPToolInfo:\n    pass\n", encoding="utf-8")
    (root / "classifier.py").write_text(
        "from client import MCPToolInfo\n\n\ndef classify_tool(tool: MCPToolInfo):\n    return MCPToolInfo\n",
        encoding="utf-8",
    )

    text = build_repo_map(root, task="¿Dónde se decide la capacidad de una herramienta MCP?", budget_tokens=70)

    assert "classify_tool" in text, text
