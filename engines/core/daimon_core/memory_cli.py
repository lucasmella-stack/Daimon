from __future__ import annotations

import asyncio

import typer
from rich.console import Console
from rich.table import Table

from .config import memory_endpoint
from .memory_client import MemoryClient

memory_app = typer.Typer(no_args_is_help=True, add_completion=False)
console = Console()


@memory_app.command("ping")
def ping() -> None:
    """Verificar que el sidecar de misMEM responde."""

    async def _run() -> None:
        client = MemoryClient(memory_endpoint())
        try:
            ok = await client.healthy()
            console.print(
                "[green]OK[/]" if ok else "[red]FAIL[/]", "—", client.endpoint.url
            )
        finally:
            await client.aclose()

    asyncio.run(_run())


@memory_app.command("capture")
def capture(scope: str, body: str) -> None:
    """Guardar un episodio en misMEM."""

    async def _run() -> None:
        client = MemoryClient(memory_endpoint())
        try:
            ok = await client.capture(scope, body)
            console.print("[green]capturado[/]" if ok else "[red]error[/]")
        finally:
            await client.aclose()

    asyncio.run(_run())


@memory_app.command("recall")
def recall(query: str, scope: str | None = None, limit: int = 5) -> None:
    """Buscar en misMEM (por palabras y por significado)."""

    async def _run() -> None:
        client = MemoryClient(memory_endpoint())
        try:
            hits = await client.recall(query, scope=scope, limit=limit)
            if not hits:
                console.print("[dim]sin resultados[/]")
                return
            table = Table()
            table.add_column("scope")
            table.add_column("score", justify="right")
            table.add_column("body")
            for h in hits:
                preview = h.body[:120] + ("…" if len(h.body) > 120 else "")
                table.add_row(h.scope, f"{h.score:.2f}", preview)
            console.print(table)
        finally:
            await client.aclose()

    asyncio.run(_run())
