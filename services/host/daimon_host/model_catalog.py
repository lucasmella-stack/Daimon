"""El catálogo de modelos locales y el evaluador: qué entra en esta máquina y por qué.

«Descargar Daimon-O y otros modelos con un clic». Acá vive qué modelos hay, de dónde
sale cada archivo y qué pide; la descarga la hace `model_download.py`. Dice, para cada modelo, si entra en la placa, si entra justo (por el procesador,
más lento) o si no entra, con el motivo. Los requisitos dicen de dónde salen: lo medido en la
máquina de referencia (GTX 1650 de 4 GB y 30 GB de RAM) o lo estimado por el tamaño del archivo.
"""

from __future__ import annotations

import logging
import os
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Literal

from .hardware import HardwareProfile

logger = logging.getLogger(__name__)

Fit = Literal["entra", "entra justo", "no entra"]

#: Lo que tiene que quedar libre en el disco después de bajar un modelo.
DISK_MARGIN_GB = 2.0


@dataclass(frozen=True)
class CatalogFile:
    """Un archivo de un modelo y de dónde sale.

    Con `repo`, `revision`, `size` y `sha256` el archivo se puede bajar: son los del repo de su
    autor en Hugging Face, fijados a un commit y comparados el 24/11 con los que corren en la
    máquina de referencia. Sin ellos (`repo=None`) el archivo se reconoce si ya está, pero no se
    ofrece para descargar: no hay un origen público verificado.
    """

    name: str
    repo: str | None = None
    revision: str | None = None
    size: int = 0
    sha256: str | None = None
    #: Otros nombres con los que el mismo archivo puede estar en la carpeta de modelos.
    aliases: tuple[str, ...] = ()
    #: Dónde está dentro del repo, cuando no está en la raíz (`mtp/archivo.gguf`). En la máquina se
    #: guarda siempre con `name`, sin la subcarpeta.
    path: str | None = None

    @property
    def remote_path(self) -> str:
        return self.path or self.name

    @property
    def downloadable(self) -> bool:
        return bool(self.repo and self.revision and self.sha256 and self.size)


@dataclass(frozen=True)
class CatalogModel:
    """Un modelo (o un conjunto, como Daimon-O) y lo que pide para correr."""

    id: str
    name: str
    does: str
    #: Los archivos que lo componen: por ellos se sabe si ya está en la máquina.
    files: tuple[CatalogFile, ...]
    disk_gb: float
    #: VRAM para correr en la placa.
    vram_gb: float
    #: RAM para correr sin placa (o con una que no alcanza), por el procesador.
    ram_gb: float
    license: str
    #: De dónde salen los requisitos: «medido» en la máquina de referencia o «estimado».
    basis: Literal["medido", "estimado"]
    note: str = ""
    #: Los modelos que trae adentro, por nombre, cuando es un conjunto (Daimon-O).
    parts: tuple[str, ...] = ()
    #: Lo que sabe hacer, para dibujarlo con íconos: "chat" (conversa), "images" (ve imágenes),
    #: "captures" (lee el texto de una captura) y "code" (programa).
    capabilities: tuple[str, ...] = ("chat",)

    @property
    def downloadable(self) -> bool:
        """Se baja con un clic sólo si TODOS sus archivos tienen origen verificado."""
        return all(file.downloadable for file in self.files)


