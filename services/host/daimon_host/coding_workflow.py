"""Idempotent, Git-isolated entry point for durable coding-team runs."""

from __future__ import annotations

import hashlib
import logging
import os
import shutil
import threading
import time
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, field_validator, model_validator

from .agent_context import AgentContextStore
from .agent_kernel import AgentKernelStore, ArtifactCreate, RunCreate, SessionCreate, equipo
from .agent_kernel.presets import accepted_objective
from .agent_runtime import claude_connectors
from .agent_runtime.cli_catalog import CLI_MODEL
from .agents.endpoints import is_local_ref
from .git_workflow import (
    GitWorkflowError,
    WorktreeInfo,
    apply_to_checkout,
    commit_or_reuse_worktree,
    create_worktree,
    ensure_repository,
    is_dead_copy,
    merge_ff_only,
    release_unowned_worktree,
    remove_worktree,
    worktree_diff,
    worktree_status,
    worktree_untouched,
    write_thread_file,
)
from .model_tags import DEFAULT_TEAM_TAG, LEGACY_TAGS, ModelTag, resolve_tag
from .paths import DAIMON_ROOT, DAIMON_RUNTIME
from .provider_connections import ProviderConnectionStore
from .work_folders import is_personal_folder, named_folder, personal_dirs

logger = logging.getLogger(__name__)

ARQUITECTO_TAG: ModelTag = "arquitecto"
PEON_TAG: ModelTag = "peon"


class ForkSeed(BaseModel):
    """De dónde viene una sesión bifurcada: lo que se pidió y lo que se contestó en la otra."""

    objective: str = Field(default="", max_length=4_000)
    answer: str = Field(min_length=1, max_length=40_000)


class CodingContinue(BaseModel):
    """Seguir una sesión de Código desde el teléfono: el pedido y, si se eligieron, modo y modelo.

    Lo que no se manda sale de la última corrida (ver `continue_session`). La caja del teléfono es la
    del escritorio: modo, modelo o Equipo, y adjuntos.
    """

    objective: str = Field(min_length=1, max_length=20_000)
    # La de quien pide: un reintento del mismo pedido (un corte, un doble toque) no arma otra corrida.
    # Corta: el host le antepone la sesión y el total no puede pasar de 200.
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=120)
    run_mode: Literal["auto", "manual", "plan", "ask"] | None = None
    # Una sola fuente de modelo, como en `CodingRunCreate`: referencia, etiqueta o el Equipo.
    model_ref: str | None = Field(default=None, min_length=1, max_length=280)
    model_tag: ModelTag | None = None
    team: bool | None = None
    attachment_ids: list[str] = Field(default_factory=list, max_length=10)

    @model_validator(mode="after")
    def check_one_model_source(self) -> CodingContinue:
        """Dos fuentes de modelo a la vez se rechazan: ignorar una sería silencioso."""
        if sum((self.model_ref is not None, self.model_tag is not None, bool(self.team))) > 1:
            raise ValueError("Elegí un modelo, una etiqueta o el Equipo, no varios.")
        return self


class CodingPhoneStart(BaseModel):
    """Una sesión de Código nueva pedida desde el teléfono (tanda 5e).

    Sólo en una carpeta donde ya hubo una sesión de Código desde la PC: el teléfono elige entre los
    repos que conoce, nunca escribe una ruta. Lo demás, como la caja de Código (modo, un modelo o el
    Equipo, adjuntos).
    """

    objective: str = Field(min_length=1, max_length=20_000)
    workspace: str = Field(min_length=1, max_length=2_000)
    idempotency_key: str = Field(min_length=8, max_length=120)
    run_mode: Literal["auto", "manual", "plan", "ask"] | None = None
    model_ref: str | None = Field(default=None, min_length=1, max_length=280)
    model_tag: ModelTag | None = None
    team: bool | None = None
    attachment_ids: list[str] = Field(default_factory=list, max_length=10)

    @model_validator(mode="after")
    def check_one_model_source(self) -> CodingPhoneStart:
        """Dos fuentes de modelo a la vez se rechazan: ignorar una sería silencioso."""
        if sum((self.model_ref is not None, self.model_tag is not None, bool(self.team))) > 1:
            raise ValueError("Elegí un modelo, una etiqueta o el Equipo, no varios.")
        return self


class CodingRunCreate(BaseModel):
    objective: str = Field(min_length=1, max_length=20_000)
    workspace: str = Field(max_length=2_000)
    writer_agent: Literal["native-coder", "codex", "claude-code", "antigravity", "opencode-qwen", "code"] = (
        "native-coder"
    )
    # El modelo del programa que escribe, cuando el escritor es un CLI con suscripción que deja
    # elegirlo (Claude Code: `opus`, `sonnet`…). Sin esto corre con el que el programa tenga por
    # defecto. No es una fuente de modelo de Daimon: `model_ref`/`model_tag` siguen aparte.
    writer_model: str | None = Field(default=None, pattern=CLI_MODEL.pattern)
    # El esfuerzo del programa que escribe (`--effort` de Claude Code). Uno que el programa no
    # tiene no se le pasa (`cli_catalog`).
    writer_effort: str | None = Field(default=None, pattern=r"^[a-z]{2,12}$")
    # El esfuerzo de razonamiento del modelo de Daimon elegido (`reasoning_variants`), como en el
    # chat. Hasta el 30/11 el selector del Editor lo guardaba y el pedido no lo llevaba.
    reasoning_variant: str | None = Field(default=None, max_length=20)
    # Dos formas de pedir el modelo, excluyentes:
    #  - `model_ref`: la persona eligió un modelo concreto en el editor
    #    (`local`, `cloud`, `connection:<id>` o `connection:<id>/<modelo>`;
    #    ver `daimon_host.agents.endpoints.resolve_agent_endpoint`). Manda
    #    sobre cualquier etiqueta.
    #  - `model_tag`: una etiqueta (Arquitecto o Peón). El host la
    #    resuelve al crear la corrida contra el registro de conexiones; sin
    #    destino, la corrida no se crea y el motivo vuelve en el 409.
    # Sin ninguno de los dos, la corrida resuelve por la etiqueta por
    # defecto del equipo entero (`DEFAULT_TEAM_TAG`).
    # `min_length=1`: sin él, `""` no es `None`, le gana a la etiqueta y después
    # resuelve al local (`endpoints.py` trata `""` y `"local"` igual). Sería una
    # misma cadena diciendo "no elegí nada" y "elegí el local" a la vez.
    model_ref: str | None = Field(default=None, min_length=1, max_length=280)
    model_tag: ModelTag | None = None
    # El Equipo (`agent_kernel/equipo.py`): el Arquitecto escribe la spec y
    # revisa cada micro-tarea, el Peón las hace. Cada uno con el modelo de su
    # etiqueta; por eso no se combina con `model_ref` ni `model_tag`.
    team: bool = False
    timeout_seconds: int = Field(default=1_200, ge=30, le=7_200)
    max_tokens: int = Field(default=4_096, ge=256, le=16_384)
    # El techo real lo pone el agente (`model_agents._max_steps`: 60, o lo que diga
    # DAIMON_AGENT_MAX_STEPS_CAP). Con `le=60` acá, subir ese techo para medir no servía:
    # el pedido se rechazaba antes de llegar (/optimus, 11/11). Acá sólo se frena lo absurdo.
    max_steps: int = Field(default=24, ge=4, le=200)
    qwen_review: bool = False
    # La vía corta (programar, revisar y cerrar, sin investigador ni planificador). Sin pedirla
    # (None) va sola con el programador nativo y el modelo local: medido el 13/11, el investigador
    # se llevaba 13 de los 16 minutos de un arreglo de una línea, y el banco que mide a Mellum corre
    # al programador solo. True o False la fuerza en cualquiera de los dos sentidos, salvo en Plan,
    # Consulta, el Equipo o un escritor por CLI, que van siempre por la larga (`_short_path`).
    short: bool | None = None
    # Cómo corre (sin él, el pedido de siempre: un permiso
    # para escribir antes de implementar):
    #  - auto: implementa sin preguntar.
    #  - manual: pregunta antes de cada escritura o comando. Sólo el agente
    #    nativo puede frenar a mitad de camino, así que se usa ése.
    #  - plan: un planificador lee el repo y nada se toca hasta aprobar el plan.
    run_mode: Literal["auto", "manual", "plan", "ask", "talk", "selector"] | None = None
    # Seguir en una sesión de código que ya existe:
    # la corrida nueva trabaja sobre la misma copia (con los cambios de los pedidos anteriores) y
    # recibe lo que se pidió y contestó antes. Si esa copia ya no está (se integró o se descartó) o
    # la carpeta es otra, arranca una sesión nueva. Antes cada pedido era una sesión aparte y el
    # segundo «reemplazaba» al primero (experimento del 16/11).
    session_id: str | None = Field(default=None, min_length=1, max_length=200)
    # Bifurcar una respuesta: la sesión nueva arranca sabiendo qué se pidió y qué se
    # contestó en la otra. Sólo vale para una sesión que nace: una que sigue ya tiene su historia.
    fork_from: ForkSeed | None = None
    # «dale», «ok», «sí» después de una respuesta: la persona acepta lo que el agente
    # propuso recién y la corrida lo hace. Sólo vale si la sesión sigue y hay algo antes; si no,
    # se contesta como a un saludo.
    accepts_previous: bool = False
    opencode_qwen_model: str = Field(default="alibaba-token-plan/qwen3.7-max", min_length=3, max_length=240)
    tenant_id: str = "personal"
    idempotency_key: str = Field(min_length=8, max_length=200)
    attachment_ids: list[str] = Field(default_factory=list, max_length=10)

    @field_validator("model_tag", mode="before")
    @classmethod
    def _legacy_tag(cls, value: object) -> object:
        # Un cliente viejo todavía puede mandar "sensei": se lee como el Peón.
        if isinstance(value, str) and value in LEGACY_TAGS:
            return LEGACY_TAGS[value]
        return value

    @model_validator(mode="after")
    def check_one_model_source(self) -> CodingRunCreate:
        """Etiqueta y referencia juntas se rechazan: ignorar una sería silencioso."""
        if self.model_tag is not None and self.model_ref is not None:
            raise ValueError("elegí model_tag o model_ref, no los dos")
        if self.team and (self.model_tag is not None or self.model_ref is not None):
            raise ValueError("el Equipo usa los modelos de Arquitecto y Peón: no mandes model_ref ni model_tag")
        return self


