"""Tests for hardware probing."""

from __future__ import annotations

from daimon_host import hardware
from daimon_host.hardware import HardwareProfile, probe


def test_probe_composes_detected_values(monkeypatch):
    """Happy path: probe() assembles a profile from the detection helpers."""
    monkeypatch.setattr(hardware, "_detect_gpu", lambda: ("NVIDIA GeForce GTX 1650", 4.0))
    monkeypatch.setattr(hardware, "_detect_ram_gb", lambda: 32.0)
    monkeypatch.setattr(hardware, "_detect_free_disk_gb", lambda: 120.0)
    monkeypatch.setattr(hardware.os, "cpu_count", lambda: 12)

    profile = probe()

    assert profile == HardwareProfile(
        gpu_name="NVIDIA GeForce GTX 1650",
        vram_gb=4.0,
        ram_gb=32.0,
        cpu_cores=12,
        free_disk_gb=120.0,
    )
    assert profile.has_cuda is True


def test_probe_without_gpu_marks_no_cuda(monkeypatch):
    """Edge: no GPU detected → has_cuda is False and cpu_cores never zero."""
    monkeypatch.setattr(hardware, "_detect_gpu", lambda: (None, 0.0))
    monkeypatch.setattr(hardware, "_detect_ram_gb", lambda: 8.0)
    monkeypatch.setattr(hardware, "_detect_free_disk_gb", lambda: 40.0)
    monkeypatch.setattr(hardware.os, "cpu_count", lambda: None)

    profile = probe()

    assert profile.has_cuda is False
    assert profile.vram_gb == 0.0
    assert profile.cpu_cores == 1  # falls back to 1 when os.cpu_count() is None


def test_detect_gpu_handles_missing_nvidia_smi(monkeypatch):
    """Edge: nvidia-smi absent → (None, 0.0) instead of raising."""

    def _raise(*_args, **_kwargs):
        raise FileNotFoundError("nvidia-smi not found")

    monkeypatch.setattr(hardware.subprocess, "run", _raise)
    assert hardware._detect_gpu() == (None, 0.0)
