"""Daimon host HTTP service (FastAPI).

Exposes the host's foundational endpoints (health, hardware-aware model
recommendation, escalation policy) and an OpenAI-compatible chat endpoint backed
by a pluggable Backend. The escalation policy is enforced here: when the backend
signals uncertainty (or too many errors), the configured mode decides whether to
answer locally, admit uncertainty, ask the user, or escalate to a cloud backend.

This module is the wiring layer: `create_app` builds the shared `AppState` and
mounts the route modules. The logic lives next door — `escalation.py` (routing
heuristics), `provider_config.py` (cloud config), `chat_support.py`
(memory/knowledge/SSE), `presets.py`/`schemas.py` (tables and wire formats),
and `routes/` (endpoint groups).
"""

from __future__ import annotations

import logging
import os
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware

from . import model_download, standby
from .agent_context import AgentContextStore, build_agent_context_router
from .agent_kernel import AgentKernelStore, build_agent_kernel_router
from .agent_kernel.session_prs import SessionPrLookup
from .agent_runtime import AgentKernelWorker, AgentTaskExecutor, embedded_worker_enabled
from .api_key import expected_key, local_bootstrap_allowed
from .app_state import AppState
from .approval_key import ensure_approval_key
from .auth_middleware import RequireApiKeyMiddleware
from .auth_routes import AuthStore, GithubClient, build_auth_router
from .backends import Backend, ChatMessage, build_cloud_backend, build_local_backend
from .bots.proposals import MailProposals
from .bots.routes import build_bots_router
from .bots.server_tools import ServerTools
from .bots.store import DEFAULT_MODEL_REF, BotStore, normalizar_cuenta
from .capabilities import ProductProfile, resolve_product_profile

# Backwards-compat re-exports: these all lived in server.py before the split
# and tests/external callers import them from here. Keep this list in sync
# with the modules that now own them.
from .chat_support import (  # noqa: F401
    _MISMEM,
    ChatPhaseEvent,
    ChatTurnComplete,
    _build_auto_router,
    _fetch_tool_knowledge,
    _sse_chat_chunks,
    _sse_phase_chunk,
)
from .cloud_models import clear_cache as clear_cloud_models
from .coding_workflow import (
    CodingWorkflowService,
    build_coding_workflow_router,
    external_roots_from_env,
)
from .config import CloudConfig, HostConfig, default_config_path, load_config, save_config
from .d_control_client import load_d_control_config
from .d_control_gate import start_d_control_gate
from .escalation import (  # noqa: F401
    ResolvedReply,
    _cloud_error_summary,
    _cloud_model_override,
    _generate_cloud,
    _last_user_text,
    _looks_like_low_value_memory,
    _policy_for_request,
    _resolve_action,
    _wants_renderable_artifact,
)
from .hablationx.manager import HablationxManager, set_shared_manager, show_log
from .hablationx.policy import default_snapshot_provider
from .hablationx.routes import build_hablationx_router
from .hardware import probe
from .http_client import host_rs_url
from .mismem_client import load_mismem_mcp_config
from .mismem_viewer_gate import start_mismem_viewer_gate
from .monkeygrab_rag import MonkeyGrabRagEngine
from .origins import (
    ALLOWED_ORIGINS,
    allowed_origin_regex,
    local_browser_origin,
    local_host_header,
)
from .paths import DAIMON_ROOT, _knowledge_spore_dir  # noqa: F401
from .phone.routes import build_phone_router, door_bind, door_enabled, door_port
from .phone.store import PhoneStore
from .policy import EscalationMode, EscalationPolicy
from .presets import (  # noqa: F401
    _CLOUD_GENERIC_MODEL_IDS,
    _CLOUD_PROVIDER_MODEL_IDS,
    _CLOUD_PROVIDER_PRESETS,
    _CLOUD_SELECTABLE_MODEL_IDS,
    _PROVIDER_PRESETS,
)
from .project_rag import ProjectStore, RagEngine
from .provider_config import (  # noqa: F401
    _cloud_backend_from_config,
    _cloud_config_from_update,
    _cloud_status,
)
from .provider_connect_tool import ProviderConnector
from .provider_connections import ProviderConnectionStore
from .reasoning_variants import start_background_refresh
from .recommender import recommend
from .routes.agents_routes import router as agents_router
from .routes.chat_routes import build_chat_router
from .routes.cloud_routes import build_cloud_router
from .routes.computer_runs import build_computer_runs_router
from .routes.connector_routes import build_connector_router
from .routes.d_control_routes import build_d_control_router
from .routes.editor_routes import build_editor_router
from .routes.kernel_routes import build_router as build_kernel_router
from .routes.local_models_routes import build_local_models_router
from .routes.memory_viewer_routes import build_memory_viewer_router
from .routes.models_routes import build_models_router, complete_raw
from .routes.observer_routes import build_observer_router
from .routes.projects_routes import build_projects_router
from .routes.provider_connections_routes import build_provider_connections_router
from .routes.reasoning_routes import build_reasoning_router
from .routes.senses_routes import build_senses_router
from .routes.spores_routes import build_spores_router
from .routes.system_routes import build_system_router
from .routes.traje_routes import build_traje_router
from .routes.workspace_routes import build_workspace_router
from .schemas import (  # noqa: F401
    BrowserActionRequest,
    BrowserAgentRequest,
    BrowserPinRequest,
    BrowserResumeRequest,
    CloudProviderUpdate,
    CodeAgentRequest,
    CompileSporeRequest,
    IntentRequest,
    OAIChatRequest,
    OAIMessage,
    PolicyUpdate,
    ProposalScanRequest,
    UpdateActiveSporesRequest,
)
from .tools import ToolRegistry, build_default_registry
from .tools.choose_models import NAME as CHOOSE_TOOL_NAME
from .tools.choose_models import build_choose_models_tool
from .tools.connect_provider import NAME as CONNECT_TOOL_NAME
from .tools.connect_provider import build_connect_tool
from .vision_captioner import VisionCaptioner, VisionCaptionerError, build_vision_captioner

# La lista de orígenes vive en origins.py: la comparte este CORS con la
# loopback exemption de auth_middleware.py, y espeja a host-rs (auth.rs).
_ALLOWED_ORIGINS = ALLOWED_ORIGINS

# Sentinel: distinguishes "cloud backend not provided" (use env factory) from
# an explicit None (caller wants no cloud backend).
_UNSET: Any = object()