_GEMMA_E2B = CatalogFile(
    "gemma-4-E2B_q4_0-it.gguf",
    repo="google/gemma-4-E2B-it-qat-q4_0-gguf",
    revision="675cff42a74c774d6cb76f76d8eacb49b48c9b93",
    size=3349516256,
    sha256="fa401b55b07ee70a54c6dae3903c783a6e65064312529ea57175cb5f8dec6634",
)
_NUCLEO: tuple[CatalogFile, ...] = (
    _GEMMA_E2B,
    CatalogFile(
        "GLM-OCR-Q8_0.gguf",
        repo="ggml-org/GLM-OCR-GGUF",
        revision="65a42de1148dbed2297e922b5dbc7d9b70c36578",
        size=950433408,
        sha256="45bc244a6446aff850521dc41f18bc8d7105ad5f0c2c8c28af04e7cc4f4d50b1",
    ),
    CatalogFile(
        "mmproj-GLM-OCR-Q8_0.gguf",
        repo="ggml-org/GLM-OCR-GGUF",
        revision="65a42de1148dbed2297e922b5dbc7d9b70c36578",
        size=484403648,
        sha256="9c4b58e33e316ed142eb5dcb41abec3844d3e6e5dc361ffb782c3fa9d175141f",
    ),
    CatalogFile(
        "Qwen3VL-2B-Instruct-Q4_K_M.gguf",
        repo="Qwen/Qwen3-VL-2B-Instruct-GGUF",
        revision="52d6c8ffea26cc873ac5ad116f8631268d7eb503",
        size=1107409952,
        sha256="089d75c52f4b7ffc56ba998ffc50aae89fcafc755f9e7208aacca281dca6c2ae",
    ),
    CatalogFile(
        "mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf",
        repo="Qwen/Qwen3-VL-2B-Instruct-GGUF",
        revision="52d6c8ffea26cc873ac5ad116f8631268d7eb503",
        size=445053216,
        sha256="f9a68fabba69c3b81e153367b2c7521030b0fa8bb0de400c9599c8e6725f9c82",
    ),
)
# El Mellum con cabeza MTP que corre en la máquina de referencia: el oficial de JetBrains, que lo
# publica en la subcarpeta `mtp/` de su repo (huella comparada el 25/11).
_MELLUM = CatalogFile(
    "Mellum2.1-12B-A2.5B-Thinking-MTP-Q4_K_M.gguf",
    repo="JetBrains/Mellum2.1-12B-A2.5B-Thinking-GGUF",
    revision="4159d684ffdb09ba89dc2a58feb3e75c54eef036",
    size=8329317344,
    sha256="51fe54045179ee755bcca8c18a7acdc2bc861203a67e129f20dcd80ff6fbaa4c",
    path="mtp/Mellum2.1-12B-A2.5B-Thinking-MTP-Q4_K_M.gguf",
)

CATALOG: tuple[CatalogModel, ...] = (
    CatalogModel(
        id="daimon-o",
        name="Daimon-O",
        does="Conversa, lee capturas, describe imágenes y programa.",
        files=(*_NUCLEO, _MELLUM),
        disk_gb=14.6,
        vram_gb=4.0,
        ram_gb=16.0,
        license="Apache-2.0 (Gemma 4, Qwen3-VL, Mellum) y MIT (GLM-OCR)",
        basis="medido",
        note="El de código (Mellum) necesita placa.",
        parts=("Gemma 4 E2B", "GLM-OCR", "Qwen3-VL 2B", "Mellum 2.1"),
        capabilities=("chat", "images", "captures", "code"),
    ),
    CatalogModel(
        id="gemma-4-e4b",
        name="Gemma 4 E4B",
        does="Conversa y ve imágenes; más capaz que el de Daimon-O, y más pesado.",
        files=(
            CatalogFile(
                "gemma-4-E4B-it-Q4_0.gguf",
                repo="ggml-org/gemma-4-E4B-it-GGUF",
                revision="8903cb408c7df39cde2ed15fac397e6d7be92951",
                size=4590807392,
                sha256="a555b900214b477d8880e7832e0b8925e139b0159640036b09fe472b6f2097f2",
            ),
            # El proyector publicado hoy es una revisión posterior al que corre en la máquina de
            # referencia (misma medida, 32 bytes más): se baja el publicado.
            CatalogFile(
                "mmproj-gemma-4-E4B-it-Q8_0.gguf",
                repo="ggml-org/gemma-4-E4B-it-GGUF",
                revision="8903cb408c7df39cde2ed15fac397e6d7be92951",
                size=559874848,
                sha256="9257f21a0f5358204b4a612cff83fad2e56412f4f607f0049331ce60c0cf9d34",
            ),
        ),
        disk_gb=5.2,
        vram_gb=4.0,
        ram_gb=10.0,
        license="Apache-2.0",
        basis="medido",
        capabilities=("chat", "images"),
    ),
    CatalogModel(
        id="qwen3-1.7b",
        name="Qwen3 1.7B",
        does="Conversa. El más chico: para máquinas sin placa.",
        files=(
            CatalogFile(
                "Qwen3-1.7B-Q8_0.gguf",
                repo="Qwen/Qwen3-1.7B-GGUF",
                revision="90862c4b9d2787eaed51d12237eafdfe7c5f6077",
                size=1834426016,
                sha256="061b54daade076b5d3362dac252678d17da8c68f07560be70818cace6590cb1a",
                aliases=("qwen3-1.7b-q8.gguf",),
            ),
        ),
        disk_gb=1.8,
        vram_gb=2.0,
        ram_gb=4.0,
        license="Apache-2.0",
        basis="estimado",
    ),
)