class CodingFinishRequest(BaseModel):
    expected_diff_checksum: str = Field(min_length=64, max_length=64)
    message: str = Field(min_length=1, max_length=500)
    cleanup: bool = True
    idempotency_key: str = Field(min_length=8, max_length=200)


class CodingCleanupRequest(BaseModel):
    idempotency_key: str = Field(min_length=8, max_length=200)
    discard_changes: bool = False


def external_roots_from_env() -> tuple[Path, ...]:
    """Roots outside the Daimon install where Work-mode repos may live.

    Reads `DAIMON_EXTERNAL_ROOTS` (absolute paths, separated like `PATH`); defaults
    to the user's HOME when unset or blank. A non-absolute entry is dropped
    rather than trusted, since a relative path here would mean "anywhere" —
    the whole point of the allowlist is a hard boundary, not a suggestion.
    If every entry gets dropped this way, falls back to HOME rather than
    allowing nothing (a foot-gun for a mistyped env var).
    """
    raw = os.environ.get("DAIMON_EXTERNAL_ROOTS", "").strip()
    if not raw:
        return (Path.home(),)
    stripped = (part.strip() for part in raw.split(os.pathsep))
    roots = tuple(Path(part) for part in stripped if part and Path(part).is_absolute())
    return roots or (Path.home(),)


