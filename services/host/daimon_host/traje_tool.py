"""La herramienta `traje` del agente: Daimon mira y arregla sus propios motores (15/12/2026).

«Daimon debe poder arreglar la app de Daimon». El agente pide el estado del traje o que
reinicie o recalibre un papel; lo hace el mismo binario que el vigía (`routes/traje_routes.Traje`),
así no hay un segundo camino a los motores. Bajar de escalón, apagar o volver atrás los sigue
decidiendo el vigía con sus señales.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from .routes.traje_routes import TrajeError

ACCIONES = ("estado", "reiniciar", "recalibrar")
PAPELES = ("charla", "codigo", "capturas", "imagenes")
#: Lo último del vigía que se le cuenta al agente.
ACCIONES_EN_RESUMEN = 5


def _papel(nombre: str, dato: dict[str, Any]) -> str:
    if dato.get("apagado"):
        return f"- {nombre}: apagado (no entra en esta máquina)"
    medicion = dato.get("medicion") or {}
    velocidad = medicion.get("escribe_tps")
    texto = f"- {nombre}: {dato.get('model_id', '?')}"
    texto += f", {round(float(velocidad), 1)} tok/s" if velocidad is not None else ", sin medir"
    return texto + (" (lento)" if dato.get("lento") else "")


def resumen(estado: dict[str, Any]) -> str:
    """El estado del traje en pocas líneas, para que el modelo lo lea y se lo cuente a la persona."""
    lineas: list[str] = []
    perfil = estado.get("perfil")
    if not isinstance(perfil, dict):
        lineas.append("El traje no está calibrado todavía: los motores corren con lo prudente.")
    else:
        lineas.append("Motores locales:")
        papeles = perfil.get("papeles") or {}
        lineas += [_papel(nombre, papeles[nombre]) for nombre in PAPELES if isinstance(papeles.get(nombre), dict)]
    if estado.get("solo_nube"):
        lineas.append("La persona usa sólo la nube: el traje no calibra al arrancar ni propone modelos locales.")
    nube = estado.get("nube") or {}
    if nube.get("recomienda"):
        lineas.append(str(nube.get("motivo") or "En esta máquina conviene la nube."))
    acciones = estado.get("acciones") or []
    if acciones:
        lineas.append("Lo último que hizo el vigía:")
        for accion in acciones[-ACCIONES_EN_RESUMEN:]:
            linea = f"- {accion.get('accion')} {accion.get('papel') or ''} ({accion.get('senal')})"
            if accion.get("error"):
                linea += f": falló, {accion['error']}"
            lineas.append(linea)
    for propuesta in estado.get("propuestas") or []:
        lineas.append(
            f"Propone bajar {propuesta.get('model_id')} ({propuesta.get('gb')} GB) para {propuesta.get('papel')}."
        )
    if estado.get("aviso"):
        lineas.append(f"Aviso del traje: {estado['aviso']}")
    return "\n".join(lineas)


def traje_call(traje: Any) -> Callable[[dict[str, Any]], str]:
    """La herramienta atada a un `Traje`: siempre devuelve texto, un fallo como `error: ...`."""

    def run(args: dict[str, Any]) -> str:
        accion = str(args.get("accion") or "estado").strip()
        if accion not in ACCIONES:
            return f"error: la acción es una de {', '.join(ACCIONES)}"
        if accion == "estado":
            return resumen(traje.estado())
        papel = str(args.get("papel") or "").strip()
        if papel not in PAPELES:
            return f"error: el papel es uno de {', '.join(PAPELES)}"
        try:
            estado = traje.actuar(accion, papel)
        except TrajeError as exc:
            return f"error: {exc}"
        return f"Listo: {accion} {papel}.\n{resumen(estado)}"

    return run
