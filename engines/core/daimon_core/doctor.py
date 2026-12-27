"""Diagnostico del stack daimon: endpoints, paths, GPU."""

from __future__ import annotations

import json as _json
import logging
import shutil
import subprocess
import time
from dataclasses import asdict, dataclass

import httpx
from rich.console import Console
from rich.table import Table

from .config import ensure_dirs, llm_endpoint, memory_endpoint

console = Console()
log = logging.getLogger("daimon.doctor")


@dataclass(frozen=True)
class CheckResult:
    name: str
    ok: bool
    detail: str


def _check_http(
    url: str,
    timeout: float = 2.0,
    headers: dict[str, str] | None = None,
) -> tuple[bool, str]:
    """GET de healthcheck. `headers` lleva el auth del endpoint, si tiene."""
    try:
        r = httpx.get(url, timeout=timeout, headers=headers or {})
        return r.status_code < 400, f"HTTP {r.status_code}"
    except httpx.HTTPError as e:
        return False, type(e).__name__


def _check_command(cmd: str) -> tuple[bool, str]:
    path = shutil.which(cmd)
    if not path:
        return False, "no encontrado"
    try:
        out = subprocess.run(
            [cmd, "--version"], capture_output=True, text=True, timeout=5
        )
        text = out.stdout or out.stderr
        first = text.splitlines()[0] if text else ""
        return True, first.strip()
    except (subprocess.TimeoutExpired, OSError) as e:
        return False, type(e).__name__


def _check_gpu() -> tuple[bool, str]:
    if not shutil.which("nvidia-smi"):
        return False, "nvidia-smi no disponible"
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,memory.free", "--format=csv,noheader"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        line = out.stdout.strip().splitlines()[0] if out.stdout.strip() else ""
        return bool(line), line or "sin respuesta"
    except (subprocess.TimeoutExpired, OSError) as e:
        return False, type(e).__name__


def run_checks() -> list[CheckResult]:
    p = ensure_dirs()
    llm = llm_endpoint()
    mem = memory_endpoint()

    results: list[CheckResult] = []

    def add(name: str, ok: bool, detail: str) -> None:
        results.append(CheckResult(name, ok, detail))

    add("config dir", p.config_dir.exists(), str(p.config_dir))
    add("data dir", p.data_dir.exists(), str(p.data_dir))
    add("skills dir", p.skills_dir.exists(), str(p.skills_dir))
    add("spores dir", p.spores_dir.exists(), str(p.spores_dir))

    # El doctor tiene que mandar el MISMO auth que el runtime; si no, un endpoint
    # sano detrás de auth se reporta como FAIL (401) y manda a debuggear al vacío.
    ok, det = _check_http(
        llm.base_url.rstrip("/") + "/models", headers=llm.auth_headers()
    )
    add(f"LLM {llm.base_url}", ok, f"model={llm.model} - {det}")

    ok, det = _check_http(mem.url.rstrip("/") + "/", headers=mem.auth_headers())
    add(f"misMEM {mem.url}", ok, det)

    for tool in ("llama-server", "uv", "git", "node"):
        ok, det = _check_command(tool)
        add(tool, ok, det)

    ok, det = _check_gpu()
    add("GPU", ok, det)

    return results


def render_table(results: list[CheckResult]) -> Table:
    table = Table(title="daimon doctor", show_lines=False)
    table.add_column("Check", style="bold")
    table.add_column("Estado")
    table.add_column("Detalle", style="dim")
    for r in results:
        mark = "[green]OK[/]" if r.ok else "[red]FAIL[/]"
        table.add_row(r.name, mark, r.detail)
    return table


def _summary_line(results: list[CheckResult]) -> str:
    fails = [r.name for r in results if not r.ok]
    ts = time.strftime("%H:%M:%S")
    sep = ", "
    if not fails:
        return f"[{ts}] OK ({len(results)} checks)"
    return f"[{ts}] FAIL ({len(fails)}/{len(results)}): {sep.join(fails)}"


def _emit_json(results: list[CheckResult], all_ok: bool) -> None:
    payload = {
        "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "ok": all_ok,
        "results": [asdict(r) for r in results],
    }
    print(_json.dumps(payload, ensure_ascii=False), flush=True)


def run_doctor(json_out: bool = False) -> int:
    results = run_checks()
    all_ok = all(r.ok for r in results)
    if json_out:
        _emit_json(results, all_ok)
    else:
        console.print(render_table(results))
    if not all_ok:
        failed = [r.name for r in results if not r.ok]
        log.warning("doctor checks failed", extra={"failed": failed})
    return 0 if all_ok else 1


def run_doctor_watch(interval: float, json_out: bool = False) -> int:
    last_status: bool | None = None
    last_rc = 0
    try:
        while True:
            results = run_checks()
            all_ok = all(r.ok for r in results)
            last_rc = 0 if all_ok else 1
            if json_out:
                _emit_json(results, all_ok)
            else:
                if last_status is None or last_status != all_ok:
                    console.print(render_table(results))
                console.print(_summary_line(results))
            last_status = all_ok
            time.sleep(interval)
    except KeyboardInterrupt:
        console.print("[dim]watch detenido[/]")
        return last_rc
