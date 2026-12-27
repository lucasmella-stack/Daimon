"""`GET /v1/system/health`: el parseo de /proc y nvidia-smi, y la ruta.

Nada lee la máquina real: los textos de /proc y la salida de nvidia-smi son
fixtures, y el sampler recibe su lector, su runner, su reloj y su pausa.
"""

from __future__ import annotations

import subprocess

from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.routes.system_routes import build_system_router
from daimon_host.system_health import (
    CPU_SHORT_DELTA_S,
    CpuTimes,
    GpuStats,
    SystemHealthSampler,
    cpu_percent,
    parse_meminfo,
    parse_nvidia_smi,
    parse_proc_stat,
    query_gpu,
)

PROC_STAT_A = """\
cpu  5305108 402027 1486272 22770258 52561 0 14306 0 0 0
cpu0 420768 35518 129780 1900294 4508 0 1435 0 0 0
intr 123456 0 0
ctxt 987654
"""

# 1000 jiffies después: 250 de trabajo (user+system) y 750 ociosos (idle+iowait).
PROC_STAT_B = """\
cpu  5305308 402027 1486322 22770958 52611 0 14306 0 0 0
cpu0 420800 35518 129790 1900350 4510 0 1435 0 0 0
"""

MEMINFO = """\
MemTotal:       32199912 kB
MemFree:         3458848 kB
MemAvailable:   14199884 kB
Buffers:          812344 kB
HugePages_Total:       0
"""

NVIDIA_SMI = "NVIDIA GeForce GTX 1650, 3395, 4096, 47\n"


# ─── Parseo ────────────────────────────────────────────────────────────────


def test_proc_stat_reads_the_aggregate_cpu_line():
    times = parse_proc_stat(PROC_STAT_A)
    # idle + iowait, y el total de los ocho primeros campos.
    assert times == CpuTimes(
        idle=22770258 + 52561,
        total=5305108 + 402027 + 1486272 + 22770258 + 52561 + 0 + 14306 + 0,
    )


def test_proc_stat_without_cpu_line_is_none():
    assert parse_proc_stat("intr 1 2 3\nctxt 4\n") is None
    assert parse_proc_stat("cpu  a b c d\n") is None


def test_cpu_percent_is_busy_share_of_the_delta():
    busy = cpu_percent(parse_proc_stat(PROC_STAT_A), parse_proc_stat(PROC_STAT_B))
    assert busy == 25.0


def test_cpu_percent_without_elapsed_time_is_none():
    same = CpuTimes(idle=10, total=100)
    assert cpu_percent(same, same) is None


def test_meminfo_used_is_total_minus_available():
    used, total = parse_meminfo(MEMINFO)
    assert total == 32199912 * 1024
    assert used == (32199912 - 14199884) * 1024


def test_meminfo_without_available_is_none():
    assert parse_meminfo("MemTotal: 100 kB\nMemFree: 50 kB\n") is None


def test_nvidia_smi_first_gpu():
    assert parse_nvidia_smi(NVIDIA_SMI) == GpuStats(
        name="NVIDIA GeForce GTX 1650",
        memory_used_mb=3395.0,
        memory_total_mb=4096.0,
        temperature_c=47.0,
    )


def test_nvidia_smi_not_supported_fields_are_none():
    gpu = parse_nvidia_smi("Tesla T4, 10, 15360, [N/A]\nTesla T4, 0, 15360, 40\n")
    assert gpu is not None
    assert gpu.name == "Tesla T4"
    assert gpu.temperature_c is None


def test_nvidia_smi_empty_output_is_none():
    assert parse_nvidia_smi("\n") is None


# ─── nvidia-smi ────────────────────────────────────────────────────────────


def _ran(stdout: str):
    def run(args, **kwargs):
        return subprocess.CompletedProcess(args, 0, stdout=stdout, stderr="")

    return run


def _raises(exc: Exception):
    def run(args, **kwargs):
        raise exc

    return run


def test_missing_nvidia_smi_is_a_state_not_an_error():
    gpu, reason = query_gpu(_raises(FileNotFoundError("nvidia-smi")))
    assert gpu is None
    assert reason == "nvidia-smi no está instalado"


def test_nvidia_smi_timeout_gives_a_reason():
    gpu, reason = query_gpu(_raises(subprocess.TimeoutExpired("nvidia-smi", 2)))
    assert gpu is None
    assert reason == "nvidia-smi no respondió"


def test_nvidia_smi_failure_gives_the_exit_code():
    gpu, reason = query_gpu(_raises(subprocess.CalledProcessError(9, "nvidia-smi", stderr="NVML")))
    assert gpu is None
    assert reason == "nvidia-smi falló (código 9)"


def test_nvidia_smi_is_called_with_a_timeout():
    seen: dict[str, object] = {}

    def run(args, **kwargs):
        seen.update(kwargs, args=args)
        return subprocess.CompletedProcess(args, 0, stdout=NVIDIA_SMI, stderr="")

    gpu, reason = query_gpu(run)
    assert reason is None
    assert gpu is not None and gpu.name == "NVIDIA GeForce GTX 1650"
    assert seen["timeout"]
    assert "--query-gpu=name,memory.used,memory.total,temperature.gpu" in seen["args"]