class CodingWorkflowService:
    """Create one safe worktree/session/run for a coding intent.

    The process-local lock closes the only race relevant to the embedded
    Workbench deployment. The request key is also persisted in session/run
    idempotency records so an HTTP retry returns the original workflow.
    """

    def __init__(
        self,
        store: AgentKernelStore,
        *,
        workspace_root: Path = DAIMON_ROOT,
        runtime_root: Path = DAIMON_RUNTIME / "worktrees",
        is_run_inflight: Callable[[str], bool] | None = None,
        context_store: AgentContextStore | None = None,
        external_roots: tuple[Path, ...] = (Path.home(),),
        provider_connections: ProviderConnectionStore | None = None,
        personal_folders: frozenset[Path] | None = None,
    ) -> None:
        self.store = store
        self.workspace_root = workspace_root.resolve()
        self.runtime_root = runtime_root.resolve()
        # De acá salen los destinos de las etiquetas. None cuando el perfil no
        # monta registro de conexiones: entonces una etiqueta (explícita o la
        # por defecto del equipo) no se puede resolver y se dice.
        self.provider_connections = provider_connections
        #: Quién interpreta un pedido del selector (`choose_models.Ask`); None = el modelo local.
        self.selector_ask = None
        # Modo Work del chat: una carpeta del usuario fuera de la instalación,
        # sólo debajo de estas raíces (su HOME por defecto). Si no es git se
        # inicializa; el equipo trabaja sobre una instantánea y al final sus
        # cambios se aplican al árbol de la persona sin confirmar ("apply").
        # Un repo interno (bajo workspace_root) sigue con checkout limpio
        # obligatorio y merge ff-only ("merge").
        self.external_roots = tuple(root.resolve() for root in external_roots)
        # Salvo las carpetas personales (Descargas, Documentos, fotos…): ésas no se vuelven repo ni
        # se copian; quien contesta las lee en el lugar y sólo lee (`work_folders`).
        self.personal_folders = personal_folders if personal_folders is not None else personal_dirs()
        self.is_run_inflight = is_run_inflight or (lambda _run_id: False)
        self.context_store = context_store or AgentContextStore()
        if not self.runtime_root.is_relative_to(self.workspace_root):
            raise ValueError("coding worktrees must live inside the Daimon workspace")
        self._lock = threading.RLock()

    def _is_external(self, resolved: Path) -> bool:
        return any(resolved.is_relative_to(root) for root in self.external_roots)

    def _resolve_workspace(self, raw: str) -> Path:
        relative = Path(raw.strip() or ".")
        if relative.is_absolute():
            return self._resolve_external(relative)
        resolved = (self.workspace_root / relative).resolve()
        if not resolved.is_relative_to(self.workspace_root):
            raise GitWorkflowError("El workspace queda fuera de la instalación de Daimon.")
        return resolved

    def _resolve_external(self, absolute: Path) -> Path:
        """Validate a Work-mode folder: under an allowed root and existing.

        Git is not required here: ``start`` calls ``ensure_repository`` on it,
        which initializes a plain folder (or leaves a real repo untouched).
        """
        resolved = absolute.resolve()
        if resolved.is_relative_to(self.workspace_root):
            return resolved
        if not self._is_external(resolved):
            raise GitWorkflowError("La carpeta queda fuera de las raíces permitidas (tu carpeta personal).")
        if not resolved.is_dir():
            raise GitWorkflowError(f"La carpeta no existe: {resolved}")
        return resolved

    def connector_folder(self, workspace: str) -> Path | None:
        """La carpeta donde buscar los conectores de Claude; sin una que sirva, sólo los de la persona."""
        try:
            return self._resolve_workspace(workspace)
        except GitWorkflowError as exc:
            logger.info("conectores de Claude: sólo los de la persona (%s)", exc)
            return None

    def _is_external_source(self, source: Path) -> bool:
        return not source.resolve().is_relative_to(self.workspace_root)

    def reads_in_place(self, source: Path) -> bool:
        """¿Es una carpeta personal, que se lee donde está en vez de volverse repo y copiarse?"""
        return self._is_external_source(source) and is_personal_folder(source, self.personal_folders)

    def work_folder(self, workspace: str, text: str | None = None) -> dict[str, object]:
        """Lo que la pantalla necesita saber de una carpeta antes de mandar el pedido.

        Con el texto del pedido dice también si nombra otra carpeta de la persona (`named`): ahí va
        el pedido, no a la elegida. Una que no se puede usar no se nombra.
        """
        source = self._resolve_workspace(workspace)
        answer: dict[str, object] = {"workspace": workspace, "personal": self.reads_in_place(source)}
        if text is not None:
            found = named_folder(text, self.personal_folders)
            try:
                named = self._resolve_workspace(str(found)) if found else None
            except GitWorkflowError:
                named = None
            answer["named"] = str(named) if named and named != source else None
        return answer

    @staticmethod
    def _integration(git: dict) -> str:
        # Metadatos anteriores a este campo son de repos internos: merge.
        return str(git.get("integration") or "merge")

    def _relative(self, path: str | Path) -> str:
        resolved = Path(path).resolve()
        try:
            return resolved.relative_to(self.workspace_root).as_posix()
        except ValueError as exc:
            # Un repo externo (modo Work) se guarda absoluto: no hay forma relativa.
            if self._is_external(resolved):
                return str(resolved)
            raise GitWorkflowError("El repositorio Git debe estar dentro de la instalación de Daimon.") from exc

    def _existing(self, request: CodingRunCreate) -> dict | None:
        for session in self.store.list_sessions(request.tenant_id):
            metadata = session.get("metadata") or {}
            if metadata.get("workflow_idempotency_key") != request.idempotency_key:
                continue
            runs = self.store.list_runs(session["id"])
            if not runs:
                return {"session": session, "run": None, "workflow": metadata["git"]}
            return {"session": session, "run": runs[0], "workflow": metadata["git"]}
        return None

    def _continuation(self, request: CodingRunCreate) -> tuple[dict, dict, list[dict] | dict] | None:
        """La sesión de código a la que sigue el pedido, su copia y lo que ya se pidió en ella.

        `None` (sesión nueva) si no se pidió seguir o si la carpeta es otra. Si la copia ya no está
        (se integró), la sesión sigue con una copia nueva.
        Si es el reintento de un pedido que ya armó su corrida, el tercer elemento es esa corrida.
        Una sesión que todavía trabaja no se sigue: dos corridas sobre la misma copia se pisan.
        """
        if not request.session_id:
            return None
        session = self.store.get_session(request.session_id)
        if session is None or session["tenant_id"] != request.tenant_id:
            raise KeyError("session not found")
        metadata = session.get("metadata") or {}
        git = metadata.get("git")
        if metadata.get("workflow") != "coding-team-v1" or not isinstance(git, dict):
            return None
        if metadata.get("source_workspace") != request.workspace:
            return None
        runs = self.store.list_runs(session["id"])
        # El reintento del mismo pedido (misma clave) devuelve la corrida que ya armó.
        retried = next(
            (run for run in runs if (run.get("policy") or {}).get("request_key") == request.idempotency_key), None
        )
        if retried is not None:
            return session, dict(git), retried
        if any(run["status"] not in _FINISHED_RUN for run in runs):
            raise ValueError("Esa sesión todavía está trabajando: esperá a que termine o detenela.")
        if git.get("read_in_place"):
            # Sin copia: cada pedido lee la carpeta tal como está.
            return session, dict(git), _previous_turns(runs)
        worktree = Path(str(git.get("worktree") or ""))
        if not worktree.is_absolute():
            worktree = self.workspace_root / worktree
        # Una sesión de antes del 8/12 en una carpeta personal tiene copia: el pedido nuevo ya no
        # trabaja en ella, lee la carpeta. La copia vieja queda sin dueño y `drop_leftovers` la
        # borra al arrancar si no guarda trabajo.
        if not worktree.is_dir() or self.reads_in_place(self._resolve_workspace(request.workspace)):
            # La copia ya se integró (o se descartó): la sesión sigue con una copia nueva de la
            # carpeta. Antes arrancaba otra sesión y
            # el hilo desaparecía de la pantalla (prueba en la app del 17/11).
            info, fresh = self._cut_worktree(request)
            try:
                session = self.store.set_session_git(session["id"], fresh)
            except Exception:
                if info is not None:
                    remove_worktree(Path(info.source_root), Path(info.worktree), info.branch, force=True)
                raise
            return session, fresh, _previous_turns(runs)
        return session, dict(git), _previous_turns(runs)

    def _cut_worktree(self, request: CodingRunCreate) -> tuple[WorktreeInfo | None, dict[str, object]]:
        """Una copia nueva de la carpeta del pedido, y su metadata tal como la guarda la sesión.

        Una carpeta personal no se copia ni se vuelve repo: la metadata dice que se lee en el lugar
        (`read_in_place`) y no hay copia (`None`).
        """
        source = self._resolve_workspace(request.workspace)
        if self.reads_in_place(source):
            return None, {
                "read_in_place": True,
                "integration": "read",
                "source_root": self._relative(source),
                "initialized_repo": False,
            }
        external = self._is_external_source(source)
        initialized = ensure_repository(source) if external else False
        info = create_worktree(source, self.runtime_root, request.objective, from_snapshot=external)
        git_metadata: dict[str, object] = dict(info.as_dict())
        for key in ("source_root", "worktree"):
            git_metadata[key] = self._relative(str(git_metadata[key]))
        git_metadata["integration"] = "apply" if external else "merge"
        git_metadata["initialized_repo"] = initialized
        return info, git_metadata

    def _resolve_model(self, request: CodingRunCreate) -> tuple[str, ModelTag | None]:
        """El (`model_ref`, `model_tag`) con el que nace la corrida.

        Un `model_ref` explícito manda: la persona eligió un modelo concreto
        en el editor y eso gana sobre cualquier etiqueta. Sin él, la corrida
        se resuelve por etiqueta — la que pidieron, o si no pidieron ninguna,
        la etiqueta por defecto del equipo entero (`DEFAULT_TEAM_TAG`: una
        feature completa es trabajo intermedio, ni una micro-tarea ni una
        spec). Nunca elige `local` por su cuenta: sin registro de conexiones
        o sin destino, error.

        Returns:
            El `model_ref` resuelto y la etiqueta que lo produjo (`None`
            cuando vino un `model_ref` explícito, para que la política no
            mienta sobre el origen).

        Raises:
            ValueError: Sin registro de conexiones, etiqueta sin destino
                (`TagUnassignedError`, con el nombre de la etiqueta) o
                etiqueta desconocida.
        """
        if request.model_ref is not None:
            return request.model_ref, None
        tag = request.model_tag or DEFAULT_TEAM_TAG
        if request.team:
            # La corrida nace con el modelo del Arquitecto; el del Peón va aparte.
            tag = ARQUITECTO_TAG
        if self.provider_connections is None:
            raise ValueError("este perfil no tiene registro de conexiones: no se puede resolver la etiqueta")
        return resolve_tag(self.provider_connections.tag_targets(), tag), tag

    def _resolve_tag_ref(self, tag: ModelTag) -> str:
        """El `model_ref` de una etiqueta; sin destino, el mismo error con motivo."""
        if self.provider_connections is None:
            raise ValueError("este perfil no tiene registro de conexiones: no se puede resolver la etiqueta")
        return resolve_tag(self.provider_connections.tag_targets(), tag)

    def continue_session(
        self,
        session_id: str,
        objective: str,
        *,
        tenant_id: str = "personal",
        idempotency_key: str | None = None,
        choice: CodingContinue | None = None,
    ) -> dict:
        """Sigue una sesión de Código con un pedido nuevo, como la corrida anterior.

        Es lo que usa el teléfono: no sabe con qué repo, agente,
        modo ni modelo se armó la sesión, así que se repite lo de su última corrida. Del modelo va la
        etiqueta si la hubo (se vuelve a resolver) y si no, la referencia: las dos juntas se rechazan.
        Si era del Equipo, ninguna de las dos: el Equipo usa las de Arquitecto y Peón.

        **Auto no se hereda.** En Auto lo que escribe no pide permiso (`worker._pending_gate`): heredado
        sin que nadie lo vea, el teléfono saltearía la aprobación. Sin modo, lo que escribe vuelve a
        pedirla en la PC. Elegido a la vista en la caja del teléfono, sí.

        `choice` trae lo que la persona eligió en esa caja: modo, modelo (o Equipo) y adjuntos. Lo que
        no trae sale de la última corrida, como antes.

        Raises:
            KeyError: La sesión no existe.
            ValueError: No es de Código, o todavía está trabajando (eso lo dice `start`).
        """
        session = self.store.get_session(session_id)
        if session is None or session["tenant_id"] != tenant_id:
            raise KeyError("session not found")
        metadata = session.get("metadata") or {}
        workspace = metadata.get("source_workspace")
        if metadata.get("workflow") != "coding-team-v1" or not isinstance(workspace, str):
            raise ValueError("Esa sesión no es de Código.")
        runs = sorted(self.store.list_runs(session_id), key=lambda run: str(run.get("created_at") or ""))
        last = (runs[-1].get("policy") or {}) if runs else {}
        team = bool(last.get("team"))
        tag = last.get("model_tag") if not team else None
        ref = last.get("model_ref") if not team and tag is None else None
        mode = last.get("run_mode")
        # «talk» lo pone el host a un «dale» sin nada antes; «auto», ver arriba. «selector» lo decide
        # el host por pedido: heredado, el pedido siguiente lo contestaba la herramienta (optimus 16/12).
        if mode in ("talk", "auto", "selector"):
            mode = None
        if choice is not None:
            if choice.run_mode is not None:
                mode = choice.run_mode
            if choice.model_ref is not None or choice.model_tag is not None or choice.team is not None:
                team = bool(choice.team)
                tag = choice.model_tag
                ref = choice.model_ref
        request = CodingRunCreate(
            objective=objective,
            workspace=workspace,
            writer_agent=last.get("writer_agent_requested") or last.get("writer_agent") or "native-coder",
            writer_model=last.get("writer_model") or None,
            writer_effort=last.get("writer_effort") or None,
            reasoning_variant=last.get("reasoning_variant") or None,
            model_ref=ref or None,
            model_tag=tag,
            team=team,
            run_mode=mode,
            session_id=session_id,
            tenant_id=tenant_id,
            attachment_ids=list(choice.attachment_ids) if choice else [],
            # Con la sesión adelante: `_existing` busca la clave en todas las sesiones, y una que eligió
            # el teléfono no puede devolver la corrida de otra.
            idempotency_key=f"continue-{session_id}-{idempotency_key or uuid.uuid4().hex}",
        )
        return self.start(request)

    def session_copy(self, session_id: str, tenant_id: str = "personal") -> Path:
        """La copia de trabajo de una sesión de Código, para los paneles del teléfono (§7 ter).

        Raises:
            KeyError: La sesión no existe (o es de otra cuenta).
            ValueError: No es de Código, o su copia ya no está (se integró o se soltó).
            GitWorkflowError: La copia guardada queda fuera del runtime permitido.
        """
        session = self.store.get_session(session_id)
        if session is None or session["tenant_id"] != tenant_id:
            raise KeyError("session not found")
        metadata = session.get("metadata") or {}
        git = metadata.get("git")
        if metadata.get("workflow") != "coding-team-v1" or not isinstance(git, dict):
            raise ValueError("Esa sesión no es de Código.")
        if git.get("read_in_place"):
            raise ValueError("Esta sesión lee una carpeta personal en el lugar: no tiene copia.")
        worktree = self._worktree_path(git)
        # Sin copia no se cae en otra carpeta: es el error que `worktree_diff` tuvo con el repo de la
        # instalación.
        if not worktree.is_dir():
            raise ValueError("La copia de esta sesión ya no está: se integró o se soltó.")
        return worktree

    def known_workspaces(self, tenant_id: str = "personal") -> list[str]:
        """Las carpetas donde ya hubo una sesión de Código, la usada último primero."""
        seen: dict[str, None] = {}
        for session in self.store.list_sessions(tenant_id):
            metadata = session.get("metadata") or {}
            workspace = metadata.get("source_workspace")
            if metadata.get("workflow") == "coding-team-v1" and isinstance(workspace, str) and workspace:
                seen.setdefault(workspace, None)
        return list(seen)

    def activity(self, tenant_id: str = "personal") -> list[dict]:
        """En qué está la última corrida de cada sesión de Código: para avisar y para el «trabajando».

        Liviano a propósito (sin tareas, resultados ni política): el teléfono lo pide seguido.
        """
        sessions = {
            session["id"]: session
            for session in self.store.list_sessions(tenant_id)
            if (session.get("metadata") or {}).get("workflow") == "coding-team-v1"
            and not (session.get("metadata") or {}).get("archived")
        }
        latest: dict[str, dict] = {}
        for run in self.store.list_run_summaries():
            session_id = run.get("session_id")
            if session_id in sessions and session_id not in latest:
                latest[session_id] = run
        return [
            {
                "session_id": session_id,
                "title": sessions[session_id].get("title") or "",
                "run_id": run["id"],
                "status": run["status"],
                "updated_at": run["updated_at"],
            }
            for session_id, run in latest.items()
        ]

    def start_from_phone(self, request: CodingPhoneStart, *, tenant_id: str = "personal") -> dict:
        """Una sesión nueva desde el teléfono, sólo en un repo que ya se usó desde la PC.

        Raises:
            ValueError: La carpeta no es de ninguna sesión de Código anterior.
        """
        if request.workspace not in self.known_workspaces(tenant_id):
            raise ValueError("Ese repo todavía no se usó desde la PC: la primera sesión se arma en Daimon, en la PC.")
        return self.start(
            CodingRunCreate(
                objective=request.objective,
                workspace=request.workspace,
                model_ref=request.model_ref,
                model_tag=request.model_tag,
                team=bool(request.team),
                run_mode=request.run_mode,
                tenant_id=tenant_id,
                attachment_ids=list(request.attachment_ids),
                # Con su prefijo: la clave del teléfono no puede devolver una corrida armada en la PC.
                idempotency_key=f"telefono-nueva-{request.idempotency_key}",
            )
        )

    def _open_session(self, request: CodingRunCreate) -> tuple[dict, dict[str, object]]:
        """Una sesión nueva con su copia recién cortada. Si la sesión no se crea, la copia se va."""
        self._resolve_workspace(request.workspace)
        attachments = self.context_store.resolve_many(request.attachment_ids, tenant_id=request.tenant_id)
        info, git_metadata = self._cut_worktree(request)
        try:
            session = self.store.create_session(
                SessionCreate(
                    tenant_id=request.tenant_id,
                    title=request.objective[:120],
                    workspace=str(git_metadata["source_root"]),
                    surface="editor",
                    metadata={
                        "workflow": "coding-team-v1",
                        "workflow_idempotency_key": request.idempotency_key,
                        "source_workspace": request.workspace,
                        # De dónde viene una sesión bifurcada: la pantalla lo sigue mostrando
                        # arriba del hilo después del primer pedido.
                        "forked_from": _fork_seed(request),
                        "attachment_ids": request.attachment_ids,
                        "attachments": [
                            {
                                key: value
                                for key, value in attachment.items()
                                if key not in {"data", "path", "tenant_id"}
                            }
                            for attachment in attachments
                        ],
                        "git": git_metadata,
                    },
                    idempotency_key=f"coding-session:{request.idempotency_key}",
                )
            )
        except Exception:
            if info is not None:
                remove_worktree(
                    Path(info.source_root),
                    Path(info.worktree),
                    info.branch,
                    force=True,
                )
            raise
        return session, git_metadata

    def _new_run(
        self,
        request: CodingRunCreate,
        session: dict,
        git_metadata: dict[str, object],
        earlier_turns: list[dict],
        *,
        continued: bool,
        as_team: bool,
        model_ref: str | None,
        model_tag: ModelTag | None,
        peon_ref: str | None,
        selector_plan: dict | None = None,
    ) -> dict:
        """La corrida del pedido: quién escribe, en qué modo y con qué recuerda de la sesión."""
        writer_agent = request.writer_agent
        if request.run_mode == "manual" and writer_agent != "native-coder":
            writer_agent = "native-coder"
        accepting = request.accepts_previous and bool(earlier_turns)
        # Un «dale» sin nada antes no acepta nada: se contesta como a un saludo.
        nothing_to_accept = request.accepts_previous and not accepting
        if nothing_to_accept:
            as_team = False
        thread_file = self._leave_thread(session, git_metadata) if earlier_turns else None
        team_efforts: dict[str, str | None] = {"arquitecto": None, "peon": None}
        if as_team and self.provider_connections is not None:
            team_efforts = self.provider_connections.tag_efforts()
        return self.store.create_run(
            RunCreate(
                session_id=session["id"],
                tenant_id=request.tenant_id,
                objective=request.objective,
                # Una carpeta personal se lee donde está (`read_in_place`); lo demás, en su copia.
                workspace=str(git_metadata.get("worktree") or git_metadata["source_root"]),
                surface="editor",
                mode="team",
                policy={
                    "team_preset": "coding",
                    "writer_agent": writer_agent,
                    "writer_model": request.writer_model if writer_agent == request.writer_agent else None,
                    "writer_effort": request.writer_effort if writer_agent == request.writer_agent else None,
                    # El Equipo razona con el esfuerzo de cada puesto (Cerebro → Modelos); fuera del
                    # Equipo, con el elegido al lado del modelo, que viaja con el pedido.
                    "reasoning_variant": team_efforts["arquitecto"] if as_team else request.reasoning_variant,
                    "peon_reasoning_variant": team_efforts["peon"] if as_team else None,
                    # El hilo entero de la sesión, dentro de la copia: lo lee el modelo que sea.
                    "thread_file": thread_file,
                    # Sin copia: quien contesta lee la carpeta personal en el lugar, sin escribir.
                    "read_in_place": bool(git_metadata.get("read_in_place")),
                    # Lo que pidió la persona si Manual lo cambió: la UI lo dice.
                    "writer_agent_requested": (request.writer_agent if writer_agent != request.writer_agent else None),
                    # El Equipo aprueba la spec una vez: sin modo, es Plan.
                    "run_mode": "talk" if nothing_to_accept else request.run_mode or ("plan" if as_team else None),
                    "accepts_previous": accepting,
                    # Lo que el modelo entendió del pedido del selector: lo aplica la herramienta.
                    "selector_plan": selector_plan if request.run_mode == "selector" else None,
                    "model_ref": model_ref,
                    "model_tag": model_tag,
                    "team": equipo.TEAM if as_team else None,
                    "peon_ref": peon_ref,
                    "timeout_seconds": request.timeout_seconds,
                    "max_tokens": request.max_tokens,
                    "max_steps": request.max_steps,
                    "model_attempts": 2,
                    "qwen_review": request.qwen_review,
                    "short": _short_path(request, writer_agent, model_ref, as_team),
                    # Los pedidos anteriores de la sesión, para quien sigue (prompts.py).
                    "previous_turns": earlier_turns,
                    "forked_from": _fork_seed(request) if not continued else None,
                    "request_key": request.idempotency_key,
                    # Los adjuntos de ESTE pedido cuando sigue una sesión: los del primero viven en la
                    # sesión. Antes los de un pedido siguiente se perdían sin aviso (el agente sólo
                    # leía los de la sesión); el executor ahora junta los dos.
                    "attachment_ids": list(request.attachment_ids) if continued else [],
                    # La copia de ESTA corrida: si la sesión sigue después de integrar, la
                    # sesión pasa a otra copia y el diff de una corrida vieja no la sigue.
                    "git": git_metadata,
                    "opencode_qwen_model": request.opencode_qwen_model,
                },
                # El Equipo nace con una sola tarea, la spec del
                # Arquitecto; lo demás lo agrega el worker. Sin tareas,
                # el store arma el equipo de código del preset.
                tasks=[equipo.spec_task(accepted_objective(request.objective) if accepting else request.objective)]
                if as_team
                else [],
                idempotency_key=f"coding-run:{request.idempotency_key}",
            )
        )

    def _selector_plan(self, objective: str) -> dict | None:
        """Si pide sumar o sacar modelos del selector, lo que pide (`choose_models.interpret_work_request`).

        Fuera del candado: el modelo tarda hasta 12 s en interpretar, y sólo lo paga lo que pasa el filtro.
        """
        if self.provider_connections is None:
            return None
        from .tools.choose_models import interpret_work_request

        return interpret_work_request(self.provider_connections, objective, ask=self.selector_ask)

    def start(self, request: CodingRunCreate) -> dict:
        selector_plan = self._selector_plan(request.objective)
        with self._lock:
            existing = self._existing(request)
            session: dict | None = existing["session"] if existing else None
            run: dict | None = existing["run"] if existing else None
            git_metadata: dict[str, object]

            # La etiqueta se resuelve ANTES de cortar el worktree: si no tiene
            # destino, el equipo no arranca y no deja nada atrás. Una corrida
            # que ya existe conserva el modelo con el que nació.
            model_ref: str | None
            model_tag: ModelTag | None
            peon_ref: str | None = None
            # Una consulta no arma spec ni usa al Peón, aunque el Equipo esté elegido: contesta
            # el modelo del Arquitecto (el de la corrida) leyendo el repo.
            # En una carpeta personal no se trabaja como en un repo: lo que se pida, se busca
            # leyendo, sin equipo ni permiso para escribir. Un saludo sigue siendo un saludo.
            in_place = (
                bool(existing["workflow"].get("read_in_place"))
                if existing
                else self.reads_in_place(self._resolve_workspace(request.workspace))
            )
            if in_place and request.run_mode != "talk":
                request = request.model_copy(update={"run_mode": "ask"})
            if run is None and selector_plan is None and request.run_mode == "selector":
                # «selector» lo pone sólo el host, con el plan del pedido: sin plan no es del selector.
                request = request.model_copy(update={"run_mode": None})
            if run is None and selector_plan is not None:
                # «Agregá muse ember de aimlapi al selector» lo contesta la herramienta, sin modelo ni
                # equipo (16/12): con Daimon-O buscaba cuatro minutos en Descargas y no la elegía.
                request = request.model_copy(update={"run_mode": "selector", "team": False})
            as_team = request.team and request.run_mode not in ("ask", "talk")
            if run is None:
                model_ref, model_tag = self._resolve_model(request)
                if as_team:
                    peon_ref = self._resolve_tag_ref(PEON_TAG)
            else:
                model_ref, model_tag = None, None

            continued = None if existing else self._continuation(request)
            if existing:
                git_metadata = dict(existing["workflow"])
            elif continued:
                # Un adjunto que no existe (o de otro) frena el pedido antes de armar la corrida.
                self.context_store.resolve_many(request.attachment_ids, tenant_id=request.tenant_id)
                session, git_metadata, earlier = continued
                if isinstance(earlier, dict):
                    run = earlier
                    previous_turns: list[dict] = []
                else:
                    previous_turns = earlier
            else:
                session, git_metadata = self._open_session(request)

            assert session is not None
            if run is None:
                run = self._new_run(
                    request,
                    session,
                    git_metadata,
                    previous_turns if continued else [],
                    continued=bool(continued),
                    as_team=as_team,
                    model_ref=model_ref,
                    model_tag=model_tag,
                    peon_ref=peon_ref,
                    selector_plan=selector_plan,
                )
            if run["status"] in {"queued", "paused"}:
                run = self.store.start_run(run["id"])
            return {"session": session, "run": run, "workflow": git_metadata}

    def _leave_thread(self, session: dict, git: dict[str, object]) -> str | None:
        """Escribe en la copia el hilo entero de la sesión; devuelve su ruta, o `None` si no se pudo.

        «si uno cambia de modelo, elija el que elija, que pueda tomar contexto de todo
        ese historial». En el pedido viaja un resumen corto (`_previous_turns`); esto es todo lo
        demás, y no depende de quién contestó antes ni de quién sigue.
        """
        if git.get("read_in_place"):
            # No se escribe nada en la carpeta de la persona: va sólo el resumen.
            return None
        try:
            worktree = self._worktree_path(git)
            return write_thread_file(worktree, _thread_text(self.store.list_runs(session["id"])))
        except (GitWorkflowError, OSError, ValueError) as exc:
            # Sin el archivo el pedido corre igual, con el resumen: no es motivo para frenarlo.
            logger.warning("no se pudo dejar el hilo de la sesión %s en su copia: %s", session.get("id"), exc)
            return None

    def diff(self, run_id: str) -> dict[str, str]:
        _run, git = self._run_git(run_id)
        if git.get("read_in_place"):
            # Se leyó la carpeta personal sin tocarla: no hay nada que mostrar.
            return {"run_id": run_id, "status": "", "diff": "", "checksum": hashlib.sha256(b"").hexdigest()}
        worktree = self._worktree_path(git)
        if not worktree.is_dir():
            # La copia ya se soltó (no había cambiado nada) o se integró: no hay diff que mostrar.
            # Sin esto git subía hasta el repo de la instalación y devolvía SU diff.
            return {"run_id": run_id, "status": "", "diff": "", "checksum": hashlib.sha256(b"").hexdigest()}
        diff = worktree_diff(worktree, str(git["base_commit"]))
        return {
            "run_id": run_id,
            "status": worktree_status(worktree),
            "diff": diff,
            "checksum": hashlib.sha256(diff.encode()).hexdigest(),
        }

    def _run_git(self, run_id: str) -> tuple[dict, dict]:
        run = self.store.snapshot(run_id)
        own = (run.get("policy") or {}).get("git")
        session = self.store.get_session(run["session_id"])
        metadata = session.get("metadata") if session else None
        git = own if isinstance(own, dict) else metadata.get("git") if isinstance(metadata, dict) else None
        if not isinstance(git, dict):
            raise TypeError("run is not backed by a coding worktree")
        return run, git

    def _worktree_path(self, git: dict) -> Path:
        if git.get("read_in_place"):
            # La carpeta de la persona nunca pasa por acá: nada que se borre o se integre la toca.
            raise GitWorkflowError("Esta sesión lee la carpeta en el lugar: no tiene copia.")
        worktree = (self.workspace_root / str(git["worktree"])).resolve()
        if not worktree.is_relative_to(self.runtime_root):
            raise GitWorkflowError("El worktree queda fuera del runtime permitido.")
        return worktree

    def _source_path(self, git: dict) -> Path:
        raw = Path(str(git["source_root"]))
        if raw.is_absolute():
            # Repo externo (modo Work): misma política que al iniciar.
            return self._resolve_external(raw)
        source = (self.workspace_root / raw).resolve()
        if not source.is_relative_to(self.workspace_root):
            raise GitWorkflowError("El repositorio fuente queda fuera del workspace.")
        return source

    def _integration_receipt(self, run: dict) -> dict | None:
        return next(
            (artifact for artifact in run.get("artifacts", []) if artifact["kind"] == "integration-receipt"),
            None,
        )

    def finish(self, run_id: str, request: CodingFinishRequest) -> dict:
        with self._lock:
            run, git = self._run_git(run_id)
            if git.get("read_in_place"):
                raise ValueError("Una consulta en una carpeta personal no tiene nada que integrar.")
            receipt = self._integration_receipt(run)
            if receipt is not None:
                result = dict(receipt.get("metadata") or {})
                if request.cleanup:
                    result["cleaned"] = self.cleanup(
                        run_id,
                        CodingCleanupRequest(idempotency_key=request.idempotency_key),
                    )["cleaned"]
                return result
            if run["status"] != "completed":
                raise ValueError("only a completed coding run can be integrated")
            if self.is_run_inflight(run_id):
                raise ValueError("the coding run still has an active worker")
            current = self.diff(run_id)
            if current["checksum"] != request.expected_diff_checksum:
                raise ValueError("the coding diff changed after review")
            worktree = self._worktree_path(git)
            source = self._source_path(git)
            integration = self._integration(git)
            commit = commit_or_reuse_worktree(worktree, str(git["base_commit"]), request.message)
            result: dict[str, object] = {
                "run_id": run_id,
                "commit": commit,
                "integration": integration,
                "diff_checksum": current["checksum"],
                "idempotency_key": request.idempotency_key,
                "cleaned": False,
            }
            if integration == "apply":
                # Modo Work: el diff del worktree cae en el árbol de la persona
                # sin confirmar. No hay merge, así que `merged_commit` es None;
                # `commit` es el commit del worktree que se aplicó.
                apply_to_checkout(source, worktree, str(git["base_commit"]))
                result["merged_commit"] = None
                result["applied_to"] = str(source)
                receipt_checksum = hashlib.sha256(commit.encode()).hexdigest()
            else:
                merged = merge_ff_only(source, str(git["branch"]), str(git["base_branch"]))
                result["merged_commit"] = merged
                receipt_checksum = hashlib.sha256(merged.encode()).hexdigest()
            self.store.create_artifact(
                run_id,
                ArtifactCreate(
                    agent_id="integration",
                    kind="integration-receipt",
                    name="Integración Git",
                    checksum=receipt_checksum,
                    metadata=result,
                ),
            )
            if request.cleanup:
                result["cleaned"] = self.cleanup(
                    run_id,
                    CodingCleanupRequest(idempotency_key=request.idempotency_key),
                )["cleaned"]
            return result

    # ── las copias no se acumulan ────────────────────────────────
    def _release_if_untouched(self, session: dict) -> bool:
        """Suelta la copia de una sesión quieta que no cambió nada. Con el lock tomado."""
        metadata = session.get("metadata") or {}
        git = metadata.get("git")
        if metadata.get("workflow") != "coding-team-v1" or not isinstance(git, dict) or git.get("read_in_place"):
            return False
        runs = self.store.list_runs(session["id"])
        if any(run["status"] not in _FINISHED_RUN or self.is_run_inflight(run["id"]) for run in runs):
            return False
        worktree = self._worktree_path(git)
        if not worktree.is_dir() or not worktree_untouched(worktree, str(git["base_commit"])):
            return False
        # Sin `force`: si git ve algo sin guardar, se niega y la copia queda.
        remove_worktree(self._source_path(git), worktree, str(git["branch"]), delete_branch_force=True)
        return True

    def release_idle_copy(self, run_id: str) -> bool:
        """Al terminar una corrida: si su sesión quedó quieta y la copia intacta, la copia se va.

        Un saludo o una consulta cortaban una copia entera del repo (205 MB y una rama) que no se
        borraba nunca (recorrida del 23/11). Si la sesión sigue, `_continuation` corta otra.
        """
        with self._lock:
            try:
                run = self.store.snapshot(run_id)
                session = self.store.get_session(run["session_id"])
                return bool(session) and self._release_if_untouched(session)
            except Exception as exc:  # noqa: BLE001 — limpiar no puede tirar al worker; se registra
                logger.warning("no se pudo soltar la copia de la corrida %s: %s", run_id, exc)
                return False

    def release_idle_copies(self, tenant_id: str = "personal") -> int:
        """Al arrancar: suelta las copias intactas de todas las sesiones quietas."""
        released = 0
        with self._lock:
            for session in self.store.list_sessions(tenant_id):
                try:
                    released += self._release_if_untouched(session)
                except Exception as exc:  # noqa: BLE001 — una sesión rota no frena a las demás
                    logger.warning("no se pudo soltar la copia de la sesión %s: %s", session.get("id"), exc)
        return released

    def drop_leftovers(self, tenant_id: str = "personal") -> int:
        """Al arrancar: borra del runtime lo que ya no es de nadie.

        Los restos de copias que git ya no conoce, y las copias que ninguna sesión reclama (su
        sesión se borró antes de que borrar se llevara la copia) siempre que no guarden trabajo.
        """
        if not self.runtime_root.is_dir():
            return 0
        with self._lock:
            owned = set()
            for session in self.store.list_sessions(tenant_id):
                git = (session.get("metadata") or {}).get("git")
                if isinstance(git, dict) and git.get("worktree"):
                    owned.add((self.workspace_root / str(git["worktree"])).resolve())
            dropped = 0
            for entry in self.runtime_root.iterdir():
                if not entry.is_dir() or entry.is_symlink() or entry.resolve() in owned:
                    continue
                try:
                    if is_dead_copy(entry):
                        # Con `.git` (apunta a un repo que ya no está: se movió o se borró) no hay
                        # forma de saber si guarda cambios sin integrar: se le da un plazo antes de
                        # borrarla. Sin `.git` es sólo el resto de una copia ya quitada.
                        age_days = (time.time() - entry.stat().st_mtime) / 86400
                        if (entry / ".git").exists() and age_days < _DEAD_COPY_GRACE_DAYS:
                            logger.warning(
                                "copia sin repo en %s: se conserva %s días por si guarda cambios",
                                entry.name,
                                _DEAD_COPY_GRACE_DAYS,
                            )
                            continue
                        shutil.rmtree(entry, ignore_errors=True)
                        dropped += 1
                    elif release_unowned_worktree(entry):
                        dropped += 1
                except Exception as exc:  # noqa: BLE001 — un resto raro no frena a los demás
                    logger.warning("no se pudo limpiar %s: %s", entry.name, exc)
            return dropped

    def session_copy_has_changes(self, session: dict) -> bool:
        """¿La copia de la sesión guarda cambios sin integrar? Borrar la sesión los descarta."""
        metadata = session.get("metadata") or {}
        git = metadata.get("git")
        if metadata.get("workflow") != "coding-team-v1" or not isinstance(git, dict) or git.get("read_in_place"):
            return False
        try:
            worktree = self._worktree_path(git)
            return worktree.is_dir() and not worktree_untouched(worktree, str(git["base_commit"]))
        except Exception as exc:  # noqa: BLE001 — sin poder mirarla, se pregunta antes de borrar
            logger.warning("no se pudo mirar la copia de la sesión %s: %s", session.get("id"), exc)
            return True

    def discard_session_copy(self, session: dict) -> bool:
        """Al borrar una sesión: su copia y su rama se van con ella, con lo que tuvieran."""
        metadata = session.get("metadata") or {}
        git = metadata.get("git")
        if metadata.get("workflow") != "coding-team-v1" or not isinstance(git, dict) or git.get("read_in_place"):
            return False
        with self._lock:
            try:
                worktree = self._worktree_path(git)
                if not worktree.is_dir():
                    return False
                remove_worktree(self._source_path(git), worktree, str(git["branch"]), force=True)
                return True
            except Exception as exc:  # noqa: BLE001 — la sesión ya se borró; el resto queda para `drop_leftovers`
                logger.warning("no se pudo quitar la copia de la sesión %s: %s", session.get("id"), exc)
                return False

    def cleanup(self, run_id: str, request: CodingCleanupRequest) -> dict:
        with self._lock:
            run, git = self._run_git(run_id)
            if run["status"] not in {"completed", "failed", "cancelled"}:
                raise ValueError("the coding run must be terminal before cleanup")
            if self.is_run_inflight(run_id):
                raise ValueError("the coding run still has an active worker")
            if git.get("read_in_place"):
                # No hubo copia: no hay nada que limpiar.
                return {"run_id": run_id, "cleaned": True}
            worktree = self._worktree_path(git)
            if not worktree.exists():
                return {"run_id": run_id, "cleaned": True}
            remove_worktree(
                self._source_path(git),
                worktree,
                str(git["branch"]),
                force=request.discard_changes,
                # En modo apply la rama nunca se mergea: -d la rechazaría.
                # Eso no fuerza el remove del worktree, que sigue protegido
                # salvo discard_changes explícito.
                delete_branch_force=(True if self._integration(git) == "apply" else None),
            )
            self.store.create_artifact(
                run_id,
                ArtifactCreate(
                    agent_id="integration",
                    kind="worktree-cleanup",
                    name="Limpieza de worktree",
                    metadata={
                        "cleaned": True,
                        "discarded_changes": request.discard_changes,
                        "idempotency_key": request.idempotency_key,
                    },
                ),
            )
            return {"run_id": run_id, "cleaned": True}


