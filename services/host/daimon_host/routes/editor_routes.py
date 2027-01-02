"""Editor, terminal, and tool-registry endpoints.

File access is jailed to the repo root (path-traversal check on every read/
write). The interactive terminal is a WebSocket-attached shell; host-rs does
not proxy WebSockets, so the shell connects to this service directly.
"""

from __future__ import annotations

import asyncio
import logging
import platform
import subprocess
from pathlib import Path

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect

from ..app_state import AppState
from ..child_env import sanitized_child_environment
from ..coding_workflow import external_roots_from_env
from ..paths import DAIMON_ROOT
from ..schemas import FileWriteRequest, TerminalRequest
from ..text_files import write_text
from ..tools import ToolError
from ..ws_auth import authorize_websocket

logger = logging.getLogger(__name__)


def get_file_tree(dir_path: Path, root_path: Path) -> list:
    ignored = {
        ".git",
        "node_modules",
        ".venv",
        "__pycache__",
        ".pytest_cache",
        ".daimon-runtime",
        "dist",
        "build",
        "ignoredBuiltDependencies",
    }
    tree = []
    try:
        for entry in sorted(dir_path.iterdir(), key=lambda e: (not e.is_dir(), e.name.lower())):
            if entry.name in ignored:
                continue
            rel_path = entry.relative_to(root_path).as_posix()
            node = {"name": entry.name, "path": rel_path, "isDir": entry.is_dir()}
            if entry.is_dir():
                node["children"] = get_file_tree(entry, root_path)
            tree.append(node)
    except Exception:
        logger.debug("Error reading file tree entry", exc_info=True)
    return tree


def _session_folder(raw: str | None) -> Path | None:
    """La carpeta donde corre un comando: la raíz sin pedido; relativa a ella o absoluta bajo una raíz permitida."""
    root = DAIMON_ROOT.resolve()
    if raw is None or not raw.strip():
        return root
    asked = Path(raw.strip())
    try:
        folder = asked.resolve() if asked.is_absolute() else (root / asked).resolve()
        allowed = [root] if not asked.is_absolute() else [root, *(base.resolve() for base in external_roots_from_env())]
        if not any(folder == base or folder.is_relative_to(base) for base in allowed) or not folder.is_dir():
            return None
    except (OSError, ValueError):
        # Un nombre que el sistema no acepta (un NUL, por ejemplo) es una carpeta que no sirve, no un 500.
        return None
    return folder


