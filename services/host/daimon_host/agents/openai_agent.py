# Adapted from hermes-agent (MIT) — original: agent/conversation_loop.py (idea del loop)
"""Loop de tool-calling contra cualquier endpoint OpenAI-compatible.

Es el motor del agente nativo: el mismo código sirve a `llama-server` local y a
una conexión cloud, porque lo único que cambia es el `AgentEndpoint`.

Falla ruidoso a propósito en los dos casos en que el agente viejo mentía:
agotar los pasos y devolver una respuesta vacía. Un cierre inventado se ve
igual que un cierre real en la UI, y eso ya escondió bugs en este repo.
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Protocol
from urllib.parse import urlsplit

import httpx

from ..auth_middleware import is_loopback
from ..local_model import GET_A_MODEL, NO_MODEL
from .context_budget import TRIMMED, estimate_tokens, fit, overflow_window
from .endpoints import AgentEndpoint
from .loop_guard import TEXT_CALL_HINT, LoopGuard, writes_tool_calls_as_text
from .step_text import done_text, step_text, thinking_after, trace_entry
from .text_tool_calls import recover_tool_calls, without_tool_calls
from .tool_schemas import openai_tool_schemas

logger = logging.getLogger(__name__)

MAX_TOOL_RESULT_CHARS = 8_000
#: Cuántas veces se le puede objetar el cierre al modelo antes de aceptarlo (ver `before_close`).
_CLOSE_OBJECTIONS = 2
REQUEST_TIMEOUT_S = 600.0


class ToolDispatcher(Protocol):
    """Lo que el bucle necesita de un juego de herramientas.

    `WorkspaceTools` (las del repositorio) y `BotTools` (las de los bots) lo
    cumplen. Cada nombre que devuelva `names()` tiene que tener su contrato en
    `tool_schemas`.
    """

    def names(self) -> tuple[str, ...]: ...

    async def call(self, name: str, args: dict[str, Any]) -> str: ...


#: Recibe cada trozo de texto de la respuesta a medida que llega.
DeltaSink = Callable[[str], Awaitable[None]]
#: Mira el trabajo cuando el modelo quiere cerrar; devuelve la objeción, o vacío si está bien.
CloseCheck = Callable[[], Awaitable[str]]


#: Recibe, en castellano, lo que el agente está por hacer (ver `step_text`).
StepSink = Callable[[str], None]
#: Recibe lo que ocupó la última vuelta (tokens) y la ventana del modelo, si se sabe.
UsageSink = Callable[[int, int | None], None]
#: Recibe cada paso terminado, con lo que salió (ver `step_text.trace_entry`).
TraceSink = Callable[[dict[str, Any]], None]


def _thought(message: dict[str, Any], content: str) -> str:
    """Lo que el modelo pensó antes de usar una herramienta, para mostrarlo mientras trabaja.

    Es su razonamiento (`reasoning_content`) si el servidor lo separa; si no, lo que escribió junto
    a la llamada («voy a leer el test»). El texto de un cierre no pasa por acá: eso es la respuesta.
    """
    reasoning = message.get("reasoning_content")
    if isinstance(reasoning, str) and reasoning.strip():
        return reasoning.strip()
    return content.strip()


def _report(on_step: StepSink | None, text: str) -> None:
    """Avisa el paso; un aviso que falla no frena la corrida (es para la pantalla, no para el trabajo)."""
    if on_step is None or not text:
        return
    try:
        on_step(text)
    except Exception:
        logger.warning("no se pudo avisar el paso del agente", exc_info=True)


def _trace(on_trace: TraceSink | None, name: str, args: dict[str, Any], result: str) -> None:
    """Anota el paso hecho; igual que `_report`, si falla no frena la corrida."""
    if on_trace is None:
        return
    try:
        on_trace(trace_entry(name, args, result))
    except Exception:
        logger.warning("no se pudo anotar el paso del agente", exc_info=True)


@dataclass(frozen=True)
class AgentOutcome:
    """Lo que dejó una corrida del agente."""

    output: str
    model_id: str
    prompt_tokens: int = 0
    completion_tokens: int = 0
    tool_calls: int = 0
    steps: list[dict[str, Any]] = field(default_factory=list)
    # Se le acabaron los pasos y entregó lo que tenía (sólo con `wrap_up`).
    ran_out_of_steps: bool = False
    # Lo que ocupa la ventana es el último pedido, no la suma de `prompt_tokens`.
    last_prompt_tokens: int = 0
    # La respuesta final se cortó en el tope de tokens aun después de pedirle que siga.
    output_truncated: bool = False
    # El tamaño de la ventana, si se sabe (`DAIMON_CTX` en local o el que dijo un rechazo).
    context_window: int | None = None


_WRITES = frozenset({"file_write", "file_edit"})
_NO_TOOLS = (
    "No usaste ninguna herramienta: el trabajo lo tenés que hacer vos, con las tools que tenés "
    "publicadas (leer, editar, correr comandos). Hacelo ahora; si de verdad no hace falta tocar nada, "
    "decí por qué."
)
_UNCHECKED = (
    "Cambiaste archivos y no corriste nada después. Antes de cerrar, corré las pruebas que "
    "correspondan con run_command; si no hay ninguna permitida que lo cubra, cerrá diciendo "
    "explícitamente que no lo pudiste verificar."
)

# Dos cierres que no lo son (banco de tareas, 7/11): Gemma escribía la solución entera en el chat,
# se cortaba en el tope de tokens y cerraba sin haber escrito un archivo, y eso se aceptaba.
_CODE_IN_CHAT = (
    "Pusiste código en tu respuesta pero no escribiste ningún archivo: el código en el chat no queda "
    "en el proyecto. Escribilo con file_write en la ruta que pide la tarea y después verificalo; si "
    "no corresponde escribir nada, decí por qué."
)
#: Una respuesta final cortada en el tope: se le pide que siga y se pegan los pedazos (15/11: la
#: Consulta entregó su informe cortado a mitad de palabra como si estuviera completo).
_CONTINUE = "Tu respuesta se cortó en el tope de tokens. Seguí exactamente desde donde quedó, sin repetir nada."
_CONTINUATIONS = 3
_STILL_CUT = "\n\n[Daimon: la respuesta quedó cortada en el tope de tokens]"
_CUT_OFF = (
    "Tu respuesta se cortó en el tope de tokens. No escribas código largo en el chat: usá file_write "
    "(o file_edit para partes) y cerrá con un resumen corto."
)

_WRAP_UP = (
    "Se terminaron los pasos: ya no podés usar herramientas. Escribí ahora tu respuesta final con lo "
    "que leíste, y decí con claridad qué te faltó mirar."
)


async def run_tool_agent(
    *,
    endpoint: AgentEndpoint,
    tools: ToolDispatcher,
    system: str,
    prompt: str | list[dict[str, Any]],
    history: list[dict[str, Any]] | None = None,
    on_delta: DeltaSink | None = None,
    max_steps: int = 24,
    max_tokens: int = 4096,
    wrap_up: bool = False,
    check_before_closing: bool = False,
    before_close: CloseCheck | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    on_step: StepSink | None = None,
    on_trace: TraceSink | None = None,
    on_thought: StepSink | None = None,
    on_thought_delta: StepSink | None = None,
    on_usage: UsageSink | None = None,
    answer_tool: bool = False,
) -> AgentOutcome:
    """Corre el agente hasta que entrega una respuesta final.

    Args:
        endpoint: A qué modelo se le habla.
        tools: Las tools ya acotadas al workspace de la ejecución.
        system: Persona del agente.
        prompt: El hand-off de la tarea: texto, o partes (texto e imagen) para un modelo que ve.
        history: Turnos previos (`user`/`assistant`) de una conversación; van entre
            la persona y el pedido. None para una tarea suelta.
        on_delta: Si viene, la respuesta se pide por partes y cada trozo de texto se
            le entrega apenas llega. El resultado es el mismo que sin él.
        max_steps: Techo de turnos de modelo.
        max_tokens: Techo de tokens por turno.
        wrap_up: Si se acaban los pasos, pedirle una vez más, ya sin tools, que entregue
            lo que encontró. Para quien sólo lee: un informe incompleto y dicho como tal
            sirve; un cambio a medias no, y por eso quien escribe sigue fallando.
        check_before_closing: Para quien escribe: si cierra sin haber usado ninguna
            herramienta, o tras editar sin correr nada después, se le pide UNA vez que
            haga el trabajo o verifique (o que diga que no pudo). Después se acepta lo
            que diga: el pedido es un empujón, no una trampa.
        before_close: Lo que quien corre el agente quiere mirar cuando el modelo da por
            terminado el trabajo (por ejemplo, qué reglas de la tarea no tienen prueba). Si
            devuelve texto, es una objeción: vuelve al modelo y el trabajo sigue. Como mucho
            `_CLOSE_OBJECTIONS` veces; después el cierre se acepta.
        transport: Inyectable para tests.
        answer_tool: En cada paso el modelo tiene que elegir una herramienta, y contestar es una
            más (`responder`). Para un modelo chico: librado a elegir entre hablar y actuar, habla
            y dice que actuó (28/11: Gemma 4 E2B con las herramientas de un bot, 0 de 18 acciones;
            obligado a elegir, 18 de 18, y la charla igual de bien).

    Returns:
        `AgentOutcome` con el texto final, el uso y la traza de tools.

    Raises:
        RuntimeError: Si el proveedor responde con error, si el agente agota los
            pasos sin cerrar (con `wrap_up`, sólo si tampoco cierra al pedírselo),
            o si entrega una respuesta vacía dos veces.
    """
    # Las tools que ajustan su contrato (la lectura numerada) lo dicen solas; si no, el publicado.
    schemas = tools.schemas() if callable(getattr(tools, "schemas", None)) else openai_tool_schemas(tools.names())
    if answer_tool:
        schemas = [*schemas, ANSWER_SCHEMA]
    messages: list[dict[str, Any]] = [
        {"role": "system", "content": system},
        *(history or []),
        {"role": "user", "content": prompt},
    ]
    steps: list[dict[str, Any]] = []
    prompt_tokens = 0
    last_prompt_tokens = 0
    completion_tokens = 0
    executed = 0
    empty_answers = 0
    guard = LoopGuard()
    window = _Window(endpoint, schemas, max_tokens)
    # Para `check_before_closing`: si hay escrituras sin un comando después, y si ya se le pidió.
    unchecked_edit = False
    asked_to_check = not check_before_closing
    # Para el cierre con código en el chat o cortado: si escribió algo, y si ya se le pidió (una vez).
    wrote = False
    asked_about_close = False
    objections = 0
    model_id = endpoint.model

    async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT_S, transport=transport) as client:
        truncated = 0
        # El último paso hecho, para que el «pensando» diga qué acaba de hacer (ver `thinking_after`).
        last_done: str | None = None
        # Los pedazos de una respuesta final cortada en el tope (ver `_CONTINUE`).
        pieces: list[str] = []
        for _ in range(max_steps):
            try:
                _report(on_step, thinking_after(last_done))
                # Con quien mire el pensamiento, la vuelta se pide por partes: llega mientras piensa.
                data = await window.ask(
                    client,
                    messages,
                    # Obligado sólo hasta que hace algo: con el resultado adelante y sin poder hablar,
                    # repite la misma llamada hasta cortarse (28/11). Después contesta solo.
                    tool_choice="required" if answer_tool and executed == 0 else "auto",
                    on_delta=on_delta,
                    on_reasoning=on_thought_delta,
                )
            except TruncatedToolCall:
                # Se le explica (cuenta como paso) en vez de perder la corrida entera.
                truncated += 1
                if truncated > _TRUNCATED_RETRIES:
                    raise
                messages.append({"role": "user", "content": _TRUNCATED_HINT.format(max_tokens=max_tokens)})
                continue
            usage = data.get("usage") or {}
            last_prompt_tokens = int(usage.get("prompt_tokens") or 0)
            prompt_tokens += last_prompt_tokens
            completion_tokens += int(usage.get("completion_tokens") or 0)
            if on_usage is not None:
                try:
                    on_usage(last_prompt_tokens, window.tokens)
                except Exception:
                    logger.warning("no se pudo avisar el uso de la ventana", exc_info=True)
            model_id = str(data.get("model") or model_id)
            message = _first_message(data)
            calls = message.get("tool_calls") or []
            content = str(message.get("content") or "")
            if not calls:
                # El servidor dejó la llamada como texto (ver `text_tool_calls`): si está entera, vale.
                calls = recover_tool_calls(content, tools.names())
                if calls:
                    content = without_tool_calls(content)
            if answer_tool:
                # «responder» no es trabajo: es el cierre. Si vino junto con otra herramienta, primero
                # va la otra (todavía no sabe qué dio) y la respuesta se le vuelve a pedir después.
                answer = _answer_text(calls)
                calls = [call for call in calls if _parse_call(call)[0] != ANSWER_TOOL]
                if answer and not calls:
                    if on_delta is not None:
                        await on_delta(answer)
                    return AgentOutcome(
                        output=answer,
                        model_id=model_id,
                        prompt_tokens=prompt_tokens,
                        completion_tokens=completion_tokens,
                        tool_calls=executed,
                        steps=steps,
                        last_prompt_tokens=last_prompt_tokens,
                        context_window=window.tokens,
                    )
            if calls:
                pieces.clear()  # siguió trabajando: lo de antes no era el cierre
                _report(on_thought, _thought(message, content))
            finish = str(((data.get("choices") or [{}])[0] or {}).get("finish_reason") or "")

            if not calls:
                if writes_tool_calls_as_text(content):
                    # No es un cierre: el modelo quiso usar una herramienta y no le salió.
                    guard.text_call()
                    messages.append({"role": "assistant", "content": content})
                    messages.append({"role": "user", "content": TEXT_CALL_HINT})
                    continue
                if content.strip() and not asked_to_check and (executed == 0 or unchecked_edit):
                    asked_to_check = True
                    messages.append({"role": "assistant", "content": content})
                    messages.append({"role": "user", "content": _NO_TOOLS if executed == 0 else _UNCHECKED})
                    continue
                if check_before_closing and content.strip() and not asked_about_close:
                    nudge = (
                        _CUT_OFF if finish == "length" else _CODE_IN_CHAT if "```" in content and not wrote else None
                    )
                    if nudge:
                        asked_about_close = True
                        messages.append({"role": "assistant", "content": content})
                        messages.append({"role": "user", "content": nudge})
                        continue
                if finish == "length" and content.strip() and len(pieces) < _CONTINUATIONS:
                    pieces.append(content)
                    messages.append({"role": "assistant", "content": content})
                    messages.append({"role": "user", "content": _CONTINUE})
                    continue
                if content.strip() and before_close is not None and objections < _CLOSE_OBJECTIONS:
                    objection = await _objection(before_close)
                    if objection:
                        objections += 1
                        pieces.clear()  # la objeción pide otro cierre: el de ahora no se pega al próximo
                        messages.append({"role": "assistant", "content": content})
                        messages.append({"role": "user", "content": objection})
                        continue
                if content.strip():
                    cut = finish == "length"
                    return AgentOutcome(
                        output="".join([*pieces, content]).strip() + (_STILL_CUT if cut else ""),
                        output_truncated=cut,
                        model_id=model_id,
                        prompt_tokens=prompt_tokens,
                        completion_tokens=completion_tokens,
                        tool_calls=executed,
                        steps=steps,
                        last_prompt_tokens=last_prompt_tokens,
                        context_window=window.tokens,
                    )
                if finish == "length":
                    # Vacía y cortada por el tope: el proveedor descartó una llamada a medio escribir
                    # (DeepSeek lo hace así; llama.cpp la manda rota). Es una llamada cortada, no un
                    # silencio: se le explica que escriba por partes.
                    truncated += 1
                    if truncated > _TRUNCATED_RETRIES:
                        raise TruncatedToolCall(
                            f"la llamada a la herramienta se cortó {truncated} veces seguidas "
                            f"(tope de {max_tokens} tokens por turno)"
                        )
                    messages.append({"role": "user", "content": _TRUNCATED_HINT.format(max_tokens=max_tokens)})
                    continue
                empty_answers += 1
                if empty_answers >= 2:
                    raise RuntimeError(f"el agente devolvió una respuesta vacía {empty_answers} veces seguidas")
                messages.append(
                    {
                        "role": "user",
                        "content": "Respondiste vacío. Entregá el cierre en texto: qué cambiaste y qué verificaste.",
                    }
                )
                continue

            empty_answers = 0
            if any(_parse_call(call)[2] for call in calls):
                # Una llamada ilegible (cortada por el tope o JSON roto) no entra al historial:
                # llama.cpp relee los argumentos de cada llamada del historial y rechaza con 500
                # el pedido siguiente, y ningún reintento la saca de ahí. Se le explica y sigue.
                truncated += 1
                if truncated > _TRUNCATED_RETRIES:
                    raise TruncatedToolCall(
                        "la llamada a la herramienta se cortó o llegó ilegible "
                        f"{truncated} veces seguidas (tope de {max_tokens} tokens por turno)"
                    )
                if content.strip():
                    messages.append({"role": "assistant", "content": content})
                hint = _TRUNCATED_HINT if finish == "length" else _UNREADABLE_HINT
                messages.append({"role": "user", "content": hint.format(max_tokens=max_tokens)})
                continue
            truncated = 0
            first = len(messages)
            if endpoint.split_tool_text and content.strip():
                # El texto antes de la llamada y en su propio mensaje (ver `AgentEndpoint.split_tool_text`).
                messages.append({"role": "assistant", "content": content})
                messages.append({"role": "assistant", "content": "", "tool_calls": calls})
            else:
                messages.append({"role": "assistant", "content": content, "tool_calls": calls})
            reasoning = message.get("reasoning_content") if endpoint.keep_reasoning else None
            if isinstance(reasoning, str) and reasoning.strip():
                # Lo que pensó vuelve con su llamada, adelante de todo (ver `AgentEndpoint.keep_reasoning`).
                messages[first]["reasoning_content"] = reasoning
            executed += await _run_calls(tools, calls, messages, steps, guard, on_step, on_trace)
            name, args, unreadable = _parse_call(calls[-1])
            last_done = None if unreadable else done_text(name, args)
            for step in steps[-len(calls) :]:
                if step["tool"] == "run_command":
                    unchecked_edit = False
                elif step["tool"] in _WRITES and step["result"].startswith("ok"):
                    unchecked_edit = True
                    wrote = True

        if wrap_up:
            messages.append({"role": "user", "content": _WRAP_UP})
            data = await window.ask(client, messages, tool_choice="none", on_delta=on_delta)
            usage = data.get("usage") or {}
            last_prompt_tokens = int(usage.get("prompt_tokens") or 0)
            content = str(_first_message(data).get("content") or "").strip()
            if content:
                return AgentOutcome(
                    output=content,
                    model_id=str(data.get("model") or model_id),
                    prompt_tokens=prompt_tokens + last_prompt_tokens,
                    completion_tokens=completion_tokens + int(usage.get("completion_tokens") or 0),
                    tool_calls=executed,
                    steps=steps,
                    ran_out_of_steps=True,
                    last_prompt_tokens=last_prompt_tokens,
                    context_window=window.tokens,
                )

    raise RuntimeError(f"el agente agotó {max_steps} pasos sin terminar tras {executed} llamadas a tools")


async def _objection(before_close: CloseCheck) -> str:
    """La objeción al cierre, o vacío. Si mirar falla, no se pierde el cierre del modelo."""
    try:
        return (await before_close()).strip()
    except Exception:
        logger.warning("no se pudo revisar el cierre del agente", exc_info=True)
        return ""


async def _run_calls(
    tools: ToolDispatcher,
    calls: list[dict[str, Any]],
    messages: list[dict[str, Any]],
    steps: list[dict[str, Any]],
    guard: LoopGuard,
    on_step: StepSink | None = None,
    on_trace: TraceSink | None = None,
) -> int:
    """Ejecuta las tool calls de un turno y agrega los `tool` messages al historial.

    Args:
        tools: Dispatcher de tools acotado al workspace.
        calls: `tool_calls` del mensaje del modelo.
        messages: Historial de la conversación; se le agrega un mensaje por call.
        steps: Traza acumulada de la corrida; se le agrega un paso por call.
        guard: Cuenta repeticiones y errores seguidos de la corrida.

    Returns:
        Cuántas tool calls se ejecutaron.

    Raises:
        AgentLoopError: El agente está dando vueltas (ver `loop_guard`).
    """
    for call in calls:
        name, args, unreadable = _parse_call(call)
        if not unreadable:
            _report(on_step, step_text(name, args))
        # Con los argumentos rotos no se adivina: se le dice al modelo y no corre nada. Tampoco si
        # copió una nota de recorte como contenido: escribirla pisaría el archivo con la nota.
        result = unreadable or _trim_note_as_content(args) or await tools.call(name, args)
        result = guard.after_call(name, args, result)
        steps.append({"tool": name, "args": args, "result": result[:500]})
        if not unreadable:
            _trace(on_trace, name, args, result)
        messages.append(
            {
                "role": "tool",
                "tool_call_id": str(call.get("id") or ""),
                "name": name,
                "content": _capped_result(result),
            }
        )
    _mostrar_capturas(tools, messages)
    return len(calls)


#: La herramienta con que contesta un modelo obligado a elegir (ver `answer_tool`).
ANSWER_TOOL = "responder"
ANSWER_SCHEMA: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": ANSWER_TOOL,
        "description": "Contestarle a la persona con texto, cuando no hace falta usar ninguna otra herramienta.",
        "parameters": {
            "type": "object",
            "properties": {"texto": {"type": "string", "description": "Lo que le decís a la persona."}},
            "required": ["texto"],
        },
    },
}


def _answer_text(calls: list[dict[str, Any]]) -> str:
    """El texto de la llamada a `responder`, si la hay y se puede leer."""
    for call in calls:
        name, args, unreadable = _parse_call(call)
        if name == ANSWER_TOOL and not unreadable and isinstance(args.get("texto"), str):
            return args["texto"].strip()
    return ""


#: El texto que encabeza el mensaje con una captura de pantalla (las herramientas de la computadora).
CAPTURA = "[Captura de tu pantalla, recién sacada]"
#: Cuántas capturas viajan a la vez: las viejas se cambian por una nota (pesan ~1500 tokens cada una).
MAX_CAPTURAS = 2


def _mostrar_capturas(tools: Any, messages: list[dict[str, Any]]) -> None:
    """Si una herramienta sacó una captura, va como imagen en un mensaje aparte.

    El rol `tool` sólo lleva texto en la API de OpenAI y en llama.cpp: la imagen viaja en un mensaje
    de usuario después de los resultados. Se manda sólo la última de este paso, y de las anteriores
    quedan las `MAX_CAPTURAS - 1` más nuevas.
    """
    sacar = getattr(tools, "take_images", None)
    imagenes = sacar() if callable(sacar) else []
    if not imagenes:
        return
    viejas = [
        m
        for m in messages
        if m.get("role") == "user"
        and isinstance(m.get("content"), list)
        and m["content"]
        and m["content"][0].get("text") == CAPTURA
    ]
    for mensaje in viejas[: max(0, len(viejas) - (MAX_CAPTURAS - 1))]:
        mensaje["content"] = "[Captura vieja: se quitó para ahorrar lugar. Sacá otra si la necesitás.]"
    messages.append(
        {
            "role": "user",
            "content": [{"type": "text", "text": CAPTURA}, {"type": "image_url", "image_url": {"url": imagenes[-1]}}],
        }
    )


def _capped_result(result: str) -> str:
    """El resultado de una herramienta acotado a lo que entra, diciendo si se cortó.

    Un corte silencioso se lee como el resultado entero: el modelo concluye que el archivo
    termina ahí o que no hubo más salida.
    """
    if len(result) <= MAX_TOOL_RESULT_CHARS:
        return result
    return (
        f"{result[:MAX_TOOL_RESULT_CHARS]}\n(truncado: se muestran los primeros {MAX_TOOL_RESULT_CHARS} "
        f"caracteres de {len(result)}; lo que sigue no está acá)"
    )


def _trim_note_as_content(args: dict[str, Any]) -> str:
    """El aviso para el modelo si mandó como contenido una nota de recorte de la ventana; si no, vacío."""
    if not any(isinstance(value, str) and value.lstrip().startswith(TRIMMED) for value in args.values()):
        return ""
    return (
        "error: ese texto es una nota de Daimon (lo que escribiste antes se recortó de la conversación), "
        "no el contenido del archivo. El archivo sigue en disco como lo dejaste: leelo si lo necesitás y "
        "mandá el contenido completo."
    )


class TruncatedToolCall(RuntimeError):
    """La llamada a una herramienta se cortó en el tope de tokens y el servidor no la pudo leer.

    llama.cpp responde 500 «Failed to parse tool call arguments as JSON»: pasa cuando el modelo
    quiere escribir un archivo entero más largo que lo que entra en un turno (la tienda del banco,
    7/11: ~14.000 caracteres con un tope de 4096 tokens).
    """


_TRUNCATED_MARK = "parse tool call arguments"
# Cuántas veces seguidas se le explica antes de darse por vencido.
_TRUNCATED_RETRIES = 2
_TRUNCATED_HINT = (
    "Tu última llamada a una herramienta se cortó (pasaste el tope de {max_tokens} tokens por turno) "
    "y no se ejecutó. Escribí los archivos largos por partes: file_write con la primera parte y después "
    "file_edit con `old` vacío para agregar cada parte al final."
)
_UNREADABLE_HINT = (
    "Los argumentos de tu última llamada a una herramienta no eran JSON válido y no se ejecutó. "
    "Mandala de nuevo con los argumentos como un objeto JSON completo."
)


class ProviderLimited(RuntimeError):
    """El proveedor frenó por límite de uso (HTTP 429). `retry_after`: segundos que pidió esperar, si los dijo.

    No es una falla del bot ni del pedido: el cupo se renueva solo. Quien corre algo programado
    puede esperar y reintentar sin cambiar de modelo (idea de OpenBot, `usage-limit-gate`).
    """

    def __init__(self, message: str, retry_after: float | None) -> None:
        super().__init__(message)
        self.retry_after = retry_after


def retry_after_seconds(headers: Any) -> float | None:
    """Lo que pide esperar el proveedor: `Retry-After` en segundos o como fecha HTTP."""
    if headers is None:
        return None
    value = headers.get("retry-after") or headers.get("Retry-After")
    if not value:
        return None
    try:
        return max(0.0, float(value))
    except ValueError:
        pass  # no son segundos: es una fecha
    try:
        from email.utils import parsedate_to_datetime

        moment = parsedate_to_datetime(value)
    except (TypeError, ValueError):
        return None
    from datetime import UTC, datetime

    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return max(0.0, (moment - datetime.now(UTC)).total_seconds())


class ContextOverflow(RuntimeError):
    """El proveedor rechazó el pedido por pasarse de la ventana; `window` es su tamaño (0 si no lo dijo)."""

    def __init__(self, message: str, window: int) -> None:
        super().__init__(message)
        self.window = window


class _Window:
    """La ventana de contexto de una corrida: recorta lo viejo antes de que el modelo lo rechace.

    Si se sabe el tamaño (`endpoint.context_tokens`), se recorta antes de pedir. Si no, el
    primer rechazo por contexto lo dice (llama.cpp manda `n_ctx`): se recorta y se reintenta
    una vez, y desde ahí se recorta de antemano.
    """

    #: Se recorta al pasar el 90 % de lo que entra, y hasta el 70 % (los umbrales de Cline).
    TRIGGER = 0.9
    TARGET = 0.7

    def __init__(self, endpoint: AgentEndpoint, schemas: list[dict[str, Any]], max_tokens: int) -> None:
        self.endpoint = endpoint
        self.schemas = schemas
        self.max_tokens = max_tokens
        self.tokens = endpoint.context_tokens
        # Las tools publicadas y la respuesta también ocupan ventana.
        self.reserved = max_tokens + len(json.dumps(schemas, ensure_ascii=False)) // 3

    def _room(self) -> int | None:
        return None if not self.tokens else self.tokens - self.reserved

    async def ask(
        self,
        client: httpx.AsyncClient,
        messages: list[dict[str, Any]],
        *,
        tool_choice: str = "auto",
        on_delta: DeltaSink | None = None,
        on_reasoning: StepSink | None = None,
    ) -> dict[str, Any]:
        room = self._room()
        if room is not None and estimate_tokens(messages) > room * self.TRIGGER:
            trimmed = fit(messages, int(room * self.TARGET))
            logger.info("ventana de %s tokens: se recortaron %s resultados viejos", self.tokens, trimmed)
        try:
            return await _post(
                client,
                self.endpoint,
                messages,
                self.schemas,
                self.max_tokens,
                tool_choice=tool_choice,
                on_delta=on_delta,
                on_reasoning=on_reasoning,
            )
        except ContextOverflow as exc:
            # Sin el tamaño en el error, se supone que entra un 70 % de lo que se mandó.
            self.tokens = exc.window or int((estimate_tokens(messages) + self.reserved) * self.TARGET)
            room = self._room()
            if room is None or room <= 0:
                raise RuntimeError(self._too_big()) from exc
            fit(messages, int(room * self.TARGET))
            if estimate_tokens(messages) > room:
                raise RuntimeError(self._too_big()) from exc
        try:
            return await _post(
                client,
                self.endpoint,
                messages,
                self.schemas,
                self.max_tokens,
                tool_choice=tool_choice,
                on_delta=on_delta,
                on_reasoning=on_reasoning,
            )
        except ContextOverflow as again:
            raise RuntimeError(self._too_big()) from again

    def _too_big(self) -> str:
        return (
            f"la conversación no entra en la ventana del modelo ({self.tokens} tokens) ni recortando los "
            "resultados viejos de herramientas: achicá la tarea o usá un modelo con más contexto"
        )


class ModelLoading(RuntimeError):
    """llama-server contesta 503 «Loading model» mientras carga el modelo: no es un fallo, es esperar."""


#: Cuánto se espera a que el modelo termine de cargar, y cada cuánto se vuelve a pedir. Mellum
#: tarda ~30-60 s en subir a la placa cuando la corrida lo pide (code_engine).
LOADING_WAIT_S = 180.0
LOADING_POLL_S = 3.0


async def _post(
    client: httpx.AsyncClient,
    endpoint: AgentEndpoint,
    messages: list[dict[str, Any]],
    schemas: list[dict[str, Any]],
    max_tokens: int,
    tool_choice: str = "auto",
    on_delta: DeltaSink | None = None,
    on_reasoning: StepSink | None = None,
) -> dict[str, Any]:
    """Un pedido al modelo; si todavía se está cargando, espera y lo repite.

    Sin la espera, la corrida que arrancaba justo cuando Mellum subía a la placa fallaba entera con
    «503 Loading model» (prueba en la app del 17/11, run_05c8f6cf).
    """
    waited = 0.0
    while True:
        try:
            return await _post_once(
                client, endpoint, messages, schemas, max_tokens, tool_choice, on_delta, on_reasoning
            )
        except ModelLoading:
            if waited >= LOADING_WAIT_S:
                raise
            logger.info("el modelo todavía se está cargando: se espera %.0f s y se reintenta", LOADING_POLL_S)
            await asyncio.sleep(LOADING_POLL_S)
            waited += LOADING_POLL_S
        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
            raise RuntimeError(_nobody_there(endpoint.base_url)) from exc


def _nobody_there(base_url: str) -> str:
    """Qué hacer cuando no hay con quién hablar: en esta PC falta un modelo; afuera, la red."""
    host = urlsplit(base_url).hostname
    if is_loopback(host):
        return f"{NO_MODEL}. {GET_A_MODEL}"
    return f"No me pude conectar con {host}. Fijate que haya internet y probá de nuevo."


async def _post_once(
    client: httpx.AsyncClient,
    endpoint: AgentEndpoint,
    messages: list[dict[str, Any]],
    schemas: list[dict[str, Any]],
    max_tokens: int,
    tool_choice: str = "auto",
    on_delta: DeltaSink | None = None,
    on_reasoning: StepSink | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "model": endpoint.model,
        "messages": messages,
        "temperature": 0.2,
        endpoint.max_tokens_param: max_tokens,
    }
    # Sin herramientas no se publica la lista: varios proveedores rechazan `tools: []`.
    if schemas:
        payload["tools"] = schemas
        payload["tool_choice"] = tool_choice
        if endpoint.parallel_tool_calls:
            payload["parallel_tool_calls"] = True
    if endpoint.extra_body:
        payload.update(endpoint.extra_body)
    url = f"{endpoint.base_url.rstrip('/')}/chat/completions"
    headers = {"Content-Type": "application/json", **endpoint.auth_headers()}
    if on_delta is not None or on_reasoning is not None:
        return await _post_stream(client, url, headers, payload, on_delta or _no_delta, on_reasoning)
    try:
        response = await client.post(url, json=payload, headers=headers)
    except httpx.RemoteProtocolError:
        # El servidor cerró una conexión que el cliente iba a reusar (llama-server cierra las quietas
        # a los pocos segundos y una herramienta puede tardar justo eso): no llegó ninguna respuesta,
        # así que el mismo pedido se manda una vez más, por una conexión nueva. Sin esto un solo
        # corte terminaba la corrida entera del agente (10/11, banco: «Server disconnected…»).
        logger.info("el servidor cortó la conexión sin responder: se reintenta el pedido una vez")
        response = await client.post(url, json=payload, headers=headers)
    if response.status_code >= 400:
        _raise_provider_error(response.status_code, response.text, response.headers)
    try:
        data = response.json()
    except ValueError as exc:
        raise RuntimeError("el proveedor devolvió una respuesta que no es JSON") from exc
    if not isinstance(data, dict):
        raise RuntimeError("el proveedor devolvió una respuesta con forma inesperada")
    return data


def _raise_provider_error(status: int, body: str, headers: Any = None) -> None:
    window = overflow_window(status, body)
    if window is not None:
        raise ContextOverflow(_provider_error(status, body), window)
    if _TRUNCATED_MARK in body:
        raise TruncatedToolCall(_provider_error(status, body))
    if status == 429:
        raise ProviderLimited(_provider_error(status, body), retry_after_seconds(headers))
    if status == 503 and "Loading model" in body:
        raise ModelLoading(_provider_error(status, body))
    raise RuntimeError(_provider_error(status, body))


def _provider_error(status: int, body: str) -> str:
    # El cuerpo del proveedor suele decir exactamente qué falta (key, saldo,
    # modelo). Se corta, pero no se esconde.
    detail = body[:500].replace("\n", " ")
    return f"el proveedor respondió {status}: {detail}"


async def _no_delta(_piece: str) -> None:
    """Nadie mira el texto de esta vuelta: sólo se pidió por partes para ver el razonamiento."""


async def _post_stream(
    client: httpx.AsyncClient,
    url: str,
    headers: dict[str, str],
    payload: dict[str, Any],
    on_delta: DeltaSink,
    on_reasoning: StepSink | None = None,
    *,
    retry: bool = True,
) -> dict[str, Any]:
    """Pide la respuesta por partes y la devuelve con la forma de una entera.

    El texto se entrega a `on_delta` trozo por trozo; las llamadas a herramientas,
    que llegan partidas por índice, se arman antes de devolver. Quien llama no
    distingue este camino del de `_post`.

    Raises:
        RuntimeError: El proveedor respondió con error, cortó la conexión, o la
            transmisión terminó sin cierre. Un texto a medias no se devuelve como
            respuesta: se vería igual que una completa.
    """
    content: list[str] = []
    reasoning: list[str] = []
    calls: dict[int, dict[str, Any]] = {}
    usage: dict[str, Any] = {}
    model = ""
    finished = False
    finish_reason = ""
    request = {**payload, "stream": True, "stream_options": {"include_usage": True}}
    try:
        async with client.stream("POST", url, json=request, headers=headers) as response:
            if response.status_code >= 400:
                body = (await response.aread()).decode("utf-8", errors="replace")
                _raise_provider_error(response.status_code, body, response.headers)
            async for line in response.aiter_lines():
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    finished = True
                    break
                try:
                    chunk = json.loads(data)
                except ValueError:
                    # Sin copiarlo: puede ser texto de la charla.
                    logger.warning("la respuesta del modelo trajo un pedazo que no es JSON (%s letras)", len(data))
                    continue
                if not isinstance(chunk, dict):
                    continue
                if chunk.get("error"):
                    # Un corte avisado a mitad: lo que llegó hasta acá no es una respuesta.
                    raise RuntimeError(f"el proveedor cortó la respuesta: {_error_detail(chunk['error'])}")
                model = str(chunk.get("model") or model)
                if isinstance(chunk.get("usage"), dict):
                    usage = chunk["usage"]
                choices = chunk.get("choices")
                choice = choices[0] if isinstance(choices, list) and choices else {}
                if not isinstance(choice, dict):
                    continue
                if choice.get("finish_reason"):
                    finished = True
                    finish_reason = str(choice["finish_reason"])
                delta = choice.get("delta")
                if not isinstance(delta, dict):
                    continue
                piece = delta.get("content")
                if isinstance(piece, str) and piece:
                    content.append(piece)
                    await on_delta(piece)
                thought = delta.get("reasoning_content")
                if isinstance(thought, str) and thought:
                    reasoning.append(thought)  # no es respuesta: no va a `on_delta`
                    _report(on_reasoning, thought)
                _merge_call_pieces(calls, delta.get("tool_calls"))
    except httpx.RemoteProtocolError as exc:
        # Igual que en `_post`: si el corte llegó antes de recibir nada, se pide una vez más. Con
        # algo ya recibido no: el texto mostrado no se puede desdecir y repetirlo lo duplicaría.
        if retry and not (content or reasoning or calls):
            logger.info("el servidor cortó la conexión sin responder: se reintenta el pedido una vez")
            return await _post_stream(client, url, headers, payload, on_delta, on_reasoning, retry=False)
        raise RuntimeError(f"el proveedor cortó la respuesta: {exc}") from exc
    except (httpx.ConnectError, httpx.ConnectTimeout):
        raise  # no llegó a empezar: lo explica `_post`
    except httpx.HTTPError as exc:
        raise RuntimeError(f"el proveedor cortó la respuesta: {exc}") from exc
    if not finished:
        raise RuntimeError("la respuesta del proveedor llegó cortada, sin cierre")

    message: dict[str, Any] = {"role": "assistant", "content": "".join(content)}
    if reasoning:
        message["reasoning_content"] = "".join(reasoning)
    if calls:
        message["tool_calls"] = [calls[index] for index in sorted(calls)]
    # Con el motivo del cierre: quien llama distingue una respuesta cortada en el tope (`length`).
    return {"choices": [{"message": message, "finish_reason": finish_reason}], "usage": usage, "model": model}


def _error_detail(error: Any) -> str:
    message = error.get("message") if isinstance(error, dict) else error
    return str(message or error)[:500]


def _merge_call_pieces(calls: dict[int, dict[str, Any]], pieces: Any) -> None:
    """Suma al acumulado los trozos de llamadas a herramientas de un chunk.

    Cada trozo trae el índice de su llamada; el id y el nombre vienen una vez y
    los argumentos, como texto JSON repartido en varios trozos. Hay proveedores
    que no mandan índice: ahí un id nuevo abre otra llamada y un trozo sin id
    continúa la última, que es el orden en que llegan.
    """
    if not isinstance(pieces, list):
        return
    for piece in pieces:
        if not isinstance(piece, dict):
            continue
        index = piece.get("index")
        if not isinstance(index, int):
            last = max(calls) if calls else 0
            opens_new = bool(piece.get("id")) and bool(calls) and calls[last]["id"] != str(piece["id"])
            index = last + 1 if opens_new else last
        call = calls.setdefault(index, {"id": "", "type": "function", "function": {"name": "", "arguments": ""}})
        if piece.get("id"):
            call["id"] = str(piece["id"])
        function = piece.get("function")
        if isinstance(function, dict):
            if function.get("name"):
                call["function"]["name"] = str(function["name"])
            if isinstance(function.get("arguments"), str):
                call["function"]["arguments"] += function["arguments"]


def _first_message(data: dict[str, Any]) -> dict[str, Any]:
    choices = data.get("choices")
    if not isinstance(choices, list) or not choices:
        raise RuntimeError("el proveedor devolvió una respuesta sin choices")
    message = choices[0].get("message") if isinstance(choices[0], dict) else None
    if not isinstance(message, dict):
        raise RuntimeError("el proveedor devolvió un choice sin message")
    return message


def _parse_call(call: dict[str, Any]) -> tuple[str, dict[str, Any], str]:
    """Nombre, argumentos y, si no se pudieron leer, el error para el modelo (si no, "")."""
    function = call.get("function") if isinstance(call, dict) else None
    function = function if isinstance(function, dict) else {}
    name = str(function.get("name") or "")
    raw = function.get("arguments", "{}")
    try:
        args = json.loads(raw) if isinstance(raw, str) else dict(raw)
    except (TypeError, ValueError) as exc:
        logger.warning("argumentos de tool ilegibles para %s", name)
        return name, {}, f"error: los argumentos de `{name}` no son JSON válido ({exc}); mandalos de nuevo completos"
    if not isinstance(args, dict):
        return name, {}, f"error: los argumentos de `{name}` tienen que ser un objeto JSON"
    return name, args, ""