_FINISHED_RUN = frozenset({"completed", "failed", "cancelled"})
#: Cuánto se conserva una copia cuyo repo desapareció, antes de darla por basura.
_DEAD_COPY_GRACE_DAYS = 14
#: Cuántos pedidos anteriores y cuánto de cada respuesta recibe quien sigue la sesión.
_PREVIOUS_TURNS = 4
_PREVIOUS_ANSWER_CHARS = 1_500
#: De una respuesta bifurcada viaja más: es todo el contexto con el que arranca la sesión nueva.
_FORK_ANSWER_CHARS = 6_000


def _previous_turns(runs: list[dict]) -> list[dict[str, str]]:
    """Lo que se pidió y lo último que contestó cada corrida de la sesión, de la más vieja a la nueva."""
    turns: list[dict[str, str]] = []
    for run in sorted(runs, key=lambda item: str(item.get("created_at") or "")):
        answer = ""
        for task in run.get("tasks") or []:
            output = (task.get("result") or {}).get("output") if isinstance(task.get("result"), dict) else None
            if isinstance(output, str) and output.strip():
                answer = output.strip()
        turns.append(
            {
                "objective": str(run.get("objective") or ""),
                "status": str(run.get("status") or ""),
                "answer": answer[:_PREVIOUS_ANSWER_CHARS],
            }
        )
    return turns[-_PREVIOUS_TURNS:]


