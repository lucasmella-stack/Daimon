"""Salud del equipo en vivo: CPU, RAM y GPU, sin dependencias nuevas.

`hardware.py` describe la máquina una vez (cuánta RAM y VRAM hay en total) para
recomendar un modelo. Esto es otra cosa: cuánto se está usando *ahora*, para el
panel de la barra lateral del Cerebro, que lo consulta cada pocos segundos.

En Linux se lee `/proc/stat` y `/proc/meminfo`, y la GPU sale de `nvidia-smi`.
Si falta `nvidia-smi` (sin GPU NVIDIA, o sin drivers) los campos de GPU vuelven
en `null` con el motivo: no es un error, es una máquina sin GPU. En otros
sistemas todo vuelve en `null` con `reason`.

El porcentaje de CPU es una diferencia entre dos lecturas de `/proc/stat`. Si la
anterior es reciente se usa esa (el delta entre dos consultas del panel); si no
hay o quedó vieja (el panel estuvo en pausa), se toman dos lecturas separadas
por un instante corto, para no mostrar el promedio de los últimos diez minutos.
"""

from __future__ import annotations

import logging
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

_log = logging.getLogger(__name__)

NVIDIA_SMI_QUERY = [
    "nvidia-smi",
    "--query-gpu=name,memory.used,memory.total,temperature.gpu",
    "--format=csv,noheader,nounits",
]
NVIDIA_SMI_TIMEOUT_S = 2.0

# Una lectura anterior más vieja que esto no sirve de base para el porcentaje.
CPU_SAMPLE_MAX_AGE_S = 10.0
# Por debajo de esto el delta es ruido: se vuelve a medir con una pausa corta.
CPU_SAMPLE_MIN_GAP_S = 0.1
CPU_SHORT_DELTA_S = 0.25


@dataclass(frozen=True)
class CpuTimes:
    """Tiempos acumulados de la línea `cpu` de `/proc/stat`, en jiffies."""

    idle: int
    total: int


@dataclass(frozen=True)
class GpuStats:
    name: str
    memory_used_mb: float | None
    memory_total_mb: float | None
    temperature_c: float | None


def parse_proc_stat(text: str) -> CpuTimes | None:
    """La línea agregada `cpu ...` de `/proc/stat`; `None` si no está.

    `idle` suma idle + iowait: el CPU esperando disco no está trabajando.
    """
    for line in text.splitlines():
        parts = line.split()
        if not parts or parts[0] != "cpu":
            continue
        try:
            values = [int(value) for value in parts[1:]]
        except ValueError:
            return None
        if len(values) < 4:
            return None
        # user nice system idle iowait irq softirq steal guest guest_nice.
        # guest y guest_nice ya están contados dentro de user y nice.
        counted = values[:8]
        idle = values[3] + (values[4] if len(values) > 4 else 0)
        return CpuTimes(idle=idle, total=sum(counted))
    return None


def cpu_percent(previous: CpuTimes, current: CpuTimes) -> float | None:
    """Porcentaje ocupado entre dos lecturas; `None` si no pasó tiempo."""
    total = current.total - previous.total
    idle = current.idle - previous.idle
    if total <= 0:
        return None
    busy = max(0.0, min(1.0, (total - idle) / total))
    return round(busy * 100, 1)


def parse_meminfo(text: str) -> tuple[int, int] | None:
    """`(usada, total)` en bytes desde `/proc/meminfo`.

    Usada es `MemTotal - MemAvailable`: la caché de disco que el kernel puede
    devolver no cuenta como ocupada, igual que en `free`.
    """
    fields: dict[str, int] = {}
    for line in text.splitlines():
        key, _, rest = line.partition(":")
        parts = rest.split()
        if not parts:
            continue
        try:
            value = int(parts[0])
        except ValueError:
            continue
        # Las cantidades de /proc/meminfo vienen en kB (KiB, en realidad).
        fields[key.strip()] = value * 1024 if parts[1:] == ["kB"] else value
    total = fields.get("MemTotal")
    available = fields.get("MemAvailable")
    if total is None or available is None:
        return None
    return max(0, total - available), total


def _smi_number(raw: str) -> float | None:
    """Un número de `nvidia-smi`, o `None` para `[N/A]` / `[Not Supported]`."""
    try:
        return float(raw)
    except ValueError:
        return None


def parse_nvidia_smi(stdout: str) -> GpuStats | None:
    """La primera GPU de la salida CSV de `nvidia-smi`; `None` si no hay."""
    first = next((line for line in stdout.splitlines() if line.strip()), "")
    if not first:
        return None
    parts = [part.strip() for part in first.split(",")]
    name = parts[0]
    if not name:
        return None

    def at(index: int) -> float | None:
        return _smi_number(parts[index]) if len(parts) > index else None

    return GpuStats(
        name=name,
        memory_used_mb=at(1),
        memory_total_mb=at(2),
        temperature_c=at(3),
    )


