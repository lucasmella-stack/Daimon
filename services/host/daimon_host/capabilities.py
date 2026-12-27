"""Product profiles and capability registry for Daimon's modular releases.

The first public shape is ``workbench``: chat + editor + their internal agent
capabilities. ``full`` keeps every existing surface available for development
and later releases. A disabled module is not imported or mounted by the host;
this is runtime separation, not a cosmetic navigation flag.
"""

from __future__ import annotations

import os
from dataclasses import dataclass

PROFILE_ENV = "DAIMON_PROFILE"

# Router groups mounted by host-python. Keep these ids transport-agnostic: a
# profile describes product capabilities, not individual endpoint paths.
MODULE_PHASES: dict[str, str] = {
    "auth": "core",
    "chat": "core",
    "cloud": "core",
    "memory": "core",
    "projects": "core",
    "editor": "core",
    "agents": "core",
    "spores": "core",
    "devices": "later",
}

# Shell surfaces. Browser/computer/code-agent/spores remain capabilities inside
# chat/editor in Workbench; hiding a top-level panel must not disable the tool.
SURFACE_PHASES: dict[str, str] = {
    "home": "core",
    "chat": "core",
    "projects": "core",
    "memory": "core",
    "editor": "core",
    "settings": "core",
    "automations": "later",
    "customize": "later",
    "radar": "later",
    "house": "later",
    "harband": "later",
    "spores": "later",
    "router": "later",
}


@dataclass(frozen=True)
class ProductProfile:
    """Immutable release profile shared by routing, health and diagnostics."""

    id: str
    label: str
    enabled_modules: frozenset[str]
    enabled_surfaces: frozenset[str]
    release_requirements: tuple[str, ...]

    def module_enabled(self, module: str) -> bool:
        return module in self.enabled_modules

    def surface_enabled(self, surface: str) -> bool:
        return surface in self.enabled_surfaces

    def as_dict(self) -> dict[str, object]:
        return {
            "profile": self.id,
            "label": self.label,
            "modules": {
                module: {
                    "enabled": module in self.enabled_modules,
                    "phase": phase,
                }
                for module, phase in MODULE_PHASES.items()
            },
            "surfaces": {
                surface: {
                    "enabled": surface in self.enabled_surfaces,
                    "phase": phase,
                }
                for surface, phase in SURFACE_PHASES.items()
            },
            "release_requirements": list(self.release_requirements),
        }


_WORKBENCH_MODULES = frozenset(
    {
        "auth",
        "chat",
        "cloud",
        "memory",
        "projects",
        "editor",
        "agents",
        "spores",
    }
)
_WORKBENCH_SURFACES = frozenset({"home", "chat", "projects", "memory", "editor", "settings"})

PROFILES: dict[str, ProductProfile] = {
    "workbench": ProductProfile(
        id="workbench",
        label="Daimon Workbench",
        enabled_modules=_WORKBENCH_MODULES,
        enabled_surfaces=_WORKBENCH_SURFACES,
        # These are readiness requirements, not all boot blockers: cloud and an
        # API key can be configured from Settings after the local-only setup UI
        # starts. misMEM must also be configured with DAIMON_REQUIRE_MISMEM.
        release_requirements=("mismem", "cloud_provider", "api_key"),
    ),
    "full": ProductProfile(
        id="full",
        label="Daimon Full",
        enabled_modules=frozenset(MODULE_PHASES),
        enabled_surfaces=frozenset(SURFACE_PHASES),
        release_requirements=("mismem", "api_key"),
    ),
    # El que contesta con la PC apagada (`standby/`): charlas con la nube y nada más.
    "server": ProductProfile(
        id="server",
        label="Daimon sin la PC",
        enabled_modules=frozenset({"chat"}),
        enabled_surfaces=frozenset({"chat"}),
        release_requirements=("cloud_provider",),
    ),
}


def resolve_product_profile(value: str | None = None) -> ProductProfile:
    """Resolve an explicit/env profile, failing fast on misspellings.

    Silently accepting an unknown profile would accidentally expose or mount the
    wrong product. Workbench is the intentional default for normal launches;
    developers can opt into the legacy/full surface with ``DAIMON_PROFILE=full``.
    """

    raw = value if value is not None else os.environ.get(PROFILE_ENV, "workbench")
    profile_id = raw.strip().lower()
    try:
        return PROFILES[profile_id]
    except KeyError as exc:
        valid = ", ".join(sorted(PROFILES))
        raise ValueError(f"invalid {PROFILE_ENV}={raw!r}; expected one of: {valid}") from exc
