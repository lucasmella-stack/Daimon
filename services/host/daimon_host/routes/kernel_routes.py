"""`/v1/kernel/state` — lo que el panel Cerebro necesita para dibujar el circuito.

El panel ya existe (`components/kernel/BrainCircuit.tsx`) y sabe pintar kernel al
centro + módulos en las puntas. Lo que le faltaba era un backend que conociera
la arquitectura nueva: hasta ahora leía el roster de host-rs, que no distingue
kernel de módulo ni sabe de estados nativos por modelo.

Este endpoint arma `KernelState` desde las fuentes de verdad reales:

  - `corpora/kernel.json`         -> el kernel y sus hechos
  - `spore.toml` de cada módulo   -> los keywords con los que rutea el router,
                                     públicos y los creados desde el panel
  - `kernel-modules.json`         -> cuáles apagó la persona (`enabled`)

Todo va por texto (desde el 5/11 no hay estados KV precompilados): el kernel está
`loaded` porque va al frente de cada turno local, y cada módulo es `missing` (sin
artefacto), que el panel muestra como «por texto». `enabled` es otra cosa: si el
chat puede usarlo o no (ver `kernel_modules`).
"""

from __future__ import annotations

import json
import logging
import random
import re
import time
import unicodedata
from collections.abc import Callable
from pathlib import Path
from typing import Annotated, Any, Literal

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .. import module_draft
from ..api_key import outbound_headers
from ..backends import ChatMessage
from ..chat_pipeline import PERSON_KNOWLEDGE_LEAD
from ..http_client import host_rs_url
from ..kernel_modules import (
    MAX_CONTENT_CHARS,
    MAX_KEYWORD_CHARS,
    MAX_KEYWORDS,
    ModuleError,
    PrefsFileError,
    SporeInfo,
    _name_taken,
    create_module,
    disabled_modules,
    is_removable,
    module_id_for,
    prefs_problem,
    read_spores,
    remove_module,
    removed_modules,
    restore_removed,
    set_module_enabled,
)
from ..local_model import active_provider, local_endpoint

logger = logging.getLogger(__name__)

# Módulos que no son estados KV sino el manual que va en el prompt de un
# agente (ver `agent_modules.py`). Siempre activos; no hay artefacto que falte.
_PROMPT_MODULE_PREFIX = "toolcalling_"


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[4]