#: Tope de cada respuesta en el archivo del hilo: una salida desbocada no lo vuelve ilegible.
_THREAD_ANSWER_CHARS = 40_000


def _thread_text(runs: list[dict]) -> str:
    """El hilo de la sesión para leer: cada pedido ya cerrado, quién lo contestó y qué contestó, entero."""
    lines = [
        "# El hilo de esta sesión",
        "",
        "Todo lo que se pidió y se contestó antes del pedido de ahora, del más viejo al más nuevo, "
        "lo haya contestado el modelo que sea. Lo escribe Daimon en cada pedido; no es parte del repositorio.",
    ]
    finished = [run for run in runs if str(run.get("status") or "") in _FINISHED_RUN]
    for number, run in enumerate(sorted(finished, key=lambda item: str(item.get("created_at") or "")), start=1):
        answer, who = "", ""
        for task in run.get("tasks") or []:
            result = task.get("result") if isinstance(task.get("result"), dict) else {}
            output = result.get("output")
            if isinstance(output, str) and output.strip():
                answer = output.strip()
                model = str(result.get("model") or result.get("model_id") or "").strip()
                agent = str(task.get("agent_id") or "").strip()
                # Con un programa (Claude Code) el modelo es el que eligió la persona: se dicen los dos.
                who = f"{model} ({agent})" if result.get("model") and agent else model or agent
        lines += ["", f"## {number}. {str(run.get('objective') or '').strip()}", ""]
        if answer:
            lines += [f"Contestó {who}:" if who else "Se contestó:", "", answer[:_THREAD_ANSWER_CHARS]]
        else:
            lines.append(f"No se contestó ({run.get('status')}).")
    return "\n".join(lines) + "\n"


