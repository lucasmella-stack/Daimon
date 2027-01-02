"""Spore onboarding — scan a project's deps and plan how to obtain each spore.

The democratization entry point: look at what the user actually codes with
(direct dependencies), and for each decide whether to use a prebuilt spore,
compile it locally (capable GPU, tier A), or compile it remotely on Kaggle/Colab
(tier B/C). Pure local logic (file parsing + the hardware recommendation), so it
is fully testable without a GPU.

The prebuilt registry is a small local manifest for now (what ParasitCortex has
actually compiled); a real shared registry replaces it later.
"""

from __future__ import annotations

import json
import logging
import re
import tomllib
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from .recommender import ModelRecommendation

logger = logging.getLogger(__name__)

PlanAction = Literal["use_prebuilt", "compile_local", "compile_remote", "skip"]

# Prebuilt spores that actually exist (ParasitCortex), keyed by package → base
# model they target. Replace with a real registry lookup later.
_PREBUILT_SPORES: dict[str, str] = {
    "uv": "Qwen2.5-Coder-1.5B",
    "bun": "Qwen2.5-Coder-1.5B",
    "polars": "Qwen2.5-Coder-1.5B",
}

_NAME_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?")


@dataclass(frozen=True)
class PlanItem:
    package: str
    action: PlanAction
    reason: str


@dataclass(frozen=True)
class OnboardingPlan:
    items: list[PlanItem]

    def by_action(self, action: PlanAction) -> list[str]:
        return [item.package for item in self.items if item.action == action]


def _dep_name(spec: str) -> str | None:
    """Extract the bare package name from a dependency spec.

    Handles 'fastapi>=0.1', 'uvicorn[standard]', 'pkg ; python_version<"3.11"'.
    """
    spec = spec.strip()
    if not spec or spec.startswith(("#", "-")):
        return None
    match = _NAME_RE.match(spec)
    return match.group(0).lower() if match else None


def scan_python_deps(project_dir: Path) -> set[str]:
    """Direct Python deps from pyproject [project.dependencies] + requirements*.txt."""
    deps: set[str] = set()

    pyproject = project_dir / "pyproject.toml"
    if pyproject.exists():
        try:
            data = tomllib.loads(pyproject.read_text(encoding="utf-8"))
            for spec in data.get("project", {}).get("dependencies", []):
                name = _dep_name(spec)
                if name:
                    deps.add(name)
        except (tomllib.TOMLDecodeError, OSError):
            logger.warning("proyecto: no se pudieron leer las dependencias de %s", pyproject, exc_info=True)

    for req in project_dir.glob("requirements*.txt"):
        try:
            for line in req.read_text(encoding="utf-8").splitlines():
                name = _dep_name(line)
                if name:
                    deps.add(name)
        except OSError:
            logger.warning("proyecto: no se pudieron leer las dependencias de %s", req, exc_info=True)

    return deps


def scan_node_deps(project_dir: Path) -> set[str]:
    """Direct Node deps from package.json dependencies + devDependencies."""
    package_json = project_dir / "package.json"
    if not package_json.exists():
        return set()
    try:
        data = json.loads(package_json.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return set()
    names: set[str] = set()
    for field in ("dependencies", "devDependencies"):
        names.update(data.get(field, {}).keys())
    return {n.lower() for n in names}


def scan_project(project_dir: str | Path) -> set[str]:
    """All direct dependencies (Python + Node) of a project."""
    path = Path(project_dir)
    return scan_python_deps(path) | scan_node_deps(path)


def build_plan(deps: set[str], recommendation: ModelRecommendation) -> OnboardingPlan:
    """Decide, per dependency, how to obtain its spore for the recommended model."""
    items: list[PlanItem] = []
    for package in sorted(deps):
        prebuilt_model = _PREBUILT_SPORES.get(package)

        if prebuilt_model == recommendation.spore_model:
            action: PlanAction = "use_prebuilt"
            reason = f"spore prebuilt para {prebuilt_model} disponible en el registry"
        elif prebuilt_model is not None:
            # Exists, but for a different base model than recommended → recompile.
            action = "compile_local" if recommendation.spore_tier == "A" else "compile_remote"
            reason = f"existe spore para {prebuilt_model}, no para {recommendation.spore_model} → recompilar"
        elif recommendation.spore_tier == "A":
            action = "compile_local"
            reason = "sin prebuilt; tu GPU puede compilarla localmente (tier A)"
        else:
            action = "compile_remote"
            reason = f"sin prebuilt; tier {recommendation.spore_tier} → compilar en Kaggle/Colab"

        items.append(PlanItem(package=package, action=action, reason=reason))

    return OnboardingPlan(items=items)
