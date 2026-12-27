#!/usr/bin/env python3
"""Terminal operator for Daimon's durable coding-agent workflow."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
HOST_ROOT = REPO_ROOT / "services" / "host"
sys.path.insert(0, str(HOST_ROOT))

RUNTIME = REPO_ROOT / ".daimon-runtime"
STATE_PATH = RUNTIME / "agent-cli.json"
TERMINAL_STATES = {"completed", "failed", "cancelled"}


class CliError(RuntimeError):
    pass


def _env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip().removeprefix("export ").strip()] = (
            value.strip().strip('"').strip("'")
        )
    return values


ENV = _env_file(HOST_ROOT / ".env")
BASE_URL = os.environ.get("DAIMON_AGENT_HOST", "http://127.0.0.1:8180").rstrip("/")
API_KEY = os.environ.get("DAIMON_API_KEY", ENV.get("DAIMON_API_KEY", ""))


def _approval_headers() -> dict[str, str]:
    """La clave de aprobación del archivo. Sólo viaja al host de esta máquina: nunca a otro."""
    if urllib.parse.urlsplit(BASE_URL).hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise CliError("Aprobar se hace en la máquina donde corre Daimon.")
    from daimon_host.approval_key import APPROVAL_HEADER, approval_key_path

    try:
        return {APPROVAL_HEADER: approval_key_path().read_text(encoding="utf-8").strip()}
    except (OSError, UnicodeDecodeError) as exc:
        raise CliError("No pude leer la clave de aprobación: mirá el log del host.") from exc


def _request(
    method: str,
    path: str,
    payload: dict[str, Any] | None = None,
    extra_headers: dict[str, str] | None = None,
) -> Any:
    data = json.dumps(payload).encode() if payload is not None else None
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    if API_KEY:
        headers["X-Daimon-Key"] = API_KEY
    headers.update(extra_headers or {})
    request = urllib.request.Request(
        BASE_URL + path, data=data, headers=headers, method=method
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)
    except urllib.error.HTTPError as exc:
        try:
            body = json.load(exc)
            detail = body.get("detail") or str(body)
        except (AttributeError, OSError, ValueError):
            detail = exc.reason
        raise CliError(f"HTTP {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise CliError(
            f"Daimon Host no está disponible en {BASE_URL}: {exc.reason}"
        ) from exc


def _save_last(run_id: str) -> None:
    RUNTIME.mkdir(parents=True, exist_ok=True)
    temp = STATE_PATH.with_suffix(".tmp")
    temp.write_text(json.dumps({"last_run_id": run_id}, indent=2), encoding="utf-8")
    os.replace(temp, STATE_PATH)


def _last_run(explicit: str | None) -> str:
    if explicit:
        return explicit
    try:
        value = json.loads(STATE_PATH.read_text(encoding="utf-8"))["last_run_id"]
    except (OSError, KeyError, ValueError) as exc:
        raise CliError(
            "Indicá un run_id; todavía no hay una ejecución reciente."
        ) from exc
    return str(value)


def _snapshot(run_id: str) -> dict[str, Any]:
    return _request("GET", f"/v1/agent-kernel/runs/{run_id}")


def _git_metadata(run: dict[str, Any]) -> dict[str, str]:
    session = _request("GET", f"/v1/agent-kernel/sessions/{run['session_id']}")
    metadata = session.get("metadata") or {}
    git = metadata.get("git") if isinstance(metadata, dict) else None
    if not isinstance(git, dict):
        raise CliError("La sesión no contiene metadata de un worktree aislado.")
    return {key: str(value) for key, value in git.items()}


def _display(run: dict[str, Any]) -> None:
    print(f"run: {run['id']}  estado: {run['status']}  modo: {run['mode']}")
    for task in run.get("tasks", []):
        marker = {
            "completed": "✓",
            "failed": "✗",
            "running": "●",
            "waiting_approval": "!",
        }.get(task["status"], "○")
        print(f"  {marker} {task['title']} [{task['agent_id']}] — {task['status']}")
        if task.get("error"):
            print(f"      error: {task['error']}")
    for approval in (
        item for item in run.get("approvals", []) if item["status"] == "pending"
    ):
        print(
            f"  ! approval {approval['id']}: {approval['action_type']} — {approval['rationale']}"
        )
    if run.get("artifacts"):
        print("  artifacts:")
        for artifact in run["artifacts"]:
            print(
                f"    - {artifact['kind']}: {artifact['name']} {artifact.get('uri') or ''}"
            )


def _watch(run_id: str, interval: float) -> int:
    signature = ""
    while True:
        run = _snapshot(run_id)
        current = json.dumps(
            [(task["id"], task["status"]) for task in run.get("tasks", [])]
            + [
                (approval["id"], approval["status"])
                for approval in run.get("approvals", [])
            ]
        )
        if current != signature:
            _display(run)
            signature = current
        if run["status"] in TERMINAL_STATES or run["status"] == "waiting_approval":
            return 0 if run["status"] in {"completed", "waiting_approval"} else 1
        time.sleep(interval)


# Espejo de `daimon_host.model_tags.MODEL_TAGS`, en el mismo orden. No se
# importa el módulo: este script corre con el python del sistema y
# `import daimon_host` arrastra el paquete entero. `tests/test_model_tags.py`
# ata esta tupla a la del host, así una etiqueta nueva rompe algo acá.
MODEL_TAGS = ("arquitecto", "peon")


def _model_fields(args: argparse.Namespace) -> dict[str, str]:
    """La clave del modelo que viaja en el body: `model_tag` o `model_ref`, nunca las dos.

    El host también rechaza un body con las dos (`CodingRunCreate`), pero el CLI
    no se apoya en eso para atrapar su propio bug: falla antes de mandar nada.
    Sin ninguna de las dos no manda clave, y el host resuelve por la etiqueta
    por defecto (Peón).

    Raises:
        CliError: Vinieron las dos.
    """
    if args.model_tag and args.model_ref:
        raise CliError("Elegí --model-tag o --model-ref, no los dos.")
    if args.model_tag:
        return {"model_tag": args.model_tag}
    if args.model_ref:
        return {"model_ref": args.model_ref}
    return {}


def command_team(args: argparse.Namespace) -> int:
    raw_workspace = Path(args.workspace)
    workspace = (
        (REPO_ROOT / raw_workspace).resolve()
        if not raw_workspace.is_absolute()
        else raw_workspace.resolve()
    )
    if not workspace.is_relative_to(REPO_ROOT):
        raise CliError("El workspace debe estar dentro de la instalación de Daimon.")
    model_fields = _model_fields(args)
    response = _request(
        "POST",
        "/v1/agent-kernel/coding-runs",
        {
            "objective": args.objective,
            "workspace": str(workspace.relative_to(REPO_ROOT)),
            "writer_agent": args.writer,
            "timeout_seconds": args.timeout,
            "max_tokens": args.max_tokens,
            "qwen_review": args.qwen_review,
            "idempotency_key": str(uuid.uuid4()),
            **model_fields,
        },
    )
    run = response["run"]
    git_meta = response["workflow"]
    _save_last(run["id"])
    print(f"Equipo iniciado: {run['id']}")
    print(f"Worktree aislado: {git_meta['worktree']}")
    print(f"Rama: {git_meta['branch']}")
    return _watch(run["id"], args.interval) if args.watch else 0


def command_status(args: argparse.Namespace) -> int:
    _display(_snapshot(_last_run(args.run_id)))
    return 0


def command_watch(args: argparse.Namespace) -> int:
    return _watch(_last_run(args.run_id), args.interval)


def command_decide(args: argparse.Namespace, decision: str) -> int:
    run = _snapshot(_last_run(args.run_id))
    pending = [item for item in run.get("approvals", []) if item["status"] == "pending"]
    if args.approval_id:
        pending = [item for item in pending if item["id"] == args.approval_id]
    if not pending:
        raise CliError("No hay approvals pendientes que coincidan.")
    if len(pending) > 1 and not args.all:
        raise CliError(
            "Hay varios approvals pendientes; indicá approval_id o usá --all."
        )
    # Rechazar no autoriza nada: sólo aprobar lleva la clave.
    extra = _approval_headers() if decision == "approved" else None
    for approval in pending:
        _request(
            "PATCH",
            f"/v1/agent-kernel/approvals/{approval['id']}",
            {"decision": decision, "resolved_by": "terminal-user"},
            extra,
        )
        print(f"{approval['id']}: {decision}")
    return 0


def command_cancel(args: argparse.Namespace) -> int:
    run_id = _last_run(args.run_id)
    _display(_request("POST", f"/v1/agent-kernel/runs/{run_id}/cancel"))
    return 0


def command_diff(args: argparse.Namespace) -> int:
    run_id = _last_run(args.run_id)
    payload = _request("GET", f"/v1/agent-kernel/coding-runs/{run_id}/diff")
    print(payload["status"])
    print(payload["diff"])
    print(f"checksum: {payload['checksum']}")
    return 0


def command_finish(args: argparse.Namespace) -> int:
    run_id = _last_run(args.run_id)
    run = _snapshot(run_id)
    reviewed = _request("GET", f"/v1/agent-kernel/coding-runs/{run_id}/diff")
    result = _request(
        "POST",
        f"/v1/agent-kernel/coding-runs/{run_id}/finish",
        {
            "expected_diff_checksum": reviewed["checksum"],
            "message": args.message or f"Daimon: {run['objective'][:70]}",
            "cleanup": args.cleanup,
            "idempotency_key": str(uuid.uuid4()),
        },
    )
    print(f"Commit del equipo: {result['commit']}")
    print(f"Integración ff-only completada: {result['merged_commit']}")
    if result.get("cleaned"):
        print("Worktree y rama temporal eliminados.")
    return 0


def command_cleanup(args: argparse.Namespace) -> int:
    run_id = _last_run(args.run_id)
    _request(
        "POST",
        f"/v1/agent-kernel/coding-runs/{run_id}/cleanup",
        {
            "idempotency_key": str(uuid.uuid4()),
            "discard_changes": bool(args.force),
        },
    )
    print("Worktree eliminado." + (" Cambios descartados." if args.force else ""))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="daimon-agent", description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    team = sub.add_parser("team", help="crear un equipo programador aislado")
    team.add_argument("objective")
    team.add_argument(
        "--workspace", required=True, help="repo Git dentro de Daimon, ej. repos/mi-app"
    )
    team.add_argument(
        "--writer",
        choices=("codex", "claude-code", "opencode-qwen", "code"),
        default="opencode-qwen",
    )
    team.add_argument(
        "--model-tag",
        choices=MODEL_TAGS,
        help="etiqueta con la que nace la corrida; sin esto y sin --model-ref, el host usa el Peón",
    )
    team.add_argument(
        "--model-ref",
        help="modelo concreto: local, cloud, connection:<id> o connection:<id>/<modelo>",
    )
    team.add_argument("--timeout", type=int, default=1200)
    team.add_argument(
        "--max-tokens",
        type=int,
        default=4096,
        help="límite de salida para agentes de análisis (default: 4096)",
    )
    team.add_argument(
        "--qwen-review",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="encadenar una revisión Qwen mediante OpenCode (default: sí)",
    )
    team.add_argument("--watch", action="store_true")
    team.add_argument("--interval", type=float, default=1.0)
    team.set_defaults(func=command_team)
    status = sub.add_parser("status")
    status.add_argument("run_id", nargs="?")
    status.set_defaults(func=command_status)
    watch = sub.add_parser("watch")
    watch.add_argument("run_id", nargs="?")
    watch.add_argument("--interval", type=float, default=1.0)
    watch.set_defaults(func=command_watch)
    for name, decision in (("approve", "approved"), ("reject", "rejected")):
        item = sub.add_parser(name)
        item.add_argument("run_id", nargs="?")
        item.add_argument("--approval-id")
        item.add_argument("--all", action="store_true")
        item.set_defaults(func=lambda ns, value=decision: command_decide(ns, value))
    cancel = sub.add_parser("cancel")
    cancel.add_argument("run_id", nargs="?")
    cancel.set_defaults(func=command_cancel)
    diff = sub.add_parser("diff")
    diff.add_argument("run_id", nargs="?")
    diff.set_defaults(func=command_diff)
    finish = sub.add_parser("finish")
    finish.add_argument("run_id", nargs="?")
    finish.add_argument("--message")
    finish.add_argument("--cleanup", action="store_true")
    finish.set_defaults(func=command_finish)
    cleanup = sub.add_parser("cleanup")
    cleanup.add_argument("run_id", nargs="?")
    cleanup.add_argument("--force", action="store_true")
    cleanup.set_defaults(func=command_cleanup)
    return parser


def main(argv: list[str] | None = None) -> int:
    try:
        args = build_parser().parse_args(argv)
        return int(args.func(args))
    except CliError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        print(
            "Interrumpido; el run durable continúa. Usá `daimon-agent status`.",
            file=sys.stderr,
        )
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