def _fork_seed(request: CodingRunCreate) -> dict[str, str] | None:
    """Lo que viaja de la respuesta bifurcada, acotado como los pedidos anteriores de una sesión."""
    if request.fork_from is None:
        return None
    return {
        "objective": request.fork_from.objective.strip()[:_PREVIOUS_ANSWER_CHARS],
        "answer": request.fork_from.answer.strip()[:_FORK_ANSWER_CHARS],
    }


def _short_path(request: CodingRunCreate, writer_agent: str, model_ref: str | None, as_team: bool) -> bool:
    """¿La corrida va por la vía corta? Ver `CodingRunCreate.short`.

    Plan necesita al planificador y Consulta es un solo agente; el Equipo tiene su propio armado.
    Un escritor de consola (Codex, Claude Code) no lee el repo con las herramientas del host: a él
    el investigador sí le da lo que no ve.
    """
    if as_team or request.run_mode in ("plan", "ask", "talk", "selector") or writer_agent != "native-coder":
        return False
    if request.short is not None:
        return request.short
    return is_local_ref(model_ref or "")


class ClaudeConnectorLend(BaseModel):
    """Prender o apagar un conector de Claude Code en una carpeta, o una de sus herramientas (`tool`)."""

    id: str = Field(min_length=1, max_length=4096)
    enabled: bool
    workspace: str = Field(default="", max_length=4096)
    tool: str | None = Field(default=None, min_length=1, max_length=512)


