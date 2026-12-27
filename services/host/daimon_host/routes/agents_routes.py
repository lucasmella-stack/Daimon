"""Agent endpoints: co-pilot browser, computer-use, code agent, intent routing.

These routes hold no app state — each one resolves its session/agent module
lazily so importing the host never drags in Playwright or UI Automation.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException, Request, Response

from ..schemas import (
    BrowserActionRequest,
    BrowserAgentRequest,
    BrowserPinRequest,
    BrowserResumeRequest,
    CodeAgentRequest,
    IntentRequest,
)

router = APIRouter()


# Co-pilot browser over HTTP: host-rs (:8080) reverse-proxies GET/POST to host-python
# but does NOT proxy WebSockets, so the panel polls /v1/browser/frame and posts actions.
@router.post("/v1/browser/action")
async def browser_action(req: BrowserActionRequest):
    from ..browser_session import get_browser

    session = get_browser()
    try:
        if req.type == "navigate":
            await session.navigate(req.url or "")
        elif req.type == "click":
            await session.click(req.x or 0, req.y or 0)
        elif req.type == "scroll":
            await session.scroll(req.dy if req.dy is not None else 300)
        elif req.type == "type":
            await session.type_text(req.text or "")
        elif req.type == "key":
            await session.key(req.key or "")
        elif req.type == "back":
            await session.back()
        else:
            raise HTTPException(status_code=400, detail=f"acción desconocida: {req.type}")
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001 — surface action errors to the panel
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    return {"url": session.url(), "navigated": session.navigated}


@router.get("/v1/browser/frame")
async def browser_frame():
    from ..browser_session import get_browser

    session = get_browser()
    png = await session.frame()
    if png is None:
        return Response(status_code=204)
    return Response(
        content=png,
        media_type="image/jpeg",
        headers={"X-Browser-Url": session.url(), "Cache-Control": "no-store"},
    )


@router.post("/v1/browser/agent")
async def browser_agent(req: BrowserAgentRequest, request: Request):
    """Daimon drives the shared browser toward a goal (snapshot -> act loop)."""
    from ..browser_agent import run_browser_agent
    from ..browser_session import get_browser

    return await run_browser_agent(
        get_browser(),
        req.goal,
        start_url=req.start_url,
        max_steps=max(1, min(req.max_steps, 15)),
        model=req.model,
        # Con `model="cloud"` contesta la conexión activa (la misma que resuelve los bots).
        connections=getattr(request.app.state, "provider_connections", None),
    )


@router.post("/v1/browser/pin")
async def browser_pin(req: BrowserPinRequest):
    """Persist the current page's cookies + localStorage as a named pin."""
    from ..browser_session import get_browser

    return await get_browser().save_pin(req.name)


@router.get("/v1/browser/pins")
async def browser_pins():
    from ..browser_session import get_browser

    return {"pins": get_browser().list_pins()}


@router.post("/v1/browser/resume")
async def browser_resume(req: BrowserResumeRequest):
    """Restore a pinned session (cookies/localStorage) and reopen its URL."""
    from ..browser_session import get_browser

    try:
        return await get_browser().resume_pin(req.slug)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# --- La ventana activa como texto (AT-SPI en Linux, UIA en Windows): la lee el acompañante. ---
# El modo «compu» del chat usa Hablationx (`/v1/hablationx`): `/screen`, `/agent` y `/stop` eran del agente viejo,
# que no veía la pantalla en Wayland (17/12).
@router.get("/v1/computer/snapshot")
async def computer_snapshot():
    """La ventana activa como texto (controles con su ref): lo que el agente lee antes de actuar."""
    from ..computer_session import get_computer

    return await asyncio.to_thread(get_computer().snapshot)


# --- Autonomous coding agent: edits the real repo (writes/destructive cmds confirm). ---
@router.post("/v1/code/agent")
async def code_agent(req: CodeAgentRequest):
    from ..code_agent import run_code_agent

    return await run_code_agent(
        req.task,
        max_steps=max(1, min(req.max_steps, 20)),
        model=req.model,
        allow_edits=req.allow_edits,
        approved=req.approved,
    )


@router.post("/v1/code/stop")
async def code_stop():
    from ..code_agent import stop

    stop()
    return {"stopped": True}


@router.post("/v1/route/intent")
async def route_intent_endpoint(req: IntentRequest):
    """Classify a chat message -> chat|browser|computer|code (+ goal) for dispatch."""
    from ..intent_router import route_intent

    return await asyncio.to_thread(route_intent, req.message, model=req.model)
