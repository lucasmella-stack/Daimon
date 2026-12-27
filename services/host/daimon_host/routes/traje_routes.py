"""El traje en Cerebro → Modelos: cómo está calibrado, qué hizo el vigía y qué propone.

`GET /v1/traje` lee el estado del binario `daimon-traje estado --json` (con tope de 5 s) y le
suma la bitácora `traje.log` de la carpeta de config. Si el binario no está compilado o no
contesta, la respuesta sale del perfil y de los archivos solos, con un `aviso` que lo dice.

`POST /v1/traje/actuar {accion, papel}` reinicia o recalibra un papel por el mismo camino que el
vigía (`daimon-traje actuar`): lo usan la herramienta `traje` del agente y el aviso del monitorcito.

`POST /v1/traje/adoptar` toma los archivos de variables que no tienen la marca del traje (los
afinó alguien a mano) y devuelve el estado nuevo. El vigía nunca baja modelos: las propuestas de
bajar salen acá y el botón «Bajar» usa la descarga del catálogo que ya existe.
"""

from __future__ import annotations

import json
import os
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ..paths import DAIMON_ROOT

if TYPE_CHECKING:
    from ..traje_cuidador import Cuidador

#: Cuánto se espera al binario. Pasado el tope, la ruta contesta con lo que hay en disco.
TIEMPO_MAXIMO_S = 5.0
#: Las acciones que se muestran: las últimas, en orden.
ACCIONES_VISIBLES = 20
PERFIL = "perfil-maquina.json"
BITACORA = "traje.log"
#: Los archivos de variables que escribe el traje (los mismos que `daimon_o`).
ARCHIVOS_DE_VARIABLES = ("nucleo.env", "local-model.codigo.env")
MARCA = "# Escrito por el traje"
#: La marca de «uso sólo la nube» en la carpeta del traje (`orquesta::MARCA_SOLO_NUBE` en Rust).
SOLO_NUBE = "solo-nube"
#: Lo que puede tardar una acción a pedido: recalibrar un papel en el procesador lleva minutos.
TIEMPO_MAXIMO_ACTUAR_S = 1200.0

Accion = Literal["reiniciar", "recalibrar"]
PapelTraje = Literal["charla", "codigo", "capturas", "imagenes"]


class PedidoCuidador(BaseModel):
    modelo: Literal["ninguno", "local", "nube"]


class PedidoSoloNube(BaseModel):
    activo: bool


class PedidoActuar(BaseModel):
    accion: Accion
    papel: PapelTraje


class TrajeError(Exception):
    """El traje no pudo hacer lo pedido: el mensaje es el motivo, para decírselo a la persona."""


def config_dir() -> Path:
    """La carpeta de config del traje: `DAIMON_O_CONFIG_DIR` o `<repo>/.daimon-runtime`.

    Es la misma regla que `scripts/daimon-o` y `scripts/daimon` (`traje_config`).
    """
    raw = os.environ.get("DAIMON_O_CONFIG_DIR", "").strip()
    return Path(raw).expanduser() if raw else DAIMON_ROOT / ".daimon-runtime"


def binario_por_defecto() -> Path:
    """Primero el de release y después el de debug, como `scripts/daimon-o`."""
    target = DAIMON_ROOT / "services" / "host-rs" / "target"
    for perfil in ("release", "debug"):
        ruta = target / perfil / "daimon-traje"
        if ruta.is_file():
            return ruta
    return target / "release" / "daimon-traje"


def _perfil_valido(dato: object) -> dict | None:
    """Un perfil sirve si es un objeto con `papeles` como objeto; si no, no se muestra."""
    if isinstance(dato, dict) and isinstance(dato.get("papeles"), dict):
        return dato
    return None