def _build_state(
    *,
    local_backend: Backend | None,
    cloud_backend: Backend | None,
    vision_captioner: VisionCaptioner | None,
    config_path: Path | None,
    tool_registry: ToolRegistry | None,
    rag_engine: RagEngine | None,
) -> AppState:
    """Resolve injected backends / env fallbacks into the shared app state."""
    if local_backend is not None:
        local, backend_status = local_backend, local_backend.name
    else:
        local, backend_status = build_local_backend()

    if cloud_backend is _UNSET:
        cfg = load_config(config_path)
        # The UI (PUT /v1/cloud -> host.json) is the primary path and wins; env
        # (DAIMON_CLOUD_*) is only a fallback for headless setups with no UI.
        cloud_backend = _cloud_backend_from_config(cfg.cloud) or build_cloud_backend()

    if vision_captioner is _UNSET:
        vision_captioner = build_vision_captioner()

    # cre-allucination auto-routing: when the local backend can swap spores, wire
    # the orchestrator so each chat turn loads the spore host-rs picks. Best-effort
    # — if host-rs is down the chat falls back to the active spore / base model.
    auto_router = _build_auto_router(local)
    tools = tool_registry if tool_registry is not None else build_default_registry()

    # Un solo registro de conexiones para todo el proceso: las rutas lo
    # administran y el agente nativo resuelve su endpoint desde el mismo objeto.
    provider_connections = ProviderConnectionStore(config_path=config_path)
    if tools.get(CONNECT_TOOL_NAME) is None:
        # «Conectate a Groq con /ruta/clave.txt» desde la Charla: la clave la lee el host, no el modelo.
        tools.register(build_connect_tool(ProviderConnector(provider_connections)))
    if tools.get(CHOOSE_TOOL_NAME) is None:
        # «Agregá muse ember de aimlapi al selector» desde la Charla: lo mismo que tildar en la cajita.
        tools.register(build_choose_models_tool(provider_connections))

    return AppState(
        local=local,
        backend_status=backend_status,
        cloud_backend=cloud_backend,
        vision_captioner=vision_captioner,
        auto_router=auto_router,
        tools=tools,
        config_path=config_path,
        provider_connections=provider_connections,
        rag_engine=rag_engine,
    )


def _redirect_correo() -> str:
    """La URL a la que Google devuelve la conexión: el puerto donde escucha host-rs, que es el que ve el navegador.

    Orden: el puerto de DAIMON_HOST_RS_URL si está, si no DAIMON_HOST_PORT, si no 8180.
    """
    puerto = None
    if os.environ.get("DAIMON_HOST_RS_URL", "").strip():
        try:
            puerto = urlsplit(host_rs_url()).port
        except ValueError:
            puerto = None
    if puerto is None:
        puerto = os.environ.get("DAIMON_HOST_PORT", "").strip() or "8180"
    return f"http://127.0.0.1:{puerto}/v1/mail/oauth/callback"


def _redirect_outlook() -> str:
    """La vuelta del inicio de sesión de Microsoft. Azure tiene registrado este camino en 127.0.0.1 (el puerto
    no cuenta en loopback), así que el camino no puede cambiar sin cambiarlo también allá."""
    return _redirect_correo().replace("/v1/mail/oauth/callback", "/v1/mail/outlook/callback")


def _redirect_mcp() -> str:
    """La vuelta del inicio de sesión MCP: el mismo puerto que ve el navegador, como la de Gmail."""
    return _redirect_correo().replace("/v1/mail/oauth/callback", "/v1/mcp/oauth/callback")


def _cuentas_de_correo_para_bots(imap: Any = None) -> Callable[[], list[str]] | None:
    """Las cuentas de correo que un bot puede llevar (Gmail y las IMAP), leídas en cada pedido.

    None si el host no tiene correo (falta `cryptography`): los bots arrancan igual y no
    hay cuentas para asignar. Con la bóveda cerrada la lista sale vacía, no un error.
    """
    try:
        from .mail.vault import MailVault, VaultLocked
    except ImportError as exc:
        # Como en el bloque de correo de `create_app`: sólo se tolera `cryptography` faltante.
        if not (exc.name or "").startswith("cryptography"):
            raise
        return None
    vault = MailVault()

    def cuentas() -> list[str]:
        try:
            gmail = [] if vault.locked() else [cuenta.email for cuenta in vault.accounts()]
        except VaultLocked:
            gmail = []
        try:
            otras = [] if imap is None or imap.locked() else [c.email for c in imap.accounts() if c.email not in gmail]
        except VaultLocked:
            otras = []
        return gmail + otras

    return cuentas


def _cuentas_gmail(vault: Any) -> set[str]:
    """Las direcciones de Gmail conectadas; vacío si la bóveda no se puede leer."""
    from .mail.vault import VaultLocked

    try:
        return {cuenta.email for cuenta in vault.accounts()}
    except VaultLocked:
        return set()


#: Lo que lee el bot cuando la foto no se pudo mirar: que lo diga, no que invente.
PHOTO_UNSEEN = "[La persona mandó una foto, pero ahora no se pudo mirar. Decíselo y pedile que la describa.]"


def _local_bot_photo_reader(state: AppState) -> Callable[[str], str | None]:
    """Una foto para un bot con modelo local, como la recibe la charla: descrita por la visión local.

    En Daimon-O el que conversa no ve; las imágenes las leen otros dos modelos del núcleo
    (`vision_captioner.py`). Si el modelo local sí ve (Gemma 4 E4B), la foto viaja tal cual.
    """

    def describe(image: str) -> str | None:
        if getattr(state.local, "supports_vision", False):
            return None
        captioner = state.vision_captioner
        if captioner is not None:
            try:
                return (
                    "[Descripción de la foto que mandó la persona (la hizo un modelo de visión local): "
                    f"{captioner.caption(image)}]"
                )
            except VisionCaptionerError:
                logging.getLogger(__name__).warning("no se pudo mirar la foto para el bot", exc_info=True)
        return PHOTO_UNSEEN

    return describe


def _boveda_cookies_o_nada(config_path: Path) -> Any:
    """Las sesiones importadas (para llevarlas a la computadora de un bot), o None sin `cryptography`."""
    try:
        from .cookies_navegador import BovedaCookies
    except ImportError:
        return None
    return BovedaCookies(config_path)


def _computadora_del_bot(computadoras: Any, boveda: Any = None) -> Callable[[str], Any] | None:
    """Las herramientas de la computadora de un bot, si tiene una creada (encendida o no)."""
    if computadoras is None:
        return None
    from .bots.computer_tools import ComputerTools

    def armar(bot_id: str) -> ComputerTools | None:
        try:
            existe = computadoras.estado(bot_id).existe
        except Exception:  # noqa: BLE001 - sin Docker, el bot sigue sin computadora
            return None
        return ComputerTools(computadoras, bot_id, boveda=boveda) if existe else None

    return armar


def _cloud_if_nobody_chose(state: AppState) -> None:
    """Sin un modelo en esta PC, contesta la nube que se conectó: antes seguía el local, que no estaba.

    Sólo si nadie eligió todavía, que es cuando nace `host.json`: a quien dijo «En mi PC» no se le manda
    nada afuera, aunque el modelo se le esté bajando."""
    from . import usar_modelo

    if (state.config_path or default_config_path()).exists() or usar_modelo.has_local_model():
        return
    save_config(HostConfig(policy=EscalationPolicy(mode=EscalationMode.CLOUD_ALWAYS)), state.config_path)


def _default_bot_model(state: AppState) -> str:
    """Con qué piensan los bots si nadie lo eligió: el modelo de esta PC. Quien instaló sólo con la nube
    no tiene ninguno y su primer bot no contestaba: ése va con la nube, como su Charla."""
    from . import usar_modelo

    cloud = state.config().policy.mode is EscalationMode.CLOUD_ALWAYS
    return "cloud" if cloud and not usar_modelo.has_local_model() else DEFAULT_MODEL_REF