def build_coding_workflow_router(service: CodingWorkflowService) -> APIRouter:
    router = APIRouter(prefix="/v1/agent-kernel", tags=["agent-kernel"])

    @router.post("/coding-runs", status_code=201)
    def start_coding_run(request: CodingRunCreate):
        try:
            return service.start(request)
        except GitWorkflowError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except (KeyError, ValueError) as exc:
            raise HTTPException(status_code=409, detail=str(exc).strip("'")) from exc

    @router.get("/work-folder")
    def work_folder(workspace: str, text: str | None = None):
        try:
            return service.work_folder(workspace, text)
        except GitWorkflowError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.get("/claude-connectors")
    def list_claude_connectors(workspace: str = ""):
        """Los conectores que Claude Code tiene en esa carpeta y cuáles se le prestaron a Daimon."""
        return {"connectors": claude_connectors.describe(dict(os.environ), service.connector_folder(workspace))}

    @router.put("/claude-connectors")
    def lend_claude_connector(request: ClaudeConnectorLend):
        """Prende o apaga uno. Se busca de nuevo acá: el pedido sólo trae cuál, nunca cómo está definido."""
        folder = service.connector_folder(request.workspace)
        env = dict(os.environ)
        found = claude_connectors.discover(env, folder)
        connector = next((item for item in found if item.id == request.id), None)
        if connector is None:
            raise HTTPException(status_code=404, detail="Claude Code ya no tiene ese conector.")
        try:
            if request.tool is not None:
                claude_connectors.set_tool(connector, request.tool, request.enabled)
            elif request.enabled:
                claude_connectors.turn_on(env, connector)
            else:
                claude_connectors.turn_off(connector)
        except claude_connectors.ConnectorError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return {"connectors": claude_connectors.describe(env, folder)}

    @router.get("/coding-activity")
    def coding_activity():
        return {"sessions": service.activity()}

    @router.post("/coding-sessions", status_code=201)
    def start_from_phone(request: CodingPhoneStart):
        try:
            return service.start_from_phone(request)
        except GitWorkflowError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except (KeyError, ValueError) as exc:
            raise HTTPException(status_code=409, detail=str(exc).strip("'")) from exc

    @router.post("/sessions/{session_id}/continue", status_code=201)
    def continue_session(session_id: str, request: CodingContinue):
        try:
            return service.continue_session(
                session_id, request.objective, idempotency_key=request.idempotency_key, choice=request
            )
        except GitWorkflowError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc).strip("'")) from exc
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.get("/coding-runs/{run_id}/diff")
    def coding_run_diff(run_id: str):
        try:
            return service.diff(run_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc).strip("'")) from exc
        except (GitWorkflowError, TypeError, ValueError) as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post("/coding-runs/{run_id}/finish")
    def finish_coding_run(run_id: str, request: CodingFinishRequest):
        try:
            return service.finish(run_id, request)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc).strip("'")) from exc
        except (GitWorkflowError, TypeError, ValueError) as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post("/coding-runs/{run_id}/cleanup")
    def cleanup_coding_run(run_id: str, request: CodingCleanupRequest):
        try:
            return service.cleanup(run_id, request)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc).strip("'")) from exc
        except (GitWorkflowError, TypeError, ValueError) as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    return router