# ─── Sampler ───────────────────────────────────────────────────────────────


class _Clock:
    def __init__(self) -> None:
        self.now = 100.0
        self.sleeps: list[float] = []

    def __call__(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


def _sampler(stats: list[str], *, run=None, platform="linux", clock=None):
    clock = clock or _Clock()
    queue = list(stats)

    def read_text(path: str) -> str:
        if path == "/proc/stat":
            return queue.pop(0)
        if path == "/proc/meminfo":
            return MEMINFO
        raise FileNotFoundError(path)

    return (
        SystemHealthSampler(
            read_text=read_text,
            run=run or _ran(NVIDIA_SMI),
            sleep=clock.sleep,
            clock=clock,
            platform=platform,
        ),
        clock,
    )


def test_first_snapshot_measures_a_short_delta():
    sampler, clock = _sampler([PROC_STAT_A, PROC_STAT_B])
    snap = sampler.snapshot()
    assert snap["cpu_percent"] == 25.0
    assert clock.sleeps == [CPU_SHORT_DELTA_S]


def test_next_snapshot_uses_the_previous_reading_without_sleeping():
    sampler, clock = _sampler([PROC_STAT_A, PROC_STAT_A, PROC_STAT_B])
    first = sampler.snapshot()
    assert first["cpu_percent"] is None  # misma lectura dos veces: sin delta
    clock.now += 5
    second = sampler.snapshot()
    assert second["cpu_percent"] == 25.0
    assert clock.sleeps == [CPU_SHORT_DELTA_S]


def test_a_stale_previous_reading_is_measured_again():
    sampler, clock = _sampler([PROC_STAT_A, PROC_STAT_A, PROC_STAT_A, PROC_STAT_B])
    sampler.snapshot()
    clock.now += 600  # el panel estuvo en pausa diez minutos
    snap = sampler.snapshot()
    assert snap["cpu_percent"] == 25.0
    assert clock.sleeps == [CPU_SHORT_DELTA_S, CPU_SHORT_DELTA_S]


def test_snapshot_without_nvidia_smi_nulls_only_the_gpu():
    sampler, _ = _sampler([PROC_STAT_A, PROC_STAT_B], run=_raises(FileNotFoundError("nvidia-smi")))
    snap = sampler.snapshot()
    assert snap["supported"] is True
    assert snap["cpu_percent"] == 25.0
    assert snap["memory_total_bytes"] == 32199912 * 1024
    assert snap["gpu_name"] is None
    assert snap["gpu_memory_used_mb"] is None
    assert snap["gpu_memory_total_mb"] is None
    assert snap["gpu_temperature_c"] is None
    assert snap["gpu_reason"] == "nvidia-smi no está instalado"


def test_snapshot_off_linux_is_all_nulls_with_a_reason():
    sampler, clock = _sampler([], platform="win32")
    snap = sampler.snapshot()
    assert snap["supported"] is False
    assert "win32" in str(snap["reason"])
    for key in (
        "cpu_percent",
        "memory_used_bytes",
        "memory_total_bytes",
        "gpu_name",
        "gpu_memory_used_mb",
        "gpu_memory_total_mb",
        "gpu_temperature_c",
    ):
        assert snap[key] is None, key
    assert clock.sleeps == []


def test_unreadable_proc_gives_nulls_not_an_exception():
    def read_text(path: str) -> str:
        raise PermissionError(path)

    sampler = SystemHealthSampler(read_text=read_text, run=_ran(NVIDIA_SMI), sleep=lambda _s: None, platform="linux")
    snap = sampler.snapshot()
    assert snap["cpu_percent"] is None
    assert snap["memory_used_bytes"] is None
    assert snap["gpu_name"] == "NVIDIA GeForce GTX 1650"


# ─── Ruta ──────────────────────────────────────────────────────────────────


def test_route_returns_the_snapshot():
    sampler, _ = _sampler([PROC_STAT_A, PROC_STAT_B])
    app = FastAPI()
    app.include_router(build_system_router(sampler))
    response = TestClient(app).get("/v1/system/health")
    assert response.status_code == 200
    body = response.json()
    assert body == {
        "platform": "linux",
        "supported": True,
        "reason": None,
        "cpu_percent": 25.0,
        "memory_used_bytes": (32199912 - 14199884) * 1024,
        "memory_total_bytes": 32199912 * 1024,
        "gpu_name": "NVIDIA GeForce GTX 1650",
        "gpu_memory_used_mb": 3395.0,
        "gpu_memory_total_mb": 4096.0,
        "gpu_temperature_c": 47.0,
        "gpu_reason": None,
    }


def test_the_host_mounts_the_route(client):
    """El host de verdad la monta (detrás de la clave, como todo)."""
    # El esquema OpenAPI recorre también los routers anidados.
    assert "get" in client.app.openapi()["paths"]["/v1/system/health"]
