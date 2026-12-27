"""The project RAG engine: an HTTP client of MonkeyGrab's headless service.

Daimon owns projects, sources and corpus versions; MonkeyGrab owns the
pipeline. This module bridges them: it materializes a corpus version as a
folder of documents with human names, asks the service to index it, and
streams the service's answer back as ``RagEvent``s while recording the
answer and its citations. Nothing degrades: an unreachable service, a
missing GPU or a failed index is reported with its reason.
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx

from .project_rag import (
    ProjectStore,
    RagCapabilities,
    RagError,
    RagEvent,
    RagHealth,
    RagNoResults,
    RagSources,
    RagToken,
)

log = logging.getLogger(__name__)

DEFAULT_SERVICE_URL = "http://127.0.0.1:5050"
DEFAULT_PIN_PATH = Path(__file__).resolve().parents[1] / "monkeygrab.pin"
HEALTH_CACHE_SECONDS = 30.0
ClientFactory = Callable[[], httpx.Client]


def read_pin(path: Path) -> dict[str, str]:
    """Parse ``key=value`` lines; a missing file is an empty pin, not an error."""
    if not path.is_file():
        return {}
    values: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip()
    return values


def index_timeout_secs() -> float:
    """Cuánto se espera a que MonkeyGrab termine de indexar un corpus.

    La respuesta del indexado llega sólo al final, así que este tope es la
    duración total. Con MinerU en CPU (8 GB de VRAM ocupados por el chat) un
    paper con fórmulas tarda ~6 min y 17 PDF pasan de la hora que había fija:
    el host daba por fallido un indexado sano. `DAIMON_MONKEYGRAB_INDEX_TIMEOUT_SECS`
    lo ajusta.
    """
    raw = os.environ.get("DAIMON_MONKEYGRAB_INDEX_TIMEOUT_SECS", "").strip()
    try:
        value = float(raw) if raw else 6 * 3600.0
    except ValueError:
        value = 6 * 3600.0
    return value if value > 0 else 6 * 3600.0


# El `min_chunk_length` de MonkeyGrab (config/chunking.py). No se baja allá con
# `RAG_MIN_CHUNK_LENGTH`: entra en la huella del índice y obligaría a releer todos los proyectos.
MIN_READABLE_CHARS = 150
_SHORT_NOTE = (
    "(Nota de Daimon: este documento es así de breve y está completo; lo de arriba es todo lo "
    "que dice. Esta aclaración no es parte del documento original que subió la persona.)"
)


def _padded_short_text(stored: Path) -> str | None:
    """El texto de un documento muy corto, con una aclaración que lo hace legible.

    MonkeyGrab descarta un texto de menos de 150 caracteres y da por fallada la
    lectura de todo el proyecto. ``None`` si no hace falta: es un PDF, ya
    alcanza, está vacío o no es texto (eso lo informa el lector).
    """
    if stored.suffix.lower() == ".pdf" or stored.stat().st_size > 64 * 1024:
        return None
    try:
        text = stored.read_text(encoding="utf-8-sig")
    except UnicodeDecodeError:
        return None
    # El lector junta los renglones en blanco antes de contar.
    readable = re.sub(r"\n{3,}", "\n\n", text.strip())
    if text.startswith("%PDF") or not readable or len(readable) >= MIN_READABLE_CHARS:
        return None
    return f"{readable}\n\n{_SHORT_NOTE}\n"


def materialize_docs(sources: list[dict[str, Any]], docs_dir: Path) -> dict[str, str]:
    """Symlink (or hard-link, or copy) every source into ``docs_dir`` under its original name.

    A symlink, first: MonkeyGrab keys its MinerU cache on the PDF's resolved
    path, and a symlink resolves to the stored source, whose path never
    changes. A hard link or a copy lives at a new path in every corpus
    version, so each reindex (adding or removing one document) re-extracted
    every PDF from scratch: ~30 minutes for 17 PDFs on CPU.

    MonkeyGrab records the file name as the citation's document, so the
    folder carries human names. A repeated name gets prefixed with its
    source id's first eight characters, plus a counter while it still
    collides (two sources may share both name and id prefix).

    Returns:
        ``{display_name: source_id}``, the manifest the answer path uses to
        map a citation back to its source.
    """
    docs_dir.mkdir(parents=True, exist_ok=True)
    manifest: dict[str, str] = {}
    for source in sources:
        base = source["original_name"]
        name = base
        if name in manifest:
            name = f"{source['id'][:8]}_{base}"
            counter = 2
            while name in manifest:
                name = f"{source['id'][:8]}_{counter}_{base}"
                counter += 1
        target = docs_dir / name
        stored = Path(source["storage_path"]).resolve()
        # Un symlink se crea aunque el fichero falte: sin esta comprobación el
        # fallo aparecía más tarde y lejos, dentro de MonkeyGrab.
        if not stored.is_file():
            raise FileNotFoundError(f"[Errno 2] No such file or directory: '{stored}'")
        padded = _padded_short_text(stored)
        if padded is not None:
            target.write_text(padded, encoding="utf-8")
            manifest[name] = source["id"]
            continue
        try:
            target.symlink_to(stored)
        except OSError:
            try:
                os.link(stored, target)
            except OSError:
                shutil.copy2(stored, target)
        manifest[name] = source["id"]
    return manifest


def _parse_sse_block(event: str, data: list[str]) -> tuple[str, dict[str, Any]]:
    """Parse one SSE block's payload; malformed JSON is an upstream failure.

    ``json.loads`` raises ``JSONDecodeError``, a ``ValueError`` subclass the
    ask route maps to 409 — but garbage from the service is a gateway problem,
    so it surfaces as ``RuntimeError`` (503) with the original detail kept.
    """
    raw = "\n".join(data) or "{}"
    try:
        return event, json.loads(raw)
    except ValueError as exc:
        raise RuntimeError(f"MonkeyGrab stream sent malformed JSON for event {event!r}: {exc}") from exc


def iter_sse(lines: Iterator[str]) -> Iterator[tuple[str, dict[str, Any]]]:
    """Yield ``(event, payload)`` per SSE block of ``event:``/``data:`` lines."""
    event: str | None = None
    data: list[str] = []
    for line in lines:
        if line.startswith("event:"):
            event = line[6:].strip()
        elif line.startswith("data:"):
            data.append(line[5:].strip())
        elif not line.strip():
            if event is not None:
                yield _parse_sse_block(event, data)
            event, data = None, []
    if event is not None:
        yield _parse_sse_block(event, data)


def _normalize_sources(raw: Any) -> list[dict[str, Any]]:
    """Give every citation the shape ``record_answer`` persists.

    A ``done`` block may omit ``pages``/``best_page`` or send them null; they
    default to ``[]``/``0`` here so recording never blows up after tokens were
    already emitted to the caller.
    """
    sources: list[dict[str, Any]] = []
    for entry in raw or []:
        if not isinstance(entry, dict):
            log.warning("ignoring non-dict citation entry: %s", repr(entry)[:200])
            continue
        try:
            best_page = int(entry.get("best_page") or 0)
        except (TypeError, ValueError):
            best_page = 0
        pages = entry.get("pages") or []
        if not isinstance(pages, list):
            try:
                pages = list(pages)
            except TypeError:
                pages = []
        sources.append({"document": entry.get("document", ""), "pages": pages, "best_page": best_page})
    return sources


class MonkeyGrabRagEngine:
    """``RagEngine`` over the headless service (spec §4.2)."""

    def __init__(
        self,
        store: ProjectStore,
        *,
        base_url: str = DEFAULT_SERVICE_URL,
        token: str = "",
        pin_path: Path | None = None,
        client_factory: ClientFactory | None = None,
        synchronous: bool = False,
    ) -> None:
        self.store = store
        self.base_url = base_url.rstrip("/")
        self._token = token
        self._pin_path = pin_path or DEFAULT_PIN_PATH
        self._client_factory = client_factory
        # Tests run the index job inline; the server runs it in a thread.
        self._synchronous = synchronous
        # (timestamp, report) of the last health probe; the service's probe
        # spawns an interpreter and imports torch on every call, and
        # status() polls health() on every request.
        self._health_cache: tuple[float, RagHealth] | None = None

    # ── plumbing ────────────────────────────────────────────────────────

    def _client(self, read_timeout: float = 3600.0) -> httpx.Client:
        if self._client_factory is not None:
            client = self._client_factory()
        else:
            client = httpx.Client(base_url=self.base_url, timeout=httpx.Timeout(read_timeout, connect=5.0))
        if self._token:
            client.headers["Authorization"] = f"Bearer {self._token}"
        return client

    @staticmethod
    def _message(response: httpx.Response) -> str:
        try:
            body = response.json()
        except ValueError:
            return response.text
        return str(body.get("message") or body.get("reason") or body.get("error") or response.text)

    # ── RagEngine ───────────────────────────────────────────────────────

    def capabilities(self) -> RagCapabilities:
        return RagCapabilities(
            profile="monkeygrab",
            formats=("application/pdf", "text/plain", "text/markdown"),
            retrieval="hybrid-bm25-faiss-bge",
            citations=True,
            multimodal=True,
        )

    def health(self, force: bool = False) -> RagHealth:
        """Probe the service, caching the report for ``HEALTH_CACHE_SECONDS``.

        The service's health probe spawns an interpreter and imports torch
        on every call, and ``status()`` calls this on every poll; without a
        cache, one dashboard tab keeps a probe running constantly.

        Args:
            force: bypass the cache and probe the service now.
        """
        now = time.monotonic()
        if not force and self._health_cache is not None:
            cached_at, report = self._health_cache
            if now - cached_at < HEALTH_CACHE_SECONDS:
                return report
        report = self._probe_health()
        self._health_cache = (now, report)
        return report

    def _probe_health(self) -> RagHealth:
        expected = read_pin(self._pin_path).get("commit")
        try:
            with self._client() as client:
                response = client.get("/health")
        except httpx.HTTPError as exc:
            return RagHealth(
                ok=False,
                reason=f"MonkeyGrab service unreachable at {self.base_url}: {exc}",
                commit=None,
                pin_match=None,
                cuda={},
            )
        try:
            body = response.json()
        except ValueError:
            return RagHealth(
                ok=False,
                reason=f"MonkeyGrab /health returned no JSON ({response.status_code})",
                commit=None,
                pin_match=None,
                cuda={},
            )
        commit = body.get("commit")
        pin_match = (commit == expected) if (commit and expected) else None
        return RagHealth(
            ok=bool(body.get("ok")) and response.status_code == 200,
            reason=body.get("reason"),
            commit=commit,
            pin_match=pin_match,
            cuda=body.get("cuda") or {},
        )

    def index(self, project_id: str, tenant_id: str = "personal") -> dict[str, Any]:
        corpus, job = self.store.create_corpus_version(project_id, tenant_id)
        corpus_dir = self.store.corpus_dir(tenant_id, project_id, corpus["id"])
        try:
            sources = self.store.active_sources(project_id, tenant_id)
            manifest = materialize_docs(sources, corpus_dir / "docs")
            self.store.set_corpus_manifest(corpus["id"], manifest)
        except Exception as exc:
            # create_corpus_version() already persisted the corpus/job rows; a source
            # missing from disk (or any other materialization failure) must still end
            # the job in "failed", or it is stuck at "queued" forever.
            log.error("materializing corpus %s of project %s failed: %s", corpus["id"], project_id, exc)
            self.store.fail_corpus(corpus["id"], job["id"], error=str(exc))
            return self.store.get_ingestion_job(project_id, job["id"], tenant_id)
        source_ids = [source["id"] for source in sources]
        if self._synchronous:
            self._run_index(project_id, tenant_id, corpus["id"], job["id"], corpus_dir, source_ids)
        else:
            threading.Thread(
                target=self._run_index,
                args=(project_id, tenant_id, corpus["id"], job["id"], corpus_dir, source_ids),
                name=f"rag-index-{corpus['id']}",
                daemon=True,
            ).start()
        return self.store.get_ingestion_job(project_id, job["id"], tenant_id)

    def _run_index(
        self,
        project_id: str,
        tenant_id: str,
        corpus_id: str,
        job_id: str,
        corpus_dir: Path,
        source_ids: list[str],
    ) -> None:
        try:
            self.store.mark_job_running(job_id)
            with self._client(read_timeout=index_timeout_secs()) as client:
                response = client.post(
                    f"/stores/{corpus_id}/index",
                    json={"docs_folder": str(corpus_dir / "docs"), "data_dir": str(corpus_dir)},
                )
            if response.status_code != 200:
                raise RuntimeError(self._message(response))
            chunks = int(response.json().get("chunks_indexed", 0))
        except Exception as exc:
            log.error("indexing corpus %s of project %s failed: %s", corpus_id, project_id, exc)
            self.store.fail_corpus(corpus_id, job_id, error=str(exc))
            return
        self.store.complete_corpus(corpus_id, job_id, chunk_count=chunks, source_ids=source_ids)

    def status(self, project_id: str, tenant_id: str = "personal") -> dict[str, Any]:
        status = self.store.rag_status(project_id, tenant_id)
        status["capabilities"] = self.capabilities().__dict__
        status["health"] = self.health().to_dict()
        return status

    def answer(
        self,
        project_id: str,
        question: str,
        tenant_id: str = "personal",
        model: str | None = None,
        conversation_id: str | None = None,
    ) -> Iterator[RagEvent]:
        question = question.strip()
        if not question:
            raise ValueError("question is required")
        corpus = self.store.latest_completed_corpus(project_id, tenant_id)
        if corpus is None:
            raise ValueError("project has no completed corpus version")
        corpus_dir = self.store.corpus_dir(tenant_id, project_id, corpus["id"])
        payload = {
            "message": question,
            "docs_folder": str(corpus_dir / "docs"),
            "data_dir": str(corpus_dir),
            "stream": True,
        }
        # El modelo que la persona eligió en Proyectos. Se pide por el proxy
        # OpenAI de Daimon (/v1/models), que es quien sabe llegar al modelo
        # local y a la nube; sin él, MonkeyGrab usa el rol `rag` de su config.
        if model:
            payload["model"] = model
            payload["backend"] = "openai"
        try:
            yield from self._stream_answer(project_id, tenant_id, corpus, question, payload, conversation_id)
        except httpx.HTTPError as exc:
            raise RuntimeError(f"MonkeyGrab service unreachable at {self.base_url}: {exc}") from exc

    def _stream_answer(
        self,
        project_id: str,
        tenant_id: str,
        corpus: dict[str, Any],
        question: str,
        payload: dict[str, Any],
        conversation_id: str | None = None,
    ) -> Iterator[RagEvent]:
        with self._client() as client, client.stream("POST", f"/stores/{corpus['id']}/rag", json=payload) as response:
            if response.status_code == 400:
                response.read()
                raise ValueError("question too short")
            if response.status_code != 200:
                response.read()
                raise RuntimeError(self._message(response))
            if not response.headers.get("content-type", "").startswith("text/event-stream"):
                response.read()
                try:
                    body = response.json()
                except ValueError as exc:
                    raise RuntimeError(
                        f"MonkeyGrab answer returned malformed JSON ({response.status_code}): {exc}"
                    ) from exc
                if body.get("error") == "no_results":
                    yield RagNoResults()
                    return
                raise RuntimeError(self._message(response))
            text: list[str] = []
            finished = False
            for event, data in iter_sse(response.iter_lines()):
                if event == "token":
                    token = str(data.get("token", ""))
                    text.append(token)
                    yield RagToken(token)
                elif event == "done":
                    if finished:
                        # A second terminal event (done after done/error): the
                        # answer is already recorded and emitted, so ignore it
                        # instead of recording a duplicate answer or turning a
                        # success into an error frame.
                        continue
                    finished = True
                    model = str((data.get("metrics") or {}).get("generation", {}).get("model") or "monkeygrab")
                    record = self.store.record_answer(
                        project_id,
                        tenant_id,
                        corpus["id"],
                        question=question,
                        answer="".join(text),
                        model=model,
                        sources=_normalize_sources(data.get("sources")),
                        conversation_id=conversation_id,
                    )
                    yield RagSources(answer_id=record["id"], model=model, sources=record["citations"])
                elif event == "error":
                    finished = True
                    yield RagError(str(data.get("error") or "generation failed"))
            if not finished:
                yield RagError("stream ended without done")
