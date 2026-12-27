"""Pydantic request bodies for the Daimon host API.

Pure wire-format definitions; no behavior lives here so route modules can
share them without import cycles.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .policy import LEGACY_MODES, EscalationMode
from .proposals import PROPOSAL_TYPES


class OAIMessage(BaseModel):
    role: str
    # str: texto plano. list[dict]: OpenAI-style multimodal (`{"type": "text"|
    # "image_url", ...}`) — lo que manda el shell al adjuntar una captura de
    # pantalla. Antes esto era `content: str` a secas, así que CUALQUIER turno
    # con imagen daba 422 antes de llegar al routing: la captura de pantalla
    # nunca pudo mandarse, sin importar qué modelo estuviera seleccionado.
    content: str | list[dict[str, Any]]
    # Daimon extension: esta respuesta se armó con datos privados (la ficha con candado
    # o un recuerdo personal). No viaja a un turno que puede salir de la máquina.
    private: bool = False


class OAIChatRequest(BaseModel):
    # Los campos que no están acá se ignoran (el default de Pydantic, dejado
    # explícito): un cliente viejo que todavía manda `sensei_mode` —el modo
    # Sensei se retiró el 27/9/2026— sigue recibiendo su respuesta, no un 422.
    model_config = ConfigDict(extra="ignore")

    messages: list[OAIMessage]
    model: str | None = None
    local_model: str | None = None
    cloud_model: str | None = None
    routing_mode: str | None = None
    stream: bool = False
    # Daimon extension: consecutive errors so far on this task, fed to the policy.
    error_count: int = 0
    # Daimon extension: session identifier for correction tracking.
    session_id: str | None = None
    # Variante de razonamiento del modelo de la nube (`low`, `high`, `max`...;
    # ver reasoning_variants). `None` = Default: no se manda nada.
    reasoning_variant: str | None = Field(default=None, max_length=20)
    # Daimon extension: skip knowledge/skill routing for this turn (A/B baseline).
    knowledge: bool = True
    # Daimon extension: `False` = el turno no se guarda en misMEM. Lo mandan las preguntas
    # sobre la app (la ayuda, el resumen de la ficha): no son datos de la persona.
    remember: bool = True
    # Daimon extension: lo que la persona marcó con candado en su ficha. Sólo se
    # agrega al prompt si el turno no puede salir de la máquina (`_stays_local`).
    private_context: str | None = Field(default=None, max_length=2000)
    # Daimon extension: custom generation parameters.
    max_tokens: int | None = None
    temperature: float | None = None
    # Daimon extension: answer from this document project's RAG instead of the
    # agent pipeline.
    project_id: str | None = None
    # Daimon extension: tenant that owns `project_id`; the RAG turn resolves
    # the project and its corpus under this tenant, like /v1/projects does.
    tenant_id: str = "personal"


class PolicyUpdate(BaseModel):
    mode: EscalationMode | None = None

    @field_validator("mode", mode="before")
    @classmethod
    def _legacy_mode(cls, value: object) -> object:
        # Un cliente viejo todavía puede mandar "hybrid": se lee como local.
        if isinstance(value, str) and value in LEGACY_MODES:
            return LEGACY_MODES[value]
        return value

    error_threshold: int | None = Field(default=None, ge=1)
    confidence_threshold: float | None = Field(default=None, ge=0.0, le=1.0)
    escalate_on_low_confidence: bool | None = None


class CloudProviderUpdate(BaseModel):
    provider: str
    api_key: str | None = None
    model: str | None = None
    base_url: str | None = None
    max_tokens_param: str | None = None


# Topes del 👍. misMEM guarda como mucho 4000 caracteres por recuerdo
# (`MismemClient.remember`), así que esto no recorta nada que se fuera a
# guardar: sólo impide que un cuerpo arbitrario ocupe memoria del host.
REMEMBER_TEXT_MAX = 50_000
REMEMBER_MESSAGES_MAX = 1_000


class ChatRememberMessage(BaseModel):
    """Un mensaje de la conversación que acompaña al 👍: texto plano, como lo manda el shell."""

    role: str = Field(max_length=20)
    content: str = Field(max_length=REMEMBER_TEXT_MAX)


class ChatRememberRequest(BaseModel):
    """Body de `POST /v1/chat/remember`: el 👍 de una respuesta del chat.

    Guarda en misMEM el intercambio que la persona aprobó, para que la próxima
    vez que pase algo parecido Daimon ya lo tenga presente.
    """

    # La conversación real hasta la respuesta aprobada, no un placeholder.
    messages: list[ChatRememberMessage] = Field(max_length=REMEMBER_MESSAGES_MAX)
    # La respuesta aprobada, tal como la vio la persona.
    content: str = Field(max_length=REMEMBER_TEXT_MAX)
    # La respuesta aprobada se armó con datos privados: no se guarda en misMEM.
    private: bool = False


class UpdateActiveSporesRequest(BaseModel):
    spore_paths: list[str]


class CompileSporeRequest(BaseModel):
    input_path: str
    # El label es parte del nombre del artefacto (`<label>.spore`): un nombre
    # simple, sin separadores ni `..`, o la salida se escapa de data/spores
    # (issue #176).
    domain_label: str = Field(pattern=r"^[A-Za-z0-9_-]+$")
    model_name: str = "Qwen/Qwen2.5-Coder-1.5B"
    codec: str = "lzma"


class BrowserActionRequest(BaseModel):
    type: str  # navigate | click | scroll | type | key | back
    url: str | None = None
    x: float | None = None
    y: float | None = None
    dy: float | None = None
    text: str | None = None
    key: str | None = None


class BrowserAgentRequest(BaseModel):
    goal: str
    start_url: str | None = None
    max_steps: int = 8
    model: str | None = None  # "connection:<id>[/<modelo>]" = el elegido; "cloud" = la activa; nada = el local


class BrowserPinRequest(BaseModel):
    name: str


class BrowserResumeRequest(BaseModel):
    slug: str


class CodeAgentRequest(BaseModel):
    task: str
    max_steps: int = 12
    allow_edits: bool = False
    #: Los pasos ya hechos, con el que esperaba permiso al final: se ejecuta ése y se sigue.
    #: Hasta 20, el tope de pasos de una corrida (`agents_routes`).
    approved: list[dict[str, Any]] = Field(default_factory=list, max_length=20)
    model: str | None = None


class IntentRequest(BaseModel):
    message: str
    model: str | None = None


class ProposalScanRequest(BaseModel):
    # Which scanners to run; defaults to all known types.
    types: list[str] = list(PROPOSAL_TYPES)


class ProposalExecuteRequest(BaseModel):
    """Explicit confirmation to run one server-owned, safe proposal action."""

    type: str
    confirmed: bool = False


class TerminalRequest(BaseModel):
    command: str
    # Optional per-request timeout; the 30s ceiling is the security contract
    # (a request can shorten the window but never extend it).
    timeout_secs: int | None = Field(default=None, ge=1, le=30)
    # La carpeta de la sesión del Editor (relativa a la raíz o absoluta bajo una raíz permitida),
    # como la terminal de host-rs. Sin ella, la raíz de Daimon.
    cwd: str | None = Field(default=None, max_length=4096)


class FileWriteRequest(BaseModel):
    path: str
    content: str


class DeviceRegisterRequest(BaseModel):
    """Body for `POST /v1/devices/register`: an FCM device token to notify."""

    token: str = Field(min_length=1)
    platform: str = "android"
    label: str = ""


class DeviceUnregisterRequest(BaseModel):
    token: str = Field(min_length=1)


class PushTestRequest(BaseModel):
    """Body for `POST /v1/push/test`: fan a notification out to all devices."""

    title: str = "Daimon"
    body: str = "Notificación de prueba"
