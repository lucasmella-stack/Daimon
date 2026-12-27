"""Quién cuida la PC: el aviso del traje y el modelo que lo redacta (15/12/2026).

«Poder configurar desde Cerebro un modelo que te optimice la PC y que aparezca el monitorcito con
una notificación para avisarte». El aviso sale del estado del traje: lo que hizo el vigía,
un papel lento o que en esta máquina conviene la nube. El modelo elegido (`local`, `nube` o
`ninguno`) sólo lo redacta en castellano: la acción que se ofrece (reiniciar o recalibrar un papel)
la decide este módulo, y si el modelo falla o no hay, queda el texto fijo. El vigía sigue sin
decidir con un modelo.
"""

from __future__ import annotations

import json
import logging
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .traje_tool import resumen

logger = logging.getLogger(__name__)

#: Quién puede cuidar la PC. `local` y `nube` son las referencias de `models_routes.resolve_target`.
MODELOS = ("ninguno", "local", "nube")
ARCHIVO = "cuidador.json"
#: Sin elección guardada. «ninguno» además apaga las reparaciones del vigía (`mecanico_apagado` en
#: Rust, 16/12): sin elegir no se apagan, así que el defecto es el modelo local.
POR_DEFECTO = "local"
#: Cómo se nombra cada papel en un aviso.
NOMBRE_PAPEL = {"charla": "la charla", "codigo": "el código", "capturas": "las capturas", "imagenes": "las imágenes"}
#: El verbo de cada acción del vigía, en primera persona: el aviso lo dice Daimon.
VERBO = {
    "reiniciar": "Reinicié",
    "recalibrar": "Recalibré",
    "bajar_escalon": "Pasé a un modelo más liviano",
    "al_procesador": "Pasé al procesador",
    "apagar": "Apagué",
    "volver_al_anterior": "Volví a las perillas anteriores",
}
#: Lo que se le pide al modelo que cuida la PC. Corto: es una burbuja, no una charla.
PEDIDO = (
    "Sos Daimon. Reescribí el aviso de abajo para la persona, en castellano rioplatense, en una o "
    "dos oraciones cortas y en primera persona. Decí sólo lo que dice el aviso: no agregues hechos, "
    "números, pasos ni consejos que no estén ahí. Sólo el texto, sin comillas.\n\n"
    "Ejemplo. Aviso: «Reinicié el código: se había quedado sin memoria.» → El motor del código se "
    "había quedado sin memoria, así que lo reinicié."
)

#: `(modelo, mensajes) -> texto`: la puerta cruda del host (`models_routes.complete_raw`).
Completar = Callable[[str, list[dict[str, str]]], str]


#: Las señales del vigía (`detalle_senal` en Rust), dichas para la persona. Por prefijo o contenido.
POR_QUE = (
    ("oom", "se había quedado sin memoria"),
    ("motor caído", "se había caído"),
    ("tps promedio", "andaba más lento que lo calibrado"),
    ("memoria disponible", "la máquina se estaba quedando sin memoria"),
    ("a pedido", "me lo pediste"),
    ("los últimos", "las últimas respuestas salían peores"),
)
#: Una redacción del modelo más larga que esto no es un aviso de burbuja: queda el texto fijo.
LARGO_MAXIMO = 240


def _por_que(senal: object) -> str | None:
    texto = str(senal or "")
    return next((dicho for clave, dicho in POR_QUE if clave in texto), None)


def _redaccion_valida(texto: str) -> bool:
    """El modelo chico a veces devuelve el pedido cortado o lo cita entre comillas: eso no se muestra."""
    return bool(texto) and len(texto) <= LARGO_MAXIMO and not any(c in texto for c in "«»") and "Aviso" not in texto


def _papel(papel: object) -> str:
    return NOMBRE_PAPEL.get(str(papel), str(papel or "un motor"))


def _aviso_de_accion(accion: dict[str, Any]) -> dict[str, Any]:
    papel = accion.get("papel")
    verbo = VERBO.get(str(accion.get("accion")), str(accion.get("accion")).capitalize())
    texto = f"{verbo} {_papel(papel)}" if papel else verbo
    por_que = _por_que(accion.get("senal"))
    if por_que:
        texto += f": {por_que}"
    ofrece = None
    if accion.get("error"):
        texto += f", pero no salió: {accion['error']}"
        if papel:
            ofrece = {"accion": "reiniciar", "papel": papel}
    return {"id": f"accion:{accion.get('t')}", "texto": f"{texto}.", "accion": ofrece}


