"""Tools locales: dispatch e implementación, encima del sandbox.

Mismo shape de `mcp_tools.McpTool` para integrar transparente en el tool-loop
del chat: el LLM no distingue MCP de local, solo ve tools con name/description/schema.

La superficie de seguridad (allowlists, cwd-lock, caps) vive en `tools_sandbox`;
el contrato JSON Schema que ve el modelo, en `tools_schema`.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import re
import signal
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

from .mcp_tools import McpTool
from .tools_sandbox import (
    DEFAULT_ALLOWLIST,
    DEFAULT_HTTP_ALLOWLIST,
    DEFAULT_TIMEOUT_S,
    MAX_BYTES,
    bounded_int,
    format_process_output,
    is_command_allowed,
    is_host_allowed,
    iter_search_files,
    pytest_command,
    resolve_in_cwd,
)
from .tools_schema import build_tool_schemas

log = logging.getLogger("daimon.tools_local")

__all__ = ["MAX_BYTES", "LocalToolRegistry"]


def _kill_process_group(proc: asyncio.subprocess.Process) -> None:
    """Mata al hijo y a sus descendientes; corren en su propio grupo."""
    if os.name == "nt":
        proc.kill()
        return
    with contextlib.suppress(ProcessLookupError):
        os.killpg(proc.pid, signal.SIGKILL)


@dataclass(frozen=True)
class LocalToolRegistry:
    """Ejecuta las tools locales dentro del sandbox configurado por env."""

    cwd: Path
    allowlist: tuple[str, ...]
    http_allowlist: tuple[str, ...] = field(default_factory=tuple)
    timeout_s: float = DEFAULT_TIMEOUT_S
    _tools: tuple[McpTool, ...] = field(default_factory=tuple, repr=False)

    @classmethod
    def from_env(cls) -> LocalToolRegistry:
        """Construye el registry leyendo cwd-lock y allowlists del entorno."""
        cwd = Path(os.environ.get("DAIMON_TOOLS_CWD") or os.getcwd()).resolve()
        raw = os.environ.get("DAIMON_TOOLS_ALLOWLIST", DEFAULT_ALLOWLIST)
        http_raw = os.environ.get("DAIMON_HTTP_ALLOWLIST", DEFAULT_HTTP_ALLOWLIST)
        allow = tuple(p.strip() for p in raw.split(",") if p.strip())
        http_allow = tuple(p.strip().lower() for p in http_raw.split(",") if p.strip())
        return cls(
            cwd=cwd,
            allowlist=allow,
            http_allowlist=http_allow,
            _tools=build_tool_schemas(),
        )

    def discover(self) -> list[McpTool]:
        """Lista las tools locales publicadas al modelo."""
        return list(self._tools)

    def has(self, name: str) -> bool:
        """Indica si `name` es una tool local."""
        return any(t.name == name for t in self._tools)

    async def call(self, name: str, args: dict[str, Any]) -> str:
        """Despacha una tool local por nombre. Devuelve texto (nunca lanza)."""
        if name == "shell_exec":
            return await self._shell_exec(str(args.get("command", "")))
        if name == "file_read":
            return self._file_read(str(args.get("path", "")))
        if name == "file_write":
            return self._file_write(
                str(args.get("path", "")), str(args.get("content", ""))
            )
        if name == "grep_search":
            return self._grep_search(
                pattern=str(args.get("pattern", "")),
                raw_path=str(args.get("path", ".")),
                max_matches=bounded_int(args.get("max_matches"), default=50, upper=200),
            )
        if name == "pytest_run":
            return await self._pytest_run(str(args.get("target", "tests")))
        if name == "http_get":
            return await self._http_get(str(args.get("url", "")))
        return f"error: tool local desconocido: {name}"

    async def _shell_exec(self, command: str) -> str:
        cmd = command.strip()
        if not cmd:
            return "error: command vacío"
        if not is_command_allowed(cmd, self.allowlist):
            return (
                "error: comando bloqueado por allowlist "
                f"(prefijos: {', '.join(self.allowlist)})"
            )
        try:
            proc = await asyncio.create_subprocess_shell(
                cmd,
                cwd=str(self.cwd),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                start_new_session=True,
            )
            stdout, stderr = await asyncio.wait_for(
                proc.communicate(), timeout=self.timeout_s
            )
        except TimeoutError:
            _kill_process_group(proc)
            await proc.wait()
            return f"error: timeout tras {self.timeout_s}s"
        except OSError as e:
            return f"error: OSError: {e}"
        return format_process_output(proc.returncode, stdout, stderr)

    def _file_read(self, raw_path: str) -> str:
        p = self._resolve(raw_path)
        if isinstance(p, str):
            return p
        try:
            data = p.read_bytes()[:MAX_BYTES]
        except OSError as e:
            return f"error: {type(e).__name__}: {e}"
        return data.decode("utf-8", errors="replace")

    def _file_write(self, raw_path: str, content: str) -> str:
        p = self._resolve(raw_path)
        if isinstance(p, str):
            return p
        payload = content.encode("utf-8")[:MAX_BYTES]
        try:
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(payload)
        except OSError as e:
            return f"error: {type(e).__name__}: {e}"
        return f"ok: {len(payload)} bytes escritos en {p.relative_to(self.cwd)}"

    def _grep_search(self, pattern: str, raw_path: str, max_matches: int) -> str:
        if not pattern.strip():
            return "error: pattern vacío"
        target = self._resolve(raw_path or ".")
        if isinstance(target, str):
            return target
        if not target.exists():
            return f"error: path no existe: {raw_path}"
        try:
            rx = re.compile(pattern, re.IGNORECASE)
        except re.error as e:
            return f"error: regex inválida: {e}"

        matches: list[str] = []
        for path in iter_search_files(target):
            rel = path.relative_to(self.cwd).as_posix()
            try:
                text = path.read_bytes()[:MAX_BYTES].decode("utf-8", errors="replace")
            except OSError:
                continue
            for line_no, line in enumerate(text.splitlines(), start=1):
                if rx.search(line):
                    matches.append(f"{rel}:{line_no}: {line[:500]}")
                    if len(matches) >= max_matches:
                        return "\n".join(matches)
        return "\n".join(matches) if matches else "sin resultados"

    async def _pytest_run(self, raw_target: str) -> str:
        target = self._resolve_pytest_target(raw_target)
        if target.startswith("error:"):
            return target
        command = pytest_command(target)
        try:
            proc = await asyncio.create_subprocess_exec(
                *command,
                cwd=str(self.cwd),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                start_new_session=True,
            )
            stdout, stderr = await asyncio.wait_for(
                proc.communicate(), timeout=self.timeout_s
            )
        except TimeoutError:
            _kill_process_group(proc)
            await proc.wait()
            return f"error: timeout tras {self.timeout_s}s"
        except OSError as e:
            return f"error: OSError: {e}"
        return format_process_output(proc.returncode, stdout, stderr)

    async def _http_get(self, raw_url: str) -> str:
        url = raw_url.strip()
        parsed = urlparse(url)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            return "error: url inválida (solo http/https)"
        if not is_host_allowed(parsed.hostname, self.http_allowlist):
            return (
                "error: host bloqueado por allowlist "
                f"(hosts: {', '.join(self.http_allowlist)})"
            )
        try:
            async with httpx.AsyncClient(
                timeout=self.timeout_s, follow_redirects=False
            ) as client:
                response = await client.get(url)
        except httpx.HTTPError as e:
            return f"error: HTTPError: {e}"
        body = response.text[:MAX_BYTES]
        ctype = response.headers.get("content-type", "")
        return f"status={response.status_code}\ncontent-type: {ctype}\nbody:\n{body}"

    def _resolve(self, raw_path: str) -> Path | str:
        return resolve_in_cwd(self.cwd, raw_path)

    def _resolve_pytest_target(self, raw_target: str) -> str:
        target = raw_target.strip() or "tests"
        if target.startswith("-"):
            return "error: target pytest inválido"
        path_part, sep, selector = target.partition("::")
        resolved = self._resolve(path_part)
        if isinstance(resolved, str):
            return resolved
        if not resolved.exists():
            return f"error: target pytest no existe: {path_part}"
        rel = resolved.relative_to(self.cwd).as_posix()
        return rel + (sep + selector if sep else "")
