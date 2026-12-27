"""Model recommendation based on detected hardware.

Two distinct concerns, because they have different VRAM costs:

- **General model** — what you run for day-to-day coding, served by llama.cpp
  (GGUF). llama.cpp is memory-efficient, so a 3B Q4_K_M (~1.9GB) runs fine on a
  4GB GPU. This is Daimon's working model (see scripts/start-llm.sh).
- **Spore model** — what domain `.spore` artifacts target, served by the
  ParasitCortex HF+bitsandbytes pipeline. That runtime is heavier, and the spore
  pipeline is proven on 1.5B, so the spore model is usually one tier smaller.

The spore tier says how this machine should obtain spores: A=compile locally,
B=download prebuilt, C=compile remotely (Kaggle/Colab) and share.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from .hardware import HardwareProfile

SporeTier = Literal["A", "B", "C"]


@dataclass(frozen=True)
class ModelRecommendation:
    """A proposed local setup for a given machine.

    Attributes:
        model_id: General coding model (run via llama.cpp / GGUF).
        quant: Quantization for the general model.
        runtime: Serving runtime for the general model.
        context_tokens: Context window the machine can sustain.
        spore_model: Model the `.spore` artifacts should target (HF pipeline).
        spore_tier: How to obtain spores (A/B/C).
        can_run_locally: Whether a local model can run at all.
        rationale: Human-readable explanation.
    """

    model_id: str
    quant: str
    runtime: str
    context_tokens: int
    spore_model: str
    spore_tier: SporeTier
    can_run_locally: bool
    rationale: str


# General-model rungs for llama.cpp GGUF Q4_K_M (min_vram_gb, model, ctx).
# Approx Q4_K_M file sizes: 3B~1.9GB, 7B~4.5GB, 14B~9GB, 32B~20GB.
_GGUF_RUNGS: tuple[tuple[float, str, int], ...] = (
    (24.0, "Qwen2.5-Coder-32B-Instruct", 16384),
    (12.0, "Qwen2.5-Coder-14B-Instruct", 16384),
    (6.0, "Qwen2.5-Coder-7B-Instruct", 8192),
    (4.0, "Qwen2.5-Coder-3B-Instruct", 4096),
    (2.5, "Qwen2.5-Coder-1.5B-Instruct", 4096),
    (1.5, "Qwen2.5-Coder-0.5B-Instruct", 4096),
)


def _spore_plan(vram_gb: float) -> tuple[str, SporeTier]:
    """Pick the spore target model + how to obtain spores, by VRAM.

    The spore pipeline (HF + bitsandbytes) is heavier than GGUF, so the spore
    model trails the general model. Local compilation is proven from ~4GB up.
    """
    if vram_gb >= 10.0:
        return "Qwen2.5-Coder-7B", "A"
    if vram_gb >= 6.0:
        return "Qwen2.5-Coder-3B", "A"
    if vram_gb >= 4.0:
        return "Qwen2.5-Coder-1.5B", "A"  # proven on GTX 1650 4GB
    if vram_gb >= 2.0:
        return "Qwen2.5-Coder-1.5B", "B"  # runs but can't compile → download
    return "Qwen2.5-Coder-1.5B", "C"  # compile on Kaggle/Colab


def recommend(profile: HardwareProfile) -> ModelRecommendation:
    """Recommend a general model + spore plan for the given hardware."""
    if profile.has_cuda:
        gpu = _recommend_gpu(profile)
        if gpu is not None:
            return gpu
    return _recommend_cpu(profile)


def _recommend_gpu(profile: HardwareProfile) -> ModelRecommendation | None:
    for min_vram, model, context in _GGUF_RUNGS:
        if profile.vram_gb >= min_vram:
            spore_model, tier = _spore_plan(profile.vram_gb)
            where = {"A": "compilación local", "B": "descarga del registry", "C": "Kaggle"}[tier]
            return ModelRecommendation(
                model_id=model,
                quant="Q4_K_M",
                runtime="llama.cpp (GGUF)",
                context_tokens=context,
                spore_model=spore_model,
                spore_tier=tier,
                can_run_locally=True,
                rationale=(
                    f"{profile.vram_gb:.0f}GB VRAM ({profile.gpu_name}): general "
                    f"{model} Q4_K_M en llama.cpp. Spores sobre {spore_model} "
                    f"(tier {tier}, {where})."
                ),
            )
    return None


def _recommend_cpu(profile: HardwareProfile) -> ModelRecommendation:
    if profile.ram_gb >= 16.0:
        return ModelRecommendation(
            model_id="Qwen2.5-Coder-3B-Instruct",
            quant="Q4_K_M",
            runtime="llama.cpp (GGUF, CPU)",
            context_tokens=4096,
            spore_model="Qwen2.5-Coder-1.5B",
            spore_tier="C",
            can_run_locally=True,
            rationale=(
                f"Sin GPU usable, {profile.ram_gb:.0f}GB RAM: 3B en CPU (lento). "
                "Spores tier C: compilar en Kaggle/Colab."
            ),
        )

    return ModelRecommendation(
        model_id="Qwen2.5-Coder-0.5B-Instruct",
        quant="Q4_K_M",
        runtime="llama.cpp (GGUF, CPU)",
        context_tokens=4096,
        spore_model="Qwen2.5-Coder-1.5B",
        spore_tier="C",
        can_run_locally=profile.ram_gb >= 8.0,
        rationale=(
            f"Hardware limitado ({profile.ram_gb:.0f}GB RAM, sin GPU). "
            "Recomendado: modelo cloud como primario o 0.5B local mínimo. Spores tier C."
        ),
    )
