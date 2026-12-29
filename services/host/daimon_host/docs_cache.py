"""La documentación de herramientas en pedazos: lo que responde la pregunta, no el manual entero.

Segunda pieza de «mcp-documentacion». Hoy, cuando una pregunta cae en un
módulo de herramienta (uv, git, react…), se pega el machete entero: hasta 10 KB, unos 3 mil
tokens que la GTX 1650 lee a ~125 tok/s. Acá el machete se parte por secciones (`## …`) y al
turno van el título, los datos exactos (`## Canonical facts`, que el corpus pone siempre arriba)
y las secciones que más se parecen a la pregunta, por embeddings (EmbeddingGemma, :8091).

Los vectores se calculan una vez por contenido y se guardan en disco. Sin embeddings
(el sidecar caído) o ante cualquier error, `excerpt` devuelve None y el chat pega el machete
entero, como antes: esto nunca deja un turno sin su conocimiento.

Los machetes propios de Daimon (kernel, métodos y manos) no pasan por acá: van enteros.

Env:
    DAIMON_DOCS_CACHE_DIR: dónde se guardan los vectores (default ~/.cache/daimon/docs-cache).
    DAIMON_DOCS_EXCERPT=0: vuelve al machete entero (para medir).
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .procesos import swap
from .tools.awesome import _http_embed

logger = logging.getLogger(__name__)

EmbedFn = Callable[[list[str]], np.ndarray]

_CORPORA = Path(__file__).resolve().parents[3] / "corpora"

#: Los machetes de herramientas de otros (`corpora/<nombre>_corpus.md`) que se parten en secciones.
TOOL_LIBRARIES = frozenset(
    {
        "bun",
        "docker",
        "fastapi",
        "git",
        "github",
        "huggingface",
        "playwright",
        "pnpm",
        "polars",
        "pydantic",
        "pytest",
        "react",
        "ssh",
        "tailwind",
        "typescript",
        "uv",
        "vitest",
    }
)

#: Cuántas secciones van además de los datos exactos.
SECTIONS_PER_TURN = 2
#: Una sección más larga se parte por párrafos, para que un pedazo no sea medio manual.
MAX_SECTION_CHARS = 2000
#: Cuántos pedazos van por llamada al sidecar de embeddings.
EMBED_BATCH = 4
#: Tras un fallo (sidecar caído), cuánto se espera antes de volver a probar.
RETRY_AFTER_FAILURE_SECS = 60.0
#: Prefijos de EmbeddingGemma para recuperar (los mismos que el índice awesome).
_QUERY = "task: search result | query: "
_DOC = "title: none | text: "


@dataclass(frozen=True)
class Machete:
    title: str
    facts: str
    sections: tuple[str, ...]


def split_machete(text: str) -> Machete:
    """Título, datos exactos y el resto en pedazos de a lo sumo `MAX_SECTION_CHARS`."""
    parts = re.split(r"(?m)^(?=## )", text.strip())
    title = parts[0].strip() if parts and not parts[0].startswith("## ") else ""
    body = parts[1:] if title else parts
    facts = ""
    sections: list[str] = []
    for part in body:
        part = part.strip()
        if not part:
            continue
        if not facts and part.lower().startswith("## canonical facts"):
            facts = part
            continue
        sections.extend(_cut(part))
    return Machete(title=title, facts=facts, sections=tuple(sections))


def _cut(section: str) -> list[str]:
    if len(section) <= MAX_SECTION_CHARS:
        return [section]
    heading, _, rest = section.partition("\n")
    pieces, current = [], heading
    # Un párrafo solo más largo que el tope (una tabla, un bloque de código sin líneas en
    # blanco) se corta por líneas: si no, pasaba entero.
    paragraphs = [p for chunk in re.split(r"\n\s*\n", rest) for p in _by_lines(chunk)]
    for paragraph in paragraphs:
        if len(current) + len(paragraph) + 2 > MAX_SECTION_CHARS and current != heading:
            pieces.append(current)
            current = f"{heading} (sigue)"
        current = f"{current}\n\n{paragraph}".strip()
    pieces.append(current)
    return pieces


def _by_lines(paragraph: str) -> list[str]:
    if len(paragraph) <= MAX_SECTION_CHARS:
        return [paragraph]
    out, current = [], ""
    # Una sola línea más larga que el tope (un comando enorme) se parte en tramos, no se recorta.
    lines = [
        line[i : i + MAX_SECTION_CHARS]
        for line in paragraph.splitlines()
        for i in range(0, len(line) or 1, MAX_SECTION_CHARS)
    ]
    for line in lines:
        if current and len(current) + len(line) + 1 > MAX_SECTION_CHARS:
            out.append(current)
            current = ""
        current = f"{current}\n{line}" if current else line
    return [*out, current] if current else out


class DocsCache:
    """Los machetes de herramientas, con sus vectores, a demanda."""

    def __init__(
        self,
        corpora: Path = _CORPORA,
        cache_dir: Path | None = None,
        embed: EmbedFn = _http_embed,
    ) -> None:
        self._corpora = corpora
        self._cache_dir = cache_dir or Path(
            os.environ.get("DAIMON_DOCS_CACHE_DIR", Path.home() / ".cache" / "daimon" / "docs-cache")
        )
        self._embed = embed
        self._machetes: dict[str, Machete] = {}
        self._machete_vectors: dict[str, tuple[str, np.ndarray]] = {}
        self._lock = threading.Lock()
        self._failed_at = float("-inf")

    def _embed_batched(self, texts: list[str]) -> np.ndarray:
        # De a tandas: 40 pedazos juntos pasan el timeout del sidecar (corre en CPU).
        vectors = np.vstack(
            [self._embed([_DOC + t for t in texts[i : i + EMBED_BATCH]]) for i in range(0, len(texts), EMBED_BATCH)]
        )
        return (vectors / np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-9)).astype(np.float32)

    def _machete(self, library: str) -> Machete | None:
        if library not in self._machetes:
            try:
                text = (self._corpora / f"{library}_corpus.md").read_text(encoding="utf-8")
            except OSError:
                return None
            self._machetes[library] = split_machete(text)
        return self._machetes[library]

    def _sections_vectors(self, library: str, sections: tuple[str, ...]) -> np.ndarray:
        """Los del machete: una vez por versión, guardados en disco."""
        digest = hashlib.sha256("\n\0".join(sections).encode()).hexdigest()[:16]
        with self._lock:
            known = self._machete_vectors.get(library)
            if known and known[0] == digest:
                return known[1]
            stored = self._cache_dir / f"{library}-{digest}.npy"
            vectors = _read_vectors(stored, len(sections))
            if vectors is None:
                vectors = self._embed_batched(list(sections))
                self._cache_dir.mkdir(parents=True, exist_ok=True)
                # A un temporal y después se reemplaza: un .npy a medio escribir dejaba la
                # biblioteca sin extracto para siempre.
                tmp = stored.with_suffix(".tmp.npy")
                np.save(tmp, vectors)
                swap(tmp, stored)
            self._machete_vectors[library] = (digest, vectors)
            return vectors

    def _forget_vectors(self, library: str) -> None:
        """Otro modelo de embeddings: los vectores guardados ya no sirven."""
        with self._lock:
            self._machete_vectors.pop(library, None)
            for stale in self._cache_dir.glob(f"{library}-*.npy"):
                stale.unlink(missing_ok=True)

    def excerpt(self, library: str, question: str, sections: int = SECTIONS_PER_TURN) -> str | None:
        """Lo que va al turno, o None si hay que usar el machete entero."""
        if library not in TOOL_LIBRARIES or os.environ.get("DAIMON_DOCS_EXCERPT", "1").strip() == "0":
            return None
        # Con el sidecar de embeddings caído, cada turno de herramienta esperaba su timeout.
        if time.monotonic() - self._failed_at < RETRY_AFTER_FAILURE_SECS:
            return None
        try:
            machete = self._machete(library)
            if machete is None or not machete.sections:
                return None
            vectors = self._sections_vectors(library, machete.sections)
            query = self._embed([_QUERY + question])[0]
            if query.shape[0] != vectors.shape[1]:
                self._forget_vectors(library)
                raise ValueError(f"vectores de {vectors.shape[1]} dimensiones y pregunta de {query.shape[0]}")
            query = query / max(float(np.linalg.norm(query)), 1e-9)
            best = sorted(np.argsort(-(vectors @ query))[:sections].tolist())
        except Exception as exc:  # noqa: BLE001 — sin extracto va el machete entero, nunca nada
            self._failed_at = time.monotonic()
            logger.warning("docs: sin extracto de %s, va el machete entero: %s", library, exc)
            return None
        own = [machete.sections[i] for i in best]
        return "\n\n".join(part for part in (machete.title, machete.facts, *own) if part)


def _read_vectors(stored: Path, rows: int) -> np.ndarray | None:
    """Los vectores guardados, o None si faltan, están rotos o no son de este machete."""
    if not stored.is_file():
        return None
    try:
        vectors = np.load(stored)
    except (OSError, ValueError) as exc:
        logger.warning("docs: %s roto, se recalcula: %s", stored.name, exc)
        return None
    return vectors if vectors.ndim == 2 and vectors.shape[0] == rows else None


_singleton: DocsCache | None = None


def get_docs_cache() -> DocsCache:
    global _singleton
    if _singleton is None:
        _singleton = DocsCache()
    return _singleton
