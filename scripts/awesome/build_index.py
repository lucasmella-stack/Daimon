"""Arma el índice local de awesome (sindresorhus/awesome y sus listas) para Daimon.

Por qué: cuando el modelo local recomienda una herramienta a veces inventa el
paquete. Con esto contesta con entradas reales, con su enlace. No es un módulo
como `git`: son cientos de miles de entradas y en la GTX 1650 leer cuesta ~125
tok/s, así que se busca y al modelo le llegan sólo las 8 mejores.

Dos pasos, los dos reanudables:
  1. Baja la lista madre, después el README de cada lista (8 en paralelo) y
     guarda cada entrada `- [nombre](url) - descripción` con su sección en SQLite.
  2. Pide a EmbeddingGemma (el sidecar de :8091) un vector por entrada y lo
     guarda recortado a 256 dimensiones en float16 (`awesome.vec.npy`): las
     preguntas llegan en castellano y las listas están en inglés.

Uso:
    python scripts/awesome/build_index.py            # todo
    python scripts/awesome/build_index.py --sin-vectores
    DAIMON_AWESOME_DB=/otra/ruta/awesome.db python scripts/awesome/build_index.py
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

MADRE = "https://raw.githubusercontent.com/sindresorhus/awesome/main/readme.md"
RAW = "https://raw.githubusercontent.com/{repo}/HEAD/{nombre}"
README_NOMBRES = ("readme.md", "README.md", "Readme.md", "README.markdown")
EMBED_URL = os.environ.get("DAIMON_EMBED_URL", "http://127.0.0.1:8091/v1/embeddings")
DIMS = (
    256  # EmbeddingGemma es Matryoshka: el recorte a 256 pierde poco y pesa un tercio.
)
LOTE = 64

# `- [Nombre](url) - descripción`, también con `*`, `–`, `—` o `:` como separador.
ENTRADA = re.compile(r"^\s*[-*+]\s+\[([^\]]+)\]\(([^)\s]+)\)\s*(?:[-–—:]\s*(.*))?$")
TITULO = re.compile(r"^(#{1,6})\s+(.*)$")
REPO = re.compile(r"https?://github\.com/([^/\s#)]+/[^/\s#)]+)")
SALTEAR = {
    "contents",
    "contenido",
    "table of contents",
    "contributing",
    "license",
    "footnotes",
    "related",
    "sponsors",
    "backers",
}


def db_path() -> Path:
    return Path(
        os.environ.get(
            "DAIMON_AWESOME_DB", Path.home() / ".cache/daimon/awesome/awesome.db"
        )
    )


def bajar(url: str, intentos: int = 3) -> str | None:
    for i in range(intentos):
        try:
            req = urllib.request.Request(
                url, headers={"User-Agent": "daimon-awesome-index"}
            )
            with urllib.request.urlopen(req, timeout=20) as resp:  # noqa: S310 - URLs fijas de GitHub
                return resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return None
        except (urllib.error.URLError, TimeoutError):
            pass
        time.sleep(1 + i)
    return None


def limpiar(texto: str) -> str:
    """Saca markdown de la descripción: enlaces, insignias y énfasis."""
    texto = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", texto)
    texto = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", texto)
    texto = re.sub(r"[*_`]", "", texto)
    return " ".join(texto.split())[:300]


def entradas(markdown: str) -> list[tuple[str, str, str, str]]:
    """(sección, nombre, url, descripción) de cada viñeta con enlace."""
    seccion, salida = "", []
    for linea in markdown.splitlines():
        if m := TITULO.match(linea):
            seccion = limpiar(m.group(2))
            continue
        if seccion.lower() in SALTEAR:
            continue
        if (m := ENTRADA.match(linea)) and m.group(2).startswith("http"):
            salida.append(
                (seccion, limpiar(m.group(1)), m.group(2), limpiar(m.group(3) or ""))
            )
    return salida


def listas_de_la_madre(markdown: str) -> list[tuple[str, str, str]]:
    """(tema, nombre de la lista, repo) de cada lista que nombra la madre."""
    salida = []
    for tema, nombre, url, _desc in entradas(markdown):
        if m := REPO.match(url):
            salida.append((tema, nombre, m.group(1).removesuffix(".git")))
    return salida


def readme(repo: str) -> str | None:
    for nombre in README_NOMBRES:
        if (texto := bajar(RAW.format(repo=repo, nombre=nombre))) is not None:
            return texto
    return None


def crear(con: sqlite3.Connection) -> None:
    con.executescript(
        """
        CREATE TABLE IF NOT EXISTS listas (repo TEXT PRIMARY KEY, nombre TEXT, tema TEXT, entradas INTEGER);
        CREATE TABLE IF NOT EXISTS entradas (
            id INTEGER PRIMARY KEY, repo TEXT, lista TEXT, seccion TEXT,
            nombre TEXT, url TEXT, descripcion TEXT);
        CREATE VIRTUAL TABLE IF NOT EXISTS entradas_fts USING fts5(
            nombre, descripcion, seccion, lista, content='entradas', content_rowid='id');
        """
    )


def paso_listas(con: sqlite3.Connection) -> None:
    madre = bajar(MADRE)
    if madre is None:
        sys.exit("no se pudo bajar la lista madre de awesome")
    hechas = {r[0] for r in con.execute("SELECT repo FROM listas")}
    pendientes = [x for x in listas_de_la_madre(madre) if x[2] not in hechas]
    print(f"listas: {len(hechas)} ya bajadas, {len(pendientes)} por bajar", flush=True)

    def una(item: tuple[str, str, str]) -> tuple[str, str, str, list] | None:
        tema, nombre, repo = item
        texto = readme(repo)
        return None if texto is None else (tema, nombre, repo, entradas(texto))

    with ThreadPoolExecutor(max_workers=8) as pool:
        for i, res in enumerate(pool.map(una, pendientes), 1):
            if res is None:
                continue
            tema, nombre, repo, filas = res
            con.executemany(
                "INSERT INTO entradas (repo, lista, seccion, nombre, url, descripcion) VALUES (?,?,?,?,?,?)",
                [(repo, nombre, s, n, u, d) for s, n, u, d in filas],
            )
            con.execute(
                "INSERT INTO listas VALUES (?,?,?,?)", (repo, nombre, tema, len(filas))
            )
            con.commit()
            if i % 50 == 0:
                print(f"  {i}/{len(pendientes)}", flush=True)
    con.execute("INSERT INTO entradas_fts(entradas_fts) VALUES ('rebuild')")
    con.commit()


def documento(nombre: str, descripcion: str, lista: str, seccion: str) -> str:
    """El formato de documento que EmbeddingGemma espera."""
    return f"title: {nombre} | text: {descripcion} ({lista} › {seccion})"


def vectorizar(textos: list[str]) -> np.ndarray:
    body = json.dumps({"input": textos}).encode()
    req = urllib.request.Request(EMBED_URL, body, {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=300) as resp:  # noqa: S310 - sidecar local
        datos = json.loads(resp.read())["data"]
    v = np.array(
        [d["embedding"] for d in sorted(datos, key=lambda d: d["index"])],
        dtype=np.float32,
    )[:, :DIMS]
    return v / np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1e-9)


def paso_vectores(con: sqlite3.Connection, db: Path) -> None:
    # Los mismos nombres que lee daimon_host/tools/awesome.py: awesome.vec.npy y awesome.ids.npy.
    destino = db.with_suffix(".vec.npy")
    filas = con.execute(
        "SELECT id, nombre, descripcion, lista, seccion FROM entradas ORDER BY id"
    ).fetchall()
    ids = np.array([f[0] for f in filas], dtype=np.int64)
    parcial = db.with_suffix(".vec.parcial.npy")
    hecho = (
        np.load(parcial) if parcial.exists() else np.zeros((0, DIMS), dtype=np.float16)
    )
    print(f"vectores: {len(hecho)} de {len(filas)} ya hechos", flush=True)
    bloques = [hecho]
    inicio = time.time()
    for i in range(len(hecho), len(filas), LOTE):
        lote = filas[i : i + LOTE]
        bloques.append(
            vectorizar([documento(f[1], f[2], f[3], f[4]) for f in lote]).astype(
                np.float16
            )
        )
        if (i // LOTE) % 50 == 0:
            np.save(parcial, np.concatenate(bloques))
            ritmo = (i + len(lote) - len(hecho)) / max(time.time() - inicio, 1e-9)
            print(f"  {i + len(lote)}/{len(filas)} · {ritmo:.0f}/s", flush=True)
    np.save(destino, np.concatenate(bloques))
    np.save(db.with_suffix(".ids.npy"), ids)
    parcial.unlink(missing_ok=True)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument(
        "--sin-vectores",
        action="store_true",
        help="sólo bajar y armar la búsqueda por palabras",
    )
    args = ap.parse_args()
    ruta = db_path()
    ruta.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(ruta)
    crear(con)
    paso_listas(con)
    n_listas, n_entradas = con.execute(
        "SELECT COUNT(*), SUM(entradas) FROM listas"
    ).fetchone()
    print(f"índice: {n_listas} listas, {n_entradas} entradas en {ruta}", flush=True)
    if not args.sin_vectores:
        paso_vectores(con, ruta)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
