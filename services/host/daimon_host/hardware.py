"""Hardware capability probing for the Daimon host.

Detects the machine's compute resources so the model recommender can propose a
model + quantization that actually fits, and so onboarding can pick the right
spore strategy tier. Detection functions are module-level and individually
monkeypatchable to keep `probe()` testable without real hardware.
"""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
from dataclasses import dataclass

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class HardwareProfile:
    """Snapshot of the machine's compute resources.

    Attributes:
        gpu_name: GPU model string, or None when no CUDA GPU is detected.
        vram_gb: Total GPU VRAM in GB (0.0 when no GPU is present).
        ram_gb: Total system RAM in GB.
        cpu_cores: Logical CPU core count.
        free_disk_gb: Free disk space in GB on the working drive.
    """

    gpu_name: str | None
    vram_gb: float
    ram_gb: float
    cpu_cores: int
    free_disk_gb: float

    @property
    def has_cuda(self) -> bool:
        """Whether a usable CUDA GPU with non-zero VRAM was detected."""
        return self.gpu_name is not None and self.vram_gb > 0


def _detect_gpu() -> tuple[str | None, float]:
    """Return (gpu_name, vram_gb) via nvidia-smi, or (None, 0.0) when absent."""
    try:
        result = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.total",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=5,
            check=True,
        )
    except (FileNotFoundError, subprocess.SubprocessError):
        return None, 0.0

    first_line = result.stdout.strip().splitlines()[0] if result.stdout.strip() else ""
    if not first_line:
        return None, 0.0

    parts = [part.strip() for part in first_line.split(",")]
    name = parts[0] or None
    vram_mib = float(parts[1]) if len(parts) > 1 and parts[1] else 0.0
    return name, round(vram_mib / 1024.0, 1)


def _windows_ram_gb() -> float:
    """Return total RAM in GB on Windows via GlobalMemoryStatusEx."""
    import ctypes

    class MemoryStatusEx(ctypes.Structure):
        _fields_ = [
            ("dwLength", ctypes.c_ulong),
            ("dwMemoryLoad", ctypes.c_ulong),
            ("ullTotalPhys", ctypes.c_ulonglong),
            ("ullAvailPhys", ctypes.c_ulonglong),
            ("ullTotalPageFile", ctypes.c_ulonglong),
            ("ullAvailPageFile", ctypes.c_ulonglong),
            ("ullTotalVirtual", ctypes.c_ulonglong),
            ("ullAvailVirtual", ctypes.c_ulonglong),
            ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
        ]

    stat = MemoryStatusEx()
    stat.dwLength = ctypes.sizeof(MemoryStatusEx)
    if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
        return round(stat.ullTotalPhys / 1024**3, 1)
    return 0.0


def _detect_ram_gb() -> float:
    """Return total system RAM in GB; prefers psutil, falls back to OS calls."""
    try:
        import psutil  # optional dependency

        return round(psutil.virtual_memory().total / 1024**3, 1)
    except ImportError:
        pass  # es opcional: se le pregunta al sistema
    except Exception:
        logger.warning("equipo: psutil no pudo medir la memoria; se le pregunta al sistema", exc_info=True)

    if os.name == "nt":
        try:
            return _windows_ram_gb()
        except Exception:
            logger.warning("equipo: Windows no dijo cuánta memoria hay", exc_info=True)
            return 0.0

    try:
        return round(os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE") / 1024**3, 1)
    except (ValueError, AttributeError, OSError):
        return 0.0


def _detect_free_disk_gb(path: str | None = None) -> float:
    """Return free disk space in GB on the given path (cwd by default)."""
    try:
        return round(shutil.disk_usage(path or os.getcwd()).free / 1024**3, 1)
    except OSError:
        return 0.0


def probe() -> HardwareProfile:
    """Probe the current machine and return its HardwareProfile."""
    gpu_name, vram_gb = _detect_gpu()
    return HardwareProfile(
        gpu_name=gpu_name,
        vram_gb=vram_gb,
        ram_gb=_detect_ram_gb(),
        cpu_cores=os.cpu_count() or 1,
        free_disk_gb=_detect_free_disk_gb(),
    )
