"""Tests for hardware-aware model recommendation."""

from __future__ import annotations

from daimon_host.hardware import HardwareProfile
from daimon_host.recommender import recommend


def _profile(*, gpu="NVIDIA GeForce GTX 1650", vram=4.0, ram=32.0) -> HardwareProfile:
    return HardwareProfile(gpu_name=gpu, vram_gb=vram, ram_gb=ram, cpu_cores=12, free_disk_gb=200.0)


def test_gtx_1650_4gb_runs_3b_gguf_with_1_5b_spores():
    """The reference 4GB machine: 3B general via GGUF, 1.5B spores, tier A."""
    rec = recommend(_profile(vram=4.0))
    assert rec.model_id == "Qwen2.5-Coder-3B-Instruct"
    assert rec.runtime == "llama.cpp (GGUF)"
    assert rec.spore_model == "Qwen2.5-Coder-1.5B"
    assert rec.spore_tier == "A"
    assert rec.can_run_locally is True


def test_big_gpu_picks_largest_general_model():
    rec = recommend(_profile(gpu="RTX 4090", vram=24.0))
    assert rec.model_id == "Qwen2.5-Coder-32B-Instruct"
    assert rec.spore_model == "Qwen2.5-Coder-7B"
    assert rec.spore_tier == "A"


def test_small_gpu_runs_model_but_downloads_spores():
    """Edge: 2-4GB GPU runs a small model but can't compile spores → tier B."""
    rec = recommend(_profile(gpu="MX450", vram=2.5))
    assert rec.model_id == "Qwen2.5-Coder-1.5B-Instruct"
    assert rec.spore_tier == "B"


def test_no_gpu_high_ram_falls_back_to_cpu_kaggle():
    rec = recommend(_profile(gpu=None, vram=0.0, ram=32.0))
    assert "CPU" in rec.runtime
    assert rec.spore_tier == "C"
    assert rec.can_run_locally is True


def test_no_gpu_low_ram_recommends_cloud_primary():
    rec = recommend(_profile(gpu=None, vram=0.0, ram=4.0))
    assert rec.can_run_locally is False
    assert rec.spore_tier == "C"
