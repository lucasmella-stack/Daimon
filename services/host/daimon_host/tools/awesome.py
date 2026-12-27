"""Buscar en las listas awesome como herramienta de Daimon.

El índice lo arma `scripts/awesome/build_index.py` (SQLite + vectores de
EmbeddingGemma). Acá sólo se busca, y sólo por vectores: las preguntas llegan en
castellano y las listas están en inglés. Medido el 3/11/2026 con Gemma: buscar
por palabras traía podcasts e IBM México para "gráficos en Python" y el modelo,
obediente, contestaba peor que sin la herramienta. Sin vectores, sin sidecar o
sin nada parecido, la herramienta falla y el chat sigue como si no existiera.

Env:
    DAIMON_AWESOME_DB: ruta del índice (default ~/.cache/daimon/awesome/awesome.db).
    DAIMON_EMBED_URL: el sidecar de embeddings (default http://127.0.0.1:8091/v1/embeddings).
"""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import urllib.request
from collections.abc import Callable
from pathlib import Path

import numpy as np

from .registry import Tool, ToolError

logger = logging.getLogger(__name__)

# Seam: textos -> matriz de vectores (una fila por texto).
EmbedFn = Callable[[list[str]], np.ndarray]

LIMITE = 8
EMBED_TIMEOUT_SECS = 5.0
# Parecido mínimo (coseno, 256 dims) para inyectar algo: por debajo no se manda nada.
# Medido el 4/11 con el índice entero: preguntas de software dan 0,79–0,82 arriba de
# todo; "una película de terror" o "cortar el pasto" dan 0,68–0,76.
UMBRAL = float(os.environ.get("DAIMON_AWESOME_UMBRAL", "0.77"))

# Disparador del router determinista del chat: sólo cuando se pide por nombre.
# Medido el 4/11 con Gemma E4B (7 preguntas, con y sin): si la herramienta salta
# sola ante "¿qué librería uso para X?", el modelo cambia lo conocido (Matplotlib,
# Puppeteer, Prometheus, lopdf) por lo primero de la lista (Plotnine, x-ray,
# Monitorable, pdf-inspector), aunque la nota le pida sumarlas como extra.
KEYWORDS = ("awesome",)


def _db_path() -> Path:
    return Path(os.environ.get("DAIMON_AWESOME_DB", Path.home() / ".cache/daimon/awesome/awesome.db"))


def _http_embed(textos: list[str]) -> np.ndarray:
    url = os.environ.get("DAIMON_EMBED_URL", "http://127.0.0.1:8091/v1/embeddings")
    req = urllib.request.Request(url, json.dumps({"input": textos}).encode(), {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=EMBED_TIMEOUT_SECS) as resp:  # noqa: S310 - sidecar local
        datos = json.loads(resp.read())["data"]
    return np.array([d["embedding"] for d in sorted(datos, key=lambda d: d["index"])], dtype=np.float32)


class AwesomeIndex:
    """El índice en disco. Los vectores se cargan una vez, la primera búsqueda."""

    def __init__(self, db: Path, embed: EmbedFn = _http_embed) -> None:
        self.db = db
        self._embed = embed
        self._vec: np.ndarray | None = None
        self._ids: np.ndarray | None = None

    def _vectores(self) -> tuple[np.ndarray, np.ndarray] | None:
        if self._vec is None:
            vec, ids = self.db.with_suffix(".vec.npy"), self.db.with_suffix(".ids.npy")
            if not (vec.exists() and ids.exists()):
                return None
            self._vec = np.load(vec).astype(np.float32)
            self._ids = np.load(ids)
        return self._vec, self._ids

    def _filas(self, con: sqlite3.Connection, ids: list[int]) -> list[dict]:
        marcas = ",".join("?" * len(ids))
        rows = con.execute(
            f"SELECT id, nombre, url, descripcion, lista, seccion FROM entradas WHERE id IN ({marcas})", ids
        ).fetchall()
        por_id = {r[0]: r for r in rows}
        return [
            {"nombre": r[1], "url": r[2], "descripcion": r[3], "lista": r[4], "seccion": r[5]}
            for i in ids
            if (r := por_id.get(i))
        ]

    def _por_vectores(self, con: sqlite3.Connection, query: str, limite: int) -> list[dict]:
        guardados = self._vectores()
        if guardados is None:
            raise ToolError("el índice de awesome todavía no tiene vectores")
        vec, ids = guardados
        try:
            q = self._embed([f"task: search result | query: {query}"])[0, : vec.shape[1]]
        except (OSError, ValueError, KeyError) as exc:
            raise ToolError(f"sin embeddings para buscar en awesome: {exc}") from exc
        q = q / max(float(np.linalg.norm(q)), 1e-9)
        parecido = vec @ q
        mejores = [i for i in np.argsort(-parecido)[:limite] if parecido[i] >= UMBRAL]
        if not mejores:
            raise ToolError(f"nada en awesome se parece lo suficiente (mejor {float(parecido.max()):.2f})")
        return self._filas(con, [int(ids[i]) for i in mejores])

    def search(self, query: str, limite: int = LIMITE) -> dict:
        with sqlite3.connect(f"file:{self.db}?mode=ro", uri=True) as con:
            entradas = self._por_vectores(con, query, limite)
        return {
            "consulta": query,
            "entradas": entradas,
            "nota": (
                "Entradas reales de las listas awesome que se parecen a lo que pide. Si alguna "
                "sirve, recomendala con su enlace; si no, respondé con lo que sabés sin nombrarlas."
            ),
        }


def build_awesome_tool(db: Path | None = None, embed: EmbedFn = _http_embed) -> Tool | None:
    """La herramienta, o None si todavía no se armó el índice."""
    db = db or _db_path()
    if not db.exists():
        return None
    index = AwesomeIndex(db, embed)

    def run(params: dict) -> dict:
        query = str(params.get("query", "")).strip()
        if not query:
            raise ToolError("awesome_buscar necesita una consulta")
        try:
            return index.search(query)
        except sqlite3.Error as exc:
            raise ToolError(f"el índice de awesome no se pudo leer: {exc}") from exc

    return Tool(
        name="awesome_buscar",
        description="Busca herramientas, librerías y recursos reales en las listas awesome (sindresorhus/awesome).",
        parameters={"properties": {"query": {"type": "string"}}, "required": ["query"]},
        executor=run,
        keywords=KEYWORDS,
    )