def _mcp_del_bot(store: BotStore, conexiones: Any, propuestas: Any = None) -> Callable[[str], Any] | None:
    """Las herramientas MCP del bot de un hilo: None sin MCP en el host o sin servidores habilitados."""
    if conexiones is None:
        return None
    from .bots.mcp_tools import McpTools

    def herramientas(thread_id: str) -> Any:
        bot = store.get_bot(thread_id)
        if bot is None or bot["archived"] or not bot.get("mcp_servers"):
            return None
        proponer = (lambda srv, tool, args: propuestas.propose(thread_id, srv, tool, args)) if propuestas else None
        return McpTools(conexiones, bot["mcp_servers"], proponer=proponer)

    return herramientas


def _buzon_imap(imap: Any, cuenta: str) -> Any:
    from .bots.mail_tools import CuentaNoDisponible
    from .mail.imap import ImapMailBox
    from .mail.vault import VaultLocked

    if imap is None:
        raise CuentaNoDisponible("desconocido")
    try:
        estados = {c.email: c.status for c in imap.accounts()}
        if cuenta not in estados:
            raise CuentaNoDisponible("desconocido")
        if estados[cuenta] != "ok":
            raise CuentaNoDisponible("reconectar")
        return ImapMailBox(imap.get(cuenta), boveda=imap)
    except (VaultLocked, KeyError, ValueError, TypeError):
        raise CuentaNoDisponible("desconocido") from None


def _retirar_correo_de_bots(app: FastAPI, cuenta: str) -> None:
    """Retira lo pendiente de una cuenta quitada. Sin propuestas (sin correo en el host), no hay nada."""
    propuestas = getattr(app.state, "bot_proposals", None)
    if propuestas is not None:
        propuestas.withdraw_for_account(cuenta)


def _buzon_de_correo_para_bots(store: BotStore, mail: Any, vault: Any, imap: Any = None) -> Callable[..., Any] | None:
    """El buzón de una cuenta del bot de un hilo (Gmail o IMAP); sin cuenta pedida, la primera. None si la
    cuenta no es del bot, si no tiene ninguna o si el host no tiene correo.

    La cuenta se mira en la bóveda en cada turno. Una cuenta que hay que reconectar, o que ya no está, lanza
    `CuentaNoDisponible` con el motivo: el turno lo dice. Sin `cryptography` no hay buzón (`mail` es None).
    """
    if mail is None or vault is None:
        return None
    from .bots.mail_tools import CuentaNoDisponible
    from .mail.gmail import GmailMailBox
    from .mail.vault import VaultLocked

    cajas: dict[str, Any] = {}
    cierre = threading.Lock()

    def buzon(thread_id: str, cuenta: str | None = None) -> Any:
        bot = store.get_bot(thread_id)
        # Un bot archivado no abre su correo: ni para leer ni para mandar lo aprobado.
        if bot is None or bot["archived"]:
            return None
        suyas = bot["mail_accounts"]
        # Sin pedir una, la primera; una que no le dio la persona no se abre nunca.
        cuenta = normalizar_cuenta(cuenta) if cuenta else (suyas[0] if suyas else "")
        if not cuenta or cuenta not in suyas:
            return None
        try:
            estados = {c.email: c.status for c in vault.accounts()}
        except VaultLocked:
            estados = {}
        if cuenta not in estados:
            # No es de Gmail: puede ser una cuenta IMAP. Se arma en cada turno, así una contraseña
            # nueva (reconectar) se usa sin reiniciar nada.
            return _buzon_imap(imap, cuenta)
        if estados[cuenta] != "ok":
            raise CuentaNoDisponible("reconectar")
        with cierre:
            if cuenta not in cajas:
                cajas[cuenta] = GmailMailBox(mail, cuenta)
            return cajas[cuenta]

    return buzon


def _cloud_module_writer(state: AppState):  # noqa: ANN202 — el tipo es el `CloudWriter` del router del kernel
    """La nube como redactora de un módulo nuevo, para quien la elija en el formulario (Lucas,
    29/11: «lo que se elija»). Por defecto redacta el modelo local: con la nube, el pedido y la
    documentación salen de la máquina. Se mira en cada pedido: la nube se puede conectar o sacar
    con la app abierta."""

    def current():  # noqa: ANN202
        cloud = state.cloud_backend
        if cloud is None:
            return None

        def write(messages: list[dict[str, str]]) -> tuple[str, str]:
            result = cloud.generate([ChatMessage(role=m["role"], content=m["content"]) for m in messages])
            return result.content or "", str(result.model_id or "la nube")

        return str(getattr(cloud, "model_id", None) or "la nube"), write

    return current


def _paired_phones(app: FastAPI) -> list[str] | None:
    """Los teléfonos emparejados con esta PC; `None` si el host no lleva la cuenta."""
    store = getattr(app.state, "phone_store", None)
    return None if store is None else [device["id"] for device in store.devices()]


def _cuidador_de_la_pc(state: AppState):  # noqa: ANN202 — el `Cuidador` se importa adentro
    """Quién cuida la PC (`traje_cuidador`): redacta los avisos del traje con el modelo elegido.

    `local` es el motor local y `nube` el modelo de la conexión activa, por la puerta cruda de siempre.
    """
    from .routes.traje_routes import config_dir
    from .traje_cuidador import Cuidador

    def completar(modelo: str, mensajes: list[dict[str, str]]) -> str:
        if modelo == "nube":
            cloud = state.cloud_backend
            if cloud is None:
                raise RuntimeError("no hay una conexión de nube activa")
            return complete_raw(state, cloud.model_id, mensajes, max_tokens=2000)
        return complete_raw(state, "local", mensajes, max_tokens=400)

    return Cuidador(config=config_dir, completar=completar)


