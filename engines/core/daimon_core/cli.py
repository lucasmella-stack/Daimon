from __future__ import annotations

import typer
from rich.console import Console
from rich.table import Table

from . import __version__
from .chat import run_chat
from .config import ensure_dirs
from .doctor import run_doctor, run_doctor_watch
from .history_cli import history_app
from .logging_setup import configure_logging
from .memory_cli import memory_app
from .skills import load_skills

configure_logging()

app = typer.Typer(
    name="daimon",
    help="Daimon: tu segunda conciencia. Agente local con memoria persistente.",
    no_args_is_help=True,
    add_completion=False,
)
app.add_typer(
    memory_app, name="memory", help="Inspeccionar la memoria persistente (misMEM)."
)
app.add_typer(
    history_app, name="history", help="Inspeccionar historial local de chats."
)

skills_app = typer.Typer(
    no_args_is_help=True, help="Listar e inspeccionar skills instalados."
)
app.add_typer(skills_app, name="skills")

console = Console()


@app.command()
def version() -> None:
    """Mostrar la version instalada."""
    console.print(f"daimon-core [bold cyan]{__version__}[/]")


@app.command()
def doctor(
    watch: bool = typer.Option(
        False, "--watch", "-w", help="Loop continuo hasta Ctrl+C."
    ),
    interval: float = typer.Option(
        5.0, "--interval", "-i", help="Segundos entre chequeos."
    ),
    json_out: bool = typer.Option(
        False, "--json", help="Salida JSON (machine-readable)."
    ),
) -> None:
    """Diagnosticar el stack (LLM, memoria, paths, GPU). Exit code !=0 si algo falla."""
    rc = (
        run_doctor_watch(interval, json_out=json_out)
        if watch
        else run_doctor(json_out=json_out)
    )
    raise typer.Exit(code=rc)


@app.command()
def chat(
    local: bool = typer.Option(False, "--local", help="Forzar uso del LLM local."),
    no_memory: bool = typer.Option(
        False, "--no-memory", help="Deshabilitar memoria persistente para esta sesion."
    ),
    no_skills: bool = typer.Option(
        False, "--no-skills", help="No cargar skills al system prompt."
    ),
    no_history: bool = typer.Option(
        False, "--no-history", help="No guardar historial local de esta sesion."
    ),
    tools: bool = typer.Option(
        False,
        "--tools",
        help="Habilitar tool-calling: MCP + locales (shell/file con allowlist).",
    ),
) -> None:
    """Arrancar una conversacion REPL con el daimon."""
    run_chat(
        local=local,
        use_memory=not no_memory,
        use_skills=not no_skills,
        use_tools=tools,
        use_history=not no_history,
    )


@skills_app.command("list")
def skills_list() -> None:
    """Listar skills disponibles en ~/.local/share/daimon/skills/."""
    skills_dir = ensure_dirs().skills_dir
    skills = load_skills(skills_dir)
    if not skills:
        console.print("[yellow]No hay skills instalados.[/]")
        console.print(f"[dim]Buscá en: {skills_dir}[/]")
        raise typer.Exit(code=0)
    table = Table(title=f"{len(skills)} skill(s) disponibles")
    table.add_column("nombre", style="cyan")
    table.add_column("descripción")
    table.add_column("triggers", style="dim")
    for s in skills:
        triggers = ", ".join(s.trigger_patterns) if s.trigger_patterns else "(siempre)"
        table.add_row(s.name, s.description, triggers)
    console.print(table)


@skills_app.command("show")
def skills_show(
    name: str = typer.Argument(..., help="Nombre exacto del skill."),
) -> None:
    """Mostrar el cuerpo completo de un skill."""
    skills = load_skills(ensure_dirs().skills_dir)
    match = next((s for s in skills if s.name == name), None)
    if match is None:
        console.print(f"[red]No existe skill '{name}'.[/]")
        raise typer.Exit(code=1)
    console.print(f"[bold cyan]{match.name}[/] — {match.description}")
    console.print(f"[dim]{match.path}[/]\n")
    console.print(match.body)


if __name__ == "__main__":
    app()
