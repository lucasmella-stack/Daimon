"""De una referencia de modelo al endpoint concreto que atiende el turno."""

from __future__ import annotations

import logging
import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from ..backends.llama_server import DEFAULT_LLAMA_MODEL, DEFAULT_LLAMA_URL
from ..local_model import local_endpoint
from ..provider_connections import ProviderConnectionStore, free_relay

# Claves del payload de `/chat/completions` que `openai_agent._post` arma a
# partir de la conversación y las tools. `_post` hace
# `payload.update(endpoint.extra_body)` sobre el payload entero (sin merge por
# clave), así que un `extra_body` que trajera cualquiera de estas la pisaría
# en silencio: la conversación real, la lista de tools o el techo de tokens
# desaparecerían sin error visible. Se valida acá, en el único lugar que arma
# `extra_body`, para que esa conexión falle en vez de producir un endpoint
# que corrompe el turno.
_RESERVED_PAYLOAD_KEYS = frozenset(
    {"model", "messages", "temperature", "tools", "tool_choice", "max_tokens", "max_completion_tokens"}
)

_CONNECTION_PREFIX = "connection:"
logger = logging.getLogger(__name__)


def resolve_vision_endpoint(connections: Any = None) -> AgentEndpoint:
    """El endpoint con el que se mira la pantalla: la vista elegida (nube) o el modelo local."""
    from ..senses import vision_route

    local = resolve_agent_endpoint("local")
    route = vision_route()
    if getattr(route, "is_cloud", False) and connections is not None:
        try:
            ref = f"connection:{route.target}" + (f"/{route.model}" if route.model else "")
            return resolve_agent_endpoint(ref, connections=connections)
        except ValueError as exc:
            # Nunca a otro proveedor por descarte: la imagen queda en local.
            logger.warning("la vista apunta a una conexión que no está disponible: %s", exc)
    return local