def catalog_model(model_id: str) -> CatalogModel | None:
    return next((model for model in CATALOG if model.id == model_id), None)


Role = Literal["charla", "codigo", "capturas", "imagenes"]


@dataclass(frozen=True)
class Rung:
    """Un puesto de la escalera de un papel: qué modelo, qué archivos y cuánto pide.

    `files` va de la variable de entorno del motor a su nombre de archivo. `rank` arranca en 1, que
    es el mejor. La app de Rust lee estas claves tal cual: no se renombran.
    """

    role: Role
    rank: int
    model_id: str
    files: dict[str, str]
    vram_gb: float
    ram_gb: float
    #: «medido» si VRAM y RAM salen de una corrida en la GTX 1650 o de la tabla de la guía;
    #: «estimado» si alguno de los dos no tiene medida (se usa el tamaño del archivo).
    basis: Literal["medido", "estimado"]
    #: Mezcla de expertos: reparte los pesos entre la placa y la memoria.
    moe: bool


#: Las escaleras por papel, de mejor a más chico. Los números de `docs/guides/vision-chica.md` y
#: `motor-mellum-codigo.md` cuando hay medida; el resto, estimado por el tamaño del archivo.
LADDERS: dict[str, tuple[Rung, ...]] = {
    "charla": (
        Rung(
            "charla",
            1,
            "gemma-4-e4b",
            {
                "DAIMON_CHARLA_GGUF": "gemma-4-E4B-it-Q4_0.gguf",
                "DAIMON_CHARLA_MMPROJ": "mmproj-gemma-4-E4B-it-Q8_0.gguf",
            },
            vram_gb=4.0,
            ram_gb=10.0,
            basis="medido",
            moe=False,
        ),
        # La charla de Daimon-O: 1,56 GB en la placa y 4,4 GB de RAM medidos en el procesador.
        Rung(
            "charla",
            2,
            "daimon-o",
            {"DAIMON_CHARLA_GGUF": "gemma-4-E2B_q4_0-it.gguf"},
            vram_gb=1.6,
            ram_gb=4.4,
            basis="medido",
            moe=False,
        ),
        Rung(
            "charla",
            3,
            "qwen3-1.7b",
            {"DAIMON_CHARLA_GGUF": "Qwen3-1.7B-Q8_0.gguf"},
            vram_gb=2.0,
            ram_gb=4.0,
            basis="estimado",
            moe=False,
        ),
    ),
    "codigo": (
        # Mellum: 3,4 GB de VRAM medidos con 21 capas de expertos afuera; la RAM no está medida sola.
        Rung(
            "codigo",
            1,
            "daimon-o",
            {"DAIMON_LLM_GGUF": "Mellum2.1-12B-A2.5B-Thinking-MTP-Q4_K_M.gguf"},
            vram_gb=3.4,
            ram_gb=8.3,
            basis="estimado",
            moe=True,
        ),
    ),
    "capturas": (
        Rung(
            "capturas",
            1,
            "daimon-o",
            {"DAIMON_OCR_GGUF": "GLM-OCR-Q8_0.gguf", "DAIMON_OCR_MMPROJ": "mmproj-GLM-OCR-Q8_0.gguf"},
            vram_gb=1.4,
            ram_gb=1.4,
            basis="estimado",
            moe=False,
        ),
    ),
    "imagenes": (
        Rung(
            "imagenes",
            1,
            "daimon-o",
            {
                "DAIMON_VISTA_GGUF": "Qwen3VL-2B-Instruct-Q4_K_M.gguf",
                "DAIMON_VISTA_MMPROJ": "mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf",
            },
            vram_gb=1.6,
            ram_gb=1.6,
            basis="estimado",
            moe=False,
        ),
    ),
}


