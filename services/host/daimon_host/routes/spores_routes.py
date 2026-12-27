"""Spore management: inventory, activation, A/B compare, compilation, proposals.

Compilation runs the ParasitCortex compile script as a subprocess and tracks
it in-process; logs land under `.daimon-runtime/compile-logs` so the shell can
tail them by task id.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import sys
import uuid
from pathlib import Path

from fastapi import APIRouter, HTTPException

from ..app_state import AppState
from ..backends import ChatMessage, SporeBackend, message_text
from ..paths import DAIMON_ROOT, DAIMON_RUNTIME, _knowledge_spore_dir
from ..proposals import execute_cleanup, scan_proposals
from ..schemas import (
    CompileSporeRequest,
    OAIChatRequest,
    ProposalExecuteRequest,
    ProposalScanRequest,
    UpdateActiveSporesRequest,
)

logger = logging.getLogger(__name__)

COMPILE_LOGS_DIR = DAIMON_RUNTIME / "compile-logs"


def build_spores_router(state: AppState) -> APIRouter:
    """Wire `/v1/spores*`, `/v1/chat/ab` and `/v1/proposals/scan` over app state."""
    router = APIRouter()
    compilation_tasks: dict[str, dict] = {}
    COMPILE_LOGS_DIR.mkdir(parents=True, exist_ok=True)

    @router.get("/v1/spores")
    def get_spores() -> list[dict]:
        parasitcortex_root = os.environ.get("DAIMON_PARASITCORTEX_ROOT")
        if not parasitcortex_root:
            return []
        spores_dir = Path(parasitcortex_root) / "data" / "spores"

        spores = []
        if not spores_dir.exists():
            return spores

        for spore_path in spores_dir.rglob("*.spore"):
            meta_path = spore_path.with_suffix(spore_path.suffix + ".metadata.json")
            metadata = {}
            if meta_path.exists():
                try:
                    metadata = json.loads(meta_path.read_text(encoding="utf-8"))
                except Exception:
                    logger.debug("Failed to read spore metadata: %s", meta_path)

            try:
                stat = spore_path.stat()
                size_bytes = stat.st_size
                mtime = stat.st_mtime
            except Exception:
                logger.debug("Failed to stat spore: %s", spore_path)
                size_bytes = 0
                mtime = 0.0

            spores.append(
                {
                    "name": spore_path.name,
                    "path": str(spore_path.resolve()),
                    "size_bytes": size_bytes,
                    "modified_at": mtime,
                    "domain_label": metadata.get("domain_label", spore_path.stem),
                    "model_name": metadata.get("model_name", "unknown"),
                    "corpus_token_count": metadata.get("corpus_token_count", 0),
                    "created_at": metadata.get("created_at", ""),
                    "files": metadata.get("files", []),
                }
            )
        return spores

    @router.post("/v1/chat/ab")
    def chat_ab(req: OAIChatRequest) -> dict:
        """A/B compare: the same request answered with and without the routed spore.

        The side-by-side is both the demo of what injection buys and a dogfooding
        source: the caller can see which answer is better and feed
        /v1/spore/confirm accordingly. Generates twice, so it costs two passes.
        """
        if state.auto_router is None:
            raise HTTPException(
                status_code=503,
                detail="A/B requiere el SporeBackend con auto-routing activo",
            )
        last_user = next((m for m in reversed(req.messages) if m.role == "user"), None)
        if last_user is None:
            raise HTTPException(status_code=400, detail="No hay mensaje de usuario")

        messages = [ChatMessage(role=m.role, content=m.content) for m in req.messages]
        decision = state.auto_router.select_and_load(message_text(last_user.content))
        spore_result = state.local.generate(messages)

        # Base arm: clear the spores behind the router's back, then resync so
        # the next chat turn reloads whatever the orchestrator decides.
        state.local.update_spores([])
        state.auto_router.resync()
        base_result = state.local.generate(messages)

        return {
            "routing": {
                "action": decision.action,
                "spore": decision.spore,
                "domain": decision.domain,
                "confidence": decision.confidence,
                "entropy": decision.entropy,
            },
            "spore": {"content": spore_result.content, "model": spore_result.model_id},
            "base": {"content": base_result.content, "model": base_result.model_id},
        }

    @router.get("/v1/spores/knowledge")
    def get_knowledge_spores() -> dict:
        """List the `.spore` artifacts available for cre-allucination injection.

        This is the injection-side complement of host-rs's `/v1/spore/roster`:
        the roster says what the orchestrator can route to, this says which of
        those artifacts actually exist on disk. The shell joins both to show
        what is ready and what is still missing.
        """
        try:
            spore_dir = _knowledge_spore_dir()
        except ValueError as exc:
            return {"dir": "", "spores": [], "configured": False, "error": str(exc)}

        artifacts = []
        if spore_dir.exists():
            for path in sorted(spore_dir.glob("*.spore")):
                stat = path.stat()
                artifacts.append(
                    {
                        "name": path.stem,
                        "file": str(path.resolve()),
                        "size_bytes": stat.st_size,
                        "modified_at": stat.st_mtime,
                    }
                )
        return {"dir": str(spore_dir), "spores": artifacts, "configured": True}

    @router.get("/v1/spores/active")
    def get_active_spores() -> list[str]:
        if hasattr(state.local, "spore_paths"):
            return [str(p.resolve()) for p in state.local.spore_paths]
        return []

    @router.post("/v1/proposals/scan")
    def scan_system_proposals(req: ProposalScanRequest) -> dict:
        """Inspect the real machine and return grounded proposals for the
        enabled types. Read-only; execution is opt-in and handled client-side."""
        repo_bases = [DAIMON_ROOT, DAIMON_ROOT.parent]  # the repo + its siblings
        proposals = scan_proposals(req.types, repo_bases=repo_bases)
        return {"proposals": [p.to_dict() for p in proposals]}

    @router.post("/v1/proposals/execute")
    def execute_system_proposal(req: ProposalExecuteRequest) -> dict:
        """Run a proposal action only after an explicit click in the shell.

        The client cannot provide an arbitrary command or target. Today cleanup
        is the only executable action; repository, driver and system proposals
        remain advisory by design.
        """
        if not req.confirmed:
            raise HTTPException(status_code=400, detail="Confirmá la acción antes de ejecutarla.")
        if req.type != "cleanup":
            raise HTTPException(status_code=400, detail="Esta propuesta requiere revisión manual.")
        return execute_cleanup()

    @router.post("/v1/spores/active")
    def update_active_spores(req: UpdateActiveSporesRequest):
        """Activa módulos en el sidecar HF de ParasitCortex (el camino legado).

        Hasta el 5/11 había además un camino «nativo» que cargaba el estado KV del módulo
        en el slot. Se sacó con los estados: el chat elige el módulo solo y lo pega como
        texto, y el interruptor del panel es `PUT /v1/kernel/modules/{id}`.
        """
        parasitcortex_root = os.environ.get("DAIMON_PARASITCORTEX_ROOT")
        if not parasitcortex_root:
            raise HTTPException(
                status_code=409,
                detail=(
                    "Activar un módulo a mano es del sidecar HF y necesita "
                    "DAIMON_PARASITCORTEX_ROOT. El chat elige los módulos solo; para "
                    "apagar uno: PUT /v1/kernel/modules/{id}."
                ),
            )
        model = os.environ.get("DAIMON_MODEL", "Qwen/Qwen2.5-Coder-1.5B")

        if not hasattr(state.local, "update_spores") or not isinstance(state.local, SporeBackend):
            try:
                state.local = SporeBackend(req.spore_paths, model, parasitcortex_root=parasitcortex_root)
                state.backend_status = f"spore ({state.local.model_id})"
            except Exception as e:
                raise HTTPException(status_code=500, detail=f"No se pudo inicializar SporeBackend: {str(e)}") from e
        else:
            try:
                state.local.update_spores(req.spore_paths)
            except Exception as e:
                raise HTTPException(status_code=500, detail=f"Error al actualizar active spores: {str(e)}") from e

        return {
            "ok": True,
            "model_id": state.local.model_id,
            "active_spores": [str(p.resolve()) for p in state.local.spore_paths],
        }

    @router.post("/v1/spores/compile")
    async def compile_spore_endpoint(req: CompileSporeRequest):
        task_id = uuid.uuid4().hex[:12]

        # Resolve input_path y confinarlo a DAIMON_ROOT: ni un absoluto de
        # afuera ni un `..` relativo pueden hacer que el endpoint lea fuera del
        # root (issue #176).
        input_path = Path(req.input_path)
        if not input_path.is_absolute():
            input_path = DAIMON_ROOT / input_path
        input_path = input_path.resolve()
        try:
            input_path.relative_to(DAIMON_ROOT.resolve())
        except ValueError:
            raise HTTPException(status_code=400, detail=f"Input path escapes DAIMON_ROOT: {input_path}") from None

        if not input_path.exists():
            raise HTTPException(status_code=400, detail=f"Input path not found: {input_path}")

        # Resolve output path
        parasitcortex_root = os.environ.get("DAIMON_PARASITCORTEX_ROOT")
        if not parasitcortex_root:
            raise HTTPException(status_code=500, detail="DAIMON_PARASITCORTEX_ROOT environment variable is required")
        out_spore_dir = Path(parasitcortex_root) / "data" / "spores"
        out_spore_dir.mkdir(parents=True, exist_ok=True)
        out_spore_path = out_spore_dir / f"{req.domain_label}.spore"

        # Log path
        log_path = COMPILE_LOGS_DIR / f"{task_id}.log"
        log_path.touch()

        python_exe = sys.executable
        compile_script = Path(parasitcortex_root) / "scripts" / "knowledge_injection" / "compile_spore.py"

        cmd_args = [
            python_exe,
            str(compile_script),
            "--input",
            str(input_path),
            "--model",
            req.model_name,
            "--out",
            str(out_spore_path),
            "--domain-label",
            req.domain_label,
            "--codec",
            req.codec,
            "--device",
            "cuda",
            "--run",
        ]

        try:
            # noqa SIM115: el handle tiene que sobrevivir a este bloque — es el
            # stdout/stderr del subproceso y lo cierra `monitor()` cuando termina.
            log_file = open(log_path, "w", encoding="utf-8")  # noqa: SIM115

            proc = await asyncio.create_subprocess_exec(
                *cmd_args, stdout=log_file, stderr=log_file, cwd=str(parasitcortex_root)
            )

            compilation_tasks[task_id] = {
                "status": "running",
                "log_path": log_path,
                "proc": proc,
                "log_file": log_file,
                "domain_label": req.domain_label,
            }

            async def monitor():
                try:
                    await proc.wait()
                    if proc.returncode == 0:
                        compilation_tasks[task_id]["status"] = "completed"
                    else:
                        compilation_tasks[task_id]["status"] = "failed"
                except Exception:
                    compilation_tasks[task_id]["status"] = "failed"
                finally:
                    with contextlib.suppress(Exception):
                        log_file.close()

            asyncio.create_task(monitor())

            return {"task_id": task_id, "status": "running"}

        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Failed to start compilation: {str(e)}") from e

    @router.get("/v1/spores/compile/status/{task_id}")
    def get_compilation_status(task_id: str):
        if task_id not in compilation_tasks:
            raise HTTPException(status_code=404, detail="Task not found")

        task = compilation_tasks[task_id]
        log_path = task["log_path"]

        logs = ""
        if log_path.exists():
            try:
                logs = log_path.read_text(encoding="utf-8", errors="replace")
            except Exception as e:
                logs = f"Error reading logs: {str(e)}"

        return {"task_id": task_id, "status": task["status"], "domain_label": task["domain_label"], "logs": logs}

    return router