@dataclass(frozen=True)
class AgentEndpoint:
    """Un endpoint OpenAI-compatible listo para usar.

    Attributes:
        base_url: Base sin barra final; se le agrega `/chat/completions`.
        model: Id de modelo tal como lo espera el proveedor.
        api_key: Bearer saliente; None para un endpoint local sin auth. Queda
            fuera del `repr()` a propósito: el `repr` por defecto de un
            dataclass imprime todos los campos, y un solo `logger.exception`
            que arrastre el endpoint dejaría la key escrita en el log.
        max_tokens_param: `max_tokens` o `max_completion_tokens` según el proveedor.
        extra_body: Campos extra del proveedor (p. ej. apagar el thinking de GLM).
        context_tokens: La ventana del modelo, si se sabe; si no, la dice el primer rechazo
            por contexto (ver `openai_agent._Window`).
        split_tool_text: Mandar el texto de un turno con llamadas en un mensaje propio, antes de
            la llamada. La plantilla de Gemma 4 en llama.cpp pone ese texto DESPUÉS de la respuesta
            de la herramienta y cierra el turno: Gemma ve «voy a listar» como lo último que dijo y
            vuelve a pedir lo mismo (12/12 en un pedido real del banco, 7/11; 0/12 separado).
        keep_reasoning: Devolverle al modelo, junto con cada llamada, lo que pensó antes de hacerla
            (`reasoning_content`). La guía de Gemma 4 pide no sacar el pensamiento entre llamadas
            de un mismo turno, y su plantilla lo rinde en los mensajes posteriores al último del
            usuario. Apagado por defecto: cada proveedor de nube trata ese campo a su manera. Se
            prende solo cuando al modelo local se le pide pensar (`think` con el modo `agente`).
        parallel_tool_calls: Decirle al servidor que la respuesta puede traer varias llamadas.
            llama-server lo trae apagado y sin eso Mellum pedía siempre de a una herramienta
            (1,00 por respuesta en ~30.000 turnos del banco; con el campo, tres lecturas juntas y
            bien formadas, 8/12). Sólo para llama-server: la nube ya agrupa sola.
    """

    base_url: str
    model: str
    api_key: str | None = field(default=None, repr=False)
    max_tokens_param: str = "max_tokens"
    extra_body: dict[str, Any] | None = None
    context_tokens: int | None = None
    split_tool_text: bool = False
    keep_reasoning: bool = False
    parallel_tool_calls: bool = False

    def auth_headers(self) -> dict[str, str]:
        """Header de auth saliente; vacío si el endpoint es keyless."""
        return {"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}


LLAMA_SERVER = "llama-server"
#: El modo de `DAIMON_LLM_THINKING` en el que el servidor arranca callado y deja pensar por pedido.
THINK_PER_REQUEST = "agente"


def _thinks(env: Mapping[str, str], provider: str) -> bool:
    """Si a este modelo local se le puede pedir que piense: llama-server lanzado en modo `agente`."""
    return provider == LLAMA_SERVER and (env.get("DAIMON_LLM_THINKING") or "") == THINK_PER_REQUEST


def _ask_to_think(extra_body: dict[str, Any] | None, env: Mapping[str, str], provider: str) -> dict[str, Any] | None:
    """El cuerpo del pedido, con el pensamiento prendido si el servidor local lo admite.

    Gemma pensando resuelve más tareas de código (9/11: 0,600 → 0,748 en las 39 apartadas), pero
    sólo se le puede pedir a un llama-server lanzado con `DAIMON_LLM_THINKING=agente`: a uno lanzado
    con `--reasoning-budget 0` el pedido le filtra el pensamiento al texto, sin ninguna marca. Por
    eso la comparación es exacta, como la del lanzador, y cualquier otro valor deja todo callado.
    Ollama y la nube tienen su propio interruptor y no se tocan.

    Args:
        extra_body: Lo que el modelo local ya manda en cada pedido; no se modifica.
        env: El entorno del host (el lanzador exporta el modo resuelto).
        provider: Quién sirve el modelo local.

    Returns:
        Un cuerpo nuevo con `chat_template_kwargs.enable_thinking`, o el mismo si no corresponde.
    """
    if not _thinks(env, provider):
        return extra_body
    template_kwargs = {**(extra_body or {}).get("chat_template_kwargs", {}), "enable_thinking": True}
    return {**(extra_body or {}), "chat_template_kwargs": template_kwargs}


def local_is_llama_server() -> bool:
    """Si el modelo local lo sirve llama-server (y no Ollama): ahí vale pedirle `tool_choice`."""
    try:
        return local_endpoint().provider == LLAMA_SERVER
    except Exception:  # noqa: BLE001 - sin modelo local configurado, no hay a quién pedirle nada
        return False


def is_local_ref(model_ref: str) -> bool:
    """Si la referencia pide el modelo local (`""`, `local` o `local/<id>`), con la misma gramática de abajo."""
    ref = model_ref.strip()
    return ref in {"", "local"} or ref.startswith("local/")


def resolve_agent_endpoint(
    model_ref: str,
    *,
    connections: ProviderConnectionStore | None = None,
    environ: Mapping[str, str] | None = None,
    think: bool = False,
) -> AgentEndpoint:
    """Traduce la referencia de modelo de una ejecución a un endpoint concreto.

    Gramática:
        `""` / `"local"`      → el llama-server local.
        `"cloud"`             → la conexión de proveedor activa.
        `"connection:<id>"`   → esa conexión, con su modelo por defecto.
        `"connection:<id>/<modelo>"` → esa conexión, con ese modelo.

    El corte es en la PRIMERA barra, y todo lo que sigue es el id de modelo aun
    si trae más barras: `connection:pc_1/meta-llama/llama-3.3-70b-instruct` pide
    ese modelo, no el modelo `meta-llama`. Es la forma real de los ids en
    OpenRouter —su propio modelo por defecto la tiene—, así que no es un caso
    borde: quien "arregle" esto partiendo por la última barra rompe el uso más
    común. Lo que sí es un error es la barra sin modelo (`connection:<id>/`):
    antes caía al modelo por defecto de la conexión en silencio, o sea el
    usuario pedía un modelo y le contestaba otro.

    Args:
        model_ref: La referencia guardada en la política de la ejecución.
        connections: Registro de conexiones; None cuando el perfil no monta cloud.
        environ: Entorno a leer (inyectable en tests).
        think: Quien llama quiere que el modelo local piense (el agente con herramientas). Sólo
            se pide si el servidor se lanzó para eso; ver `_ask_to_think`.

    Returns:
        El endpoint listo para `run_tool_agent`.

    Raises:
        ValueError: Referencia desconocida, conexión inexistente, sin key, o
            con un `extra_body` que pisaría una clave del payload. Nunca se
            degrada a local en silencio: eso haría responder al modelo
            equivocado con una respuesta perfectamente plausible.
    """
    env = environ if environ is not None else os.environ
    ref = model_ref.strip()

    if is_local_ref(ref):
        # `local/<id>` fija un modelo local, pero en memoria hay uno solo (ver
        # backends/local_switch.py): contesta el activo, que es el que existe.
        if environ is not None:
            provider = env.get("DAIMON_LLM_PROVIDER") or LLAMA_SERVER
            return AgentEndpoint(
                base_url=env.get("DAIMON_LLM_BASE_URL") or DEFAULT_LLAMA_URL,
                model=env.get("DAIMON_LLM_MODEL") or DEFAULT_LLAMA_MODEL,
                api_key=env.get("DAIMON_LLM_API_KEY") or None,
                extra_body=_ask_to_think(None, env, provider) if think else None,
                # La misma variable con que `scripts/start-llm.sh` arranca llama-server.
                context_tokens=_positive_int(env.get("DAIMON_CTX")),
                split_tool_text=True,
                keep_reasoning=think and _thinks(env, provider),
                parallel_tool_calls=provider == LLAMA_SERVER,
            )
        local = local_endpoint()
        return AgentEndpoint(
            base_url=local.base_url,
            model=local.model,
            api_key=env.get("DAIMON_LLM_API_KEY") or None,
            extra_body=_ask_to_think(local.extra_body, env, local.provider) if think else local.extra_body,
            context_tokens=local.context_tokens,
            split_tool_text=True,
            # El que piensa relee lo que pensó antes de cada llamada (10/11: 0,764 contra 0,687 sin releer).
            keep_reasoning=think and _thinks(env, local.provider),
            parallel_tool_calls=local.provider == LLAMA_SERVER,
        )

    if ref == "cloud":
        if connections is None:
            raise ValueError("no hay registro de conexiones en este perfil")
        cloud = connections.active_cloud_config()
        if cloud is None or not cloud.api_key:
            raise ValueError("no hay una conexión de proveedor activa con API key")
        _check_extra_body(cloud.extra_body)
        return AgentEndpoint(
            base_url=cloud.base_url,
            model=cloud.model,
            api_key=cloud.api_key,
            max_tokens_param=cloud.max_tokens_param,
            extra_body=cloud.extra_body,
        )

    if not ref.startswith(_CONNECTION_PREFIX):
        raise ValueError(f"referencia de modelo desconocida: {ref!r}")

    body = ref[len(_CONNECTION_PREFIX) :]
    connection_id, separator, model_override = body.partition("/")
    if not connection_id:
        raise ValueError(f"referencia de modelo sin id de conexión: {ref!r}")
    if separator and not model_override:
        raise ValueError(f"referencia de modelo con barra pero sin modelo: {ref!r}")
    if connections is None:
        raise ValueError("no hay registro de conexiones en este perfil")
    connection = connections.get(connection_id)
    if connection is None:
        raise ValueError(f"la conexión {connection_id} no existe")
    api_key = connections.api_key(connection_id)
    if not api_key:
        raise ValueError(f"la conexión {connection_id} está sin API key")
    _check_extra_body(connection.extra_body)
    model = model_override or connection.default_model
    return AgentEndpoint(
        base_url=connection.base_url,
        model=model,
        api_key=api_key,
        max_tokens_param=connection.max_tokens_param,
        # Un gratis de OpenRouter lleva su relevo: con el límite alcanzado sigue otro gratis.
        extra_body={**(connection.extra_body or {}), **(free_relay(connection, model) or {})} or None,
    )


def _check_extra_body(extra_body: dict[str, Any] | None) -> None:
    """Rechaza un `extra_body` que pisaría una clave reservada del payload.

    Args:
        extra_body: Campos extra de la conexión/config cloud, o None.

    Raises:
        ValueError: `extra_body` trae una clave que `_post` arma a partir de
            la conversación, las tools o el techo de tokens.
    """
    if not extra_body:
        return
    clashing = _RESERVED_PAYLOAD_KEYS & extra_body.keys()
    if clashing:
        raise ValueError(f"extra_body de la conexión pisaría claves reservadas del payload: {sorted(clashing)}")


def _positive_int(raw: str | None) -> int | None:
    try:
        value = int(raw or "")
    except ValueError:
        return None
    return value if value > 0 else None