def aviso_fijo(estado: dict[str, Any], *, desde: int) -> dict[str, Any] | None:
    """La novedad más importante del traje desde `desde` (epoch), con su texto fijo, o None.

    Primero lo último que hizo el vigía (si es más nuevo que `desde`), después la nube recomendada y
    por último un papel lento. Quien usa sólo la nube sólo recibe lo que hizo el vigía.
    """
    acciones = [a for a in estado.get("acciones") or [] if isinstance(a, dict) and int(a.get("t") or 0) > desde]
    if acciones:
        return _aviso_de_accion(acciones[-1])
    if estado.get("solo_nube"):
        return None
    nube = estado.get("nube") or {}
    if nube.get("recomienda"):
        return {"id": f"nube:{nube.get('motivo')}", "texto": str(nube.get("motivo")), "accion": None}
    papeles = (estado.get("perfil") or {}).get("papeles") or {}
    for papel in NOMBRE_PAPEL:
        dato = papeles.get(papel)
        if isinstance(dato, dict) and dato.get("lento") and not dato.get("apagado"):
            return {
                "id": f"lento:{papel}",
                "texto": f"{_papel(papel).capitalize()} va más lento de lo que debería. ¿Lo recalibro?",
                "accion": {"accion": "recalibrar", "papel": papel},
            }
    return None


class Cuidador:
    """El modelo que cuida la PC: lo guarda en la carpeta del traje y redacta los avisos."""

    def __init__(self, *, config: Callable[[], Path], completar: Completar | None) -> None:
        self.config = config
        self.completar = completar
        # Un aviso se redacta una sola vez: el shell lo pide cada 30 s.
        self._redactados: dict[tuple[str, str, str], str] = {}
        self._lock = threading.Lock()

    def modelo(self) -> str:
        try:
            dato = json.loads((self.config() / ARCHIVO).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return POR_DEFECTO
        modelo = dato.get("modelo") if isinstance(dato, dict) else None
        return modelo if modelo in MODELOS else POR_DEFECTO

    def elegir(self, modelo: str) -> str:
        if modelo not in MODELOS:
            raise ValueError(f"el modelo que cuida la PC es uno de {', '.join(MODELOS)}")
        carpeta = self.config()
        carpeta.mkdir(parents=True, exist_ok=True)
        (carpeta / ARCHIVO).write_text(json.dumps({"modelo": modelo}) + "\n", encoding="utf-8")
        return modelo

    def aviso(self, estado: dict[str, Any], *, desde: int) -> dict[str, Any] | None:
        """El aviso fijo, redactado por el modelo elegido si hay uno y contesta."""
        aviso = aviso_fijo(estado, desde=desde)
        modelo = self.modelo()
        if aviso is None or modelo == "ninguno" or self.completar is None:
            return aviso
        clave = (modelo, aviso["id"], aviso["texto"])
        with self._lock:
            if clave not in self._redactados:
                self._redactados[clave] = self._redactar(modelo, estado, aviso["texto"])
            texto = self._redactados[clave]
        return {**aviso, "texto": texto}

    def _redactar(self, modelo: str, estado: dict[str, Any], fijo: str) -> str:
        mensajes = [
            {"role": "system", "content": PEDIDO},
            {
                "role": "user",
                "content": f"Para que entiendas, el estado del traje:\n{resumen(estado)}\n\nAviso: «{fijo}»",
            },
        ]
        completar = self.completar
        assert completar is not None
        try:
            texto = completar("local" if modelo == "local" else "nube", mensajes).strip().strip('"')
        except Exception as exc:  # noqa: BLE001 - un modelo caído no tapa el aviso: queda el texto fijo
            logger.warning("el modelo que cuida la PC no redactó el aviso: %s", exc)
            return fijo
        if not _redaccion_valida(texto):
            logger.warning("el modelo que cuida la PC devolvió algo que no es un aviso: queda el texto fijo")
            return fijo
        return texto
