"""CLI para inspeccionar historial local de chats."""

from __future__ import annotations

import json

import typer
from rich.console import Console
from rich.table import Table

from .history_store import ChatExport, ChatHistoryStore

history_app = typer.Typer(
    no_args_is_help=True, help="Inspeccionar historial local de chats."
)
console = Console()


@history_app.command("list")
def history_list(
    limit: int = typer.Option(20, "--limit", "-n", help="Cantidad de sesiones."),
) -> None:
    """Listar sesiones recientes."""
    rows = ChatHistoryStore.default().list_sessions(limit=limit)
    if not rows:
        console.print("[yellow]No hay historial local todavía.[/]")
        raise typer.Exit(code=0)
    table = Table(title=f"{len(rows)} sesion(es) recientes")
    table.add_column("id", style="cyan")
    table.add_column("inicio")
    table.add_column("mensajes", justify="right")
    table.add_column("titulo")
    for row in rows:
        table.add_row(row.id[:12], row.started_at, str(row.message_count), row.title)
    console.print(table)


@history_app.command("show")
def history_show(
    session_id: str = typer.Argument(..., help="ID o prefijo de la sesion."),
    limit: int = typer.Option(80, "--limit", "-n", help="Cantidad de mensajes."),
) -> None:
    """Mostrar mensajes de una sesión."""
    store = ChatHistoryStore.default()
    full_id = _resolve_session_id(store, session_id)
    messages = store.get_messages(full_id, limit=limit)
    if not messages:
        console.print(f"[yellow]No hay mensajes para {session_id}.[/]")
        raise typer.Exit(code=0)
    for message in messages:
        style = "cyan" if message.role == "user" else "magenta"
        console.print(f"[{style}]{message.role}[/] [dim]{message.created_at}[/]")
        console.print(message.content)
        console.print()


@history_app.command("search")
def history_search(
    query: str = typer.Argument(..., help="Texto a buscar."),
    limit: int = typer.Option(20, "--limit", "-n", help="Cantidad de resultados."),
) -> None:
    """Buscar texto en mensajes via FTS5."""
    hits = ChatHistoryStore.default().search(query, limit=limit)
    if not hits:
        console.print("[yellow]Sin resultados.[/]")
        raise typer.Exit(code=0)
    table = Table(title=f"{len(hits)} resultado(s)")
    table.add_column("sesion", style="cyan")
    table.add_column("rol")
    table.add_column("fecha")
    table.add_column("preview")
    for hit in hits:
        preview = " ".join(hit.content.split())[:120]
        table.add_row(hit.session_id[:12], hit.role, hit.created_at, preview)
    console.print(table)


@history_app.command("stats")
def history_stats() -> None:
    """Mostrar estadísticas del historial local."""
    stats = ChatHistoryStore.default().stats()
    table = Table(title="Historial local")
    table.add_column("métrica", style="cyan")
    table.add_column("valor")
    table.add_row("sesiones", str(stats.session_count))
    table.add_row("mensajes", str(stats.message_count))
    table.add_row("primer inicio", stats.first_started_at or "-")
    table.add_row("último inicio", stats.last_started_at or "-")
    console.print(table)


@history_app.command("export")
def history_export(
    session_id: str = typer.Argument(..., help="ID o prefijo de la sesion."),
    fmt: str = typer.Option("markdown", "--format", "-f", help="markdown o json."),
) -> None:
    """Exportar una sesión a stdout."""
    store = ChatHistoryStore.default()
    full_id = _resolve_session_id(store, session_id)
    exported = store.export_session(full_id)
    if exported is None:
        console.print(f"[yellow]No existe sesión {session_id}.[/]")
        raise typer.Exit(code=1)
    normalized = fmt.strip().lower()
    if normalized in {"markdown", "md"}:
        console.print(_export_markdown(exported))
        return
    if normalized == "json":
        # Salida de máquina: sin wrapping ni estilos de rich.
        typer.echo(json.dumps(_export_dict(exported), ensure_ascii=False, indent=2))
        return
    console.print(f"[red]Formato no soportado: {fmt}[/]")
    raise typer.Exit(code=1)


@history_app.command("delete")
def history_delete(
    session_id: str = typer.Argument(..., help="ID o prefijo de la sesion."),
    confirm: str = typer.Option(
        "",
        "--confirm",
        help="Repetí el mismo ID/prefijo (o ID completo) para confirmar.",
    ),
) -> None:
    """Borrar una sesión del historial local con confirmación explícita."""
    store = ChatHistoryStore.default()
    full_id = _resolve_session_id(store, session_id)
    if confirm not in {session_id, full_id}:
        console.print(f"[yellow]Para borrar, repetí: --confirm {session_id}[/]")
        raise typer.Exit(code=1)
    deleted = store.delete_session(full_id)
    if not deleted.session_deleted:
        console.print(f"[yellow]No existe sesión {session_id}.[/]")
        raise typer.Exit(code=1)
    console.print(
        f"[green]Sesión borrada:[/] {full_id[:12]} ({deleted.message_count} mensajes)"
    )


def _resolve_session_id(store: ChatHistoryStore, prefix: str) -> str:
    sessions = store.list_sessions(limit=200)
    matches = [session.id for session in sessions if session.id.startswith(prefix)]
    if len(matches) == 1:
        return matches[0]
    if not matches:
        return prefix
    console.print(f"[red]Prefijo ambiguo: {prefix}[/]")
    raise typer.Exit(code=1)


def _export_markdown(exported: ChatExport) -> str:
    summary = exported.summary
    lines = [
        f"# {summary.title}",
        "",
        f"- id: {summary.id}",
        f"- started_at: {summary.started_at}",
        f"- ended_at: {summary.ended_at or '-'}",
        f"- message_count: {summary.message_count}",
        "",
    ]
    for message in exported.messages:
        lines.append(f"## {message.role} ({message.created_at})")
        lines.append(message.content)
        lines.append("")
    return "\n".join(lines).strip()


def _export_dict(exported: ChatExport) -> dict[str, object]:
    summary = exported.summary
    return {
        "session": {
            "id": summary.id,
            "title": summary.title,
            "started_at": summary.started_at,
            "ended_at": summary.ended_at,
            "message_count": summary.message_count,
        },
        "messages": [
            {
                "id": message.id,
                "role": message.role,
                "content": message.content,
                "created_at": message.created_at,
                "turn_index": message.turn_index,
            }
            for message in exported.messages
        ],
    }