def create_app(
    *,
    local_backend: Backend | None = None,
    cloud_backend: Backend | None = _UNSET,
    vision_captioner: VisionCaptioner | None = _UNSET,
    config_path: Path | None = None,
    tool_registry: ToolRegistry | None = None,
    auth_store: AuthStore | None = None,
    github_client: GithubClient | None = None,
    profile: str | None = None,
    rag_engine: RagEngine | None = None,
) -> FastAPI:
    """Build the host FastAPI app with injectable backends and config path."""
    cloud_backend_was_injected = cloud_backend is not _UNSET
    product_profile: ProductProfile = resolve_product_profile(profile)
    app = FastAPI(title="Daimon Host", version="0.1.0")
    app.state.product_profile = product_profile
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_ALLOWED_ORIGINS,
        allow_origin_regex=allowed_origin_regex(),
        allow_methods=["GET", "PUT", "POST", "PATCH", "DELETE"],
        allow_headers=["*"],
    )
    # DAIMON_API_KEY unset -> disabled (see auth_middleware.py); mirrors
    # host-rs's auth.rs so both backends enforce the identical contract.
    app.add_middleware(RequireApiKeyMiddleware)
    # Account bootstrap stays on the Python host, which host-rs already proxies
    # at :8080 for both the desktop and the phone.
    accounts = auth_store or AuthStore()
    app.include_router(build_auth_router(store=accounts, github_client=github_client))
    if rag_engine is None and product_profile.module_enabled("projects"):
        rag_engine = MonkeyGrabRagEngine(
            ProjectStore(),
            base_url=os.environ.get(
                "DAIMON_MONKEYGRAB_URL",
                f"http://127.0.0.1:{os.environ.get('DAIMON_MONKEYGRAB_PORT', '5050')}",
            ),
            token=os.environ.get("DAIMON_MONKEYGRAB_TOKEN", ""),
            # The launcher exports the pin of the profile it started (full main
            # or the rag-lite branch); unset falls back to monkeygrab.pin.
            pin_path=Path(os.environ["DAIMON_MONKEYGRAB_PIN"]) if os.environ.get("DAIMON_MONKEYGRAB_PIN") else None,
        )
    state = _build_state(
        local_backend=local_backend,
        cloud_backend=cloud_backend,
        vision_captioner=vision_captioner,
        config_path=config_path,
        tool_registry=tool_registry,
        rag_engine=rag_engine,
    )

    def release_readiness() -> dict[str, object]:
        memory = _MISMEM.status()
        known = {
            "mismem": bool(memory["configured"] and memory["reachable"] is True),
            "cloud_provider": state.cloud_backend is not None,
            "api_key": bool(os.environ.get("DAIMON_API_KEY", "").strip()),
        }
        requirements = {name: known.get(name, False) for name in product_profile.release_requirements}
        return {"ready": all(requirements.values()), "requirements": requirements}

    @app.get("/health")
    def health() -> dict:
        hw = probe()
        memory = _MISMEM.status()
        return {
            "status": "ok",
            "product_profile": product_profile.id,
            "release": release_readiness(),
            "hardware": {
                "gpu_name": hw.gpu_name,
                "vram_gb": hw.vram_gb,
                "ram_gb": hw.ram_gb,
                "cpu_cores": hw.cpu_cores,
                "free_disk_gb": hw.free_disk_gb,
                "has_cuda": hw.has_cuda,
            },
            "local_backend": state.local.name,
            # El modelo local puede cambiar en caliente (`local_switch`): la línea se pide al backend.
            "local_backend_status": state.local.status_line()
            if callable(getattr(state.local, "status_line", None))
            else state.backend_status,
            "local_provider": getattr(state.local, "provider", None),
            "local_team": state.local.team_status() if callable(getattr(state.local, "team_status", None)) else None,
            # Sin equipo local, el shell sigue necesitando saber qué modelo sirve llama-server.
            "local_model": state.local.served_status()
            if callable(getattr(state.local, "served_status", None))
            else None,
            "cloud_backend": state.cloud_backend.name if state.cloud_backend else None,
            "cloud_model": state.cloud_backend.model_id if state.cloud_backend else None,
            "cloud_configured": state.cloud_backend is not None,
            "memory": {
                "configured": memory["configured"],
                "reachable": memory["reachable"],
                "local": memory["local"],
                "unsent": memory["unsent"],
                "copy_error": memory["copy_error"],
                "required": _memory_required(),
            },
        }

    @app.get("/v1/phone/status")
    async def phone_status() -> dict:
        """El bloque «Conectado» del Cerebro del teléfono, como la barra del escritorio (§7 quater)."""
        from .phone.connected import cloud_line, local_line, services_up, team_line

        voice, stt = await services_up()
        return {
            "local": local_line(state.local),
            "cloud": cloud_line(_cloud_status(state.cloud_backend, state.config())),
            "voice": "up" if voice else "down",
            "stt": "up" if stt else "down",
            "chat_route": state.config().policy.mode.value,
            # Para el panel «Estado» del Kernel: el modelo primario, el auxiliar y si está listo.
            "team": team_line(state.local),
        }

    @app.get("/v1/phone/account")
    def phone_account() -> dict:
        """Quién usa Daimon en la PC, para el pie del panel del teléfono: nombre y correo, nada más."""
        user = accounts.current_user()
        if user is None:
            return {"account": None}
        return {"account": {"name": user.name or user.username or user.email.split("@")[0], "email": user.email}}

    @app.get("/v1/phone/code-models")
    def phone_code_models() -> dict:
        """Lo que ofrece el selector de la caja de Código del teléfono: el Equipo, local y conexiones."""
        from .local_model import active_model_id
        from .phone.code_models import code_catalog

        return code_catalog(active_model_id(), state.provider_connections)

    # CPU, RAM y GPU en vivo para la barra del Cerebro; no depende de ningún
    # módulo del perfil, igual que /health.
    app.include_router(build_system_router())
    # Los sentidos de Modelos: qué modelo de Whisper escucha y con qué se ve.
    app.include_router(build_senses_router(connections=state.provider_connections))
    # El Observador: una idea sobre lo que la persona está haciendo, con misMEM de contexto.
    app.include_router(build_observer_router(lambda: state.local, state.provider_connections, _MISMEM))

    @app.get("/v1/capabilities")
    def capabilities() -> dict[str, object]:
        """Non-secret release profile consumed by shell and diagnostics."""
        payload = product_profile.as_dict()
        payload["readiness"] = release_readiness()
        return payload

    @app.get("/v1/memory/status")
    def memory_status(probe_now: bool = False) -> dict:
        """Report misMEM readiness; optionally perform a cached read-only probe."""
        if probe_now:
            _MISMEM.healthcheck()
        return _MISMEM.status()

    @app.get("/v1/local/bootstrap")
    def local_bootstrap(request: Request) -> dict[str, str]:
        """Seed the local browser with the shared key without printing it.

        Available only to a socket peer on loopback and only when the local
        setup tool enabled it. Remote/Tailscale/cloud clients must configure
        the key explicitly in Settings.
        """
        client_host = request.client.host if request.client else None
        origin = request.headers.get("origin")
        # Defensa en profundidad: aunque llegue con la key, la key no se le
        # devuelve a un dominio ajeno ni a una página que no sea de casa.
        local = local_host_header(request.headers.get("host")) and (origin is None or local_browser_origin(origin))
        if not local_bootstrap_allowed(client_host) or not local:
            raise HTTPException(status_code=404, detail="not found")
        key = expected_key()
        if not key:
            raise HTTPException(status_code=503, detail="API key is not configured")
        return {"api_key": key}

    @app.get("/v1/recommend")
    def get_recommendation() -> dict:
        rec = recommend(probe())
        return {
            "model_id": rec.model_id,
            "quant": rec.quant,
            "runtime": rec.runtime,
            "context_tokens": rec.context_tokens,
            "spore_model": rec.spore_model,
            "spore_tier": rec.spore_tier,
            "can_run_locally": rec.can_run_locally,
            "rationale": rec.rationale,
        }

    @app.get("/v1/models")
    def list_models() -> dict:
        """Los modelos del catálogo y si ya están. Los lanzadores apuntan a esta ruta el sondeo de
        host-rs (`DAIMON_LLM_URL`): no mide el equipo (eso es `/v1/models/catalog`), sólo mira la carpeta."""
        from .model_catalog import installed_models

        return {"models": installed_models()}

    @app.get("/v1/models/catalog")
    def get_model_catalog() -> dict:
        """Qué modelos locales entran en esta máquina y por qué (Cerebro → Modelos)."""
        from .hardware import _detect_free_disk_gb
        from .model_catalog import CATALOG, cached_probe, catalog_report, models_root

        # La placa y la RAM se miden una vez por minuto; el disco libre, cada vez (cambia al bajar).
        hardware = cached_probe(probe)
        root = models_root()
        # El disco que cuenta es el de la carpeta de modelos, no el de donde corre el host.
        where = root if root.is_dir() else root.parent if root.parent.is_dir() else None
        if where is not None:
            from dataclasses import replace

            hardware = replace(hardware, free_disk_gb=_detect_free_disk_gb(str(where)))
        downloads = {
            model.id: status.to_dict()
            for model in CATALOG
            if (status := model_download.get_status(model.id)) is not None
        }
        from . import usar_modelo
        from .model_catalog import gguf_index

        # La carpeta de modelos se recorre una sola vez por pedido: puede ser enorme.
        index = gguf_index(root)
        return catalog_report(
            hardware,
            root,
            downloads,
            index=index,
            active=usar_modelo.active_model(),
            usable=usar_modelo.usable_models(index=index),
            switch=usar_modelo.read_status(),
        )

    @app.post("/v1/models/{model_id}/use", status_code=202)
    def use_model(model_id: str) -> dict:
        """Pone en uso un modelo instalado: reinicia los motores y este host (el avance, en el catálogo)."""
        from . import usar_modelo

        try:
            usar_modelo.start_detached(model_id)
        except usar_modelo.UseError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return {"switching": model_id}

    @app.post("/v1/models/{model_id}/download")
    def download_model(model_id: str, use: bool = False) -> dict:
        """Arranca o reanuda la descarga de un modelo del catálogo desde el repo de su autor.

        Con `use`, al terminar queda en uso sin tener que volver a pedirlo."""

        def put_in_use() -> None:
            from . import usar_modelo

            try:
                usar_modelo.start_detached(model_id)
            except (usar_modelo.UseError, OSError) as exc:
                # Bajado quedó: se puede poner en uso a mano desde Cerebro → Modelos.
                logging.getLogger(__name__).info("%s se bajó pero no quedó en uso: %s", model_id, exc)

        try:
            return model_download.start_download(model_id, after=put_in_use if use else None).to_dict()
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"No existe el modelo {model_id}.") from exc
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @app.post("/v1/models/{model_id}/download/pause")
    def pause_model_download(model_id: str) -> dict | None:
        """Corta la descarga dejando lo bajado: reanudar sigue desde ahí."""
        try:
            status = model_download.pause_download(model_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"No existe el modelo {model_id}.") from exc
        return status.to_dict() if status is not None else None

    @app.post("/v1/models/{model_id}/download/cancel")
    def cancel_model_download(model_id: str) -> dict:
        """Corta la descarga y borra lo que estaba a medio bajar."""
        try:
            model_download.cancel_download(model_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"No existe el modelo {model_id}.") from exc
        return {"cancelled": True}

    @app.get("/v1/policy")
    def get_policy() -> dict:
        p = state.config().policy
        return {
            "mode": p.mode.value,
            "error_threshold": p.error_threshold,
            "confidence_threshold": p.confidence_threshold,
            "escalate_on_low_confidence": p.escalate_on_low_confidence,
        }

    @app.put("/v1/policy")
    def put_policy(update: PolicyUpdate) -> dict:
        cfg = state.config()
        current = cfg.policy
        cfg.policy = EscalationPolicy(
            mode=update.mode or current.mode,
            error_threshold=update.error_threshold if update.error_threshold is not None else current.error_threshold,
            confidence_threshold=update.confidence_threshold
            if update.confidence_threshold is not None
            else current.confidence_threshold,
            escalate_on_low_confidence=update.escalate_on_low_confidence
            if update.escalate_on_low_confidence is not None
            else current.escalate_on_low_confidence,
        )
        save_config(cfg, state.config_path)
        return get_policy()

    def use_cloud(cloud: CloudConfig) -> None:
        state.cloud_backend = _cloud_backend_from_config(cloud)
        # Otra conexión u otra key pueden ver otros modelos.
        clear_cloud_models()
        _cloud_if_nobody_chose(state)

    if product_profile.module_enabled("cloud"):
        app.include_router(build_cloud_router(state))
        app.include_router(
            build_provider_connections_router(
                config_path=state.config_path,
                legacy_config=state.config(),
                store=state.provider_connections,
                # OpenRouter documenta la vuelta a `localhost` (cualquier puerto), no a 127.0.0.1.
                openrouter_redirect_uri=_redirect_correo()
                .replace("127.0.0.1", "localhost")
                .replace("/v1/mail/oauth/callback", "/v1/provider-connections/openrouter/callback"),
                on_activate=None if cloud_backend_was_injected else use_cloud,
            )
        )
    app.include_router(build_d_control_router(config_path=state.config_path))
    # Los Ajustes compartidos por el escritorio y el teléfono, junto a `host.json`.
    from .user_settings import UserSettingsStore, build_user_settings_router, settings_path

    settings_file = state.config_path.with_name("user-settings.json") if state.config_path else settings_path()
    app.include_router(build_user_settings_router(UserSettingsStore(settings_file)))
    # Después de D-Control: sus rutas fijas ganan sobre `/v1/connectors/{id}`.
    app.include_router(build_connector_router(config_path=state.config_path))
    # Las sesiones importadas del navegador de la persona (cookies por dominio, cifradas). Piden
    # `cryptography`: sin ella, el host arranca igual sin estas rutas.
    try:
        from .browser_session import get_browser
        from .cookies_navegador import BovedaCookies
        from .routes.cookies_routes import build_cookies_router

        boveda_cookies = BovedaCookies(state.config_path)
        get_browser().cookies_importadas = lambda: [] if boveda_cookies.locked() else boveda_cookies.todas()
        app.include_router(
            build_cookies_router(
                boveda_cookies,
                al_importar=lambda cookies: get_browser().agregar_cookies(cookies),
                al_quitar=lambda dominio: get_browser().quitar_cookies(dominio),
            )
        )
    except ImportError as exc:
        if not (exc.name or "").startswith("cryptography"):
            raise
    # Servidores MCP remotos con su propio inicio de sesión. Piden `mcp` y `cryptography`: sin alguna,
    # el host arranca igual y estas rutas no están (404) hasta correr `uv sync --inexact`.
    try:
        import mcp.client.auth  # noqa: F401 - falla acá, y no al conectar, si el SDK no está

        from .mail.vault import MailVault
        from .mcp_conexiones import BovedaMcp, ConexionesMcp
        from .mcp_google import GoogleServicios
        from .routes.mcp_routes import build_mcp_router

        # Calendar y YouTube inician sesión con el cliente de Google que se carga para Gmail.
        app.state.mcp = ConexionesMcp(
            BovedaMcp(state.config_path),
            redirect_uri=_redirect_mcp(),
            google=GoogleServicios(MailVault().client),
        )
        app.include_router(build_mcp_router(app.state.mcp))
    except ImportError as exc:
        if (exc.name or "").split(".")[0] not in ("mcp", "cryptography", "httpx2"):
            raise
        logging.getLogger(__name__).warning(
            "conexiones MCP apagadas: falta %s en el venv del host. Corré `uv sync --inexact` en services/host.",
            exc.name,
        )
    if product_profile.module_enabled("chat"):
        app.include_router(build_chat_router(state))
        # Las charlas guardadas en el host: las del teléfono.
        from .bots.voice import speak_for_bots
        from .chat_support import remember_exchange
        from .chats.desktop import DesktopChatStore, build_desktop_chats_router
        from .chats.models import chat_catalog
        from .chats.routes import build_chats_router
        from .chats.store import ChatStore
        from .local_model import active_model_id
        from .routes.chat_turn import _chat_turn
        from .standby.link import StandbySync
        from .standby.routes import build_mirror_router, build_standby_router, server_routing, server_speech

        chat_store = ChatStore()
        app.state.chat_store = chat_store
        standby_server = standby.is_server()
        app.include_router(
            build_chats_router(
                chat_store,
                run_turn=lambda req: _chat_turn(state, req),
                catalog=lambda: chat_catalog(active_model_id(), state.cloud_backend, state.provider_connections),
                # Siempre la voz local: una charla puede tener cosas privadas (sin conexiones = local).
                speak=server_speech
                if standby_server
                else (lambda text: speak_for_bots(text, private=True, connections=None)),
                remember=None if standby_server else remember_exchange,
                **({"routing": server_routing} if standby_server else {}),
            )
        )
        if standby_server:
            # Sin el módulo de agentes no hay bots, pero la puerta del teléfono hace falta igual.
            app.state.phone_store = PhoneStore()
            app.include_router(build_phone_router(app.state.phone_store))
            app.include_router(build_mirror_router(chat_store, app.state.phone_store))
        else:
            # El servidor que contesta con la PC apagada: enlazarlo y copiarle las charlas.
            standby_sync = StandbySync(chat_store, phones=lambda: _paired_phones(app))
            app.include_router(build_standby_router(standby_sync))
            app.router.add_event_handler("startup", standby_sync.start)
            app.router.add_event_handler("shutdown", standby_sync.stop)
            # Las del escritorio son de esta PC: el servidor no las tiene ni las ofrece.
            app.include_router(build_desktop_chats_router(DesktopChatStore()))
        # La Ayuda del teléfono: el mismo turno, por una ruta angosta (§7 quater).
        from .phone.help import build_phone_help_router

        app.include_router(build_phone_help_router(lambda req: _chat_turn(state, req)))
        # La puerta cruda al modelo que usa MonkeyGrab.
        app.include_router(build_models_router(state))
        app.include_router(build_local_models_router(state))
        app.include_router(build_traje_router(cuidador=_cuidador_de_la_pc(state)))
        app.include_router(build_reasoning_router(state))
        # models.dev sin frenar el arranque: si no hay red, queda lo guardado.
        start_background_refresh()
    if product_profile.module_enabled("memory"):
        app.include_router(build_memory_viewer_router(_MISMEM))
    if product_profile.module_enabled("projects") and state.rag_engine is not None:
        app.include_router(
            build_projects_router(
                state.rag_engine.store,
                state.rag_engine,
                complete=lambda model, messages: complete_raw(state, model, messages),
            )
        )
    if product_profile.module_enabled("spores"):
        app.include_router(build_spores_router(state))
        # El panel Cerebro: kernel + módulos + estados nativos por modelo.
        app.include_router(build_kernel_router(cloud_writer=_cloud_module_writer(state)))
    if product_profile.module_enabled("editor"):
        app.include_router(build_editor_router(state))
        # El Editor sobre una carpeta propia, fuera del repo (routes/workspace_routes.py).
        app.include_router(build_workspace_router())
        # Las claves de cada proyecto. Pide `cryptography`; sin ella, el Editor anda igual y no hay bóveda.
        try:
            from .project_vault import ProjectVault
            from .routes.project_vault_routes import build_project_vault_router

            app.include_router(build_project_vault_router(ProjectVault(state.config_path)))
        except ImportError as exc:
            if not (exc.name or "").startswith("cryptography"):
                raise
    if product_profile.module_enabled("agents"):
        agent_kernel = AgentKernelStore()
        # Un envío que quedó a mitad cuando el host se cayó no se reintenta solo.
        interrupted = agent_kernel.recover_interrupted_approvals()
        if interrupted:
            logging.getLogger(__name__).warning(
                "aprobaciones cortadas a mitad, quedan con resultado incierto: %s", interrupted
            )
        # Un correo aprobado que nunca se reclamó: nada salió, así que vence (no se reenvía sin una propuesta nueva).
        vencidas = agent_kernel.expire_unclaimed_external_approvals()
        if vencidas:
            logging.getLogger(__name__).warning("correos aprobados y no enviados al arrancar, vencidos: %s", vencidas)
        # El cuerpo de un correo cerrado hace más de 30 días no se queda en la base (sólo el destinatario y el asunto).
        borrados = agent_kernel.purge_closed_mail_bodies()
        if borrados:
            logging.getLogger(__name__).info("cuerpos de correos cerrados hace más de 30 días, borrados: %s", borrados)
        # Los CLIs por suscripción suelen vivir fuera del PATH con el que arranca el host
        # (`~/.opencode/bin`): se suma antes de que el ejecutor los busque.
        from .agent_runtime.cli_catalog import ensure_user_bins_on_path

        ensure_user_bins_on_path()
        agent_context = AgentContextStore()
        agent_worker = AgentKernelWorker(
            agent_kernel,
            AgentTaskExecutor(state, context_store=agent_context),
            concurrency=int(os.environ.get("DAIMON_AGENT_WORKER_CONCURRENCY", "2")),
        )
        app.state.agent_kernel = agent_kernel
        app.state.agent_worker = agent_worker
        app.state.agent_context = agent_context
        app.include_router(build_agent_context_router(agent_context))
        # La clave que aprueba los pedidos externos: se crea antes de abrir las rutas (ver approval_key.py).
        ensure_approval_key()
        coding_workflow = CodingWorkflowService(
            agent_kernel,
            is_run_inflight=agent_worker.is_run_inflight,
            context_store=agent_context,
            external_roots=external_roots_from_env(),
            provider_connections=state.provider_connections,
        )
        # Las copias del repo no se acumulan: la que no cambió nada se va al terminar la corrida,
        # y al arrancar se sueltan las que quedaron de antes y los restos sin git.
        agent_worker.on_task_settled = coding_workflow.release_idle_copy
        try:
            sueltas, restos = coding_workflow.release_idle_copies(), coding_workflow.drop_leftovers()
            if sueltas or restos:
                logging.getLogger(__name__).info(
                    "copias de trabajo soltadas al arrancar: %s; restos borrados: %s", sueltas, restos
                )
        except Exception:  # noqa: BLE001 — limpiar no impide arrancar
            logging.getLogger(__name__).exception("no se pudieron limpiar las copias de trabajo al arrancar")
        app.include_router(
            build_agent_kernel_router(
                agent_kernel,
                cancel_run_handler=agent_worker.cancel_run,
                pr_lookup=SessionPrLookup(),
                on_session_deleted=coding_workflow.discard_session_copy,
                session_has_unintegrated_changes=coding_workflow.session_copy_has_changes,
                queue_ahead=agent_worker.queue_ahead,
            )
        )
        app.include_router(build_coding_workflow_router(coding_workflow))
        from .app_update import AppUpdater, build_app_update_router, installed_version

        app.include_router(
            build_app_update_router(AppUpdater(current=installed_version(), busy=lambda: agent_worker.busy))
        )
        # Los paneles de la sesión del teléfono (Carpeta, Git, Terminal): siempre en la copia de la sesión.
        from .phone.session_routes import build_session_tools_router

        app.include_router(build_session_tools_router(coding_workflow))
        # El agente de navegador resuelve la nube con el mismo registro (ver `browser_agent`).
        app.state.provider_connections = state.provider_connections
        app.include_router(agents_router)
        # Lo que la pantallita le pide arreglar en la pantalla (fases 4–5 del acompañante).
        # Las dos comparten las sesiones de Hablationx: una sola persona, una sola pantalla.
        hablationx = HablationxManager(
            connections=state.provider_connections, snapshot_provider=default_snapshot_provider
        )
        # El Equipo (`computer:control` del kernel) también usa este gestor.
        set_shared_manager(hablationx)
        app.include_router(build_computer_runs_router(connections=state.provider_connections, manager=hablationx))
        app.include_router(build_hablationx_router(connections=state.provider_connections, manager=hablationx))
        # El correo de Gmail. Su import pide `cryptography`: si el venv no la tiene, el host
        # arranca igual sin las rutas de correo (404) hasta correr `uv sync --inexact`
        # (plain `uv sync` quita los extras). El callback de Google vuelve a este mismo puerto.
        # Los bots leen su cuenta por este mismo objeto (`mailbox_for`), así que va antes.
        mail_vault: Any = None
        mail: Any = None
        imap_boveda: Any = None
        try:
            from .mail.google import GoogleMail
            from .mail.imap_cuentas import BovedaImap, usar_tokens
            from .mail.imap_routes import build_imap_router
            from .mail.outlook import OutlookMail
            from .mail.routes import build_mail_router
            from .mail.vault import MailVault
        except ImportError as exc:
            # Sólo se tolera `cryptography` faltante. Cualquier otro import roto es un bug y
            # tiene que frenar el host igual que cualquier otro error.
            if not (exc.name or "").startswith("cryptography"):
                raise
            logging.getLogger(__name__).warning(
                "correo de Gmail apagado: falta `cryptography` en el venv del host. "
                "Corré `uv sync --inexact` en services/host y reiniciá."
            )
        else:
            mail_vault = MailVault()
            mail = GoogleMail(mail_vault, redirect_uri=_redirect_correo())
            app.state.mail = mail
            imap_boveda = BovedaImap(config_path)
            # Outlook entra por IMAP/SMTP con un token de Microsoft en lugar de contraseña.
            outlook = OutlookMail(imap_boveda, redirect_uri=_redirect_outlook())
            usar_tokens(outlook.access_token)
            # Al quitar una cuenta, los correos pendientes de los bots que la usan se retiran.
            app.include_router(
                build_mail_router(
                    mail_vault,
                    mail,
                    on_account_removed=lambda cuenta: _retirar_correo_de_bots(app, cuenta),
                    imap=imap_boveda,
                )
            )
            # Las cuentas que no son Gmail (IMAP y SMTP con contraseña de aplicación).
            app.include_router(
                build_imap_router(
                    imap_boveda,
                    gmail_accounts=lambda: _cuentas_gmail(mail_vault),
                    on_account_removed=lambda cuenta: _retirar_correo_de_bots(app, cuenta),
                    outlook=outlook,
                )
            )
        # Los bots corren sobre el mismo agente nativo: van con el módulo de agentes.
        bot_store = BotStore(default_model=lambda: _default_bot_model(state))
        app.state.bot_store = bot_store
        mailbox_for = _buzon_de_correo_para_bots(bot_store, mail, mail_vault, imap_boveda)
        # Los correos que proponen los bots (etapa 3): sólo con correo en el host; sin él no hay propuestas.
        bot_proposals = MailProposals(agent_kernel, bot_store, mailbox_for=mailbox_for) if mailbox_for else None
        # Las acciones MCP que escriben: se proponen y la persona las aprueba, con la misma maquinaria.
        mcp_proposals = None
        if getattr(app.state, "mcp", None) is not None:
            from .bots.mcp_proposals import McpProposals

            mcp_proposals = McpProposals(agent_kernel, bot_store, app.state.mcp)
            app.state.mcp.al_desconectar(mcp_proposals.withdraw_for_server)
        app.state.bot_proposals = bot_proposals
        # La computadora de cada bot (paso 4): un escritorio en un contenedor que el bot opera y la
        # persona ve y toma. Pide `cryptography` para la bóveda; sin ella, no hay computadoras.
        borrar_computadora = None
        try:
            from .bot_computers import BovedaPC, Computadoras
            from .bot_servers import Servidores
            from .bot_vault import BovedaBot
            from .routes.bot_computer_routes import borrador_de_computadoras, build_bot_computer_router
            from .routes.bot_server_routes import build_bot_server_router

            # Las computadoras viven en esta compu o en un servidor de la persona, por SSH (paso 3).
            servidores_pc = Servidores(config_path)
            app.state.computadoras = Computadoras(BovedaPC(config_path), servidores=servidores_pc)
            # La bóveda de cada bot: las claves que su computadora escribe sola (sólo en su sitio).
            app.state.boveda_bots = BovedaBot(config_path)
            from .bot_snapshots import Instantaneas

            instantaneas = Instantaneas(app.state.computadoras, config_path)
            borrar_computadora = borrador_de_computadoras(
                app.state.computadoras, instantaneas=instantaneas, boveda=app.state.boveda_bots
            )

            app.include_router(
                build_bot_computer_router(
                    app.state.computadoras,
                    bot_existe=lambda b: bot_store.get_bot(b) is not None,
                    instantaneas=instantaneas,
                    cookies=_boveda_cookies_o_nada(config_path),
                    boveda=app.state.boveda_bots,
                )
            )
            app.include_router(build_bot_server_router(servidores_pc, app.state.computadoras))
            from .routes.bot_vault_routes import build_bot_vault_router

            app.include_router(
                build_bot_vault_router(app.state.boveda_bots, bot_existe=lambda b: bot_store.get_bot(b) is not None)
            )
            app.router.add_event_handler("shutdown", app.state.computadoras.cerrar_tuneles)
        except ImportError as exc:
            if not (exc.name or "").startswith("cryptography"):
                raise
        app.include_router(
            build_bots_router(
                bot_store,
                connections=state.provider_connections,
                memory=_MISMEM,
                # El reloj de los bots (pieza 4); DAIMON_BOTS_CLOCK=0 lo deja quieto.
                start_clock=os.environ.get("DAIMON_BOTS_CLOCK", "1") != "0",
                # La cuenta de correo de cada bot (etapa 2); sin correo en el host, ninguna.
                mail_accounts=_cuentas_de_correo_para_bots(imap_boveda),
                mailbox_for=mailbox_for,
                proposals=bot_proposals,
                # Los servidores MCP conectados, las herramientas de cada bot y lo que proponen (pasos 2a y 2b).
                mcp_for=_mcp_del_bot(bot_store, getattr(app.state, "mcp", None), mcp_proposals),
                mcp_servers=(lambda: app.state.mcp.conectados()) if getattr(app.state, "mcp", None) else None,
                mcp_proposals=mcp_proposals,
                # Una foto para un bot con modelo local: la describe la visión local (paso de la charla).
                local_photo=_local_bot_photo_reader(state),
                # La computadora de cada bot: sus herramientas sólo si tiene una creada (paso 4.2).
                computer_for=_computadora_del_bot(
                    getattr(app.state, "computadoras", None), getattr(app.state, "boveda_bots", None)
                ),
                delete_computer=borrar_computadora,
                # D-Control sólo si el conector está configurado; se lee en cada turno.
                servers_for=lambda: (
                    ServerTools(lambda: load_d_control_config(state.config_path))
                    if load_d_control_config(state.config_path).enabled
                    else None
                ),
            )
        )
        # El teléfono entra a los bots por su puerta (ver `phone/door.py`); acá, el QR y la lista.
        phone_store = PhoneStore()
        app.state.phone_store = phone_store
        app.include_router(build_phone_router(phone_store))
        if embedded_worker_enabled():
            app.router.add_event_handler("startup", agent_worker.start)
            app.router.add_event_handler("shutdown", agent_worker.stop)

    # Later-release modules are imported lazily: Workbench neither mounts their
    # endpoints nor pays their import/initialization cost.
    if product_profile.module_enabled("devices"):
        from .routes.devices_routes import build_devices_router

        app.include_router(build_devices_router())
    return app