Runner = Callable[..., subprocess.CompletedProcess[str]]


def query_gpu(run: Runner = subprocess.run) -> tuple[GpuStats | None, str | None]:
    """`(gpu, motivo)`: la GPU o, si no hay datos, por qué."""
    try:
        result = run(
            NVIDIA_SMI_QUERY,
            capture_output=True,
            text=True,
            timeout=NVIDIA_SMI_TIMEOUT_S,
            check=True,
        )
    except FileNotFoundError:
        # Máquina sin GPU NVIDIA o sin drivers: es un estado, no una falla.
        return None, "nvidia-smi no está instalado"
    except subprocess.TimeoutExpired:
        _log.warning("nvidia-smi no respondió en %.1fs", NVIDIA_SMI_TIMEOUT_S)
        return None, "nvidia-smi no respondió"
    except subprocess.CalledProcessError as exc:
        _log.warning("nvidia-smi salió con código %s: %s", exc.returncode, (exc.stderr or "").strip())
        return None, f"nvidia-smi falló (código {exc.returncode})"
    except OSError as exc:
        _log.warning("no se pudo ejecutar nvidia-smi: %s", exc)
        return None, "no se pudo ejecutar nvidia-smi"
    gpu = parse_nvidia_smi(result.stdout)
    if gpu is None:
        return None, "nvidia-smi no informó ninguna GPU"
    return gpu, None


def _read_text(path: str) -> str:
    return Path(path).read_text(encoding="utf-8")


class SystemHealthSampler:
    """Toma la foto de CPU, RAM y GPU. Guarda la última lectura de CPU."""

    def __init__(
        self,
        *,
        read_text: Callable[[str], str] = _read_text,
        run: Runner = subprocess.run,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
        platform: str = sys.platform,
    ) -> None:
        self._read_text = read_text
        self._run = run
        self._sleep = sleep
        self._clock = clock
        self._platform = platform
        self._lock = threading.Lock()
        self._last_cpu: tuple[float, CpuTimes] | None = None

    def _read_cpu(self) -> CpuTimes | None:
        try:
            return parse_proc_stat(self._read_text("/proc/stat"))
        except OSError as exc:
            _log.warning("no se pudo leer /proc/stat: %s", exc)
            return None

    def _cpu_percent(self) -> float | None:
        with self._lock:
            now = self._clock()
            previous = self._last_cpu
            if previous is None or not (CPU_SAMPLE_MIN_GAP_S <= now - previous[0] <= CPU_SAMPLE_MAX_AGE_S):
                first = self._read_cpu()
                if first is None:
                    return None
                self._sleep(CPU_SHORT_DELTA_S)
                previous = (self._clock(), first)
            current = self._read_cpu()
            if current is None:
                return None
            self._last_cpu = (self._clock(), current)
            return cpu_percent(previous[1], current)

    def _memory(self) -> tuple[int, int] | None:
        try:
            return parse_meminfo(self._read_text("/proc/meminfo"))
        except OSError as exc:
            _log.warning("no se pudo leer /proc/meminfo: %s", exc)
            return None

    def snapshot(self) -> dict[str, object]:
        """La respuesta de `GET /v1/system/health`."""
        if not self._platform.startswith("linux"):
            return {
                "platform": self._platform,
                "supported": False,
                "reason": f"la salud en vivo sólo se mide en Linux por ahora ({self._platform})",
                "cpu_percent": None,
                "memory_used_bytes": None,
                "memory_total_bytes": None,
                "gpu_name": None,
                "gpu_memory_used_mb": None,
                "gpu_memory_total_mb": None,
                "gpu_temperature_c": None,
                "gpu_reason": None,
            }

        memory = self._memory()
        gpu, gpu_reason = query_gpu(self._run)
        return {
            "platform": self._platform,
            "supported": True,
            "reason": None,
            "cpu_percent": self._cpu_percent(),
            "memory_used_bytes": memory[0] if memory else None,
            "memory_total_bytes": memory[1] if memory else None,
            "gpu_name": gpu.name if gpu else None,
            "gpu_memory_used_mb": gpu.memory_used_mb if gpu else None,
            "gpu_memory_total_mb": gpu.memory_total_mb if gpu else None,
            "gpu_temperature_c": gpu.temperature_c if gpu else None,
            "gpu_reason": gpu_reason,
        }