def _leer_bitacora(config: Path) -> tuple[list[dict], list[dict]]:
    """Devuelve (acciones, propuestas). Las líneas que no son JSON se saltan."""
    ruta = config / BITACORA
    if not ruta.is_file():
        return [], []
    try:
        lineas = ruta.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return [], []
    acciones: list[dict] = []
    propuestas: dict[str, dict] = {}
    for linea in lineas:
        try:
            dato = json.loads(linea)
        except ValueError:
            continue
        if not isinstance(dato, dict):
            continue
        if dato.get("propuesta"):
            # Una por modelo: la última manda (es la que dice el estado de ahora).
            propuestas.pop(str(dato.get("model_id")), None)
            propuestas[str(dato.get("model_id"))] = {
                "t": dato.get("t"),
                "papel": dato.get("papel"),
                "model_id": dato.get("model_id"),
                "gb": dato.get("gb"),
            }
        else:
            acciones.append(dato)
    return acciones[-ACCIONES_VISIBLES:], list(propuestas.values())


def _sin_marca(config: Path) -> list[str]:
    """Los archivos de variables que existen y no empiezan con la marca del traje."""
    sin = []
    for nombre in ARCHIVOS_DE_VARIABLES:
        ruta = config / nombre
        if not ruta.is_file():
            continue
        try:
            primera = ruta.read_text(encoding="utf-8", errors="replace").splitlines()[:1]
        except OSError:
            continue
        if primera != [MARCA]:
            sin.append(nombre)
    return sin


