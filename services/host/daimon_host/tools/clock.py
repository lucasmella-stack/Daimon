"""El reloj de Daimon: qué día y qué hora es, sin que el modelo lo adivine (28/11/2026).

A la charla principal nunca se le decía la fecha: a «¿qué día es hoy?» el modelo local contestaba
«no tengo acceso a información en tiempo real», y con una fecha relativa («¿qué día cae el viernes?»)
inventaba. Cuando el mensaje pregunta por el tiempo, el host pone la fecha y la hora de la casa y el
modelo sólo las dice.

El reloj vive en host-rs (`crates/daimon-tools/src/clock.rs`): qué preguntas lo disparan, la fecha
dicha en castellano y la frase para el modelo. Acá queda el cliente, que le manda el mensaje y la
zona de la casa. Si host-rs no contesta, el chat sigue sin reloj y queda dicho en el log.
"""

from __future__ import annotations

import logging

from ..bots.schedule import local_tz_name
from ..http_client import HostRsJsonClient, PostFn, host_rs_url
from .registry import Tool, ToolError

logger = logging.getLogger(__name__)

NAME = "reloj"
#: Un reloj que tarda no sirve: host-rs contesta en milisegundos o no está.
_TIMEOUT_SECS = 2.0
#: Causas ya avisadas: se loguea una vez por causa y no una por turno.
_FAILURES: set[str] = set()


class ClockAnswer(dict):
    """La fecha y la hora que dio host-rs, con la frase para el modelo al lado.

    La frase no va adentro del dato a propósito: el dato viaja en la traza del turno que ve la
    app, y la consigna no tiene que aparecer ahí.
    """

    said: str = ""


class HostRsTools(HostRsJsonClient):
    """Las herramientas deterministas que viven en host-rs."""

    def detect(self, text: str, tz: str) -> dict:
        """La herramienta que dispara con `text`, o ``{"tool": None}``."""
        return self._post(f"{self._base_url}/v1/tools/detect", {"text": text, "tz": tz})

    def run(self, name: str, tz: str) -> dict:
        """Una herramienta por nombre, sin mirar ningún mensaje."""
        return self._post(f"{self._base_url}/v1/tools/native/{name}", {"tz": tz})


def _answer(data: dict) -> ClockAnswer:
    answer = ClockAnswer(data["result"])
    answer.said = data["say"]
    return answer


def build_clock_tool(post_fn: PostFn | None = None) -> Tool:
    """El reloj, disparado por el contenido del mensaje: no hace falta nombrarlo.

    Args:
        post_fn: Para probar sin host-rs vivo: ``(url, payload) -> dict``.
    """

    def client() -> HostRsTools:
        # La URL se lee en cada pedido: el puerto de host-rs sale del entorno.
        return HostRsTools(host_rs_url(), post_fn=post_fn, timeout=_TIMEOUT_SECS)

    def detect(text: str) -> ClockAnswer | None:
        base = host_rs_url()
        try:
            data = client().detect(text, local_tz_name())
            found = _answer(data) if data.get("tool") == NAME else None
        except Exception as exc:  # noqa: BLE001 — el chat no se rompe por el reloj
            cause = f"{type(exc).__name__}:{exc}"
            if cause not in _FAILURES:
                _FAILURES.add(cause)
                logger.warning(
                    "reloj APAGADO: host-rs en %s no contestó /v1/tools/detect (%s). Si host-rs es "
                    "anterior al 28/11/2026 hay que recompilarlo (cargo build --release).",
                    base, exc,
                )  # fmt: skip
            return None
        _FAILURES.clear()
        return found

    def run(_params: dict | None = None) -> ClockAnswer:
        try:
            return _answer(client().run(NAME, local_tz_name()))
        except Exception as exc:
            raise ToolError(f"host-rs no dio la hora: {exc}") from exc

    return Tool(
        name=NAME,
        description="Dice la fecha y la hora de ahora en la casa de la persona.",
        parameters={"properties": {}, "required": []},
        executor=run,
        detect=detect,
        say=lambda answer: answer.said,  # type: ignore[attr-defined]
    )