def _read_json(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def _corpus_tokens(domain: str) -> int | None:
    """Tokens aproximados del corpus (4 caracteres por token).

    Es una estimación para mostrar magnitud en el panel, no el conteo real: el
    número exacto lo da el tokenizador del modelo cuando lee el corpus.
    """
    p = _repo_root() / "corpora" / f"{domain}_corpus.md"
    if not p.exists():
        return None
    return len(p.read_text(encoding="utf-8")) // 4


def _spores_root() -> Path:
    return _repo_root() / "services" / "host-rs" / "spores"


def _corpus_domains() -> list[str]:
    """Los dominios con corpus propio, sin el kernel."""
    domains = []
    for path in sorted((_repo_root() / "corpora").glob("*_corpus.md")):
        domain = path.stem.removesuffix("_corpus")
        if "kernel" not in domain:
            domains.append(domain)
    return domains


def _module_ids(spores: dict[str, SporeInfo]) -> list[str]:
    """Todos los módulos: los que el chat puede elegir y los que sólo tienen corpus."""
    return sorted(set(spores) | set(_corpus_domains()))


def _reload_host_rs(module_id: str) -> tuple[bool, str | None]:
    """Le pide a host-rs que relea los spores y confirma que tomó el nuevo.

    Un 200 del reload no alcanza: su respuesta sólo trae cuentas, y da 200
    igual si rechazó el `spore.toml` o si host-rs escanea otra carpeta
    (`DAIMON_SPORES_DIR`). Lo que vale es que el id aparezca en su registro.

    Returns:
        (cargado, motivo): `motivo` es `None` sólo si host-rs lo lista.
    """
    base = host_rs_url()
    try:
        reload = httpx.post(f"{base}/v1/spores/reload", headers=outbound_headers(), timeout=5.0)
        reload.raise_for_status()
        listing = httpx.get(f"{base}/v1/spores/registry", headers=outbound_headers(), timeout=5.0)
        listing.raise_for_status()
        registry = listing.json()
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("módulos: host-rs no recargó %s: %r", module_id, exc)
        return False, f"host-rs no lo recargó ({exc.__class__.__name__}); lo toma al reiniciarse"
    listed = registry if isinstance(registry, list) else []
    names = {item.get("name") for item in listed if isinstance(item, dict)}
    if module_id not in names:
        logger.warning("módulos: host-rs recargó pero no lista %s", module_id)
        return False, (
            "host-rs recargó pero no cargó el módulo: puede que lea otra carpeta de "
            "spores (DAIMON_SPORES_DIR) o que haya rechazado el spore.toml"
        )
    return True, None


def _kernel_content(source: dict) -> dict[str, Any] | None:
    """Lo que el kernel sabe siempre, para que el panel lo muestre tal cual.

    Sólo lo que se lee: el `ask` (la pregunta de la prueba) y el `not` (con qué
    no confundirlo) son del bench y del corpus, no de la previsualización.
    """
    sections = []
    for section in source.get("sections", []):
        facts = [
            {"key": f.get("key", ""), "value": f.get("value", ""), "is": f.get("is", "")}
            for f in section.get("facts", [])
            if isinstance(f, dict)
        ]
        if facts:
            sections.append({"title": section.get("title", ""), "facts": facts})
    pointers = []
    for item in source.get("modules", []):
        # En kernel.json cada puntero es `[nombre, para qué sirve]`.
        if isinstance(item, (list, tuple)) and item:
            pointers.append({"id": str(item[0]), "description": str(item[1]) if len(item) > 1 else ""})
        elif isinstance(item, dict) and item.get("key"):
            pointers.append({"id": str(item["key"]), "description": str(item.get("description", ""))})
    if not sections and not pointers:
        return None
    return {"sections": sections, "pointers": pointers}


def _reload_host_rs_without(module_id: str) -> tuple[bool, str | None]:
    """Le pide a host-rs que relea los spores y confirma que ya no lista el borrado."""
    base = host_rs_url()
    try:
        reload = httpx.post(f"{base}/v1/spores/reload", headers=outbound_headers(), timeout=5.0)
        reload.raise_for_status()
        listing = httpx.get(f"{base}/v1/spores/registry", headers=outbound_headers(), timeout=5.0)
        listing.raise_for_status()
        registry = listing.json()
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("módulos: host-rs no recargó tras borrar %s: %r", module_id, exc)
        return False, "host-rs no recargó; lo suelta al reiniciarse"
    names = {item.get("name") for item in registry if isinstance(item, dict)} if isinstance(registry, list) else set()
    return module_id not in names, None


def _normalise(text: str) -> str:
    """Minúsculas, sin tildes y con los espacios colapsados: el acento es ortografía."""
    t = unicodedata.normalize("NFD", text.lower())
    t = "".join(c for c in t if unicodedata.category(c) != "Mn")
    return re.sub(r"\s+", " ", t).strip()


#: La primera vez el modelo lee el kernel entero (~3 mil tokens a ~125 tok/s); después lo reusa.
_CHECK_TIMEOUT_SECS = 120.0


def _ask_with_kernel(question: str) -> tuple[str | None, str | None]:
    """La respuesta del modelo local con el kernel al frente, o None y por qué no."""
    from ..chat_pipeline import _kernel_text, _lead_with_kernel

    kernel = _kernel_text()
    if not kernel:
        return None, "No se encontró el kernel (corpora/kernel_parasitcortex_corpus.md)."
    endpoint = local_endpoint()
    messages = [
        {"role": m.role, "content": m.content}
        for m in _lead_with_kernel([ChatMessage(role="user", content=question)], kernel)
    ]
    try:
        resp = httpx.post(
            endpoint.chat_url,
            json=endpoint.payload(messages=messages, max_tokens=120, temperature=0),
            timeout=_CHECK_TIMEOUT_SECS,
        )
        resp.raise_for_status()
        answer = str(resp.json()["choices"][0]["message"]["content"] or "").strip()
    except Exception as exc:  # noqa: BLE001 — se informa en la respuesta, el panel lo muestra
        logger.warning("kernel/check: el modelo local no contestó: %s", exc)
        return None, "El modelo local no contestó."
    return (answer or None), (None if answer else "El modelo contestó vacío.")


def _answers_the_fact(answer: str, expected: str) -> bool:
    got = _normalise(answer)
    if got.startswith(("no se", "no lo se")):
        return False
    return _normalise(expected) in got


class KernelCheck(BaseModel):
    key: str | None = None


class ModuleToggle(BaseModel):
    enabled: bool


class ModuleCreate(BaseModel):
    name: str = Field(min_length=2, max_length=60)
    keywords: list[Annotated[str, Field(max_length=MAX_KEYWORD_CHARS)]] = Field(
        min_length=1, max_length=MAX_KEYWORDS * 2
    )
    content: str = Field(min_length=1, max_length=MAX_CONTENT_CHARS * 2)
    #: El grupo del panel desde el que se creó; queda en el dominio del módulo.
    theme: str = Field(default="", max_length=20)


class ModuleRequest(BaseModel):
    """De qué quiere el módulo la persona y, si tiene, la documentación de donde sacarlo."""

    description: str = Field(min_length=8, max_length=module_draft.MAX_DESCRIPTION_CHARS)
    source: str = Field(default="", max_length=module_draft.MAX_SOURCE_CHARS)
    #: Quién lo redacta. La nube sólo si la persona la eligió: el pedido y la documentación salen de la máquina.
    writer: Literal["local", "cloud"] = "local"


class DraftQuestion(BaseModel):
    question: str = Field(min_length=1, max_length=300)
    expected: str = Field(min_length=1, max_length=200)


class ModuleDraft(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    keywords: list[Annotated[str, Field(max_length=MAX_KEYWORD_CHARS)]] = Field(max_length=MAX_KEYWORDS * 2)
    content: str = Field(max_length=MAX_CONTENT_CHARS * 2)
    questions: list[DraftQuestion] = Field(default_factory=list, max_length=20)


#: Escribir un manual entero le lleva al modelo local un par de minutos en la GTX 1650.
_WRITE_TIMEOUT_SECS = 240.0


def _write_with_local_model(messages: list[dict[str, str]]) -> str:
    endpoint = local_endpoint()
    payload = endpoint.payload(
        messages=messages,
        max_tokens=2600,
        temperature=0.2,
        response_format={
            "type": "json_schema",
            "json_schema": {"name": "modulo", "strict": True, "schema": module_draft.SCHEMA},
        },
    )
    resp = httpx.post(endpoint.chat_url, json=payload, timeout=_WRITE_TIMEOUT_SECS)
    resp.raise_for_status()
    return str(resp.json()["choices"][0]["message"].get("content") or "")


def _ask_with_module(manual: str, question: str) -> str:
    """La pregunta al modelo local con el manual adelante, con el mismo texto que usa el chat."""
    endpoint = local_endpoint()
    messages = [
        # La misma frase con la que el módulo va a entrar al chat una vez guardado: si no, la
        # prueba probaría otra cosa.
        {"role": "system", "content": f"{PERSON_KNOWLEDGE_LEAD}\n{manual}"},
        {"role": "user", "content": question},
    ]
    resp = httpx.post(
        endpoint.chat_url,
        json=endpoint.payload(messages=messages, max_tokens=160, temperature=0),
        timeout=_CHECK_TIMEOUT_SECS,
    )
    resp.raise_for_status()
    return str(resp.json()["choices"][0]["message"].get("content") or "")


#: Quién redacta: `(mensajes) -> (texto, nombre del modelo)`.
Writer = Callable[[list[dict[str, str]]], tuple[str, str]]


def _tested(draft: module_draft.Draft, ask: module_draft.Ask) -> dict[str, Any]:
    """El borrador con lo que le falta y, si la forma está bien, la prueba con el modelo."""
    spores_root = _spores_root()
    draft = module_draft.with_usable_questions(draft)
    found = module_draft.problems(draft, lambda module_id: _name_taken(spores_root, module_id))
    # Con la forma mal no se gasta el modelo: primero se arregla eso.
    answers = [] if found else module_draft.try_out(draft, ask)
    return {
        "draft": draft.as_dict(),
        "problems": found,
        "answers": answers,
        "passed": module_draft.passes(found, answers),
    }


#: La nube como redactora, si hay una configurada ahora: `() -> (nombre a la vista, redactor) | None`.
CloudWriter = Callable[[], tuple[str, Writer] | None]


def build_router(
    *, writer: Writer | None = None, ask: module_draft.Ask | None = None, cloud_writer: CloudWriter | None = None
) -> APIRouter:
    """
    Args:
        writer: Quién redacta el borrador de un módulo en esta máquina. Por defecto, el modelo local.
        cloud_writer: La nube, para quien la elija en el formulario. Sin esto no se ofrece.
        ask: Quién contesta las preguntas de prueba con el manual adelante. Por defecto, el modelo local.
    """
    router = APIRouter()
    write = writer or (lambda messages: (_write_with_local_model(messages), "el modelo local"))
    answer = ask or _ask_with_module

    @router.post("/v1/kernel/check")
    def check_kernel(req: KernelCheck) -> dict[str, Any]:
        """Le pregunta un hecho al kernel y dice si lo sabe.

        La misma pregunta del bench (`ask`), contestada por el modelo local con el kernel al
        frente, armado igual que en un turno de chat (así reusa el mismo prefijo), y corregida
        contra el valor del hecho. Hasta el 5/11 la contestaba un estado KV precompilado.
        """
        source = _read_json(_repo_root() / "corpora" / "kernel.json")
        facts = [
            f
            for section in source.get("sections", [])
            for f in section.get("facts", [])
            if isinstance(f, dict) and f.get("ask") and f.get("value")
        ]
        if req.key is None:
            if not facts:
                raise HTTPException(status_code=404, detail="El kernel no tiene hechos para probar.")
            fact = random.choice(facts)
        else:
            fact = next((f for f in facts if f.get("key") == req.key), None)
            if fact is None:
                raise HTTPException(status_code=404, detail=f"El kernel no tiene el hecho {req.key}.")
        started = time.monotonic()
        answer, reason = _ask_with_kernel(fact["ask"])
        seconds = round(time.monotonic() - started, 1)
        return {
            "key": fact["key"],
            "question": fact["ask"],
            "expected": fact["value"],
            "answer": answer,
            "ok": answer is not None and _answers_the_fact(answer, fact["value"]),
            "seconds": seconds,
            "reason": reason,
        }

    @router.put("/v1/kernel/modules/{module_id}")
    def toggle_module(module_id: str, req: ModuleToggle) -> dict[str, Any]:
        """Deja o no deja que el chat use un módulo. Se guarda entre reinicios."""
        if module_id not in _module_ids(read_spores(_spores_root())):
            raise HTTPException(status_code=404, detail=f"No existe el módulo {module_id}.")
        if module_id.startswith(_PROMPT_MODULE_PREFIX):
            raise HTTPException(
                status_code=409,
                detail="Es el manual de herramientas de un agente: sin él el agente no sabe usarlas.",
            )
        try:
            disabled = set_module_enabled(module_id, req.enabled)
        except PrefsFileError as exc:
            raise HTTPException(
                status_code=409, detail=f"{exc} Arreglalo o borralo para volver a usar el interruptor."
            ) from exc
        return {"id": module_id, "enabled": module_id not in disabled}

    @router.post("/v1/kernel/modules", status_code=201)
    def create_kernel_module(req: ModuleCreate) -> dict[str, Any]:
        """Crea un módulo de conocimiento y se lo pasa a host-rs sin reiniciar."""
        try:
            path = create_module(_spores_root(), req.name, req.keywords, req.content, req.theme)
        except ModuleError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        module_id = path.parent.name
        reloaded, detail = _reload_host_rs(module_id)
        return {"id": module_id, "reloaded": reloaded, "detail": detail}

    @router.post("/v1/kernel/modules/draft")
    def draft_kernel_module(req: ModuleRequest) -> dict[str, Any]:
        """Redacta un módulo a partir de lo que pide la persona y lo pone a prueba. No guarda nada."""
        chosen = write
        if req.writer == "cloud":
            cloud = cloud_writer() if cloud_writer else None
            if cloud is None:
                raise HTTPException(status_code=409, detail="No hay un modelo de nube configurado.")
            chosen = cloud[1]
        messages = module_draft.writer_messages(req.description, req.source)
        spores_root = _spores_root()
        draft: module_draft.Draft | None = None
        written_by = ""
        problem = "El modelo no pudo redactar el módulo. Probá de nuevo."
        # Si el borrador no cumple la guía, se le devuelve con lo que le falta: un par de vueltas
        # arreglan lo de forma sin que la persona tenga que saber cómo se escribe un módulo.
        for _attempt in range(module_draft.MAX_REVISIONS + 1):
            try:
                raw, written_by = chosen(messages)
            except Exception as exc:  # noqa: BLE001 — el panel lo muestra; no hay nada a medio hacer
                logger.warning("módulos: el modelo no redactó el borrador (%s)", type(exc).__name__)
                break
            try:
                draft = module_draft.parse_draft(raw)
            except module_draft.DraftError as exc:
                problem = str(exc)
                found = [problem]
            else:
                found = module_draft.problems(
                    module_draft.with_usable_questions(draft), lambda module_id: _name_taken(spores_root, module_id)
                )
                if not found:
                    break
                # Al modelo se le dice también qué preguntas no sirvieron, para que las cambie.
                found += [why for q, a in draft.questions for why in module_draft._question_problems(draft, q, a)]
            messages = module_draft.revision_messages(messages, raw, found)
        if draft is None:
            raise HTTPException(status_code=502, detail=problem)
        return {**_tested(draft, answer), "written_by": written_by}

    @router.post("/v1/kernel/modules/check")
    def check_kernel_module(req: ModuleDraft) -> dict[str, Any]:
        """Prueba un borrador (el que redactó el modelo, o lo que la persona le corrigió)."""
        draft = module_draft.Draft(
            name=module_id_for(req.name),
            keywords=[word.strip() for word in req.keywords if word.strip()],
            content=req.content.strip(),
            questions=[(q.question.strip(), q.expected.strip()) for q in req.questions],
        )
        return _tested(draft, answer)

    @router.delete("/v1/kernel/modules/{module_id}")
    def delete_kernel_module(module_id: str) -> dict[str, Any]:
        """Borra un módulo: uno creado se va del disco; uno de fábrica deja de listarse y de usarse."""
        try:
            how = remove_module(_spores_root(), module_id)
        except ModuleError as exc:
            status = 404 if "No existe" in str(exc) else 409
            raise HTTPException(status_code=status, detail=str(exc)) from exc
        except PrefsFileError as exc:
            raise HTTPException(status_code=409, detail=f"{exc} Arreglalo o borralo y probá de nuevo.") from exc
        reloaded = True
        if how == "deleted":
            # host-rs tiene que soltarlo: si no, lo sigue eligiendo hasta reiniciarse.
            reloaded, _ = _reload_host_rs_without(module_id)
        return {"id": module_id, "removed": how, "reloaded": reloaded}

    @router.post("/v1/kernel/modules/restore")
    def restore_kernel_modules() -> dict[str, int]:
        """Devuelve a la lista los módulos de fábrica que se habían borrado."""
        try:
            return {"restored": restore_removed()}
        except PrefsFileError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.get("/v1/kernel/state")
    def kernel_state() -> dict[str, Any]:
        # Desde el 5/11 todo va por texto: el kernel en cada turno local y el módulo que elige
        # el ruteo. Ya no hay estados KV precompilados que mostrar.
        ollama = active_provider() == "ollama"

        # ---- el kernel ----
        source = _read_json(_repo_root() / "corpora" / "kernel.json")
        n_facts = sum(len(s.get("facts", [])) for s in source.get("sections", []))
        kernel: dict[str, Any] | None = None
        if n_facts:
            kernel = {
                "id": "kernel",
                "name": "kernel",
                "domain": "daimon/kernel",
                "role": "kernel",
                "keywords": [],
                # Va al frente de cada turno local (`chat_pipeline._lead_with_kernel`).
                "status": "loaded",
                "sizeBytes": 0,
                "corpusTokens": _corpus_tokens("kernel_parasitcortex"),
                "modelName": None,
                "artifactName": None,
                "extra": {"facts": n_facts, "modulePointers": len(source.get("modules", []))},
            }

        # ---- los módulos ----
        spores = read_spores(_spores_root())
        disabled = disabled_modules()
        removed = removed_modules()
        modules = []
        for domain in _module_ids(spores):
            if domain in removed:
                continue
            spore = spores.get(domain)
            tokens = _corpus_tokens(domain)
            if tokens is None and spore is not None:
                tokens = spore.content_chars // 4
            if domain.startswith(_PROMPT_MODULE_PREFIX):
                agent = domain.removeprefix(_PROMPT_MODULE_PREFIX)
                modules.append(
                    {
                        "id": domain,
                        "name": domain,
                        "domain": domain,
                        "role": "module",
                        "keywords": [],
                        # Va en el system prompt del agente en cada turno: no se
                        # enciende ni se apaga, y "falta artefacto" sería mentira.
                        "status": "loaded",
                        "enabled": True,
                        "sizeBytes": 0,
                        "corpusTokens": tokens,
                        "modelName": None,
                        "artifactName": None,
                        "extra": {"engine": "prompt", "agent": f"{agent}_agent", "origin": "prompt"},
                    }
                )
                continue
            modules.append(
                {
                    "id": domain,
                    "name": domain,
                    "domain": domain,
                    "role": "module",
                    "keywords": spore.keywords if spore else [],
                    # `missing` es «sin estado precompilado»: el panel lo muestra como «por texto».
                    "status": "missing",
                    "enabled": domain not in disabled,
                    "sizeBytes": 0,
                    "corpusTokens": tokens,
                    "modelName": None,
                    "artifactName": None,
                    # Sin spore el chat no puede elegirlo: sólo tiene corpus.
                    "extra": {"origin": spore.origin if spore else "corpus", "path": spore.path if spore else ""},
                    # Los indispensables no se borran; uno que sólo tiene corpus no tiene qué borrar.
                    "removable": spore is not None and is_removable(domain),
                }
            )

        engine = {
            "kind": "text",
            "label": "inyección por texto (Ollama)" if ollama else "inyección por texto",
            # Por texto no hay nada que cargar: el kernel está si el archivo está.
            "online": kernel is not None,
            # Se mantiene la forma para el panel; en modo texto no la muestra (EngineCard).
            "residency": {
                "state": "absent",
                "domain": None,
                "tokens": None,
                "sinceSeconds": None,
                "detail": "El kernel va como texto al frente de cada turno local.",
            },
            "occupiedTokens": _corpus_tokens("kernel_parasitcortex"),
            "contextTokens": None,
            "gpuName": None,
            "metrics": {"restoreSeconds": None},
        }
        return {
            "engine": engine,
            "kernel": kernel,
            "modules": modules,
            "content": _kernel_content(source),
            "loadedAt": None,
            # Cuántos de fábrica están borrados, para ofrecer recuperarlos.
            "removedCount": len(removed & set(spores)),
            # Con el archivo de apagados roto el chat usa todos: el panel lo dice.
            "prefsError": prefs_problem(),
            # El modelo de nube que puede redactar un módulo, si hay uno; el formulario lo ofrece.
            "cloudWriter": (cloud_writer() or (None,))[0] if cloud_writer else None,
        }

    return router