def _perfil(config: Path) -> dict | None:
    ruta = config / PERFIL
    if not ruta.is_file():
        return None
    try:
        dato = json.loads(ruta.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return _perfil_valido(dato)


def _desde_archivos(config: Path, aviso: str) -> dict[str, Any]:
    """Sin binario que conteste: el perfil y los archivos, y el aviso que lo dice."""
    perfil = _perfil(config)
    return {
        "calibrado": perfil is not None,
        "perfil": perfil,
        "sin_marca": _sin_marca(config),
        "aviso": aviso,
    }


def _correr_binario(binario: Path, argumentos: list[str], timeout: float) -> subprocess.CompletedProcess:
    return subprocess.run(
        [str(binario), *argumentos],
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )


class Traje:
    """El traje visto desde el host: su estado y las acciones a pedido. Lo comparten la ruta y la
    herramienta `traje` del agente, así no hay dos caminos al mismo binario."""

    def __init__(
        self,
        *,
        config: Callable[[], Path] = config_dir,
        binario: Path | None = None,
        timeout: float = TIEMPO_MAXIMO_S,
        timeout_actuar: float = TIEMPO_MAXIMO_ACTUAR_S,
    ) -> None:
        self.config = config
        self.binario = binario if binario is not None else binario_por_defecto()
        self.timeout = timeout
        self.timeout_actuar = timeout_actuar

    def actuar(self, accion: Accion, papel: PapelTraje) -> dict[str, Any]:
        """Reinicia o recalibra `papel` y devuelve el estado nuevo; `TrajeError` con el motivo."""
        if not self.binario.is_file():
            raise TrajeError("El traje no está compilado: no puedo tocar los motores.")
        argumentos = ["actuar", "--config", str(self.config()), "--repo", str(DAIMON_ROOT)]
        try:
            salida = _correr_binario(
                self.binario, [*argumentos, "--papel", papel, "--accion", accion], self.timeout_actuar
            )
        except subprocess.TimeoutExpired as exc:
            raise TrajeError(f"El traje tardó más de {int(self.timeout_actuar)} s en {accion}.") from exc
        if salida.returncode != 0:
            raise TrajeError((salida.stderr or salida.stdout or f"{accion} falló").strip())
        return self.estado()

    def estado(self) -> dict[str, Any]:
        carpeta = self.config()
        binario_ruta = self.binario
        timeout = self.timeout
        if not binario_ruta.is_file():
            cuerpo = _desde_archivos(carpeta, "traje sin compilar")
        else:
            try:
                salida = _correr_binario(
                    binario_ruta,
                    ["estado", "--config", str(carpeta), "--repo", str(DAIMON_ROOT), "--json"],
                    timeout,
                )
                cuerpo = json.loads(salida.stdout) if salida.returncode == 0 else None
                if not isinstance(cuerpo, dict):
                    cuerpo = _desde_archivos(carpeta, "traje no pudo decir su estado")
            except subprocess.TimeoutExpired:
                cuerpo = _desde_archivos(carpeta, "traje no contestó")
            except ValueError:
                cuerpo = _desde_archivos(carpeta, "traje no pudo decir su estado")
        acciones, propuestas = _leer_bitacora(carpeta)
        cuerpo.setdefault("aviso", None)
        cuerpo["perfil"] = _perfil_valido(cuerpo.get("perfil"))
        cuerpo["calibrado"] = cuerpo["perfil"] is not None and bool(cuerpo.get("calibrado"))
        cuerpo["sin_marca"] = list(cuerpo.get("sin_marca") or [])
        cuerpo["acciones"] = acciones
        cuerpo["propuestas"] = propuestas
        cuerpo["nube"] = cuerpo.get("nube") if isinstance(cuerpo.get("nube"), dict) else None
        # La marca se lee también sin binario: es un archivo, y Cerebro la muestra igual.
        cuerpo["solo_nube"] = (carpeta / SOLO_NUBE).exists()
        return cuerpo

    def solo_nube(self, activo: bool) -> dict[str, Any]:
        """Pone o saca la marca de «uso sólo la nube» y devuelve el estado nuevo."""
        carpeta = self.config()
        carpeta.mkdir(parents=True, exist_ok=True)
        marca = carpeta / SOLO_NUBE
        if activo:
            marca.write_text("Escrito por Cerebro: la persona usa sólo la nube.\n", encoding="utf-8")
        else:
            marca.unlink(missing_ok=True)
        return self.estado()


def build_traje_router(
    *,
    config: Callable[[], Path] = config_dir,
    binario: Path | None = None,
    timeout: float = TIEMPO_MAXIMO_S,
    traje: Traje | None = None,
    cuidador: Cuidador | None = None,
) -> APIRouter:
    from ..traje_cuidador import Cuidador

    router = APIRouter(prefix="/v1/traje", tags=["models"])
    traje = traje or Traje(config=config, binario=binario, timeout=timeout)
    cuidador = cuidador or Cuidador(config=traje.config, completar=None)
    binario_ruta = traje.binario
    estado = traje.estado

    @router.get("")
    def leer_traje() -> dict[str, Any]:
        return estado()

    @router.get("/cuidador")
    def leer_cuidador() -> dict[str, str]:
        return {"modelo": cuidador.modelo()}

    @router.put("/cuidador")
    def elegir_cuidador(pedido: PedidoCuidador) -> dict[str, str]:
        return {"modelo": cuidador.elegir(pedido.modelo)}

    @router.get("/aviso")
    def aviso(desde: int = 0) -> dict[str, Any]:
        """Lo nuevo del traje desde `desde` (epoch), redactado por quien cuida la PC; o `null`."""
        return {"aviso": cuidador.aviso(estado(), desde=desde)}

    @router.post("/solo-nube")
    def solo_nube(pedido: PedidoSoloNube) -> dict[str, Any]:
        return traje.solo_nube(pedido.activo)

    @router.post("/actuar")
    def actuar(pedido: PedidoActuar) -> dict[str, Any]:
        try:
            return traje.actuar(pedido.accion, pedido.papel)
        except TrajeError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post("/adoptar")
    def adoptar() -> dict[str, Any]:
        if not binario_ruta.is_file():
            raise HTTPException(status_code=409, detail="El traje no está compilado: no hay nada que adoptar.")
        try:
            salida = _correr_binario(
                binario_ruta,
                ["adoptar", "--config", str(traje.config()), "--repo", str(DAIMON_ROOT)],
                traje.timeout,
            )
        except subprocess.TimeoutExpired as exc:
            raise HTTPException(status_code=504, detail="El traje tardó demasiado en adoptar los archivos.") from exc
        if salida.returncode != 0:
            detalle = (salida.stderr or salida.stdout or "adoptar falló").strip()
            raise HTTPException(status_code=409, detail=detalle)
        return estado()

    return router