def build_editor_router(state: AppState) -> APIRouter:
    """Wire `/v1/editor/*`, `/ws/terminal` and `/v1/tools*` over app state."""
    router = APIRouter()

    @router.get("/v1/editor/workspace")
    def describe_workspace() -> dict[str, str]:
        """Raíz de la instalación: el shell la necesita para no tratar la ruta
        absoluta del checkout como si fuera otro repositorio."""
        root = DAIMON_ROOT.resolve()
        return {"install_root": str(root), "name": root.name}

    @router.get("/v1/editor/files")
    def list_files():
        return get_file_tree(DAIMON_ROOT, DAIMON_ROOT)

    @router.get("/v1/editor/read")
    def read_file_content(path: str):
        resolved = (DAIMON_ROOT / path).resolve()
        try:
            resolved.relative_to(DAIMON_ROOT.resolve())
        except ValueError:
            # `from None`: el ValueError de relative_to ES la prueba de contención,
            # no un fallo con causa raíz que valga la pena encadenar.
            raise HTTPException(status_code=403, detail="Acceso denegado: Path traversal") from None
        if not resolved.is_file():
            raise HTTPException(status_code=404, detail="Archivo no encontrado")
        try:
            # errors="replace" keeps binary/mixed-encoding files from turning
            # into a 500: the editor shows replacement chars instead.
            content = resolved.read_text(encoding="utf-8", errors="replace")
            return {"content": content}
        except OSError as e:
            raise HTTPException(status_code=500, detail=f"Error leyendo archivo: {str(e)}") from e

    @router.post("/v1/editor/write")
    def write_file_content(req: FileWriteRequest):
        resolved = (DAIMON_ROOT / req.path).resolve()
        try:
            resolved.relative_to(DAIMON_ROOT.resolve())
        except ValueError:
            # Mismo caso que en read_file_content: el ValueError es la prueba, no la causa.
            raise HTTPException(status_code=403, detail="Acceso denegado: Path traversal") from None
        try:
            resolved.parent.mkdir(parents=True, exist_ok=True)
            write_text(resolved, req.content)
            return {"ok": True}
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Error guardando archivo: {str(e)}") from e

    @router.post("/v1/editor/terminal")
    def run_terminal(req: TerminalRequest):
        cmd = req.command.strip()
        if not cmd:
            return {"stdout": "", "stderr": "Comando vacío", "exit_code": -1}
        folder = _session_folder(req.cwd)
        if folder is None:
            # Correr en la raíz mostraría otro repo en el panel Git (igual que host-rs).
            return {
                "stdout": "",
                "stderr": f"No existe la carpeta {req.cwd!r} o queda fuera de las raíces permitidas.",
                "exit_code": -1,
            }

        # En Windows, usar powershell.exe para ejecutar
        if platform.system() == "Windows":
            shell_args = ["powershell.exe", "-NoProfile", "-Command", cmd]
        else:
            shell_args = ["/bin/bash", "-c", cmd]

        # Schema caps timeout_secs at 30, so a request can only shrink the window.
        timeout = req.timeout_secs or 30
        try:
            res = subprocess.run(
                shell_args,
                cwd=folder,
                capture_output=True,
                text=True,
                timeout=timeout,
                # Como host-rs: un comando no tiene por qué ver las claves del host.
                env=sanitized_child_environment(),
            )
            return {"stdout": res.stdout, "stderr": res.stderr, "exit_code": res.returncode}
        except subprocess.TimeoutExpired as e:
            return {
                "stdout": e.stdout or "",
                "stderr": f"Error: Comando excedió el tiempo límite de {timeout}s\n{e.stderr or ''}",
                "exit_code": -1,
            }
        except Exception as e:
            return {"stdout": "", "stderr": f"Error interno: {str(e)}", "exit_code": -1}

    @router.websocket("/ws/terminal")
    async def websocket_terminal(websocket: WebSocket):
        # Esto abre una shell interactiva con cwd=DAIMON_ROOT. El middleware HTTP
        # NO corre en handshakes WebSocket, así que sin este guard el socket queda
        # sin autenticar (RCE para cualquiera que alcance el puerto, también por
        # un túnel público).
        if not await authorize_websocket(websocket):
            return

        if platform.system() == "Windows":
            shell_args = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass"]
        else:
            shell_args = ["/bin/bash"]

        try:
            proc = await asyncio.create_subprocess_exec(
                *shell_args,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                cwd=str(DAIMON_ROOT),
                env=sanitized_child_environment(),
            )
        except Exception as e:
            try:
                await websocket.send_json({"type": "stderr", "text": f"Error al abrir la consola: {str(e)}\n"})
                await websocket.close()
            except Exception:
                logger.warning("La terminal del Editor no abrió y no hubo a quién decírselo", exc_info=True)
            return

        async def read_stream(stream, stream_type):
            try:
                while True:
                    data = await stream.read(1024)
                    if not data:
                        break
                    text = data.decode("utf-8", errors="replace")
                    await websocket.send_json({"type": stream_type, "text": text})
            except Exception:
                logger.debug("Terminal stream %s closed", stream_type)

        stdout_task = asyncio.create_task(read_stream(proc.stdout, "stdout"))
        stderr_task = asyncio.create_task(read_stream(proc.stderr, "stderr"))

        try:
            while True:
                msg = await websocket.receive_json()
                if msg.get("type") == "input":
                    cmd = msg.get("text", "")
                    if proc.stdin:
                        proc.stdin.write(cmd.encode("utf-8"))
                        await proc.stdin.drain()
        except WebSocketDisconnect:
            pass  # cerraron la terminal: es la forma normal de terminar
        except Exception:
            logger.warning("La terminal del Editor se cortó", exc_info=True)
        finally:
            stdout_task.cancel()
            stderr_task.cancel()
            try:
                proc.terminate()
                await proc.wait()
            except ProcessLookupError:
                pass  # ya había terminado sola
            except PermissionError:
                logger.warning("La consola del Editor quedó abierta: el sistema no dejó cerrarla", exc_info=True)

    @router.get("/v1/tools")
    def list_tools() -> list[dict]:
        """The registered tools (only those whose backing service is configured)."""
        return state.tools.cards()

    @router.post("/v1/tools/{name}/run")
    def run_tool(name: str, params: dict) -> dict:
        """Execute one tool with schema-validated params."""
        try:
            return {"tool": name, "result": state.tools.execute(name, params)}
        except ToolError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    return router