def _rung_catalog_files(rung: Rung) -> tuple[CatalogFile, ...]:
    """Los archivos del catálogo que usa el puesto, por nombre."""
    model = catalog_model(rung.model_id)
    if model is None:
        return ()
    wanted = set(rung.files.values())
    return tuple(file for file in model.files if file.name in wanted)


def _file_present(file: CatalogFile, index: dict[str, list[Path]]) -> bool:
    """Está el archivo con su nombre o un alias, y pesa lo que dice el catálogo (si lo dice).

    Una copia cortada no cuenta: es la misma regla que `daimon_o.locate()`, repetida acá porque
    `daimon_o` importa este módulo.
    """
    for name in (file.name, *file.aliases):
        for path in index.get(name, []):
            try:
                if not file.size or path.stat().st_size == file.size:
                    return True
            except OSError:
                continue
    return False


def rung_installed(rung: Rung, index: dict[str, list[Path]]) -> bool:
    """Están todos los archivos del puesto, del tamaño del catálogo. `index` es `gguf_index(root)`."""
    files = _rung_catalog_files(rung)
    return bool(files) and all(_file_present(file, index) for file in files)


def rung_downloadable(rung: Rung) -> bool:
    """Se puede bajar con un clic: todos sus archivos tienen origen verificado."""
    files = _rung_catalog_files(rung)
    return bool(files) and all(file.downloadable for file in files)


def escalera_report(root: Path | None = None) -> dict[str, list[dict[str, Any]]]:
    """Las escaleras de cada papel, cada puesto con si ya está en la máquina y si se puede bajar."""
    index = gguf_index(root or models_root())
    return {
        role: [
            {
                **asdict(rung),
                "installed": rung_installed(rung, index),
                "downloadable": rung_downloadable(rung),
            }
            for rung in rungs
        ]
        for role, rungs in LADDERS.items()
    }


#: Medir el equipo lanza `nvidia-smi`: mientras se baja un modelo la app relee el catálogo cada
#: segundo y medio, y la placa y la RAM no cambian en ese rato.
_PROBE_TTL_SECS = 60.0
_probe_cache: tuple[float, HardwareProfile] | None = None


def cached_probe(probe: Callable[[], HardwareProfile], now: Callable[[], float] = time.monotonic) -> HardwareProfile:
    """El equipo medido hace menos de un minuto, o medido ahora."""
    global _probe_cache
    if _probe_cache is None or now() - _probe_cache[0] > _PROBE_TTL_SECS:
        _probe_cache = (now(), probe())
    return _probe_cache[1]


def models_root() -> Path:
    """Dónde viven los pesos en esta máquina (`DAIMON_MODELS_ROOT`, o `~/models/daimon`)."""
    env = os.environ.get("DAIMON_MODELS_ROOT")
    return Path(env) if env else Path.home() / "models" / "daimon"


def gguf_index(root: Path) -> dict[str, list[Path]]:
    """Los `.gguf` que hay bajo la carpeta de modelos, por nombre. Sin carpeta, ninguno.

    Una sola pasada por la carpeta (puede tener cientos de miles de archivos de corridas y
    entrenos): quien necesite ubicar varios modelos la hace una vez y la comparte.
    """
    index: dict[str, list[Path]] = {}
    if not root.is_dir():
        return index

    def unreadable(exc: OSError) -> None:
        # Sin poder leer la carpeta todo figuraría «sin instalar» sin decir por qué.
        logger.warning("no se pudo leer la carpeta de modelos %s: %s", root, exc)

    for folder, _subfolders, names in os.walk(root, onerror=unreadable):
        for name in names:
            if name.endswith(".gguf"):
                index.setdefault(name, []).append(Path(folder) / name)
    for paths in index.values():
        paths.sort()
    return index


def _installed_files(root: Path, index: dict[str, list[Path]] | None = None) -> set[str]:
    """Los nombres de los `.gguf` que hay bajo la carpeta de modelos."""
    return set(gguf_index(root) if index is None else index)


def is_installed(model: CatalogModel, present: set[str]) -> bool:
    """Están todos sus archivos, con su nombre o con alguno de sus alias."""
    return all(any(name in present for name in (file.name, *file.aliases)) for file in model.files)


