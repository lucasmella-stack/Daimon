"""Mellum programa y Gemma charla: el modelo de código sube a la placa sólo mientras alguien programa.

En la GTX 1650 entra un modelo a la vez. Gemma 4 E4B charla, habla y ve; Mellum 2.1 no ve, piensa
antes de cada respuesta y su castellano flojea (probado el 12/11/2026), pero resuelve el 22 % de
los arreglos de la historia de Lucas contra el 8 % de Gemma (banco, 11/11/2026). Por eso el host
carga Mellum cuando empieza una corrida de código con el modelo local y vuelve a Gemma cuando
nadie programó durante `grace_s`: las micro-tareas seguidas del Equipo no lo hacen ir y volver.

El perfil es un archivo como `local-model.env` (`.daimon-runtime/local-model.codigo.env`, o el que
diga `DAIMON_CODE_MODEL_CONFIG`). Sin él, Gemma hace todo como antes. Además de lo que lee
`scripts/start-llm.sh`, el perfil trae cómo se le habla al modelo en el agente, con los valores
con que se midió en el banco:

    DAIMON_AGENT_SAMPLING      muestreo por pedido, JSON (`{"temperature": 0.6, ...}`)
    DAIMON_AGENT_TURN_TOKENS   piso de tokens por turno (el pensamiento también los gasta)
    DAIMON_AGENT_MIN_STEPS     piso de pasos de la corrida
    DAIMON_AGENT_MIN_SECONDS   piso del presupuesto de la corrida
    DAIMON_CLOSE_TESTS         el freno al cerrar, para las corridas con este modelo

Mientras Mellum está cargado el chat también le habla a él (es el único modelo en memoria): el
selector lo muestra por su alias y sin visión, igual que cualquier modelo que sirva llama-server.

Con el núcleo local (`DAIMON_LOCAL_NUCLEO=1`, docs/guides/vision-chica.md) no hay cambio: la charla
es Gemma E2B en el procesador y Mellum vive en la placa todo el tiempo. El lanzador exporta
`DAIMON_CODE_BASE_URL` y `configure` arma un `FixedCodeEngine`, que sólo le dice a cada corrida
dónde está Mellum.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from .local_switch import LLAMA, LocalSwitchBackend, SwitchState, repo_root

log = logging.getLogger("daimon-host")

PROFILE_ENV = "DAIMON_CODE_MODEL_CONFIG"
GRACE_ENV = "DAIMON_CODE_MODEL_GRACE_S"
#: Con el núcleo local: dónde vive Mellum, fijo (lo exporta `scripts/daimon`). Sin esto, se cambia.
CODE_URL_ENV = "DAIMON_CODE_BASE_URL"
#: Lo que espera sin corridas antes de volver a Gemma: más que el hueco entre dos micro-tareas.
DEFAULT_GRACE_S = 180.0

_TRUE = {"1", "true", "on", "si", "sí"}


def profile_path() -> Path:
    raw = os.environ.get(PROFILE_ENV, "").strip()
    return Path(raw) if raw else repo_root() / ".daimon-runtime" / "local-model.codigo.env"


def read_env_file(path: Path) -> dict[str, str]:
    """Las líneas `CLAVE=valor` de un perfil, sin comentarios ni comillas alrededor."""
    values: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, sep, value = line.partition("=")
        if sep:
            values[key.strip().removeprefix("export ").strip()] = value.strip().strip("'\"")
    return values


def _positive_int(raw: str | None, name: str) -> int | None:
    if not raw:
        return None
    try:
        value = int(raw)
    except ValueError:
        value = 0
    if value <= 0:
        raise ValueError(f"{name}={raw!r} tiene que ser un entero positivo")
    return value


@dataclass(frozen=True)
class CodeProfile:
    """El modelo de código según su perfil, y lo que cambia en las corridas que lo usan."""

    path: Path
    alias: str
    #: El archivo del modelo (`DAIMON_LLM_GGUF`): de ahí sale su nombre (`local_parts`).
    gguf: str = ""
    context_tokens: int | None = None
    thinks: bool = False
    sampling: dict[str, Any] = field(default_factory=dict)
    turn_tokens: int | None = None
    min_steps: int | None = None
    min_seconds: int | None = None
    close_tests: bool = False
    # Con el núcleo prendido Mellum vive en la placa todo el tiempo y la charla va a otro servidor:
    # las corridas le hablan directo acá (`DAIMON_CODE_BASE_URL`). None: el mismo del chat.
    base_url: str | None = None

    @classmethod
    def from_file(cls, path: Path) -> CodeProfile:
        """Lee el perfil; un perfil roto es un error, no un «sin modelo de código» silencioso."""
        env = read_env_file(path)
        alias = env.get("DAIMON_LLM_ALIAS", "")
        if not env.get("DAIMON_LLM_GGUF") or not alias:
            raise ValueError(f"{path}: el perfil de código necesita DAIMON_LLM_GGUF y DAIMON_LLM_ALIAS")
        raw_sampling = env.get("DAIMON_AGENT_SAMPLING", "")
        try:
            sampling = json.loads(raw_sampling) if raw_sampling else {}
        except ValueError:
            sampling = None
        if not isinstance(sampling, dict):
            raise ValueError(f"{path}: DAIMON_AGENT_SAMPLING tiene que ser un objeto JSON, no {raw_sampling!r}")
        return cls(
            path=path,
            alias=alias,
            gguf=env.get("DAIMON_LLM_GGUF", ""),
            context_tokens=_positive_int(env.get("DAIMON_CTX"), "DAIMON_CTX"),
            thinks=env.get("DAIMON_LLM_THINKING", "") == "1",
            sampling=sampling,
            turn_tokens=_positive_int(env.get("DAIMON_AGENT_TURN_TOKENS"), "DAIMON_AGENT_TURN_TOKENS"),
            min_steps=_positive_int(env.get("DAIMON_AGENT_MIN_STEPS"), "DAIMON_AGENT_MIN_STEPS"),
            min_seconds=_positive_int(env.get("DAIMON_AGENT_MIN_SECONDS"), "DAIMON_AGENT_MIN_SECONDS"),
            close_tests=env.get("DAIMON_CLOSE_TESTS", "").strip().lower() in _TRUE,
        )

    def endpoint(self, endpoint: Any) -> Any:
        """El endpoint local de la corrida, hablándole a este modelo como se lo midió."""
        return replace(
            endpoint,
            base_url=self.base_url or endpoint.base_url,
            model=self.alias,
            context_tokens=self.context_tokens or endpoint.context_tokens,
            # El que piensa vuelve a leer lo que pensó antes de cada herramienta (así se midió).
            keep_reasoning=self.thinks or endpoint.keep_reasoning,
            extra_body={**(endpoint.extra_body or {}), **self.sampling} or None,
        )

    def policy(self, policy: dict[str, Any]) -> dict[str, Any]:
        """La política de la corrida con los pisos del perfil; lo que ya pide más, queda."""
        out = dict(policy)
        for key, floor, default in (
            ("max_tokens", self.turn_tokens, 4096),
            ("max_steps", self.min_steps, 24),
            ("timeout_seconds", self.min_seconds, 1200),
        ):
            if floor:
                out[key] = max(int(out.get(key) or default), floor)
        if self.close_tests:
            out["close_tests"] = True
        return out


class CodeEngine:
    """Quién tiene la placa: el modelo de chat o el de código, con un contador de corridas."""

    def __init__(
        self,
        switch: LocalSwitchBackend,
        profile: CodeProfile,
        *,
        grace_s: float = DEFAULT_GRACE_S,
        timer: Callable[[float, Callable[[], None]], Any] = threading.Timer,
    ) -> None:
        self.switch = switch
        self.profile = profile
        self.grace_s = grace_s
        self._make_timer = timer
        self._lock = threading.Lock()
        self._users = 0
        self._timer: Any = None
        # Si el host arrancó con Mellum cargado (se reinició en medio de una corrida), vuelve solo.
        self.serving = self._served() == profile.alias
        if self.serving:
            with self._lock:
                self._schedule_return()

    # -- lo que usa la corrida -------------------------------------------------------

    @asynccontextmanager
    async def lease(self) -> AsyncIterator[CodeProfile | None]:
        """Mellum cargado mientras dure el bloque; None si no corresponde (Ollama elegido)."""
        profile = await asyncio.to_thread(self.acquire)
        try:
            yield profile
        finally:
            if profile is not None:
                await asyncio.to_thread(self.release)

    def acquire(self) -> CodeProfile | None:
        if not self._usable():
            return None
        with self._lock:
            self._users += 1
            self._cancel_timer()
            if not self.serving:
                try:
                    self._swap(to_code=True)
                except Exception:
                    self._users -= 1
                    raise
            return self.profile

    def release(self) -> None:
        with self._lock:
            self._users = max(0, self._users - 1)
            if self._users == 0 and self.serving:
                self._schedule_return()

    # -- el cambio ---------------------------------------------------------------------

    def _usable(self) -> bool:
        # Con un modelo de Ollama elegido en el selector, Daimon no le cambia el modelo a nadie.
        return self.switch.provider == LLAMA and self.switch.llama is not None and self.switch.control is not None

    def _served(self) -> str | None:
        llama = self.switch.llama
        if llama is None or self.switch.provider != LLAMA:
            return None
        try:
            return llama.served_status().get("served")
        except Exception:  # noqa: BLE001 - caído o cargando: no se sabe quién sirve
            return None

    def _cancel_timer(self) -> None:
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None

    def _schedule_return(self) -> None:
        self._cancel_timer()
        timer = self._make_timer(self.grace_s, self._return_if_idle)
        if hasattr(timer, "daemon"):
            timer.daemon = True
        timer.start()
        self._timer = timer

    def _return_if_idle(self) -> None:
        with self._lock:
            self._timer = None
            if self._users or not self.serving:
                return
            try:
                self._swap(to_code=False)
            except Exception as exc:  # noqa: BLE001 - queda dicho en el estado del selector
                log.warning("modelo de código: no se pudo volver al de chat: %s", exc)

    def _swap(self, *, to_code: bool) -> None:
        """Para el `llm` y lo levanta con el otro perfil. Sin cambio a medias: si falla, vuelve Gemma."""
        switch, control, llama = self.switch, self.switch.control, self.switch.llama
        assert control is not None and llama is not None  # noqa: S101 - lo garantiza _usable
        from_id = self._served() or llama.model_id
        to_id = self.profile.alias if to_code else llama.model_id
        switch.switch = SwitchState("switching", from_id, to_id)
        config = self.profile.path if to_code else None
        try:
            reason = control.stop() or control.start(config=config)
            if reason:
                raise RuntimeError(reason)
        except Exception as exc:
            if to_code:
                # Gemma de vuelta antes de contar la falla: nadie se queda sin modelo.
                control.stop()
                control.start()
            llama.forget()
            self.serving = self._served() == self.profile.alias
            switch.switch = SwitchState("failed", from_id, to_id, str(exc))
            raise RuntimeError(f"no se pudo cargar el modelo de código ({self.profile.alias}): {exc}") from exc
        llama.forget()
        self.serving = to_code
        switch.switch = SwitchState("idle", from_id, to_id)
        log.info("modelo local: ahora %s (%s)", to_id, "código" if to_code else "chat")


class FixedCodeEngine:
    """Mellum en la placa todo el tiempo (el núcleo local charla en el procesador): nada que cambiar.

    Medido el 12/11/2026: con Gemma E2B charlando y la visión en el procesador, Mellum puede quedarse
    cargado; cada corrida de código sólo necesita hablarle a su servidor con su perfil.
    """

    def __init__(self, profile: CodeProfile) -> None:
        self.profile = profile

    @asynccontextmanager
    async def lease(self) -> AsyncIterator[CodeProfile]:
        yield self.profile


def _fixed_url_usable(url: str) -> bool:
    """El modo fijo sólo con el núcleo y en esta máquina: la corrida lleva el código y la clave del local.

    Sin el núcleo, `DAIMON_CODE_BASE_URL` olvidada en el `.env` mandaba las corridas a Gemma con el
    perfil de Mellum; con una dirección de otra máquina, el código salía sin que nadie lo notara.
    """
    from ..local_url import is_local_url
    from .local_switch import nucleo_on

    if not nucleo_on():
        log.warning("%s sin DAIMON_LOCAL_NUCLEO=1: no se usa, el modelo de código se cambia como siempre", CODE_URL_ENV)
        return False
    if not is_local_url(url):
        log.warning("%s=%s no es de esta máquina: no se usa", CODE_URL_ENV, url)
        return False
    return True


_ENGINE: CodeEngine | FixedCodeEngine | None = None


def configure(local: Any) -> CodeEngine | FixedCodeEngine | None:
    """Arma el motor de código si hay perfil; lo llama `backends.factory` con el backend local."""
    global _ENGINE
    _ENGINE = None
    path = profile_path()
    if not isinstance(local, LocalSwitchBackend) or not path.is_file():
        return None
    try:
        profile = CodeProfile.from_file(path)
        grace = float(os.environ.get(GRACE_ENV, "") or DEFAULT_GRACE_S)
    except ValueError as exc:
        log.warning("modelo de código sin usar: %s", exc)
        return None
    fixed = os.environ.get(CODE_URL_ENV, "").strip().rstrip("/")
    if fixed and _fixed_url_usable(fixed):
        _ENGINE = FixedCodeEngine(replace(profile, base_url=fixed))
        log.info("modelo de código: %s fijo en %s (%s)", profile.alias, fixed, path)
        return _ENGINE
    _ENGINE = CodeEngine(local, profile, grace_s=grace)
    log.info("modelo de código: %s (%s)", profile.alias, path)
    return _ENGINE


def current() -> CodeEngine | FixedCodeEngine | None:
    return _ENGINE
