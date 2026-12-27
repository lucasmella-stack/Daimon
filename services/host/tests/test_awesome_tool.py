"""awesome_buscar: el índice local de las listas awesome como herramienta del chat."""

from __future__ import annotations

import sqlite3
from types import SimpleNamespace

import numpy as np
import pytest

from daimon_host import chat_pipeline as cp
from daimon_host.backends import ChatMessage
from daimon_host.tools.awesome import AwesomeIndex, build_awesome_tool
from daimon_host.tools.registry import ToolError, ToolRegistry

ENTRADAS = [
    (
        "vinta/awesome-python",
        "Python",
        "Data Visualization",
        "Matplotlib",
        "https://matplotlib.org",
        "A Python 2D plotting library.",
    ),
    (
        "vinta/awesome-python",
        "Python",
        "Testing",
        "pytest",
        "https://pytest.org",
        "A mature full-featured Python testing tool.",
    ),
    (
        "sindresorhus/awesome-nodejs",
        "Node.js",
        "Testing",
        "Vitest",
        "https://vitest.dev",
        "Blazing fast unit test framework.",
    ),
]


@pytest.fixture
def db(tmp_path):
    ruta = tmp_path / "awesome.db"
    con = sqlite3.connect(ruta)
    con.executescript(
        """
        CREATE TABLE entradas (id INTEGER PRIMARY KEY, repo TEXT, lista TEXT, seccion TEXT,
                               nombre TEXT, url TEXT, descripcion TEXT);
        CREATE VIRTUAL TABLE entradas_fts USING fts5(nombre, descripcion, seccion, lista,
                                                     content='entradas', content_rowid='id');
        """
    )
    con.executemany(
        "INSERT INTO entradas (repo, lista, seccion, nombre, url, descripcion) VALUES (?,?,?,?,?,?)", ENTRADAS
    )
    con.execute("INSERT INTO entradas_fts(entradas_fts) VALUES ('rebuild')")
    con.commit()
    con.close()
    return ruta


def _con_vectores(db, filas):
    """Un vector por entrada (ids 1..3) y un embedder que devuelve `consulta`."""
    np.save(db.with_suffix(".vec.npy"), np.array(filas, dtype=np.float16))
    np.save(db.with_suffix(".ids.npy"), np.array([1, 2, 3], dtype=np.int64))


def test_sin_indice_no_hay_herramienta(tmp_path):
    assert build_awesome_tool(tmp_path / "no-existe.db") is None


def test_busca_por_vectores_cuando_hay_embeddings(db):
    _con_vectores(db, [[1, 0], [0, 1], [0.6, 0.8]])
    index = AwesomeIndex(db, embed=lambda _t: np.array([[0.0, 1.0]]))

    res = index.search("algo para testear en python", limite=2)

    assert [e["nombre"] for e in res["entradas"]] == ["pytest", "Vitest"]
    assert res["entradas"][0]["url"] == "https://pytest.org"


def test_lo_poco_parecido_no_se_manda(db, monkeypatch):
    # Medido con Gemma: entradas que no vienen al caso le hacían contestar peor.
    monkeypatch.setattr("daimon_host.tools.awesome.UMBRAL", 0.7)
    _con_vectores(db, [[1, 0], [0, 1], [0.6, 0.8]])
    index = AwesomeIndex(db, embed=lambda _t: np.array([[0.0, 1.0]]))

    assert [e["nombre"] for e in index.search("x")["entradas"]] == ["pytest", "Vitest"]
    monkeypatch.setattr("daimon_host.tools.awesome.UMBRAL", 1.5)
    with pytest.raises(ToolError, match="se parezca|se parece"):
        index.search("x")


def test_sin_sidecar_no_busca_por_palabras(db):
    _con_vectores(db, [[1, 0], [0, 1], [0.6, 0.8]])

    def caido(_t):
        raise OSError("connection refused")

    with pytest.raises(ToolError, match="sin embeddings"):
        AwesomeIndex(db, embed=caido).search("plotting library")


def test_sin_vectores_no_hay_busqueda(db):
    with pytest.raises(ToolError, match="vectores"):
        AwesomeIndex(db, embed=lambda _t: pytest.fail("no hay vectores: no debería embeber")).search("testing")


def test_la_nota_no_prohibe_responder_sin_ellas(db):
    _con_vectores(db, [[1, 0], [0, 1], [0.6, 0.8]])
    res = AwesomeIndex(db, embed=lambda _t: np.array([[0.0, 1.0]])).search("x")

    assert "respondé con lo que sabés" in res["nota"]


def test_la_herramienta_exige_consulta(db):
    tool = build_awesome_tool(db)
    with pytest.raises(ToolError):
        tool.executor({"query": "  "})


def test_el_chat_le_pasa_la_pregunta_a_la_herramienta(db):
    _con_vectores(db, [[1, 0], [0, 1], [0.6, 0.8]])
    tools = ToolRegistry()
    tools.register(build_awesome_tool(db, embed=lambda _t: np.array([[1.0, 0.0]])))
    state = SimpleNamespace(tools=tools)
    pregunta = ChatMessage(role="user", content="Buscá en awesome una librería de gráficos para Python")

    messages, calls = cp._run_matching_tool(state, [pregunta])

    assert calls[0]["tool"] == "awesome_buscar" and calls[0]["ok"]
    assert calls[0]["result"]["consulta"] == pregunta.content
    assert "Matplotlib" in messages[0].content and messages[0].role == "system"


def test_si_la_herramienta_falla_el_chat_sigue_sin_ella(db):
    tools = ToolRegistry()
    tools.register(build_awesome_tool(db))  # sin vectores
    pregunta = ChatMessage(role="user", content="Buscá en awesome una librería de gráficos")

    messages, calls = cp._run_matching_tool(SimpleNamespace(tools=tools), [pregunta])

    assert messages == [pregunta]
    assert calls[0]["ok"] is False


def test_sólo_salta_cuando_se_pide_por_nombre(db):
    # Medido con Gemma: si saltaba ante cualquier "¿qué librería uso?", cambiaba lo
    # conocido por lo primero de la lista.
    tools = ToolRegistry()
    tools.register(build_awesome_tool(db))

    assert tools.match("¿Cómo andás? Contame un chiste.") is None
    assert tools.match("¿Hay alguna alternativa a Redux?") is None
    assert tools.match("¿Qué librería me recomendás para gráficos?") is None
    assert tools.match("Buscá en awesome alguna alternativa a Redux") is not None
