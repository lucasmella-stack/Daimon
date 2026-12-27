"""REPL conversacional mínimo. Habla con el endpoint LLM y opcionalmente con misMEM."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from datetime import datetime
from typing import Any

from rich.console import Console
from rich.prompt import Prompt

from .chat_setup import (
    attach_history_hooks,
    resolve_endpoint,
    setup_history,
    setup_tools,
)
from .config import ensure_dirs, memory_endpoint
from .hooks import HookBus
from .llm_client import LlmClient
from .memory_client import MemoryClient
from .session import ChatSession
from .session_summary import attach_session_summary_hook
from .skills import SkillDef, load_skills
from .tool_loop import run_tool_loop
from .tool_registry import LocalToolsProvider, ToolRegistry

console = Console()
log = logging.getLogger("daimon.chat")

SYSTEM_PROMPT = (
    "Sos Daimon, la segunda conciencia del usuario. Respondés en castellano "
    "rioplatense, directo, sin rodeos. Tenés acceso a memoria persistente "
    "compartida con otros agentes."
)

SYSTEM_PROMPT_TOOLS = (
    SYSTEM_PROMPT
    + "\n\nTenés tools disponibles: MCP (memoria persistente: recall, capture, etc.) "
    "y locales (shell_exec, file_read, file_write, grep_search, pytest_run, http_get — "
    "limitados por allowlist, domain allowlist y cwd-lock). "
    "Usalos cuando aporten valor. No los uses para charla trivial."
)


async def _chat_loop(
    local: bool,
    use_memory: bool,
    use_skills: bool,
    use_tools: bool,
    use_history: bool,
) -> None:
    endpoint = resolve_endpoint(local)
    llm = LlmClient(endpoint)
    mem = MemoryClient(memory_endpoint()) if use_memory else None
    skills = load_skills(ensure_dirs().skills_dir) if use_skills else []
    hooks = HookBus()
    history_store, history_session_id = setup_history(use_history)
    if history_store is not None and history_session_id is not None:
        attach_history_hooks(hooks, history_store, history_session_id)

    tool_registry, tools_openai, local_provider = await setup_tools(use_tools)
    sys_prompt = SYSTEM_PROMPT_TOOLS if tools_openai else SYSTEM_PROMPT
    session = ChatSession(system_prompt=sys_prompt)

    try:
        await hooks.emit("session_start", tools_enabled=bool(tools_openai))
        active_mem = await _print_startup(
            endpoint.base_url,
            endpoint.model,
            mem,
            skills if use_skills else None,
            tool_registry,
            local_provider,
            str(history_store.path) if history_store is not None else None,
        )
        if active_mem is not None:
            attach_session_summary_hook(hooks, active_mem, session, history_session_id)
        await _repl(
            llm, active_mem, skills, session, tool_registry, tools_openai, hooks
        )
    finally:
        await hooks.emit("session_end", history_len=len(session.history))
        await llm.aclose()
        if mem:
            await mem.aclose()


async def _print_startup(
    base_url: str,
    model: str,
    mem: MemoryClient | None,
    skills: list[SkillDef] | None,
    tool_registry: ToolRegistry | None,
    local_provider: LocalToolsProvider | None,
    history_path: str | None,
) -> MemoryClient | None:
    console.print(f"[dim]LLM: {base_url} • model={model}[/]")
    if mem:
        ok = await mem.healthy()
        status = "conectada" if ok else "NO disponible"
        console.print(f"[dim]Memoria: {status} ({mem.endpoint.url})[/]")
        if not ok:
            mem = None
    if skills is not None:
        console.print(f"[dim]Skills: {len(skills)} disponibles[/]")
    if tool_registry is not None and local_provider is not None:
        counts = tool_registry.counts()
        console.print(
            f"[dim]Tools: MCP={counts.get('MCP', 0)} + "
            f"locales={counts.get('locales', 0)} (cwd-lock: {local_provider.cwd})[/]"
        )
    if history_path is not None:
        console.print(f"[dim]Historial: {history_path}[/]")
    console.print("[dim]Ctrl+C para salir. /reset para limpiar el contexto.[/]\n")
    return mem


async def _repl(
    llm: LlmClient,
    mem: MemoryClient | None,
    skills: list[SkillDef],
    session: ChatSession,
    tool_registry: ToolRegistry | None,
    tools_openai: list[dict[str, Any]],
    hooks: HookBus,
) -> None:
    while True:
        try:
            user_input = Prompt.ask("[bold cyan]vos[/]")
        except (EOFError, KeyboardInterrupt):
            console.print("\n[dim]chau[/]")
            break

        if not user_input.strip():
            continue
        if user_input.strip() == "/reset":
            session.reset()
            console.print("[dim]contexto reseteado[/]")
            continue

        matched = session.inject_skills_once(skills, user_input)
        if matched:
            console.print(
                f"[dim]skills activos: {', '.join(s.name for s in matched)}[/]"
            )

        if mem and not tools_openai:
            session.add_memory_context(await mem.recall(user_input, limit=3))

        session.add_user(user_input)
        reply = await _reply(llm, session, tool_registry, tools_openai, hooks)
        if reply is None:
            continue

        await _capture_turn(mem, tools_openai, user_input, reply)
        await hooks.emit("turn_end", user_input=user_input, reply=reply)


async def _reply(
    llm: LlmClient,
    session: ChatSession,
    tool_registry: ToolRegistry | None,
    tools_openai: list[dict[str, Any]],
    hooks: HookBus,
) -> str | None:
    console.print("[bold magenta]daimon[/]", end=" ")
    try:
        if tools_openai and tool_registry is not None:
            return await _reply_with_tools(
                llm, session, tool_registry, tools_openai, hooks
            )
        return await _reply_plain(llm, session)
    except Exception as e:
        console.print(f"\n[red]error: {type(e).__name__}: {e}[/]")
        session.pop_last_user()
        return None


async def _reply_with_tools(
    llm: LlmClient,
    session: ChatSession,
    tool_registry: ToolRegistry,
    tools_openai: list[dict[str, Any]],
    hooks: HookBus,
) -> str:
    printed: list[str] = []

    def on_delta(delta: str) -> None:
        printed.append(delta)
        console.print(delta, end="", soft_wrap=True)

    def on_tool_call(name: str, args: dict[str, Any]) -> None:
        console.print(f"[dim]· tool: {name}({list(args.keys())})[/]")

    reply = await run_tool_loop(
        llm,
        registry=tool_registry,
        tools_openai=tools_openai,
        session=session,
        hook_bus=hooks,
        on_delta=on_delta,
        on_tool_call=on_tool_call,
    )
    console.print() if printed else console.print(reply)
    return reply


async def _reply_plain(llm: LlmClient, session: ChatSession) -> str:
    buffer: list[str] = []
    async for delta in llm.stream_chat(session.history):
        console.print(delta, end="", soft_wrap=True)
        buffer.append(delta)
    console.print()
    reply = "".join(buffer).strip()
    session.add_assistant(reply)
    return reply


async def _capture_turn(
    mem: MemoryClient | None,
    tools_openai: list[dict[str, Any]],
    user_input: str,
    reply: str,
) -> None:
    if mem is None or tools_openai or not reply:
        return
    ts = datetime.now().isoformat(timespec="seconds")
    await mem.capture(
        scope="daimon/chat", body=f"[{ts}]\nvos: {user_input}\ndaimon: {reply}"
    )


def run_chat(
    local: bool = False,
    use_memory: bool = True,
    use_skills: bool = True,
    use_tools: bool = False,
    use_history: bool = True,
) -> None:
    with contextlib.suppress(KeyboardInterrupt):
        asyncio.run(
            _chat_loop(
                local=local,
                use_memory=use_memory,
                use_skills=use_skills,
                use_tools=use_tools,
                use_history=use_history,
            )
        )