def installed_models(root: Path | None = None) -> list[dict[str, Any]]:
    """Cada modelo del catálogo y si ya está, sin medir el equipo: barato, para el sondeo de host-rs."""
    present = _installed_files(root or models_root())
    return [{"model_id": model.id, "label": model.name, "present": is_installed(model, present)} for model in CATALOG]


def evaluate(model: CatalogModel, hardware: HardwareProfile, *, installed: bool) -> dict[str, Any]:
    """Si `model` entra en `hardware`, dónde correría y por qué. Instalado, el disco ya no cuenta."""
    if not installed and hardware.free_disk_gb < model.disk_gb + DISK_MARGIN_GB:
        return {
            "fit": "no entra",
            "runs_on": None,
            "reason": f"Falta disco: pide {model.disk_gb:g} GB y hay {hardware.free_disk_gb:g} GB libres.",
        }
    if hardware.has_cuda and hardware.vram_gb >= model.vram_gb:
        if hardware.ram_gb < model.ram_gb and model.id == "daimon-o":
            # Mellum reparte: parte en la placa y parte en la memoria. Sin RAM, no alcanza con la placa.
            return {
                "fit": "no entra",
                "runs_on": None,
                "reason": f"La placa alcanza, pero pide {model.ram_gb:g} GB de RAM y hay {hardware.ram_gb:g}.",
            }
        return {"fit": "entra", "runs_on": "placa", "reason": f"Corre en la placa ({hardware.gpu_name})."}
    if model.id == "daimon-o":
        return {
            "fit": "no entra",
            "runs_on": None,
            "reason": f"El modelo de código pide una placa con {model.vram_gb:g} GB; "
            + (f"esta tiene {hardware.vram_gb:g}." if hardware.has_cuda else "no se detectó ninguna."),
        }
    if hardware.ram_gb >= model.ram_gb:
        why = (
            f"la placa tiene {hardware.vram_gb:g} GB y pide {model.vram_gb:g}"
            if hardware.has_cuda
            else "no se detectó una placa"
        )
        return {
            "fit": "entra justo",
            "runs_on": "procesador",
            "reason": f"Corre por el procesador, más lento: {why}.",
        }
    return {
        "fit": "no entra",
        "runs_on": None,
        "reason": f"Pide {model.ram_gb:g} GB de RAM y hay {hardware.ram_gb:g}.",
    }


def catalog_report(
    hardware: HardwareProfile,
    root: Path | None = None,
    downloads: dict[str, dict[str, Any]] | None = None,
    *,
    index: dict[str, list[Path]] | None = None,
    active: str | None = None,
    usable: tuple[str, ...] = (),
    switch: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """El catálogo entero evaluado contra la máquina, con el recomendado: el primero que entra.

    `active` es el modelo en uso, `usable` los que la app sabe poner en uso y `switch` el último
    cambio de modelo (ver `usar_modelo.py`).
    """
    present = _installed_files(root or models_root(), index)
    rows: list[dict[str, Any]] = []
    for model in CATALOG:
        installed = is_installed(model, present)
        rows.append(
            {
                "id": model.id,
                "name": model.name,
                "does": model.does,
                "disk_gb": model.disk_gb,
                "vram_gb": model.vram_gb,
                "ram_gb": model.ram_gb,
                "license": model.license,
                "basis": model.basis,
                "note": model.note,
                "parts": list(model.parts),
                "capabilities": list(model.capabilities),
                "active": model.id == active,
                "usable": model.id in usable,
                "installed": installed,
                "downloadable": model.downloadable,
                "download": (downloads or {}).get(model.id),
                **evaluate(model, hardware, installed=installed),
            }
        )
    # El orden del catálogo es de más completo a más chico: se recomienda el primero que corre y
    # que se puede tener (ya instalado, o con descarga). Recomendar uno que no se puede bajar no sirve.
    reachable = [row for row in rows if row["installed"] or row["downloadable"]]
    recommended = next((row["id"] for row in reachable if row["fit"] == "entra"), None) or next(
        (row["id"] for row in reachable if row["fit"] == "entra justo"), None
    )
    return {
        "hardware": {
            "gpu": hardware.gpu_name,
            "vram_gb": hardware.vram_gb,
            "ram_gb": hardware.ram_gb,
            "free_disk_gb": hardware.free_disk_gb,
        },
        "recommended": recommended,
        "switch": switch,
        "models": rows,
    }