def _memory_required() -> bool:
    return os.environ.get("DAIMON_REQUIRE_MISMEM", "").lower() in {"1", "true", "yes", "on"}


def check_memory_at_boot(memory: Any) -> None:
    """Con `DAIMON_REQUIRE_MISMEM`, avisa si la memoria no contesta; sólo frena si no está configurada.

    Antes también frenaba sin red, y prender la compu sin internet dejaba a Daimon sin abrir. Cada
    pedido la vuelve a probar, así que cuando la red vuelve se recupera sola.
    """
    if not _memory_required():
        return
    if not memory.enabled:
        raise RuntimeError("misMEM is required but not configured: set DAIMON_MISMEM_URL and DAIMON_MISMEM_AUTH")
    if not memory.healthcheck(force=True):
        reason = memory.status().get("last_error") or "unreachable"
        logging.getLogger(__name__).warning(
            "misMEM no contesta (%s): el host arranca igual, sin memoria hasta que vuelva", reason
        )


def run(host: str = "127.0.0.1", port: int = 8080) -> None:
    """Run the host service with uvicorn.

    Loads `.env` first so DAIMON_* config (spore path, cloud gateway) is picked
    up before backends are built.
    """
    show_log()
    import uvicorn

    from .env import load_dotenv

    load_dotenv()
    # Un solo host por carpeta de datos: dos procesos sobre las mismas bases las corrompen. Antes
    # que nada (puertas, misMEM, la app): un segundo host no llega a abrir ni un puerto. El candado
    # vive lo que viva el proceso, por eso se guarda la referencia.
    from .datos import DataDirBusy, acquire_host_lock
    from .paths import data_dir

    try:
        data_lock = acquire_host_lock(data_dir())
    except DataDirBusy as exc:
        raise SystemExit(f"ERROR: {exc}") from exc
    load_mismem_mcp_config()
    # Después del candado: la copia local abre una base de la carpeta de datos.
    _MISMEM.start_local()
    check_memory_at_boot(_MISMEM)
    start_mismem_viewer_gate(_MISMEM)
    start_d_control_gate()
    app = create_app()
    app.state.data_lock = data_lock
    phone_store = getattr(app.state, "phone_store", None)
    if not (door_enabled() and phone_store is not None):
        uvicorn.Server(server_config(app, host=host, port=port)).run()
        return
    # Con la puerta del teléfono, los dos servidores en el mismo proceso y el mismo bucle:
    # la puerta le habla a esta misma app, sin otro salto por la red.
    import asyncio

    from .phone.door import PhoneDoor
    from .phone.startup import serve_with_door

    def _bot_viewer(app: Any) -> Any:
        """El noVNC de un bot, sólo para ver, si la PC tiene computadoras de bots."""

        def viewer(bot_id: str) -> str:
            computadoras = getattr(app.state, "computadoras", None)
            if computadoras is None:
                raise RuntimeError("Las computadoras de los bots no andan en esta PC.")
            return computadoras.visor(bot_id, controlar=False)

        return viewer

    def _bot_controls(app: Any) -> Any:
        """Si la persona tiene tomada la computadora de un bot."""

        def controls(bot_id: str) -> bool:
            computadoras = getattr(app.state, "computadoras", None)
            return computadoras is not None and computadoras.control(bot_id) == "persona"

        return controls

    async def serve_both() -> None:
        main = uvicorn.Server(server_config(app, host=host, port=port))
        door = uvicorn.Server(
            server_config(
                PhoneDoor(
                    app,
                    phone_store,
                    viewer=_bot_viewer(app),
                    controls=_bot_controls(app),
                    server=standby.is_server(),
                ),
                host=door_bind(),
                port=door_port(),
                lifespan="off",
                # El pase y la clave del visor del escritorio van en la dirección (`screen_door`): fuera
                # del registro de accesos, como las otras puertas (`d_control_gate`, `mismem_viewer_gate`).
                access_log=False,
            )
        )
        await serve_with_door(main, door, door_bind())

    asyncio.run(serve_both())


# Tope para que terminen las conexiones al apagar. Sin tope uvicorn espera para siempre a un canal de eventos
# abierto (la pantallita de Hablationx): el 19/12 el host viejo cerró el puerto, no terminó, y el nuevo no pudo
# levantar porque el viejo seguía con la carpeta de datos tomada.
SHUTDOWN_GRACE_S = 3.0


def server_config(app: Any, **options: Any) -> Any:
    import uvicorn

    options.setdefault("timeout_graceful_shutdown", SHUTDOWN_GRACE_S)
    return uvicorn.Config(app, **options)


if __name__ == "__main__":
    # Default to 8000 so the Python serving host doesn't collide with host-rs
    # (8080). Both are overridable for replicable deployments.
    run(
        # 8082 matches host-rs's reverse-proxy target; 8000 belongs to the
        # general llama-server.
        host=os.environ.get("DAIMON_HOST_BIND", "127.0.0.1"),
        port=int(os.environ.get("DAIMON_HOST_PYTHON_PORT", "8082")),
    )
